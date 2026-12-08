# 执行计划：波次、worktree、文件所有权

设计见 [`design.md`](design.md)。本文是父任务的地图；每个 child 的逐条清单在各自的 `implement.md`。
命名按 [`docs/conventions/worktree-naming.md`](../../../../../docs/conventions/worktree-naming.md)。特性首字母 **`tap`**。

**`w<N>` 标 sub-feature，不标波次。** 同一波里可以有多个 `w`；返修不自增 `w`，走 `-r<N>`。

---

## 0 · 开工前（Coordinator 自己做，不派 worker）

1. 等 `cards-into-the-package` 与 `wire-the-writes` 都合入 `main`。**两者都没合之前一个 worker 也不派**（理由见 design 8.1 / 8.4）。
2. `git merge main` 进 `the-agent-proposes`；`cd frontend && npm run verify` 与 `backend/` 四步全绿。
3. `npm run api:generate` + `api:check`。
4. 用合并后的行号重核本文与三个 child 的 `implement.md` 里引用的每一处位置。
5. **等 `wire-the-writes` 的写入机制规格**（`research/write-path-contract.md`，由 CONTROL 转来）。变更清单的「采纳」要走的就是那条路径——**按规格对齐，不自己发明**。规格到之前，波 3 的前端那一格不派工；波 1、波 2 不受影响。
6. `task.py start` 对应 child → planning baseline commit 落到 `the-agent-proposes`（**必须在开第一个子 worktree 之前**，否则子分支的 base 上没有规划产物）。
7. `orca orchestration run-create` —— **建自己的 Run**。绝不 `run-use` 绑到上层的 Run：那会静默顶掉 CONTROL 的协调者绑定，而且它收不到任何提示。

---

## 1 · 四个 sub-feature

| | sub-feature | 线 | worktree |
| --- | --- | --- | --- |
| **w1** | 投影下沉 + 只读工具（批 1） | be | `tap-be-w1-projection-tools` |
| **w2** | 对话贯通（loop / AG-UI / 对话面） | be + fe | `tap-be-w2-agent-loop`、`tap-fe-w2-chat` |
| **w3** | 变更清单 | be + fe | `tap-be-w3-change-set`、`tap-fe-w3-change-list` |
| **w4** | 历史版本 | be + fe | `tap-be-w4-history`、`tap-fe-w4-history` |

评审 worktree 一律在实现名后加 `-review`；`be` 实现 Pi / 评审 Claude，`fe` 实现 Claude / 评审 Pi。

---

## 2 · 波次

### 波 1 —— 两条并行，互不碰面

| worktree | 干什么 | 只准动 |
| --- | --- | --- |
| `tap-be-w1-projection-tools` | `projection.py`：时间轴先序 + `pointRank` + `project` / `versionAt` + **区间收窄失效**；共享黄金用例；批 1 的 5 个只读工具（**纯函数，先不接 agent**） | `backend/projection.py`、`backend/agent_tools.py`（新）、`backend/tests/test_projection.py`、`backend/tests/test_agent_tools.py`、`contracts/projection-golden.json`（新） |
| `tap-be-w4-history` | `history.py`：`VACUUM INTO` 快照、`history/index.sqlite3`、列表 / 存 / 还原 / 还原前自动存、保留策略 | `backend/history.py`（新）、`backend/app.py`（**只加路由**）、`backend/tests/test_history.py` |

**`backend/app.py` 本波只有历史版本这一个 worker 会动**，加路由。w1 不动它（它的工具还没接进 loop）。

同期我（Coordinator）自己做一件不派工的事：把 `contracts/projection-golden.json` 的**用例表**先写出来放进 w1 的任务书——用例由谁定，投影的语义就由谁定，这个不能交给实现方顺手写。

### 波 2 —— 对话贯通，串行开始

| worktree | 干什么 | 依赖 |
| --- | --- | --- |
| `tap-be-w2-agent-loop` | pydantic-ai Agent + `POST /agent/chat`（`AGUIAdapter.dispatch_request`）+ `collab.sqlite3` 的脉络 / 上下文清单 / 工具调用记录 + `on_complete` 落库；接上 w1 的批 1 工具 | 波 1 的 w1 |
| `tap-fe-w2-chat` | assistant-ui + `@assistant-ui/react-ag-ui` 接上端点；MarginPanel 的「协作脉络」换成真对话；焦点钉住可见；每轮可展开看清单与工具调用；无模型时降级 | 上一格**先跑通**（见下） |
| `tap-fe-w4-history` | 历史版本界面：作品级入口、列表、存、还原、还原也能撤销；第 6 节防混五条 | 波 1 的 w4 |

**波 2 的第一件事是端到端版本对接**：Python 侧 `ag-ui-protocol 0.1.20` 与 npm 侧 `@ag-ui/client ^0.0.58` 不同源，**必须真跑一次**才能继续（见 `research/pydantic-ai-spike.md` 第三节）。跑不通的退路是自出一条 SSE + assistant-ui 自定义 runtime，那要立刻上浮，因为它改的是选型的一半。

### 波 3 —— 变更清单

| worktree | 干什么 |
| --- | --- |
| `tap-be-w3-change-set` | `collab.sqlite3` 的变更集表；批 2 的 2 个写工具（**只 append**）；条目的增删改查、状态流转、`base_json` 的记录 |
| `tap-fe-w3-change-list` | 清单面板：逐项采纳 / 拒绝 / 手改 / 再要一版；文本类走 `diffChars` + `VersionDiff` 那套着色；结构类一句话 + 跳转；**4.3 的重新确认表**；采纳走 `session.*` → `writeQueue` |

波 3 收口即交付点，见下一节。

### 波 3 收口 = **本轮的交付点**（2026-08-25 拍板）

用户定了：**先只交波 1–3，摆给他看过之后再定波 4 做不做。** 所以波 3 收口不是「做完再往下」，而是一次完整的交付：

- [ ] 批 1 与批 2 的回归剧本各跑一次，工具调用序列留档
- [ ] 全量回归：样例包 / 空包 / 压力包各一遍
- [ ] `npm run verify` / `backend/` 四步全绿
- [ ] 起 dev 服务 + Orca 浏览器标签，按第 6 节的四样汇报

这时候作者手上是一个**完整可用的形态**：对话 + 文本类提议 + 逐项采纳 + 历史版本兜底。结构类改动还不能提议，但那一半不影响这一半成立。

### 波 4 —— 结构类工具（**延后，不是取消**）

**排在作者 review 之后，由他看过再定做不做。** 规划里保留它的全部内容，不要在别处把它写成「已取消」或从工具面清单里删掉——延后与取消是两件事，写混了下一个接手的人会以为结构类提议不在范围内。

- 批 3 的 4 个结构类写工具 + 结构类的重新确认（`tap-be-w3-change-set-r2` 或新 sub-feature，视改动量定）。
- 批 4 的 2 个工具（`重算本轮上下文清单` / `按若干时间点取一张卡的多版本`）。
- 每批之后跑回归剧本（10 条固定提问，记录工具调用序列），退化就停下不加下一批。
- 收尾再做一次全量回归。

---

## 2C · 评审推翻自己的结论，是这套机制在正常工作

loop 那格第三轮，评审**主动撤回了自己上一轮报的一条**：「客户端断连不再可见」。
它上一轮是从 `dispatch` 内部那个只负责喂 body 的 `receive` 闭包**推断**出来的；这一轮它按真实 ASGI 路径复核：

```
作者关掉页面 → 发出去的 body 片数 1（模型要吐 40 片）、RUN_FINISHED 未出现、落库 0 轮
对照不断连   → 44 片、RUN_FINISHED 出现、落库 1 轮
```

**关页面确实会中止这一轮，也不留半截记录。**原判是错的，它自己写「推错了」并从交接清单里删掉。

**为什么值得单独记**：一个只会往上加发现的评审，和一个会撤回自己发现的评审，可信度不是一个量级。
前者的清单越长越没人敢信，后者的每一条都还站得住。
**给评审的任务书里要留出撤回的余地**——别把「找到几条」当成产出指标。

---

## 2B · 我自己端到端验过 ≠ 它会一直对

波 2 的 loop 那一格，我用 `FunctionModel` 当间谍端到端验过三条核心承诺的修复，写进汇报说「实修了」。
评审随后指出：**这三条修复自己没有任何守卫**。我复验：

```
把 filtered["messages"] 换回整条客户端 thread  → 176 passed（全绿）
把 instructions 置 None                        → 176 passed（全绿）
```

**我验的是「此刻是对的」，不是「它会一直对」。**中间隔着的正是不变量五。

**规矩**：协调端亲自复验一条修复之后，**下一个问题必须是「守卫在哪」**——
没有会红的检查钉着，那条修复随时能悄悄退回去，而且不会有任何东西提醒。
复验的价值是「现在可以往下走」，不是「这条可以不管了」。

**推论**：给 worker 的返修单里，「补守卫」要和「修行为」并列成条，不能只写后者。
本轮就是因为只写了后者，三条主修复裸奔了一整轮。

---

## 2A-bis · 负载会把绿变红，但永远不会把红变绿

CONTROL 给的纪律是「跑 verify 前先量负载」。`collab-read` 的评审把它推进了一步，这条更好用：

> **超时只会把绿变红。所以在高负载下得到的「绿」是可信的，得到的「红」必须单跑复核。**

它的实例：变异批跑到一半负载冲到 66，其中 N7 报红——**单跑复核 rc=0，是假红不是守卫**。
它没有据此宣布「这里有守卫」，而是把每条红都单跑复核并记下失败测试名。

我自己也踩过同一形状：对话面那格我跑出 8 条红（load 38），全是 `Test timed out in 5000ms`、
没有一条断言失败；降到 10 以下重跑 775 全过。

**判据合起来是三句**：
1. 跑之前 `uptime`，高于 ~15 先等；
2. **红了先单跑复核**，别当结论；
3. **绿了可以直接采信**——负载不会凭空把失败变成通过。

---

## 2A · 一条贯穿全轮的判据：`ok: true` 不回答「对面怎么样了」

今天四次事故是同一个形状。**`ok: true` 只回答「我这一步做成了」，它不回答「对面收到了、执行了、还活着」。**

| 表现 | 返回值 | 真实情况 |
| --- | --- | --- |
| `terminal send` 漏 `--enter` | `ok: true` | 字停在对方输入行里，没提交 |
| 参数名写错（`--text` / `--body`） | `ok: false` | 只看输出像成功 |
| handle 串了两个 | `ok: false` | 发给了别人 |
| `worker_done` 通道作废 | 对方被拒 | **与「还在干活」长得一模一样** |

**唯一挡得住的做法是换一个能证伪的观测点**，四种，按场景挑：

1. **读对方的输入行**（`orca terminal read --json` 的 `tail`）——发出去的字到底提交了没有、是不是卡在本地弹窗上。
2. **看产物 mtime + 分支头**——在干活还是停住，不看终端状态。
3. **发一条写文件的探针**——判断一个终端还活着没有（CONTROL 判 Pi 死活用的就是这个）。
4. **数分支提交数 / `git cat-file -e`**——判断交付有没有真的发生、交出去的号指不指向东西。

今天判断 Pi 死活、判断我自己有没有在等、判断 worker 交付没有，**全靠这四样，没有一样是靠返回值**。

**这一条要写进每份 worker 任务书**（见下）。

---

## 3 · 每份 worker 任务书必须包含

（ORCHESTRATION「派工标准流程」那一节的固定内容，这里只记本树的补充）

1. `python3 ./.trellis/scripts/task.py start <对应的 child>`
2. 补 `.trellis/.developer`（两行：`name=` / `initialized_at=`）
3. 前端线：`cd frontend && npm ci`
4. 验证：`npm run verify`（= `api:check && typecheck && test:run && build`）/ `backend/` 四步
5. **只准动上表列出的文件**
6. 不许 `run-create` / `run-use` / `run-current`；汇报只用前导给的 task-id 与 dispatch-id
7. 有问题走 `orca orchestration ask` 阻塞提问
8. 心跳 20 分钟一次（**评审 worker 的任务书同样要写**——前导默认 5 分钟，会把协调端反复唤醒。波 1 两份评审任务书就漏了这条，事后补发的）
9. **环境报错不归你修**（ORCHESTRATION worker 第四条禁令，`9d4ebb0`）。判据一句话：**这条报错是不是你被派来做的那件事？**
   不是就**原样抄一句报上去，接着干自己的活**——不要杀进程、不要跑 doctor、不要改配置文件。
   **评审者去修环境，和评审者去改代码是同一类越界。**
   报的时候**抄原文**，不要转述：转述会把「historian 模型连不上」变成「旧进程挡着数据库」，
   而这两种说法指向两种完全不同的修法。
10. **`ok: true` 不等于对面收到了**（见第 2A 节）。你发消息给协调端、或跑任何一条「送出去」的命令，
   **不要从返回值推断结果**——换一个能证伪的观测点：读回执（不要用新的写入去试探）、看产物 mtime、`git cat-file -e` 验 hash。
11. **本树特有**：任何一条会改变「作者是决定者」这个性质的实现选择（例如给某类改动加自动应用、把重新确认降级成警告），**必须停下来问，不许自己定**

---

## 4 · 评审要盯的（除通用清单外）

| 门 | 可核对的检查 |
| --- | --- |
| w1 投影 | 把闭区间改成开区间，`test_projection.py` 与 `model.test.ts` **必须各红一条**。只看「测试全绿」不算 |
| w1 工具 | 每个读工具的返回里都有「此刻是哪个时间点」；查不到时返回的是「查不到」而不是近似项 |
| w2 loop | 拔掉网络 / 不配模型：写作、历史版本、已有清单全部可用 |
| w2 前端 | 断网启动，除本机后端外**零外发请求**（`assistant-cloud` 在依赖树里，这条必须实测） |
| w3 清单 | **design 4.3 的表逐行验**：0 处 / >1 处 / 已变 / 已删，四种都要能手工造出来 |
| w3 采纳 | 采纳走的是 `session.*` 而不是新端点；刷新后改动还在 |
| w4 历史 | 还原后 `writeQueue` 的「已确认状态」被换成新读到的（design 5.4 第 5 步）——**不换就会在下一次写入失败时把旧内容写回去** |
| w4 历史 | 还原后协作记录与历史列表一条不少；再还原回去能回到还原前 |
| 全局 | 第 6 节防混五条逐条核对界面 |

**改动导致一批测试变红时**：只调整「这次改动本该影响」的期望值；任何一条因别的原因红的，停下来报上来，不许改绿。判据一句话——**这条测试原本在守什么？改完之后还守着同一件事吗？**

---

## 4 · 分工的临时例外（Pi 不可用）—— **已结束，2026-08-28**

**起因**：Codex 配额打满 ⇒ Pi 不可用。用户批了临时例外：前端评审暂时也用 Claude，后端实现暂停派工。

**恢复**：2026-08-28，用户更换为有余额的模型，CONTROL 用可证伪探针确认（向此前不执行的 Pi 终端发写文件命令，**文件出现了**——不是听说）。原分工全部复原：

| 线 | 实现 | 评审 |
| --- | --- | --- |
| 前端 | Claude | **Pi**（已复原） |
| 后端 | **Pi**（已复原） | Claude |

**例外期内实际用了 Claude 做前端评审的 worktree（就这一个）**：

| worktree | 被评审的提交 | 为什么 | 结论 |
| --- | --- | --- | --- |
| `tap-fe-w4-history-review` | `9255ede`（历史版本界面） | 例外期内派出，Pi 不可用 | 例外期内的结论**有效**，照常收口合入 |

`tap-fe-w1-golden` **没有走评审**——纯测试改动，三个变异由协调端亲自复验后直接收口（这是另一回事，不属于本例外）。

**处理原则**：已经在跑或已完成的 Claude 评审**不推倒重来**，换回只针对从 2026-08-28 起**新派**的评审。

**为什么例外可接受（当时的理由，存档）**：实现与评审仍是两个 agent、两个独立 worktree、两份 Dispatch，「评审者不能是被评审者」没破；破的只是「换一个模型看」的多样性，那是次要收益。

**收尾汇报要列出这张表**，别让它变成一条没人记得为什么的历史。

---

## 4A · 波 1 现场学到的三条派工规矩

**一、后端改了路由，`schema.ts` 要在同一格里重新生成。** 否则 `npm run verify` 的第一步 `api:check` 就红，而后端那格自己的四步全绿——问题会以「下一格一开工就撞上一堵红墙」的形式出现。**造成它的那次改动负责收拾它**，为此在后端任务书里放开 `frontend/src/api/schema.ts` 这**一个**文件。

**二、`worker-start` 会自动注入一份 dispatch，它会被你后来单独下发的那份顶掉。**（**四个 worker 里撞了三个**，已升级为派工流程的一步：`terminal send` 送完前导，**紧接着再发一条**把正确的 `--task-id` / `--dispatch-id` 明写给它，不要等它撞了再补。被顶掉的那份 capability revoked，worker 拿它发心跳 / `worker_done` 会被拒，**而它自己不一定看得出来**——`ask` 用对了、`worker_done` 用错了的情况本轮出现过。） 被顶掉的那份 capability revoked，worker 拿它发心跳/`worker_done` 会被拒——**而它自己不一定看得出来**。派工后第一次收到它的消息时，核一眼 payload 里的 `dispatchId` 是不是你发的那个；不是就立刻把正确的一组发过去。

**十四、`task-create --spec` 不要填「见 terminal」这种占位符。** 我为返修新建 dispatch 时这么干了，指望正文随后用 `terminal send` 补——**那条正文没送达，而我没核**。worker 拿到的是一份只写着「见 terminal」的 TASK 块，只能自己去 base 上倒推这一格要干什么。它倒推得很准，**但倒推出来的是另一件事**（它以为要接新字段，实际是修一条行为缺陷）。

**规矩**：`--spec` 里放完整任务书。`terminal send` 只用来发**补充**，不用来发正文——
正文靠一条可能静默失败的通道传递，等于把任务书押在「ok: true」上（见第 2A 节）。

**worker 侧的对应做法**：TASK 块只有占位符时**直接问**，不要按倒推的干。这一格做对了。

**十三、一个 orchestration task 在第一次 `worker_done` 之后就 settled，多轮评审要给它新的 dispatch。** loop 那格的评审第二轮报不出来：`inactive dispatch ctx_...: it or task ... is already settled`。它改用 `status` 把同一份内容发了过来（做得对，内容没丢），但**这不是可依赖的路径**。
**做法**：每轮复审前，用 `orca orchestration task-create` + `dispatch --return-preamble` 给同一个评审 worktree **开一份新的 task/dispatch**，并把新的一组 id 明写给它（和第二条同一个动作）。评审 worktree 与终端保持存活，只换通道。

**十一、把失败输出 `grep` 掉，等于把唯一的证据扔了。** 波 2 的前端实现方遇到一次 `npm run verify` 报 `1 failed`，**输出被 grep 过滤掉了，没留下是哪条**；此后 18 次连跑全绿，但那一次到底是什么永远查不回来了。它如实报了这件事，做得对——但代价已经付了。**跑验证命令时不要用 `grep` 只留自己想看的行**；要摘要就先把完整输出落盘再摘。这和第九、第十条同族：**为了省事而放弃读，之后就只能靠猜。**

**十二、变异验证一律用 `cp` 备份，不要用 `git checkout` 撤销。** 同一个 worker 用 `git checkout <file>` 撤销一次变异，把**同一文件里尚未提交的新测试一起冲掉**，重写了一遍。`git checkout` 撤销的是整个文件到 HEAD，不是你刚才那一处改动。

**十、要读回执就读回执，不要用一次新的写入去试探。** `tap-fe-w4-history` 想确认自己的 `worker_done` 有没有被接住，用 `send` 发了一条 `probe` 去试——**等于又发了一条真的**，Run 里多了一条不该存在的记录，它随后自己发 `escalation` 更正。**「确认送达」和「再送一次」是两件事**：前者读 `check` 的返回，后者会改变状态。这和第九条同族——为了读一个值而付出改变状态的代价，是今天反复出现的形状。

**九、交出树外的 hash / 路径，交之前自己验一次。**

```bash
git cat-file -e <hash>^{commit} && git show <hash>:<仓库内相对路径> | head -1
```

两条都过了再交。**我在这条上翻过车**：把 `git commit && git log --oneline -1` 和 `check --wait` 串进同一条后台命令，`git log` 的输出我根本没看到，然后凭空报了一个 `8c1f6d2`——那个对象在任何地方都不存在。CONTROL 转发前验了一次才拦住；照转的话下游会拿着一个不存在的号去 47 条分支里找。

这和第六、第八条同族：**「我提交了」和「这个号指向我提交的东西」是两件事**，只有后者对树外的人成立。推论：**要读回的命令不要和后台等待串在一起**——串了就等于放弃读它的输出，而放弃读输出之后写出来的任何具体值都是编的。

**八、`orca terminal send` 漏 `--enter` 会返回 `ok: true`，但字只停在对方输入行里没提交。** 对方毫无反应时**先 `orca terminal read` 看它的输入行**，别急着判断它死了（ORCHESTRATION 诊断表 `051c978`）。这和第六条是同一类：`ok: true` 说的是"发出去了"，不是"对方收到了并开始动"。

**七、评审 worktree 建出来之后不会自己跟上被评审的分支。** 诊断表说的是「开评审 worktree 前先确认 base 含被评审的提交」，但**多轮返修下这条要每轮重来**：`tap-be-w4-history-review` 的 head 一直停在第一轮的 `c1a3ee1`，后面两轮的提交它都没有——评审者是靠自己导出副本硬扛过去的。**每轮返修后，把实现分支合进评审分支再叫它复审**；不合的话它要么白扛，要么在旧代码上核验然后报出假问题。合的时机要挑它空闲时，别在它跑分析的中途动它脚下的文件。

**六、worker 可能用本地 TUI 弹窗问你，而你看不见。** w4 在「快照身份方案」那个问题上空等了近一小时：分支头不动、工作区干净、终端 `status: running`——**看起来和「在思考」一模一样**。判据不是终端状态，是**产物的 mtime + 分支头**；两者都停住就去 `orca terminal read --json` 看 `tail`，弹窗会原样出现在那里。答法：`--text "" --enter` 选中当前高亮项，或用「Type something」自己输。事后补一句「问我一律用 `orca orchestration ask`」。

**五、`deliveryId` 每次 `check` 都变，只能 ack 你正在处理的那个响应里的那一个。** 拿旧 id 去 ack 会得到 `ok: true` + 那个旧 id 的 `acknowledged`（幂等），但当前这批照样重放。另外后台任务的输出文件会被截断，**id 不要从那个文件里抠**，前台再 `check` 一次拿准的。

**四、`--ack` 要核 `acknowledged` 的值，不能只看 `ok: true`。** 我用 `grep -o '"deliveryId": "[^"]*"'` 取 id，rtk 的输出格式让它取空了，`--ack ''` 照样回 `ok: true`，那一批于是原样重放了一次。**判据是 `result.acknowledged == <你要 ack 的那个 id>`**——这正是 `can-this-check-fail.md` 第三个实例：成功检查匹配了输出的**形状**，而它本可以读**值**。

**三、评审任务书里写明「协调端已经验过哪几条」。** 省掉一整轮重复劳动，也让评审者把力气放在你验不到的地方。波 1 两份评审都这么写的，回来的报告确实全落在新地方。

---

## 5 · 面板、追平与收尾的三条（ORCHESTRATION 重写后新增，`274db61`）

**一 · 卡片要自己维护，面板是第二个读者。** 这些时刻更新自己的：规划完成等批 / 开始一波 / 一波收口 / 退回返修 / 等某棵树的产物 / 等人拍板 / 收工。**派工时顺手写子 worktree 的卡片**（一句话说它在做什么），收活或退回时改掉。

```bash
orca worktree set --worktree active --comment "<在做什么 / 卡在什么>" --json
orca worktree set --worktree active --workspace-status todo|in-progress|in-review|completed --json
```

一波收口就推到 `in-review`，别一路 `in-progress` 到底。**过期的 comment 比空的更坏。**本树最容易过期的一条就是「在等前置」——citp 或 wtw 一进 `main`，当场改掉。

**二 · 报告不等于停下。** 一波收口报完就接着派下一波，不等 CONTROL 回话。只有三种情况停：需要人拍板（用 `ask` 阻塞问）、撞上跨树的事、整棵树干完了。本树多一种：**开工前置未满足**（等 citp / wtw）。

**三 · `main` 挑在两波之间合。** citp 与 wtw 未必同时进 `main`；晚到的那次追平**不要在某一波 worker 正开着时做**（会让 worker 脚下换地板），也不要攒到最后（攒成一次没人能审的巨型冲突）。

**四 · 收尾时 journal 记「判断错的地方」，不记「做了什么」**——做了什么 git log 里都有。

---

## 6 · 回滚点

- 每个 sub-feature 一条分支，波与波之间合回 `the-agent-proposes`；过程中不往 `main` 直推。
- **波 3 收口就是本轮的交付点**（已拍板）。波 4 在作者看过之后再启动，它延后但不取消。
- 历史版本（w4）与其余三块无耦合，任何时候都可以单独砍掉或单独交付。

---

## 7 · 收尾交付（ORCHESTRATION 第 9 节）

在本 worktree 起 dev 服务，随机端口 + `--strictPort`，`orca tab create` 开 Orca 浏览器，汇报四样：URL（写实际端口）、这一版包含什么、建议重点看哪几处、**怎么造三种包**——

```bash
python3 -m backend.seed <path>.navelstar --sample    # 样例
python3 -m backend.seed <path>.navelstar             # 空包
python3 -m backend.seed <path>.navelstar --stress    # 压力（约 240 个时间点）
```

（ORCHESTRATION 里「两条 fixture 怎么切」的写法对本树已过期，见 design 8.5。）

**永远不自动合回 `main`。**
