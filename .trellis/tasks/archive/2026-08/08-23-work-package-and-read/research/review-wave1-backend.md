# 波 1 后端交叉评审 — 结论

评审人：Claude（实现方 Pi）。分支 `work-package-and-read-be`，提交 `b3286a4`。
验证：`ruff check backend` / `mypy backend` / `python3 -m pytest backend/tests` 全绿，51 个测试。

**每条修复都做了证伪验证**：把修复回退掉，对应测试必然失败。回退后失败数依次为 A→20、B→3、C→3、D→4、E→1、F→2、G→5；全部恢复后 51 全过。

---

## 协调端的八条：逐条结论

### A. 种子是空的 — **确认，已修**

`sample_seed()` 原本返回一部没有任何内容的书。后果比"6 个测试空跑"更糟：`test_get_work_contract` 里 `all(set(ch) == {...} for ch in payload["chapters"])` 对空列表**恒真**，等于契约测试自证通过。

`backend/seed/sample_work.json` 现在是《巡夜录》本体，逐项对齐 `frontend/src/fixture.ts`：8 章、2 卷、6 个节拍、10 个时间节点、2 条线、8 个计划节点、11 处对应正文、2 张资料卡。`concepts`/`relations` 按要求留空（另一棵树的表）。

刻意保留了几个别扭的形状，因为它们才是会出错的地方：三层嵌套 `n1→n2→n7`、`n8` 的五处互不相邻对应正文（各带不同 `timePointId`）、空文件夹 `sf4`、`n6` 无对应正文但有故事时间、以及 `b2` —— 一个**范围为 null** 的节拍。

节拍范围按 design 1.3 存**已对齐到段落**的偏移（前端装载时的 `alignBeatRangesToParagraphs` 是迁移期产物，读取路径不该永远重对齐）。`test_stored_beat_ranges_are_already_paragraph_aligned` 断言的是"落在段落边界上且不回收前一个节拍的段落"这个**性质**，而不是复制那段 TS 的启发式——否则等于在 Python 里养第二份实现。

### B. 两个扩展点是死代码 — **确认，已修**

原样确实是"有个类、有个测试"：`load_work` 内联拼 dict，`cascade_registry` 无任何调用点，测试自己 `new` 一个。

- `load_work` 现在只做装配：八段各是注册在 `aggregate_assembler` 上的 loader（`SECTION_LOADERS`）。`test_a_later_module_can_add_and_override_sections` 走 HTTP 验证"后注册者在同名 key 上胜出"——这正是 `08-15` 覆盖 `concepts`/`relations` 占位的方式。
- 新增 `backend/timeline.py`：`delete_time_node` 是级联的真实调用点，一个事务里对每个待删节点调 `cascade_registry.clear_time_node`，然后删子树并 `revision + 1`。`time_node_impact` 是 design 3.3 的第一步（`cards` 恒为 0，形状先留着）。
- **我比任务书多做了一步**：任务书说"骨架立起来，波 2 填清理动作"，我把 design 4.3(3) 指定给本树的三条（`plan_node` / `text_ref` / `chapter` 的 `time_point_id` 清空）直接注册了。理由：留成空骨架的话，注册表仍然没有任何一条被真实数据验证过；而这三条是纯 SQL、行为等价于 `session.tsx:678` 的 `deleteTimeNode`，且**没有新增任何 HTTP 写接口**（prd「明确不做」守住了）。
- `backend/app.py` 现在显式 import `timeline`，并注明它是组装根。这条很要紧：注册发生在模块 import 时，**没人 import 的模块，它的清理会在级联里静默不执行**。`08-15` 的卡片模块必须加进同一处。

### C. `UNIQUE(parent_id, position)` 在树根处是空约束 — **确认，已修**

实测过：两行 `(NULL, 0)` 可以同时插入。fixture 里 `sf1`/`sf2`/`sf4` 全在根层，正好落在失效区。

修法选了**部分唯一索引**，不是哨兵值：

```sql
CREATE UNIQUE INDEX ux_time_node_root_position    ON time_node(position)          WHERE parent_id IS NULL;
CREATE UNIQUE INDEX ux_plan_node_root_position    ON plan_node(line_id, position) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX ux_chapter_no_volume_position ON chapter(position)            WHERE volume_id IS NULL;
```

选它是因为哨兵值要改数据模型（`parent_id` 从"可空"变成"有个魔法值"），外键、DTO、前端建树三处都得跟着知道这个约定；部分索引只在 schema 里多三行，读写路径一行不用改。

已写进 `.trellis/spec/backend/database-guidelines.md`，连同**同级重排的中间状态**：一个事务内先把受影响行搬到不相交的负区间（`position = -1 - position`），再写最终连续位置；不许逐行从旧位置直接跳到新位置，也不许为了让重排通过而摘掉约束。波 2 三条线照这一份做。

### D. 打开不存在的包会静默创建 — **确认（有一处补充），已修**

实测：`load_work` 打错路径**确实报了错**（`PackageError: package has no work record`），但**目录和 `work.sqlite3` 已经被建出来了**。所以准确的说法是"报错 + 留下垃圾"，而不是"返回一部空书"——不过 `seed_package` 走同一条路径，打错一个字就是**静默造出一整部新书**，危害与协调端的判断一致。

现在拆成两个操作：

| | 函数 | 行为 |
|---|---|---|
| 打开 | `connect` / `open_package` / `load_work` | 必须已存在，否则 `PackageNotFoundError` → **HTTP 404**。只补建 `derived/`（它按定义可重建，作者有权删） |
| 新建 | `create_package(path, seed)` | 已存在则拒绝；中途失败会把自己建的东西删掉 |

顺带把 `PackageNotFoundError` 单独映射成 404，与 422「包存在但不可用」分开——两者对作者是两件事。

### E. `_migrate` 的 `None[0]` — **确认，已修**

实测复现 `TypeError: 'NoneType' object is not subscriptable`。现在给出明确原因（"package is incomplete: work.sqlite3 has no work record"）。

同时堵了上游：`create_package` 在种子失败时删除半成品，所以这条路径从"常见"退回"只有外部损坏才可能"。

### F. 章的跨卷顺序按 `volume_id` 字符串排 — **确认，已修**

改成按卷的 `position` 排（`LEFT JOIN volume` + `ORDER BY (v.position IS NULL), v.position, c.position, c.id`），无卷章节排最后，与 `buildNarrativeOrder`（`frontend/src/model.ts:141`）一致。测试用 `01JZZZ`/`01JAAA` 两个卷 id（字典序与 position 相反）证伪。

**顺带核了 `time_node` / `plan_node` 的排序**：前端 `buildTimeOrder`（`frontend/src/model.ts:58`）自己按 `parentId` + `position` 建树，所以就算后端乱序它也能还原——**够用**。但原来的 `ORDER BY parent_id, position` 同样是按 id 字符串分组，ULID 之后 DTO 里的顺序会变成随机。改成先序遍历返回（`_preorder`，孤儿与环追加在末尾，与前端同规则），让数组顺序本身有意义而不是碰巧对。

### G. `revision` 取了没下发 — **确认，已修**

`_load_meta` 现在返回 `revision`，随每次读取下发。结构性写入（`delete_time_node`）会 `+1`。

**这条有一个跨树后果**：design 1.4 列举的 `types.ts` 改动**没有** `Work.revision`（1.4 早于 3.2 的结论）。所以这是 DTO 里唯一一个没被任何已批准清单点名的字段。已单独写进 `research/dto-vs-types-ts.md` 交给前端那半，不要让人踩。

### H. 没有提交 — **已完成**

`b3286a4` 提交到 `work-package-and-read-be`。未合并、未碰 `main`。

---

## 独立评审：另外查的五项

### 1. `GET /work` 在有真实数据之后能否填满 `Work` — 能，但有三处 `types.ts` 欠账

`test_top_level_shape_tracks_types_ts` **从 `frontend/src/types.ts` 里解析** `Work` 的字段名再比对，不是抄一份常量；`test_every_row_carries_every_field` 在真实行上逐字段对每一类实体，并断言 `chapters`/`timeNodes`/`nodes` 非空、节拍数 6、对应正文数 11——即"空数据也能过"这条路被堵死了。

后端服务的是 design 1.4 批准的目标形状，`types.ts` 还没跟上，差异三处（前端那半的活，已整理成 `research/dto-vs-types-ts.md`）：`Beat` 换成 `{position, range: BeatTextRange | null, color, tailFollowing}`；五个类型补 `position`、`Chapter` 补 `version`；`Work` 补 `revision`。

另外加了一条 `test_seeded_package_ships_no_orphan_references`：种子里所有 `timePointId` 必须指向**时间点而非文件夹**（`types.ts:24-27` 说文件夹是一段时间、不是一刻，永远不能被选为对应时间）。

### 2. 五份 spec 是否条条指向真实文件/命令 — 修了两处错引

markdown 链接 0 处失效；引用的命令逐条实跑过（`ruff` / `mypy` / `pytest` 整套与两个子集、`python3 -m backend 包 --port` 起服务 + `curl /work` + `/openapi.json`）。

**发现两处错引，已改**：`08-14-first-version-scope/prd.md:250` 实际内容是"多版本的卡按顺序词给出"，**不是**"日志与错误信息不得写出作品正文或密钥"——后者在 **`:300`**；"不建设遥测"在 **`:57`** 而不是 `:45`。原 spec 从 design 抄了行号没核。现在引用处一并附上原文，行号漂了也看得出来。

> **要 CONTROL 处理**：`08-23-backend-backfill/design.md` 第 6 节仍写着 `prd.md:250`，那份文件不在我的可动范围内。

### 3. 「不得写出正文或密钥」在代码里怎么保证 — 从一句话变成可执行断言

`backend/tests/test_no_content_leaks.py` 把作品里每个章节段落、资料正文、计划节点正文抽出来当作"禁止出现的串"，然后断言它们不出现在：包路径打错的 404 响应、schema 过新的 409 响应、seed 失败的异常消息、以及 `DEBUG` 级别捕获的全部日志里。同时**反向断言 200 响应里确实有正文**——否则这个测试会因为"作品是空的"而假过。三条错误路径都抽查过，没有漏出。

另加一条结构性断言：`backend/*.py` 不含 `request.body` / `response.body` / `logging.basicConfig` / `sentry` / `telemetry`，`requirements.txt` 不含常见远端 sink。这是把 logging spec 自称的"靠架构保证"真的变成会红的测试。

**一处诚实的缺口**：uvicorn 的 access log 会记下请求行，`GET /work?package=/Users/…/巡夜录.navelstar` 因此会把包路径（从而作品**标题**）写进本机终端。不涉及正文、不出本机，暂时接受，已写进 logging-guidelines 并给了两条出路（换掉 query string 传参，或配 uvicorn 的 formatter）。

### 4. 交接物是否够 `08-15` 照着接 — 重写了

原版三节偏"目录说明"，改成照着能接的形态：包布局（含打开 vs 新建两张表）、迁移分三步（写 `_migration_2` → 注册 → 抬 `CURRENT_SCHEMA_VERSION`）、级联钩子给了**可直接抄的代码块**，并补了原来没有的三条要紧提醒——注册发生在 import 时所以必须进组装根、动作跑在调用方事务里（抛异常整个删除回滚）、初始描述永不受影响。另加第 4 节讲聚合装配怎么覆盖占位，第 5 节讲种子里为什么没有 5 张概念卡和 2 条关系（表是他们的，落地时把种子补全）。

### 5. `FutureSchemaError` 的 409 — **判定合适，不改**

理由：客户端改请求解决不了，所以 4xx 本身就别扭；但这也不是服务端故障，5xx 更不对。RFC 9110 §15.5.10 把 409 定义为"与目标资源当前状态冲突"——目标资源就是这个包，它的 `schema_version` 确实与本 build 能服务的版本冲突，这个读法立得住。更实际的是：前端分支依据是 `error: "unsupported_schema"` 这个字符串，不是数字，所以改号不带来任何行为收益，却会作废已经交出去的 spec、交接物和前端在途的工作。理由写进了 `error-handling.md`。

---

## 我自己拍的决定（记账，不需要拍板）

1. **种子落地为进版本库的 JSON**（`backend/seed/sample_work.json`），不是 Python 字面量。数据与代码分开，`create_package(path, seed)` 也就自然接受任意种子，测试可以造小包验排序。
2. **章的 `position` 按卷内从 0 连续**（不是全书全局序号）。`UNIQUE(volume_id, position)` 的语义本来就是"卷内"，前端也按卷分组。已写进 database spec。
3. **级联的三条清理动作现在就注册**（见 B）。
4. **新增 `PackageNotFoundError` → 404**，与 422 分开。
5. **树以先序返回**（见 F）。
6. **`backend/tests/__init__.py`**：测试成为包，`conftest` 里的共享 helper 可以被 `from .conftest import` 引用。`_migration_1` 之外没有别的影响。
7. **`create_package` 失败即自毁**：半个包比没有包更糟，也顺带把 E 那条路径从"常见"降到"外部损坏"。
8. **`chapter.version` 列保留但不做乐观锁**。design 1.2/1.4 要这个字段、design 3.2 明确不做冲突保护，两者不矛盾：列在、值下发、没有任何一条路径读它做判断。已在 `dto-vs-types-ts.md` 写清楚，免得前端以为要实现冲突提示。
