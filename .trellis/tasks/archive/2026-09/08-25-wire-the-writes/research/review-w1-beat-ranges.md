# 评审 · 波 1 BE · 批量节拍范围端点

- **被评审对象**：`0ca8cee` feat(backend): add atomic beat range batch writes（208 行纯新增，5 文件）
- **评审分支**：`wtw-be-w1-beat-ranges-review`（worktree base 即该 commit）
- **依据**：`08-25-wire-the-writes/design.md` §3.1【已批准 B】；`spec/guides/can-this-check-fail.md`；`spec/backend/error-handling.md`
- **评审者**：froyo（Claude）2026-08-28
- **结论**：**通过。8 条必查全部确认，无阻断项。** 4 条低优先观察见 §3，均可留到后续波次。
- **评审者未改动任何实现或测试代码。** 变异实验全部即用即还，收尾 `git status` 干净、`git diff` 为空（见 §4）。

---

## 1. 验证命令

在还原后的干净树上：

```
ruff check backend      → []            （0 issue）
mypy backend            → No issues found
python3 -m pytest backend/tests → 128 passed
cd frontend && npm run api:check → src/api/schema.ts matches the backend's OpenAPI document.
```

---

## 2. 必查清单逐条

### 2.1 整组落库真的在一个事务里 —— ✅ 确认（变异证明）

`manuscript.py:128-167`：`open_package` 内 `BEGIN IMMEDIATE`（129）→ 全部写入（148-158）→ 校验（159-162）
→ `_bump_revision`（163）→ `commit`（164），`except` 分支 `rollback` 后 re-raise（165-167）。与
`create_beat` / `update_beat` 是同一套写法，非新发明。

**变异 M1**：在 `executemany` 之后、校验循环之前插入一行 `conn.commit()`（把整组落库拆成
「先提交再校验」）。

```
FAILED test_batch_beat_ranges_validates_overlap_after_all_updates
  test_manuscript.py:430: assert [beat["range"] for beat in _beats(seeded, "c4")] == [...]
  AssertionError: At index 0 diff: {'start': 0, 'end': 11} != {'start': 0, 'end': 10}
```

被拒绝的批次把 `end: 11` 留在了库里 —— 回滚断言确实有力。测试 3 是守事务边界的那一条。

**附带变异 M4**：删掉 `except` 里的 `conn.rollback()`（166 行），**128 全绿**。原因是
`open_package`（`storage.py:249-254`）在 `finally` 里 `conn.close()`，SQLite 关连接时自动回滚未提交事务。
即：*回滚这个行为* 被测试守住了（M1 证明），但 *`conn.rollback()` 这一行本身* 没有测试守。
这不是本次改动的缺陷 —— `create_beat` / `update_beat` 完全同形，且一旦将来 `open_package`
改成连接复用/池化，这行就是唯一的安全网。**建议保留，不必补测试**，只需知道它是靠模式一致性而非
断言撑着的。

### 2.2 校验在整组落定之后跑 —— ✅ 确认（变异证明，最要紧的一条）

`manuscript.py:159-162` 的注释说明了意图，代码也确实如此：`executemany` 先把整批写进事务，
`_validate_no_overlap` 再逐个比对 —— 此时它看到的「其余节拍」已经是新值。

**变异 M2**（按题述回退为逐条校验）：把 `manuscript.py:148-162` 整段换成
「`for beat_id, value in validated:` → 先 `_validate_no_overlap` → 再单条 `UPDATE`」。

```
FAILED test_batch_beat_ranges_moves_adjacent_boundaries_atomically
  test_manuscript.py:383: assert client.put("/chapters/c4/beat-ranges", json=moved_right).json() == {"revision": 4}
  AssertionError: assert {'detail': 'beat ranges must not overlap', 'error': 'invalid_package'} == {'revision': 4}
```

**变异 M3**（另一种错法：整批一起校验，但比的是旧行 —— 把 159-162 的循环整体移到 `executemany` 之前）：

```
FAILED test_batch_beat_ranges_moves_adjacent_boundaries_atomically
  test_manuscript.py:383  （同一行，同一个 422）
```

两种「校验早于落定」的写法都被 `test_batch_beat_ranges_moves_adjacent_boundaries_atomically`
挡下。**这条测试守的就是这件事。**

值得记一笔：变异 M2 下，`test_batch_beat_ranges_validates_overlap_after_all_updates` **仍然全绿** ——
它期待 422，逐条实现也给 422，只是理由不同。所以那条测试不是第 2 条的守卫，别把它的绿当成证据。

### 2.3 双向边界移动都真的被覆盖 —— ✅ 确认（两个方向各自变红）

`test_manuscript.py:381-395` 一个函数里覆盖了两个方向：右拖（`moved_right`，边界 10→14，第 383 行）
与左拖（`moved_left`，边界 10→9，第 390 行）。**两条断言各自有力，且由不同的错误实现触发：**

| 变异 | 右拖 (10→14) | 左拖 (10→6) | committed 测试红在 |
|---|---|---|---|
| M2 逐条校验，按请求顺序 | 422 | **200** | `:383`（右拖那行） |
| M5 逐条校验，倒序遍历 | **200** | 422 | `:390`（左拖那行） |
| M3 整批校验但比旧行 | 422 | 422 | `:383` |

（表中两列是下述只读探针用的对称场景；committed 测试里左拖是 10→9，同向同理。）

M5 = 把 M2 的 `for ... in validated` 改成 `for ... in reversed(validated)`，正是 design §3.1 里
「A 路线（客户端排顺序）写反了」的形状。方向探针（`scratchpad/probe_direction.py`，纯只读、不入库）
输出：

```
M2:  drag boundary RIGHT (10->14) -> 422 beat ranges must not overlap
     drag boundary LEFT  (10->6)  -> 200 {'revision': 4}
M5:  drag boundary RIGHT (10->14) -> 200 {'revision': 4}
     drag boundary LEFT  (10->6)  -> 422 beat ranges must not overlap
```

这正是任务书要的那个反证：**只测一个方向确实等于没测** —— 每个方向单独都有一个能骗过它的错误实现。
committed 的测试两个都有，两个都能红。✅

### 2.4 没有偷加 migration —— ✅ 确认

`git show --stat 0ca8cee` 只动 5 个文件，`backend/storage.py` 不在其中；
`CURRENT_SCHEMA_VERSION` 仍是 `storage.py:18` 的 `2`，`_migrate` 未新增分支，仓库无 migrations 目录/`.sql`。
本端点是纯加法，不碰 schema，不与占用 2 号的那棵树冲突。

### 2.5 错误与日志里不含正文片段 —— ✅ 确认

新增代码抛出的全部消息是定值字符串，无任何插值：
`"beat ranges must not contain duplicate ids"` (138)、`"beat ranges must contain exactly the chapter beats"` (140)，
以及复用的 `_validate_range` / `_validate_no_overlap` / `_bump_revision` 的既有定值消息。
`manuscript.py` 全文无 `logging` / `print`；`_chapter` 取出的 `text` 只被 `len()` 用掉（145），
不进任何消息。响应体走既有 `PackageError → 422 {"error":"invalid_package","detail":…}` 处理器
（`app.py:260-263` 一带），未新增 handler。

按 `spec/backend/error-handling.md`「Add a case there whenever you add a handler」—— 本次**没有新增
handler**，只复用既有的，因此 `test_no_content_leaks.py` 不需要新增用例。规则满足。

### 2.6 有没有另写一套 —— ✅ 确认，复用充分

复用：`open_package`、`BEGIN IMMEDIATE` + `try/rollback/raise` 事务骨架（与 `create_beat:82-115`、
`update_beat:171-216` 完全同形）、`_chapter`、`_validate_range`、`_validate_no_overlap`、`_bump_revision`。
无一重新实现。`BeatRangeUpdate.range: dict[str, int] | None`（`app.py:118-121`）也沿用了
`BeatBody` / `BeatPatch` 的既有形状，不是新造型。

路由本身（`app.py:375-383`）与相邻写路由同构：`response_model=None` + `responses={200: {"model": RevisionResponse}}`
+ `selected_package(package)`。

### 2.7 `schema.ts` 是不是 `npm run api:generate` 的产物 —— ✅ 确认

`npm run api:check`（`frontend/scripts/openapi.mjs --check`，重新导入 FastAPI app 导出 OpenAPI 再逐字节比对）：

```
src/api/schema.ts matches the backend's OpenAPI document.
```

68 行新增全部可由生成器复现，不是手改。

### 2.8 幂等与拒绝 —— ✅ 确认（附一条低优先观察）

**幂等**：`test_manuscript.py:384-385` 连发两次同一批次，`{"revision": 4}` 然后 `{"revision": 5}` ——
范围不漂，revision 确定性 +1（与 `save_chapter_text` 等既有写点一致：无条件 bump）。

**拒绝**：三类各自 422，且每次都断言范围未动（`test_manuscript.py:397-414`）：

| 场景 | 请求 | 挡在 | 状态 |
|---|---|---|---|
| 少给 | `valid[:-1]`（3 个里给 2 个） | `:139` set 不等 | 422 ✅ |
| 塞重复 id | `valid + [b4]`；`[b4, b4, b6]` | `:137` 去重长度 | 422 ✅ |
| 混进别章 beatId | `[b4, b5, b3]`（b3 属别章） | `:139` set 不等 | 422 ✅ |

三类都真被挡下，失败后范围不动。

**观察（低）**：这四次拒绝**都发生在任何 UPDATE 之前**，所以紧随其后的 `== before` 断言在当前实现下
不可能变红 —— 它是「真但不可失败」的形状。我做了两个变异确认它的边界：
- **M6**（把 id 守卫整体移到 `executemany` 之后，行为等价的纯重排）→ **128 全绿**，因为回滚兜住了；
- **M6+M1**（既移守卫、又提前 commit）→ `..._requires_exact_unique_chapter_ids_and_is_atomic`（`:409`，
  `valid[:-1]` 那一轮 b4/b5 已落库）与 `..._validates_overlap_after_all_updates`（`:430`）**双双变红**。

结论：这些断言不是废的，但它们只在「写入越过守卫 **且** 逃出事务」的组合下才有力；真正证明回滚的是
测试 3（§2.1）。**不需要改动**，记录下来是为了别把它们的绿当成事务证据。

---

## 3. 观察项（全部低优先，无一阻断合入）

**O-1（低 · 测试）重放之后没有读回范围。** `test_manuscript.py:384-385` 的重放只断言了 revision
（4→5），范围直到第 391 行 `moved_left` 之后才读 —— 而 `moved_left` 会把两个范围整个覆盖掉。
即：重放对**数据**的幂等性目前无断言。补一行 `assert [beat["range"] for beat in _beats(seeded, "c4")] == [...]`
夹在两次 PUT 之后即可。
*诚实说明*：我没有为这条构造变异 —— 我想不出一个既现实又能被它抓到的错误实现（自然的
「跳过无变化行」优化本身是无害的）。所以这是一条**便宜的加固建议，不是已证实的缺口**。

**O-2（低 · 测试）新端点缺 404 与并发用例。**
- 未知 chapter 走 `_chapter` → `NotFoundError` → 404，但 `test_missing_entities_are_404`
  （`test_manuscript.py:435` 起）没有把 `/chapters/nope/beat-ranges` 加进去；加一行即可。
- 既有 `test_manuscript.py:119-155` 用 ThreadPoolExecutor 证明了 `BEGIN IMMEDIATE` 会把并发的重叠校验
  串行化（针对 `create_beat`）。新端点开头同形，**串行性是构造上继承的、非独立断言的**。
  可接受；若将来这条端点成为主写入路径，值得补一个同形并发用例。

**O-3（低 · 契约）请求侧 `range` 在 TS 里是 `{[key: string]: number}`，不是 `BeatTextRange`。**
这是既有形状 —— `BeatBody`、`BeatPatch` 生成出来一模一样，`BeatTextRange`（`start`/`end`）只用在读侧。
**不是本次引入的回归。** 但波 1 之后前端要从本地状态拼这个批次体，届时 TS 给不了
「必须带 `start`/`end`」的编译期保护，只能靠服务端 `_validate_range`（138 行那条定值消息）在运行时兜。
若前端接线时觉得硌手，把三个请求模型的 `range` 一起换成 `BeatTextRange` 是个独立的小改动 ——
**属于后续波次，本次不要动**（会顺带改掉两个既有端点的契约）。

**O-4（琐碎 · 可忽略）** `manuscript.py:132-135`：`ORDER BY position` 的结果只被用来建 set，排序是多余的；
同处 `str(row[0])` 用了位置下标，而模块其余地方一律具名访问（`row["id"]`）。另：`_validate_no_overlap`
逐个调用 → 每对相邻节拍被检查两次，O(n²) 次查询；按一章的节拍量级完全不值得优化，仅记录。

---

## 4. 评审者的树是干净的

所有变异均为「改 → 跑 → `git checkout -- backend/manuscript.py`」，脚本
（`mutate.py` / `probe_direction.py`）只写在 session scratchpad，不在仓库内。收尾核对：

```
git status --short   → （空）
git diff --stat      → （空）
ruff / mypy / pytest → 0 issue / No issues found / 128 passed
```

唯一新增的仓库内文件是本报告本身。`.trellis/.developer`（`name=froyo` / `initialized_at=…`）按开工步骤补齐，
该文件被 gitignore。

---

## 附：变异实验一览

| # | 变异内容 | 结果 | 说明 |
|---|---|---|---|
| M1 | `executemany` 后立刻 `commit()` | 🔴 `:430` | 事务边界被守住 |
| M2 | 逐条「校验→写」，按请求顺序 | 🔴 `:383` | 右拖挂；左拖仍 200 |
| M3 | 整批校验但比旧行（校验循环前移） | 🔴 `:383` | 双向都挂 |
| M4 | 删掉 `except` 里的 `conn.rollback()` | 🟢 128 绿 | 关连接自动回滚兜住；见 §2.1 |
| M5 | 逐条「校验→写」，`reversed()` 遍历 | 🔴 `:390` | 左拖挂；右拖仍 200 |
| M6 | id 守卫移到写之后（行为等价重排） | 🟢 128 绿 | 回滚兜住；见 §2.8 |
| M6+M1 | 上面两条同时 | 🔴 `:409` + `:430` | 界定了 §2.8 断言的有效边界 |
