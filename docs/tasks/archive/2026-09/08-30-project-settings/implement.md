# 执行计划：项目设置与模型配置

父 [`implement.md`](../08-25-the-agent-proposes/implement.md) 的第 2A/2B/2C 节（派工教训）与第 3 节
（**每份 worker 任务书必须包含的 11 条**）**原样适用**，此处不复述，派工时逐条抄进任务书。

## 0 · 门禁状态

**2026-08-30：三条裁决全部到位，作者明确批准开工。** 门禁解除，本任务转 `in_progress`。
裁决内容见第 4 节，已落进 `prd.md` / `design.md` 对应条目——**派工时以那两份为准，不要照这张表复述**。

## 1 · 两块工作，串行不并行

| 序 | worktree | 实现 | 评审 | 内容 |
| --- | --- | --- | --- | --- |
| 1 | `tap-be-settings` / `tap-be-settings-review` | **Pi** | **Claude** | 两个配置文件的读写、四个接口、`configured_model()` 换血 |
| 2 | `tap-fe-settings` / `tap-fe-settings-review` | **Claude** | **Pi** | 设置模态框、模型面板、对话框右下选择器、停用态去路 |

**命名**：不带 `w<N>`。这不是 tap 树的「第五块新工作」——波 3（变更清单）**从未开工**、波 4（结构类工具）
**延后不是取消**，占用 `w5` 会让读的人以为前四块都做完了。按规范 `w<N>` 本就可省。
若前端确实需要拆成两块，用 slug 区分（`tap-fe-settings-modal` / `tap-fe-settings-picker`），**仍不引入 `w5`**。

**为什么串行**：前端 `npm run api:check` 拿生成的 openapi schema 对表，后端四个路由没合进来之前它必红。
先后端、评审通过、合回 `the-agent-proposes`，再起前端。前端等待期间可以先做纯 UI 壳（不接 API 的那部分），
但**不要**为了并行去手写一份假 schema——那正是「测量工具坏了看起来像被测对象坏了」的第八次。

## 2 · 文件归属（只准动这些）

**`tap-be-settings`**

```
backend/settings.py                 新增：两个配置文件的读写 + 遮蔽
backend/agent.py                    改 configured_model()（agent 构造与工具注册不动）
backend/app.py                      新增四条 /settings/* 路由
backend/response_models.py          新增响应模型
backend/tests/test_settings.py      新增
backend/tests/test_agent.py         改 63–64 行那两条 monkeypatch.delenv（见 design 8.4）
backend/tests/test_contract.py      把四条新路由加进 164 行的白名单集合
backend/tests/test_no_content_leaks.py  加 key 泄漏守卫
```

**`tap-fe-settings`**

```
frontend/src/settings/**            新增：SettingsModal、模型面板、右下选择器
frontend/src/variants/VariantA.tsx  253 行那个按钮接上 onClick（其余不动）
frontend/src/agent/errors.ts        新增 model_unavailable 分支（Q1=B 已定）
frontend/src/agent/CollabThread.tsx 停用态加「去设置里配」入口
frontend/src/api/**                 生成的类型跟着 openapi 更新
```

**两边都不许动**：`backend/history.py`、`backend/collab.py`、`backend/storage.py` 的迁移、
`backend/projection.py`、`contracts/projection-golden.json`。本任务与它们无关，改到就是越界。

## 3 · 验证（两边都跑，报告里贴实际数字）

```
后端：ruff check backend && mypy backend && python3 -m pytest backend -q
前端：cd frontend && npm ci && npm run verify
```

起 verify 之前先 `uptime` 量负载——**负载会把绿变红，但永远不会把红变绿**（父 implement §2A-bis）。
负载高于 ~15 时先等，不要把超时失败当成代码失败报上来。

## 4 · 三条裁决（2026-08-30 全部到位）

`orca orchestration ask` 走不通：本会话没有 active supervised Dispatch（Orca 重启后 dispatch 已结束），
三次调用全部返回 `dispatch_inactive`。**这是照着返回值核实出来的，不是从 `ok` 推的。**
改用 `orchestration task-create` + `gate-create`，问题挂在任务 `task_55361d84f7ee` 上，`gate-list` 已核实三条均为 `pending`：

| # | gate | 问题 | 我的建议 | 影响 |
| --- | --- | --- | --- | --- |
| Q1 | `gate_d17b48121258` | 作品包指定的模型不在本机启用池时怎么办 | — | **B**：返回 `503 model_unavailable`（新码），提示去设置里选，**绝不静默换模型**。已落 design 8.4 |
| Q2 | `gate_340ae0bfe2f0` | 右下选择器列的就是设置里勾选的启用池，确认 | — | **是**。选择器数据源 = 用户级启用池；选中结果落作品包。已落 design 8.7 |
| Q3 | `gate_34be076478e0` | `reasoning_effort` 不被支持时的表现 | — | **已拍板 2026-08-30：C，但收窄**。只有指认 `reasoning_effort` 的错误才去键重试一次；其余（模型名不存在、401、配额、500）当真错误原样抛出，**不重试**。已落 design 8.5 |


## 5 · 评审要盯的（除父 §4 通用清单外）

**这一节是本次开工的验收底线。逐条要有实跑证据——命令、输出、红的那一行。
不接受「我认为它会红」。** 说某个守卫能红，就把它改坏跑一次，把红出来的文件名和行号贴上来；
改坏之后没红，说明这条守卫从一开始就没在守东西，那要报上来，不是自己换个说法糊过去。

三条**必须**有实跑证据、缺一条不算完（CONTROL 2026-08-30 点名）：
**key 不进包** / **不偷环境变量** / **停用态没退化**。


| 门 | 可核对的检查 |
| --- | --- |
| key 不进包 | 配好 key、写点正文、存一份历史版本，然后 `grep -r` 整个 `.navelstar`（含 `history/*`）——**一个片段都搜不到**。把 key 故意写进包内任一文件，该测试**必须变红** |
| key 不回显 | 四个接口的响应体全文里搜不到明文，**包括刚 `PUT` 完那一次的回包** |
| 不偷环境变量 | 设 `OPENAI_API_KEY=leaked`、配置里留空 → **出站请求里不许出现 `leaked`**。**这条要能红**：把 `api_key or "-"` 改回省略参数，测试必须变红。<br>**别被「有个默认值挺方便」磨掉**：任何形式的「没填就回落到环境变量」都是这条要挡的东西，包括看起来无害的 `or os.getenv(...)` |
| 停用态没退化 | 完全没配时仍是 `503 model_not_configured` 老码老文案；写作、历史版本、导入导出全部照常。删掉「去设置里配」的入口，测试**不**该红（那是 UI 增量）；改掉错误码，测试**必须**红 |
| 还原不吃设置 | 存历史版本 → 改模型选择 → 还原 → **模型选择还是改后的那个**（design 8.1 的文件边界） |
| 拉不到列表不卡死 | 把 base_url 指向一个不存在的域名：面板给出可读原因，**并且手填模型名这条路本来就在那儿**，不是失败后才冒出来 |
| effort 不支持 | 造一个「模型名不存在」的 400 → **原样报错，且只发出一次请求**。请求次数要真的计数：文案对而悄悄发了两次，正是这条裁决坏掉的样子。再造一个指认 `reasoning_effort` 的错误 → 去键重试一次并记住。**把触发条件从「错误指认该参数」改成「状态码是 400」，第一条测试必须变红** |
| 配置文件容错 | 两个 `settings.json` 分别缺失 / 空对象 / 坏 JSON，六种情形应用都能起来，且设置面板说得清楚 |
| 测试不写真实目录 | 全套测试跑完，`~/.config/navelstar/` **没有被创建或修改**（`NAVELSTAR_CONFIG_HOME` 有没有真的生效） |

## 5.1 · 派评审必须写死基线 sha

实现树和评审树是两个 worktree，**它们之间没有任何自动同步**。评审不会自己长出实现的新提交，
也不该由它去猜「最新」是哪个。

派评审时，任务书里必须有一行明写：

```
基线 commit = <完整 sha>
```

评审报告开头也必须复述这一行。**实现之后又提交了，评审基线跟着往前走**，不许在旧 sha 上出结论——
否则评的是一个已经不存在的版本，证明不了要发的东西。

本次的实例：后端 r1 的 `c32891b` 落在 `settings.py`（+81）和 `app.py`（+13）上，
密钥那四条硬约束**全部**住在 `settings.py` 里；在 `a638097` 上出结论对这四条毫无证明力。

同一条规矩对前端那一波照用。

### 5.1.1 · 后端 sha 走过的路（评审基线每一轮都跟着前移）

| 轮次 | commit | 评审在哪个 sha 上出的结论 |
| --- | --- | --- |
| 初评 | `a638097` | `a638097`（F1–F13） |
| r1 | `c32891b` | — |
| r2 | `41dabc5` | — |
| r3 | `a25eb76` | `a25eb76`（复评：F1–F13 落实情况 + N1–N11） |
| r4 | `3b85a8e` | — |
| r5 | `94f6e1d` | `94f6e1d`（评审 r3，已派出） |

评审树 `tap-be-settings-review` 已 `--ff-only` 快进到 `94f6e1d`。

### 5.1.2 · r4 的独立复核（我在实现树上实跑，不是转述收工消息）

`ruff check backend` → `[]`；`mypy backend` → `No issues found`；`python3 -m pytest backend -q` → **204 passed**。

| 改坏 | 变红位置 |
| --- | --- |
| 让 `configured_model()` 的异常走一个回 `str(exc)` 的 503 分支 | `test_no_content_leaks.py:132`（密钥出现在响应体） |
| 在同一条路径上加 `logger.exception(...); raise` | `test_no_content_leaks.py:132`（密钥出现在日志） |
| 从 `ModelSettingsResponse` 删掉 `config_path` | `test_contract.py:257`（缺 `configPath`） |

三次都用 `cp` 备份还原，事后 `git status` 与 `git diff --stat` 均空。

**R17 值得单记一笔**：它原本是「守卫在守一个从没进过系统的字符串」——
`sk-test-secret-key` 全仓库只出现在 `test_no_content_leaks.py:33` 的断言里，从未被配置过，恒真。
现在响应与日志**两个半边分别改坏都能红**。

**冲突面守住了**：`a25eb76..3b85a8e` 里 `backend/app.py` 只动 10 行、`backend/tests/test_contract.py` 只动 1 行。

**r4 唯一没闭合的是重试的「可发现性」**：只加了 `assert hasattr(OpenAIChatModel, "_completions_create")`，
它挡改名、不挡绕过——而复评模拟的正是绕过（仓库一字未改，`test_settings.py` 13 passed，重试静默消失）。
已转 r5 的 R28，判据不变：**让 `request()` 不再经过被覆盖的方法，测试必须红。**

### 5.1.3 · `model_not_configured` 文案：裁决已下，改

原文案（`backend/agent.py:142`）让用户去设 `NAVELSTAR_AGENT_MODEL` / `OPENAI_MODEL`。
面板落地之后判据变了：它把用户指去一条产品已经替换掉的路，还和「不许回落到环境变量」的安全口径唱反调。

**这句话是直接显示给用户的**——前端 `errors.ts` 是 `message: detailOf(body) ?? "未配置模型。"`，
原样渲染后端的 `detail`，前端改不动，只能后端改。已进 r5 的 R29：指向项目设置，文案里不出现任何环境变量名。

`backend/agent.py` 不在冲突面那 6 个文件里。

## 6 · 与其它波次的关系

不依赖波 3、不解锁波 3、不改变波 4 的断点。详见 `design.md` 8.8。

**这次开工的是 `08-30-project-settings`，只有它。**
**波 3（`08-25-change-list`）至今未开工**，仍是 `planning`——读到这份计划的人不要据此以为清单也在做了。
波 4（结构类工具）**延后不是取消**，断点不变。

## 7 · 不合并到 `main`

本任务的产出合回 `the-agent-proposes`，由作者验收后统一决定。

## 7.1 · tap 交给集成的分支 = `the-agent-proposes`

2026-08-30 CONTROL 改了交付形态：不再一棵树一棵树请作者点，而是 **tap + wtw 合成一个能整体跑的原型**，
集成另派人做。它要一个明确的分支名。**答案是 `the-agent-proposes`，不另起集成分支，
也不把前端并进 `tap-be-settings`**——那是一格 worktree 的实现分支，把它交出去会让接手的人以为要从一格实现分支上集成。

**核过的现状**（`git branch --merged the-agent-proposes`，不是从印象里写的）：

| 分支 | 在 `the-agent-proposes` 里？ |
| --- | --- |
| `tap-be-w1-projection-tools` / `tap-be-w2-agent-loop` / `tap-be-w2-collab-read` / `tap-be-w4-history` | 是 |
| `tap-fe-w2-chat`（含 `tap-fe-w4-history`） | 是 |
| **`tap-fe-w1-golden`** | **是**——它没走评审、由协调端亲自复验三个变异后直接收口，但**确实已经合进主干** |
| `tap-be-settings` | 否，评审中 |
| `tap-fe-settings` | 否，实现中 |

也就是说**前后端两条线在主干上已经接上了**，集成时不需要再去接 `tap-fe-w1-golden`。
树外只剩本任务的两格。

**合并顺序（我来做，不派人）**：

1. `tap-be-settings` → `the-agent-proposes`（复评闭合之后）
2. `tap-fe-settings` → `the-agent-proposes`（前端评审闭合之后）

`tap-fe-settings` 的 base 是 `tap-be-settings@a25eb76` 而不是主干——因为
`frontend/scripts/openapi.mjs` 是 `from backend.app import create_app` 直接导 openapi 的，
四条 `/settings/*` 路由不在树里就生不出 schema。所以第 2 步做完时后端那条线已经在它的祖先里，两步顺序不能颠倒。

**保持随时可合**：主干上不做与本任务无关的改动；两格都不许 `git merge main`。

### 7.1.1 · wtw 与 tap 的冲突面（CONTROL 2026-08-30 给出，我复核过）

共同祖先 `051c978`。两侧都改过的文件，**就这几个**：

```
backend/app.py
backend/tests/test_contract.py
frontend/src/api/schema.ts
frontend/src/api/writes.ts
frontend/src/variants/VariantA.tsx
frontend/src/variants/VariantAWrite.tsx      ← 见下，第 6 个有条件
```

98 对 98 个提交只撞出这几个文件。**对这几个格外克制：能不动就不动，非动不可就写小的局部改动，
不要顺手重构、不要顺手格式化。** 一次无关的格式化会把一个本来自动能合的文件变成一次手工解冲突。

**复核结果（`comm -12` 两侧 `git diff --name-only 051c978...`）**：

- 对 **`wire-the-writes` 当前的头**算，交集是**前 5 个**。
- **`VariantAWrite.tsx` 是第 6 个，但只在 `wtw-fe-ui4` 合进 `wire-the-writes` 之后才成立**——
  这个文件 tap 侧改过，wtw 侧目前只有那条**尚未合入**的分支改过（`wire-the-writes` 自己是 0）。

两个数字都记下来，不是为了纠正谁：**它说明第 6 个文件什么时候变成冲突是有条件的**，
`wtw-fe-ui4` 落地那一刻起要按 6 个算。按 6 个防守是对的。

**`tap-fe-settings` 实际只会碰到其中 2 个，不是 3 个。**CONTROL 预判它会碰
`VariantA.tsx` / `VariantAWrite.tsx` / `schema.ts` 三个；派工时给的文件边界已经把第二个排除了：

| 文件 | tap-fe-settings 是否碰 | 说明 |
| --- | --- | --- |
| `frontend/src/variants/VariantA.tsx` | 碰 | 只接 253 行那个既有按钮的 `onClick`，其余一行不动 |
| `frontend/src/variants/VariantAWrite.tsx` | **不碰** | 我核过：这个文件里根本没有「项目设置」按钮，写作变体的入口不在这一轮。已明令实现者不要去加 |
| `frontend/src/api/schema.ts` | 碰 | `npm run api:generate` 的生成结果，不手改 |

`frontend/src/agent/errors.ts` / `transport.ts` / `CollabThread.tsx` / `frontend/src/settings/**`
都在这一格的边界里，但**都不在冲突面上**，改它们零集成代价。

**给集成那一步的一条提醒**：`frontend/src/api/schema.ts` 是 `frontend/scripts/openapi.mjs` 从
`backend.app.create_app().openapi()` 生成的，**不要手工解它的冲突**——两边后端先合完，
再跑一次 `npm run api:generate` 让它重新生成，比逐行合并又快又不会合错。

冲突面约束已于 2026-08-30 单独发给 `tap-fe-settings` 实现者（`msg_391941892b0d`），
后端 r4 的任务书里也写了同一条（`backend/app.py`、`backend/tests/test_contract.py` 两个命中）。

### 7.1.2 · 两树试合的实际结果（CONTROL 2026-08-30 内存内 `git merge-tree`，未碰任何 worktree）

基线 `wtw=cd253ae` / `tap=1e847cb`。**先前圈定的 6 个冲突面，5 个自动合上，只剩 1 个真冲突。**

| 文件 | 试合结果 |
| --- | --- |
| `backend/app.py` | 自动合上 |
| `backend/tests/test_contract.py` | 自动合上 |
| `frontend/src/api/schema.ts` | 自动合上（但见下，生成物不算数） |
| `frontend/src/variants/VariantA.tsx` | 自动合上 |
| `frontend/src/variants/VariantAWrite.tsx` | 自动合上 |
| **`frontend/src/api/writes.ts`** | **唯一冲突**，且是假冲突 |

`writes.ts` 的冲突形状：两侧各往**文件尾部**追加了一整段（tap 是历史版本那 12 个导出，
wtw 是正文与节拍／故事计划／时间轴那 28 个）。**零撞名**；两侧依赖的公共件
（`request` / `send` / `sendDeletion` / `Answered` / `WriteResult` / `WriteFailure`）
全在自动合好的前缀里；末行是共用的 `}`。解法：两块都留，给后追加的那块补一个 `}` 收尾。

**三条必须带走的告警：**

1. **这份试合不含 `tap-fe-settings`**（当时还没提交）。settings 一并回根树，这份试合作废要重跑。
   **不要拿「只剩 1 个冲突」当定论去放松 settings 的写法。**
2. **`schema.ts` 自动合上 ≠ 合对了。** 它是 `openapi.mjs` 的生成物，文本合并完全可能产出
   两边后端都不认的 schema。**统一口径：两边后端先合完，再跑一次 `npm run api:generate` 重新生成，不手工解它。**
3. `VariantAWrite.tsx` 不会和 wtw 的波5 选区工作撞车（CONTROL 第一封说反了，第二封已纠正）。

### 7.1.3 · `tap-fe-settings` 对 `writes.ts` 的实际改动（我核过工作区）

CONTROL 快照时担心 settings 会在 `writes.ts` 尾部形成「第三段追加」。**实况不是这样**，
`git -C tap-fe-settings diff -- frontend/src/api/writes.ts` 全文只有 **9 增 2 删**：

```
-type Answered =            → +export type Answered =
-async function request(    → +export async function request(
+ 七行注释：为什么 settings.ts 复用 request 而不是 send
```

**零新增导出、零尾部追加、零逻辑改动。**所以合起来仍然是「两段尾部追加」，不是三段。

这两个 `export` 是**必要的**，不是随手改：`/settings/*` 四条路由回 `{saved:true}` / `{models:[...]}`，
不带 `revision`，走 `send` 会全部挂在缺 revision 上；而一个自己重读 `/work` 去「刷新」的 settings 客户端
会告诉应用「作品变了」——而它没变。复用 `request` 是对的，抄第二份失败判定才会出事。

**但公共段到此为止**：已明令实现者除这两个 `export` 外**前 445 行一行不动**
（不改签名、不调顺序、不重排、不格式化），新东西一律进 `frontend/src/api/settings.ts`。
碰了公共段，一行就能解的假冲突会变成真冲突。

**我上一条发给实现者的「writes.ts 不归你，别碰」是错的**（它本来就在 `frontend/src/api/**` 边界内），
已发更正并明说「别回滚那两行」，见 `msg_730751ee18e1`。

### 5.1.4 · r5 的独立复核（同样是我在实现树上实跑）

`ruff` → `[]`；`mypy` → `No issues found`；`python3 -m pytest backend -q` → **204 passed**。
`grep -rn "NAVELSTAR_AGENT_MODEL\|OPENAI_MODEL" backend/` → **零命中**，环境变量名从后端用户可见文案里彻底消失。

**R28 闭合，判据兑现了**：把 `EffortRetryModel._completions_create` 改名，让 `request()` 绕过覆盖
（复评当初树外模拟的正是这一种，当时仓库一字未改仍是 `13 passed`）——

```
backend/tests/test_settings.py:127
RuntimeError: Unsupported parameter: reasoning_effort
1 failed, 15 passed
```

修法是二选一里的第 2 条：保留私有覆盖，但行为测试三处调用全部改走 `await model.request(...)`，
`hasattr` 那条结构守卫保留（挡改名，正交且便宜）。**生产代码一行没动**——
`settings.py` 不在 r5 的 `filesModified` 里，改的只有测试。这是对的：可发现性问题本来就出在测试上。

`cp` 备份还原，事后 `git status` 与 `git diff --stat` 均空。

**这一轮的教训值得记一句**：r4 交了 `assert hasattr(OpenAIChatModel, "_completions_create")`
就想收工，它挡改名不挡绕过。**「守卫存在」和「守卫守得住那个具体的失效方式」是两件事**——
判据必须写成「让 X 发生，测试必须红」，而不是「加一个关于 X 的断言」。

### 5.2 · 前端 `tap-fe-settings` 收口于 `716b9dc`

`716b9dc1cd166fbc72cd2d8403545128424e8e09`（`feat(frontend): add project settings modal and model config`），
19 个文件，+2155/−32，**全部在 `frontend/src/` 下**。

我自己在那棵树上跑了 `npm run verify`：api:check、tsc、**35 个文件 / 843 个测试**、vite build 全绿。
并且亲手证伪了两条安全守卫（不是转述收工消息）：

| 改坏 | 结果 |
| --- | --- |
| `ModelPanel.save()` 里加 `localStorage.setItem("navelstar.lastApiKey", …)` | 红在 `frontend/src/settings/ModelPanel.test.tsx:160` |
| 删掉 `adopt()` 里的 `setKeyEdit(UNTOUCHED_KEY)` | 2 failed，含 `:166` 的 `expect(window.location.href).not.toContain(PLAINTEXT)` |

两次都用 `cp` 还原，事后 `git status` 空。

实现者自报三条偏离，已写进评审任务书交给评审判断，**我没有让人先改**：
模型选择器落在 `CollabThread.tsx` 末尾而不是右侧栏（design 8.7）；
`model_not_configured` 改用前端自己的句子而不再转发后端 detail（他们在 `a25eb76` 上，不知道 r5 已改后端文案）；
`configPath` 缺席（这棵树基于 `a25eb76`，字段是后端 r5 之后才有的，属已知）。

### 7.1.4 · 把 settings 折进去重跑试合：冲突数没变，仍然是 1

CONTROL 的告警是「这份试合不含 tap-fe-settings，settings 一并回根树这份试合作废」。
settings 已提交，我自己在对象库里跑了三段 `git merge-tree --write-tree`（**没碰任何 worktree、没动任何分支**）：

```
git merge-tree --write-tree --name-only the-agent-proposes tap-be-settings   # exit 0，干净
C1=$(git commit-tree <T1> -p the-agent-proposes -p tap-be-settings -m tmp)
git merge-tree --write-tree --name-only $C1 tap-fe-settings                  # exit 0，干净
C2=$(git commit-tree <T2> -p $C1 -p tap-fe-settings -m tmp)
git merge-tree --write-tree --name-only $C2 wire-the-writes                  # exit 1，唯一冲突
```

第三段的输出：

```
frontend/src/api/writes.ts

Auto-merging backend/app.py
Auto-merging backend/tests/test_contract.py
Auto-merging frontend/src/api/schema.ts
Auto-merging frontend/src/api/writes.ts
CONFLICT (content): Merge conflict in frontend/src/api/writes.ts
Auto-merging frontend/src/variants/VariantA.tsx
Auto-merging frontend/src/variants/VariantAWrite.tsx
```

**结论：settings 加进来之后，冲突面还是那 6 个文件、还是只有 1 个真冲突、还是同一处尾部追加。**
六个文件里另外五个（含 CONTROL 担心的 `VariantAWrite.tsx` 和 `schema.ts`）全部自动合上。

冲突区间在合并结果的 **452–792 行**，整段落在文件尾部（`<<<<<<<` 在 452，`>>>>>>>` 在 792，中间没有第二处标记）。
settings 那两个 `export` 落在合并结果的 **130 / 149 行**，在冲突区之外，自动合上了——
也就是说 wtw 自己也改过 445 行以前的公共段（它把 `Answered` 之前的部分推了 ~81 行），
两侧的前缀改动仍然互不相干。

### 7.1.5 · 一条我偏离了 CONTROL 字面指令的地方，主动报上来

CONTROL 的原话是「只在文件末尾追加，不要动 445 行以前的公共段」。**settings 动了那一段。**

动的全部内容是两个 `export` 关键字加一段注释（`git diff a25eb76..716b9dc -- frontend/src/api/writes.ts`
= 9 增 2 删）：`type Answered` → `export type Answered`，`async function request` → `export async function request`。
零新增导出、零尾部追加、零逻辑改动。

理由（不是「顺手」）：四条 `/settings/*` 路由的响应体里没有 `revision`，
走 `writes.ts` 的 `send` 会把**每一次保存**都判成失败；而一个为了「刷新」去重读 `/work` 的设置客户端，
会在作者一个字都没写的时候告诉整个应用「作品变了」。所以 `settings.ts` 复用 `request` 的失败判据，
这需要它是导出的。

我判断保留，并用 7.1.4 的实测证明它**不制造任何新冲突**。这条是我拍的板，写在这里是因为它偏离了字面指令。

### 8.1 · 评审在跑（两条）

| 线 | 分支 | 基线 | 评审者 | task / dispatch | 派出时间 |
| --- | --- | --- | --- | --- | --- |
| 后端 review r3 | `tap-be-settings-review` | `94f6e1d` | Claude | `task_4173c065ff1d` / `ctx_c684cb4ef205` | 14:06 |
| 前端 review | `tap-fe-settings-review` | `716b9dc` | Pi | `task_e3ee0cb5d0c2` / `ctx_1573370a70c9` | 14:24 |

前端这一台照例撞了 `agent_prompt_stalled`（第三次了），按老办法 `task-update --status ready` + `dispatch --inject` 救回，
新 dispatch 是 `ctx_1573370a70c9`，已把这组 id 单独发给评审者。
新建 worktree 没有 `node_modules`，已明确要求用 `npm ci` 而不是 `npm install`（后者会改 lockfile，收工时 `git status` 就不干净）。

前端评审任务书里写明了我已经自己证伪过的那两条，让预算花在没人看过的新生产代码上——
尤其是 `api/settings.ts`（明文唯一的出境路径）和 `settings/AgentPicker.tsx`（128 行全新，
`saveAgent` 必须同时发 `model` 与 `reasoningEffort`，因为后端 `write_agent()` 是整段重写不是打补丁）。

### 8.2 · 前端评审收口：2 条 finding，基线 `716b9dc`

评审报告在 `/private/tmp/08-30-project-settings-review.md`，开头复述了基线，`git status` 空。
四条硬约束在前端半边全部走了一遍，**没有发现明文经缓存 / URL / 日志 / 异常 / 协作记录 / 第三方直连外泄的路**。

我自己复验了评审给的最关键那条改坏（`AgentPicker` 是 128 行全新代码，此前没有任何人看过）：
把 `saveAgent(next)` 改成只发 effort、`model` 送 `null` ——

```
frontend/src/settings/AgentPicker.test.tsx:129
AssertionError: expected { Object (model, reasoningEffort) } to deeply equal { model: 'gpt-4o-mini', …(1) }
frontend/src/settings/AgentPicker.test.tsx:139
AssertionError: expected { model: null, …(1) } to deeply equal { model: 'o3', …(1) }
2 failed, 7 passed
```

**守卫成立**，「后端 `write_agent()` 是整段重写、只发一个会清掉另一个」这条确实被钉住了。
`cp` 还原，事后 `git status` 空。（跑的时候 load average 7.39——绿在负载下可信，这里要的是红，且红的是断言不是超时。）

两条 finding：

- **F1（中）** `api/settings.ts:84-112`：浅解析把畸形响应静默降级成「空设置」。
  `{enabledModels:{}, availableModels:42, model:123}` 会返回 `ok:true` 的空设置而不是 `invalid_response`；
  数组里混进非字符串会被静默过滤。真正的形状错配被吞掉，作者看到的是「未配置」。
- **F2（中）** `settings/SettingsModal.tsx:31-89`：只有遮罩点击和关闭按钮，
  **没有 Esc、没有焦点移入、没有焦点归还、没有 focus trap**。`role="dialog"` 只是语义声明。

### 8.3 · 后端评审 r3 中途报回一条真泄漏，而且天真的修法不够

评审 §1 跑完时报回两条（真跑 HTTP，不是读代码）：

1. **`app.py:387-391` 的回落会把上一个服务商的 key 发到请求体指定的任意地址。**
   存了 A 的 key 之后 `POST {baseUrl: B}`（体内无 `apiKey`），**B 收到 `Bearer sk-A-PROVIDER-SECRET`**。
   回落没有拿 `body.baseUrl` 和已存的 `baseUrl` 比对。
2. `safe_key` 只补了两个消费者里的一个：`configured_model` 对非字符串 key 送 `-`，
   同一条回落路径没有——磁盘上 `apiKey=12345` 时真 HTTP 上出去的是 `Bearer 12345`。

**这条回落是我拍板加的（r4 的 R18），派评审时我写明了「这条我自己做的决定，没有第二双眼睛」。
它就是那第二双眼睛找出来的东西。**

评审的可达性分析我同意（只解析 `application/json`、无 CORS 头、预检 405、默认 `--host 127.0.0.1`，
所以不是「逛个网页就漏」）。**但严重度要往上抬一档，因为前端把作者直接领进这条路**：
`ModelPanel.pull()` 发的是 `apiKey: apiKeyForSave(keyEdit)`，作者没碰过 key 输入框时它就是 `null`。
「把 Base URL 从 A 改成 B、不填 key、点『获取模型列表』」是换服务商时最自然的第一个动作。

#### 天真的修法不够，这一条必须写下来

「回落前比对 `body.baseUrl` 与已存 `baseUrl`」**单独并不成立**。因为 `write_provider` 在
`api_key is None`（＝保持不变）时会把已存的 key 原样留下，同时把 `baseUrl` 更新成 B——
于是磁盘上变成「B 的地址配着 A 的 key」，下一次 `POST {baseUrl: B}` 比对**通过**，照样漏。

所以修法是成对的，缺一条就还是漏：

1. **`write_provider`：`baseUrl` 变了而这次没给新 key 时，已存的 key 不许被带过去。**
   不变量是「磁盘上的 key 永远属于磁盘上的那个 baseUrl」。
2. **回落只在 `body.baseUrl` 等于已存 `baseUrl` 时才用已存的 key**，否则当作没有 key。
3. 回落路径也要走 `safe_key`（评审第 2 条）。

有了不变量 1，比对 2 才是可靠的判据；没有它，2 只是把泄漏推迟一次保存。

这三条进后端 r6，**等评审 §2 §3 跑完一次性成批派回去**——不在评审脚下移动基线。

### 8.4 · 前端返工 r1 已派出（`ctx_bcb72b0ae037`）

`task_b510ff5fb539` → `term_6c9c87a9-1514-4973-ae60-529a5c4e6a4f`（原实现者，`tap-fe-settings` 原地继续），
基线钉死 `716b9dc`。三条：

- **FE-R1** = 评审 F2：Esc / 焦点移入 / 焦点归还 / focus trap，四条各要一次改坏变红。
- **FE-R2** = 评审 F1：形状拒绝。**附一条反向守卫防收紧过头**——`configPath` 缺席是按设计可缺省，
  必须继续 `ok:true`，把这条改坏也要红。
- **FE-R3**（我加的）：`pull()` 在 `baseUrl` 已改而 key 输入框没被碰过时发 `""` 而不是 `null`，
  并在面板上给一句常驻提示。

FE-R3 和后端那三条**不是重复**：后端保证「不管前端发什么都不会漏」，前端保证「作者知道发生了什么」。
任务书里写明了**任何一侧都不许因为「另一侧会兜住」而不做**。

### 8.5 · CONTROL 裁定：不变量定案，写进 design（2026-08-30 22:5x）

CONTROL 独立核过那条泄漏，属实，并核到了两处代码原文：`app.py:390`、`settings.py:112`。
「你写的『比对会自己愈合成通过』我确认成立。」

**裁定原文**：磁盘上的 key 永远属于磁盘上的那个 baseUrl。换址而不给新 key，**必须清 key，不是保留**。
要求写进 `design.md`，不是只写进 `implement.md` —— 已落，`a1789c9`（新增 §8.2.1）、`4fa37a0`（§8.6 补第五种失败原因）。

三条执行要求，逐条落地：

| 要求 | 落地 |
| --- | --- |
| 修复回给原实现者 Pi，评审不动手 | r6 已派 `ctx_f00582e8bef4` → `term_17c1c33c`（`tap-be-settings`），基线 `94f6e1d` |
| 验收判据可证伪、至少两条、各指认一个被改坏的实现 | 任务书写死两条改坏 + 那条序列判据，见下 |
| 修完重新派评审，基线钉在修复后的提交 | 待 r6 收工消息里的 commit hash |

#### 我在写任务书时自己查清的两件，都写进了 r6

**一、第二条同形状路径：没有，但写入侧那条修不掉的话，漏点不止一处。**
`settings.py:181-183` 的 `configured_model()` 从磁盘同一个 `provider` 字典**同时**读 `base_url` 和 `key`，
结构上不可能把磁盘 key 发给请求体指定的地址。**但磁盘一旦被自愈成「B 的地址配 A 的 key」，
它会在每一次 agent 调用上把 A 的 key 发给 B。** 这让 R16（写入侧）成为唯一堵得住的东西，不是次要项。

**二、更正我上一轮给 CONTROL 的一句转述。**
我说过「`safe_key` 只覆盖两个消费者里的一个」——按代码原文这句站不住。
`settings.py:182` 的 `safe_key` 与 `app.py:391` 的 `request_key or "-"` **两处都在**，
防的都是「省略 `api_key` → SDK 去读 `OPENAI_API_KEY`」。真问题是**重复而不是缺失**：
两处各写各的，以后改一处另一处不跟着走。r6 里改成 R18「收成一个共享 helper，不改行为」。
一句我核不实的话不往下传。

#### r6 的三条 + 四条判据

- **R16 写入侧**：`write_provider` 换址不给新 key → 清 key。判定「换址」= 去尾 `/` 后精确比较；拿不准倒向清除。
- **R17 出网侧**：`app.py:390` 回落前比对 baseUrl；不同且没带 key → **不出网**，回第五种 reason
  「这个地址还没有密钥，请先填写」。**不许落去发空 key 然后报 401**：真原因不是服务商拒绝，是我们没给。
- **R18**：`or "-"` 那条守卫提成共享 helper，只去重复，不改行为。

判据（前两条是 CONTROL 点名的，各指认一个被改坏的实现）：
1. `app.py:390` 回落改回 `else saved_key` → 必须红。
2. `settings.py:112` 换址清 key 改回保留 → 必须红。**只测第 1 条会漏掉自愈路径。**
   判据写死成序列：`PUT provider {baseUrl:B, apiKey:null}` → `POST provider/models {baseUrl:B}`，
   断言出网的 `api_key` 不是 A 的那把（A 的 key 用好认的字面量，断言它不出现）。
3. 换址无 key → reason 对，且**一次网络请求都没发**（计数，别只看文案）。
4. 尾部 `/` 差异不算换址：`https://x/v1` 与 `https://x/v1/` 之间保存，key 不该被清掉。

#### 派 r6 的时机：不等后端评审 r3 收口

评审树 `tap-be-settings-review` 是**独立 worktree，钉在 `94f6e1d`**，Pi 提交动不到它。
已发消息告诉评审「基线不变、实现树会动、不用 fetch、不要压缩 §2」，
**但没告诉他修的是什么**——`write_provider` 的 `saved_key` 三分支正是他 §2 要独立看的东西，
说了就等于污染他的结论。他若独立报出 R16，那是两边对得上的强证据。

#### 口径变更（CONTROL 要求同步给用户侧）

**这条没关上之前，原型不算可测。** 作者第一件事就是往设置框里粘一把真 key。
并回根树可以照常推进，但「通知用户可以测了」等这条闭合。

**前端不受这条约束**：评审那 2 条（浅解析、无 Esc/焦点）不涉及安全面，
r1 收口即并回，不等后端。已给 r1 补了一条同条件的提示语（换址保存后说明密钥已清除），
边界写死「只动这一处分支」。

### 8.6 · r6 收口于 `7e585d5`，实现对、判据缺一条 → r7

Pi 22:58 交付 `7e585d5`（`fix(backend): isolate provider keys by base url`），
ruff / mypy / 207 passed，`git status` 干净。**实现三条我逐条核过原文，都对**：

| 条 | 落地 |
| --- | --- |
| R16 写入侧 | `same_base = old_base.rstrip("/") == base_url.rstrip("/")`；`saved_key = 旧 key if api_key is None and same_base else (api_key or "")` |
| R17 出网侧 | `if body.apiKey is None and not same_base:` 提前返回第五种 reason，**不构造 client、不出网** |
| R18 | `safe_api_key()` 提到 `settings.py:68`，`configured_model` 与 `post_provider_models` 两处都改调它 |

`(api_key or "")` 这个写法把 `None` 和 `""` 都收成清除，语义边界是对的。

#### 但 CONTROL 点名的那条序列判据不在，我实跑证明了这个洞

四条新测试各测一半，**中间那步 `PUT provider {baseUrl:B, apiKey:null}` 没人接上**：
`test_switching_base_url_without_key_clears_old_key` 断的是遮蔽视图；
`test_models_on_new_base_url_do_not_use_old_key` 是 PUT A → 直接 POST models{B}，走「地址不同」分支。

我只改写入侧（改回 `if api_key is None else api_key`）跑 `test_settings.py`：

```
FAILED test_provider_key_round_trip_semantics
FAILED test_switching_base_url_without_key_clears_old_key   backend/tests/test_settings.py:236
2 failed, 17 passed
```

**红的两条都是磁盘状态断言，没有任何一条出网断言变红。** 已 `cp` 还原，`git status` 空，19 passed。
load 7.55——这次要证明的是「必须红」，负载不构成混淆。

守卫确实咬得住，但咬住它的是**代理判据**（遮蔽视图说未配置），不是**真判据**（A 的 key 没出门）。
以后谁改了 `masked_key`、或给「换址保留 key」加开关时顺手改了那条期望，就没有东西接着挡了。
这正是 [[guard-exists-vs-guard-bites]] 那条：判据要写成「让 X 发生，测试必须红」，X 是泄漏本身，不是它的影子。

**r7 已派**（`ctx_d8d2f7550b5c`，基线 `7e585d5`）：只加一条测试，实现一个字不许动。
断言两件——出网 `api_key` 不等于 A 的字面量，且该字面量不出现在传给 `AsyncOpenAI` 的**任何** kwarg 里
（别只比一个键，真泄漏也可能从别的口出去）。证伪：改回保留旧 key，这条新测试必须红。

### 8.7 · r7 报 failed（对的），但把测试写歪了 → r8

Pi 交付 `8ea3668`，`outcome failed`，自述「无法完成『出网 api_key 不等于旧 key』的断言」。
**他没有把红说成绿，也没有为了收工去动实现——这两件都对。** 但他**提交了一条红的测试**，树一度是红的。

他的推断错在一个地方：**这条序列不会提前返回。**

```
PUT provider {A, key}          → 磁盘 baseUrl=A, apiKey=A的key
PUT provider {B, apiKey:null}  → 磁盘 baseUrl=B, apiKey=""      ← 地址已经是 B
POST provider/models {B}       → same_base 为真 → 提前返回条件不成立
                               → request_key="" → safe_api_key("")="-" → 请求照发
```

请求是发的，只是 key 是 `"-"`。这条测试要证的不是「没发请求」，是**「发了，但发出去的不是 A 的那把」**。
他照抄了隔壁 `test_models_on_new_base_url_do_not_use_old_key`（那条走的是「地址不同」分支）的形状。

#### 正确形状我两个方向都实跑验过，直接交给他，不让他二次猜

在实现树上替换那三行断言为：

```python
    assert response.json() == {"models": []}
    assert seen["api_key"] == "-"
    assert seen["api_key"] != old_key
    assert all(old_key not in repr(v) for v in seen.values())
```

- 正向：`1 passed`。
- 反向（写入侧改回 `if api_key is None else api_key`）：**红在 `backend/tests/test_settings.py:254`**
  ```
  assert seen["api_key"] == "-"
  E   AssertionError: assert 'sk-A-PROVIDER-SECRET' == '-'
  ```

**泄漏本身被直接点名，不是它的影子。** 这就是 8.6 里说缺的那条真判据。
两次都 `cp` 还原，`git status` 空。

最后一行断言是「别只比 `api_key` 一个键」的落地——真泄漏也可能从别的 kwarg 出去。

**r8 已派**（`ctx_c1e2fc0d104d`，基线 `8ea3668`）：只换这四行，实现一个字不许动，全量必须全绿才许收工。

### 8.8 · 前端 r1 收口于 `1cb34ad`，并回不等后端

FE-R1/R2/R3 三条全落地，**11 次改坏各自贴了变红的 `file:line`**，含一条反向守卫
（把 `configPath` 缺席也判成畸形 → 只有那一条红，其余 17 条绿）。
`npm run verify` 全绿：38 文件 / 882 测试、build 成功、`api:check` 与后端 OpenAPI 一致。
`writes.ts` 一个字没动，`VariantA.tsx` 只改一行 `onClick`（焦点归还的前提，绕不开）。

**实现者独立推出了跟 CONTROL 裁定一样的结论。** 他把 FE-R3 的规则从 `pull()` 扩到了 `save()`，
理由写的是「`write_provider` 才是真正把上一个服务商的 key 焊死在新地址上的地方」——
他看的还是那棵树里的旧后端，却推到了和裁定同一条不变量上。这条留底。

我把补订收窄了：**不加第二处提示**。他那句常驻提示在作者按下去**之前**就警告，比事后再说一遍好；
只要求改准一个字面量——原文说「这一次不会再用它」，**没说存着的那把会被清掉**，
而 r6 之后保存完状态会翻成「未配置」，这句话预告不了那个翻转。改完即并回，不等后端。

### 8.9 · 两半并回、集成树全绿；r4 报回两条，一条修一条延后

**并回（08-30 深夜）。** 后端 `8a118d5` → `24623a5`，后端全量 `208 passed`。
前端 `1cb34ad` → `e22ddbe`。**并完立刻红了一条我预判到的**：后端 `settings.py:89` 起在
`/settings/model` 里回 `configPath`，而前端的 `schema.ts` 是对老后端生成的，
两半同处一棵树后 `api:check` 立刻失败。重跑 `npm run api:generate`（`6ddc94d`，2 行，没有手改；
手改 `schema.ts` 是禁止的）。

那句提示的文案我自己改了（`b91cf2d`）。**判断依据是它没有实现面**：
测试全部按标识符 `OTHER_PROVIDER_KEY_NOTE` 引用它，不按字面量，改字零测试改动；
而它背后的不变量已经被 `panel.test.ts:147`（换址+没碰 key → `""` 而不是 `null`）
和后端 `test_settings.py:236/239/254` 钉死了。**守卫不在那个字符串上，所以改它不需要实现者。**

动手前我按自己的规矩先证伪了两处怀疑，**两处都证明我判错了**，都没有变成派工：
- 疑「存完回读那一步没守卫」→ 删掉 `save()` 里的回读，**3 条红**
  （「刚存完一份新 key，重读之后输入框还是空的」等），回读被三条守卫钉着。
- 疑「前端没管换址清 key」→ `panel.test.ts:147-158` 四条全在。

**集成树全量：后端 208 passed，前端 882 passed（38 文件）+ `api:check` + `tsc` + `build`。两半第一次同处一棵树，是绿的。**

#### 上一位后端评审员死了，是读 transcript 发现的

08-30 14:19 UTC `API Error: Connection lost mid-response`，进程没了，
而 `dispatch-show` 一直显示 `dispatched`——**派工状态不会告诉你 worker 死了**。
它死前 14:17 发过一条心跳（`msg_9638e3c374c3`），救回了整个 §1。

r4 冷启（`ctx_56ea561be73b`，基线前移到 `8a118d5`），任务书把 §1 结论连同 CONTROL 验过的改坏表
一起交过去，只跑 §2 §3，**并加了一条：每跑完一节发一条心跳**。
`worker-start` 第一次卡在 `agent_prompt_stalled`，按老路子救回：`task-update` 回 `ready` → `dispatch --inject`。

#### r4 的两条 finding

**F1（中高）· `EffortRetryModel` 的升级防线是假的。**
`super()._completions_create(...)` 是**按位置**调用超类私有方法，而
`test_settings.py:113` 的 `hasattr` 金丝雀只挡改名不挡改签名，
唯一那条行为测试又把超类 monkeypatch 掉了——**208 个测试没有一个真的调用过那个 `super()`**。
r4 用仓库外的 pytest 插件模拟 pydantic-ai 升级插一个位置参数：**208 全绿，而真实调用 `TypeError`**。
这是「守卫存在 ≠ 守卫守得住」到目前为止最干净的一个例子：守卫在，但没人能把它改坏。

**P3 · `safe_api_key` 的 `isinstance` 那一半裸奔。** 我先实跑证过（去掉 `isinstance` → `208 passed` 一条不红），
r4 独立复现并把严重度**往下**判到 P3，理由我接受：非字符串**到不了 HTTP 面**
（Pydantic 宽松模式也不把 int/list/dict 转成 str，一律 422），唯一入口是作者手改 `settings.json`；
且泄出去的是作者自己文件里的值、发往它自己绑定的那个地址，不构成跨服务商外泄。
**仍要补**——一个函数三个条件、两个有守卫一个没有，下次重构被静默简化掉的就是没守卫的那个。

**→ r9 已派**（`ctx_a5d31bf5a9ce`，基线 `8a118d5`，回给 Pi）。两条都是**补测试，一行实现不许改**。
R20 的判据钉死成「让 `_completions_create` 多一个位置参数，这条测试必须红」，
并明写**只用 `inspect.signature` 不接受**——它会在升级时变红，但下一个人会照新签名把断言更新掉，
测试重新变绿而调用点一个字没改。真走一遍 `super()` 的测试改不成绿的，除非把调用点也修对。
新规矩同步给它：**每跑绿一条判据就提交一次，不许攒**（波 5 有人攒了 176 行赶上断电，全没了）。

#### F2（中）· keyless 服务商被自己的新拦截挡死 —— 延后，只改文档

`app.py` 第五种 reason 的拦截是 `body.apiKey is None and not same_base`，
而**首次配置一个新地址时 `same_base` 必然 False**，于是 Ollama / vLLM 这类不需要 key 的服务商
恒回「这个地址还没有密钥」且**零网络请求**，只有 `apiKey: ""` 走得通。
`design.md:113` 明确把它们列为支持场景——**这是批准 8.2.1 那条拦截时没想到的一面**。

裁定：**延后到集成验收之后，不是取消。** 原型验收跑的是带 key 的服务商，keyless 不挡验收路径；
而修法跨前后端两层，现在只改一层会留下半个契约。
本轮只做一件事：把 `null`（没给，用盘上的）与 `""`（明确无 key）这条**承重契约**
写进 `design.md` 8.2.1，把 keyless 这条开口连同两条附带的小问题写进新的 8.6.1，**一行代码不动**。

**N7（`_EFFORT_UNSUPPORTED` 没有出口）** 已交 CONTROL 转问作者，代码继续冻，所有 worker 不许碰。

### 8.10 冻结之上放行的两笔（2026-09-01）

集成基线钉在 `b91cf2d`。CONTROL 授权在它之上落两笔代码，别的继续冻。两笔都落完了，记在这儿。

#### 一、r9：两条补测试（`10e331f` 并回，实现一行没改）

Pi 交回 `fb7ba5d`（R20）与 `7083faf`（R21），只动 `backend/tests/test_settings.py`，+130 行。
**它报的红我自己重跑过一遍**——报告里的红原文不算数，我要自己看见。

**R20** 起一个真的 `ThreadingHTTPServer`，配真的 `OpenAIProvider`，走完整的 `request()`，
所以它真的踩到 `super()._completions_create`。挂 r4 那个 `upgrade_plugin`（给私有方法插一个位置参数）
跑全量：**214 里只红这一条**，红在 `backend/settings.py:147` 的调用点上——

```
E TypeError: _upgraded() missing 1 required positional argument: 'model_request_parameters'
backend/settings.py:147: TypeError
```

不挂插件 `214 passed`。「只红这一条」本身就是 F1 的复现：**别的 213 条谁都没走过那个 `super()`**。
红落在调用点而不是某个签名断言上，所以下一个人**改不成绿**，除非把调用点也修对——这正是当初拒掉
`inspect.signature` 的理由。

**R21** 钉的不是类型，是**出网头**。去掉 `safe_api_key` 的 `isinstance` 跑全量：

```
E AssertionError: assert ['Bearer True'] == ['Bearer -']
backend/tests/test_settings.py:363  （4 个参数化用例全红）
```

盘上那个非字符串值原样上了 `Authorization`。改坏用 `cp` 备份还原，两棵树 `git status` 都空。

#### 二、N7：删承诺 + 加常驻说明（`3cbc597`）

作者裁决：`design.md` 8.5 那句「之后把控件标成『此模型不支持』」**删掉，但不是白删**。
理由写进了 8.5 原地，没只删不留痕：`_EFFORT_UNSUPPORTED` 是模块级 set，**没有任何读路交给前端**，
作者永远看不见；而且判据是文本匹配，一次误判会把那个 `(baseUrl, model)` 的档位**永久静默禁掉直到
重启后端**——作者看到的「变灰」本身也可能就是误判变出来的。补一个出口救不了这一条：
把一个可能错的判断做成看得见、且改不回来的状态，比不做更糟。

换成 `panel.ts` 的 `EFFORT_APPLIES_NOTE`，落在思考深度下拉旁边，跟 `storageNote` /
`OTHER_PROVIDER_KEY_NOTE` 同一套做法，**没新造提示机制**。
作者对着 GPT-4o 选「高」这件事仍然会发生；换掉的是「悄悄骗他」变成「事先说明白」。

**所以判据是「常驻」，不是「渲染过一次」。** 等他选完再说，跟原来那条一样晚。
`AgentPicker.test.tsx` 用 `it.each` 钉四种状态（选了中档 / 落库是 `none` / 用的是普通模型 / 两个都还没选）。
证伪：改成 `{effort !== null && ...}` 有条件渲染 → 红 2 条（「落库是 none」「两个都还没选」），
`cp` 还原。`AgentPicker.tsx` 只有一处插入，下拉没顺手重构。

**重试与记忆的行为一个字没动**，Q3 继续有效。

#### 三、重新冻住

合并树全量：`backend 214 passed` + `ruff` + `mypy` 干净；
`api:check` / `tsc` / `886 passed`（38 文件）/ `build` 全绿。**最终 sha 已报 CONTROL。**
此后本树再动代码，先说。
