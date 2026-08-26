# 多智能体编排约定

> 本文件描述这个工程如何用 Orca + Trellis 组织多个 AI 智能体协作。
> 由 CONTROL 会话维护。最后更新 2026-08-24。
>
> 命名规范细则见 `docs/conventions/worktree-naming.md`。

---

## 三层

```
CONTROL                  长期会话，与人对话。不写代码，不做实现决策。
  └─ Feature Coordinator 每个特性一个 worktree。只规划、派工、评审、集成。不写业务代码。
       └─ Worker         每条实现线 / 每次评审一个 worktree。只干活，不派工。
```

每层只能往下派，不能跨层。CONTROL 不直接指挥 Worker，Coordinator 不向 CONTROL 之外的人汇报。

### CONTROL 的职责边界

**做**：与人讨论需求、做初步分析、开特性 worktree 并写第一份任务书、把人的决策原样转达、维护跨特性的文档（`docs/backlog/`、`docs/conventions/`、本文件）、处理跨任务的文档回写（例如某个决策推翻了另一个任务 PRD 里的条目）。

**不做**：写业务代码、替人做产品决策、进入某个特性的实现细节、在自己的 worktree 里开 sub-agent 干活。

### Feature Coordinator 的职责边界

**拥有**：`task.py start`、planning baseline commit、自己的 orchestration Run、子 worktree 的创建与监督、交叉评审、集成、验收。

**不做**：写业务代码、在自己 worktree 里开 sub-agent 代替 Worker、改别的任务目录下的文件。

---

## 固定分工

| 线 | 实现 | 评审 |
| --- | --- | --- |
| 前端 | Claude | Pi |
| 后端 | Pi | Claude |

实现与评审必须是不同的 agent，且评审同样是一个受监督的 worker（`worker-start`），**不能用 sub-agent 代替**——sub-agent 没有独立的 worktree、没有 Dispatch 记录、没有 `worker_done` 权限。

---

## 上浮契约（Coordinator → CONTROL）

只准上浮四类，每条 10 行以内：

- **路径** —— 任务目录、文件、worktree、分支、commit hash
- **状态** —— 哪一波、哪个 worker、跑着 / 收了 / 退回
- **决策** —— 一句话结论 + 谁定的
- **blocker** —— 卡在什么上，需要谁做什么

**不上浮**：PRD / design / implement 的正文**或摘要**、代码、diff、文件内容、评审报告正文或逐条清单、终端日志、测试输出、长篇理由。

需要细节时 CONTROL 自己去读路径，所以**路径必须准**。

示例：

```
波1·BE 退回返修。8 条问题，3 条硬伤（空种子致测试恒真 / 交接接口是死代码 / 根层唯一约束失效）。
复核报告 .trellis/tasks/08-23-work-package-and-read/research/review-01.md
已派 Claude 评审返修，worktree bb-be-w1-work-package-and-read。
决策：退回返修，协调端定。无需 CONTROL 拍板。
```

### 面板：汇报有两个读者

上浮契约喂的是 CONTROL。**人看的是 Orca 面板上那排卡片**，那是另一个读者，而且是唯一一个不需要问就能看见全局的读者。

**卡片的 comment 与状态必须自己更新**，没有人会替你更新：

```bash
ORCA worktree set --worktree active --comment "<一句话：现在在做什么 / 卡在什么>" --json
ORCA worktree set --worktree active --workspace-status todo|in-progress|in-review|completed --json
```

**Coordinator 在这些时刻更新自己的卡片**：规划完成等批 / 开始一波 / 一波收口 / 退回返修 / 等某棵树的产物 / 等用户拍板 / 收工。

**Coordinator 也负责子 worktree 的卡片**——派工时写一句它在做什么，收活或退回时改掉。子 worker 自己也可以更新，但不要指望它记得。

写法要求：

- **一句话，说清「在做什么」或「卡在什么」**，不是「进行中」这种等于没说的词
- **过期的 comment 比空的更坏** —— 它会让人以为那就是现状。这一轮出过一次：一张卡片停在两天前的「等待 CONTROL 批准派发」，而那棵树早就在跑第二波了
- 一波收口就把状态推到 `in-review`，别一路 `in-progress` 到底——**十几张卡片全是同一个状态，和全都没在动长得一模一样**

**判据**：如果人现在扫一眼面板，能不能说出「谁在做什么、谁卡住了、谁在等我」？说不出来就是没写到位。

### 什么才值得上浮给人

判据一句话：**这条答案不同，对他有什么不同？**

**上浮**：范围、成本、产品行为、与已经写下的要求冲突、会在代码库留下永久代价。

**不上浮**：记账（勾哪些 checkbox）、机制（文件所有权表、评审清单）、被技术约束逼出来的方案、人之前已经答过的问题。

**但过滤的前提是你有把握。凡是拿不准的，不管多小都立刻上浮**，用 `ask` 阻塞等答复——不要「先按自己的想法做着，回头再说」，也不要攒到 `worker_done` 里一起报。

判断自己算不算「拿不准」的信号：在两个方案之间来回、要写「我倾向……但是」、发现文档和代码打架、要替人推断他没说过的意图。出现任何一个，就是拿不准。

上浮时把取舍讲清楚，并说明你替他过滤掉了什么、为什么。

---

## Trellis 门禁

```
Phase 1 规划 ── 用户批准 ──> task.py start ──> planning baseline commit ──> 开子 worktree
```

- **规划阶段不许派 Worker。** 产物是 `prd.md`（+ 复杂任务的 `design.md` / `implement.md` / 两个 jsonl）。
- **建任务的许可 ≠ 开工的许可。** 开工要人单独放行。
- **planning baseline commit 必须在开第一个子 worktree 之前落到特性分支**——子分支以特性分支为 base，base 上没有规划产物的话 Worker 读不到任务书之外的上下文。
- 父任务持有任务地图与跨 child 验收，**不当实现目标**；实现目标是 child。

---

## 分支策略

```
子 worktree 分支 ──每波合回──> 特性分支 ──收尾一次性──> main
```

- 每个子 worktree 自带一条分支，**base 是分控的特性分支**，不是 `main`。
- `worker-start` 必须显式带 `--base-branch <特性分支>`，否则用仓库默认 base（`main`）。
- 过程中不往 `main` 直推。交叉评审门天然就是合并点。

---

## 收尾：完成后怎么交给人

**永远不要自动合回 `main`。** 特性做完之后，把成品摆到人面前，由他看过再决定。

Feature Coordinator 在自己的 feature worktree 里：

1. 起 dev 服务，**每次随机取端口**，并用 `--strictPort` 让它占不到就失败，不要让 vite 悄悄递增到别的 worktree 的端口上：

   ```bash
   PORT=$((RANDOM % 10000 + 30000))
   cd frontend && npm run dev -- --port $PORT --strictPort
   ```
2. `orca tab create --url http://localhost:$PORT --json`，用 Orca 内置浏览器打开
3. 汇报四样：**URL（写出实际端口）**、**这一版包含什么**、**建议重点看哪几处**、**两条 fixture 怎么切**（主 fixture 与 `?fixture=stress`）

合并是人的决定，不是 Coordinator 的，也不要把合并列成交给 CONTROL 的 blocker。

---

## 派工标准流程

**`worker-start` 在这个环境下必然在握手阶段失败**，这不是异常，直接按下面五步走：

```bash
# 1. 预期返回 state=failed / stage=dispatch_input —— 但 worktree 和终端已经建好了
orca orchestration worker-start --task <task> --worktree new-child \
  --name <按命名规范> --base-branch <特性分支> --agent claude|pi --json

# 2. 复位
orca orchestration task-update --id <task> --status ready --json

# 3. 单独取前导，核对 TASK block 是不是这个 worker 的任务书
orca orchestration dispatch --task <task> --to <handle> --return-preamble --json

# 4. 自己送进去
orca terminal send --terminal <handle> --text "<前导>" --enter --json

# 5. 之后 worker 就能正常发 worker_done / heartbeat / ask
```

### 每份 Worker 任务书必须包含

1. `python3 ./.trellis/scripts/task.py start <任务名>`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：两行 `name=<开发者>` / `initialized_at=<ISO>`
3. 前端线还需 `cd frontend && npm ci`
4. 验证命令：`npm run typecheck` / `npm run test:run` / `npm run build`
5. **只准动哪些文件** —— 同波文件不重叠是并行安全的唯一保证
6. **不许执行 `orca orchestration run-create` / `run-use` / `run-current`**
7. 有问题走 `orca orchestration ask` 阻塞提问，不要写进文件然后停下
8. 上浮过滤规矩（见上）

---

## 通信协议：谁用什么跟谁说话

三层之间**不是一种通道**，用错了消息会石沉大海。

### CONTROL → Coordinator

**一律 `orca terminal send`。** 它会唤醒对方。

```bash
# 文本先写进带引号的 heredoc 文件，再读回来——不要双引号内联（反引号会被 shell 执行）
cat > /tmp/msg.txt <<'EOF'
...内容...
EOF
ORCA terminal send --terminal <handle> --text "$(cat /tmp/msg.txt)" --enter --json
```

**发完核对对方真的收到了**：grep 它的 transcript（`~/.claude/projects/<路径编码>/*.jsonl`）。

**`orca orchestration send` 只投收件箱、不唤醒终端**，只在对方正阻塞于 `check --wait` 时才用。**绝不要**和「等我答复前不要推进」这类指令叠加——那会让对方永远等下去。

### Coordinator → CONTROL

走 orchestration，带上前导里给的 `--task-id` / `--dispatch-id`：

```bash
ORCA orchestration send --type worker_done --subject "<短状态>" \
  --body "<路径/状态/决策/blocker，10 行内>" \
  --task-id <id> --dispatch-id <id> --outcome succeeded
```

- 需要拍板 → `orca orchestration ask`（阻塞等回答）
- 进度 → `status`；卡住 → `escalation`；存活 → `heartbeat`（20 分钟一次即可）

**每轮活干完准备停下之前，先 `check --peek` 看一眼有没有 CONTROL 的信。**

### CONTROL 侧要挂什么

绑定一个 Run，然后**后台常驻**一个等待：

```bash
ORCA orchestration run-create --objective "<...>" --json     # 只做一次
ORCA orchestration check --run <run> --wait \
  --types worker_done,escalation,question,status --timeout-ms 3000000 --json
```

- **超时重挂、被终止也重挂**，只在汇报里说一句它是怎么结束的
- **处理完必须 `--ack <deliveryId>`**，否则同一批会一直重放（回复 ≠ ack）
- 一个 Run 同时只能有一个 waiter，不要并发起两个
- 后台必须用 harness 的后台机制，**不要用 shell 的 `&`**（孤儿进程会占着 waiter 槽）

### Coordinator → 它自己的 Worker

**Coordinator 要有自己的 Run**（`run-create`），**绝不要 `run-use` 绑到上层的 Run** —— 那会静默顶掉上层的协调者绑定，而且上层收不到任何提示。

派工按「派工标准流程」那一节（`worker-start` 必然握手失败 → 复位 → `--return-preamble` 单独取前导 → 自己 `terminal send`）。

**每份 worker 任务书里写死**：不许执行 `run-create` / `run-use` / `run-current`；汇报只用前导里给的 task-id 与 dispatch-id。

### Worker → Coordinator

和「Coordinator → CONTROL」同形，只是收件方换成它自己的 Coordinator。Worker 不直接联系 CONTROL。

---

## Coordinator 的主循环：worker 活着就不许空闲

只要还有 worker 没 settle，Coordinator **不能结束回合去空闲**。worker 一旦阻塞在 `ask` 上，那就是纯粹的死时间——它不能干活，也不会自己超时继续。

```
派完这一波的全部 worker
  ↓
orca orchestration check --run <自己的 Run> --wait \
  --types worker_done,escalation,question,status --timeout-ms 1800000 --json
  ↓
处理整批：question 立刻 reply；worker_done 复核；escalation 判断要不要上浮
  ↓
--ack <deliveryId>，然后再 --wait，循环
```

三条容易错的：

- **超时不等于出事。** 它是检查点，继续 `--wait` 就行，别当成「没人干活了」而收工。
- **回复 ≠ ack。** 不 `--ack <deliveryId>` 的话同一批会一直重放。
- **一个 Run 同时只能有一个 waiter**，别并发起两个（会报 `waiter_exists`）。

只有这一波**全部 worker settle 完、真的收口**之后，才停下来汇报。

---

## 评审返修：默认原地闭环

Reviewer 出了意见之后，**默认不开新 worktree**：

1. Reviewer **只出意见**
2. Coordinator 把意见转给**原来那个实现 worker**（worktree 和终端都还在），就地改
3. 改完交回**同一个 Reviewer** 复审
4. 有意见再来一轮，**直到无意见为止**

这个循环里实现方与 Reviewer 的 worktree **都保持存活**——不要 `worker-release`，不要关终端。

**Reviewer 不得改代码**，实现与测试都不许动。它只出意见、只复审。评审者一旦动手，被评审的东西就没人评了。

**只有「应修改内容过多」才另开一轮 round worktree**，命名加 `-r<N>`，并且**挂在原 sub-feature 名下、`w` 号不变**。

`w<N>` 只标 sub-feature（这个特性里一块独立的新工作）。**评审修改不创造新的 sub-feature，禁止自增 `w`。** 把一批评审修改叫成 `…-w3-review-fixes` 是错的——那会把 `w` 变成"第几次返工"的计数器，而它本该是"第几块新工作"的编号。


```
rci-fe-w2-time-picker             实现
rci-fe-w2-time-picker-review      首轮评审
rci-fe-w2-time-picker-r2          改动过多，另开一轮实现
rci-fe-w2-time-picker-r2-review   对应的评审
```

判为「过多」由 Coordinator 定，但要在汇报里说明理由。

---

## 已知的坑

| 坑 | 表现 | 怎么办 |
| --- | --- | --- |
| **握手普遍失效** | `worker-start` 报 `agent_prompt_stalled`，stage=`dispatch_input` | 与 agent 无关，Claude 和 Pi 都一样。按上面五步手动补送前导 |
| **前导复用会串树** | 拿一份前导改 ID 复用，Worker 被指到别的任务 | 前导里的 TASK block 是任务描述正文。**每个 Worker 单独取，取完核对 TASK block** |
| **Run 绑定会被静默顶掉** | 下层执行 `run-use` 绑到上层的 Run，上层协调者绑定丢失，且**没有任何提示** | Worker 任务书里写死禁令。Coordinator 每收一批 `worker_done` 后顺手 `run-current` 自检 |
| **worktree 选择器** | `--worktree id:<repoId>::<path>` 报 `selector_not_found` | 用 `--worktree path:<绝对路径>` |
| **`terminal read` 读不到 Claude TUI 的真实状态** | `screen` 源被 TUI 自身滚动位置卡住，`stream` 源只有启动回显 | 读 transcript：`~/.claude/projects/<绝对路径 / 换成 ->/*.jsonl`，取尾部 `type=="assistant"` 的消息 |
| **`terminal wait --for tui-idle` 假信号** | 后台任务结束等事件会误判为 idle | 别依赖它。轮询实际产物，或用 orchestration 的 `check --wait` |
| **reply ≠ ack** | 回复了消息但 delivery 一直重放 | `check` 返回的 Delivery 会重放到 `--ack <deliveryId>` 为止。**回复之后必须 ack** |
| **waiter 独占** | `check --wait` 报 `waiter_exists` | 一个 Run 同时只能有一个 actionable waiter。孤儿等待进程会占着槽 —— 后台等待必须用 harness 的后台机制，不要用 shell 的 `&` |
| **`orchestration send` 不唤醒终端** | 发出去了、`ok: true`，但对方永远没反应 | `send` 只是投进收件箱，对方要自己跑 `check` 才看得到。**凡是要对方立刻动作的，一律用 `terminal send`**；`orchestration send` 只用于对方正阻塞在 `check --wait` 上的情况。尤其别和「等我答复前不要推进」这类指令叠加——那会让它永远等不到 |
| **发完不验证** | 以为送到了，其实没有 | 发完之后 grep 对方的 transcript 确认收到，再报「已下达」。一条命令的事 |
| **529 之后 worker 不会自己恢复** | worker 撞 `API Error: 529 Overloaded`，之后终端 running 但分支 head 一直不动 | Claude Code 的 TUI 在回应失败后停在输入框等下一条输入，**它不是在重试，是在等人**。等多久都不会动。直接重催：`orca terminal send --terminal <handle> --text "继续" --enter`，上下文还在。**怎么判它是停住还是在想**：**看 transcript 文件的 mtime**——几秒内还在写就是在干活；mtime 停住 + 末尾是 API 错误，才是停住。**不要用「分支 head 不动」判断**：worker 从收到任务到第一个 commit 之间可能长时间只改工作区，head 不动是正常的 |
| **评审 worktree 的 base 不含被评审的改动** | 评审报出「不通过」，但被评的东西其实是对的 | 开评审 worktree 时 base 挑成了主干而不是含该改动的分支，于是评审者在一份没有那些改动的代码上核验，自然处处对不上。**开评审 worktree 前先确认 base 含被评审的提交**，报出异常先怀疑这一条 |
| **消息正文被 shell 吃掉** | 发给 agent 的文本里，反引号包住的部分变成空白 | `terminal send --text "...内容..."` 用双引号内联时，反引号里的东西会被 shell 当命令执行。**给 agent 的文本一律先写进文件**（用带引号的 heredoc，`<<'EOF'`），再 `--text "$(cat 文件)"`。发完顺手核对对方收到的原文 |
| **交接文档写完就封存，会被自己的后续波次追上** | 交接给下游的文档里，行号、迁移号、"只有一处"之类的事实已经过期 | 写交接文档的那一波之后，本树自己还会继续改动。**交接文档要在最后一波收口时再核一遍**，不是写完就封存。下游发现过期不必回头改文档，在自己的规划里纠正并说明即可 |
| **开了 Coordinator 却没给它汇报通道** | Coordinator 干完活报不出来，CONTROL 两次等待超时都是空的，看起来像没人干活 | `worktree create --agent` 只起了 agent，**不会**建 CONTROL 侧的 task 与 dispatch。任务书里写的「走 orchestration 上浮」「拿不准就 ask」在没有 dispatch 时全部无效。**开完 Coordinator 立刻补一套**：`task-create` → `dispatch --return-preamble` → `terminal send` 送前导 |
| **心跳过密** | 前导默认每 5 分钟一次，把上层反复唤醒 | 派工后改成 20 分钟一次；`worker_done` / `ask` / `escalation` 本身就是存活信号 |

---

## 评审要盯什么

评审不是通读。每道门给评审者一份**可核对的清单**，而不是「看看有没有问题」。清单里至少要有：

- **能证伪的测试**：把修复回退掉，对应测试必须失败。只看「测试全绿」会漏掉在空数据上恒真的断言。
- **死代码**：留给别人的接口有没有真实调用点。没有调用点的交接物等于交接没发生。
- **约束是否真的成立**：例如 SQLite 把 NULL 视为互不相同，`UNIQUE(parent_id, position)` 在树根处是空约束。
- **有没有另写一套**：本该复用的东西是不是被重新实现了一遍。

评审结论要求逐条回应「确认 / 已修 / 误报附理由」。

**改动导致一批测试变红时，给接手的人一条硬约束**：只调整「这次改动本该影响」的期望值；**任何一条因别的原因红的，停下来报上来，不许改绿**。判据是一句话——「**这条测试原本在守什么？改完之后还守着同一件事吗？**」这挡住的是「测试红了就调期望直到绿」这种最常见的腐蚀方式。
