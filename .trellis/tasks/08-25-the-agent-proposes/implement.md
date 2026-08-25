# 执行计划：波次、worktree、文件所有权

设计见 [`design.md`](design.md)。本文是父任务的地图；每个 child 的逐条清单在各自的 `implement.md`。
命名按 [`docs/conventions/worktree-naming.md`](../../../docs/conventions/worktree-naming.md)。特性首字母 **`tap`**。

**`w<N>` 标 sub-feature，不标波次。** 同一波里可以有多个 `w`；返修不自增 `w`，走 `-r<N>`。

---

## 0 · 开工前（Coordinator 自己做，不派 worker）

1. 等 `cards-into-the-package` 与 `wire-the-writes` 都合入 `main`。**两者都没合之前一个 worker 也不派**（理由见 design 8.1 / 8.4）。
2. `git merge main` 进 `the-agent-proposes`；`cd frontend && npm run verify` 与 `backend/` 四步全绿。
3. `npm run api:generate` + `api:check`。
4. 用合并后的行号重核本文与三个 child 的 `implement.md` 里引用的每一处位置。
5. `task.py start` 对应 child → planning baseline commit 落到 `the-agent-proposes` → 再开第一个子 worktree。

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

波 3 收口时**本轮的最小可用形态就成立了**（对话 + 文本类提议 + 逐项采纳 + 历史版本兜底），可以先摆给作者看一次。

### 波 4 —— 结构类工具与收口

- 批 3 的 4 个结构类写工具 + 结构类的重新确认（`tap-be-w3-change-set-r2` 或新一轮，视改动量定）。
- 批 4 的 2 个工具。
- 每批之后跑回归剧本（10 条固定提问，记录工具调用序列），退化就停下不加下一批。
- 全量回归：样例包 / 空包 / 压力包各一遍。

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
8. 心跳 20 分钟一次
9. **本树特有**：任何一条会改变「作者是决定者」这个性质的实现选择（例如给某类改动加自动应用、把重新确认降级成警告），**必须停下来问，不许自己定**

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

## 5 · 回滚点

- 每个 sub-feature 一条分支，波与波之间合回 `the-agent-proposes`；过程中不往 `main` 直推。
- 波 3 收口是第一个「可以摆给作者看」的点。波 4 之前若判断结构类风险过高，**可以只交波 1–3**（对话 + 文本类提议 + 逐项采纳 + 历史版本），这是一个完整可用的形态。
- 历史版本（w4）与其余三块无耦合，任何时候都可以单独砍掉或单独交付。

---

## 6 · 收尾交付（ORCHESTRATION「收尾」那一节）

在本 worktree 起 dev 服务，随机端口 + `--strictPort`，`orca tab create` 开 Orca 浏览器，汇报四样：URL（写实际端口）、这一版包含什么、建议重点看哪几处、**怎么造三种包**——

```bash
python3 -m backend.seed <path>.navelstar --sample    # 样例
python3 -m backend.seed <path>.navelstar             # 空包
python3 -m backend.seed <path>.navelstar --stress    # 压力（约 240 个时间点）
```

（ORCHESTRATION 里「两条 fixture 怎么切」的写法对本树已过期，见 design 8.5。）

**永远不自动合回 `main`。**
