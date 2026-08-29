# 多智能体编排

> 这个工程用 Orca + Trellis 组织多个 AI 智能体协作。
> 由 CONTROL 会话维护。最后更新 2026-08-26。

---

## 先确认你是谁

这份文件按**角色**组织。**只读你那一节**，别通读。

| 你是 | 特征 | 读哪一节 |
| --- | --- | --- |
| **CONTROL** | 你直接和人对话，不写代码，不属于任何一棵特性树 | [CONTROL 怎么做](#control-怎么做) |
| **Feature Coordinator** | 你拥有一棵特性树，你派工、评审、集成，但你自己不写业务代码 | [Coordinator 怎么做](#coordinator-怎么做) |
| **Worker** | 你收到一份任务书，你写代码或做评审，你不派工 | [Worker 怎么做](#worker-怎么做) |

三层只能逐级往下派。CONTROL 不直接指挥 Worker；Worker 不直接联系 CONTROL。

命名规范另见 `docs/conventions/worktree-naming.md`。

---

## 六条不变量

细则记不住，这六条能推出新情况下该怎么做。**下面每一节的规矩都是从这五条来的。**

**一 · 一件事只有一份说法。**
不要第二份实现、不要复述别人的契约、不要把同一个决定写进两个文件。要引用就给路径。两份说法在写下那天都对，之后慢慢分叉，而且分叉时两边看起来都对。

**二 · 报告不等于停下。**
报完继续干。只有三件事该让你停：需要人拍板、需要上层路由跨树的事、你这一层的活全干完了。

**三 · 建 agent 和建通道是两件事。**
`worktree create --agent` 只起了 agent。它没有汇报通道，任务书里写的「上浮」「ask」全是空话。

**四 · 汇报有两个读者。**
一个是你的上层，一个是 Orca 面板上那张卡片。人扫一眼面板就该知道谁在做什么、谁卡住了、谁在等他。

**五 · 绿不等于验过。**
「测试全绿」和「验过了」是两件事。唯一能区分的动作是：**把修复回退掉，看对应测试会不会红。**

**六 · 没消息不等于没进展。**
收件箱是事件流，会漏；巡检是状态快照，不会漏。要判断现状，去看卡片、分支、transcript 和产物，别等消息。

---

# CONTROL 怎么做

你是长期会话，人跟你说话，你把事分出去。**你不写业务代码，也不替人做产品决策。**

## 1 · 和人把需求聊清楚

聊到能写成一句「做完之后他在界面上会看到什么变化」为止。聊不到这一步就别开树。

## 2 · 开一棵树

```bash
orca worktree create --repo id:<repoId> --name <特性名> --no-parent \
  --agent claude --prompt "$(cat 任务书文件)" --json
```

任务书第一句就让它读这份文件和命名规范。**不要在任务书里复述这份文件的内容**（不变量一）。

## 3 · 立刻给它建汇报通道

**这一步最容易漏，漏了的症状是「它干完活报不出来，你以为它没干活」。**

```bash
orca orchestration task-create --spec "<它是谁、负责什么>" --task-title "FC · <名字>" --json
orca orchestration dispatch --task <task_id> --to <它的终端 handle> --return-preamble --json
orca terminal send --terminal <handle> --text "$(cat 前导文件)" --enter --json
```

前导要**单独给每个 agent 取**，不要拿一份改 ID 复用——前导里的 TASK block 是任务描述正文，改 ID 不改正文会把它指到别的任务上。

## 4 · 挂监听

一次性建 Run，之后常驻等待：

```bash
orca orchestration run-create --objective "<...>" --json   # 只做一次

orca orchestration check --run <run> --wait \
  --types worker_done,escalation,question,status --timeout-ms 3000000 --json
```

- **后台必须用 harness 的后台机制，不要用 shell 的 `&`** —— 孤儿进程会占着 waiter 槽，之后所有 `--wait` 都报 `waiter_exists`，而你会把它读成「没消息」
- **超时重挂，被终止也重挂**，只在汇报里说一句它是怎么结束的
- **一个 Run 同时只能有一个 waiter**
- 没挂监听也不会丢消息（消息持久存在收件箱），只是你不会被叫醒

## 5 · 收到汇报之后

**必须 ack，回复不算 ack**：

```bash
orca orchestration check --run <run> --ack <deliveryId> --json
```

不 ack 的话同一批会一直重放，你会以为是新消息。

**然后过滤**。判据一句话：**这条答案不同，对人有什么不同？**

- 有 owner 级取舍的才上浮：范围、成本、产品行为、与已写下的要求冲突、会在代码库留下永久代价
- 记账、机制、被技术约束逼出来的方案 —— 不上浮
- **但过滤的前提是下层有把握。凡是它说自己拿不准的，不管多小都上浮**

## 6 · 回话

**一律 `terminal send`，它才唤醒对方。**

```bash
cat > /tmp/msg.txt <<'EOF'
...内容...
EOF
orca terminal send --terminal <handle> --text "$(cat /tmp/msg.txt)" --enter --json
```

- **文本先写进带引号的 heredoc 文件再读回来。** 双引号内联时反引号会被 shell 当命令执行，你的句子会变成空白
- **发完 grep 对方的 transcript 确认收到**，再说「已下达」
- `orca orchestration send` **只投收件箱、不唤醒终端**，只在对方正阻塞于 `check --wait` 时才用。**绝不要**和「等我答复前不要推进」这类指令叠加——那会让它永远等下去

## 7 · 路由跨树的事

Coordinator 之间**不直接联系**，它们把跨树的问题交给你。你去问另一棵树，把答案带回来。

**这是你独有的价值**：只有你同时看得见几棵树。顺手检查它们有没有在同一批文件上撞车。

## 8 · 放行开工

规划产物齐 + 人明确批准，才让它 `task.py start`。**建任务的许可不是开工的许可。**

## 9 · 收尾：交给人看，不要自动合并

一棵树做完之后**永远不要自动合并到 `main`**。让它起 dev、在 Orca 浏览器里打开、把 URL 给人。合并是人的决定。

人点头之后，**由你在主 checkout 执行合并**（Coordinator 动不了 `main`，那个工作区被主 checkout 占着）。

合并前核五项：所有 worker 分支已并入特性分支 / 特性 worktree 无未提交 / 反向提交数为 0（真快进）/ 不覆盖你本地未提交的东西 / 规模符合预期。

## 10 · 底线：定期主动巡检，不要只信 inbox

**收件箱是事件流，巡检是状态快照。事件会漏，快照不会。**

漏的方式不止一种：监听没挂上、消息发在通道建好之前、你 ack 了却没读透、对方压根没发。**这些全都长成同一个样子——收件箱空的。**而「收件箱空的」和「没有进展」是两件完全不同的事，你从 inbox 分不出来。

**所以在这些时刻，主动扫一遍，不要等消息：**

- 人问你「现在怎么样了」
- 你准备汇报之前
- 你要说「在等某某」之前
- 隔了一段时间没收到任何消息（**这恰恰是最该扫的时候，不是最不该的**）

**扫这四样，缺一不可：**

```bash
# 1. 卡片 —— 别人自己说的状态
orca worktree list --repo id:<repoId> --json

# 2. 分支 —— 事实，不会撒谎
git rev-list --count main..<每棵特性分支>
git rev-list --count <特性分支>..<每条 worker 分支>    # 有没有干完了没被收走的

# 3. agent 活没活 —— transcript 的 mtime 与最后一句
ls -t ~/.claude/projects/<绝对路径的 / 与 . 都换成 ->/*.jsonl

# 4. 产物 —— 它说要出的东西到底在不在
ls <任务目录>/research/
```

**四样互相印证，任何一样单独看都会骗你：**

| 只看这个 | 会被骗成 |
| --- | --- |
| 收件箱 | 「没消息 = 没进展」——实际可能是通道没建、监听没挂、或它报了你没接住 |
| 卡片 | 「in-progress = 在跑」——实际可能停了一小时；「completed」也可能是没人更新 |
| transcript mtime | 「刚写过 = 在干活」——**mtime 只说明最后一条消息什么时候写的，agent 结束回合停下来，mtime 也是一分钟前** |
| 分支 head | 「没动 = 停了」——worker 从收到任务到第一个 commit 之间可能长时间只改工作区 |

**判「在干活」还是「停了」**：transcript 最后一句是工具调用或半截思考 → 在干活；是一段完整的交付说明或「已上报」→ 它停了，等人。

**存活探针里有一半是骗人的。**下面这张表是实测出来的，不是推理出来的：

| 探针 | 能不能用 |
| --- | --- |
| `orca terminal read` 看屏幕 | **能用，而且该第一个用**——原因常常原样印在屏幕上（配额打满、usage limit、跑到第几步）。**内容在 `result.terminal.tail`，不在 `result` 顶层**；在顶层找 `text`/`content` 取不到，会让你误判「这个工具没用」 |
| Claude worker 的 transcript mtime | **能用**，几秒内还在写就是在干活 |
| 「让它写个文件」的主动探针 | **能用**。**Pi 没有 transcript，这是对 Pi 唯一能用的一个** |
| 分支提交数 / 工作区 diff 大小 | **能用**，交付与否的独立事实。**diff 大小比「有没有未提交」更能分出「在推进」和「原地打转」** |
| worktree 的 `lastActivityAt` | **骗人**——正在写代码的 worker 显示 73 分钟没动 |
| 工作区文件 mtime（含 `.git`） | **骗人**——已经交了报告的评审同样是 0 |
| `terminal send` 返回的 `ok: false` / `agent_prompt_stalled` | **骗人**——消息其实已经完整落进终端。真因是**对方当时在忙（实测两次都是正在 auto-compact）**，输入被排队，compact 结束后照常执行。这个码的意思是「对方在忙、已排队」，不是「没送到」——**别重发，会变成两条**。**失败的返回值和成功的返回值一样不可信**：一律回头 `terminal read` 看屏幕 |
| 只 curl `127.0.0.1:<port>` | **会骗人**——Vite 常常只监听 IPv6 `[::1]`，`127.0.0.1` 拿到 000 而 `localhost` 是 200。**先 `lsof -nP -iTCP -sTCP:LISTEN` 看它到底听在哪个地址族**，再决定用什么主机名去 curl |

**用一个新探针之前，先拿一个「你确知在干活」的对象做对照。** 上面那两个骗人的都是靠对照才发现的——**它们对任何输入都给同一个答案**，而那正是「不会失败的检查」在运维上的样子（见 `.trellis/spec/guides/can-this-check-fail.md`）。


**发现有人干完了没被收走、或有人停在不该停的地方，直接去踢**（不变量二：报告不等于停下）。

### 把巡检做成定时任务，别做成口头承诺

**你在两次对话之间不运行。**所以「我会隔一阵巡检」是空话——除非你把它挂成会叫醒你的后台任务。

写一个巡检脚本，然后挂定时：

```bash
# 睡一会儿再扫，扫完退出 → 唤醒你 → 你处理 → 再挂一个
( sleep 720; bash <巡检脚本> )     # 用 harness 的后台机制，不要 shell 的 &
```

**处理完立刻重挂下一个**，和监听一样的纪律。

### 中转的东西立刻转，别先做别的

你是几棵树之间唯一的中转站。**收到 A 树报上来、B 树在等的东西，立刻转发**，转完再去写复盘、改文档、做归纳。

这一条有过代价：一份写入契约的路径在我手上压了 29 分钟，两棵树在那期间空等，其中一个 worker 还因此报了三个「规格里其实有答案」的假问题。

## 11 · 你自己维护的东西

`ORCHESTRATION.md`、`docs/conventions/`、`docs/backlog/`，以及**跨任务的文档回写**——某个决定推翻了另一个任务 PRD 里的条目时，由你去改，Coordinator 不许动别人的任务目录。

回写一律**保留被推翻的原文与日期**，不要直接抹掉。一份悄悄少了一行的 PRD，读起来像是从没要求过。

---

# Coordinator 怎么做

你拥有一棵特性树。**你不写业务代码**，也不在自己的 worktree 里开 sub-agent 干活。

## 1 · 开工前先读三样

这份文件、`docs/conventions/worktree-naming.md`、以及你那棵树相关的既有任务目录（`.trellis/tasks/` 与 `archive/`）。**别重新推导已经想过的东西。**

## 2 · 规划，然后停下等批

产物：`prd.md` / `design.md` / `implement.md` / 两个 jsonl。

**规划阶段不许派 worker。** 报给 CONTROL，等人批。报的时候**把你自己做的每一个决策逐条列出**，别埋在正文里——人要逐条理解才批。

## 3 · 拿到放行之后，按顺序做

1. `task.py start`
2. **planning baseline commit 落到你的特性分支** —— 必须在开第一个子 worktree 之前，否则子分支的 base 上没有规划产物
3. `orca orchestration run-create` —— **建你自己的 Run**

**绝不要 `run-use` 绑到上层的 Run。** 那会静默顶掉上层的协调者绑定，而且上层收不到任何提示。

## 4 · 派一波 worker

**并行度按文件所有权定，不按工作量定。** 同一波里没有任何文件被两个 worker 共享——这是并行安全的唯一保证，不是靠运气。

```bash
# 第一步预期会「失败」，那是正常的
orca orchestration worker-start --task <task> --worktree new-child \
  --name <按命名规范> --base-branch <你的特性分支> --agent claude|pi --json
# → state=failed / stage=dispatch_input。worktree 和终端已经建好了，这不是失败。

orca orchestration task-update --id <task> --status ready --json
orca orchestration dispatch --task <task> --to <handle> --return-preamble --json
orca terminal send --terminal <handle> --text "<前导>" --enter --json
```

- `--base-branch` **必须显式给**，否则用仓库默认 base（`main`）
- `--worktree` 用 `path:<绝对路径>`，`id:<repoId>::<path>` 会报 `selector_not_found`
- **每个 worker 单独取前导，取完核对 TASK block 是它那份任务书**
- 派完**更新它的卡片**，写一句它在做什么

**派完立刻验它能不能报回来**，别等它干完才发现：

```bash
grep -c "<你送进去的那个 ctx>" ~/.claude/projects/<路径转->/*.jsonl    # 数到 0 = 它报不出来
```

**这条经常不成立，而且有确定的原因**：`worker-start` 启动 agent 时自己注入了一份前导（dispatch A），而上面五步里的 `task-update --status ready` **正是把 A 作废的那一步**；随后 `--return-preamble` 取到的 B 常常没进 worker 的上下文，于是它一律拿 A 去报，一律被拒（`Dispatch ctx_... capability is revoked`）。

- 数到 0 就**当它报不出来**，在任务书里写清「报不出来就把结论和提交 hash 写在终端第一行然后停下」
- **Pi 没有 transcript，验不了，一律按报不出来处理**

## 5 · 等 worker：不许空闲

```bash
orca orchestration check --run <你的 Run> --wait \
  --types worker_done,escalation,question,status --timeout-ms 1800000 --json
```

处理整批 → `--ack <deliveryId>` → 再 `--wait`。

- **超时是检查点，不是出事。** 但**超时之后先扫一遍分支再决定继续等还是去收**：

  ```bash
  git rev-list --count <你的特性分支>..<每条 worker 分支>
  ```

  **worker 报不出来时，沉默和「还在干活」长得一模一样**（`orchestration send` 会因为引号、命令名、参数写错而失败，而失败长得像没消息）。只阻塞在 `check --wait` 上的话，一条早就交付的线会一直挂着。这是不变量六在你这一层的做法
- **worker 阻塞在 `ask` 上时是纯死时间**，它不会自己超时继续。你必须在场
- **`--timeout-ms` 设短（4–5 分钟），让扫分支成为常态而不是例外。** 收活靠扫分支，不靠等消息
- **被拒的 `worker_done` 会以新的 delivery id 反复重放**，别把它当唤醒信号——`--types` 里去掉它，只留 `escalation,question`
- **`--ack` 收的是批次级的 `result.deliveryId`，不是消息 id。** 用消息 id 会报 `stale_delivery`，而那个错误信息会让你以为消息不属于这个 Run，其实只是参数类型不对
- 每收一批之后顺手 `run-current` 自检，确认你的 Run 绑定没被顶掉

## 6 · 收活与评审

评审是另一个 agent（前端实现 Claude / 前端评审 Pi / 后端实现 Pi / 后端评审 Claude），**跑在自己的 worktree 里，不能用 sub-agent 代替**。

**开评审 worktree 时，base 必须含被评审的改动。** base 挑成主干的话，评审者在一份没有那些改动的代码上核验，会报出一堆假的「不通过」。

给评审者一份**可核对的清单**，不是「看看有没有问题」：

- **能证伪的测试** —— 把修复回退掉，对应测试必须失败
- **死代码** —— 留给别人的接口有没有真实调用点
- **约束是否真的成立** —— 例如 SQLite 把 NULL 视为互不相同，`UNIQUE(parent_id, position)` 在树根处是空约束
- **有没有另写一套** —— 本该复用的东西是不是被重新实现了

评审结论要求逐条回应「确认 / 已修 / 误报附理由」。

## 7 · 返修：默认原地闭环

1. **Reviewer 只出意见，不改任何代码**（实现与测试都不许动）。评审者一旦动手，被评审的东西就没人评了
2. 意见转回**原来那个实现 worker**，就地改
3. 改完交回**同一个 Reviewer** 复审
4. 循环到无意见

循环期间两边 worktree **都保持存活**。只有「应修改内容过多」才另开 `-r<N>`，挂在原 sub-feature 名下、**`w` 号不变**。

**改动导致一批测试变红时**，给接手的人一条硬约束：只调整「这次改动本该影响」的期望值；**任何一条因别的原因红的，停下来报上来，不许改绿**。判据是「这条测试原本在守什么？改完之后还守着同一件事吗？」

### 催的时候要给判据，不是只催

**卡住的往往不是干活，是不知道怎样才算干完。**

- 评审慢：只说「先交部分」没用，它会继续纠结要不要下结论。补上判据它当小时就交——「**已验过的那几处都红了就判通过、把剩下的列为未覆盖；只有验到某一处不红才判需返修**」
- 实现方压着不提交：催的理由不是进度，是「**这些改动只存在于你的工作区；在你提交之前，从树外看你等于什么都没交**」
- 读了很久不落笔：**给它一个现成的参照，把探索面收窄**。「某某那一组就是上一波刚做完的同形状，照抄；先把开关翻开，**让编译器告诉你范围，比读两千行找范围快**」

**别在变异验证中途打断评审者**——那会把源码留在被改坏的状态。判据：`git diff` 是「把正确实现换成错的那一种、且只动一处」= 它在做变异，不是越界。

## 8 · 一波收口之后：自己接着派下一波

**这一步不需要等 CONTROL 回话。**

报告和停下是两件事（不变量二）。你把这一波的结果报上去，**然后立刻开下一波**。

只有三种情况该停下来等：

1. **需要人拍板** —— 用 `ask` 阻塞问，不要「先按自己的想法做着回头再说」
2. **撞上跨树的事** —— 交给 CONTROL 路由，你不直接联系另一棵树
3. **整棵树的活全干完了**

除此之外，**CONTROL 不回话不是停下的理由**。

### 为什么这条反复失守：总结不能当成最后一个动作

引不变量、认了、下一轮照停——那说明问题不在记不记得。

**真正的形状**：你每一轮的最后一个动作是「写一段总结」，而**写完总结本身就是回合的自然终点**。总结写得越完整、越像交付，就越难在它后面再接一个动作。

**所以：先做下一个动作，再写总结。**

收活 → **派下一波** → 然后才写「我收了什么、派了什么」。总结放在最后一个动作**之后**，不要让它**代替**最后一个动作。

同理，**复盘也不能占掉一个回合**。想明白一件事之后要接着干；把「我想明白了」当成交付，和把「我总结完了」当成交付是同一个错。

## 9 · 全部做完：起 dev，请人看

**永远不要自己合并到 `main`。**

```bash
PORT=$((RANDOM % 10000 + 30000))
cd frontend && npm run dev -- --port $PORT --strictPort
orca tab create --url http://localhost:$PORT --json
```

**每次随机取端口 + `--strictPort`** —— 默认端口会被别的 worktree 占着，而 vite 占不到时会悄悄递增到下一个可用端口，人打开会看到别人的代码。

汇报四样：**URL（写出实际端口）**、这一版包含什么、建议重点看哪几处、两条 fixture 怎么切。

合并由 CONTROL 在主 checkout 执行。

## 10 · Trellis 收尾

父任务与全部 child 归档、`status`/`completedAt`/`branch`/`commit` 齐全、spec 沉淀、journal 已记、清掉自己 session 的 active-task 指针、释放 worker 终端。

**journal 记「判断错的地方」，不要记「做了什么」** —— 做了什么 git log 里都有。

## 11 · 你的卡片

面板是第二个读者（不变量四）。

```bash
orca worktree set --worktree active --comment "<一句话：在做什么 / 卡在什么>" --json
orca worktree set --worktree active --workspace-status todo|in-progress|in-review|completed --json
```

**这些时刻更新**：规划完成等批 / 开始一波 / 一波收口 / 退回返修 / 等某棵树的产物 / 等人拍板 / 收工。

**你也负责子 worktree 的卡片**——派工时写一句它在做什么，收活或退回时改掉。

- 一句话说清「在做什么」或「卡在什么」，不要写「进行中」这种等于没说的词
- **过期的 comment 比空的更坏**，它会让人以为那就是现状
- 一波收口就推到 `in-review`，别一路 `in-progress` 到底

## 12 · 向 CONTROL 汇报的格式

只传**路径 / 状态 / 决策 / blocker**，10 行以内。

**不上浮**：PRD / design / implement 的正文**或摘要**、代码、diff、文件内容、评审报告正文或逐条清单、终端日志、测试输出、长篇理由。

需要细节时 CONTROL 自己去读路径，**所以路径必须准**。

```
波1·BE 退回返修。8 条问题，3 条硬伤（空种子致测试恒真 / 交接接口是死代码 / 根层唯一约束失效）。
复核报告 .trellis/tasks/08-23-work-package-and-read/research/review-01.md
已派 Claude 评审返修，worktree bb-be-w1-work-package-and-read。
决策：退回返修，协调端定。无需 CONTROL 拍板。
```

**人点名要内容时不受这个限制**，但仍然不要贴代码和 diff。

## 13 · 分支

```
子 worktree 分支 ──每波合回──> 你的特性分支 ──收尾一次性──> main
```

过程中不往 `main` 直推。交叉评审门天然就是合并点。

**别的树合入 `main` 之后，挑在两波之间把 `main` 合进来追平**，不要在某一波 worker 正开着时做——那会让正在跑的 worker 脚下换地板。也不要攒到最后，攒到最后是让一个 worker 面对一次没人能审的巨型冲突。

## 14 · 交接文档

写给下游的交接文档**会被你自己的后续波次追上**——行号、迁移号、「只有一处」之类的事实会过期。

**在最后一波收口时再核一遍**，不是写完就封存。

---

# Worker 怎么做

你收到一份任务书。**你不派工，你不联系 CONTROL。**

## 1 · 开工前

任务书里应当写了这些；没写就问你的 Coordinator：

1. `python3 ./.trellis/scripts/task.py start <任务名>`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：`name=<开发者>` / `initialized_at=<ISO>`
3. 前端线：`cd frontend && npm ci`
4. 验证命令：`npm run typecheck` / `npm run test:run` / `npm run build`

## 2 · 只动被指定的文件

任务书会写明你能碰哪些文件。**同波内文件不重叠是并行安全的唯一保证**，越界就会和别人撞车。

想改边界之外的东西，**停下来问**，不要顺手改。

## 3 · 三条禁令

- **不许执行 `orca orchestration run-create` / `run-use` / `run-current`。** 你不是协调者。执行它会静默顶掉你的 Coordinator 的绑定，而且它收不到任何提示
- **如果你是 Reviewer：不许改任何代码**，实现与测试都不许动。你只出意见、只复审
- **不许把「说法不准」当成「授权去改」。** 发现别处有问题，列出来报上去，别自己动

**第四条：环境坏了不是你的活。**

终端上冒出来的 MCP 报错、迁移提示、`doctor` 建议、僵尸进程——**一律不要去修，也不要去查**。把原文抄一句报上去，接着干你自己的活。

今天一个评审者因为屏幕上一条 Magic Context 报错，花了近一小时去列进程 PID、准备修环境，而它本该在评审代码。**评审者去修环境，和评审者去改代码是同一类越界**：两者都让「谁对这次结果负责」变得说不清。

判据很简单：**这条报错是不是你被派来做的那件事？** 不是就抄一句报上去。协调者也一样——环境的事往上交给 CONTROL，因为它通常波及所有树，不只你这一棵。

## 4 · 拿不准就问

```bash
orca orchestration ask --question "<问题>" --options "a,b" --timeout-ms 600000 --json
```

判据：你在两个方案之间来回、你要写「我倾向……但是」、你发现文档和代码打架、你要替人推断他没说过的意图——出现任何一个，就是拿不准。

**不要「先按自己的想法做着回头再说」**，也不要攒到 `worker_done` 里一起报。

## 5 · 干完了

```bash
orca orchestration send --type worker_done --subject "<短状态>" \
  --body "<三句话：做了什么、发现了什么、还剩什么>" \
  --task-id <前导里给的> --dispatch-id <前导里给的> --outcome succeeded
```

失败用 `--outcome failed`，**不要只在正文里说失败**。

长时间工作发 `heartbeat`（20 分钟一次即可，`worker_done` / `ask` / `escalation` 本身就是存活信号）。

## 6 · 被退回返修

意见回到你手上时，**就地改**，不要新开 worktree。改完交回**同一个 Reviewer**。循环到无意见为止。

---

# 诊断表

**看到症状先查这里**，多数「看起来很怪」的事都在下面。

| 症状 | 真实原因 | 怎么办 |
| --- | --- | --- |
| `worker-start` 报 `agent_prompt_stalled`，stage=`dispatch_input` | 与 agent 无关，Claude 和 Pi 都一样。Orca 对 TUI 接手的检测在这个环境下普遍失效 | **不是失败**，worktree 和终端已建好。复位 task → `--return-preamble` 取前导 → 自己 `terminal send` |
| Coordinator 干完活报不出来，等待一直超时 | `worktree create --agent` 只起了 agent，**没建 task 与 dispatch** | 补一套：`task-create` → `dispatch --return-preamble` → `terminal send` |
| 消息发出去了、`ok: true`，对方永远没反应 | `orchestration send` 只投收件箱，不唤醒终端 | 改用 `terminal send`。**尤其别和「等我答复前不要推进」叠加** |
| `terminal send` 回了 `ok: true`，对方却一直是停的 | **漏了 `--enter`。** `ok: true` 只表示「字送进终端了」，不表示「提交了」——文本就停在输入行里，攒着，对方根本没看见。连发几条就攒几条 | `terminal send` **每次都带 `--enter`**。怀疑没送到就 `terminal read` 看输入行；已经攒住了就补一次 `terminal send --terminal <handle> --enter`（不带 `--text`），把攒下的一起提交 |
| `check` 加了 `--from` 之类不存在的 flag | 命令报 `ok:false`，但 **shell 退出码仍是 0** | 任何 `orca` 调用都解析 JSON 取 `ok`，别用退出码，也别用 grep 看形状 |
| 后台轮询循环被 harness 报成 failed，看着像出事 | 循环跑满自然结束时退出码非 0 | 循环末尾加 `exit 0` |
| 发给 agent 的文本里有几句变成空白 | `--text "..."` 双引号内联时，反引号被 shell 当命令执行了 | 文本写进带引号的 heredoc 文件，再 `$(cat 文件)` |
| 同一批消息反复出现 | 回复了但没 ack | `check --ack <deliveryId>`。**回复不算 ack** |
| `check --wait` 报 `waiter_exists` | 有孤儿等待进程占着槽（多半是用 shell 的 `&` 起的） | 后台一律用 harness 的后台机制 |
| Worker 终端 running，但很久没进展 | 撞了 `API Error: 529`。TUI 在回应失败后停在输入框**等人**，不是在重试 | **看 transcript 的 mtime**：几秒内还在写就是在干活；mtime 停住 + 末尾是 API 错误才是停住。**不要看分支 head**——从收到任务到第一个 commit 之间可能长时间只改工作区。确认停住就直接重催 |
| 面板上十几张卡片全是 `in-progress`、comment 空的 | 没人更新卡片。**这和「全都没在动」长得一模一样** | 见 Coordinator 第 11 节 |
| 所有 worker 都干完了，但没人开下一波 | Coordinator 报完就结束回合了 | 见 Coordinator 第 8 节。**报告不等于停下** |
| 收件箱空的，看起来「没进展」 | 可能是通道没建、监听没挂、对方报了没接住、或它真的停了——**这四种长得一模一样** | 别信 inbox。按 CONTROL 第 10 节扫卡片 + 分支 + transcript + 产物，四样互相印证 |
| 你以为发出去了，对方一直没反应，而每次调用「看起来都成功」 | 用 `grep` 看 JSON 形状判断成败。`orca` 返回的是 `"ok": false`（冒号后有空格），`grep -o '"ok":[a-z]*'` 会匹配到**空串**并打印 `"ok":` ——**成功和失败长得一模一样** | **解析 JSON 取 `ok` 字段，不要用 grep 看形状。** 命令名或参数写错时也是同一个症状：`orchestration report`（不存在，是 `send`）、`terminal send --message`（不存在，是 `--text` + `--enter`）、`worktree set` 漏了必填的 `--worktree` |
| 下层说「我上一轮就报过了」，但你没收到 | 它报的时候通道还没建好，或你的监听当时没挂 | 同上。**收件箱漏了就是永远漏了**，只有巡检能补回来 |
| Worker 说某个文件「在仓库任何分支上都不存在」 | 有人给了**文件系统绝对路径**，而那个文件只是另一个 worktree 里未提交的工作区文件 | **跨树给路径一律给「提交 hash + 仓库内相对路径」**。规划产物写完要提交，否则对树外的任何人都不存在 |
| 评审报出一堆「不通过」，但被评的东西是对的 | 评审 worktree 的 base 不含被评审的改动 | 报出异常先怀疑这一条 |
| Coordinator 的 Run 绑定莫名丢了 | 下层执行了 `run-use` | 下层任务书里写死禁令；每收一批后 `run-current` 自检 |
| Worker 被指到了别的任务上 | 前导被复用了、只改了 ID 没改 TASK block | 每个 worker 单独取前导，取完核对 |
| `--worktree id:<repoId>::<path>` 报 `selector_not_found` | 选择器形式不对 | 用 `path:<绝对路径>` |
| `terminal read` 读到的是旧内容 | `screen` 源被 TUI 自身滚动位置卡住，`stream` 源只有启动回显 | 读 transcript：`~/.claude/projects/<绝对路径的 / 与 . 都换成 ->/*.jsonl` |
| `terminal wait --for tui-idle` 立刻返回 | 后台任务结束等事件会误判为 idle | 别依赖它 |
| 上层被心跳反复唤醒 | 前导默认每 5 分钟一次 | 派工后改成 20 分钟 |
| 交接文档里的行号 / 迁移号对不上 | 写完之后本树自己又改了几波 | 最后一波收口时再核一遍。下游发现过期不必回头改，在自己规划里纠正并说明 |
