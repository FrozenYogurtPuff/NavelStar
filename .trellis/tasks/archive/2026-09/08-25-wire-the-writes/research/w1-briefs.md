# 波 1 · 三份任务书（备好，等前置解除即可派）

派工命令与坑见 `ORCHESTRATION.md` 的 `# Coordinator 怎么做` 第 4 节。三条提醒写在这里免得临场忘：

- **`worker-start` 第一步预期报 `state=failed / stage=dispatch_input`，那不是失败**——worktree 与终端已建好。复位 task → `dispatch --return-preamble` 取前导 → 自己 `terminal send`。**建 agent 和建通道是两件事，缺了这步 worker 报不出来。**
- **每个 worker 单独取前导，取完核对 TASK block 是它那份**，不许复用改 ID。
- **任务书正文先写进带引号的 heredoc 文件，再 `--text "$(cat 文件)"`**——下面每份都有反引号，双引号内联会被 shell 当命令执行掉。

三条线**文件零重叠**，可同时派。派完各自更新卡片。

---

## FE-a · 收编写入链

```
worktree/分支  wtw-fe-w1-write-queue      base  wire-the-writes      agent  claude   评审  pi
```

### 开工前

1. `python3 ./.trellis/scripts/task.py start 08-25-wire-the-writes`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有），两行：`name=froyo` / `initialized_at=<ISO8601>`
3. `cd frontend && npm ci`
4. **先读两样**：`.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/write-path-contract.md`（写入通路规格，权威），以及 `cards-into-the-package` 已经落地的 `frontend/src/api/writeQueue.ts`

### 做什么

链已经由 `citp-fe-cards` 建好并合入 `main`（`frontend/src/api/writeQueue.ts`，459 行，配 514 行测试）。**2026-08-28 核过，它与规格一致**，而且这几件**已经做完了，不要重做**：

| 已完成 | 在哪 |
| --- | --- |
| `register` / `write` / `patch` / `flush` / `retry` / `commit` 全部签名 | `writeQueue.ts:93-124` |
| 失败措辞在一处组装，六种 `kind` 的中文对照 | `writeQueue.ts:136-175` |
| `failureMode: "keep"` **三条规矩全实现且有测试**：`write`+`keep` 抛错、keep 槽不参与别人的回滚、`retry()` | `writeQueue.ts:220-310`、`writeQueue.test.ts:242-330` |
| `test-setup.ts` 默认写入桩（含删除类响应的 `deleted`） | `test-setup.ts` |
| 卡片那一片已接上链 | `session.tsx:891-1140` |

**所以这条线只剩四件：**

- [ ] **把资料从它的私有机制（`session.tsx:1179-1299`：`materialChainRef` / `materialEpochRef` / `confirmedMaterialsRef` / `writeMaterials` / `pendingMaterialPatchesRef`）搬到链上。** citp 在 `session.tsx:888` 留了注释指明这段归本波收编
- [ ] 搬家时那套注释（为什么串行、为什么 epoch、为什么已确认快照不是 per-change）**一句都不许丢**——它们解释的是踩过的坑
- [ ] `Session` 暴露 `saveStatus`，`VariantA.tsx:145` 那颗**仍然写死的**绿点接上去（三档，**没有 `conflict`**）
- [ ] 已确认状态为后面三波留好槽：`chapterTexts` / `beatsByChapter` / `nodes` / `timeNodes` / `chapterTimePoints`。**只注册槽，不接任何变更函数**——那是波 2/3/4 的活

### 只准动

```
frontend/src/api/writeQueue.ts
frontend/src/api/writeQueue.test.ts
frontend/src/session.tsx
frontend/src/variants/VariantA.tsx
frontend/src/test-setup.ts
```

**`frontend/src/materials.test.tsx` 一行都不许改**——它是这次搬家没有改变行为的唯一凭证。

### 验收

资料行为与本轮之前完全一致（`materials.test.tsx` 未改仍全绿）；顶栏三档能被测试驱动出来；`session.tsx` 里**只剩一份**写入机制。

### 能证伪的测试

链自己那几条已经有了，**不要重写**。你这条线要新加的是：把资料的 `confirm` 改成无条件跑 → `materials.test.tsx` 必须红；把 `saveStatus` 写死成 `"saved"` → 顶栏测试必须红。

先读 `.trellis/spec/guides/can-this-check-fail.md`：**绿只有在红可达时才是信息**。搬家类改动最容易写出「怎么改都绿」的测试。

### 回看点

这条线的价值是**把两份机制收成一份**。如果最后资料和卡片各自还留着一套，这一波就白做了。

---

## FE-b · 写入路由

```
worktree/分支  wtw-fe-w1-write-routes     base  wire-the-writes      agent  claude   评审  pi
```

### 开工前

同 FE-a 的 1–3。另读 `.trellis/tasks/archive/2026-08/08-23-backend-backfill/research/write-api-contract.md`（写入契约）与本任务的 `design.md` 5.2 / 5.3。

### 做什么

- [ ] 三片的客户端函数补齐：
      正文与节拍 `saveChapterText` / `createBeat` / `patchBeat`（`putBeatRanges` 由 BE 线交付端点后，在波 2 补）
      计划树 `createPlanNode` / `patchPlanNode` / `deletePlanNode` / `reorderPlanNodes` / `createTextRef` / `patchTextRef` / `deleteTextRef`
      时间轴 `createTimeNode` / `patchTimeNode` / `relocateTimeNode` / `dissolveTimeNode` / `deleteTimeNode`
- [ ] 请求体类型走 **`writes.ts` 里已有的 `Body<O>` 辅助类型**（citp 已建，`writes.ts:191-195`），**不手写、也不另起一个**
- [ ] 删掉 `writes.ts:24-25`「材料路由还不在生成的 schema 里」那段注释——**已经过期**（2026-08-28 核过，那段还在，而四片写路由早就在 `schema.ts` 里了）
- [ ] 删除类响应**复用已有的 `DeletionResult` 与 `sendDeletion`**（`writes.ts:214-240`），不要另造一套。时间轴的 `DELETE` 还多一个 `cleared`，**扩它，不要 fork**
- [ ] 顺手把**资料那三个函数**也改成用 `Body<O>` 取型——它们是唯一还手写着类型的，正是上面那段过期注释的遗留
- [ ] 把 `design.md` 5.3 那张「建了但不接」的表**逐条抄进 `writes.ts` 的文件注释**

### 只准动

```
frontend/src/api/writes.ts
frontend/src/api/contract.ts
frontend/src/api/writes.test.ts
```

### 验收

后端把任一写入模型改一个字段，`npm run typecheck` **当场红**。

### 回看点

**不要给没有前端调用点的端点造函数**：删节拍、重排节拍、故事线增删、`PATCH /work`、`delete-impact` —— 界面里都没有入口（已 grep 全 `frontend/src`）。没有调用点的客户端函数是没人测的死代码。沿用 `writes.ts` 对 `PUT /materials/order` 的既有处理方式。

---

## BE · 批量节拍范围

```
worktree/分支  wtw-be-w1-beat-ranges      base  wire-the-writes      agent  pi       评审  claude
```

### 开工前

同 FE-a 的 1–2。另装后端依赖：`python3 -m pip install -r backend/requirements.txt`。
先读 `.trellis/spec/backend/database-guidelines.md` 与 `error-handling.md`。

### 做什么

- [ ] 加 `PUT /chapters/{chapter_id}/beat-ranges`，body `{ranges: [{beatId, range|null}, …]}`
- [ ] **整组在一个事务里落库**，不重叠校验在**整组落定之后**跑，不是逐条跑——逐条跑等于把本端点要消灭的中间状态又请了回来
- [ ] **不加 migration**（`cards-into-the-package` 占了 2 号；本端点是纯加法，不动 schema）
- [ ] 重放幂等；少给 / 混进别章的 `beatId` / 塞重复 id，三种各自被 422 挡掉，且失败后范围不动
- [ ] 错误与日志里**不得出现正文片段**（`08-14-first-version-scope/prd.md:300`）——这条本线最容易违反
- [ ] `cd frontend && npm run api:generate` 并提交生成的 `frontend/src/api/schema.ts`

### 只准动

```
backend/**
frontend/src/api/schema.ts        （只准是 npm run api:generate 的产物，不许手改）
```

### 验收

一次把「A 右移、B 右移」整组发过去成功；而拆成两次逐条发，必然有一种顺序被旧的不重叠校验判 422 —— 新端点两种情况都对。

### 能证伪的测试

把「整组落定后再校验」改回「逐条校验」→ 对应测试必须红。

---

## 三份都要交代的公共部分

### 发消息看着成功、对方却毫无反应

`orca terminal send` **漏了 `--enter` 时会返回 `ok: true`**，但那段字只是停在对方的输入行里，
从来没提交。返回值说的是「送到了终端」，不是「对方收到了」。

对方长时间没反应时，**先 `orca terminal read --terminal <handle>` 看它的输入行**，
再补一次 `terminal send --terminal <handle> --enter`。不要直接重发整段——那会变成两条。

### 与你无关的报错：抄一句报上去，别动手（**必写进每一份任务书**）

终端上会冒出各种与你的任务无关的报错——MCP 连不上、配额打满、后台工具要你重启进程、
建议你跑某个 `doctor` 命令。

**判据一句话：这条报错是不是你被派来做的那件事？**

不是的话：**抄一句原文报上来，接着干自己的活。**

- **不要** kill 进程、跑修复命令、重启任何东西——那是在别人的机器上做事，不归你定
- **不要**因为它而停下自己的任务
- **抄原文，别转述。** 2026-08-28 我把一条读了一半的报错转述给 CONTROL，
  点名的 PID 抄错了、还把两条不同的报错并成了一条，害得上面差点按错误的描述去动机器

评审者尤其要记住：**去修环境和去改代码是同一类越界——你一动手，被评的东西就没人评了。**

### `worker_done` 发不出去时怎么办（**必写进每一份任务书**）

`orca orchestration send` 有一类失败很常见：`--text` / `--body` 用双引号内联时，
**反引号里的东西会被 shell 当命令执行**，命令名或参数写错也是同一个症状。

正确写法是把正文先写进带引号的 heredoc 文件，再 `--body "$(cat 文件)"`。

**如果重试两次还是发不出去，就停下，不要反复重试。** 改成：

1. 把结论写进终端，**第一行写提交 hash**
2. 一句话说清做完了什么、有没有留下问题
3. 然后停在那里

协调者会通过巡检分支看到你的交付。**反复重试只会让你看起来还在干活。**


- **只准动上面列的文件。** 同波文件不重叠是并行安全的唯一保证
- **禁止执行** `orca orchestration run-create` / `run-use` / `run-current` —— `run-use` 会静默顶掉协调端的 Run 绑定，且没有任何提示
- **有问题走 `orca orchestration ask` 阻塞提问**，不要写进文件然后停下，也不要「先按自己的想法做着回头再说」
- **上浮只传路径 / 状态 / 决策 / blocker，10 行以内。** 不要贴 PRD / design 正文或摘要、代码、diff、评审清单、终端日志、测试输出
- **验证命令**
  - 前端：`cd frontend && npm run verify`（= `api:check && typecheck && test:run && build`）
  - 后端：`ruff check backend && mypy backend && python3 -m pytest backend/tests`
- **做完提交到自己这条子分支**，不要合并、不要推 `main`
- 心跳 20 分钟一次
