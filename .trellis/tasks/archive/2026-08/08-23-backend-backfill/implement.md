# 执行计划：后端补齐

父任务不承担实现。本文写的是**协调动作**：什么时候开哪个子 worktree、给谁、任务书边界到哪、在哪个点收回来交叉评审、怎么合并。

## 前置门禁

> **已放行**（2026-08-23，用户原话「接受。然后放行吧。」）。原 12 条决策全部有结论，无待定项——状态表见 `prd.md`。
> 执行顺序：**先落 planning baseline commit，再开波 1，波 1 单独走完才开波 2。**

## 角色与地址

| 角色 | 谁 | 在哪 |
| --- | --- | --- |
| 协调（本会话） | Feature Coordinator | 本 worktree `backend-backfill` |
| 前端实现 | `--agent claude` | 子 worktree `<child>-fe` |
| 前端评审 | Pi | 子 worktree（评审也在 worktree 里跑） |
| 后端实现 | `--agent pi` | 子 worktree `<child>-be` |
| 后端评审 | Claude | 子 worktree（评审也在 worktree 里跑） |

**本 worktree 内不开 sub-agent 干活，也不自己改业务代码。**

## 派发形态：orchestration 受监督 worker

**【用户已定】** 不用 `orca worktree create`。开 FE / BE 线一律走 `orca orchestration worker-start`——子 worktree、终端、Task、Dispatch 一次建好，协调端能真正 `等 worker_done`，而不是靠轮询终端猜进度。

每一条实现线的固定四步：

```bash
# 0. 本树先绑一个 Run（整棵 feature 树一个 Run，只做一次）
orca orchestration run-create --json

# 1. 给这条线建一个 orchestration Task
orca orchestration task-create --title "<child> · BE" --json     # 记下 task_id

# 2. 起 worker（子 worktree + 终端 + Dispatch 一次建好）
orca orchestration worker-start \
  --task <task_id> \
  --worktree new-child \
  --name <child>-be \
  --base-branch backend-backfill \
  --agent pi \
  --json

# 3. 监督与收活
orca orchestration worker-show <dispatch_id> --json    # 看状态
orca orchestration worker-read <dispatch_id> --json    # 读有界输出
# worker 完成时自己发 worker_done，本树在那里收活，不轮询
```

要点：

- `--base-branch backend-backfill` 必须**显式**带。不带的话用仓库默认 base（`main`），违反用户已定的「汇到特性分支再合 main」。
- `--worktree new-child` 让子 worktree 挂在本树名下，Orca 里看得出树形。
- `--agent` 已经占用了子 worktree 的第一个终端，**不要**再 `terminal create` 同一个 agent。
- 记下每个 Dispatch 的 `task_id` / `dispatch_id` 与终端 handle——这是监督、催促、收活的唯一地址。
- **进度以 `worker_done` 与 `worker-read` 为准**，不要靠 `orca terminal read` 去猜 Claude TUI 的屏幕（screen 源会被它自己的滚动位置卡住，stream 源只有启动回显）。真要看原始轨迹时，读 `~/.claude/projects/<worktree 绝对路径把 / 换成 - 的编码目录>/*.jsonl` 的末尾 assistant 消息，那是兜底不是主路径。
- 任务书（`--prompt` 或首条 dispatch）里必须交代两件被 gitignore 的本地准备，否则 worker 一上来就卡：
  - `.trellis/.developer` 要自己建，两行：`name=froyo`、`initialized_at=<ISO>`；
  - 碰前端的话先 `cd frontend && npm ci`。

### worktree 命名规范【用户已定】

规范全文在主 checkout 的 `docs/conventions/worktree-naming.md`。本树的首字母是 **`bb`**（`backend-backfill`）。

**分控自己**用完整特性名不缩写——本 worktree `backend-backfill` 已合规。

**派生的实现 / 评审 worktree**，顺序固定不可调换：

```
<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]
```

| 段 | 规则 |
| --- | --- |
| `<initials>` | 特性名各段首字母。本树恒为 `bb` |
| `<fe\|be>` | **必填，紧跟首字母**。它同时决定实现用哪个 agent |
| `w<N>` | **只标 sub-feature —— 这个特性里一块独立的新工作。** 它回答「第几块新工作」，不是「第几次返工」。只有一块时省略；本树三波，一律带 `w1`/`w2`/`w3` |
| `<slug>` | 该期做什么，kebab-case，两三个词 |
| `r<N>` | 轮数。**第一轮省略**，返修后从 `r2` 起。**挂在原 sub-feature 名下，`w` 号不变** |
| `review` | 评审 worktree 加在最后 |

配套三条：

- **worktree 名 = 分支名**，不要另起分支名。
- **base 永远是本特性分支** `backend-backfill`，`worker-start` 显式带 `--base-branch`。
- **display name 与 worktree 名一致**，不要另起中文显示名——中文名在 CLI 选择器里不好用。

**已经在跑的不改名**（改名要连分支与 dispatch 一起动，代价大于收益）。已存在的 `work-package-and-read-be` 保持原样，只约束新开的。

#### 禁止拿 `w` 当返工计数器【用户已定 · 2026-08-24】

> 只有不同的 sub-feature 才需要用 w 来分期……这些调整并没有创造新的 sub-feature，因此禁止自增 w 期数。

**评审意见与对应修改不是新的 sub-feature。** 处理顺序：

1. **优先交回原 implementer 原地改、原 reviewer 复审** —— worktree 与终端都还活着，**连新 worktree 都不用开**。这是默认路径。
2. 原地做不了（改动过多）才开 `-r<N>`，**挂在原 sub-feature 名下、`w` 号不变**。

```
bb-be-w2-timeline             第二块新工作
bb-be-w2-timeline-review      它的评审
bb-be-w2-timeline-r2          改动过多，另开一轮 —— w 号仍是 w2
bb-be-w2-timeline-r2-review   对应评审
```

错的写法：把一批评审修改叫成 `bb-be-w3-review-fixes`。

本树接下来的名字：

```
bb-fe-w1-work-read              波 1 前端实现
bb-fe-w1-work-read-review       波 1 前端评审
bb-be-w2-manuscript-beats       波 2 正文与节拍
bb-be-w2-plan-tree              波 2 计划树
bb-be-w2-timeline               波 2 时间轴
bb-fe-w3-main-merge             追平 main（rci 先合）
bb-be-w4-materials              波 4 收口
```

### agent 分工（不变）

| 线 | 实现 | 评审 |
| --- | --- | --- |
| 后端 | `--agent pi` | `--agent claude` |
| 前端 | `--agent claude` | `--agent pi` |

评审同样是一个 `worker-start` 起的受监督 worker，跑在 worktree 里，**不在本 worktree 内开 sub-agent 代替**。

## 协调端主循环【用户已定 · 2026-08-24】

**只要还有 worker 活着，就不能结束回合去空闲。** worker 一旦阻塞在 `ask` 上，那就是纯粹的死时间——它不干活，也不会自己超时继续。

```
派完这一波的全部 worker
  ↓
orca orchestration check --run <run> --wait \
  --types worker_done,escalation,question,status --timeout-ms 1800000 --json
  ↓
处理整批：question 立刻 reply；worker_done 复核；escalation 判断要不要上浮
  ↓
--ack <deliveryId>，然后再 --wait，循环
```

四条铁律：

1. **`--types` 里绝不能漏 `question`。** 漏掉它 worker 的提问会静静躺在收件箱里，它一直等到超时自取默认值——已经真实发生过一次（波 1 FE 的两条提问）。
2. **超时不等于出事**，是检查点，继续 `--wait` 就行。别把超时当成「没人干活了」而收工。
3. **回复 ≠ ack。** 不 `--ack <deliveryId>` 会一直重放同一批。
4. **一个 Run 同时只能有一个 waiter**，别并发起两个 `--wait`。
5. **`--timeout-ms` 不要超过 shell 的 600000（10 分钟）上限**，否则 Bash 工具先超时、`--wait` 被杀掉。用 `--timeout-ms 540000` 反复循环，别指望一次等 25 分钟。

只有**所有 worker 都 settle、这一波真的收口**之后，才停下来报告。

**停下之前先跑一次** `orca orchestration check --run <CONTROL 的 run> --peek --format --json`，看有没有 CONTROL 的信。

### dispatch settle 之后，worker 就成了哑巴

返修循环里最常见的卡点：worker 的 dispatch 一旦 settle（它发过一次 `worker_done`），后面几轮它**既发不出 `worker_done`**（`dispatch already completed`）**也用不了 `ask`**（`ask requires an active supervised Dispatch`）。它把活干完了，报告写好了，然后安静地停在提示符上——协调端在 `--wait` 里什么也等不到。

已经真实发生过四次，最久的一次白等近一小时。

**协调端要做的：**

- 返修循环里**不要指望 `worker_done`**。每隔一两个 `--wait` 周期就 `orca terminal read --terminal <handle> --screen --limit 40` 去读它们的终端，结论就在屏幕上。
- 看到「idle」而近期又有提交，基本就是做完了没发出来 —— 直接读屏，别再等。
- 顺手催一句让它改用 `--type status`，但**不要依赖它记得**。

**给 worker 的任务书里要写：** dispatch settle 后就用 `orca orchestration send --type status`，或者干脆把结论打在自己终端上；**绝不要**对协调端的 Run 执行 `check` / `--ack` —— 有一个 worker 这么干过，ack 会把整批标记已读，吃掉别的 worker 发给协调端的消息。

### 评审合并时，worktree 必须基于合并分支

派普通实现的评审，`--base-branch backend-backfill` 是对的——评审用 `git show <分支>:<文件>` 去看被评审的东西即可。

**但派「合并」的评审时这样开就是错的**：worktree 里的**工作树是主干**，不含合并提交。凡是「grep 当前工作树」「跑当前工作树的测试」这类检查，验的全是合并前的状态。

已经真实发生过一次：`main` 追平那条线的评审报了「`insertTimeNodeAfter` 仍残留」「`DEFAULT_BEAT_COLORS` 仍有引用」两条不通过，实际在合并分支上都是零命中——它查的是自己那棵不含合并的树。

**一眼识破的信号**：**测试数对不上**。实现方报 482，评审报 328——328 正是合并前的数，说明它根本没跑到 rci 带来的测试。协调端收到评审结论时，**先对测试数**，对不上就先怀疑树不对，别急着转返修。

**正确做法**：`--base-branch <合并分支>`，或者在任务书里写死「用 `git worktree add --detach <scratch> <合并提交>` 建副本再验」。后者更稳，评审方本来就常用这招做证伪。

### 合并方向：`--ours` 在「把主干合进特性分支」时是反的

worker 在自己分支上跑 `git merge backend-backfill` 时：

| | 指向 |
| --- | --- |
| `--ours` | **worker 自己那一版** |
| `--theirs` | **`backend-backfill` 那一版**（含其他线已合入的成果） |

直觉容易反过来（「主干是别人的，所以是 theirs」——恰好对，但很多人会以为「我要的是主干所以是 ours」）。已经真实发生过一次：计划树线对 `app.py` 跑 `--ours`，差点把时间轴线的 `selected_package()`、`StrictRequest`、错误码词表、app 级脱敏处理器全丢掉——**其中脱敏处理器丢了就等于把「错误信息不得写出作品正文」这条硬要求打回原形**。

**协调端派合并任务时要逐文件写清处置**，不要只说「解一下冲突」：

- 基础设施类文件（`app.py` 这种多线共用的）——**不能 checkout 任何一侧**，必须真三方解：保住主干侧的基础设施，把自己的部分改成用它。
- 共享定义类（`storage.py` 的 `NotFoundError`）——取主干侧打底，自己的增量加回去，**不许再定义一份**。
- 单一所有者的文档（`database-guidelines.md`）——才是 `--theirs` 直接取。

**给一个可自查的判据**：合并后测试数应当是「主干的数 + 自己这条线的增量」。如果只剩自己那条线的量级，就是把主干侧丢了。

### 绝不要拿真问题当探针

想知道哪些 `question` 还没答，**看 `--peek` 的输出**，不要用 `reply --body "probe"` 去试——`reply` 是一次性的，探针会变成那条问题的正式答复，worker 拿到 "probe" 就带着它继续干活了。这个错我犯过一次，补救办法是立刻 `orca terminal send` 把真答复直接推进 worker 终端。

## 每份任务书必须包含的东西

给子 worker 的任务书（`worker-start --prompt` 或首条 `terminal send`）少一条就会卡住，逐条对齐：

1. `python3 ./.trellis/scripts/task.py start .trellis/tasks/<child 目录>` —— 先激活 Trellis 任务再动代码。
2. 补 `.trellis/.developer`（被 gitignore，子 worktree 里没有）：两行 `name=froyo`、`initialized_at=<ISO>`。
3. 动前端的话先 `cd frontend && npm ci`。
4. **只准动哪些文件** —— 明确列出，越界就是评审要挡的。
5. 验证命令（见下「验证命令」一节）。
6. 有问题走 `orca orchestration ask` 阻塞提问，**不要用 AskUserQuestion**（那会开一个协调端看不见的本地 TUI 提示，会话直接挂死）。
7. 下面这条上报规矩，**原样抄进每份任务书**。

### 上报规矩：两条判据，先后套用

**第一条 —— 拿不准就立刻上浮**【用户已定 · 2026-08-24】。原话：

> feature 有任何拿不准的决策，及时报告给我让我决定

不管看起来多小。**不要「先按自己的想法做着，回头再说」，也不要攒到 `worker_done` 里一起报**——用 `ask` 阻塞等答复。

怎么判断自己算不算「拿不准」，五个信号，出现任何一个就是：

1. 你在两个方案之间来回
2. 你要写「我倾向……但是」
3. 你发现文档和代码打架
4. 你要替用户推断他没说过的意图
5. 你准备在报告里用「暂时」「先这样」给一个选择打补丁

**第二条 —— 有把握的才过滤**（2026-08-23 立）。确定自己有把握之后，再看这一句：

> **这条答案不同，对他有什么不同？**

- **要发 `ask`**：有 owner 级取舍的。范围、成本、产品行为、违反已经写下的要求、或者会在代码库留下永久代价。
- **自己定，在 `worker_done` 里说一声即可**：记账、机制、被技术约束逼出来的方案（只有一条路可走的，不算取舍）。

两条不冲突：**先问「我有把握吗」，没把握就上浮；有把握，再问「答案不同对他有什么不同」。**

## 已知的坑

**Orca 自动注入生命周期前导在 Claude TUI 上握手失败**（`agent_prompt_stalled`）。`worker-start` 返回 `state: failed / stage: dispatch_input` 时**不是 worker 挂了**，按这个顺序复位：

```bash
orca orchestration task-update --id <task_id> --status ready
orca orchestration dispatch --task <task_id> --to <handle> --return-preamble
# 把取回的前导自己 terminal send 过去
```

**给每个 worker 取各自的前导，绝不拿一份改 ID 复用。** 前导里的 TASK block 是任务描述正文，只换 ID 不换正文会把 worker 指到别的任务上——这个错已经真实发生过一次。

Pi 的 TUI 握手行为未知，**第一次派 Pi 时留意是否也失败**。

## 波次

每一波的形状相同：**开 BE + FE 两个子 worktree → 各自实现 → 交叉评审 → 两条子分支合回 `backend-backfill` → 本树跑一次集成验证 → 下一波。**

### 第 0 波 · planning baseline（本树自己做）

绑 Run 也在这一波（`orca orchestration run-create`）。

批准后、开任何子 worktree 之前：

1. `python3 ./.trellis/scripts/task.py start .trellis/tasks/08-23-backend-backfill`
2. 把五个 child 的 planning artifacts 补完（本轮已写父任务的，children 的 prd 在批准后按各自边界展开）
3. planning baseline commit 到 `backend-backfill`。子分支要以它为 base。

### 第 1 波 · `08-23-work-package-and-read`（切片 1）

这一波是地基，**必须单独走完再开第 2 波**——后面三波都长在它上面，它错了后面全要返工。

| | BE（`work-package-and-read-be`，agent = pi） | FE（`work-package-and-read-fe`，agent = claude） |
| --- | --- | --- |
| 边界 | 新建 `backend/`；FastAPI 骨架；`.navelstar` 目录包与 `work.sqlite3`；design 第 1 节的全部权威表 + 迁移机制 + `schema_version`；`GET /work` 返回整个 `Work` 聚合；OpenAPI 输出；`.trellis/spec/backend/` 六份中的 directory-structure / database-guidelines / error-handling / logging-guidelines / index | `SessionProvider` 从 `import fixture` 改成启动时拉一次 `GET /work`；loading / error 壳；`api/schema.ts` 的生成链与 CI 校验；`types.ts` 按 design 1.4 长出缺的字段 |
| 不做 | 任何写接口 | 任何变更函数改成异步 |
| 独立验收 | 指向一个包启动服务，`GET /work` 的 JSON 能填满 `Work`；删掉 `derived/` 重启，作品完好；打开更新版本的包被明确拒绝 | 前端不再 import `fixture` 于启动路径；`npm run typecheck` / `test:run` / `build` 全绿；生成的 `api/schema.ts` 与后端 schema 一致 |
| 交叉评审 | 评审人 = Claude。重点：权威 / 派生是否真的分家、事务边界、错误与日志里有没有漏出正文 | 评审人 = Pi。重点：`types.ts` 的改动有没有把注释里的设计判断弄丢、乐观更新路径有没有被提前动过 |

**收敛点**：两边合回 `backend-backfill` 之后，本树亲自跑一次：起服务 → 开浏览器 → 看到的是包里的作品。这一条过不了，第 2 波不开。

**并且**：本波结束时向 `08-15` 那棵树交出 design 4.3(5) 的三样交接物（包布局、迁移怎么加、级联钩子怎么注册），写进它的任务目录。不交，它一定会重造一套。

### 第 2 波 · 三条并行

第 1 波收敛后，下面三个 child 只依赖它、彼此不依赖，可以同时开六个子 worktree。是否真的同时开，看当时的机器与注意力预算；建议先开 `manuscript-save-and-beats`，它是作者最痛的一条。

| child | BE 边界 | FE 边界 | 交叉评审重点 |
| --- | --- | --- | --- |
| `08-23-manuscript-save-and-beats` | 章正文写入（带 `expected_version`、409 带回服务端版本）、design 1.5 的单点保存用例、节拍 CRUD 与范围 / 颜色 / 末尾跟随落库；填 quality-guidelines | `setDraftText` / `setBeatRanges` / `addBeat` / `renameBeat` / `setBeatColor` / `setBeatTailFollowing` 接上写调用（乐观更新 + 失败回滚）；顶栏 `VariantA.tsx:75` 那颗写死的绿点接真实状态 | BE 看事务与冲突分支；FE 看回滚路径是否真的把本地状态复原，以及 `remapBeatRangesAfterTextChange` 之后写回的是不是对齐后的值 |
| `08-23-plan-tree-backend` | 线 / 计划节点树 / 对应正文的写入；同级重排的事务与 position 重排策略；级联删除子树 | `insertPlanNode` / `ensureChildAndDrill` / `reorderPlanNode` / `deletePlanNode` / `updateNode` / `addTextRef` / `updateTextRef` / `removeTextRef` 接上写调用；id 改成 design 3.1 定的形式 | BE 看整棵子树同线的不变量有没有被校验；FE 看 `ensureChildAndDrill` 的同步返回有没有被破坏 |
| `08-23-timeline-backend` | 时间点 / 文件夹树写入、移动、解散、删除的影响面接口与执行接口、design 4.3(3) 的级联钩子注册机制 | `insertTimeNode` / `updateTimeNode` / `relocateTimeNode` / `insertTimeNodeAfter` / `dissolveFolder` / `deleteTimeNode` 接上写调用；删除前展示影响面 | BE 看「解散」与「连同内容删除」是不是两个独立操作、级联钩子机制能不能让 `08-15` 零改本树代码接进来；FE 看影响面确认流 |

三条各自合回 `backend-backfill` 时都要单独过一次交叉评审，不攒在一起。

### 第 3 波 · 追平 `main`（rci 先合，我们独自吃冲突）【用户已定 · 2026-08-24】

用户裁定 `relation-cards-injection` **先合进 `main`**，本树随后追平。两棵树都从 `c5e98d0` 分出、都没合，**12 个文件两边都改了**：`session.tsx`、`VariantA.tsx`、`VariantAWrite.tsx`、`model.ts`、`types.ts`、`pickers.ts` 加 6 个对应测试。后合的一方独自吃全部冲突——**那就是我们**。

**时机（最要紧的一条）**

- **收到 CONTROL 通知后第一时间做**，不要攒。`session.tsx` 与 `VariantA.tsx` 两边都是重写级改动，攒到全部做完再合，等于让一个 worker 面对一次没人能审的巨型冲突——就是 `backend/app.py` 那次「不是纯并集」的情形，规模大几十倍。
- **挑在两波之间做**，不要在某一波 worker 正开着的时候做，那会让正在跑的 worker 脚下换地板。
- 当前节奏正好：波 2 收口、波 4 未派，窗口就在这里。

**冲突面是纯前端。** rci 的后端已推迟，它是前端树（38 个文件）；本树的 `backend/**` 与它零重叠。所以：

| 文件 | 本树改了什么 | 预计冲突性质 |
| --- | --- | --- |
| `types.ts` | `Beat` / `Volume` / `Chapter` / `StoryLine` / `Material` / `TextRef` 加字段 | rci 动的是 `Concept` / `Relation` / `Tensed`，**同文件不同类型，多半可并** |
| `session.tsx` | Provider 改成拉 `GET /work`、ULID、`withDeferredCards` | rci 加了卡片变更函数，**两边都动 Provider，真冲突** |
| `VariantA.tsx` / `VariantAWrite.tsx` | 载入壳、保存指示 | rci 是世界观页重写，**真冲突** |
| `model.ts` / `pickers.ts` | 基本没动（派生逻辑留在前端） | 多半是 rci 单边改动，可直接取它 |

**谁来解**：交给**前端实现方（Claude）**，命名 `bb-fe-w3-main-merge`；评审用 **Pi**（`bb-fe-w3-main-merge-review`）。解冲突仍走原地闭环，reviewer 只出意见。

**对 rci 改动意图有疑问时**：通过 CONTROL 问。rci 的 worktree 与台账会留着当权威解释，不归档。

**验收**：`npm run verify` 全绿（含 `api:check` 契约校验）、后端测试不受影响、两棵树的功能都在——尤其确认 `withDeferredCards` 该不该在此时删掉（rci 若已带来卡片的前端实现，但后端仍未落地，那它还得留着；见 design 2.0）。

### 第 4 波 · `08-23-materials-and-fixture-retirement`

前面全部收敛后开。BE：资料 CRUD、作品元信息。FE：世界观页那个非受控 `<textarea defaultValue={material.body}>`（`VariantA.tsx:972`）接上真实写入；`session.tsx:16-20` 的 `?fixture=stress` 运行时分支改成后端种子包；运行路径彻底不再 import fixture。

交叉评审重点：fixture 是不是真的只剩测试与种子用途（`grep` 一遍运行路径）。

## 验证命令

每一波结束、合并之前，两边都要绿：

```bash
cd frontend && npm run typecheck && npm run test:run && npm run build
cd backend  && <child 1 在 quality-guidelines 里定下的 lint / typecheck / test 命令>
```

父任务集成验收跑 `prd.md`「跨 child 验收标准」那 10 条，逐条手动过。

## 收尾：不合 main，请用户 review【用户已定 · 2026-08-24】

波 3 收敛之后**不合并**。改成：

**端口必须随机取，且 `--strictPort`**【用户已定 · 2026-08-24】。默认的 5173 已经被别的 worktree 占过，打开会看到别人的代码；不加 `--strictPort` 的话 vite 会悄悄往上递增，正好递到别人的端口上。

```bash
PORT=$((RANDOM % 10000 + 30000))
cd frontend && npm run dev -- --port $PORT --strictPort    # 后台起，别阻塞协调端自己
orca tab create --url http://localhost:$PORT --json
```

失败就重取一次。**汇报里必须写出实际端口**，不许写「默认端口」或「5173」。

然后邀请用户 review，告诉他四件事：

1. **URL**
2. **这一版包含什么** —— 哪几波落了、作品数据来自哪个包
3. **建议重点看哪几处** —— 本树的话至少：改正文后刷新还在、节拍范围与颜色、计划树的顺序与「第 N / M 处」、时间轴拖动后的先后、资料卡
4. **两条 fixture 怎么切** —— 主 fixture 与 `?fixture=stress`（波 3 之后 stress 改由后端种子包提供）

合不合 `main` 由用户看过之后决定。**不许替他合，也不许把合并当作 blocker 交给 CONTROL。**

子分支 → 特性分支的逐波合并**不变**，交叉评审仍然是那个合并点。变的只有最后一步。

## 回滚点

- 每一波的合并点就是回滚点：子分支合回 `backend-backfill` 之前，特性分支始终是上一波的完好状态。
- 第 1 波是唯一不可回滚到「有后端但没地基」的中间态——它要么整体合入，要么整体不合。
- 迁移路径（design 3.4）本身就是回滚设计：阶段 0 落地后即便后面全部停摆，作品也已经能从磁盘读出来，前端功能一个不少。

## 向 CONTROL 汇报的格式

**只准传四类，每条 ≤10 行：**

| 传 | 不传 |
| --- | --- |
| **路径** — 任务目录、文件、worktree、分支、commit hash | PRD / design / implement 的正文**或摘要** |
| **状态** — 哪一波、哪个 worker、跑着 / 收了 / 退回 | 代码、diff、文件内容 |
| **决策** — 一句话结论 + 谁定的 | 评审报告正文或逐条清单 |
| **blocker** — 卡在什么上、需要谁做什么 | 终端日志、测试输出、长篇理由 |

需要细节时 CONTROL 自己去读给出的路径，**所以路径必须准**——先把内容落成文件，再传路径。
需要 CONTROL 拍板的走 `ask`；其余用 `worker_done` / `status`。

用户会直接在本终端对话，不经 CONTROL 转述。

## 本树保留的职责

`task.py start`、planning baseline commit、Orca Run 创建、FE/BE Orca Task 创建、worker 监督、交叉评审的组织、每一波的集成验证、最终验收，以及把每一个新出现的决策报给 CONTROL 等用户点头。
