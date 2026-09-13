# 补 `test-setup.ts` 的 `/time-nodes/` 删除分支 · 任务书

```
worktree/分支  wtw-fe-timenode-stub    base  wire-the-writes    agent  claude    评审  pi
```

这条线**很小**（约 20 行桩 + 改四条断言），但它修的是一个**红不可达**的问题——
四条测试今天绿，绿的原因和它们问的事情无关。先读
`.trellis/spec/guides/can-this-check-fail.md`：**绿只有在红可达时才是信息。**

## 开工前

1. `python3 ./.trellis/scripts/task.py start 08-25-wire-the-writes`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：`name=froyo` / `initialized_at=<ISO8601>`
3. `cd frontend && npm ci`
4. 读决策原文：`.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/coordinator-decisions.md` 的 **B6 段（决策 #21）**

## 问题

| 事实 | 位置 |
| --- | --- |
| 删时刻走 `sendDeletion(path, true)`，要对账 `deleted`（DELETE 另回 `cleared`） | `frontend/src/api/writes.ts:644`、`:47` |
| 没有 `deleted` 就判 `invalid_response`，措辞「删除响应里没有…」 | `writes.ts:288-298` |
| 默认桩的 `deletionBody` 只有 concepts / relations / plan-nodes / text-refs 四条分支 | `frontend/src/test-setup.ts:42-108` |
| 没匹配上就 `return null`，DELETE 于是只回 `{revision}` | `test-setup.ts:124` |

后果实测（波 4 的 worker 用探针跑出来的）：`writeError` =「时间轴「南市火后」没能从包里删掉…
删除响应里没有 revision 与 deleted」，节点被回滚放回屏幕，`saveStatus=error`。

**为什么今天还是绿的**：`TimelineWorkbench.test.tsx` 那四处删除（`:174/:190/:434/:444`）的断言是**同步的**，
回滚落在断言之后。正是那个文件开头自己警告过的间歇性失败。

## 做什么

- [ ] 在 `deletionBody` 里照 **`plan-nodes` 那条分支的形状**补 `/time-nodes/`：
      `deleted` 取子树 id，`cleared` 按种子算 `writes.ts:47` 列的那四样——
      计划节点 / 对应正文 / 钉在该时刻的章 / 卡片快照。
- [ ] **`cleared` 不能瞎填**。`writes.ts:47` 说服务端的计数是拿来和 `timePointUsage` 同步算出的那份对账的，
      桩给的数要和种子真实内容一致，否则你只是把一种失败换成另一种。
- [ ] **把那四处删除的断言改成能看见回滚**。补了桩但断言仍然是同步的，就还是「怎么改都绿」——
      这条比补桩本身更重要。
- [ ] 现有那几段解释边界的长注释（「级联按种子算，看不见测试当场造出来的东西」那一整段）**一句都不许丢**,
      并按同样的口径给新分支补一句它自己的边界说明。

## 只准动

```
frontend/src/test-setup.ts
frontend/src/variants/TimelineWorkbench.test.tsx
```

**`frontend/src/api/writes.ts` 一行都不许改。** 桩回错了是桩的问题,不是通路的问题——
如果你觉得非改通路不可,**先 `orca orchestration ask` 问我**,不要自己改口径。

## 能证伪的测试（交付必须带实测结果）

| 变异 | 必须变红的测试 |
| --- | --- |
| 新分支的 `deleted` 只回它自己一条（不含子树） | 删时刻那条,措辞应出现 cascade_mismatch |
| 新分支整条删掉(回到 `return null`) | 那四条删除测试 |
| `cleared` 填成固定的 0 | 对账那条 |

**第二条是本线的验收核心**：如果把新分支删掉、四条测试仍然全绿,说明你没有把断言改成能看见回滚,
这条线就白做了——那正是它现在的状态。

## 你不做的事

- **不要合并、不要推 `main`。** 做完提交到自己这条子分支。
- **禁止执行** `orca orchestration run-create` / `run-use` / `run-current`——`run-use` 会静默顶掉
  协调端的 Run 绑定且没有任何提示。
- **有问题走 `orca orchestration ask` 阻塞提问**,不要写进文件然后停下,也不要「先按自己的想法做着回头再说」。

## 与你无关的报错：抄一句报上去,别动手

终端上会冒出与你的任务无关的报错——MCP 连不上、配额打满、要你重启进程、建议跑某个 `doctor`。
判据一句话：**这条报错是不是你被派来做的那件事？** 不是的话**抄一句原文报上来,接着干自己的活**。
不要 kill 进程、不要跑修复命令、不要重启任何东西。**抄原文,别转述。**

## 交付

- 验证命令：`cd frontend && npm run verify`
- **上浮只传路径 / 状态 / 决策 / blocker,10 行以内。** 不要贴代码、diff、终端日志、测试输出。
- `worker_done` 发不出去**不要反复重试**：把结论写进终端,**第一行写提交 hash**,一句话说清,然后停下。
