# 波 4「资料与收口」后端评审报告

- 被评审：分支 `bb-be-w4-materials`，提交 `40b0b86`（实现）与 `ee7c984`（测试）
- 基线：`backend-backfill`
- 评审：Claude（`bb-be-w4-materials-review`），2026-08-25
- 方法：`git archive` 到 scratchpad 副本上跑，**未触碰实现方 worktree**；证伪用的临时改动全部在副本上做并已删除（已用 md5 逐文件核对副本与分支一致）

## 结论

**小问题，就地返修，交回 Pi。** 不是「改动过多」。

实现侧只有两处真缺陷（各 3–10 行）；主要工作量在**补测试**——14 个细粒度变异里 **12 个存活**，另加 `seed.py::main` 整体掏空后 112 个测试仍然全绿。事务、契约、`packageName` 不可改、三个种子入口这四项，**行为本身都是对的**，问题在于没有一条测试能证伪它们。

---

## ① 测试数只从 110 涨到 112 —— 盖不住。【小问题】

`backend/tests/test_materials.py` 只有 2 个测试函数，都只走 happy path。

### 变异结果

先做粗粒度（整函数掏空成 `NotImplementedError`）：8 个目标里 7 个被杀——但那只证明 happy path 被覆盖，不证明校验被覆盖。所以改做细粒度变异，只挖掉**单条校验/单个行为**：

| # | 变异 | 结果 |
|---|---|---|
| 1 | `_require_id` → `return`（ULID 校验去掉） | **存活** 112 绿 |
| 2 | `_ensure_unique_id` → `return`（重复 id 409 去掉） | **存活** 112 绿 |
| 3 | `create_material` 去掉 `position < 0` 校验 | **存活** 112 绿 |
| 4 | `MaterialCreate.position` 去掉 `Field(ge=0)` | **存活** 112 绿 |
| 5 | `update_material` 去掉 404 检查 | **存活** 112 绿 |
| 6 | `update_material` 去掉空 patch 守卫 | **存活** 112 绿 |
| 7 | `delete_material` 去掉 404 检查 | **存活** 112 绿 |
| 8 | `delete_material` 去掉整段 position 压实 | **存活** 112 绿 |
| 9 | `delete_material` 去掉停放步骤（直接改号） | **存活** 112 绿 |
| 10 | `reorder_materials` 去掉「必须是整组完整顺序」校验 | **存活** 112 绿 ← **契约核心条款** |
| 11 | `reorder_materials` 把 `BEGIN IMMEDIATE` 挪到读兄弟之后 | **存活** 112 绿 ← **spec 核心条款** |
| 12 | `WorkPatch` 加一个 `packageName` 字段（即包名变成可改） | **存活** 112 绿 ← **④ 的守卫本身没测试** |
| 13 | `stress_seed` 把 240 个点全挂到 `sv0` 一个文件夹下 | **存活** 112 绿 |
| 14 | `stress_seed` 拍平成 240 个根节点 + 30 个孤立文件夹 | **存活** 112 绿 |
| 15 | `backend/seed.py::main` 整体 `raise NotImplementedError` | **存活** 112 绿 ← CLI 入口零测试 |
| — | `reorder_materials` 去掉停放步骤 | killed（真撞 UNIQUE） |
| — | `update_work_title` 不写 title | killed |

13 个变异 / 15 次尝试存活。

`test_materials.py:31` 那条 `assert len({node["parentId"] for node in stress["timeNodes"] if node["kind"] == "point"}) < 240` **是恒真的**：把所有点拍平到根，集合就是 `{None}`，`1 < 240` 照样过。它写的是「不能拍平」，但它挡不住拍平。

### 项目 spec 已经写死了这一条

`.trellis/spec/backend/quality-guidelines.md`：

> 新增测试必须能证伪实现：……**写入、唯一 ID、范围边界、重排、revision、自增和失败事务均需覆盖**。

所以这不是评审偏好，是违反已写下的要求。

### 建议补的测试（对应上表）

1. `POST /materials` 非 ULID id → 422 `invalid_package`
2. `POST /materials` 重复 id → **409 `duplicate_id`**（并断言它不是写入冲突）
3. `POST /materials` `position: -1` → 422 `invalid_request`
4. `PATCH /materials/{未知 id}` → 404，`DELETE /materials/{未知 id}` → 404
5. `PATCH /materials/{id}` 空 body → 422
6. `PUT /materials/order` 少给一个 id / 多给一个陌生 id / 给相对移动式的部分列表 → 全部 422（这条直接对着契约「禁止挪到第 N 位」）
7. `DELETE` 之后 position 连续（删中间一张，断言剩下的是 `[0,1,...]`）
8. `PATCH /work` 带 `packageName` → 422，且包名前后不变
9. `stress_seed()` 的**层级**断言换成真的：`根节点 == 6`、`按深度分桶 == {0:6, 1:24, 2:240}`、`每个叶文件夹恰好 10 个点`
10. `backend/seed.py` 的三个 CLI 分支各一条（子进程或直接调 `main()` 带 `sys.argv`），断言生成的包 `load_work` 之后是空包 / 巡夜录 / 压力包
11. 一条并发测试：两个线程同时 `reorder_materials`，断言 position 唯一且连续（把 `BEGIN IMMEDIATE` 改成 `BEGIN` 时必须红）

---

## ② `BEGIN IMMEDIATE` 覆盖 —— 全覆盖，**通过**。

`backend/materials.py` 五个写入用例全部在**读之前**执行 `BEGIN IMMEDIATE`：

| 函数 | 行 | 读兄弟/校验 在锁之后？ |
|---|---|---|
| `create_material` | 36 | ✓（`_ensure_unique_id` 在 38） |
| `update_material` | 59 | ✓（存在性检查在 61） |
| `delete_material` | 79 | ✓（存在性检查在 81、survivors 读在 84） |
| `reorder_materials` | 97 | ✓（`current` 读在 99） |
| `update_work_title` | 114 | ✓ |

### 并发实测（不是读代码判断）

直接起线程打领域函数，每个场景独立建包：

```
S1 同 id 并发 create ×6，40 轮      -> 40/40 干净（恰好 1 个 ok，其余 DuplicateIdError，落库 1 行）
S2 同 position 并发 create ×6，40 轮 -> 40/40 干净（恰好 1 个 ok，position 无重复）
S3 reorder‖create 交叉 ×4，40 轮    -> 40/40 干净（position 唯一且连续，无意外异常）
S4 delete‖reorder 交叉 ×4，40 轮    -> 40/40 干净
S5 并发 PATCH /work ×8，20 轮       -> 20/20 干净（revision 恰好 1..8，无丢失自增）
```

### 探针有效性证伪

把五处 `BEGIN IMMEDIATE` 全换成 `BEGIN DEFERRED`，同一探针立刻转红：

```
S1 -> 大量 OperationalError: database is locked
S3 -> 1/40 干净（39 轮出现 database is locked / 落库为空 / position 不连续）
S4 -> 3/40 干净
```

所以 S1–S5 的绿是真的，不是探针无能。**证伪副本已删除，`w4` 副本与分支 md5 一致。**

一处**记账性**差异，不是缺陷：`plan.py::_write_package` 会 `PRAGMA busy_timeout=250` 并把锁等待翻译成 `WriteBusyError` → 503；`materials.py` 和 `manuscript.py` / `timeline.py` 一样不设，走 `sqlite3.connect` 默认的 5 秒等待。三条线里两条是后者，materials 跟的是多数派，我判定不用改。

---

## ③ 契约合规 —— **全部通过**。

实测（`TestClient`，`raise_server_exceptions=False`）：

| 请求 | 实际 |
|---|---|
| `POST /materials` 正常 | 200 `{"revision":1}` |
| `POST /materials` 重复 id | **409 `{"error":"duplicate_id"}`** |
| `POST /materials` 非 ULID id | 422 `invalid_package` |
| `POST /materials` 多带字段 | 422 `invalid_request` / `extra_forbidden` |
| `PATCH /materials/{未知}` | 404 `not_found` |
| `PATCH /materials/{id}` 带 `position` | 422 `extra_forbidden`（position 不可 PATCH ✓） |
| `DELETE /materials/{id}` | 200 `{"revision":n,"deleted":[id]}` |
| `PUT /materials/order` 部分列表（相对移动式） | 422 `material order must contain exactly all materials` |
| `PUT /materials/order` 全序 | 200 `{"revision":n}` |
| `PUT /materials/order` 夹带 `expected_version` | 422 `extra_forbidden` |

- **响应只有 `{revision}`**（删除加 `deleted`）：✓，五条路由实测响应体逐字相符。
- **声明方式**：五条全部 `response_model=None` + `responses={200: {"model": X}}`，**没有一条**用 `response_model=X`。项目里 `test_contract.py::test_write_routes_disable_response_filtering` 对**全部**路由断言 `route.response_field is None`，`test_write_responses_describe_contract_shapes` 用 `set(expected) == write_routes` 断言「新增写路由必须登记」——这两条是真正承重的，本波新加的 5 条也确实登记进去了。聚合装配点塞的字段不会被静默截断。
- **重排走 `PUT /materials/order`，body 是整组完整顺序**：✓。校验是 `len 相等 且 set 相等`，这个组合在数学上也排除了重复 id（若有重复则 `|set| < |list| = |current| = |set(current)|`，矛盾），实测 `["m1","m1"]` 确实 422。
- **`duplicate_id` 是唯一性校验不是写入冲突**：✓ 走的是 `manuscript.DuplicateIdError` → 409 `duplicate_id`，与正文线同一个类，语义一致。
- **无 `expected_version` / 写入冲突 409 残留**：✓ 本波源码里零出现（仅正文线既有测试里作为「必须被拒绝」的负例出现）。
- 错误 detail 不泄漏作者内容：✓ 五种错误路径各塞一段中文正文进去，响应体里都搜不到。

---

## ④ `packageName` 不可改 —— **通过**（但守卫没测试）。

```python
class WorkPatch(StrictRequest):
    title: str
```

`StrictRequest` 是 `extra="forbid"`。实测：

| 请求 | 实际 |
|---|---|
| `PATCH /work {"title":"新名"}` | 200 `{"revision":n}`，title 落库 |
| `PATCH /work {"packageName":"x"}` | 422 `extra_forbidden` |
| `PATCH /work {"title":"y","packageName":"x"}` | 422 `extra_forbidden` |
| `PATCH /work {}` | 422 `missing title` |

前后 `load_work(pkg)["packageName"]` 不变（仍是包目录名）。`update_work_title` 的 SQL 只有 `UPDATE work SET title = ?`，没有第二个可写列。**符合 design 1.3。**

⚠️ 但**这条守卫本身没有任何测试**（变异 #12：给 `WorkPatch` 加上 `packageName` 字段，112 个测试照样全绿）。以后谁把它加回去都不会有人拦。见 ① 的补测清单第 8 条。

---

## ⑤ 种子入口 —— **三个都可用**，`sample` 没退化，`stress` 层级是真的。

### `sample_seed()` ✓

读 `backend/seed/sample_work.json`（本波**未改动**）：2 卷 / 8 章 / 6 节拍 / 10 时间节点 / 2 故事线 / 8 计划节点 / 11 textRef / 2 资料卡，正文 330 字。波 1 留下的 `backend/tests/test_seed.py` 9 条断言（含开头那段「空 seed 让整个套件恒真」的注释）仍然在守，**没有退回去**。

### `stress_seed()` ✓ 层级是真的

实际建包后 `load_work` 出来：

```
总节点 270 | 时间点 240 | 文件夹 30 | 根节点 6
深度分桶      {0: 6, 1: 24, 2: 240}
时间点深度     全部为 2
每个叶文件夹   恰好 10 个时间点（24 个叶文件夹 × 10）
前序遍历       sv0, sv0-a0, sv0-a0-t0, sv0-a0-t1, ...
title          压力测试
```

**不是拍平的 240 个根节点**，6×4×10 与实现方的说法一致。同包里还带着示例作品的 8 章 / 2 卷 / 2 故事线 / 8 计划节点 / 11 textRef / 2 资料卡，所以时间轴之外的界面也有东西可看。

### 空包 ✓

`python3 -m backend.seed <path>` → `title=未命名`、`revision=0`、13 个列表字段全空、`GET /work` 200 且 16 个键齐全。**是可用的空作品，不是崩溃也不是半成品。**

### CLI 入口（协调端要的文档素材）

```bash
python3 -m backend.seed <path>              # 空包，title = "未命名"
python3 -m backend.seed --sample <path>     # 《巡夜录》全量示例包
python3 -m backend.seed --stress <path>     # 压力包，270 时间节点 / 240 时间点 / 30 文件夹，title = "压力测试"
```

- `<path>` 是**位置参数**，`.navelstar` 目录路径。目录可以已存在（文件选择器场景），但里面不能已有 `work.sqlite3`。
- `--sample` 与 `--stress` **互斥**（`add_mutually_exclusive_group`），同时给会 argparse 报错退出。
- `--help` 里 prog 名显示成 `seed.py`（argparse 取 `sys.argv[0]`），不是 `python3 -m backend.seed`。
- 程序内等价入口：`backend.storage.seed_package(path, source_json=None)`（= `--sample`）、`backend.storage.sample_seed()` / `stress_seed()` 返回 seed dict、`backend.storage.create_package(path, seed)` 落盘。

---

## ⑥ 既有 110 个测试 —— **一条没挂、一条没改松**。

`git diff --numstat backend-backfill...bb-be-w4-materials`：

```
1  1  .trellis/tasks/.../task.json
49 0  backend/app.py
122 0 backend/materials.py
22 0  backend/seed.py
19 0  backend/storage.py
5  0  backend/tests/test_contract.py     ← 纯新增 5 行（往 expected 字典里登记 5 条新路由）
32 0  backend/tests/test_materials.py    ← 新文件
```

**两个测试文件的删除行数都是 0**，没有任何既有断言被改写或放松。全量 112 绿。

---

## 缺陷清单

### F1 —— `POST /materials` 只能追加到末尾，插到中间会 422、插到远处会留洞。【小问题 / 必须修】

`seeded` 包里已有 `m1@0`、`m2@1`。实测：

| 请求 | 实际 | 应该 |
|---|---|---|
| `POST /materials position=0`（在列表**顶部**新建一张卡） | **422 `material position is already used`** | 200，m1/m2 顺延 |
| `POST /materials position=1`（插到**中间**） | **422** | 200 |
| `POST /materials position=2`（追加到末尾） | 200 | 200 |
| `POST /materials position=99` | **200，落库 position 变成 `[0,1,2,99]`** | 200 或 422，但不能留洞 |

同一个包上，另外两条线的同类操作是对的：

```
POST /time-nodes  position=0（根层已占用） -> 200，根层 position 变成 [0,1,2,3]
POST /plan-nodes  position=0（根层已占用） -> 200
```

`timeline.py::create_time_node:140-148` 的做法是：读兄弟 → `ordered.insert(min(position, len(ordered)), node_id)` → `_park(...)` → 用临时 position 插入 → `_write_order(...)`。`plan.py:120` 则先校验 `0 <= position <= len(siblings)`。`materials.py::create_material:43` 是直接把客户端给的 position 原样 INSERT，撞了就翻译成 422。

两个后果：

1. **「在资料列表顶部/中间新建一张卡」这个普通 UI 动作会 422。** 前端能做的只有追加。
2. `[0,1,2,99]` 直接违反 `.trellis/spec/backend/database-guidelines.md`：「`position` is unique and contiguous among siblings — ... and the top-level `volume` / `story_line` / `material` lists」。**`material` 是被点名列出来的。**

而且它跟同文件里的 `delete_material` 自相矛盾——删除**是**会把 position 压实回连续的。

**修法**：照抄 `create_time_node` 的形状（读兄弟 → insert 到 `min(position, len)` → 逐 id 停放 → 写连续终值）。约 10 行，`BEGIN IMMEDIATE` 位置不用动。加一条测试：在 position 0 新建，断言其余卡片顺延且 position 连续。

### F2 —— `PATCH /materials/{id}` 传显式 `null` → **500**。【小问题 / 必须修】

```
PATCH /materials/m1 {"title": null}   -> 500 Internal Server Error
PATCH /materials/m1 {"useWhen": null} -> 500 Internal Server Error
PATCH /materials/m1 {"body": null}    -> 500 Internal Server Error
PATCH /materials/m1 {"title": ""}     -> 200   （空串是合法的，没问题）
```

成因：`MaterialPatch` 用 `str | None = None` 表示「没给」，但 `model_dump(exclude_unset=True)` 会**保留显式传进来的 `null`**，于是 `UPDATE material SET title = NULL`，撞上 `title TEXT NOT NULL` → `sqlite3.IntegrityError` 逃出 `update_material`（那里的 `except Exception` 只 rollback 后原样 re-raise），没有任何 handler 认领 → 500。

其余两条线同样输入的表现：

```
PATCH /story-lines/{id} {"title": null} -> 422 invalid_request（字段级 validator）
PATCH /plan-nodes/n1    {"title": null} -> 422 constraint_violated
PATCH /time-nodes/t1    {"title": null} -> 422 constraint_violated
```

**修法**：二选一——(a) 在 `update_material` 里把值为 `None` 的键当作「没给」剔掉（与「全字段可选」的契约语义一致，且 `NOT NULL` 列本来就没有「清空」这个语义）；或 (b) 捕 `sqlite3.IntegrityError` 翻成 `PackageError`。我建议 (a)：`null` 对一个 `NOT NULL` 列不是有意义的意图，应当在到达 SQL 之前就被挡住。约 3 行 + 1 条测试。

> 顺带：`PATCH /beats/{id} {"title": null}` 也是 **500**，同一个成因。那是**正文线既有的**洞，不在本波范围内，我不要求 Pi 修，单独报给协调端。

### F3 —— 测试覆盖不足。【小问题（条数多，但全是加测试）】

见 ① 的完整变异表与补测清单。

### F4 —— `seed.py` 的 `--sample` help 写着「(default)」，但不带 flag 的默认是**空包**。【小问题】

```
--sample    seed 《巡夜录》 (default)
```

实际 `seed = stress_seed() if args.stress else sample_seed() if args.sample else {"title": "未命名"}`——不给 flag 得到的是空包。

我判定**该改的是 help 文本**，不是默认行为：`create_package` 自己的默认 seed 就是 `{"title": "未命名"}`，PRD 的验收也是「新建一个空包，能得到可用的空作品」，空包做默认是自洽的。把 `(default)` 从 `--sample` 挪走、在 parser 的 `description` 里写明「不给 flag 建空包」即可。（协调端若想反过来把 `--sample` 变成真默认，也是一行——请明说。）

### F5 —— stress 包里没有任何对象指向新时间点，删除那一半压不到。【小问题 / 建议修】

`stress_seed()` 把示例作品全部 8 章、8 个计划节点、11 个 textRef 的 `timePointId` **一律置 None**（因为示例的 `t1..t5` 在新时间轴里不存在了）。实测建出来的包：`any(chapter.timePointId) == False`、`any(planNode.timePointId) == False`。

后果：这个包上删一个时间点，`DELETE /time-nodes/{id}` 的 `cleared` 与 `GET /time-nodes/{id}/delete-impact` **永远是全 0**。PRD 给这个种子写的用途是「让时间轴在真实量级下被**拖动、重排、删除**」——删除这一半在这个包上等于没被压到。

**修法**：不要全置 None，挑几个新 id 接上去（例如把 8 章分别指到 `sv0-a0-t0`…`sv1-a1-t3`，把 n8 的 5 个 textRef 指到不同的点）。一行 map 改成一个小映射表。

### F6 —— 行宽明显长过周边。【小问题（低）】

`materials.py` 有 11 行 >100 字符（最长 143）；`storage.py::stress_seed` 新增 4 行 >100（最长 **254**）。`backend/pyproject.toml` 配了 `line-length = 100`，但 ruff 没 `select` E501 所以不报——**lint 绿不代表符合配置**。

基线对照：`timeline.py` 最长 100、`aggregate.py` 95、`response_models.py` 82；base 分支的 `storage.py` 全文只有 1 行 >100，这波加到 5 行。`app.py` 本来就有 24 行超（路由装饰器），属既有情况。

不阻塞合并，但和周边代码风格不一致，建议顺手折行。

### F7 —— CLI 对已存在的包会打 traceback。【小问题（低）】

```
$ python3 -m backend.seed <已有包路径>
Traceback (most recent call last):
  ...
backend.storage.PackageError: a package already exists at the given path
```

建议 `except PackageError as exc: parser.error(str(exc))`。

### F8 —— `WorkPatch.title` 必填而 `MaterialPatch` 全可选。【观察，判定不用改】

契约通则写「部分更新 body 全部字段可选」。`WorkPatch` 只有一个字段，必填的实际效果是「空 body 直接 422」而不是「白白 bump 一次 revision」，行为上更好。同一文件里两个 patch 模型策略不同，建议加一行注释说明理由即可。**我判定不需要返修。**

---

## 范围说明（不是对 Pi 的意见）

本分支**只有后端**。PRD 的前端那一半没在这里：

```
$ grep -rn "fixture" frontend/src --include='*.tsx' --include='*.ts' | grep -v '\.test\.'
15 处，含 session.tsx:11 import { work as sampleWork } from "./fixture"
        session.tsx:260 new URLSearchParams(location.search).get("fixture") === "stress"
```

所以 PRD 里这几条验收标准**不能由本分支关闭**：受控 textarea、`session.tsx` 的 material 变更函数、`?fixture=stress` 运行时分支删除、运行路径不再 import `fixture.ts`。后端已经把它们需要的东西（四条 material 写路由 + 压力种子包）备好了。

`types.ts` 的 `revisions` / `context` / `candidates` / `analysis` / `thread` —— 后端选的是**给空数组**（`storage.py::_load_unowned_sections`，不建表），既有测试 `test_seed.py::test_cards_stay_empty_because_they_belong_to_the_other_tree` 在守。PRD 要求「把选择写进父任务 design」，**这一步没做**，需要有人补。

---

## 验证命令（只读地跑在 scratchpad 副本上）

```
ruff check backend   -> All checks passed!
mypy backend         -> Success: no issues found in 25 source files
python3 -m pytest backend/tests -> 112 passed, 1 warning in 4.76s
```

---

## 返修清单（交回 Pi，改完交回本评审复审）

必须改：

1. **F1** `create_material` 改成「读兄弟 → 插到 `min(position, len)` → 逐 id 停放 → 写连续终值」，照 `timeline.py::create_time_node`。+1 测试
2. **F2** `update_material` 把值为 `None` 的键当作「没给」剔掉（或捕 `IntegrityError` 翻 422）。+1 测试
3. **F3** 按 ① 的 11 条补测试；其中第 6 条（整组完整顺序）、第 8 条（`packageName` 被拒）、第 9 条（stress 层级按深度分桶）、第 10 条（三个 CLI 分支）**必须有**——这四条对应的正是本波最容易悄悄退化的四个承诺
4. **F4** 改 `--sample` 的 help 文本（或按协调端裁定改默认）

建议改：

5. **F5** stress 种子挑几个对象接回新时间点，让删除级联在压力包上也能被压到
6. **F6** 折一下 `materials.py` / `stress_seed` 里超过 100 字符的行
7. **F7** CLI 的 `PackageError` 走 `parser.error` 而不是 traceback

不用改：F8。

---

# 复审（第 2 轮）—— 返修提交 `0338eb2`

- 复审：Claude，2026-08-25
- 方法同上：`git archive bb-be-w4-materials` 到 scratchpad 新副本，md5 逐文件核对无漂移，实现方 worktree 全程未动

## 结论

**再来一轮就地返修。** 仍然是「小问题」，不是「改动过多」。

**实现侧全部通过**：两处必修缺陷都真修好了，修法正确，并且都被能证伪的测试锁住了。契约、并发、`packageName`、三个种子入口、既有测试——全部复核通过。

**测试侧还差 7 条**：我上一轮那份 11 条补测清单，做了 4 条（#6 #7 #8 #10）+ 半条（#11），**#1 #2 #3 #4 #9 五条没做**。其中 **#9（stress 层级）是你点名的必须项，而且情况比上一轮更糟**——旧的那条恒真断言被删掉了，但**没有任何东西接替它**，现在压力种子的层级完全没有断言。变异实测：把 240 个时间点全部拍平成根节点、30 个文件夹留成空壳，**116 个测试仍然全绿**。

## 1. 两处必修 —— 都通过 ✅

### F1 `POST /materials` 插入位置

`create_material` 已改成 `timeline.py::create_time_node` 的形状：读兄弟 → `ordered.insert(min(position, len(ordered)), id)` → 逐 id 停放到 `-1_000_000 - index`（跳过新 id）→ 新行以 `-1_000_000 - len(ordered)` 插入（与所有停放值不相交）→ 写连续终值。`BEGIN IMMEDIATE` 仍在读之前。

实测（起始 `m1@0, m2@1`）：

| 请求 | 上一轮 | 现在 |
|---|---|---|
| `position=0`（列表顶部） | **422** | **200**，positions `[0,1,2]` |
| `position=1`（中间） | **422** | **200**，positions `[0,1,2,3]` |
| `position=4`（末尾） | 200 | 200，positions `[0,1,2,3,4]` |
| `position=99`（越界） | 200，落库 `[0,1,2,99]` **留洞** | **200**，positions `[0,1,2,3,4,5]` **无洞** |
| `position=-1` | 422 | 422 |

最终顺序也是对的：`[顶部, 中间, m1, m2, 末尾, 越界]`。`database-guidelines.md` 点名 `material` 的「unique and contiguous among siblings」现在成立。

### F2 `PATCH /materials/{id}` 显式 null

`update_material` 现在把值为 `None` 的键当作「没给」剔掉，全空则抛新的 `MaterialConstraintError` → 422 `constraint_violated`（与 timeline 的 `time node update is empty` 同形）。

| 请求 | 上一轮 | 现在 |
|---|---|---|
| `{"title": null}` | **500** | 422 `constraint_violated` |
| `{"useWhen": null}` | **500** | 422 `constraint_violated` |
| `{"body": null}` | **500** | 422 `constraint_violated` |
| `{}` | 422 `invalid_package` | 422 `constraint_violated` |
| `{"title": null, "body": "改了"}` | — | 200，只写 body，title 原样保留 ✓ |

没有 500 了，`NOT NULL` 列写不穿了。

## 2. 变异矩阵重跑 —— 26 个变异，13 杀 / 13 存活，其中 3 个是等价变异

存活的 13 个里有 3 个**不是测试的洞**，是语义等价变异，我逐个证伪过，不该记账：

| 变异 | 为什么不算洞 |
|---|---|
| R6 去掉 `min(position, len(ordered))` | Python 的 `list.insert` 本身就 clamp（`[1,2].insert(99,'x') -> [1,2,'x']`），`min()` 是冗余的，改了行为不变 |
| R15 去掉 `delete_material` 的停放步骤 | 删除是**单调向下**重排号，永远不会撞 UNIQUE。200 轮 × 每轮 5 次随机删除实测 200/200 干净 |
| R19 `update_work_title` 去掉 `BEGIN IMMEDIATE` | 那个函数没有「先读后写」，两条 UPDATE 落在 pysqlite 的隐式事务里仍然原子；把全部 5 处换成 `BEGIN DEFERRED` 后，S5 并发探针照样 20/20 干净 |

所以**真实存活 = 10 个**，全部集中在测试，实现侧零存活。

### 你点名必须杀的四个

| 你点名的 | 变异 | 结果 |
|---|---|---|
| 掏空 `seed.py::main` | R24 | **killed** ✅ |
| 去掉重排的「整组完整顺序」校验 | R17 | **killed** ✅ |
| 把 `BEGIN IMMEDIATE` 挪到读兄弟之后 | R18（reorder） | **killed** ✅ |
| 给 `WorkPatch` 加回 `packageName` | R20 | **killed** ✅ |

四个都杀掉了。

⚠️ 但第三个只覆盖了 `reorder_materials` 一条：新加的 `test_material_reorder_starts_immediate_before_sibling_read` 用 `set_trace_callback` 断言 `traces[0]` 是 `BEGIN IMMEDIATE`、`traces[1]` 是 `SELECT`——只对 reorder 断言。把 `BEGIN IMMEDIATE` 从 `create_material`（R8）、`update_material`（R12）、`delete_material`（R16）挪到读之后，**116 个测试全绿**。正文线当初栽的正是「reorder 改了、create/update 忘了」这个形状，护栏现在只装在 5 条路径里的 1 条上。

### 上一轮的 13 个存活，现在 7 个被杀

**已关闭 ✅**：`update` 空 patch 守卫（R11）、`delete` position 压实（R14）、`reorder` 整组完整顺序（R17）、`reorder` 的 `BEGIN IMMEDIATE`（R18）、`WorkPatch` 的 `packageName`（R20）、stress 全挂一个文件夹（R21，被 `UNIQUE(parent_id, position)` 挡住，种子直接建不出来）、`seed.py::main`（R24）。

**仍然存活 ❌**：

| # | 变异 | 对应我的补测清单 |
|---|---|---|
| R1 | `_require_id` → no-op，ULID 校验没了 | #1 |
| R2 | `_ensure_unique_id` → no-op，重复 id 的 409 没了 | #2 |
| R3 | `create` 去掉服务端 `position >= 0` 校验 | #3 |
| R4 | `MaterialCreate` 去掉 `Field(ge=0)` | #3 |
| R9 | `update_material` 去掉 404 检查 | #4 |
| R13 | `delete_material` 去掉 404 检查 | #4 |
| R22 | **stress 种子拍平成 240 个根节点 + 30 个空壳文件夹** | **#9** |
| R8 | `create_material` 的 `BEGIN IMMEDIATE` 挪到读之后 | ②的全路径覆盖 |
| R12 | `update_material` 同上 | 同上 |
| R16 | `delete_material` 同上 | 同上 |

### R22 要单独说：这条比上一轮退了一步

上一轮我报的是「`assert len({parentId for points}) < 240` 是恒真的」。这一轮那行被**删掉了**，替换进来的是：

```python
assert any(chapter["timePointId"] for chapter in stress["chapters"])
assert any(node["timePointId"] for node in stress["nodes"])
```

那是 F5 的断言，不是层级断言。现在测试对 stress 层级只剩三个计数（`points == 240`、`folders == 30`、`timeNodes == 270`）。计数挡不住拍平：把 240 个点的 `parentId` 全设成 `None`、position 设成 `100+i`，文件夹原样留着，**116 全绿**。

我上一轮给的写法仍然有效，照抄即可：

```python
by_id = {n["id"]: n for n in stress["timeNodes"]}
def depth(n):
    d = 0
    while n["parentId"] is not None:
        n = by_id[n["parentId"]]; d += 1
    return d
assert Counter(depth(n) for n in stress["timeNodes"]) == {0: 6, 1: 24, 2: 240}
assert all(sum(1 for m in stress["timeNodes"] if m["parentId"] == f["id"]) == 10
           for f in stress["timeNodes"] if depth(f) == 1)
```

## 3. 每条新测试都能证伪 ✅

按你的要求逐条回退实现验证，6 条新测试**没有一条是恒真的**，每条都是至少一个变异的唯一杀手：

| 测试 | 被它杀掉的变异 |
|---|---|
| `test_material_crud_and_order_are_persisted` | R5（原样 INSERT）、R7（去掉停放）、R14（去掉压实） |
| `test_material_position_is_clamped_and_order_requires_complete_set` | R5、R17（整组完整顺序） |
| `test_material_patch_null_does_not_write_null_or_bump_revision` | R10（null 写穿）、R11（空 patch 白 bump） |
| `test_material_reorder_starts_immediate_before_sibling_read` | R18 |
| `test_work_title_rejects_package_name_and_seed_cli_runs` | R20、R24、R26（默认改成 sample） |
| `test_work_title_and_stress_seed_entrypoints` | R21、R23（timePointId 退回全 None）、R25（`--stress` 变成 sample） |

## 4. 你另外定的两条

### `--sample` help 文本 ✅

```
-  group.add_argument("--sample", action="store_true", help="seed 《巡夜录》 (default)")
+  group.add_argument("--sample", action="store_true", help="seed the 《巡夜录》 sample")
```

只改文本，默认行为没动：不带 flag 仍然建空包（`load_work(empty)["title"] == "未命名"`，且 R26「把默认改成 sample」会被测试杀掉，说明这条默认被锁住了）。

### stress 种子挂 timePointId ✅（按你写的验收标准通过）

改法：`chapters[0]`、`nodes[0]` 及 `nodes[0]` 的全部 textRef 指向 `sv0-a0-t0`，其余仍为 `None`。

实测压力包上的级联**确实能压到**：

```
GET  /time-nodes/sv0-a0-t0/delete-impact -> {"timeNodes":1,"planNodes":1,"textRefs":1,"chapters":1,"cards":0}
GET  /time-nodes/sv0-a0/delete-impact    -> {"timeNodes":11,"planNodes":1,"textRefs":1,"chapters":1,"cards":0}
GET  /time-nodes/sv0/delete-impact       -> {"timeNodes":45,"planNodes":1,"textRefs":1,"chapters":1,"cards":0}
DELETE /time-nodes/sv0-a0-t0 -> 200 {"revision":1,"deleted":["sv0-a0-t0"],
                                     "cleared":{"planNodes":["n1"],"textRefs":["ref-n1-1"],
                                                "chapters":["c1"],"cards":[]}}
```

你写的验收是「核实改了，并且压力包上删除级联确实能压到」——**两条都成立，我判定通过**。

一个观察，不是缺陷、我不要求改：240 个时间点里**只有 1 个**被引用（`sv0-a0-t0`），三处引用还都挂在同一个点上。所以随手拖删中间任意一个点，`cleared` 仍然是空的。示例作品手上有 8 章 / 8 个计划节点 / 11 个 textRef，摊到不同卷不同段的点上代价一样，覆盖面会宽很多。要不要摊开是你的判断，我这边按你定的标准已经算通过。

## 5. 契约 / 并发 / 既有测试 —— 全部复核通过

### 契约（重跑全部探针）

响应形状、声明方式（5 条全 `response_model=None` + `responses`）、`PUT /materials/order` 整组完整顺序、重复 id 走 409 `duplicate_id`、无 `expected_version` 残留、错误 detail 不泄漏正文——与上一轮一致，全部通过。两处**预期内**的错误码变化：`PATCH` 空 body / 全 null 从 `invalid_package` 变成 `constraint_violated`（新的 `MaterialConstraintError`，与 timeline 同形，更好）；`POST /materials` 撞位置从 422 变成 200 顺延（就是 F1 的修复）。

### 并发（重跑 + 重新证伪）

```
S1 同 id 并发 create ×6，40 轮        -> 40/40 干净
S2 同 position 并发 create ×6，40 轮  -> 40/40 干净   ← 语义变了，见下
S3 reorder‖create 交叉 ×4，40 轮     -> 40/40 干净
S4 delete‖reorder 交叉 ×4，40 轮     -> 40/40 干净
S5 并发 PATCH /work ×8，20 轮        -> 20/20 干净
```

S2 的判据我这一轮改了：上一轮的期望是「恰好 1 个成功、其余 422」，那是**旧行为**的期望。F1 修好之后，6 个并发的同位置 create **应该全部成功并依次顺延**——实测 6 个全 ok、position `[0..7]` 唯一且连续、零意外异常。这是比上一轮更强的结果，判据是我改的，不是实现方蒙混过关。

探针有效性重新证伪（把 5 处 `BEGIN IMMEDIATE` 全换成 `BEGIN DEFERRED`）：

```
S1 5/40  S2 0/40  S3 2/40  S4 14/40  S5 20/20
```

立刻转红，所以上面的绿是真的。（S5 在 DEFERRED 下仍然干净，正是 R19 那条等价变异的原因。）

### 既有测试

对 base 分支 `backend-backfill` 的累计 numstat：

```
5   0   backend/tests/test_contract.py
91  0   backend/tests/test_materials.py
```

**全仓测试文件删除行数 = 0。** 增量 diff 里那 4 行「删除」全部落在 `test_materials.py` 内部，而这个文件本身就是本波新建的——既有 110 条没有一条被删、改名、skip 或改松。唯一的 `pytest.skip` 是 conftest 里既有的 `types.ts` 缺失保护，本次未触发。

`116 passed`（110 + 6），`ruff check backend` / `mypy backend` 全绿。

## 6. 本轮返修清单（第 3 轮，交回 Pi）

必须改（全是加断言，实现一行都不用动）：

1. **R22 / 清单 #9** —— stress 种子的层级断言。旧的恒真断言删掉后没人接替，现在拍平成 240 个根节点全绿。用上面给的深度分桶写法。**这是你点名的必须项。**
2. **R1 / 清单 #1** —— `POST /materials` 非 ULID id → 422
3. **R2 / 清单 #2** —— `POST /materials` 重复 id → **409 `duplicate_id`**
4. **R3 R4 / 清单 #3** —— `POST /materials` `position: -1` → 422
5. **R9 R13 / 清单 #4** —— `PATCH` / `DELETE` 未知 id → 404（两条）
6. **R8 R12 R16** —— 把 `test_material_reorder_starts_immediate_before_sibling_read` 参数化到 `create_material` / `update_material` / `delete_material` 三条上。现在 5 条写路径只有 1 条有护栏，而正文线栽的正是「reorder 改了、create/update 忘了」

不用改：R6 / R15 / R19（语义等价变异）；stress 只锚 1 个时间点（按协调端定的验收标准已通过，是否摊开由协调端定）。

---

# 复审（第 3 轮）—— 返修提交 `713ff2f`

- 复审：Claude，2026-08-25
- 只跑点名的四处 + 变异矩阵；`materials.py` / `app.py` / `seed.py` 与第 2 轮**逐字节相同**（md5 一致），所以第 2 轮的并发结论原样成立，未重跑
- `120 passed`，`ruff check backend` / `mypy backend` 全绿

## 结论

**四处里三处通过，第 4 处（stress 引用摊开）没达到你自己写的验收标准。** 差一行 + 一条断言，仍是「小问题」。

变异矩阵 16 个：**14 杀 2 存活**（上一轮 26 个里 13 存活 / 10 个真缺口）。真缺口从 10 降到 **1**。

## ① R22 层级断言 —— 通过 ✅

新断言：

```python
children = {}
for node in stress["timeNodes"]:
    children.setdefault(node["parentId"], []).append(node)
roots = children[None]
folders = [n for n in stress["timeNodes"] if n["kind"] == "folder"]
assert len(roots) == 6
assert all(children.get(folder["id"]) for folder in folders)
```

按你说的**亲手拍平了一次**，另外又拍了两种别的形状，三种全红：

| 变异 | 结果 |
|---|---|
| **T1** 240 个点全设成根节点、30 个文件夹留成空壳（你点名的那个） | **killed** ✅ |
| T2 点提到深度 1（挂到卷下，24 个段文件夹清空） | **killed** ✅ |
| T3 拆掉嵌套，24 个段升成根（点仍挂在段下） | **killed** ✅ |

`len(roots) == 6` 挡住拍平，`all(children.get(folder))` 挡住空壳文件夹，两条合起来盖住了「层级看着在其实是平的」这一类。倒退修复了。

（同一行里还有一条 `assert len(roots) < 240`——被前一行 `== 6` 完全覆盖，是死断言。无害，不要求改。）

## ② `BEGIN IMMEDIATE` 护栏参数化 —— 通过 ✅

`test_material_writes_begin_immediate_before_first_read` 已 `@pytest.mark.parametrize` 到 `create` / `update` / `delete` / `reorder`。逐条挪到读之后：

| 变异 | 结果 |
|---|---|
| T5 `create_material` 的 `BEGIN IMMEDIATE` 挪到 `_ensure_unique_id` 之后 | **killed** ✅ |
| T6 `update_material` 挪到存在性检查之后 | **killed** ✅ |
| T7 `delete_material` 挪到存在性检查之后 | **killed** ✅ |
| T8 `reorder_materials` 挪到读兄弟之后 | **killed** ✅ |

四条全红。正文线栽的那个形状（reorder 改了、create/update 忘了）现在装不上了。

关于你说的「5 条路径要 5 条护栏」：第 5 条 `update_work_title` **没有「先读后写」**——它是一条盲写 UPDATE 加一次 revision 自增，两条 DML 落在同一个隐式事务里仍然原子。这正是我上一轮判为语义等价、你已认可不用再看的 R19（全部 5 处换成 `BEGIN DEFERRED` 后，S5 并发探针照样 20/20 干净）。所以 **4 条读-校验-写路径配 4 条护栏是对的数**，不是漏了一条。

## ③ 六条清单项 —— 通过 ✅

新加的 `test_material_id_position_and_unknown_entity_validation` 一条盖六项，逐条证伪：

| 变异 | 结果 |
|---|---|
| T9 `_require_id` → no-op | **killed** ✅ |
| T10 ULID 正则放宽到接受小写 | **killed** ✅（断言是具体的，不是「随便一个 4xx」） |
| T11 `_ensure_unique_id` → no-op | **killed** ✅ |
| T12 重复 id 从 409 `duplicate_id` 降级成 422 | **killed** ✅（唯一性校验没被当成写入冲突） |
| T14 `MaterialCreate` 去掉 `Field(ge=0)` | **killed** ✅ |
| T15 `update_material` 去掉 404 检查 | **killed** ✅ |
| T16 `delete_material` 去掉 404 检查 | **killed** ✅ |

七个变异全红，测试里每一段都独立杀掉了至少一个变异，没有恒真段落。

## ④ stress 引用摊开 —— **没达到你写的验收标准** ❌

改法是把 `"sv0-a0-t0" if index == 0 else None` 换成 `point_ids[index % len(point_ids)]`。

**这个 `%` 永远不会绕回来**：章 8 个、计划节点 8 个、textRef 11 个，全都远小于 240，所以 `index % 240 == index`——等于只取了 `point_ids` 的**前 11 个**，而 `point_ids` 是前序遍历出来的，前 11 个正好是同一个段文件夹里的连号。

实测：

```
引用总数 27（章 8 / 计划节点 8 / textRef 11）
命中不同时间点 11 / 240
命中的点  sv0-a0-t0 … sv0-a0-t9, sv0-a1-t0
按卷分布  {sv0: 11, sv1: 0, sv2: 0, sv3: 0, sv4: 0, sv5: 0}
按段分布  {sv0-a0: 10, sv0-a1: 1}   （共 24 段）
```

你写的验收是两句：「核实**摊到了多个点上**，且**随机挑几个点删都能压到级联**」。

- 摊到多个点上：✅ 从 1 个变成 11 个。
- 随机挑几个点删都能压到：❌ **随机取 20 个点，只有 1 个 `delete-impact` 非零**。全量扫 240 个点，只有 11 个（**4.6%**）删除时会清理引用，且全部集中在第 1 卷；第 2–6 卷一个都没有。

也就是说在压力包上随手拖删，95% 的情况 `cleared` 仍然是空的——和上一轮 1/240 相比是好转，但没到你要的「随机挑几个点删都能压到」。

**而且没有任何断言锁住它。** 变异 **T4**（把 `point_ids` 截成 `[:1]`，即退回上一轮的「只锚一个点」）—— **120 个测试全绿，SURVIVED**。测试里只有 `any(chapter["timePointId"])` / `any(node["timePointId"])`，一个点就能满足。这正是本树反复出现的「断言看着在、其实拦不住退化」。

### 修法（一行 + 一条断言）

把取模换成等距取样。我在评审侧模拟过（没有改实现方的文件）：

```python
# 章、计划节点、textRef 各自按自己的条数等距铺开
point_ids[index * len(point_ids) // count]
```

结果：

```
命中不同时间点 18 / 240
按卷分布  {sv0: 3, sv1: 3, sv2: 3, sv3: 4, sv4: 3, sv5: 2}   ← 6 卷全覆盖
按段分布  15 / 24 段
```

再补一条锁住它的断言（能杀掉 T4）：

```python
referenced = (
    {c["timePointId"] for c in stress["chapters"]}
    | {n["timePointId"] for n in stress["nodes"]}
    | {r["timePointId"] for n in stress["nodes"] for r in n["textRefs"]}
)
assert len(referenced) >= 15
assert len({p.split("-")[0] for p in referenced}) == 6   # 六卷都摸得到
```

## 变异矩阵总表（16 个）

**killed 14**：T1 T2 T3（层级）、T5 T6 T7 T8（`BEGIN IMMEDIATE` ×4）、T9 T10 T11 T12 T14 T15 T16（六条清单项）。

**survived 2**：

| 变异 | 判定 |
|---|---|
| **T4** stress 引用退回单点 | **真缺口**，见 ④ |
| T13 `create_material` 去掉领域层 `position >= 0` 校验 | **不记账**。HTTP 边界上 pydantic 的 `Field(ge=0)` 已经挡住（T14 被杀就是证据），去掉这层不改变任何 API 可见行为——与我上一轮判的 R6 / R15 / R19 同类。顺带一提：里面那句 `isinstance(position, bool)` 是够不着的死代码，pydantic 会先把 `true` 转成 `1` 再交给领域函数（实测 `{"position": true}` → 200，落在 position 1）。都不要求改。 |

真缺口从上一轮的 **10 个降到 1 个**。

## 既有测试 —— 仍然零改动 ✅

对 base 分支 `backend-backfill` 的累计 numstat：

```
5    0   backend/tests/test_contract.py
144  0   backend/tests/test_materials.py
```

**全仓测试文件删除行数仍然是 0。** 本轮只动了 `backend/storage.py`（stress 引用）与 `backend/tests/test_materials.py`（新文件）。唯一的 `pytest.skip` 是 conftest 里既有的 `types.ts` 缺失保护，本次未触发。`120 passed`（110 + 10）。

## 并发 —— 沿用第 2 轮结论 ✅

`materials.py` / `app.py` / `seed.py` 本轮**一个字节都没动**（对 `0338eb2` 逐文件 md5 相同），写入路径与事务边界完全未变，所以第 2 轮那份「180 轮全清 + 换 `BEGIN DEFERRED` 后 S1 5/40 / S2 0/40 / S3 2/40 / S4 14/40 立刻转红」的结论原样成立，未重跑。

## 第 4 轮清单（交回 Pi）

只剩一条：

1. **④ stress 引用摊开** —— `stress_seed()` 里把 `point_ids[index % len(point_ids)]` 换成等距取样（章 / 计划节点 / textRef 各按自己的条数），并补一条断言锁住覆盖面（现在 T4 退回单点仍然全绿）。

其余三处已通过，不用再动。

---

# 复审（第 4 轮 · 终审）—— 返修提交 `c4d79cd`

- 复审：Claude，2026-08-25。只跑第 4 轮那一条 + 它的证伪
- `120 passed`，`ruff check backend` / `mypy backend` 全绿

## 结论：**通过。可以合。**

## 那一条断言 —— 承重，两半都承重 ✅

改法：三组引用各给一个互质步长与错开的起点——章 `(index * 30) % 240`、计划节点 `(60 + index * 20) % 240`、textRef `(120 + ref_index * 5) % 240`。断言把三组引用并成 `referenced`，再逐个向上走到根拿到卷 id：

```python
assert len(referenced) >= 15
assert len(volume_ids) == 6
```

按你说的**退回集中在少数点上，逐种试**：

| 变异 | 结果 |
|---|---|
| **U8 完整退回第 3 轮状态**（三处步长全去掉，回到纯取模） | **killed** ✅ ← 你点名的那个 |
| U2 `point_ids` 截成 `[:1]`（退回第 2 轮的单点） | **killed** ✅ |
| U3 步长归零，27 条引用全挤到同一个点 | **killed** ✅ |
| U4 铺得开但全在第 1 卷（27 个不同点，一卷） | **killed** ✅ ← `volume_ids == 6` 那半承重 |
| U5 六卷都摸到但只有 6 个不同点 | **killed** ✅ ← `len >= 15` 那半承重 |
| U7 textRef 步长归零（全挤在 120） | **killed** ✅ |

两半各自被一个变异单独杀掉（U4 杀卷那半、U5 杀点数那半），不是靠另一半兜着——没有恒真的一半。

另外两个变异存活，我逐个量过，**不是缺口**：

| 变异 | 实测 | 判定 |
|---|---|---|
| U1 只把**章**那一行退回取模 | 不同点 **24**/240，覆盖 **6**/6 卷 | 只退化三组里的一组，另外两组仍把覆盖面撑住，聚合属性没被违反——是合规变体，不是漏网 |
| U6 只把**章**的步长 30 改成 1 | 不同点 **24**/240，覆盖 **6**/6 卷 | 同上 |

对照：现状 20/240、6/6 卷 → PASS；U8 全退回 11/240、**1**/6 卷 → FAIL。断言的判据和它要守的东西是对齐的。

## 压力包上的级联，实测确实压得到 ✅

```
全量：240 个时间点里 20 个删除会清理引用（8.3%，上一轮 11 个 / 4.6%）
按卷  {sv0:2, sv1:1, sv2:3, sv3:8, sv4:4, sv5:2}     ← 六卷全覆盖（上一轮 sv0 独占 11、其余为 0）
按段  15 / 24 段                                      ← 上一轮 2 段
24 个段文件夹里 15 个删除会清理引用
6  个卷文件夹里  6 个删除会清理引用
DELETE /time-nodes/sv3-a0-t0 -> 200
  {"revision":1,"deleted":["sv3-a0-t0"],
   "cleared":{"planNodes":["n3"],"textRefs":["ref-n1-1"],"chapters":["c5"],"cards":[]}}
```

一句实话，免得数字被误读：**单点层面「随机挑一个点删都能压到」在数学上到不了**。示例作品总共只有 27 个会引用时间点的对象（8 章 + 8 计划节点 + 11 textRef），上限就是 27/240 = 11.25%。现在 20/240 = 8.3%，是上限的 74%；把步长调到零碰撞最多也只到 11.25%，不会变成「多数点」。要再高只能给示例作品增写内容，那不是本波该做的事。

而**真实拖删多半是整段整卷地动**——那一层现在是 15/24 段、6/6 卷，你要的「压力包上级联确实能压到」在这个层面是实打实成立的。第 3 轮那个「第 2–6 卷一个都没有、随手拖删 95% 空」的结构性毛病已经没了。我判定达标。

## 只加了断言，没动实现 ✅

本轮 diff 只有两个文件：`backend/storage.py`（stress 引用的三个步长）与 `backend/tests/test_materials.py`。

`materials.py` / `app.py` / `seed.py` 与**第 2 轮逐字节相同**（md5 一致），写入路径与事务边界从第 2 轮起再没动过，所以第 2 轮那份并发结论（180 轮全清 + 换 `BEGIN DEFERRED` 后 S1 5/40 / S2 0/40 / S3 2/40 / S4 14/40 立刻转红）原样成立，未重跑。

`isinstance(position, bool)` 那句死代码没删——按约定不记账。

## 全波累计（`backend-backfill...c4d79cd`）

```
53   0   backend/app.py
137  0   backend/materials.py
22   0   backend/seed.py
39   0   backend/storage.py
5    0   backend/tests/test_contract.py
167  0   backend/tests/test_materials.py
```

**整个波 4 后端，全仓删除行数为 0。** 既有 110 条测试没有一条被删、改名、skip 或改松；唯一的 `pytest.skip` 是 conftest 里既有的 `types.ts` 缺失保护，本环境未触发。`120 passed`（110 + 10）。

## 四轮账目

| 轮 | 变异 | 真缺口存活 | 测试数 |
|---|---|---|---|
| 1（`ee7c984`） | 15 | 13 | 112 |
| 2（`0338eb2`） | 26 | 10（另 3 个等价变异） | 116 |
| 3（`713ff2f`） | 16 | 1（另 1 个等价变异） | 120 |
| 4（`c4d79cd`） | 8 | **0**（另 2 个合规变体） | 120 |

六个点名项的终态：① 测试覆盖 ✅ ② `BEGIN IMMEDIATE` 全路径 ✅ ③ 契约合规 ✅ ④ `packageName` 不可改 ✅ ⑤ 三个种子入口 ✅ ⑥ 既有 110 测试零改动 ✅。

**没有意见了。**

## 遗留（不阻塞本波，记给协调端）

1. `PATCH /beats/{id}` 传显式 `null` 仍是 500 —— 正文线既有的洞，已记成带触发条件的欠账。
2. PRD 的前端四条验收要由 `bb-fe-w4-materials` 关闭：受控 textarea、`session.tsx` 的 material 变更函数、删 `?fixture=stress`、运行路径不再 import `fixture.ts`。
