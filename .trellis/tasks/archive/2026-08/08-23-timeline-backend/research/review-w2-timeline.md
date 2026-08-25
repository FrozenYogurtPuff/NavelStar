# 评审：波 2 时间轴线后端（`bb-be-w2-timeline`）

评审人 Claude（`bb-be-w2-timeline-review`）｜2026-08-24｜实现方 Pi
被评审范围：`git diff $(git merge-base backend-backfill bb-be-w2-timeline)..bb-be-w2-timeline`
（单个提交 `32603aa`，`backend/timeline.py` +302/−66、`backend/app.py` +84、新增 `backend/tests/test_timeline_writes.py` 84 行）

**结论：有意见，需返修后复审。9 条问题，全部标「小问题」；无「改动过多」，不必另开 `-r2`。**
其中 T1 / T2 已由协调端当场裁定（见各条）。

验证命令三条全绿：`ruff check backend` / `mypy backend`（16 files）/ `python3 -m pytest backend/tests` = **58 passed**。
基线 `backend-backfill` 实测 **53 passed**，差额 5 条正是新增的 `test_timeline_writes.py`；`git diff --stat backend/tests/` 只有一个新增文件，**既有测试一行未改，没有被改松**。

**协调端点名的 6 项全部通过**，且每一项都是亲手跑出来的，不是读代码猜的。问题全部落在**测试面**与**共享 `app.py` 的错误处理**上，实现本身没有正确性缺陷。

---

## 一、协调端点名要查的 6 项

### 1｜并发重排 —— ✅ 通过，且可证伪

**它没有计划树线那个缺陷。** 两轮压测，每轮 5 次，纯多线程、真 sqlite 连接、真用例，无 monkeypatch：

| 压测 | 线程 | 结果（5 次全部） |
| --- | --- | --- |
| 建根节点 + 重排 | 2 建 × 25 + 2 排 × 25 | 53 个根行，**负位次 0**，`0..n-1` 连续，重复位次 0，**未捕获异常 0** |
| 建 / 移动 / 解散 / 删除混合 | 2+2+1+1，跨父层随机 | **负位次 0**，非连续分组 0，悬空父指针 0，**未捕获异常 0** |

跑出来的异常全部是 `PackageError`——「兄弟组不完整」「时间点不存在」「不能移进自己的子树」，即拿着过期快照的请求被**正确拒绝**，正是接口该有的行为。

对照：计划树线实测 2+2 线程下 13 个根节点里 6 个是负的。这条线在更狠的 6 线程混合负载下一个都没有。

**证伪（三个梯度，逐级坐实是哪个机制在挡）**：

| 改动（只在 scratchpad 副本上） | 负位次 | 未捕获 `sqlite3.IntegrityError` |
| --- | --- | --- |
| 原样 | 0 | 0 |
| 拿掉 `BEGIN IMMEDIATE` | 0 | **14** 🔴 |
| `_park` 换成 spec:42 的整组翻负、`BEGIN IMMEDIATE` 保留 | 0 | **25 / 46 / 25**（三次）🔴 |
| 两者都换掉 | **3** 🔴 | **93** 🔴 |

最后一行就是计划树线 R1/R2 的原样复现。结论清楚：

- **`BEGIN IMMEDIATE`（`timeline.py:19`）挡住的是 `IntegrityError` 那一类**——读兄弟列表之前就取写锁，校验用的不再是事务外的过期快照。
- **逐 id 停放（`_park`，`timeline.py:70`）挡住的是负位次那一类**——`WHERE` 精确等于本次要重编号的那组 id，并发插进来的行不会被无差别带下水。

两个机制**都必需，且各挡一类**，缺一必红。

**事务原子性**：在 `_write_order` 写到一半注入 `RuntimeError`，`create` / `relocate` / `dissolve` 三条各查一次库——行数不变、负位次 0、`revision` 不涨。级联动作抛异常时同样：10 个时间节点还在、7 条 `plan_node` 引用还在、`revision` 仍是 0。`_write_package` 的 `except BaseException: conn.rollback()` 兜住了。

> 遗留问题见 **T1**（`_park` 与 spec 打架）与 **T7**（这个修法没有回归测试）。

### 2｜解散 ≠ 删除 —— ✅ 通过

`POST /time-nodes/{id}/dissolve` 与 `DELETE /time-nodes/{id}` 是**两条独立路由**，没有合并成带 flag 的一个，`dissolve_folder` 全文不碰 `cascade_registry`。

亲手验一次（解散 `sf2`，里面装着 `t1` / `t2` / `sf3`）：

```
BEFORE 根层: [('sf1',0), ('sf2',1), ('sf4',2)]
AFTER  根层: [('sf1',0), ('t1',1), ('t2',2), ('sf3',3), ('sf4',4)]
```

`sf2` 原本在位次 1，它的三个孩子**正好落回 1/2/3**，`sf4` 顺移到 4。「升到上一层原位」成立。

| 不变量 | 结果 |
| --- | --- |
| 时间节点 id | 只少了 `sf2`，无新增 |
| `plan_node.time_point_id`（7 条） | 逐行相等 |
| `text_ref.time_point_id`（5 条） | 逐行相等 |
| `chapter.time_point_id`（3 条） | 逐行相等 |
| 幸存节点的 title / description / kind | 逐行相等 |
| 响应形状 | `{"revision": 1}`，契约要求的就是这个 |

变异「解散时顺手跑一遍 `cascade_registry`（即解散==删除）」→ **🔴 变红**。这条分界是真被测到的。

> 遗留问题见 **T7**：「原位」这条 PRD 验收项本身没有测试——把孩子改成拼在**队尾**，58 条全绿。

### 3｜删除级联 —— ✅ 通过

对种子里全部 10 个时间节点各建一个干净的包，逐个 `time_node_impact` → `delete_time_node` → 全表比对：

```
t0/t1/t2/t3/t4/t5/sf1/sf2/sf3/sf4   全部 OK
```

每一个都核了 8 件事：

1. **影响面数字 == 实际被清的行数** —— 逐表比对「`time_point_id` 从非空变成 null」的那批。
2. **`cleared` 分组给出的 id == 那批行的 id**（排序后逐个相等），不是数量对而内容错。
3. `deleted` == 实际从 `time_node` 消失的那批 id；`impact["timeNodes"]` == 其长度。
4. **除了 `time_point_id`，全库任何一张表的任何一列都没有被改动**（`plan_node` / `text_ref` / `chapter` / `beat` / `story_line` / `material` / `volume` 全字段 diff，结果为空）。章的 `text` 也在里面。
5. 幸存时间节点的 title / description 一字未动。
6. 删完每个分组的位次重新回到 `0..n-1`。
7. `impact` 的键恰好是 `{timeNodes, planNodes, textRefs, chapters, cards}`，`cleared` 的键恰好是 `{planNodes, textRefs, chapters, cards}`。
8. **`cards` 恒为 0 / `[]`，且字段在**。变异「删掉 `cards` 字段」与「删掉整个 `cleared`」→ 都 **🔴 变红**。`08-15` 回来时不用改本树的响应形状。

**初始描述永不受影响**：用一张假卡片表验的（见第 4 项），`time_point_id IS NULL` 的那行「初始描述」在删掉 7 个节点的子树后原样还在。本树没有卡片表，所以这条现在是**结构性成立**而非靠代码保证——`delete_time_node` 只 NULL 掉三张表的 `time_point_id`，再没有别的写。

**规模**：按 `stressFixture.ts` 那一档（12 个根文件夹 × 4 个子文件夹 × 4 个时间点 = 252 个新节点，全包 262 个）跑建包 / 15 兄弟根层重排 / 跨父移动 / 解散 / 21 节点子树删除 / 删光，每步都查负位次与分组连续性——全部 0，最慢一步 0.001s。另测单个文件夹挂 1200 个孩子，`impact` 与 `delete` 都正常（本机 SQLite 3.53，参数上限 32766，`_referencing_ids` 的 `IN (?,…)` 撑得住）。

> **两处文档更正**（不影响结论）：
> - 任务书说「`quality-guidelines.md` 写死『每个级联删除都要有测试』」。核了：`.trellis/spec/backend/quality-guidelines.md` 目前仍是 51 行的空模板，5 处「(To be filled by the team)」，全 `.trellis/spec/` 搜不到「级联删除」四个字。这条要求实际写在 PRD 的验收项里。**计划树线的评审已提过这一条（R6 备注），至今未改。**
> - PRD 与契约引用 `frontend/src/types.ts:159` 指「初始描述」，当前 checkout 里 131 行是 `export type PlanNode = {`；初始描述是 `Tensed.description`，在 **`types.ts:159`**。行号已漂。

### 4｜级联钩子机制没被改坏 —— ✅ 通过

**`backend/aggregate.py` 与基线逐字节相同**（`git show` 两版对比）。机制本身一行没动。实现方只把本树的三条清理（`plan_node` / `text_ref` / `chapter` 的 `time_point_id`）填了进去。

**亲手注册一个假模块试**（`fakemod/fake_cards.py`，模拟 `08-15`，自带一张 `fake_card_snapshot` 表，注册两个清理动作）：

```
registered BEFORE fake import: 3
registered AFTER  fake import: 5
  ['_clear_plan_node_time_point', '_clear_text_ref_time_point',
   '_clear_chapter_time_point', 'clear_card_snapshots', 'clear_existence_ranges']

delete_time_node(sf2) → deleted: ['sf2','sf3','t1','t2','t3','t4','t5']
假模块被调用于:            ['sf2','sf3','t1','t2','t3','t4','t5']   ← 子树里每一个都调到
幸存的假卡片行:            [('card3', None, '初始描述')]              ← 未绑定时间点的那行没被碰
重复注册幂等:              True（5 → 5）
```

**外部模块抛异常 → 整笔回滚**：注册一个必炸的动作后删 `sf2`，异常原样抛出，且时间节点 10 个还在、`plan_node` 的 7 条引用还在、假表 2 行还在、`revision` 仍是 0。

变异「注册循环整个删掉」与「只注册 `plan_node` 一条」→ 都 **🔴 变红**。

> 遗留问题见 **T8**：波 1 写在这个模块里的那几段 docstring 在重写时被删了。

### 5｜没有第二套排序字段 —— ✅ 通过

- `backend/storage.py` **不在 diff 里**。整个 diff 中没有一行 `ALTER TABLE` / `CREATE TABLE` / `CREATE INDEX`，没有动 `CURRENT_SCHEMA_VERSION` 或 `MIGRATIONS`，没有 `seq` / `rank` / `sort_key` / `order_key` / `cache` / `derived` 之类的新增。
- `parent_id + position` 就是全部顺序。`time_node_impact` 每次请求现算，什么都不落库。
- 没往 `derived/` 写任何东西。

### 6｜`PATCH` 不许改 `parentId` / `position` —— ✅ 通过

`TimeNodePatch`（`app.py`）只有 `title` / `description`；`update_time_node` 的 SET 子句只从这两个字段拼。移动只能走 `PUT /time-nodes/{id}/location`。实测：

```
PATCH /time-nodes/t1  {"parentId":"sf1","position":9}   -> 422 "time node update is empty"
PATCH /time-nodes/t1  {"title":"再改","parentId":"sf1"}  -> 200
   >>> 库里 t1 仍是 parent_id='sf2', position=0        ✅
```

> 遗留问题见 **T5**（多余字段被静默吞掉）与 **T7**（这条硬要求零测试）。

---

## 二、逐条问题

### T1 [小问题 —— 协调端 2026-08-24 已裁定] `_park` 与 `database-guidelines.md:42` 打架，而**这次是 spec 错了**

`database-guidelines.md:42` 写死「**One way, used everywhere**：`position = -1 - position`」。本线没照做，用的是「按本次受影响的 id 逐行 `UPDATE position = -1_000_000 - index`」（`timeline.py:70`）。

我实测这不是随便发明，而是**必需的**：`relocate` / `dissolve` 要在一个事务里同时动**两个父分组**（源分组补齐 + 目标分组重排），spec 那个整组翻负的写法表达不了这件事。把 `_park` 换成 spec 形式、`BEGIN IMMEDIATE` 原样保留，6 线程混合压测仍漏出 **25 / 46 / 25** 个未捕获 `sqlite3.IntegrityError`（三次跑），并且 `test_dissolve_preserves_references` 当场变红。

**协调端裁定**：

1. **由本线实现方**把 `database-guidelines.md:42` 改写成「按本次受影响的 id 逐行停放到不相交区间」为**唯一**写法；
2. **必须把「为什么整组翻负不行」的理由一并写进去**——不写理由，下一个人会以为逐 id 只是风格偏好而改回去；
3. 计划树线 R12 要求补的 **(a)(b) 两条必须在改写后仍然在**：事务要在读兄弟列表**之前**显式 `BEGIN IMMEDIATE`（Python 的 `with conn:` 进入时不 BEGIN）；停放范围精确等于要重编号的那组 id；
4. 协调端已**撤销**先前「spec:42 归计划树线改」的指派，改为在它的 R1 返修里照改写后的 spec 让实现对齐。

「保留 spec 原样、把本线写法作为书面例外」被协调端明确否掉。

### T2 [小问题 —— 协调端 2026-08-24 已裁定] `422` 把请求体原样回显，含作者写的内容

新加的 Pydantic 请求模型带来了 FastAPI 的默认校验错误响应，它把**整个请求体**塞进 `input` 回显：

```
POST /time-nodes  {"id":…,"kind":"point","position":0,"description":"<作者写的一段文字>"}   # 少了 title
-> 422 {"detail":[{"type":"missing","loc":["body","title"],"msg":"Field required",
        "input":{"id":…,"kind":"point","position":0,"description":"沈砚把青绫压在灯下——…"}}]}
   LEAKS AUTHOR TEXT: True
```

同时错误形状也与本项目其余部分的 `{"error":…, "detail":…}` 不一致——同一个端点会返回两种不同的 422。

`08-14-first-version-scope/prd.md:300`：「日志与**错误信息**不得写出作品正文或密钥」；`backend/tests/test_no_content_leaks.py` 整个文件就是守这条的（它现有的 `_secret_fragments()` 只取章正文 / 资料 body / 计划节点 body，所以逮不住这个新洞）。

**协调端裁定：本轮就加，并纠正了自己先前「响应体按需可带、日志一律不许」的口径——以 PRD 原文为准，「错误信息」包含错误响应。** 三条要求：

1. 加一个 `RequestValidationError` 处理器，**剥掉 `input`、统一成 `{error, detail}`**；
2. **加在 app 级、只加一处**，三条线共用；协调端会同时通知正文线与计划树线不要各加一个；
3. 补一条**可证伪**的测试，归到 `backend/tests/test_no_content_leaks.py`：发一个校验失败的请求，断言响应里不含作者内容；摘掉处理器必须变红。

> **实现方注意（评审在此做的一处适配，已在 `worker_done` 里向协调端说明）**：协调端原话说这条测试打 `PUT /chapters/{id}/text`。**该路由不在本分支上**——`bb-be-w2-timeline` 的 `app.py` 只有 6 条 `/time-nodes/*` 加一条 `/work`，`chapters/{` 在整个 backend 里搜不到，它是正文线的。请改打本分支已有的路由：`POST /time-nodes` 或 `PATCH /time-nodes/{id}`，把作者内容放进 `title` / `description`，断言响应里不含它。理由与判据不变。

### T3 [小问题] `PUT .../location` 缺 `parentId` 时**静默当成根层**，会把节点悄悄搬出文件夹

`TimeNodeLocation.parentId: str | None = None`（`app.py`）——缺键与显式 `null` 无法区分。实测（不是推理）：

```
t1 before: {'id':'t1', 'parent_id':'sf2', 'position':0}
根层实际分组: ['sf1','sf2','sf4']
PUT /time-nodes/t1/location  {"orderedSiblingIds":["sf1","sf2","sf4","t1"]}   # 没有 parentId 这个键
-> 200 {"revision": 1}
t1 after : {'id':'t1', 'parent_id': None, 'position': 3}      ← 从 sf2 里被搬到根层了
```

这是计划树线 R4 的同一类，但后果更重：那边缺键只是「猜成根层重排」，这边是**跨父移动**，一个漏发字段的前端会把时间点悄悄搬出它所在的文件夹，而作者只看到 200。

契约把 `parentId` 写成必填字段，**这个字段存在的全部理由**就是根层没法进路径、必须在 body 里说清楚。缺键应当 422，不该猜。（`TimeNodeCreate.parentId` 同理，但那边缺键默认根层是建新节点的合理默认，危害小得多——由实现方一并决定是否收紧。）

### T4 [小问题] app 级的 `sqlite3.IntegrityError → 409` 是块遮羞布，实测能**盖住被摘掉的唯一性校验**

`app.py` 新增的全局处理器把任何 `sqlite3.IntegrityError` 变成 `409 {"error":"constraint_violation"}`。证据：

```
# 把 create_time_node 里那两行重复 id 校验整个摘掉：
first : 200
second: 409 {"error":"constraint_violation","detail":"write violates a package constraint"}   ← 仍然 409
# 原样：
second: 409 {"error":"duplicate_id","detail":"time node id already exists"}
```

于是 `test_http_contract_and_duplicate_id` 只断言 `status_code == 409`，**摘掉校验它照样绿**（这正是变异表里「duplicate-id check removed」存活的原因）。

两个后果，都要修：

1. **测试要断言 `error` 码**，不只是状态码——否则唯一性校验没有任何东西守着；
2. **处理器要收窄**。它现在会把「重排逻辑写错撞了 `UNIQUE(parent_id, position)`」这种**内部不变量被破坏**的情况，也变成一个长得像正常业务拒绝的 409 发给前端。T1 那一类回归（正是本线花力气防住的）一旦复发，线上会表现为「前端偶尔收到 409」而不是「500 报警」。要么只在明确的唯一性冲突上映射（并带上是哪个约束），要么干脆不要这个全局兜底、让每个用例自己收口。

顺带：契约写「**没有** `expected_version`，不返回写入冲突 409」。全文确实没有 `expected_version`（已 grep 核实），但一个叫 `constraint_violation` 的 409 很容易被下一个人读成写入冲突。命名也该改。

### T5 [小问题] 请求模型不拒绝多余字段，`PATCH` 里的 `parentId` 被静默吞掉

```
POST  /time-nodes   {…, "bogus": 1}                      -> 200
PATCH /time-nodes/t2 {"title":"ok","parentId":"sf1","position":99} -> 200，t2 的 parent/position 不变
```

硬要求没被违反（`parentId` 确实没生效），但**前端发错了不会被告知**。给三个模型加 `model_config = ConfigDict(extra="forbid")` 一行的事，顺带把「`PATCH` 不许改 `parentId`」从「模型里没这个字段所以碰巧不生效」变成「显式拒绝」。

### T6 [小问题] `error` 码在撒谎：一切非重复 id 的失败都是 `invalid_package`

```
PATCH  /time-nodes/nope            -> 422 {"error":"invalid_package","detail":"no such time node"}
POST   /time-nodes/t2/dissolve     -> 422 {"error":"invalid_package","detail":"only folders can be dissolved"}
PUT    .../location 组不完整        -> 422 {"error":"invalid_package","detail":"ordered sibling ids must be…"}
POST   /time-nodes  parentId 是时间点 -> 422 {"error":"invalid_package","detail":"time node parent must be a folder"}
```

包是好的，错的是请求。前端要靠 `error` 决定回滚哪一笔。**这与计划树线 R9 是同一条**，三条线一起改口径最省事，所以这条更适合协调端拉平，而不是本线单独发明。本评审只记录，不指定方案。

### T7 [小问题] 变异测试：32 个变异体 **13 个存活**，PRD 点名的验收项有一半没有测试

每条路由的实现体挖空成 `NotImplementedError`，加上针对性变异，逐个跑全套 58 条：

| 变异体 | 结果 |
| --- | --- |
| 挖空 `create_time_node()` | 🔴 KILLED |
| **挖空 `update_time_node()`** | 🟢 **存活（整条 PATCH 路由掏空，58 条全绿）** |
| 挖空 `relocate_time_node()` | 🔴 KILLED |
| 挖空 `dissolve_folder()` | 🔴 KILLED |
| 挖空 `time_node_impact()` | 🔴 KILLED |
| 挖空 `delete_time_node()` | 🔴 KILLED |
| `_park` 变 no-op | 🔴 KILLED |
| `_write_order` 变 no-op / 只写 parent 不写 position | 🔴 KILLED |
| 子树 CTE 退化成只有自己 | 🔴 KILLED |
| 注册循环删掉 / 只注册 `plan_node` | 🔴 KILLED |
| `dissolve` 顺带清引用（解散==删除） | 🔴 KILLED |
| `dissolve` 不给孩子改 parent | 🔴 KILLED |
| `relocate` 的完整组校验删掉 | 🔴 KILLED |
| `cleared` 从响应里删掉 / `cards` 字段删掉 / 影响面数字造假成 0 / `revision` 不涨 | 🔴 KILLED |
| **`BEGIN IMMEDIATE` 拿掉** | 🟢 **存活** |
| **`delete` 后幸存兄弟不重编号** | 🟢 **存活** |
| **`relocate` 跨父后源分组不补齐（留洞）** | 🟢 **存活** |
| **`dissolve` 的孩子拼在队尾而非原位** | 🟢 **存活** |
| **`dissolve` 的「只有文件夹能解散」校验删掉** | 🟢 **存活** |
| **`PATCH` 模型加上 `parentId`（违反契约硬要求 1）** | 🟢 **存活** |
| **重复 id 校验删掉** | 🟢 **存活**（原因见 T4） |
| **ULID 格式校验删掉 / `kind` 校验删掉** | 🟢 **存活** |
| **`_validate_parent` 变 no-op（时间点可以当爹）** | 🟢 **存活** |
| **`relocate` 的「不能移进自己子树」校验删掉** | 🟢 **存活** |
| **`relocate` 的兄弟 id 去重校验删掉** | 🟢 **存活** |
| | **32 个，19 killed，13 存活** |

存活的每一个都是测试的洞。按优先级：

1. **`dissolve` 的孩子落回「原位」** —— PRD 验收项原文「里面的时间点升到上一层**原位**」。现有 `test_dissolve_preserves_references` 只断言「`sf2` 没了、其余 id 还在、引用没动」，**没有一句断言位次**。改成拼队尾照样全绿。
2. **`PATCH` 不许改 `parentId` / `position`** —— 契约四条硬要求的第一条，零测试。
3. **删中间节点后幸存兄弟重编号** —— 与计划树线 R7 完全同型：现有测试删的都是末尾节点，删完天然连续。
4. **`relocate` 跨父后源分组补齐** —— 跨父移动是本线独有的（计划树线明确没有跨 parent 移动），源分组留洞没有任何测试挡着。
5. **并发那条修法的回归测试** —— `BEGIN IMMEDIATE` 拿掉全绿。计划树线的返修清单里也有同一条，两线的写法应当一致。
6. **整条 `PATCH` 路由** —— `update_time_node` 零测试（改名、写描述是 PRD 第一条验收项）。
7. 若干校验：ULID 格式、`kind`、`_validate_parent`（**时间点当爹**——`08-14` 说 folder 是一段时间、point 是一个时刻，这条分界现在没测试）、不能移进自己子树、兄弟 id 去重、重复 id 的 `error` 码（T4）。

5 条测试覆盖 6 个用例 + 6 条路由，比例上偏薄。补测试不必是 5 条对 13 个——`seeded` fixture 现成，多数是几行断言的事。

### T8 [小问题] 波 1 写在 `backend/timeline.py` 里的设计理由被重写抹掉了

基线那个模块的 docstring 是这么写的：

> Deleting a folder deletes the stretch of time it holds. **Dissolving a folder is a different operation that touches no reference at all (design 3.3) and is deliberately not folded in here as a flag.**

现在整个换成了一行 `"""Time-node write use cases and cascade cleanup."""`。一起没了的还有：

- `time_node_impact` 的「`cards` stays 0 until `08-15` lands its backend; **the field exists now so that adding it later is not a change to this tree's response shape**」；
- `delete_time_node` 的「One transaction: either the moments are gone and nothing still points at them, or nothing changed at all」；
- `conn.execute("DELETE …")` 旁边那句「**The self-referencing FK is `ON DELETE CASCADE`, so removing the root takes the subtree with it**」——这是整个删除正确性所依赖的一条 schema 事实，现在代码里没有任何地方写着。

行为没变（我核过），但**这几句是「解散不是带 flag 的删除」「`cards` 字段为什么现在就要在」这两个决定在代码里唯一的落脚点**，而 `08-15` 将来正是从这个模块进来的。请把它们补回去——不必逐字，把三条理由说清楚即可。新写的 `_park` 上方那两行注释（解释 `WHERE` 为什么是精确 id）是好的，保持。

### T9 [小问题] 10 行新增代码超过项目自己声明的 100 字符行宽

`backend/pyproject.toml` 写着 `[tool.ruff] line-length = 100`，但新增行里有 10 行超过（最长 171 字符，`app.py` 里 `create_time_node(...)` 那一整行）。基线 `app.py` 全文只有 1 行超过。`ruff check` 逮不到是因为 `E501` 不在 ruff 的默认规则集里（默认只有 `E4/E7/E9/F`），而 `ruff format` 不在验证命令里。

不是正确性问题，但整份 `app.py` 的其余部分都守着这个宽度，新加的 6 条路由是唯一的例外，读起来很明显。

---

## 三、通过的项（逐条核实，非读代码猜）

| 评审点 | 结论 | 依据 |
| --- | --- | --- |
| 并发下无负位次、无未捕获 `IntegrityError` | ✅ | 两轮压测各 5 次，见 §1.1；三梯度证伪 |
| 事务原子性（三条路由 + 级联动作异常） | ✅ | 四种失败注入，逐次查库，行数/负位次/`revision` 全对 |
| 解散只动分组、快照与引用一律不碰 | ✅ | §1.2 全表逐行比对；反向变异变红 |
| 解散与删除是两条独立路由、无 flag | ✅ | `app.py` 两个装饰器；`dissolve_folder` 全文不碰 `cascade_registry` |
| 影响面数字 == 实际清理 | ✅ | 10 个种子节点逐个比对 |
| `cleared` 分组 id 准确 | ✅ | 同上，排序后逐个相等 |
| `cards` 恒 0 但字段在 | ✅ | `impact` 与 `cleared` 都有；两个删字段变异都变红 |
| 初始描述永不受影响 | ✅ | 假卡片表里 `time_point_id IS NULL` 的行删完原样还在 |
| `cascade_registry` 机制未被改坏 | ✅ | `aggregate.py` 与基线**逐字节相同** |
| 外部模块现在还注册得进来 | ✅ | 假模块 3→5，子树里每个节点都调到，异常回滚，重复注册幂等 |
| 没有第二套排序字段 / 缓存 | ✅ | `storage.py` 不在 diff；全 diff 无建表建列建索引；`impact` 现算 |
| `PATCH` 不改 `parentId` / `position` | ✅ 实现对（测试缺失见 T7、静默吞字段见 T5） | 模型 + 用例双重限制，实测库里未变 |
| 移动只走 `PUT .../location` | ✅ | 六条路由清点，无第二条移动入口 |
| 响应只有 `{revision}`，删除加 `deleted` / `cleared` | ✅ | 六条路由逐个实测 |
| 无 `expected_version`、无写入冲突 409 | ✅ 但 409 命名见 T4 | 全文无 `expected_version`；409 只出自唯一性与约束 |
| id 重复返回 409 | ✅ | `duplicate_id`，合法的唯一性校验 |
| 路径嵌套只一层 | ✅ | `/time-nodes/{id}/location`、`/dissolve`、`/delete-impact`，无 `/parents/{pid}/children/{cid}` |
| 请求体校验（计划树线 R3 那个洞） | ✅ **本线没有这个问题** | 缺字段 / 类型错 / `position=-1` 全部 422，不是 500。回显问题另见 T2 |
| 不碰 `chapter` / `beat` / `plan_node` / `text_ref` 的写入接口 | ✅ | 对这四张表只写 `time_point_id=NULL`（允许的级联清理），只读 `id` |
| 不越界改机制 | ✅ | `aggregate.py`、`storage.py`、`response_models.py` 全未改 |
| 既有测试没被改松 | ✅ | 基线实测 53 → 58，`git diff --stat backend/tests/` 只有一个新增文件 |
| 压力档规模可用 | ✅ | 262 节点建包 / 重排 / 跨父移动 / 解散 / 子树删除 / 删光，全程 0 负位次 0 断裂 |
| 新测试可证伪 | ⚠️ 5 条都有效，但覆盖面有 13 个洞 | 见 T7 |

**证伪明细**（每条都在 scratchpad 的分支副本上做，见 §五）：

| 回退掉的实现 | 目标 | 结果 |
| --- | --- | --- |
| `BEGIN IMMEDIATE` | 并发压测 | 🔴 14 个未捕获 `IntegrityError`（好） |
| `_park` 换成 spec:42 整组翻负 | 并发压测 | 🔴 25/46/25 个未捕获 `IntegrityError`（好） |
| 上面两条同时 | 并发压测 | 🔴 3 个负位次入库 + 93 个未捕获（复现计划树线 R1/R2） |
| `_write_order` 提前抛异常 | create/relocate/dissolve | ✅ 三条都零残留、`revision` 不涨（好） |
| 级联动作抛异常 | `delete_time_node` | ✅ 整笔回滚（好） |
| 另 32 个变异体 | 全套 58 条 | 19 红 13 绿，明细见 T7 |

---

## 四、返修清单（给实现方，按优先级）

1. **T1** —— 改写 `database-guidelines.md:42`：逐 id 停放为唯一写法 + **写清楚为什么整组翻负不行** + 保留 (a)(b) 两条。协调端已把计划树线改为照你的版本对齐，所以这条落在你这里。
2. **T2** —— app 级加一个 `RequestValidationError` 处理器（剥 `input`、统一 `{error, detail}`），**只加一处**；测试归到 `backend/tests/test_no_content_leaks.py`，且要能证伪。**目标路由改打本分支已有的 `POST /time-nodes` / `PATCH /time-nodes/{id}`**（`PUT /chapters/{id}/text` 不在本分支上，理由见 T2 末尾）。
3. **T3** —— `PUT .../location` 的 `parentId` 缺键必须报错，不许猜成根层。
4. **T4** —— 收窄 `IntegrityError → 409` 的全局兜底并改名；`test_http_contract_and_duplicate_id` 要断言 `error == "duplicate_id"` 而不只是 409。
5. **T7** —— 补测试，按 T7 里那个优先级顺序（前 4 条是 PRD / 契约点名的验收项，务必补齐）。
6. **T5 + T8 + T9** —— `extra="forbid"`；把波 1 那三段设计理由写回 `timeline.py`；10 行超宽收进 100 字符。
7. **T6** —— 不动，等协调端拉平三条线的 `error` 码口径。

改完交回本评审（`bb-be-w2-timeline-review`）复审。

---

## 五、评审过程说明

- **本评审未改动任何被评审代码。** 实现方的 worktree 全程未被触碰，`.git/worktrees` 未被动过。
- 所有验证、证伪与 32 个变异体都跑在 scratchpad 里 `git archive bb-be-w2-timeline` 出来的副本上（`tl/` 原样、`mut*/` 与 `mwork/` 为变异用的一次性拷贝），跑完即丢，因此不存在需要 `git checkout` 还原的改动。基线 53 passed 的数字来自另一份 `git archive` 出来的 merge-base 副本。
- 本文件是本评审唯一写下的产物。
