# 后端评审：波 2「正文与节拍」

评审对象：`bb-be-w2-manuscript-beats`，`1e54a1f` + `20e6952`（base `backend-backfill`）。
评审人：Claude（后端评审），2026-08-24。**未改动任何实现或测试。**

## 结论

**契约、单点、重叠校验、revision、不越界——五条硬要求全部通过。**
**测试面不够**：11 个变异里 **6 个存活**（整条重排路由、ULID 校验、PATCH 三个字段、范围边界、`range: null` 清空，删掉都不变红）。
另有 **1 个日常操作路径上的 500**：删一条节拍再加一条节拍就会撞唯一约束。
**跨线复查（问题 11）**：`database-guidelines.md:42` 的两条洞，**(a) 命中**（读兄弟在事务外，实测能让重排返回 200 却留下破洞），**(b) 不命中**（本线翻负是逐 id 精确的，结构上留不下负数；约 600 次并发请求实测 0 负数 0 未捕获异常）。

全部问题都是**小问题**，就地返修即可，**不需要开 `-r2`**。合计约 45 行实现 + 约 160 行测试；模块结构、契约形状、校验逻辑一处都不用重做。

## 怎么验的

我的评审 worktree 里没有实现代码。为了不碰实现方的 worktree、也不动 `.git/worktrees`，我把分支 `git archive` 导出到 scratchpad 的一份副本里跑。所有结论都是**亲手跑出来的**，不是读代码猜的；副本用完已确认与分支逐字节一致。

三条命令在副本上全绿：`ruff check backend` → All checks passed；`mypy backend` → 17 files, no issues；`python3 -m pytest backend/tests` → **56 passed**。

---

# 一、通过项

## ✅ 契约合规（评审点 3）

五条路由与 `write-api-contract.md` 逐字对上：`PUT /chapters/{id}/text`、`POST /chapters/{id}/beats`、`PATCH /beats/{id}`、`PUT /chapters/{id}/beats/order`、`DELETE /beats/{id}`。嵌套只有一层，没有 `/parents/{pid}/children/{cid}`。

- 响应**只有** `{revision}`，删除加 `deleted: [id]`。没有偷回显 entity——变异 M3（让 `save_chapter_text` 顺带回 `text`）**变红**。
- 全仓搜不到 `expected_version`，没有写入冲突 409。
- **id 重复的 409 判对了**：单独一个 `DuplicateIdError(PackageError)` → `{"error":"id_conflict"}`，与 schema 那条 409 分开，也与写入冲突无关。这是合法的唯一性校验，我不 judge 它。变异 M2（降级成普通 422）**变红**。
- 重排收的是**整组兄弟的完整顺序**。亲手试过：少给一个、混进别章的 id、塞重复 id，三种都被 422 挡掉，且失败后 position 不动。重放幂等（位置不漂，只是 `revision` 各自 +1，符合「每次成功写入自增」）。

## ✅ design 1.5 的单点（评审点 2）

`grep "UPDATE chapter SET text"` 全分支**只有一处**：`manuscript.py:69`，在 `save_chapter_text` 里。路由层零 SQL，只做请求校验和错误翻译。将来加修订确实只改这一个地方。**真单点，不是散在路由里。**

## ✅ 重叠校验在服务端（评审点 4）

亲手发过重叠请求，不是读代码：

```
POST /chapters/c3/beats  range {start:0,end:20}   （种子 b4 占 [0,37)）
  -> 422 {"error":"invalid_package","detail":"beat ranges must not overlap"}
PATCH /beats/{新建的}     range {start:100,end:110}（种子 b5 占 [39,103)）
  -> 422 beat ranges must not overlap
```

半开区间语义正确：`[105,242)` 之后接 `[242,250)` **允许**（相邻不算重叠）；PATCH 时正确排除自己。变异 M1（把 `_validate_no_overlap` 变成空函数）**变红**。

## ✅ `work.revision`（评审点 5）

每次成功写入在同一事务里 `+1` 并随响应下发。失败时**不动**——亲手验了三条失败路径（id 重复、章不存在、重排集合不对），`revision` 都停在原处。变异 M9（不自增）**变红**。

## ✅ 正文不泄露（评审点 6）

抽查了要求的三条路径的**日志**（`caplog` 开到 DEBUG），另外加了一条 pydantic 422：

| 路径 | 日志里的正文片段 |
| --- | --- |
| 保存失败（`PUT /chapters/nope/text`，body 里塞了一段真正文） | **0** |
| 重叠被拒 | **0** |
| id 重复 409 | **0** |
| body 类型错的 422 | **0** |

种子里所有 >8 字的正文片段、材料正文、节点正文都比对过，一条没漏；我特意注入的那段字符串也没进日志。

顺带一件好事：既有的 `test_no_module_logs_a_body_and_no_remote_sink_exists` 用的是 `BACKEND.glob("*.py")`，所以**新模块 `manuscript.py` 自动被那条禁字扫描覆盖**，不用改。

> 一条**不算违规**的提醒，留给以后：FastAPI 默认的 422 会把客户端传错的输入原样回显到**响应体**（`{"input":{...}}`）。本次任务明说「响应体按需可以带，日志一律不许」，所以这不是违规。但如果将来有人给 `TextBody.text` 加上 `max_length` 之类的约束，那条 422 就会把**整章正文**回显进响应。到时候要记得改成自定义 handler。

## ✅ 不越界（评审点 7）

diff 只碰了 `backend/app.py`、`backend/manuscript.py`、`backend/tests/test_manuscript.py`、`quality-guidelines.md`、`task.json`。整个 diff 里搜不到 `plan_node` / `text_ref` / `time_node` / `story_line`。**没有越界。**

## ✅ 既有 53 个测试没被改松（评审点 9）

7 个既有测试文件 + `conftest.py` 的 diff 是 **0 行**。53 → 56，纯新增。

---

# 二、问题

## 🔴 问题 1【小问题】删一条节拍再加一条 → HTTP 500

**这是日常操作，两次点击的距离。** 种子 c3 有 b4/b5/b6 在 position 0/1/2：

```
DELETE /beats/b5   -> 200 {"revision":1,"deleted":["b5"]}
                      剩下 b4@0, b6@2        ← position 出现空洞
POST /chapters/c3/beats {id:…, position:2}   ← 前端按 beats.length 算「加在末尾」
                   -> 500 Internal Server Error
```

`types.ts:38` 白纸黑字写着 beat 的 `position` 是 **"Unique and contiguous"**。`delete_beat` 只删行、不给幸存者重编号，空洞就留在那里。任何用数组下标算下一个位置的前端（也就是本项目的前端）必然撞上 `UNIQUE(chapter_id, position)`。

500 的直接原因见问题 3。

**建议**：在 `delete_beat` 的同一个事务里给同章幸存节拍重编号。`reorder_beats` 里那套「先写不相交的负数、再写连续正数」的手法现成可用。**外加一条测试**（删中间的 → 位置连续 → 再追加成功）。

## 🔴 问题 2【小问题】不传 `position` 恒等于 0，且「追加到末尾」是死代码

```python
position = int(beat.get("position", conn.execute(
    "SELECT COALESCE(MAX(position) + 1, 0) FROM beat WHERE chapter_id = ?", (chapter_id,)
).fetchone()[0]))
```

`BeatBody.position: int = 0`，而路由用的是 `model_dump()`（不是 `exclude_unset`），所以 `"position"` **永远在字典里**——那个 `COALESCE(MAX+1)` 分支**一次都不可能执行**。而且 Python 的 `dict.get(k, expr)` 会**先求值** `expr`，所以这条查不到用的 SQL 每次创建都白跑一遍。

实测：

```
POST {id:A, title:"一"}   -> 200         （落在 position 0）
POST {id:B, title:"二"}   -> 500         （又是 position 0，撞唯一约束）
```

于是现在是两头不落好：既没有「必须传 position」的保护，也没有「不传就追加」的兜底。

**建议二选一**（我不替你们定，由实现方/协调端选）：
- **A**：把 `position` 改成必填（`position: int`，无默认）。契约原话就是「完整 beat（含 ULID、position）」，少传就该 422。
- **B**：改用 `model_dump(exclude_unset=True)`，把追加兜底救活，并把那次 SQL 挪进真正需要它的分支。

## 🔴 问题 3【小问题】`sqlite3.IntegrityError` 没人接 → 500

position 撞车时抛的是 `sqlite3.IntegrityError`，它**不是** `PackageError` 的子类，所以三个 exception handler 一个都不接，直接 500 + 打 traceback。

（顺带确认：这条 traceback **不泄露正文**——Python 默认不打局部变量，SQL 参数不进日志。问题 6 的结论仍然成立。）

位置冲突是客户端可纠正的状况，应该回一个有类型的 4xx，不是 500。**建议**加一个 handler，或在 `create_beat` 里捕获后包成 `PackageError` 子类。

## 🔴 问题 4【小问题】11 个变异里 6 个存活——整条重排路由零覆盖

**这是逐条手跑的变异矩阵，不是读代码猜的。** 每一行都是把对应实现改坏之后重跑全量 56 个测试：

| 把实现改成 | 结果 |
| --- | --- |
| 去掉重叠校验 | 🔴 1 failed |
| id 重复 409 降级成 422 | 🔴 1 failed |
| 正文写入顺带回显 entity | 🔴 1 failed |
| DELETE 不再返回 `deleted[]` | 🔴 1 failed |
| `work.revision` 不自增 | 🔴 1 failed |
| **`reorder_beats` 整个掏空成 `NotImplementedError`** | 🟢 **56 passed** |
| **ULID 校验整条删掉** | 🟢 **56 passed** |
| **PATCH 丢掉 title / color / tailFollowing** | 🟢 **56 passed** |
| **范围边界校验删掉（`end > len(text)` 也放行）** | 🟢 **56 passed** |
| **PATCH 的 `range: null` 永不清空** | 🟢 **56 passed** |
| **`chapter.version` 不再自增** | 🟢 **56 passed** |

也就是说：**整条 `PUT /chapters/{id}/beats/order` 路由可以从代码里删干净，测试还是全绿。**

按你点名的几项逐条对：

| 要求覆盖的 | 现状 |
| --- | --- |
| 节拍重排的整组顺序 | ❌ **零测试**。实现是对的（我手验过），但没有任何测试守着它 |
| range 为 null | ⚠️ 只断言了返回的 `revision` 数字，**没回读过行**。M11 存活证明「永不清空」也能过 |
| 末尾跟随 | ⚠️ 同上，只 PATCH 了一次看 revision，没验落库、没验聚合里回来是 bool |
| 删除 | ⚠️ 验了 `{revision, deleted}` 形状，**没验行真的没了**，也没验剩下的位置（问题 1 就是从这个洞里漏出来的） |
| PATCH 的部分字段 | ❌ title / color 从未单独测过。M6 存活 |
| ULID 校验 | ❌ **零测试**。M5 存活 |
| 范围边界 | ❌ **零测试**。`end > len(text)`、`end <= start`、`start < 0`、以及 `end == len(text)` 应放行，都没测 |
| PATCH 上的重叠 | ❌ 只测了 POST 那条 |

还有一条**取样问题**：三个测试全都打在 `c4`——一个正文为空、一条节拍都没有的章。种子里真正有内容的 `c3`（303 字、3 条带范围的节拍）**从来没被碰过**。对着空章测重叠校验，等于对着空集合断言。

另外，`chapter.version` 我核实过**不是**违反 design 3.2：`types.ts:63` 明确写了「Bumped on every stored text write. Nothing sends it back yet」——自增就是基线契约要的行为，被自增的值也确实随读取下发（实测 0 → 2）。但**它同样没有测试**（M7 存活），而它是一条写在 `types.ts` 里的契约。

**建议补的测试**（每条我都已验证过「回退实现必然变红」，可直接照做）：

1. 重排：整组顺序落库 → 重放幂等 → 少给 / 混外章 / 塞重复 各自被拒 → 失败后位置不变 → 成功后位置仍连续。
2. ULID：小写、含 `I`/`L`/`O`/`U`、长度不对、空串，逐个 422。
3. PATCH 逐字段**回读行**：`range: null` 两列都清空、`tailFollowing` 经聚合回来是 `true`、title、color。
4. 范围边界四条，含 `end == len(text)` 必须放行。
5. PATCH 上的重叠被拒。
6. 删除后**回读**：行没了、剩余位置连续、紧接着追加成功（即问题 1）。
7. 对着 `c3` 的种子节拍做一遍重叠校验，别只用空章。
8. `chapter.version` 每次正文写入 +1，且随 `GET /work` 下发。
9. 写入路径的日志洁净度——PRD 验收里那条「抽查『章保存失败』这条日志，确认不含正文片段」目前**没有任何可执行测试**守着。挂进既有的 `test_no_content_leaks.py` 最省事。

## 🟡 问题 5【小问题】`quality-guidelines.md` 承诺了本分支没做到的覆盖

文件本身填得不错——**没有模板残留、没有空话**，三条命令是真命令且我实跑全绿，「每个级联删除都要有测试」**写死了两处**（Required Patterns 一处、Code Review Checklist 一处）。评审点 8 的这三问都通过。

但它自己写着：

> 新增测试必须能证伪实现：……写入、唯一 ID、范围边界、重排、revision、自增和失败事务均需覆盖。

对照问题 4 的矩阵：**唯一 ID（格式）、范围边界、重排、失败事务**四项都没覆盖。规范先于实现落地是好事，但落差要么补上测试、要么改措辞——不能让一份规范一上线就是假的。**建议按问题 4 补测试来消掉落差**，别改措辞。

## 🟡 问题 6【小问题】`TextBody` / `BeatOrder` 会默默吞掉 `expected_version`

```
PUT  /chapters/c4/text        {text:"abc",   expected_version:7}  -> 200 ✅ 被接受
PUT  /chapters/c3/beats/order {beatIds:[…],  expected_version:7}  -> 200 ✅ 被接受
POST /chapters/c4/beats       {…,            expected_version:7}  -> 422 extra_forbidden
```

四个 pydantic 模型里只有 `BeatBody` / `BeatPatch` 加了 `ConfigDict(extra="forbid")`。而 `expected_version` 恰恰是契约和这条线自己写的规范都点名**禁止**的字段。现在前端要是哪天把冲突保护长回来，服务端不会告诉它，只会静默忽略。

**建议**：给 `TextBody` 和 `BeatOrder` 补上同样的 `extra="forbid"`。两行。

## 🟡 问题 7【小问题】「节拍不存在」回的是 422 `invalid_package`

```
DELETE /beats/<已删掉的>    -> 422 {"error":"invalid_package","detail":"no such beat"}
PATCH  /beats/<不存在的>    -> 422
POST   /chapters/nope/beats -> 422
```

PRD 要求前端「失败则回滚本地状态并提示」。对那段代码来说，「这条节拍已经没了，去对齐」和「你的请求体有问题，这是个 bug」是两种处境，现在都以 `invalid_package` 的面目到达。而 `invalid_package` 这个 error code 用来说「节拍不存在」本身也名不副实。

**建议**：加一个 `NotFoundError(PackageError)` → 404，照着现成的 `PackageNotFoundError` 抄。三行。

## 🟡 问题 8【小问题】`app.py` 删掉了 12 行注释，其中两处是承重的

被删掉的：

```
- # This module is the composition root. Modules that register aggregate loaders
- # or cascade actions do so at import, so every one of them must be imported
- # here — a module nobody imports would have its cleanup silently skipped during
- # a cascade. `08-15` adds its card module to this list.
- from . import timeline as _timeline  # noqa: F401  (imported for its registrations)
```

`noqa` 后面那句「(imported for its registrations)」也一起没了。下一个来清理「这个 import 没人用」的人，会静默弄坏级联删除，而且现场不会留下任何提示。**`08-15` 的卡片模块马上要加进这张单子。**

```
- # Every handler interpolates only schema numbers and fixed validation
- # messages. Manuscript text, card descriptions and keys never reach a
- # response body (08-14-first-version-scope/prd.md:300 「日志与错误信息不得写出作品正文或密钥」).
```

这正是本 child 的 PRD 点名「最容易违反」的那条不变量。在**新增五条写入路由**的同一个提交里把它的说明删掉，方向反了。

另有无谓的格式改动：三处 `JSONResponse(...)` 被压成单行、`import uvicorn` 后面的空行被去掉——都是本线不需要改的代码，只是给 diff 添噪音。

**建议**：把这 12 行注释恢复，并顺手把新增的五条写入路由纳入第二条注释的表述范围。

## 🟡 问题 9【小问题·观感】16 行超过项目自己设的 `line-length = 100`

`app.py` 8 行（最长 125），`manuscript.py` 8 行（最长 133）。

ruff 之所以没报，是因为 `[tool.ruff]` 只设了 `line-length`，**从没 select 过 `E501`**，默认规则集 `E4,E7,E9,F` 不含它。也就是说这个限制目前根本没在执行。

**建议**：本线只需把这 16 行折一下。至于要不要给 `[tool.ruff.lint]` 加 `select = [..., "E501"]` 把限制真正打开——那是 base 分支的决定，**不该由这条线顺手改**。

## ⚪ 观察 10【不要求改】缩短正文会把已有节拍范围晾在正文之外

```
PUT /chapters/c3/text {text:"短"}   -> 200
落库仍是: b4 [0,37)  b5 [39,103)  b6 [105,242)   ← 正文现在只有 1 个字
```

`end <= len(text)` 这条边界只在**节拍写入**时校验，**正文写入**时不校验。于是库里可以存在一个 `create_beat` / `update_beat` 自己都会拒绝的状态。

**我不建议加服务端夹取**——PRD 明确把重对齐交给客户端的 `remapBeatRangesAfterTextChange`，服务端夹取会跟它打架。只建议在 `save_chapter_text` 里加**一行注释**点明这个不对称，免得下一个读到的人把它「修好」。

## 🔴 问题 11【小问题】跨线复查：`(a) 命中，(b) 不命中`

协调端从计划树线转来两条共享 spec 的洞（`database-guidelines.md:42`），要求对 `PUT /chapters/{chapter_id}/beats/order` 同查。**结论：(a) 命中且可确定性复现；(b) 这条线不命中，别照抄计划树线的结论。**

### (a) 读兄弟列表在事务之外 —— ✅ 命中

```python
def reorder_beats(...):
    with open_package(package_path) as conn:
        _chapter(conn, chapter_id)
        current = [r[0] for r in conn.execute("SELECT id FROM beat WHERE chapter_id = ? ORDER BY position", ...)]
        if len(beat_ids) != len(current) or set(beat_ids) != set(current):
            raise PackageError("beat order must contain exactly the chapter beats")   # ← 校验用的是事务外的快照
        with conn:                                                                     # ← 事务从这里才开始
```

而且**光把 SELECT 挪进 `with conn:` 不够**。我实测了协调端说的那条机制（Python 3.11.15，`isolation_level=''`）：

```
inside `with conn:` BEFORE any DML -> in_transaction = False
after a SELECT                     -> in_transaction = False   ← SELECT 不开事务
after the first INSERT (DML)       -> in_transaction = True
```

`with conn:` 只管出口的 commit/rollback，BEGIN 推迟到第一条 DML。所以必须**显式 `conn.execute("BEGIN IMMEDIATE")`**，再读兄弟、再校验、再写。

**实测后果**（把窗口临时撑到 0.6 秒，让时序确定；改动只在 scratchpad 副本里，已还原并逐字节比对过）：在窗口里落一条 `DELETE /beats/{中间那条}` ——

```
delete in window : 200 {"revision":6,"deleted":[…03]}
reorder result   : 200 {"revision":7}          ← 谎报成功
落库 positions   : [0, 1, 3, 4]                 ← 破洞，contiguous=False
```

重排**返回 200 说自己成功了**，实际是拿一份已经过期的快照做的校验，写完在 `position` 上留了个洞。客户端得到的是「一切正常」。

这个洞接着喂给**问题 1**：位置一旦不连续，前端按 `beats.length` 追加下一条就撞 `UNIQUE(chapter_id, position)` → 500。两个缺陷是同一条链。

### (b) 翻负的 WHERE 太宽 —— ❌ 不命中

这条线的翻负是**逐 id 精确命中**的，不是无差别翻负：

```python
conn.executemany("UPDATE beat SET position = ? WHERE id = ?", [(-1000000000 - i, bid) for i, bid in enumerate(beat_ids)])
conn.executemany("UPDATE beat SET position = ? WHERE id = ?", [(i, bid) for i, bid in enumerate(beat_ids)])
```

`WHERE id = ?` 只覆盖请求里带的那组 id，**不是** `WHERE chapter_id = ?`。翻负与还原在同一个事务里、覆盖同一组 id，于是：提交 → 每个 id 都拿到最终非负位置；回滚 → 一个都没翻。**结构上不可能留下负数**，并发插进来的行也不会被带下水——计划树线那 6 个负 position 的成因在这里不存在。

### 亲手跑的并发（不是读代码判断）

四组场景，各自 2–4 线程、约 600 次请求，全部经由真实 HTTP 路由：

| 场景 | 结果 |
| --- | --- |
| 2 建 + 2 重排，创建落在**被重排的位置区间内** | negative=0, dup=0, 重排 80/80 → 200 |
| 2 建 + 2 重排，创建落在区间**之上**（对照组） | negative=0, dup=0, contiguous ✅ |
| 4 线程**纯重排**互撞 | negative=0, dup=0, 160/160 → 200 |
| 1 删 + 2 重排 | negative=0, contiguous ✅ |

**四组全部：0 个负 position、0 个重复 position、重排路由 0 次未捕获异常**（没有 `IntegrityError`，也没有 `database is locked`）。与计划树线「13 个根节点里 6 个负数 + 86 个未捕获 IntegrityError」形成对照——**(b) 那条不要重复指派给本线。**

> 顺带一个自然跑出来的确定性结论：第一组里创建者往**已被占用**的 position 插入时，**80 次全部 500**。那不是并发问题，是问题 2 / 问题 3 的确定性表现——「在中间插入一条节拍」这个操作现在 100% 坏掉，跟并发无关。

### 建议

`reorder_beats` 开头改成显式 `BEGIN IMMEDIATE`，把 `_chapter` / 读兄弟 / 集合校验全部移进去，出口仍用现有的 commit/rollback。翻负那两行**不用动**——它已经是对的。另加一条测试：窗口里删掉一条后，重排要么失败要么留下连续位置，不许 200 + 破洞。

（`database-guidelines.md:42` 那两条 spec 本身归计划树线的实现方改，本线不重复指派。但本线修完之后，`reorder_beats` 就是那条 spec 修订版的现成样板。）

---

# 三、分流

| # | 问题 | 判定 | 大概工作量 |
| --- | --- | --- | --- |
| 1 | 删除留下 position 空洞 → 下次创建 500 | 小问题 | ~5 行 + 1 测试 |
| 2 | `position` 默认 0 / 追加是死代码 | 小问题 | ~2 行（二选一） |
| 3 | `IntegrityError` 没人接 → 500 | 小问题 | ~3 行 |
| 4 | 6 个变异存活；重排与 ULID 零覆盖 | 小问题 | ~150 行测试 |
| 5 | 规范承诺 > 实际覆盖 | 小问题 | 由 #4 一并消掉 |
| 6 | 两个模型漏了 `extra="forbid"` | 小问题 | 2 行 |
| 7 | 「不存在」回 422 而非 404 | 小问题 | ~6 行 |
| 8 | 删掉 12 行承重注释 | 小问题 | ~12 行 |
| 9 | 16 行超 line-length | 小问题 | 折行 |
| 10 | 缩短正文晾出旧范围 | 观察 | 1 行注释 |
| 11 | 重排读兄弟在事务外 → 200 谎报成功 + 破洞（(b) 不命中） | 小问题 | ~4 行 + 1 测试 |

**全部是「小问题」，就地返修，不需要 `-r2`。** 模块划分、单点、契约形状、重叠校验、revision 全对，一处都不用重做；返修合计约 40 行实现 + 约 150 行测试。改完请交回**同一个评审人**复审。

---

# 四、第二轮复审（返修 `f50ef69`）

2026-08-24，同一评审人。仍未改动任何代码；证伪时对 scratchpad 副本的临时改动全部还原并逐字节比对确认。

## 结论：**还有一条，不通过**

上一轮 11 条**全部修好并有测试守着**，变异存活数从 **6/11 降到 0/26**。但返修把 `BEGIN IMMEDIATE` **只加在了 `reorder_beats`**，`create_beat` / `update_beat` 的校验读仍在事务外——于是 PRD 那条硬要求「同一章内已标定范围互不重叠，服务端校验」**在并发下被击穿**，两个标签页同时拖范围 **19/40 轮**落库出现重叠。

修法就是它自己刚在 `reorder_beats` 用过的那一招，约 8 行 + 1 条测试。**判「小问题」，就地返修，仍不需要 `-r2`。**

## 逐条复核

### ✅ 复审点 1 —— 删除重编号 + 中间插入

```
c3 初始 : b4@0  b5@1  b6@2
DELETE b5 -> {"revision":1,"deleted":["b5"]}
删后    : b4@0  b6@1            ← 连续了（上一轮是 0, 2 破洞）
按 length=2 追加 -> 200          ← 上一轮这里必 500
```

「在中间插入一条节拍」：**20 次全部 422**（上一轮 80 次全部 500），消息是固定文案 `beat position or reference is already used`，不带约束原文。且正确流程可用——追加到末尾再整组重排，新节拍准确落在第 2 位，位置 `[0,1,2,3,4,5]`。

### ✅ 复审点 2 —— 并发，亲手重跑

上一轮那套确定性复现，同样的 0.6 秒窗口、同样在窗口里落一条 `DELETE`：

| | 上一轮 | 本轮 |
| --- | --- | --- |
| 窗口里的 DELETE | 200，立即穿插 | **200，阻塞 0.39 秒等写锁** |
| 重排返回 | 200（谎报成功） | 200（真成功，先提交） |
| 落库 positions | `[0, 1, 3, 4]` 破洞 | **`[0, 1, 2, 3]` 连续** |

`BEGIN IMMEDIATE` 在读之前拿到写锁，窗口关上了。

再跑 6 线程混合负载（2 建 / 2 重排 / 2 删，约 240 次真实 HTTP 请求）：

```
create 200:37  create 422:43   delete 200:43  delete 404:3   order 200:37  order 422:43
negative=0  dup=0  contiguous=True   未捕获异常=0   500=0
```

**每一种失败都是有类型的 4xx**，没有一个 500，没有负 position，没有重复 position。

### ✅ 复审点 3 —— trace callback 那条测试确实能证伪

那条测试用 sqlite 的 `set_trace_callback` 抓真实语句流，断言 `begin < chapter_read` 且 `begin < sibling_read`。三种拆法都让它变红：

| 把实现改成 | 结果 |
| --- | --- |
| 拿掉 `BEGIN IMMEDIATE` | 🔴 变红 |
| 降级成普通 `BEGIN`（deferred） | 🔴 变红 |
| `BEGIN` 挪到读兄弟之后（回到旧顺序） | 🔴 变红 |

不只锁住了「有没有 BEGIN」，连**锁模式**和**顺序**都锁住了。这条测试是真的。

### ✅ 复审点 5 —— 承重注释

composition-root 那段四行**逐字恢复**，`# noqa: F401  (imported for its registrations)` 的后缀也回来了。no-content 那段恢复（引文改成只留 `08-14-first-version-scope/prd.md:300` 出处），并新增一行 `# The write routes below follow the same no-content response constraint.` 把新增的五条写入路由纳进来。上一轮的格式噪音也回滚了。

顺带一处好的：新加的 `sqlite3.IntegrityError` handler 里写了 `del exc`，固定文案，**约束原文进不了响应体**。

### ✅ 复审点 6 —— 文件范围与共享文件

`git diff --name-only 20e6952..f50ef69` 正好四个文件，没有越界。整个 diff 里搜不到 `plan_node` / `text_ref` / `time_node` / `story_line`。

`storage.py` 只有 **+4 行**，是纯新增：

```python
class NotFoundError(PackageError):
    """A requested entity does not exist in an otherwise valid package."""
```

不改任何既有行为，放的位置也对（紧挨 `PackageNotFoundError`）。**对另两条线无功能影响。**

> 给协调端的合并提醒（不是缺陷）：这是共享文件上的新增。计划树线和时间轴线大概率也需要同一个 `NotFoundError`，三条线各加一份就会在同一处产生文本冲突。合并时挑一条先落，另两条改成直接用。

### ✅ 复审点 7 —— 既有测试

7 个既有测试文件 + `conftest.py` 的 diff 仍是 **0 行**。53 → 67，新增 14 条，纯加法。

### ✅ 变异矩阵：6/11 存活 → **0/26 存活**

上一轮存活的 6 个，全部变红：

| 上一轮存活的 | 本轮 |
| --- | --- |
| `reorder_beats` 整个掏空 | 🔴 3 failed |
| ULID 校验删除 | 🔴 变红 |
| PATCH 丢 title/color/tailFollowing | 🔴 变红 |
| `chapter.version` 不自增 | 🔴 变红 |
| 范围边界校验删除 | 🔴 变红 |
| PATCH `range=None` 不清空 | 🔴 变红 |

上一轮已红的 5 个无退化，另加 15 个针对返修新代码的变异（`BEGIN IMMEDIATE` 三种拆法、删除重编号三种拆法、`position` 恢复默认值、`IntegrityError` 不转 422、`NotFoundError` 降级、两个 `extra=forbid` 各拆一次、重排翻负跳过、集合校验删除、重叠只比 start、边界差一）——**全部变红**。

`ruff check backend` / `mypy backend`（17 files）/ `pytest`（**67 passed**）三条全绿。

## 🔴 唯一遗留：问题 12【小问题】`BEGIN IMMEDIATE` 只加了 `reorder_beats` 一处

`create_beat` 和 `update_beat` 的校验读仍在 `with conn:` **之前**：

```python
def update_beat(package_path, beat_id, changes):
    with open_package(package_path) as conn:
        row = conn.execute("SELECT b.chapter_id, c.text FROM beat b JOIN chapter c …").fetchone()
        if "range" in changes:
            _validate_range(rng, len(row["text"]))
            _validate_no_overlap(conn, row["chapter_id"], beat_id, rng)   # ← 事务外，过期快照
        …
        with conn:                                                        # ← 事务从这里才开始
```

这正是问题 11 的 (a)，只是换了个函数。后果比重排那次更直接：**PRD 的硬要求「同一章内已标定范围互不重叠——服务端校验，不只靠前端」在并发下不成立。**

实测，而且用的就是 PRD 自己写的那个场景（两个标签页；前端 `setBeatRanges` 走的正是 PATCH）：

```
两个标签页同时把各自的节拍拖到同一段，40 轮
  HTTP: {200: 59, 422: 21}
  >>> 落库出现重叠的轮次: 19/40      ← 首次击穿在第 2 轮
  例: 落库并存 (150,200) 与 (160,210)
```

**只要两个并发请求就能击穿，命中率接近一半。** 这不是要几十个线程压出来的边角情况。

`create_beat` 同样：6 线程抢同一段范围 150 次，**3 对重叠范围落库共存**（`(100,150)` / `(101,151)` / `(103,153)` 互相重叠）。

**建议**：照搬它自己刚在 `reorder_beats` 用过的写法——`with conn:` 里先 `conn.execute("BEGIN IMMEDIATE")`，再做 `_chapter` / 重复 id 检查 / `_validate_range` / `_validate_no_overlap`，然后写。`create_beat` 与 `update_beat` 各约 4 行。测试可以复用现成的 trace callback 手法（断言 `begin < 重叠校验的那次 SELECT`），也可以直接写并发断言。

> 附带一条**不要求改**的观察：重复 id 的检查同样在事务外，所以并发下理论上会走到 `INSERT` 的 `IntegrityError` 分支，返回 422 而不是契约要求的 409。我实测 8 线程同 id 并发创建是 **1×200 + 7×409**，没有复现——赢家先提交，其余都被事务外那次检查挡住了。修了上面那条之后这个理论窗口一并消失，不必单独处理。

## 分流

| # | 问题 | 判定 | 工作量 |
| --- | --- | --- | --- |
| 1–11 | 上一轮全部 | ✅ **已修，且有能证伪的测试守着** | — |
| 12 | `create_beat` / `update_beat` 的校验读仍在事务外，重叠保证被并发击穿 | 小问题 | ~8 行 + 1 测试 |

**就地返修，仍不需要 `-r2`。** 改完交回我，我只需重跑变异矩阵 + 那个两标签页拖范围的复现。

---

# 五、第三轮复审（返修 `c3dc8f6`）

同一评审人，仍未改动任何代码。scratchpad 副本上的临时改动全部还原并逐字节比对。

## 结论：**实现修好了，但两条新测试守不住它——不通过**

问题 12 的**实现**是真修好的，我用第二轮那两个复现逐字重跑确认。但新加的两条测试**拿掉 `BEGIN IMMEDIATE` 也不变红**，等于给这个修复配了一个假的护栏。差一行就对，见下。

## ✅ 实现确实修好了

第二轮那两个复现，逐字照搬重跑：

| 复现 | 第二轮 | 本轮 |
| --- | --- | --- |
| 两标签页同时拖范围，40 轮 | **19/40 落库重叠**（第 2 轮就中） | **0/40**，40×200 + 40×422 一胜一负完全串行 |
| 6 线程抢同一段范围，150 次 | **3 对重叠范围共存** | **0 对**，149 拒 1 过 |

再加一个第二轮没跑过的混合负载——8 线程建 / 改范围 / 重排 / 删，约 240 次请求：

```
create 200:48  create 422:12   patch 200:39  patch 404:13  patch 422:8
order 200:5    order 422:55    delete 200:47 delete 404:4
negative=0  dup=0  contiguous=True  重叠对数=0  未捕获异常=0  500=0
```

### ✅ 两个函数都改了（additional 1）

`create_beat` 与 `update_beat` **各自**都把 `_chapter` / 重复 id 检查 / `_validate_range` / `_validate_no_overlap` 关进了 `BEGIN IMMEDIATE`。不是又只改一个。

### ✅ 没有越界（additional 3）

`git diff --name-only f50ef69..c3dc8f6` 只有 `backend/manuscript.py` 和 `backend/tests/test_manuscript.py`。全分支 diff 里仍搜不到 `plan_node` / `text_ref` / `time_node` / `story_line`。既有 7 个测试文件 + `conftest.py` 的 diff 仍是 **0 行**，67 → 69。

`ruff` / `mypy`（17 files）/ `pytest`（**69 passed**）三条全绿。

### ✅ 无退化

第二轮 26 条变异里挑了 13 条关键项重跑（重叠校验、重复 id 409、ULID、PATCH 字段、`chapter.version`、`work.revision`、范围边界、`range=None` 清空、delete 重编号、边界差一、`NotFoundError`、重排集合校验、`position` 默认值）——**全部仍然变红**。换事务写法没弄坏任何既有保证。

## 🔴 问题 13【小问题】两条新测试不能证伪——差一行

**additional 2 的答案是否定的。** 逐个拆：

| 把实现改成 | 结果 |
| --- | --- |
| 只从 `create_beat` 拿掉 `BEGIN IMMEDIATE` | 🟢 **69 passed** |
| 只从 `update_beat` 拿掉 | 🟢 **69 passed** |
| **两个都拿掉** | 🟢 **69 passed** |
| `create_beat` 降级成 deferred `BEGIN` | 🟢 **69 passed** |
| `update_beat` 降级成 deferred `BEGIN` | 🟢 **69 passed** |
| `create_beat` 的 `BEGIN` 挪到校验之后 | 🟢 **69 passed** |
| （对照）`reorder_beats` 的 `BEGIN` 拿掉 | 🔴 变红，第二轮那条 trace 测试咬住了 |

也就是说：**问题 12 的修复可以从代码里整个删掉，69 个测试还是全绿。** 下一次有人重构这两个函数，护栏不会响——而这条线上一轮栽的正是这个跟头（`reorder` 改了、`create`/`update` 忘了）。

### 病灶：断言是对的，检查时机太早

```python
        second = pool.submit(second_client.post, ...)
        assert not second.done()          # ← 刚 submit 微秒级，必然 not done，恒真
        with calls_lock:
            assert validation_calls == 1  # ← 第二个线程还没来得及跑到校验
```

`validation_calls == 1` 正是该断言的东西——有锁时第二个请求会卡在自己的 `BEGIN IMMEDIATE` 上，永远进不了 `_validate_no_overlap`。但断言紧跟着 `submit` 就执行了，第二个线程连启动都未必来得及，所以有锁没锁都是 1。

而末尾那两条 `[200, 422]` 和「只落一条范围」也不解决问题：monkeypatch 的 `blocked_validate` **自己就制造了串行**（第一个调用者阻塞在调用 `original_validate` 之前），于是即使没有锁，第二个请求先校验先插入、第一个被放行后再校验就撞上——结果照样是一胜一负。**测试观察到的是自己那个桩的时序，不是数据库锁。**

### 证据：补上一个等待，它就立刻能证伪

我在两条断言前插入 0.3 秒（只改副本里的测试，已还原）：

| | 结果 |
| --- | --- |
| 实现不动 + 断言前等 0.3s | 🟢 **16 passed**（不抖，锁真的挡住了第二个请求） |
| 两个 `BEGIN IMMEDIATE` 都拿掉 + 等 0.3s | 🔴 **两条都失败** |

**建议**：把 `assert not second.done()` 换成一个有界等待，确认第二个请求在这段时间里**始终**没能进入校验，再断言 `validation_calls == 1`。轮询比 `sleep` 更稳，例如在 0.3–0.5 秒内反复确认 `validation_calls` 恒为 1（或用 `second.result(timeout=0.3)` 期待超时）。两条测试各改一行。

> 顺带一条**不是缺陷**的说明，免得下一轮误判：我拿掉 `create_beat` / `update_beat` 里的 `conn.rollback()` 时测试也不变红，但那是我的变异本身接近空操作——`open_package` 的 `finally: conn.close()` 会隐式回滚未提交事务（我实测确认：`BEGIN IMMEDIATE` + `INSERT` 后直接 `close()`，行数为 0）。所以那两行 `rollback()` 是防御性的冗余，**不需要为它补测试**。

## 分流

| # | 问题 | 判定 | 工作量 |
| --- | --- | --- | --- |
| 12 | `create_beat` / `update_beat` 的校验读在事务外 | ✅ **实现已修，实测 19/40 → 0/40** | — |
| 13 | 守它的两条新测试不能证伪 | 小问题 | 每条 1 行 |

**就地返修，不需要 `-r2`。** 改完交回我，我只需重跑那 6 条拆 `BEGIN IMMEDIATE` 的变异——它们必须变红。

---

# 六、第四轮复审（返修 `d8a9f7b`）—— **通过**

同一评审人，未改动任何代码；副本上的临时变异全部还原并逐字节比对。

## 结论：**通过，可以合。**

那 6 条拆 `BEGIN IMMEDIATE` 的变异，**5 条变红**；第 6 条存活，但我用对照实验确认它是**空操作变异**（我自己写坏的），不是覆盖缺口。详见下。

## 那 6 条变异

| 把实现改成 | 第三轮 | 本轮 |
| --- | --- | --- |
| 只从 `create_beat` 拿掉 `BEGIN IMMEDIATE` | 🟢 69 passed | 🔴 **1 failed**（posts） |
| 只从 `update_beat` 拿掉 | 🟢 69 passed | 🔴 **1 failed**（patches） |
| 两个都拿掉 | 🟢 69 passed | 🔴 **2 failed**（两条都红） |
| `create_beat` 降级成 deferred `BEGIN` | 🟢 69 passed | 🔴 **1 failed** |
| `update_beat` 降级成 deferred `BEGIN` | 🟢 69 passed | 🔴 **1 failed** |
| `create_beat` 的 `BEGIN` 挪到校验之后 | 🟢 69 passed | 🟢 69 passed ← 见下 |

**每条测试各自咬住各自那个函数**——只拆 create 只红 posts，只拆 update 只红 patches。不是两条测试重复守着同一处。

## 第 6 条为什么不算数

变异 6 只把 `_chapter(conn, chapter_id)` 那一次读移到锁外，**重叠校验仍在锁内**。所以：

- **变异 6 之下，重叠不变量仍然守住**：6 线程抢同一段范围 150 次 → **0 对重叠**（149 拒 1 过）。两条测试断言的正是重叠串行化，它没被破坏，测试保持绿是**正确行为**，不是漏网。
- 变异 6 唯一动到的是「`_validate_range` 用的 text 长度来自未加锁的读」。我做了对照实验——并发缩短正文 + 建带范围节拍，各 60 轮：

  | | 落库越界范围的轮次 |
  | --- | --- |
  | 变异 6 | 41/60 |
  | **未变异实现（对照）** | **37/60** |

  **两者没有差别。** 因为「节拍范围 ⊆ 章正文」这条性质本来就不跨正文写入维持——纯顺序对照即可证明：建好 `[300,390)` 再把正文缩到 10 字，范围原样留在那里，越界。这正是第一轮的**观察 10**，PRD 已明确把重对齐交给客户端的 `remapBeatRangesAfterTextChange`，我当时也明确建议**不要**加服务端夹取。

  既然这条性质本就不是持久不变量，那么给它喂数的那次读在锁内还是锁外，观察不到差别。变异 6 因此是空操作变异，与我第一轮写坏的 M11、第三轮的 R1/R2 同类。

## ✅ 确认点 1 —— 只改了断言，没顺手动实现

`git diff --name-only c3dc8f6..d8a9f7b` → 只有 `backend/tests/test_manuscript.py`。
`git diff` 对 `manuscript.py` / `app.py` / `storage.py` → **0 行**。实现逐字节未动。

改的就是两条断言各一行：

```python
-        assert not second.done()
+        assert all(validation_calls == 1 and not release_first_validation.wait(0.01) for _ in range(40))
```

## ✅ 确认点 2 —— 窗口既不脆也不慢

**绿的一侧连跑 12 次：12/12 通过**，耗时 1.21–1.36s，分布很紧。

而且它**结构上就不会抖**：第二个请求被锁挡在自己的 `BEGIN IMMEDIATE` 上，直到 `release_first_validation.set()` 才可能推进，所以 `validation_calls` 在这 0.4 秒里不可能变成 2。这不是赌时序，是等一个必然不发生的事件。

**红的一侧连跑 6 次：6/6 抓到**，每次两条都失败。窗口 0.4 秒对「无锁时第二个请求毫秒级就到校验」有约 100 倍余量。

代价：40 × 10ms × 2 条 = **0.8 秒**，全套从约 1.19s 涨到约 2.0s。这 0.4 秒是**必须烧掉**的——要证明「一段时间内始终没发生」就得等满这段时间，没有提前退出的余地。为一个真实并发缺陷的护栏花 0.8 秒，我认为划算，**不提意见**。

（失败路径慢，约 6–11 秒，来自 `wait(5)` / `result(timeout=5)` 那几个超时。那是失败路径，不影响日常。）

## 全线结论

| 轮次 | 结果 |
| --- | --- |
| 第一轮 | 10 个小问题 + 1 个观察；变异 6/11 存活 |
| 跨线复查 | `(a)` 命中并确定性复现，`(b)` 本线不命中 |
| 第二轮 | 前 11 条全修；变异 0/26 存活；新发现问题 12 |
| 第三轮 | 问题 12 实现已修（19/40 → 0/40）；但护栏不能证伪 = 问题 13 |
| **第四轮** | **护栏能证伪了，5/6 变红，第 6 条经对照实验确认是空操作变异** |

**通过。** 五条硬要求（契约、design 1.5 单点、服务端重叠校验、`work.revision`、正文不泄露）全部成立且都有能证伪的测试守着；不越界；既有 53 个测试全程一行未改，现 69 个。
