# 复核报告 01 · `tap-be-w4-history` @ `c1a3ee1`

评审人：Claude（`tap-be-w4-history-review`）· 2026-08-28
被评审：`backend/history.py`（新）、`backend/app.py` 三个端点、`backend/tests/test_history.py`、`backend/tests/test_contract.py`
基线复核：`ruff check backend` 干净 / `mypy backend` 干净 / `python3 -m pytest backend/tests` **129 passed**——协调端给的三条我都复跑过，成立。

**结论：机制是对的，五步顺序、文件边界、保留档位的边界全都按 design 写的来。但有 4 条会丢数据或丢磁盘的问题，2 处「检查答不出另一种答案」，以及 1 条本波就该接上、结果没接的线。**

所有「问题」都附了可复现的输入。实验脚本在
`/private/tmp/claude-501/.../scratchpad/exp_{a,b,c,d,efg,h,i,k,l,rev}.py`（会话级临时目录，随时可弃）。

---

## 严重度排序（先看这个）

| # | 结论 | 一句话 |
| --- | --- | --- |
| P5 | 🔴 | 保留策略删索引行、**不删快照文件**。回收 0 字节，而且被删的那些还原不回来 |
| P2 | 🔴 | 快照损坏时，**先覆盖再校验**。`work.sqlite3` 被换成坏文件，整本书打不开（或变成空书） |
| P8 | 🔴 | `ensure_session_snapshot` **没有任何调用点**。兜底版本在真实运行里永远不会产生 |
| P13 | 🟠 | 后端加了 3 个路由但 `schema.ts` 没重生成，**`npm run verify` 现在第一步就红** |
| P1 | 🟠 | 「第 1 步失败就中止」行为正确，但**没有任何测试守着它** |
| P6 | 🟠 | 保留策略测试**看不见 7 天边界、也看不见「留最后一条」**（两条变异全绿） |
| P12 | 🟠 | `GET /history` 在 OpenAPI 里的响应体是 `{}`，契约测试的完备性断言够不到 GET |
| P9 | 🟡 | `revision` 还原后**倒退**且会重号，单独拿它判「我过期了」会判反 |
| P4 | 🟡 | design 5.4 第 2 步「关掉连接」没实现：并发写入返回 200，内容被丢弃 |
| P7 | 🟡 | 「一天」是 UTC 天。UTC+8 的作者同一个本地日会拿到 2 条兜底 |
| P3 | 🟡 | rename 与删 `-wal` 之间崩溃，旧 WAL 会把还原**静默回放掉** |
| P10 | 🟢 | `before_restore` 连 `restore_version` 自己都没调，字面量重复了一份 |
| P11 | 🟢 | `rmtree(ignore_errors=True)` 让「derived 没删掉」不可见（今天还没有消费者） |

---

## 1 · 还原五步的顺序与失败处理（design 5.4）

### ✅ 确认：顺序对，第 1 步失败**确实**中止，`work.sqlite3` 一个字节没动

`restore_version` 的实际次序是：校验索引行 → 校验快照文件存在 → ①存「还原前」 → ②`copyfile` 到临时名 + `replace()` 原子改名 + 删 `-wal`/`-shm` → ③`rmtree` 并重建 `derived/` → ④`collab.sqlite3` 与 `history/` 不碰 → 返回。对得上 5.4 的 1–4 步。

**我按任务书要求造了一次第 1 步失败**（`exp_a.py`）：把 `history/` 改成 0500，`VACUUM INTO` 拿不到写权限。

```
aborted with: OperationalError unable to open database: .../history/<id>.sqlite3
work.sqlite3 digest unchanged: True        # sha256 前 16 位比对
title now: 当前内容                          # 还是还原前的内容
index rows before/after: 1 1               # 没有多出索引行
```

异常直接往上抛，第 2 步没有执行，主库字节级不变。**这一条成立。**

### 🟠 P1 问题：这条路径没有测试，也就没法变红

`test_history.py` 只有 4 个用例，没有一个覆盖「第 1 步失败」。我做过变异：把 161 行的 `before = create_version(...)` 换成 `before = {"id": "skipped"}`，`test_restore_preserves_collab_and_history_and_clears_derived` 会红——但那只证明「有人存了一份」，**不证明「存不成功就中止」**。

**什么输入下它会出错**：把 161 行包一层 `try: before = create_version(...) except Exception: before = {"id": ""}`——一次「让还原更健壮」的常见改法。129 个测试全绿，而还原从此变成单向门：磁盘满、`history/` 只读、快照重名，任何一种都会让作者失去唯一那条回得去的路，而 design 5.4 明写「这一步不成功就不许继续」。**需要一条直接钉住「第 1 步抛异常 ⇒ 主库字节不变」的测试。**

### 🔴 P2 问题：破坏性替换发生在任何校验之前

`SELECT revision` 在 176 行，**在 `replacement.replace(db)`（166 行）之后，而且在 `try` 之外**。快照文件除了 `is_file()` 之外没有被检查过。

**什么输入下它会出错**：`history/<id>.sqlite3` 不是一个可读的、含 `work` 行的 SQLite 库。两种都实测过（`exp_efg.py` F 段 / `exp_h.py` H1 段）：

```
# 快照被写成垃圾字节
raised: DatabaseError file is not a database
work.sqlite3 unchanged: False
work.sqlite3 bytes now: b'not a database at all'
reopen FAILS: DatabaseError file is not a database      ← 整个包再也打不开

# 快照被截断成 0 字节（更坏，因为它不报错）
restore raised: OperationalError no such table: work
work.sqlite3 size now: 0
reopened OK. work row = None
chapters remaining: 0                                    ← 包能打开，书没了
```

怎么到达这个输入：`history/` 里的文件被外部损坏——同步盘（iCloud / Dropbox）写了一半、备份恢复不完整、文件被截断。这是一个长期躺在作者文档目录里的包，不是进程私有状态。

后果分两层：一是主库已经被换掉，二是**端点报的是 500，不是「你的书被换掉了」**。前端收到失败，按 5.4 第 5 步就不会重新 `GET /work`，作者看到的是一个错误提示和一本打不开（或空了）的书。「还原前」那份快照虽然存在，但没有任何东西告诉作者它在哪。

### 🟡 P3 问题：rename 与删 `-wal` 之间崩溃会静默回放掉这次还原

165–168 行是 `copyfile → replace → unlink(-wal) → unlink(-shm)`。在 `replace` 落地到 `-wal` 被删掉之间，磁盘上是「还原后的主库 + 还原前的 WAL」。

**什么输入下它会出错**：在这两条相邻语句之间被 SIGKILL / 断电。实测（`exp_h.py` H2 段），我复刻了 165–166 行然后停手：

```
-wal size before restore: 828152
swapped; stale -wal still present: True
next open reads title = 后来内容 199        ← 还原被旧 WAL 悄悄回放掉了
```

窗口只有两条语句宽，所以概率低；但 `sidecar.unlink()` 抛 `PermissionError` 会走到同一个磁盘状态（`except` 里 `replacement.unlink(missing_ok=True)` 此时已是空操作，异常抛出去，坏状态留在盘上）。它的坏处是**没有任何报错**——下次打开就是还原前的内容，作者会以为自己点错了。

### 🟡 P4 问题：design 5.4 第 2 步「关掉到 `work.sqlite3` 的连接」没有实现

代码里没有任何地方关闭或静默其它连接，也没有可以做到这件事的机制。

**什么输入下它会出错**：还原进行时有另一个写请求在飞。FastAPI 的同步 `def` 端点跑在 anyio 线程池里，并发是真实可达的。实测（`exp_i.py`）：

```
restore reported revision: 0
title after everything: 快照内容            ← 并发写入的内容不见了
```

那个并发连接 `commit()` **没有报错**——它写进了已经被 unlink 的旧 inode。也就是说，一次 `PUT /chapters/{id}/text` 会向前端返回 200 和一个 revision，而它的内容被丢弃了。数据没有损坏（还原后的内容是对的），丢的是那一次写入本身，且丢得静悄悄。

---

## 2 · 协作记录与历史索引不随还原回退

### ✅ 确认：是**按文件边界**判断的，不是表清单。波 2 加表不会静默失效

这是我这轮查得最实的一条。`restore_version` 里没有任何表名——它只操作路径。我不信占位 `collab.sqlite3` 的结论，所以直接建了 6 张波 2 会有的表，再对整个包做还原前后的文件普查（`exp_k.py`）：

```
REMOVED   derived/proj.json
ADDED     history/<新的还原前快照>.sqlite3
CHANGED   history/index.sqlite3
CHANGED   work.sqlite3
REMOVED   work.sqlite3-shm
REMOVED   work.sqlite3-wal

collab tables intact: ['thread','turn','context_item','tool_call','change_set','change_item']
every collab row still present: True
```

包里另外放的一个无关文件（`notes.txt`）也没被碰。**还原动的就是 `work.sqlite3` 加它的两个 sidecar、`derived/` 的内容，外加往 `history/` 里追加一条。波 2 想加多少张协作表都安全，加表不需要回来改这里。** design 1.1 那句「用文件边界表达这条规则，还原就只是换掉一个文件，没有可以忘记的步骤」在实现里是成立的。

现有测试用的占位表确实弱，但**实现不依赖 fixture 的形状**，所以这条不构成风险，我不把它记成问题。

---

## 3 · 保留策略（design 5.3）

### ✅ 确认：两个边界都对，手动的在任何一档里都不被清

实测（`exp_d.py`，每天放两条以便观察「留最后一条」）：

- `age <= timedelta(days=7)` → 全留。**恰好第 7 天属于「近 7 天全留」这一档。**
- `7d < age <= 30d` → 每天留最后一条。**恰好第 30 天属于「每天留最后一条」这一档。**
- `age > 30d` → 每 ISO 周留最后一条。

对得上 5.3「近 7 天全留、更早每天留最后一条、**超过** 30 天每周留一条」的字面读法。日/周档位取的确实是那一天/那一周里最新的一条（`ORDER BY created_at DESC` + `setdefault`）。

手动的三条分别放在第 0 / 8 / 60 天（三个档位各一条），全部保留：

```
MANUAL-day0      KEPT
MANUAL-day8      KEPT
MANUAL-day60     KEPT
```

`DELETE` 有 `source <> 'manual'` 兜着，把这个条件去掉测试会红。**这一条成立。**

### 🔴 P5 问题：清理只删索引行，**从来不删快照文件**

`_cleanup` 从头到尾只有一条 `DELETE FROM version`。整个 `history.py` 里唯一的 `unlink` 是 `create_version` 失败回滚那一处。**没有任何代码会删掉 `history/<id>.sqlite3`。**

**什么输入下它会出错**：任何触发清理的场景。实测（`exp_b.py`，1 条手动 + 40 条自动，正是 PRD 验收里那个造型）：

```
index rows: 34   snapshot FILES on disk: 41
bytes on disk: 7221248
pruned from index: 7
pruned rows whose FILE still exists: 7
restore of pruned id: NotFoundError history version does not exist: <id>
```

两个后果，都直接打在 5.3 的立项理由上：

1. **回收 0 字节。** design 5.3 开篇就是「200 万字每份 6.3 MB，100 份就是 630 MB」——保留策略存在的唯一理由是磁盘。按这个实现，这 7 条在真实包上是 **44 MB 永久占用**，而且随时间无上界地涨。
2. **被清掉的那份还原不回来。** 文件还在盘上，但 `restore_version` 先查索引行，查不到就 `NotFoundError`。磁盘的代价付了，数据的价值没拿到。

PRD 验收「造 40 条自动版本，按规则清理后条数与预期一致」目前只核了条数，所以这条能一路绿到验收。

### 🟠 P6 问题：保留策略的测试看不见 7 天边界，也看不见「留最后一条」

按 `can-this-check-fail.md` 要求，我对 `_cleanup` 做了变异，每次都先 `diff` 确认改动真的落盘、并清掉 `__pycache__`：

| 变异 | 结果 |
| --- | --- |
| 7 天窗口改成 8 天 | **4 passed** 🔴 |
| 每天留**第一条**而不是最后一条（`DESC`→`ASC`） | **4 passed** 🔴 |
| 30 天窗口改成 29 天 | 1 failed ✅ |
| 周档位一条不留 | 1 failed ✅ |
| `DELETE` 不再放过 manual | 2 failed ✅ |
| `_cleanup` 整个变空操作 | 1 failed ✅ |

前两条是真空档：

- **7 天改 8 天全绿**，因为 fixture 是「40 天、每天恰好一条自动版本」。挪动边界只是把一行从「全留」桶挪进「每天一条」桶，**总数两边都是 33**。测试里那句注释「The seven-day window is inclusive, so days 0..7 are retained」声称的正是断言看不见的事。
- **「留第一条 / 留最后一条」全绿**，因为断言只数行数、从不看**留下来的是哪一行**；一天一条的 fixture 本身就分不出这两者。

同一个断言也是 P5 看不见的原因——它读 `list_versions`，从不看目录。

**要能变红，需要**：某一天放两条以上自动版本，断言留下来的是那天**较晚**的那条；以及在第 7 天两侧各放一条，断言它们落在不同档。

---

## 4 · 会话兜底「一天至多一条」

### ✅ 确认：用的是 UTC 天，而且 docstring 写明了

`ensure_session_snapshot` 拿 `row["createdAt"][:10]` 和 `stamp.date().isoformat()` 比，两边都是 UTC。docstring：`"""Create at most one session snapshot per UTC day."""`——任务书要求「在代码里说清楚」，**函数这一层是说清楚了**。

### 🟡 P7 问题：UTC 天对非 UTC 作者不是「一天」

**什么输入下它会出错**：UTC+8 的作者，同一个本地日里跨过 08:00 打开两次。实测（`exp_efg.py` E 段）：

```
open 1 @ 2026-08-25 07:00 UTC+8 -> snapshot
open 2 @ 2026-08-25 09:00 UTC+8 -> snapshot
session rows for one local day: 2
```

日界线落在本地时间 08:00。design 5.2 说的「一天至多一条」、PRD 说的「仍然有**当天**那条兜底版本」，讲的都是作者的那一天。任务书说这条不必解决，那么按它的要求：**docstring 记了机制（UTC），没记后果**——作者跨时区旅行时，向西飞会在一个本地日里拿到两条，向东飞会有一个本地日一条都没有。这句应当补进注释。

### 🔴 P8 问题：`ensure_session_snapshot` 没有调用点，兜底在真实运行里永远不会发生

`grep` 过 `backend/*.py`、`backend/tests/*.py`、`frontend/src`：**唯一的引用是测试**。没有任何写端点调它。

`implement.md` 写的是「兜底事件（本次打开后第一次写入之前，一天至多一条）**由后端判定，不交给前端记状态**」——判定逻辑写好了，判定的时机没有接上。这不是「调用方在波 3」，波 3 那条是 `before_apply`；**兜底的调用方就在这一波，就在 `app.py` 的写入路径上**。

**什么输入下它会出错**：作者整天自己写，不用 agent、不导入、不还原——也就是 design 5.2 明说的「而那可能是大多数天」。一条兜底版本都不会有。PRD 验收「作者整天自己写、没触发任何事件：仍然有当天那条兜底版本」目前无法通过。

而且函数「本次打开后第一次写入之前」这半个语义完全没有实现——现在只有「一天至多一条」，没有任何东西表示「本次打开」。

测试直接调函数本体，所以**它对「没接线」这件事没有任何判别力**——和 P6 是同一个形状。

---

## 5 · `restore` 返回的 `revision` 对前端够不够用

### ✅ 确认：作为「还原完成」的信号够用，`beforeRestoreId` 是「还原也能撤销」的抓手

返回 `{revision, beforeRestoreId}`。对**发起还原的那个客户端**来说这足够触发 5.4 第 5 步：它拿到 200 就知道该重新 `GET /work` 并整体换掉「已确认状态」；`beforeRestoreId` 让「可以再撤销回去」不需要另外查列表。契约里两个字段都进了 `HistoryRestoreResponse` 并被契约测试钉住。

### 🟡 P9 问题：`revision` 还原后倒退，而且会重号——单独拿它判「我过期了」会判反

`revision` 是 `work.sqlite3` 里的一个计数器（各模块 `UPDATE work SET revision=revision+1`）。还原把整个文件换掉，计数器跟着回到快照那一刻的值。

**什么输入下它会出错**：前端（或任何别的读者）用「我的号 < 服务端的号」判断自己是否过期。实测（`exp_rev.py`）：

```
before restore: revision=12 title=编辑11
restore returned: {'revision': 0, 'beforeRestoreId': '...'}
after 12 more edits: revision=12 title=还原后的编辑11

SAME revision number, DIFFERENT content: True | '编辑11' vs '还原后的编辑11'
restore made revision go BACKWARDS: 0 < 12 = True
```

`storage.py:534` 把 `revision` 定义成「a weak "your view is stale" hint」。还原之后：

- 手里攥着 12 的读者看到服务端是 0，`mine < server` 为假，**读成「我不过期」**；
- 还原后再写 12 次，号又回到 12，**同一个号对应完全不同的内容**。响应里没有任何东西能把「被还原过」和「什么都没发生」区分开。

对发起还原的那个客户端不构成问题（它有 200 这个直接信号）。**对任何别的持号者——另一个窗口、前端自己的轮询路径——这个数字会把它们骗过去。**

顺带一条给波 2 的约束（不是后端缺陷，是交接事实）：`storage.py:535` 明写 revision「never blocks a write」，所以**后端不会拦住一个在还原之前排队、在还原之后落地的写入**。design 把这个责任放在 5.4 第 5 步的前端侧，那么波 2 必须被明确告知：后端这边没有任何兜底。另外 `writeQueue.ts` 目前只有按槽的 `restore(confirmed)` 用于回滚，**没有「整体换掉已确认状态」的入口**，那是波 2 要新加的东西。

---

## 6 · 死代码与交接

### ✅ 确认：`before_apply` / `before_import` 被设计成可调用

两者都是普通函数，签名 `(package)`，返回和 `create_version` 一样的 dict，`source` 各自钉死。波 3 直接 `from .history import before_apply` 就能用；走 HTTP 也可以（`POST /history` 接受 `source`）。**「可调用」这一半成立。**

### 🟠 问题：交接说明**不存在**

`.trellis/tasks/archive/2026-09/08-25-history-versions/` 下只有 `prd.md` / `implement.md` / `task.json` / 两个 jsonl——本次评审之前没有 `research/`，没有任何交接文档。

`implement.md` 那段「与其它两块的唯一接缝」是散文：「由变更清单那一侧在应用前调一次「存」，`source=before-apply`」。**它没有点名 `backend.history.before_apply`，也没有点名 `POST /history` 这条路由。** 波 3 的人读到这句，不会知道这两个入口已经写好了。任务书说这一条「只要求确认它被设计成可调用、并写进了交接说明」——前半成立，**后半没有发生**。

顺带两条会让波 3 踩到的契约摩擦（实测 `exp_l.py`）：

```
POST /history {source: before-apply}（不带 label） -> 422  Field required: label
POST /history {source: session}（任何客户端）      -> 200
```

- `HistoryCreate.label` 是 `Field(min_length=1)`，**对所有 source 都必填**，而 `create_version` 只对 manual 必填。走 HTTP 的波 3 必须自己编一个 label，于是自动条目的文案会有两个来源：`before_apply()` 里硬写的「应用变更前」，和前端随手传的那个。
- `source` 完全由客户端指定，任何客户端都能造一条 `session`，绕过 `ensure_session_snapshot` 的一天一条。

### 🟢 P10 问题：`before_restore` 连 `restore_version` 自己都没调

`restore_version` 在 161 行内联了 `create_version(package, source="before-restore", label="还原前")`，而不是调 `before_restore(package)`。于是同一个字面量在文件里存在两份，返回标注还不一致（`before_restore` 标 `dict[str, Any]`，`create_version` 实际是 `dict[str, str]`）。

**什么输入下它会出错**：有人把「还原前」这个标签改成别的（比如统一文案时），只改了 `before_restore` 那一处——`restore_version` 照旧写「还原前」，两条路径的标签从此分叉，而且没有测试会红。

---

## 7 · `derived/` 的删除

### ✅ 确认：删的是**整个目录再重建**，下次打开不会因为目录不在而出错

`shutil.rmtree(db.parent / DERIVED_DIRNAME, ignore_errors=True)` 之后紧跟 `mkdir(exist_ok=True)`。`exp_k.py` 的文件普查显示 `derived/proj.json` 被删、目录本身还在。

而且有第二道保险：`package_db_path`（`storage.py:193`）在**每次打开包**时都会 `(root / DERIVED_DIRNAME).mkdir(exist_ok=True)`，函数 docstring 也写明「Only `derived/` is restored, because it is rebuildable by definition and the author is allowed to delete it」。**即使目录被彻底删掉，下次打开也会自己长回来。这一条成立，而且是双保险。**

### 🟢 P11 问题（潜伏）：`ignore_errors=True` 让「没删掉」不可见

**什么输入下它会出错**：`derived/` 里有删不掉的东西（目录没有写位、文件被别的进程占着、是个挂载点）。实测（`exp_efg.py` G 段，把 `derived/` chmod 成 0500）：

```
restore reported SUCCESS
derived/ dir exists: True   stale file survived: True
```

还原报成功，陈旧的派生数据原样留着。**今天不咬人**——`DERIVED_DIRNAME` 在整个后端只被 `mkdir` / `rmdir` 用到，没有任何东西读 `derived/`，也没有重建机制。等到真有消费者的那一天，它会读到还原前的派生数据而毫无提示。现在记下来即可，不必改。

---

## 清单之外的两条（任务书让我假定「还有第二处」——找到了）

### 🟠 P12：`GET /history` 在 OpenAPI 里的响应体是 `{}`，契约测试够不到 GET

实测（`exp_c.py`）：

```
GET   /history                      -> {}
POST  /history                      -> {"$ref": "#/components/schemas/HistoryVersion"}
POST  /history/{version_id}/restore -> {"$ref": "#/components/schemas/HistoryRestoreResponse"}

GET routes in app with NO declared 200 model:
   /history -> {}
```

**`GET /history` 是全 app 唯一一个没有声明 200 模型的 GET 路由**——其它每个 GET 都有 `responses={200: {"model": ...}}`。它写的是 `@app.get("/history", response_model=None)`，两个 POST 后来补上了 `responses={200: {...}}`，GET 漏了。

为什么契约测试报不出来：`test_write_responses_describe_contract_shapes` 的完备性断言是

```python
write_routes = {... if method in {"POST", "PUT", "PATCH", "DELETE"}}
assert set(expected) == write_routes | {两个手列的 GET}
```

**它只对写方法做全称量化。** 一个没有模型的 GET 落在它能看见的范围之外。这和已经修掉的那处（两个 POST 注册成裸 `Route`，绕过 `isinstance(route, APIRoute)`）是同一个测试、同一个盲区，只是换了一根轴——上一次绕过的是 `APIRoute` 判定，这一次绕过的是方法集合。

后果见下一条：波 2 的历史列表正是从这个端点读的，而它在生成的类型里没有形状。

### 🟠 P13：这个后端提交让 `npm run verify` 现在第一步就红

`frontend/src/api/schema.ts` 是从后端 OpenAPI 生成的，`npm run api:check` 做的是**逐字符比对**（`frontend/scripts/openapi.mjs`：`if (committed !== generated) → exit 1`）。当前 `schema.ts` 里 `grep "/history"` **一条都没有**，而后端现在会吐出三条路径和三个 schema。`verify` 是 `api:check && typecheck && test:run && build`，所以它在第一步就停。

（我没法直接跑给你看：`frontend/node_modules` 不存在。但比对是逐字符的，而「文件里没有 `/history`、文档里有 `/history`」这两件事我都验过，结论不依赖跑不跑得起来。）

PRD 验收里写着「`npm run verify` / `backend/` 四步全绿」。

**这不是实现方的错**：`implement.md` 把波 1 限定在 `backend/history.py`、`backend/app.py`、`backend/tests/test_history.py` 三个文件，重生成 `schema.ts` 越界。它需要一个 owner——协调端或波 2。

值得单独说一句的是：**后端自己那四步（ruff / mypy / pytest 129 绿）对这件事没有任何判别力。** 又是一次「检查是对的，但它答不出另一种答案」——只不过这次跨了包边界，落在两个包之间谁也不负责的地方。

---

## 误报候选（我查了，认为不是问题，附理由）

| 我怀疑过的 | 为什么不是问题 |
| --- | --- |
| 占位 `collab.sqlite3` 太弱，波 2 加表会失效 | 实现里根本没有表清单。6 张真表的普查证明还原按文件边界走（见第 2 节）。fixture 弱，但实现不依赖它 |
| 第 7 天 / 第 30 天档位划错 | 实测两个边界都对得上 5.3 的字面读法（见第 3 节）。**测试看不见它**是另一回事（P6），档位本身没错 |
| `derived/` 删了不重建，下次打开会炸 | 删完立刻 `mkdir`，而且 `package_db_path` 每次打开都会兜一次。双保险 |
| `_cleanup` 会把刚存的「还原前」那条清掉 | 不会。`cleanup_at` 取 `max(created_at)`，刚插入的那条永远是最新的，落在「近 7 天全留」里 |
| `VACUUM INTO` 跑在 Python 隐式事务里会失败 | 不会。`sqlite3` 只在 INSERT/UPDATE/DELETE/REPLACE 前隐式 BEGIN，VACUUM 不在其中 |
| 跨 7 天边界的那一天会被多留一条 | 会，但那是多留不是少留，且落在「近 7 天全留」的合理读法内。不算缺陷 |
| `before_apply` 没有调用点 = 交接没发生 | 按任务书，它的调用方在波 3，只要求「可调用 + 写进交接」。可调用成立；**交接说明缺失**才是问题（见第 6 节） |
| 两个 POST 的 `package` 参数没用 `Annotated[..., Query()]` | FastAPI 对非 pydantic 标量默认就当 query 参数，行为正确。只是少了 description，纯风格 |

---

## 变异验证附录

按 `can-this-check-fail.md` 的要求，每条变异都先 `diff` 确认真的落盘、并清掉 `__pycache__` 再跑。在 `backend/` 的一份隔离副本上做，**工作树没有任何改动**。

| 变异 | 结果 | 说明 |
| --- | --- | --- |
| 7 天窗口 → 8 天 | 4 passed | 🔴 真空档（P6） |
| 每天留第一条（`DESC`→`ASC`） | 4 passed | 🔴 真空档（P6） |
| 30 天窗口 → 29 天 | 1 failed | ✅ |
| 周档位一条不留 | 1 failed | ✅ |
| `DELETE` 不再放过 manual | 2 failed | ✅ |
| `_cleanup` 变空操作 | 1 failed | ✅ |
| 还原不存「还原前」 | 1 failed | ✅ 但只钉住「存了」，不钉住「失败就中止」（P1） |
| 还原不删 `derived/` | 1 failed | ✅ |
| 快照文件泄漏（P5） | — | **无法用变异检出**：正确行为根本没实现，且没有任何断言读目录 |
| `ensure_session_snapshot` 没接线（P8） | — | **无法用变异检出**：测试直接调函数本体 |

---

## 给实现方的返修清单（按我的建议顺序）

1. **P5** `_cleanup` 删索引行的同时 unlink `history/<id>.sqlite3`；测试断言目录里的文件数，不只是 `list_versions` 的长度。
2. **P2** 在替换主库**之前**校验快照（打开它、读出 `revision`），校验不过就 `NotFoundError`/`HistoryError`，一个字节都不动；顺便这也让返回的 revision 不必在替换后再读一次。
3. **P8** 把 `ensure_session_snapshot` 接到写入路径上，并实现「本次打开后第一次写入之前」那半个语义；测试要能对「没接线」变红（走端点，不走函数）。
4. **P1** 补一条「第 1 步抛异常 ⇒ 主库字节不变、索引不增」的测试。
5. **P6** 保留策略的 fixture 改成某些天有多条，断言留下来的是哪一条；在第 7 天两侧各放一条。
6. **P12** 给 `GET /history` 加 `responses={200: {"model": list[HistoryVersion]}}`；把契约测试的完备性断言扩到 GET。
7. **P9 / P7 / P10 / P3 / P4 / P11** 按上文各条处理；P7、P11 只要求把后果写进注释。
8. **P13** 需要协调端指派 owner（波 1 的文件边界不含 `schema.ts`）。

---
---

# 第二轮复审 · `c1a3ee1..d2cbe0b`

评审人：Claude（`tap-be-w4-history-review`）· 2026-08-28
基线：在 `d2cbe0b` 的一份导出副本上跑，**我的 worktree 一个字节没动**。`131 passed` / `ruff` 干净 / `mypy` 干净。

协调端已独立验过的 P5 结果、P2 两种坏法、P6 两个变异、P8 有调用点 + `api:check` 绿——我没有重复。

**结论：上一轮的 13 条修得很实，7 条已修、3 条注释写对了。但这一轮的接线引入了一条比原问题更严重的新问题（兜底快照现在能否决作者的编辑），一条注释断言了与实际行为相反的事实，还有第三处、第四处「不能红的检查」。**

---

## 逐条 · 已修 / 未修 / 新问题

| 上一轮 | 状态 | 依据 |
| --- | --- | --- |
| P5 清理不删文件 | ✅ 已修，**顺序也对** | 见下第 2 节；但引出 **NEW-2** |
| P2 先覆盖后校验 | ✅ 已修 | 见下第 3 节；但引出 **NEW-3 / NEW-4** |
| P8 兜底没调用点 | ⚠️ 接上了，**但接法有问题** | 见下第 1 节 → **NEW-1 / NEW-6** |
| P1 中止没测试 | ✅ 已修，**测试真能红** | 见下第 4 节 |
| P6 保留策略测试瞎 | ⚠️ 两个变异已红，**但反方向仍瞎** | **NEW-5** |
| P12 `GET /history` 无契约 | ✅ 已修 | 声明成 `list[HistoryVersion]`；完备性断言从 4 个写方法扩到 5 个方法，`app_routes` 现在含 GET |
| P13 `schema.ts` 没重生成 | ✅ 已修 | +167 行 |
| P10 `before_restore` 死代码 | ✅ **直接修了，不是加注释** | `restore_version` 现在调 `before_restore(package)`；也正因如此 P1 的测试才 patch 得上 |
| P3 崩溃窗口 | ✅ 注释写了，**写对了** | `history.py:198-200`，说清了现象与不修的理由 |
| P7 UTC 天 | ✅ 注释写了，**写对了，而且两处** | `ensure_session_snapshot` docstring + `history_write_guard` docstring，都写到了**后果**（跨时区会重复/缺失），不只是机制 |
| P11 `derived` 尽力而为 | ✅ 注释写了，**写对了** | `history.py:203-205`，还写了「等有了重建消费者再变成可观测错误」的转折条件 |
| P4 并发写入被丢弃 | ⚠️ **注释串了** | 见下第 5 节 |
| **P9 `revision` 倒退且重号** | ❌ **完全没写** | 见下第 5 节 |

---

## 1 · P8 的调用点接得对不对（协调端 item 1）

### ① 触发时机：**「一天至多一条」成立**；但「本次打开」这半个语义仍然不存在，且检查是每次写入都跑

实测（`exp_guard.py` B 段 / `exp_guard2.py` B2 段）：

```
20 writes + 2 reads -> guard invoked 20 times
session snapshots created: 1
```

- **快照确实只存了一条** ✓。design 5.2 的约束是「一天至多一条」，这条成立。
- 但守卫**每次写入都跑一遍检查**：每个写请求都会打开索引库、跑一次 `CREATE TABLE IF NOT EXISTS`、`commit()`、再用 `list_versions` 把**全部**行读出来建 dict。
- 实测代价（`PATCH /work` 端到端）：

```
index rows=   1  ->  1.53 ms
index rows=  31  ->  1.49 ms
index rows= 121  ->  1.70 ms
```

**很小，而且随版本数增长很慢——我不把它记成缺陷。** 但它是压在作者打字路径上的每次写入 I/O，值得知道。

真正没实现的是「**本次打开**作品后的第一次写入之前」：代码里没有任何东西表示「本次打开」，只有按 UTC 日去重。同一天第二次打开作品不会再存——这符合「一天至多一条」的上限，但和 design 5.2 那句话的字面不完全一致。**我认为按上限理解是对的，记在这里备查，不要求改。**

### 🔴 NEW-1（严重）：兜底快照现在**有权否决作者的编辑**

`history_write_guard` 没有任何错误处理：

```python
if request.method in {"POST", "PUT", "PATCH", "DELETE"} and not request.url.path.startswith("/history"):
    package = request.query_params.get("package") or request.app.state.default_package
    if package is not None:
        ensure_session_snapshot(package)
```

它是 `create_app(..., dependencies=[Depends(history_write_guard)])`，**全应用级依赖**。实测挂在 **36 条内容写路由**上（38 条写路由减去 2 条 `/history`）。依赖抛异常 ⇒ 端点根本不执行。

**什么输入下它会出错**：`history/` 写不了——磁盘满、只读卷、同步客户端占着目录、权限不对。实测（`exp_guard2.py` A 段，把 `history/` 设成 0500，`work.sqlite3` 本身完全可写）：

```
PATCH /work            -> 500 Internal Server Error
PUT  /chapters/c1/text -> 500 Internal Server Error
title stored:        '初稿'        ← 作者改的没进去
chapter text stored: ''            ← 作者写的正文没进去
```

**作者一个字都存不下来。** 而且是**裸 500**——`sqlite3.OperationalError` 没有任何 exception handler 接，所以前端 `writes.ts` 拿到的是一个无法归类的失败，按 `writeQueue` 的默认 `"rollback"` 会把作者刚打的字回滚掉。作者看到的是：打字、全部失败、没有任何解释。

这正是协调端 item 1② 问的那件事，答案是**会**：一个便利性的兜底快照，现在握着作者能不能写这本书的否决权。上一轮 P8 是「兜底不会发生」，这一轮变成「兜底不成功就不许作者写作」——**后者更坏**。

需要的是：守卫内部把失败吞掉（最多记日志），让兜底快照永远不能拦住内容写入。design 5.2 把它定位成「兜底」，兜底失败的正确行为是没有兜底，不是不让写。

### 🟡 NEW-6：并发首次写入会各存一条

`ensure_session_snapshot` 是「先读 `list_versions` 再写」，中间没有锁，索引表也没有 `(source, day)` 的唯一约束。实测（`exp_guard.py` C 段，4 个线程用 barrier 对齐后同时写）：

```
4 concurrent first writes -> 4 session snapshot(s)  (design says at most 1)
```

**什么输入下它会出错**：打开作品后的那一小段里有多个并发写请求——而那恰好是兜底要触发的时刻。上一轮这个函数没有调用点，所以竞态不存在；**是这一轮的接线把它引进来的**。影响有界（一天一次爆发），但它破坏的正是 design 5.2 的「一天至多一条」和 PRD 的「列表不会被淹没」。

---

## 2 · P5 的删文件顺序（协调端 item 2）

### ✅ 顺序是对的，而且这个顺序是被测试守着的

代码次序：`_cleanup` 返回 `removed` → 索引 `DELETE` → `conn.commit()` → 逐个 `unlink`。**在 commit 与 unlink 之间崩溃，留下的是孤儿文件**（可再清理），不是「索引说有、文件没了」。注释 `history.py:139-140` 也写明了这个理由。

这不是空话——变异「把 unlink 挪到 commit 之前」会红：

```
D1 unlink files BEFORE committing the index      6 failed, 125 passed
```

**协调端问的那个方向，答案是「孤儿文件」，是较好的那个。**

### 🟠 NEW-2：但 unlink **失败**（不是崩溃）会造出恰恰相反的状态，而注释断言它不可能

unlink 循环写在 `try:` 里面，而这个 `try` 的 `except` 是：

```python
except Exception:
    conn.rollback()
    output.unlink(missing_ok=True)   # ← 删掉的是「刚刚创建的那一份」
    raise
```

此时 `conn.commit()` **已经执行过了**，新版本的索引行已经落库；`conn.rollback()` 是空操作。于是任何一次清理孤儿时的 `OSError`，都会**把刚存的那份快照文件删掉，而它的索引行留着**。

实测（`exp_d2.py`，把一个即将被清理的快照路径换成一个非空目录，让 `unlink()` 抛 `IsADirectoryError`/`PermissionError`）：

```
create_version raised: PermissionError [Errno 1] ... history/<被清理的 id>.sqlite3
new index rows committed: ['20260828075749']
  row 20260828075749…  file exists: False
   ^^^ INDEXED HOLE: index says it exists, the snapshot does not
       restore -> NotFoundError: history snapshot is missing
```

**什么输入下它会出错**：被清理的那个旧快照此刻删不掉——同步客户端 / 备份代理 / 杀毒软件占着它，或者它的路径已经不是普通文件。这类进程盯着的正是 `history/` 这种「一堆 sqlite 文件」的目录。

**受害者永远是最新的那一份**：走 `POST /history` 就是作者刚起好名字的手动存档（列表里看得见、还原时报「快照不存在」）；走 `restore_version` 就是「还原前」那一份——还原会因此中止（主库安全，这一点是对的），但索引里留下一条永远还原不了的死行。

注释 `history.py:139-140` 现在写的是「**never an indexed hole**」。**它断言的正是实际会发生的那件事。**

---

## 3 · P2 的校验强度（协调端 item 3）

### ✅ 对「坏文件」这一类是有效的

除协调端验过的两种外，我另外试了按页截断（`exp_f2.py`，51 页的快照截到 3 / 5 / 8 页，模拟同步或备份中断）：

```
keep 3 pages -> restore rejected: history snapshot is damaged: <id>
keep 5 pages -> restore rejected: history snapshot is damaged: <id>
keep 8 pages -> restore rejected: history snapshot is damaged: <id>
```

**三种截断全部在覆盖之前被挡住。** 挡住它们的是那个兜底的 `except (sqlite3.DatabaseError, OSError)`。

### 🔴 NEW-3：但**属于另一个作品包**的快照会被放行，作品被静默换掉

校验只看**形状**（有 `work` 表、有 `id=1` 的行），从不看**身份**。实测（`exp_def.py` E 段：两个包，把 B 的快照文件覆盖到 A 的 `history/` 里，索引行不动——同步盘串包或作者手工拷错就是这个形状）：

```
restore ACCEPTED it -> {'revision': 0, 'beforeRestoreId': '...'}
my package's title now: '别人的书'
my chapter ids now: ['their-c1']
```

**没有任何报错。** 作者的书被换成了另一本书，回去的唯一路径是那份他并不知道存在的「还原前」快照。

**这条不是一行能修的**：`work` 表的列是 `id, title, schema_version, revision`——**今天没有任何可比对的包身份**。要修得先往快照里（或索引行里）写一个身份，再在校验时比对。请当作设计决定处理，不要让实现方随手加一个「比 title」之类的近似判据。

### 🟠 NEW-4：校验体里有三分之二是装饰品——这是本轮的**第三处「不能红的检查」**

变异结果（每次都先 `diff` 确认改动落盘、清 `__pycache__`）：

| 变异 | 结果 |
| --- | --- |
| 删掉整行 `check.execute("PRAGMA integrity_check").fetchone()` | **131 passed** 🔴 |
| 删掉 `if table is None: raise InvalidSnapshotError(...)` | **131 passed** 🔴 |
| 删掉 `if work is None: raise InvalidSnapshotError(...)` | **131 passed** 🔴 |

两件事：

1. **`PRAGMA integrity_check` 的结果被取出来就扔了**——从不绑定、从不比较、从不据以抛错。`integrity_check` 是返回结果集、不抛异常的；所以这一行**在任何输入下都不可能改变控制流**。它读起来像一道损坏校验，实际贡献为零。我和协调端观察到的每一次拒绝，都是那个兜底 `except` 干的。
2. **两个结构判断一条测试都没覆盖。** 唯一的校验测试写的是 `b"not sqlite"`，而这个输入被兜底 `except` 接走了，根本走不到那两个 `if`。**协调端刚验过的那条修复，守着它的测试在删掉三分之二校验体之后依然全绿。**

要能变红，需要一个**能打开、但没有 `work` 表**的快照（例如一个空库），和一个**有 `work` 表但没有 `id=1` 行**的快照，各一条测试。

---

## 4 · P1 那条新测试真的能红吗（协调端 item 4）

### ✅ 能红，而且两个方向都能

| 变异 | 结果 |
| --- | --- |
| 把中止去掉（`try/except` 吞掉 `before_restore` 的失败，继续往下走） | **1 failed** ✅ |
| 干脆不存「还原前」那一份（`before = {"id": "skipped"}`） | **2 failed** ✅ |

失败的正是 `test_restore_stops_when_before_snapshot_fails`，断言 `work.sqlite3` 字节不变。

还有一点值得记：这条测试用 `patch("backend.history.before_restore", ...)`，看起来依赖「调用点必须叫这个名字」——但如果有人把它改回内联 `create_version(...)`，patch 会失效、`restore_version` 会正常返回，于是测试走到 `else: raise AssertionError("failed before snapshot unexpectedly continued")`，**照样红**。这条测试对「P10 被回退」也是敏感的。设计得不错。

---

## 5 · P3/P4/P7/P9/P10/P11 的注释（协调端 item 5）

### ✅ 写了且写对了：P3、P7、P11

- **P3**（`history.py:198-200`）："a process stop between rename and sidecar removal may let an old WAL replay on next open. Eliminating this requires an application-wide connection registry." —— 现象、后果、不修的理由都在。
- **P7**（两处）：`ensure_session_snapshot` docstring 写"travel across time zones can yield duplicate or missing snapshots relative to a local calendar day"；`history_write_guard` docstring 写"local-day semantics would require a persisted author timezone"。**这一条写得最好——它写的是后果，不只是机制。**
- **P11**（`history.py:203-205`）：写了尽力而为、写了「今天没有读者」、还写了转折条件「等有了重建消费者就该变成可观测错误」。

### ✅ P10 不是加注释，是直接修了

`restore_version` 现在调 `before_restore(package)`，重复的字面量没了。比注释好。

### ⚠️ P4 的注释串到 P3 上了

P4 说的是：**还原进行中的并发写入会 `commit()` 成功、向客户端返回 200 和一个 revision，而内容被丢进已经被换走的 inode**。现在唯一沾边的是 P3 那条注释末句「Eliminating this requires an application-wide connection registry」——它点到了机制（连接没被关），但那条注释的主语是崩溃窗口与 WAL 回放。**「一次写入报成功、内容被丢弃」这件事在代码里没有任何地方写着。** 波 2 读代码是看不到这个坑的。

### ❌ P9 一个字都没写——这是协调端点名必须写清楚的那条

我 grep 了整个 `backend/`：**没有任何地方提到 `revision` 在还原后会倒退或会重号。** `HistoryRestoreResponse` 没有 docstring，`restore_version` 的 docstring 只讲文件操作，返回值 `{"revision": restored_revision, "beforeRestoreId": ...}` 是裸的。

这一轮还把 revision 的来源从「替换后从主库读」改成了「校验时从快照读」——数值上等价，但**更没有理由让读代码的人意识到这个数字会比上一次小**。

按协调端的要求「那条注释必须说清楚该拿什么判」，缺的是这几句（内容，不是措辞）：

> 这个 `revision` 是快照里的计数器，**还原之后会比还原前小**，而且再写若干次之后会回到同一个数字、内容却不同。
> **所以它不能用来判断「我过期了」。** 判据是 `POST /history/{id}/restore` 成功返回这件事本身——收到它就必须重新 `GET /work`，并把写入链的「已确认状态」整体换成新读到的那一份（design 5.4 第 5 步）。
> 后端不会拦住一个在还原前排队、还原后落地的写入（`storage.py:535`：revision never blocks a write）。

第一轮报告第 5 节有完整实测（`revision` 12 → 0 → 12，内容不同）。

---

## 6 · 这一轮新引入的「不能红的检查」（协调端 item 6）

找到两处，都在这一轮新增的代码/测试里。

### 🟠 第三处：快照校验体（**NEW-4**，详见第 3 节）

`PRAGMA integrity_check` 整行删掉、两个结构判断各自删掉——**三次变异全部 131 passed**。

### 🟠 第四处（NEW-5）：新的保留策略测试只看得见窗口**放宽**，看不见窗口**收紧**

协调端验的是 7 天 → 8 天会红，成立。但我把方向反过来试：

| 变异 | 结果 |
| --- | --- |
| 7 天 → **8 天** | 1 failed ✅（协调端已验） |
| 7 天 → **6 天** | **131 passed** 🔴 |
| 7 天 → **1 天** | **131 passed** 🔴 |
| 7 天 → **0 天** | **131 passed** 🔴 |

**收紧是会删数据的那个方向。** `days=0` 意味着 design 5.3 的第一条「近 7 天全留」整条消失，而测试全绿。

原因和上一轮同源：fixture 里每个日期只有一条自动版本，所以无论窗口划在哪儿，日档位都会把同一批行留下来，总数不变。新测试补的那对「同一天两条」放在**第 8 天**——窗口之外，所以只对放宽敏感。

要能变红：**在 7 天窗口之内**放同一天的两条自动版本，断言**两条都还在**。

### 🟢 顺带两条小的

- **`with sqlite3.connect(snapshot) as check:` 不会关连接。** sqlite3 的 `with` 是**事务**上下文管理器，不是 closing 上下文管理器——`restore_version` 每调一次泄漏一个连接和一个 fd。macOS/Linux 上等 GC 收掉，无害；Windows 上一个还开着的句柄会挡住后续对该文件的 `copyfile`/`replace`。
- **`test_write_routes_disable_response_filtering` 现在把整条 `/history` 路径豁免了**（`route.path != "/history"`）。实测只有 `GET /history` 需要豁免，`POST /history` 的 `response_field` 仍是 `None`。豁免范围比需要的宽：将来谁给 `POST /history` 加上 `response_model`，响应过滤会悄悄打开而没有测试会发现。

---

## 第二轮返修清单（按建议顺序）

1. **NEW-1** 守卫内部吞掉兜底失败（最多记日志），让 `ensure_session_snapshot` 永远不能拦住内容写入；补一条测试：`history/` 不可写时 `PATCH /work` 仍然 200 且内容落库。**这是本轮唯一会让作者写不了字的问题。**
2. **NEW-3** 给快照加包身份并在校验时比对（需要设计决定：身份写进 `work` 表还是索引行）。在此之前，`restore_version` 的 docstring 至少要写明「串包的快照会被接受」。
3. **NEW-2** 把 unlink 循环挪出那个 `try`，或让 `except` 只在「commit 之前」才 `output.unlink()`；并把 `history.py:139-140` 那条断言改成事实。补一条测试：清理孤儿时 `unlink` 抛错 ⇒ 新版本的索引行与文件必须同时在。
4. **NEW-4** 要么真的用上 `integrity_check` 的结果（`!= [('ok',)]` 就拒），要么删掉那行别装；两个结构判断各补一条测试（空库 / 有表无行）。
5. **NEW-5** 保留策略 fixture 在 7 天窗口内放同一天的两条，断言都留下。
6. **P9** 按第 5 节那三句把注释补上——波 2 要照它写 5.4 第 5 步。
7. **P4** 补一条注释，写「还原中的并发写入会报成功、内容被丢弃」，别和 P3 的崩溃窗口混在一起。
8. **NEW-6 / NEW-8 / NEW-9** 按上文处理，都不急。

---
---

# 第三轮复审 · `d2cbe0b..268afb3`

评审人：Claude（`tap-be-w4-history-review`）· 2026-08-28
基线：`268afb3` 的一份导出副本，**我的 worktree 一个字节没动**。`136 passed` / `ruff` 干净 / `mypy` 干净。
协调端已验的三条（兜底不否决写入、`packageTitle` 记进索引、跨包不自动拒绝是边界决定）我没有重复。

## 结论（先说）

**不建议直接收口。还有 3 条必须先修，但都很小——两条改代码不超过三行，一条是测试。修完就可以收口。**

这一轮修得很扎实：上一轮的 **NEW-1 / NEW-2 / NEW-4 / NEW-5 / P4 / P9 全部真修了**，其中 P9 的注释写得比我要求的还全。第三处「不能红的检查」（快照校验体）已经关掉，三个变异逐个跑都红。

但是：**这一轮又带进了两处不能红的检查**，其中一处（`packageTitle`）正好压在你这次做的那个边界决定上——而且我发现**那个边界决定按现在的契约做不出来**（见第 8 节，这条要你先拍板）。

### 必须先修（3 条）

| # | 一句话 | 代价 |
| --- | --- | --- |
| **M1** | 索引里的 `created_at` 坏掉时 `ValueError` 从守卫里逃出来，作者被 500 挡住、正文不落库 | 1 行 |
| **M2** | `test_cleanup_unlink_failure_keeps_new_index_and_file` **是空跑**——把上一轮那个删数据的行为原样放回去，136 个测试全绿 | 测试改 fixture |
| **M3** | `packageTitle` **零覆盖**（三个变异全绿），而且 `GET /history` 与 `restore` 两个来源在该报警的场合恰好不一致 | 1 条测试 + 1 个决定 |

---

## 1 · 兜底的失败面是否真的兜住了（协调端 item 1）

逐个失败模式实测（`exp_guard3.py` / `exp_one.py` / 干净 shim 版），判据是「`PUT /chapters/c1/text` 返回 200 **且正文真的落库**」：

| 失败模式 | 作者被挡住？ |
| --- | --- |
| `history/` 不可写（协调端已验） | ✅ 没有 |
| `history/` 是**文件**不是目录 | ✅ 没有 |
| `index.sqlite3` 是垃圾字节 | ✅ 没有 |
| `index.sqlite3` 是个目录 | ✅ 没有 |
| **磁盘满**（`VACUUM INTO` 抛 `OperationalError: database or disk is full`） | ✅ 没有 —— 吞掉、记日志、`status=200 text_stored='作者写的正文'` |
| 进程被杀留下的残骸（半个快照文件 / 半个 `.tmp` 替换文件） | ✅ 没有 —— 下一次保存正常，残骸被忽略 |
| **索引里有一条无法解析的 `created_at`** | ❌ **500，正文没落库** |

`(OSError, sqlite3.DatabaseError)` 这个捕获面对前六种都够用——`sqlite3.OperationalError` 是 `DatabaseError` 的子类，`FileExistsError` / `PermissionError` 是 `OSError` 的子类，都进得去。

### 🔴 M1：`ValueError` 从守卫里逃出来

```
escaped the guard: builtins.ValueError: Invalid isoformat string: '2026/08/25 10:00:00'
[badstamp] status=500  text_stored=''  -> AUTHOR BLOCKED
```

来源是 `create_version` 里这一句（`history.py` 约 147 行）：

```python
newest = conn.execute("SELECT max(created_at) FROM version WHERE source <> 'manual'").fetchone()[0]
cleanup_at = _timestamp(datetime.fromisoformat(newest)) if newest else stamp
```

**什么输入下它会出错**：`history/index.sqlite3` 里任意一行的 `created_at` 不是 ISO 8601——被别的工具或别的版本写过、部分损坏、或者作者手工编辑过。

值得注意的是 `_cleanup` **自己已经防住了这件事**（逐行 `except ValueError: continue`），说明作者清楚这个值可能是坏的；只有 `newest` 这一处的解析没有同样的保护。而它现在挂在 36 条内容写路由的必经之路上，所以一行坏数据 = 作者一个字都存不下来。

这正是你说的「这一格最贵的不变量」，而它现在有一个洞。

---

## 2 · 「只记 warning」有没有变成「静默」（协调端 item 2）

**没有变成静默——两处都真的会打出一行。** 但两处的信息量一个太少、一个太多，方向正好相反。

### 守卫那条：不静默，但**没法诊断**

```
session history snapshot skipped for package=夜航船.navelstar
```

- ✅ 包路径缩成了 basename，守住了 `logging-guidelines.md` 的「Package paths are reduced to a basename」。
- ✅ 没有正文、没有密钥。
- ⚠️ **没有 reason code，也没有异常类型。** 指南写的是「`WARNING`: rejected package or client input —— **a reason code**, never the input」，以及「`ERROR`: unexpected local failure —— **exception type and operation name**」。磁盘满、权限不对、索引损坏——三种在日志里长得**一模一样**。这本来更像 `ERROR` 那一档（unexpected local failure），至少该带上异常类型。
- 措辞本身「今天的兜底没存上」表达得算清楚（`session history snapshot skipped`），不必改词。

### 清理那条：**违反了指南的红线**

实测它真正打出来的是：

```
history snapshot cleanup skipped: id=2026...  error=[Errno 1] Operation not permitted:
  '/private/var/folders/.../作者的文档/夜航船·卷三.navelstar/history/2026....sqlite3'
```

`error=%s` 把 `OSError` 的字符串整个塞进去，而 `OSError` 的字符串里带着**完整绝对路径**——包含作者的文件夹名和包文件名。

`logging-guidelines.md` 明确写着「Package paths are reduced to a basename」，而且它的「Known gap」一节专门说包路径会暴露作品**标题**，那一节把这件事作为 uvicorn access log 的**已知例外**接受下来，并叮嘱「Do not paste that log into a bug report unedited」。**现在后端自己的模块也开始往日志里写完整包路径了**，等于把那个已知缺口从 uvicorn 扩散到了业务代码。

`test_no_content_leaks.py` 抓不到：它比对的是**种子作品的正文片段**，包路径不在片段表里（测试用的是 tmp_path 名字）。所以这一条不会被现有测试报出来。

**两处的修法都是一行**：守卫那条把异常类型带上（`type(exc).__name__`），清理那条把 `error=%s` 换成异常类型、或只留 basename。

---

## 3 · 进程锁（协调端 item 3）

**多线程成立，多进程不成立——按你说的，确认过，是噪音不是错误。**

`_SESSION_LOCK = threading.Lock()` 是模块级、进程内的。实测（`exp_mp.py`，4 个 `spawn` 出来的独立进程用 Barrier 对齐后同时首写）：

```
4 separate PROCESSES, simultaneous first write -> 2 session snapshot(s)
```

退化形态就是当天多出一两条 `session`，**不丢数据、不影响还原**，符合你的裁决。

补一条让你放心的事实：`backend/app.py:556` 是 `uvicorn.run(create_app(args.package), host=..., port=...)`，**没有 `workers=` 参数，就是单进程**。所以按今天的启动方式这条路径根本走不到；要走到得有人加 `--workers`，或者同时开第二个实例指向同一个包。多线程那一路（同一进程内的线程池并发）已经被这把锁真正挡住了。

---

## 4 · unlink 失败的新路径（协调端 item 4）

### ✅ 代码是对的，两种状态真的互斥了

`unlink` 循环已经挪出 `try/except/finally`（放在 `conn.close()` 之后），每次 unlink 各自 `try/except OSError` 记 warning。上一轮那条「`except` 里 `output.unlink()` 把新快照删掉」的路径不复存在。

实测（`exp_unlink_real.py`，构造一个**真的会被清理**的行——同一天两条、都超过 7 天——再把它的文件换成非空目录让 `unlink` 抛错）：

```
history snapshot cleanup skipped: id=... error=[Errno 1] Operation not permitted: ...
create_version returned normally: 20260828090213
doomed row removed from index: True
doomed FILE (the blocked dir) still on disk: True -> orphan, re-cleanable
new row in index: True  new file exists: True
=> NO indexed hole. index row and file agree.
=> the new version restores fine.
```

**残留物只有孤儿文件，没有「索引说有、文件没了」。** 上一轮 NEW-2 关掉了。

### 🔴 M2：但守着它的那条测试**是空跑**

`test_cleanup_unlink_failure_keeps_new_index_and_file` 用的两行分别在**第 8 天**和**第 0 天**——**不同日期**，各自是自己那一档的唯一存活者，所以什么都不会被清理。我把 `_cleanup` 的返回值打印出来（`exp_vacuous.py`）：

```
what _cleanup returned on each save: [[], []]
removed list on the decisive save: []
=> the unlink loop NEVER RUNS in this test.
```

unlink 循环一次都没执行，那两条断言（新行在索引里、新文件在盘上）**无论循环体里写什么都成立**。

变异证实：

| 变异 | 结果 |
| --- | --- |
| 把 unlink 循环搬回 `try` 里 | **136 passed** 🔴 |
| **把上一轮那个删数据的行为原样放回去**（`except OSError` 里改成 `output.unlink(missing_ok=True)`） | **136 passed** 🔴 |

**上一轮那个「索引说有、文件没了」的 bug 现在可以原封不动地长回来，136 个测试不会有任何反应。** 这是本轮最该修的测试。

要能变红：两条自动版本放**同一个日期、且超过 7 天**，让较早那条真的进 `removed`，再把它的文件变成 unlink 不掉的东西。

---

## 5 · 完整性校验的三个分支（协调端 item 5）

**三个变异逐个跑，全部变红。上一轮的第三处空档已关闭。**

| 变异 | 结果 |
| --- | --- |
| 整行删 `integrity = check.execute("PRAGMA integrity_check")…` 及其判断 | **1 failed** ✅ |
| 删 `if table is None: raise` | **1 failed** ✅ |
| 删 `if work is None: raise` | **1 failed** ✅ |

`integrity_check` 的结果现在真的参与控制流（`if integrity != ("ok",)`），三条新测试（`test_snapshot_integrity_failure_is_rejected` / `..._without_work_table_...` / `..._without_work_row_...`）各钉一条分支，而且都断言了具体的错误措辞，不是只断言「抛了异常」。`except InvalidSnapshotError: raise` 放在 `except (sqlite3.DatabaseError, OSError)` 之前，保证结构性拒绝不会被降级成笼统的 "damaged"。**这一条修得很干净。**

---

## 6 · 保留策略对「收紧」敏感了吗（协调端 item 6）

**大幅收紧看得见了；差一天的收紧仍然看不见。**

| 变异 | 结果 |
| --- | --- |
| 7 天 → 8 天 | **1 failed** ✅ |
| 7 天 → **6 天** | **136 passed** 🟡 |
| 7 天 → 1 天 | **1 failed** ✅ |
| 7 天 → 0 天 | **1 failed** ✅ |

新加的 `recent_a` / `recent_b`（第 6 天同一日期的两条）挡住了 1 天、0 天这种把整条「近 7 天全留」抹掉的改动——**上一轮真正危险的那个方向已经堵上了**。

剩下的洞只有一格宽：`recent_a` 的 age 恰好是 6 天，窗口改成 6 天时 `6d <= 6d` 仍然成立，所以两条都还在；`day7` 那一天只有一条，落进日档位也照样是当天唯一存活者。要堵上得在**第 7 天那个日期**放两条。

**我不认为这条必须修**——off-by-one 的收紧最多多删一天的中间版本，和上一轮那个「整条规则消失」不是一个量级。记进遗留清单即可。

---

## 7 · P4 / P9 的注释（协调端 item 7）

### ✅ P9 写了，而且**写全了**

`history.py` 在 `restore_version` 的返回处：

> `revision` is the snapshot's counter: restore can move it backward, and later writes can reuse the same number for different content. **Do not use it alone to decide staleness. A successful restore is the signal to re-GET /work and replace writeQueue's entire confirmed state.**

三件事都在：**会倒退**、**会重号**、**该拿什么判**（restore 成功返回本身 → 重新 `GET /work` → 整体换掉 `writeQueue` 的已确认状态）。这正是我上一轮要求的内容，也正是 design 5.4 第 5 步。**没有意见。**

### ✅ P4 也写了，措辞里有一处因果稍松

同一段：

> The backend does not block pre-restore queued writes: a concurrent write can return 200 and commit successfully, yet its content is discarded into the old inode after replacement **because revision never blocks writes**.

三个事实都对：并发写会返回 200、内容被丢进旧 inode、revision 从不拦写入。只有末句的 "because" 把两件事并成了一件——内容被丢弃的直接原因是**那个连接握着被换走的 inode**，而 "revision never blocks writes" 解释的是**这次写入为什么会被接受**。不影响读者理解要防什么，**不要求改**。

### 一条给波 2 的提醒（不是缺陷）

这两段注释都在 `history.py` 里。波 2 前端实际消费的是 `schema.ts`／OpenAPI，而 `app.py` 的 `HistoryRestoreResponse` 仍然没有 docstring，所以这些话不会出现在生成的类型里。**请在波 2 的任务书里把 P9 那三句原样抄一遍**，别指望前端的人去读后端注释。

---

## 8 · 这一轮新引入的不能红的检查（协调端 item 8）

前两轮各找到两处、三处。**这一轮找到两处**，一处是上面的 M2，另一处如下——而且它牵出一个需要你拍板的问题。

### 🔴 M3：`packageTitle` 整个特性**零覆盖**

三个变异，全部 **136 passed**：

| 变异 | 结果 |
| --- | --- |
| 索引里永远记空标题（`package_title = ""`） | **136 passed** 🔴 |
| `restore` 返回一个与快照无关的常量 | **136 passed** 🔴 |
| `list_versions` 一律返回空 `packageTitle` | **136 passed** 🔴 |

`backend/tests/` 里 grep `packageTitle` / `package_title` —— **一处都没有**。契约测试也拦不住：它对模型属性用的是 `set(model_schema["properties"]) >= keys` 这种**超集**断言，`keys` 还是 `{id, createdAt, label, source}`（`test_contract.py` 这一轮没动），所以新加一个字段既不被要求、也不被校验。

为什么这条比一般的漏测严重：**你这次的边界决定「不自动拒绝、判断交作者、波 2 前端在确认框里展示」，全部的安全性就压在这一个字段上。** 它要是悄悄变成空串——而这正是变异 1 的行为，也正是所有**迁移前既有索引行**的实际取值（`ALTER TABLE … DEFAULT ''`，实测 `packageTitle: ''`）——确认框就没东西可展示，那道唯一的人工闸门就没了，而 136 个测试一声不吭。

### 🔴 顺带发现：**那个边界决定按现在的契约做不出来**

两个 `packageTitle` 来源不同：`GET /history` 给的是**索引行**里、存快照那一刻记下的标题；`restore` 给的是**从快照文件里读出来**的标题。在「文件被串包覆盖、索引行没动」这个**它们本来要防的场景**里，两者恰好不一致。实测：

```
GET /history says packageTitle = '夜航船'    <- 确认框会展示的就是这个
restore response says packageTitle = '另一本书'  <- 只在替换发生之后才到达
my book is now: '另一本书'
```

也就是说：**确认框会说「要还原《夜航船》吗」，作者点确认，书变成了《另一本书》。** 能让作者做出正确判断的那个值，在校验阶段就算出来了，却要等替换完成之后才返回。

这不是实现方做错了——是这个契约还差一步。**两条路，请你选一条**（我倾向前者，改动更小、也让列表天然带着真相）：

- **A**：`list_versions` 的 `packageTitle` 改成从**快照文件**里读（列表变贵，但列表本来就不高频）；
- **B**：加一个预检端点／让 `restore` 支持 `dry_run`，前端在弹确认框之前先问一次。

无论选哪条，都请配一条测试把「串包时列表里显示的是快照自己的标题」钉住——那条测试就是 M3 要补的那条。

### 🟢 另外两条新代码是有覆盖的

- `test_unwritable_history_does_not_block_work_write` **能红**（把守卫的 `except` 换成接不住的异常类型 → 1 failed）✅
- 迁移路径（`ALTER TABLE ADD COLUMN package_title`）实测能把旧 schema 的索引读出来，不报错 ✅（取值是空串，见上）

---

## 明确结论

**修完下面 3 条即可收口。** 其余全部可以带进波 2。

| # | 必须先修 | 为什么不能留到波 2 |
| --- | --- | --- |
| **M1** | 守卫再接住 `ValueError`（或给 `newest` 的解析加 `try`）；补一条「索引里 `created_at` 坏掉时 `PATCH /work` 仍 200 且落库」的测试 | 这是「兜底不许否决作者编辑」这条不变量本身的洞，而那条不变量是本格最贵的 |
| **M2** | 把 `test_cleanup_unlink_failure_keeps_new_index_and_file` 的两行改成**同一日期、都超过 7 天**，让清理真的发生 | 上一轮那个删数据的 bug 现在能原样长回来而测试全绿；它已经回归过一次了 |
| **M3** | 先定 A 还是 B（见第 8 节），然后补一条钉住 `packageTitle` **取值**的测试 | 你这次的边界决定完全依赖这个字段，而它现在既无覆盖、又在该报警的场合给出错误的值 |

---

## 遗留清单（可随波 2 补，逐条一句话）

> 下面每条都不阻塞收口。按我的判断从「值得顺手做」到「记着就行」排列。

1. **日志缺原因**：守卫那条 warning 只说「跳过了」，不带异常类型，磁盘满／权限／索引损坏三种在日志里长得一样——加上 `type(exc).__name__` 即可。
2. **日志泄完整包路径**：清理那条 warning 的 `error=%s` 把 `OSError` 的字符串（含完整绝对路径与作品名）写进了日志，违反 `logging-guidelines.md` 的「Package paths are reduced to a basename」；换成异常类型或 basename。
3. **`packageTitle` 对旧索引行是空串**：迁移用的是 `DEFAULT ''`，所以 `268afb3` 之前存下的每一条历史版本都没有标题——波 2 的确认框必须处理空值，不能假定它一定有内容。
4. **保留策略仍看不见「差一天」的收紧**：7 天改 6 天全绿；要堵上需要在第 7 天那个日期放两条自动版本。
5. **`revision` / `writeQueue` 的交接**：`app.py` 的 `HistoryRestoreResponse` 没有 docstring，P9 那三句只活在 `history.py` 的注释里，不会出现在 `schema.ts`——请把那三句原样抄进波 2 的任务书。
6. **`writeQueue` 缺「整体换掉已确认状态」的入口**：现在只有按槽的 `restore(confirmed)` 用于回滚，design 5.4 第 5 步要的那个整体替换入口是波 2 要新加的东西。
7. **会话兜底跨进程会重复**：`threading.Lock` 是进程内的，多进程下一天可能多出一两条 `session`；今天 `uvicorn.run` 没有 `workers=`，走不到——**若将来加多进程，先把这条改成基于索引表的唯一约束**。
8. **还原不关连接（上一轮 P4）**：还原进行中的并发写入会返回 200 而内容被丢弃；注释已写明，等有了连接注册表再处理。
9. **rename 与删 `-wal` 之间的崩溃窗口（上一轮 P3）**：注释已写明并接受，同样等连接注册表。
10. **`derived/` 清理是尽力而为（上一轮 P11）**：`ignore_errors=True` 让「没删掉」不可见；等出现重建消费者时改成可观测错误。
11. **`POST /history` 的 `label` 对自动来源也必填**：波 3 走 HTTP 存 `before-apply` 时必须自己编一个标签，会和 `before_apply()` 里硬写的「应用变更前」分叉；顺便，`source` 完全由客户端指定，任何客户端都能造一条 `session`。
12. **契约测试对模型属性用的是超集断言**：`set(model_schema["properties"]) >= keys`，所以新加字段永远不会被要求或校验——这正是 M3 能溜进来的结构性原因，值得单独收紧一次。
13. **`test_write_routes_disable_response_filtering` 豁免了整条 `/history` 路径**：只有 `GET /history` 需要豁免，`POST /history` 的 `response_field` 仍是 `None`；将来谁给它加 `response_model`，响应过滤会悄悄打开。
14. **孤儿快照没有回收机制**：unlink 失败留下的孤儿文件（以及被杀进程留下的半个 `VACUUM INTO` 输出）目前只记日志，没有任何东西会在后续清理里把它们收走。

---
---

# 第四轮复审 · `268afb3..ede5110`

评审人：Claude（`tap-be-w4-history-review`）· 2026-08-28
基线：合并之后**直接在 worktree 上跑**（谢谢，省了导副本）。变异测试仍然在 `ede5110` 的一份隔离副本上做，**worktree 的代码一个字节没动**。
`138 passed` / `ruff` 干净 / `mypy` 干净。协调端已验的三条（M1、M2、M3 预检端点）我没有重复。

## 结论（先说）

**还差 2 条，都很小——一条改 1 行，一条加 1 个测试。修完就收口。**

M1 / M2 / M3 三条我逐条独立复核过，**都是真修，不是表面修**：

- **M1**：两道防线（`create_version` 里给 `newest` 的解析加 `except ValueError`，守卫的捕获面加上 `ValueError`）。单独拆掉任何一道，测试仍绿；**两道同时拆掉 → 1 failed**。所以测试钉的是**不变量本身**（作者不被挡住），不是某一条实现路径——这是对的写法，冗余是有意的。
- **M2**：fixture 加了第三行（同一日期、都超过 7 天），`_cleanup` 现在真的返回 `['2026…']`、unlink 真的抛了 `PermissionError`、新行与新文件都保住。**我把 `_cleanup` 的返回值打出来确认了，不再是空跑。**
- **M3**：预检端点成立，`packageTitle` 从零覆盖变成有覆盖——上一轮全绿的三个变异里有两个现在会红（见第 4 节）。

新引入的东西也基本干净：契约按 `delete-impact` 的先例做的，日志两条红线都守住了。**但预检端点自己带进了一处新的不能红的检查，还有一个 GET 写文件的副作用。**

---

## 1 · `restore-impact` 自己的失败面（协调端 item 1）

### ✅ 七种失败模式里六种都优雅降级

判据：**不许 500，要返回一条能显示的信息**。实测（`exp_impact.py`）：

| 快照的状态 | 返回 |
| --- | --- |
| 健康 | `200 {"packageTitle":"夜航船","createdAt":"…","integrityOk":true}` |
| 垃圾字节 | `200 {"packageTitle":"","integrityOk":false}` |
| 0 字节 | `200 {"packageTitle":"","integrityOk":false}` |
| 是个目录 | `200 {"packageTitle":"","integrityOk":false}` |
| 文件不存在 | `200 {"packageTitle":"","integrityOk":false}` |
| 文件不可读（0000） | `200 {"packageTitle":"","integrityOk":false}` |
| **`history/` 整个不可读（0000）** | **500** |

前六种正是你要的「这份快照读不出来」——`integrityOk:false` 是个前端可以直接拿去显示的信号，而且和「作品标题恰好是空串」区分得开（那种情况 `integrityOk` 是 `true`）。

### 那唯一的 500 不是新的卡点——我量过了

`history/` 不可读时，**整个历史面都是 500**，而作者的写入不受影响：

```
GET /history           -> 500
GET restore-impact     -> 500
POST /history          -> 500
POST restore           -> 500
PUT chapter text       -> 200      ← 最贵的那条不变量，完好
```

所以 `restore-impact` 并没有比它旁边的 `GET /history` 更糟——作者根本走不到预检那一步，列表就先空了。**这不是「第二个让作者卡住的东西」**，它是「历史功能在目录不可读时整体不可用」，而这条是四轮之前就有的，且不影响写作。**记进遗留清单，不阻塞收口。**

### 🔴 必修 A：`restore-impact` 会**创建**一个 0 字节的快照文件（GET 写文件）

`restore_version` 有这道闸：

```python
if not snapshot.is_file():
    raise NotFoundError(f"history snapshot is missing: {version_id}")
```

`restore_impact` **没有**。而 `sqlite3.connect(path)` 对不存在的路径的行为是**建一个新库**。实测：

```
before call: file exists = False
after  call: file exists = True   size = 0
restore-impact said: 200 {"packageTitle":"","integrityOk":false}
then POST restore   -> 422 {"error":"invalid_snapshot","detail":"history snapshot has no work table: …"}
```

三个后果：

1. **一个 GET 往作者的包里写文件。** 预检是只读语义，它现在有写副作用。
2. **它把一条干净的错误换成了一条含混的错误。** 调用之前 `POST restore` 会说 `history snapshot is missing`（`not_found`，404）；调用之后变成 `history snapshot has no work table`（`invalid_snapshot`，422）。作者点开确认框这个动作本身，改变了他之后会看到的报错。
3. **它凭空造出一个孤儿。** `snapshot.is_file()` 从此为真，这个 0 字节文件不会被任何东西回收（见遗留清单）。

**什么输入下它会出错**：索引里有行、文件却不在——同步盘删掉了、作者手工清过 `history/`、或波 2 的列表里点到一条文件已丢的版本。

修法就是把 `restore_version` 那三行原样搬过来（文件不在就 `NotFoundError`），**一行判断的事**。

### 🔴 必修 B：这条降级路径**一个测试都没有**

变异（在隔离副本上）：

| 变异 | 结果 |
| --- | --- |
| `integrityOk` 恒为 `True` | **138 passed** 🔴 |
| 把 `except (sqlite3.DatabaseError, OSError)` 换成接不住的异常类型（坏快照不再降级、直接抛） | **138 passed** 🔴 |

唯一那条测试 `test_history_restore_impact_reads_snapshot_identity` 用的是**健康快照**，断言 `integrityOk: True`。**没有任何地方断言过它能返回 `False`。**

也就是说：本节上面那张表里六行「优雅降级」的行为，**是我刚跑出来的，不是测试保证的**。哪天有人把 `try/except` 收窄、或者把 `integrity_check` 的比较写错，预检就会从「显示读不出来」退化成 500，而 138 个测试一声不吭——**那正好就是你 item 1 要防的那件事**。

考虑到这个任务里已经有三次「修好了、但守着它的测试看不见」（P5 的文件泄漏、unlink 修复的空跑、`packageTitle` 的零覆盖），这一条我建议在收口前钉上。**一条测试的事**：拿一个损坏的快照打预检，断言 `200` 且 `integrityOk == false`。

---

## 2 · `restore-impact` 与 `restore` 会不会答得不一致（协调端 item 2）

**内容层面的不一致：单用户不可达。** 要让两次读同一个 `version_id` 得到**不同内容**，得有第三方在两次调用之间重写那个快照文件——同步客户端或作者手工操作。后端自己没有任何路径会改写一个已存在的快照文件。

**可用性层面的不一致：可达，但方向是良性的。** 实测：作者对一条 8 天前的自动版本打开确认框，这期间任何一次保存都会触发保留策略，把那条清掉：

```
impact on an 8-day-old automatic version: 200 {"packageTitle":"夜航船","createdAt":"2026-08-17T06:00:00Z","integrityOk":true}
...meanwhile a new save prunes it; then restore -> 404 {"error":"not_found","detail":"history version does not exist: …"}
```

预检说「可以」，确认之后 `restore` 干脆地报 404 —— **不会错还原成别的东西**，只是白点了一次。

**按你的裁决：确认为可达但只在良性方向，只记不修。** 唯一要带给波 2 的是：确认框点「确定」之后要能处理 404（提示「这份历史版本刚刚被自动清理了」），不能当成未知错误。

---

## 3 · 契约表里新加的那条（协调端 item 3）

**完全按 `delete-impact` 的先例做的，逐项对得上。**

| | `delete-impact`（先例） | `restore-impact`（新） |
| --- | --- | --- |
| 方法 | `@app.get` | `@app.get` ✅ |
| 声明 | `response_model=None, responses={200: {"model": DeleteImpact}}` | `response_model=None, responses={200: {"model": HistoryRestoreImpact}}` ✅ |
| 进 `expected` | 是 | 是 ✅ |
| 也进路由完备性并集 | 是 | 是 ✅（和先例一样是冗余的——它已经在 `expected` 里了——但这是既有写法，不是新偏差） |
| 响应模型基类 | `ResponseModel`（camelCase 别名） | `ResponseModel` ✅ |

形状断言确实会咬（只跑 `test_contract.py`）：

| 变异 | 结果 |
| --- | --- |
| `HistoryRestoreImpact` 去掉 `integrity_ok` | **1 failed** ✅ |
| `restore-impact` 不声明响应模型 | **1 failed** ✅ |

**没有意见。**

---

## 4 · `packageTitle` 的断言现在能红了吗（协调端 item 4）

**三个里两个能红了，剩下一个是低风险的那个。**

| 变异（上一轮全部 138 passed） | 本轮 |
| --- | --- |
| 索引里永远记空标题 | **2 failed** ✅ |
| `list_versions` 一律返回空 `packageTitle` | **1 failed** ✅ |
| `restore_impact` 返回空 `packageTitle` | **1 failed** ✅ |
| **`restore` 响应里的 `packageTitle` 换成无关常量** | **138 passed** 🟡 |

`backend/tests/` 里 grep `packageTitle`，取值断言在两处：预检端点（`test_history.py:122`）和 `list_versions`（`:142`）。

剩下那条（`restore` 响应的 `packageTitle`）**风险已经降下来了**：你选了预检方案，作者做判断依据的是 `restore-impact` 的返回，而它有覆盖；`restore` 响应里那个字段现在只是事后回执。**不阻塞收口，进遗留清单。**

顺带说一句：你选的是我上一轮列的方案 B（预检端点）而不是我倾向的 A（列表直接读快照）。**B 更好**——它没有把列表变贵，而且照搬了 `delete-impact` 这个项目里已经有的形状，前端那边也有现成的心智模型。我上一轮的倾向作废。

---

## 5 · 日志（协调端 item 5）

**两条红线都守住了，异常类型也补上了。** 实测打出来的原文：

```
backend.app:     session history snapshot skipped for package=夜航船·卷三.navelstar reason=OperationalError
backend.history: history snapshot cleanup skipped: id=2026…  reason=PermissionError
```

- ✅ **basename**：上一轮那条把 `OSError` 字符串整个塞进去、带出完整绝对路径（含作者文件夹名）的问题没了，`error=%s` 换成了 `reason=%s` + `type(exc).__name__`。守住了 `logging-guidelines.md` 的「Package paths are reduced to a basename」。
- ✅ **异常类型**：两条都有 `reason=`，磁盘满（`OperationalError`）和权限（`PermissionError`）现在在日志里分得开。
- ✅ **无正文、无密钥**。
- ✅ 指南要求 `WARNING` 带「a reason code」——`reason=OperationalError` 就是。

**没有意见。**

---

## 6 · 这一轮新引入的不能红的检查（协调端 item 6）

前三轮各两处、三处、一处。**这一轮一处**，就是第 1 节的**必修 B**：

- `integrityOk` 恒为 `True` → 138 passed
- 坏快照不再降级、直接抛 → 138 passed

预检端点的整个「对坏快照要能说人话」的行为没有任何测试守着。详见第 1 节。

另有一条不算「不能红」、但属于同类的小回退：

- **`restore_impact` 又用回了 `with sqlite3.connect(snapshot) as check:`**（`history.py:211`）。sqlite3 的 `with` 是**事务**上下文管理器，不关连接;第三轮已经把 `restore_version` 改成 `check = sqlite3.connect(...)` + `try/finally: check.close()`（`history.py:240`），新函数没沿用。每次预检泄漏一个连接和一个 fd。macOS/Linux 上等 GC；Windows 上会挡住后续对该文件的操作。**进遗留清单。**

---

## 明确结论

**修完下面 2 条即可收口。两条加起来不超过十行。**

| # | 必须先修 | 代价 |
| --- | --- | --- |
| **A** | `restore_impact` 补上 `if not snapshot.is_file(): raise NotFoundError`（照抄 `restore_version`），别让一个 GET 在作者的包里建文件、也别把干净的 404 换成含混的 422 | 1 行 |
| **B** | 补一条测试：损坏的快照打 `restore-impact`，断言 `200` 且 `integrityOk == false`。这条降级路径现在完全没有覆盖，而它就是 item 1 的主题 | 1 个测试 |

除此之外，**M1 / M2 / M3、契约、日志、进程锁注释我都独立复核过，没有意见。**

---

## 遗留清单（第四轮更新版 · 可原样带进波 2）

> 相对上一轮：**删掉 2 条**（日志缺原因、日志泄完整路径——本轮已修），**新增 4 条**（第 15–18 条）。其余 12 条逐条复核仍然成立。
> 每条一句话，都不阻塞收口。

1. **保留策略仍看不见「差一天」的收紧**：把 7 天窗口改成 6 天，138 个测试全绿（本轮在 `ede5110` 上复验过）；要堵上需要在第 7 天那个日期放两条自动版本。
2. **`packageTitle` 对旧索引行是空串**：迁移用的是 `DEFAULT ''`，`268afb3` 之前存下的每条版本在**列表里**都没有标题——不过 `restore-impact` 是从快照文件读的，确认框仍拿得到真话，所以只影响列表的展示，波 2 别把列表里的空标题当成异常。
3. **`revision` 的交接**：`app.py` 的 `HistoryRestoreResponse` 没有 docstring，P9 那三句只活在 `history.py` 的注释里、不会进 `schema.ts`——请把「会倒退、会重号、判据是 restore 成功返回而不是比数字」原样抄进波 2 的任务书。
4. **`writeQueue` 缺「整体换掉已确认状态」的入口**：现在只有按槽的 `restore(confirmed)` 用于回滚，design 5.4 第 5 步要的整体替换入口是波 2 要新加的。
5. **确认框要能处理确认后的 404**：预检说「可以」之后，保留策略可能在作者读对话框时把那条清掉，`restore` 会返回 `not_found`——提示「这份历史版本刚刚被自动清理了」，别当未知错误（本轮实测可达，良性）。
6. **会话兜底跨进程会重复**：`threading.Lock` 是进程内的；今天 `uvicorn.run` 没有 `workers=` 走不到，若将来加多进程，先把它换成索引表上的唯一约束。
7. **还原不关连接**：还原进行中的并发写入会返回 200 而内容被丢弃，注释已写明，等有了连接注册表再处理。
8. **rename 与删 `-wal` 之间的崩溃窗口**：注释已写明并接受，同样等连接注册表。
9. **`derived/` 清理是尽力而为**：`ignore_errors=True` 让「没删掉」不可见，等出现重建消费者时改成可观测错误。
10. **`POST /history` 的 `label` 对自动来源也必填**：波 3 走 HTTP 存 `before-apply` 时得自己编标签，会和 `before_apply()` 里硬写的「应用变更前」分叉；且 `source` 完全由客户端指定，任何客户端都能造一条 `session`。
11. **契约测试对模型属性用超集断言**（`set(properties) >= keys`）：新加字段永远不会被要求或校验，这正是 `packageTitle` 当初能零覆盖溜进来的结构性原因，值得单独收紧一次。
12. **`test_write_routes_disable_response_filtering` 豁免了整条 `/history` 路径**：只有 `GET /history` 需要豁免，`POST /history` 的 `response_field` 仍是 `None`；将来谁给它加 `response_model`，响应过滤会悄悄打开。
13. **孤儿快照没有回收机制**：unlink 失败留下的孤儿、被杀进程留下的半个 `VACUUM INTO` 输出，目前只记日志，没有任何东西会在后续清理里收走它们。
14. **`history/` 不可读时整个历史面 500**：`GET /history`、预检、存、还原都是 500（作者的写入不受影响，实测 `PUT /chapters/c1/text` 仍 200）——四轮之前就有，波 2 的历史入口要能显示一个「历史功能暂时不可用」而不是崩掉。
15. **`restore` 响应里的 `packageTitle` 没有取值断言**：把它换成无关常量，138 个测试全绿；风险不高（作者的判断依据是预检的返回，那个有覆盖），但补一条断言很便宜。
16. **`restore_impact` 的连接不关**：`with sqlite3.connect(...)` 是事务上下文管理器不是 closing 的，每次预检泄漏一个连接和 fd；`restore_version` 已经是 `try/finally: close()`，新函数照抄一下即可。
17. **预检端点没有并发/竞态测试**：`restore-impact` 与 `restore` 之间的窗口目前只靠「单用户」这个前提，波 2 若引入自动重试或多标签页需要重新评估。
18. **`integrityOk` 的语义要写进波 2 的文案约定**：它为 `false` 时确认框应当**禁用**「还原」而不只是提示，否则作者仍然可以点下去，然后被 `InvalidSnapshotError` 挡在替换之前（后端会拦住，但那是一次白点）。

---
---

# 收口复审 · `ede5110..93449fc`

评审人：Claude（`tap-be-w4-history-review`）· 2026-08-28
`144 passed` / `ruff` 干净 / `mypy` 干净。协调端已验的两条我没有重复。

# 建议收口。

行为层面已经全部关闭，这一轮也没有带进新的行为缺陷。剩下的全部是守卫缺口（测试覆盖、日志粒度、未来多进程之类），按你的裁决一律进遗留清单，不作为拦合回的理由。

---

## 收口依据

### 1 · 两条必修都关闭了，而且关闭得比我要求的更整齐

`is_file()` 闸加上之后，**预检与还原在每一种受损状态下的判断都一致了**——这是我原本只敢期望「不再建文件」的地方，实测（`exp_close.py`，同一个受损快照先打预检再打还原）：

| 快照状态 | `restore-impact` | `restore` | 一致 | 预检有写副作用 | `work.sqlite3` |
| --- | --- | --- | --- | --- | --- |
| 健康 | `200 integrityOk=true` | `200` | ✅ | 无 | 替换 |
| 垃圾字节 | `200 integrityOk=false` | `422 invalid_snapshot` | ✅ | 无 | **未动** |
| 0 字节 | `200 integrityOk=false` | `422 invalid_snapshot` | ✅ | 无 | **未动** |
| 文件不存在 | `404` | `404 not_found` | ✅ | 无 | **未动** |
| 是个目录 | `404` | `404 not_found` | ✅ | 无 | **未动** |
| 文件不可读 | `200 integrityOk=false` | `422 invalid_snapshot` | ✅ | 无 | **未动** |

两点值得记下来：

- **预检在任何一种状态下都不再往包里写东西**，0 字节文件那条路彻底没了。
- **「目录」这一格的行为变了**（上一轮是 `200 integrityOk=false`，现在是 `404`），这是 `is_file()` 带来的连带变化，而且方向是对的：它让预检和还原用同一个判据说同一句话。**不是新缺陷。**
- 即使作者无视 `integrityOk=false` 硬点还原，后端仍然在替换之前拦住（`422`，`work.sqlite3` 未动）。**前端的闸门失效不会造成数据损失**，最坏是白点一次。

新加的注释也把第 2 项（预检不是预留、保留策略仍可能在这之间清掉它、届时 `restore` 正确地返回 404）写进了代码，和我上一轮的裁决一致。

### 2 · 四轮的最高风险不变量，在 `93449fc` 上逐条复跑

不是靠「144 passed」推断，是直接跑的：

```
1. history/ 不可写 -> 写入 status=200, 正文落库 '作者写的正文'                        OK
2. 40 自动 + 1 手动 -> 索引 34 行, 磁盘 34 个文件, 孤儿 0, 手动那条还在              OK
3. 还原之后 -> collab 三张表完整, derived 已清空且目录还在, 历史索引 2 条            OK
```

第 1 条是这一格最贵的不变量（兜底不许否决作者的编辑），第 2 条是第一轮那个「回收 0 字节」的头号问题，第 3 条是文件边界这条设计承诺。**都完好。**

### 3 · 我这四轮提的每一条的去向

| 轮次 | 我提的 | 去向 |
| --- | --- | --- |
| 第一轮 | 13 条（P1–P13） | 8 条改代码修掉；4 条（P3 崩溃窗口 / P4 并发写入被丢弃 / P7 UTC 天 / P11 derived 尽力而为）按裁决**接受并写进注释**，注释我核过、写的是那件事；P9 补了注释 |
| 第二轮 | 11 条（NEW-1…9 + P9/P4 注释） | 全部关闭：兜底否决、索引空洞、跨包身份、校验空档、保留策略收紧、会话竞态、两条注释 |
| 第三轮 | 3 条必修（M1/M2/M3） | 全部关闭，且 M1 是双防线 + 钉不变量、M2 不再空跑、M3 用预检端点解决 |
| 第四轮 | 2 条必修（A/B） | 本轮关闭 |

**没有一条是靠「改了措辞让评审闭嘴」过去的**，每一条我都做过变异或实测。四个「按裁决接受」的，注释里写的都是现象 + 后果 + 不修的理由，不是空话。

---

## 遗留清单 · 最终版（18 条，可原样带进波 2）

> 这两条改动**没有让任何一条失效，也没有新增任何一条**——数量仍是 18。
> 唯一的措辞更新在第 13 条：预检建 0 字节文件那条孤儿来源已经消失，其余来源仍在。
> **🔺 = 波 2 前端一开工就会撞上，建议放进波 2 前端那一格的任务书正文，不要只躺在清单里。**

### 🔺 波 2 前端开工即撞（7 条）

1. **🔺 确认框必须调 `GET /history/{id}/restore-impact`，用它返回的 `packageTitle` 展示「要还原成《X》」**——**不能**用 `GET /history` 列表里的 `packageTitle`：那是存快照时记进索引的值，快照文件被串包覆盖时它仍是作者自己的书名，正是该报警的场合给出错误答案。预检读的是快照文件本身。
2. **🔺 `revision` 不能单独用来判「我过期了」**——还原会让它**倒退**，之后再写若干次会**重号**（同一个数字对应不同内容）。判据是 `POST /history/{id}/restore` 成功返回这件事本身：收到就重新 `GET /work`，并把 `writeQueue` 的「已确认状态」**整体**换成新读到的那一份（design 5.4 第 5 步）。
3. **🔺 `writeQueue` 需要新增一个「整体换掉已确认状态」的入口**——现在只有按槽的 `restore(confirmed)` 用于回滚，第 2 条要的那个整体替换入口不存在，是波 2 要写的新代码。
4. **🔺 `integrityOk:false` 时确认框应当禁用「还原」**，而不只是提示——后端会在替换之前拦住（`422`，`work.sqlite3` 一个字节不动），所以不会丢数据，但那是一次白点。
5. **🔺 确认之后可能收到 `404 not_found`**——预检与还原之间，保留策略可能把那条清掉（实测可达）。提示「这份历史版本刚刚被自动清理了」，不要当未知错误。
6. **🔺 列表里旧版本的 `packageTitle` 是空串**——`268afb3` 之前存下的行迁移默认 `''`，列表渲染别把空标题当异常（预检仍能给出真实标题，所以确认框不受影响）。
7. **🔺 `history/` 不可读时整个历史面返回 500**（列表、预检、存、还原都是；作者的写入不受影响，实测 `PUT /chapters/…/text` 仍 200）——历史入口要能显示「历史功能暂时不可用」，不要崩掉整个页面。

### 后端 / 未来（11 条）

8. **保留策略看不见「差一天」的收紧**：7 天窗口改成 6 天，144 个测试全绿；要堵上需要在第 7 天那个日期放两条自动版本。
9. **`restore` 响应里的 `packageTitle` 没有取值断言**：换成无关常量测试全绿；风险低（作者的判断依据是预检），补一条断言很便宜。
10. **`restore_impact` 的连接不关**：`with sqlite3.connect(...)` 是事务上下文管理器而不是 closing 的，每次预检泄漏一个连接和 fd；`restore_version` 已经是 `try/finally: close()`，照抄即可。
11. **还原不关连接**：还原进行中的并发写入会返回 200 而内容被丢弃，注释已写明，等有了连接注册表再处理。
12. **rename 与删 `-wal` 之间的崩溃窗口**：注释已写明并接受，同样等连接注册表。
13. **孤儿快照没有回收机制**：预检建 0 字节文件那条来源本轮已消除；剩下 unlink 失败留下的孤儿、以及被杀进程留下的半个 `VACUUM INTO` 输出，仍然只记日志、没有任何东西会在后续清理里收走。
14. **`derived/` 清理是尽力而为**：`ignore_errors=True` 让「没删掉」不可见，等出现重建消费者时改成可观测错误。
15. **会话兜底跨进程会重复**：`threading.Lock` 是进程内的，今天 `uvicorn.run` 没有 `workers=` 走不到；将来若加多进程，先换成索引表上的唯一约束。
16. **`POST /history` 的 `label` 对自动来源也必填**：波 3 走 HTTP 存 `before-apply` 时得自己编标签，会和 `before_apply()` 里硬写的「应用变更前」分叉；且 `source` 完全由客户端指定，任何客户端都能造一条 `session`。
17. **契约测试对模型属性用超集断言**（`set(properties) >= keys`）：新加字段永远不会被要求或校验——这正是 `packageTitle` 当初能零覆盖溜进来的结构性原因，值得单独收紧一次。
18. **`test_write_routes_disable_response_filtering` 豁免了整条 `/history` 路径**：只有 `GET /history` 需要豁免，`POST /history` 的 `response_field` 仍是 `None`；将来谁给它加 `response_model`，响应过滤会悄悄打开。
