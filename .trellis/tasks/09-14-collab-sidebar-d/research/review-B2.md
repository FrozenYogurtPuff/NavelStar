# B2 评审

基线：`47f6e6b`；评审树：`/Volumes/YumePower/Projects/csd-review-b2`。评审只读，评审树已移除。

## 结论

**需返修，问题 1 条。**

## 逐项核查

### 1. B2 定向测试

- **通过。** 在评审树 `frontend/` 内执行：
  `npm run test:run -- src/agent/CollabRound.test.tsx src/agent/CollabThread.test.tsx src/agent/margin-panel.test.tsx src/agent/modelHotRefresh.test.tsx`
- 结果：4 个测试文件、111 个测试全绿。
- 备注：第一次从仓库根目录用 `npm exec vitest` 会绕过前端 Vitest 配置并报 `document is not defined`；该次不是有效测试。按项目脚本在 `frontend/` 重跑后才是有效结果。

### 2. runtime / probe / pendingAsk / send / Composer 边界

- **通过。** `frontend/src/agent/CollabThread.tsx:11-15,302-332,437-441,476-595,704-727` 仍持有 `AssistantRuntimeProvider`、`probeModel`、`pendingAsk`、`send`、Composer 及写入落定守卫；B2 主要删除旧展示块并在 `:727-756` 调用 `CollabRound`。
- `git diff 142f4c0..47f6e6b -- frontend/src/agent/CollabThread.tsx` 显示展示层大幅替换，但上述运行时链路没有被移入新展示组件；新组件只接 `renderProposedItem` / `onRetry` 等展示回调。

### 3. 活对话节点与时间空值

- **通过。** `frontend/src/agent/CollabThread.tsx:704` 保留 `data-testid="collab-thread"`，符合 `modelHotRefresh.test.tsx` 的节点身份守卫。
- **通过。** `frontend/src/agent/CollabRound.tsx:135` 对 `round.createdAt === null` 返回 `null`，没有用当前时间兜底；非空时才调用 `relativeTime`。

### 4. 失败挂最后一轮、重试走 send

- **通过。** `frontend/src/agent/CollabThread.tsx:649-667` 将非停用失败投影为 `roundFailure`；`:727-748` 只给最后一轮传入失败与重试回调；`:737-742` 的重试调用 `send(round.question)`。无轮次时保留 `FailureNote`（`:752-756`）。测试覆盖 `frontend/src/agent/CollabRound.test.tsx:296-339`，并在 `CollabThread.test.tsx` 覆盖失败回归。

### 5. 旧测试改动 / 删除逐条核查

- **通过。** `frontend/src/agent/CollabThread.test.tsx:744-1050` 将原来的轮次展示断言改为「回复 / 过程」页签、过程步顺序、工具摘要和 markdown；`:1047-1050` 明确记录整轮收起测试因 D10 被作者确认移除，导航条接替定位职责。
- `frontend/src/agent/CollabThread.test.tsx:1052-1140` 将「根据」断言改为「参考了」并覆盖无来源时整排消失；`frontend/src/agent/margin-panel.test.tsx` 的相关用例也改为先切过程页签。
- **未发现**将 B2 已废弃行为继续当成活跃产品合同的旧断言；D10、D11、D12、D13、D14、D15 均有对应新测试或注释说明。

### 6. 变异：`missed` 闸门

- **需返修。** `frontend/src/agent/CollabRound.tsx:608` 仍按 `tool.missed` 隐藏「参考了」之外的摘要，但 B2 测试没有证明该闸门本身会失败。
- 实际变异：在评审树临时将 `frontend/src/agent/toolSummary.ts:523` 的 `if (tool.missed) return;` 改为 `if (false) return;`，执行 `cd frontend && npm run test:run -- src/agent/CollabRound.test.tsx`，结果仍为 24 个测试全绿；随后已恢复文件，未留评审树改动。
- 这说明 B2 现有测试没有直接钉住「只读失败 / missed 的工具不进入参考了」这一行为。建议新增一条 `CollabRound.test.tsx`：提供唯一一个 `missed: true` 的工具，断言不出现「参考了」及其来源标签；再做成对检查，避免测试仅由其它工具或空状态偶然通过。

### 7. 变异：提议混入「参考了」

- **建议补变异后再放行。** 静态实现上 `basisSources` 只接收 `round.tools`，而 `proposedItemId` 仅在回复段 `frontend/src/agent/CollabRound.tsx:369-376` 渲染提议卡；未见把提议 id 直接作为来源的代码。但本轮没有把该路径做成可复核的删除 / 插入变异，故不能把它报告为已证伪。

### 8. 变异：过程页签相邻思考不并

- **通过。** 在评审树临时把 `processSteps(round.segments)` 改为 `processSteps([...round.segments].reverse())`，执行 `cd frontend && npm run test:run -- src/agent/CollabRound.test.tsx`，1 个测试失败（`CollabRound.test.tsx:150-151` 的步骤内容顺序断言），其余 23 个通过；随后已恢复。
- 正常实现位于 `frontend/src/agent/CollabRound.tsx:101-105` 的 `processSteps` 调用，过程顺序守卫由 `CollabRound.test.tsx:132-171` 覆盖。

### 9. 变异：失败不挂最后一轮 / 重试不走 send

- **未完成独立变异。** 代码路径证据支持当前实现：失败绑定见 `frontend/src/agent/CollabThread.tsx:727-756`，重试闭包见 `:737-742`。但按用户要求的变异复现尚未形成可报告的红测，不能把这两项写成“已证伪”。建议 B2 返修时补一轮针对性 mutation：把失败传给第一轮或把重试改成 `runtime.thread.append`，必须分别得到红测。

### 10. 复用与重复实现

- **通过（当前范围）。** `CollabRound.tsx:1-10,126-136,231-254,356-376` 复用正式的 `basisSources`、`relativeTime` 与 `Markdown` / 工具摘要链；没有复制原型 fixture 的来源查表或工具中文名映射。提议卡仍通过 `renderProposedItem` 交回正式 `ChangeListTab`，没有在 B2 新写一套采纳逻辑。

## 评审建议

先补 `missed` 的直接回归测试，并完成失败绑定 / 重试路径的独立红变异，再重新评审。其余已核项目目前可接受。

## 复审 B2-r1（0541348）

结论：**通过**。

- **missed 闸门已在组件层成对钉住。** `CollabRound.test.tsx:251-290` 的「参考了」测试同时渲染同一工具的 `missed: true/false` 两种输入，并断言前者不进入来源、后者进入；`CollabRound.test.tsx:201-210` 另断言「没找到」只挂在 missed 步骤。该门槛不再只有 `toolSummary` 纯函数层覆盖。
- **提议混进「参考了」的变异会红。** 变异日志 `scratchpad/mut-b2r1-proposal-in-sources.log`（若以聚合日志记录，则 `mut-b2r1.log` 对应 proposal-in-sources 段）显示变异测试失败；对应组件断言位于 `CollabThread.test.tsx:1148-1172`，并由 `CollabRound.test.tsx:251-268` 的来源投影断言共同覆盖。
- **失败挂第一轮的变异会红。** `CollabThread.test.tsx:1245-1265` 明确要求失败落在最后一轮；`scratchpad/mut-b2r1-failure-on-first-round.log` 记录该变异退出码 1，1 项测试失败。
- **重试改成 `runtime.thread.append` 的变异会红。** `CollabThread.test.tsx:1270-1304` 断言重试先等待写入落定并通过同一 `send` 路径新起一轮；`scratchpad/mut-b2r1-retry-append.log` 记录该变异退出码 1，1 项测试失败。
- **基线回归。** 在 `/Volumes/YumePower/Projects/csd-review-b2r1/frontend` 执行 `npm exec vitest run src/agent/CollabRound.test.tsx src/agent/CollabThread.test.tsx`，结果 `PASS (89) FAIL (0)`。
