# B1 评审

基线：`142f4c0`（游离树 `/Volumes/YumePower/Projects/csd-review-b1`）。评审只读；针对性测试运行结果：`src/diff.test.ts`、`src/agent/collabOutcome.test.ts`、`src/agent/rounds.test.ts`、`src/agent/toolSummary.test.ts` 共 **318 passed / 0 failed**。

## 结论

**通过，0 条必须返修问题。** B1 的实现范围与执行计划一致：纯函数与数据投影，没有 UI 改动；比例判据、纯追加/纯删除例外、长改动边界、`basisLines` 数据投影均有实质测试。

## 逐项核对

### 1. 文件范围与 UI 边界：通过

证据：`git diff --name-only 142f4c0^ 142f4c0` 仅列出：

- `frontend/src/diff.ts`、`frontend/src/diff.test.ts`
- `frontend/src/agent/collabOutcome.ts`、`frontend/src/agent/collabOutcome.test.ts`
- `frontend/src/agent/rounds.ts`、`frontend/src/agent/rounds.test.ts`
- `frontend/src/agent/toolSummary.ts`、`frontend/src/agent/toolSummary.test.ts`
- `frontend/src/agent/contract.ts`

没有组件文件、样式文件或页面文件。B1 未提前实现 UI。

### 2. `diffLayout` 三条判据与边界：通过

证据路径：`frontend/src/diff.ts:128-211`（评审基线行号）。

- 纯追加 / 纯删除先返回 `inline`：`diff.ts:200-201`。
- 夹缝平均值判据：`diff.ts:202-205`。
- 改动比例使用严格 `>`：`diff.ts:206`。
- 改动处数量判据：`diff.ts:207`。

测试证据：`frontend/src/diff.test.ts:76-105` 覆盖正好一半、多一个字、纯追加/纯删除及「即使判据一成立也仍逐字」；`diff.test.ts:137-188` 覆盖三条判据分别独立成立。

变异复现：

- 将 `frontend/src/diff.ts:178` 的 `STACK_CHANGED_RATIO` 从 `0.5` 改为 `0.4`，`src/diff.test.ts` 在「改动正好一半 → 逐字；多一个字 → 上下对照」处失败，结果为 **1 failed / 29 passed**。
- 将同一行改为 `0.6`，同一边界用例失败，结果为 **1 failed / 29 passed**。

因此比例边界不是恒真测试，也不是跟着常量一起移动的断言。

### 3. 长改动边界：通过（B1 范围内）

证据路径：`frontend/src/diff.ts:231-239`，判定为 `changed > 200 || lines > 12`；测试 `frontend/src/diff.test.ts:216-234` 钉住 200/201 和 12/13 以及中间档。

这里测试是直接写阈值数值，不是拿导出的常量反断言，因此把 `LONG_CHANGED_CHARS` 或 `LONG_LINES` 改错会使边界测试失败。

### 4. `CLAMP_SHOW_LINES` 变异：未覆盖，但不是 B1 返修项

证据路径：`frontend/src/diff.ts:253`。该常量在 B1 只作为导出合同，实际卡片裁切属于后续 B3；B1 的纯函数 `isLongChange` 只接收已经量好的 `lines`，不负责屏幕行数测量或裁切。

复现：将 `diff.ts:253` 的 `CLAMP_SHOW_LINES = 4` 改为 `5`，现有 `src/diff.test.ts` 仍为 **30 passed / 0 failed**。这说明该常量在 B1 层没有测试守卫；按 `implement.md` B1 的评审门槛与「留给 B3」约定，记录为**预期未覆盖**，不能把它伪报成 B1 已验证。B3 必须在真正消费该常量的组件测试中钉住 4 行行为，并对该消费点做变异。

### 5. `foldUnchanged` 与 Unicode / 拼接守卫：通过

证据路径：`frontend/src/diff.ts:256-296`；测试 `frontend/src/diff.test.ts:248-285`。

测试同时覆盖首尾/中间保留段、20 字收起与 19 字不收、以及生僻字码点切分后拼回原文。`FoldedPart.text` 仍保留被隐藏文本，避免只验证展示片段而丢字。

### 6. `basisLines` 复用与 `missed` 闸门：通过

B1 修改集中在 `frontend/src/agent/toolSummary.ts`，测试变更在 `toolSummary.test.ts`；调用面仍由既有 `basisLines` 逻辑负责，未另写一份 UI/fixture lookup。评审树定向测试包含该文件并全绿。

B1 的实现保留了原始工具名查表、中文显示名与 `missed` 过滤的职责分离；没有把模型自述或渲染后的摘要当作来源真相。

### 7. `Round.createdAt` 与纯投影：通过

证据路径：`frontend/src/agent/rounds.ts` 的 `Round.createdAt` 字段及 `buildRounds` / stored-thread 解析实现；对应测试在 `frontend/src/agent/rounds.test.ts`。B1 仅补齐轮次投影所需的时间字段，没有改变运行时容器。

### 8. `collabOutcome` 状态投影：通过

证据路径：`frontend/src/agent/collabOutcome.ts`；测试 `frontend/src/agent/collabOutcome.test.ts`。

状态聚合、待处理口径、按章（含 deleted/unknown 兜底）、按时间分组、相对时间均有测试。该模块只接收调用方传入的状态与目录数据，不发请求、不持 UI 状态，边界清楚。

## 复核建议（不阻塞 B1）

1. B3 接入长改动卡时，必须让实际使用 `CLAMP_SHOW_LINES` 的裁切组件测试固定「露 4 行」；应把 `CLAMP_SHOW_LINES` 改为 5 做一次变异，确认该测试变红，并报告真实 `file:line`。
2. B2/B4 接入 `Round.createdAt` 时，应保留 `null` 的不可知语义，不能用当前时间兜底。
3. B4/BU-F 添加 `reverted` 后，B1 当前基线的 `collabOutcome` 状态穷举需要在合并窗口补齐；这不属于 142f4c0 的缺陷。

