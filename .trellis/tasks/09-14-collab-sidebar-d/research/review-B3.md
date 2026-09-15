# B3 评审

基线：`608fce6`，评审树 `/Volumes/YumePower/Projects/csd-review-b3`。只读评审；未改实现。

## 结论

**通过，问题 0 条。**

## 门槛核对

- `ChangeListPanel.tsx` 的 `adopt`、`discard`、`askAgain`、历史点（`rememberPoint` / `pointStillFits`）与热刷新逻辑未被改动；diff 仅替换文本卡画法、加入展示 props 与状态抬头。`frontend/src/agent/ChangeListPanel.tsx:27-35, 281-300, 652-770`。
- 写入口径测试 `ChangeListPanel.test.tsx:724` 起未改；本次新增测试位于 `:2401` 之后，采纳落盘语义的既有断言保持原样。
- 结构族仍由 `FieldRows` 绘制，只有文本族进入 `TextChange`；结构路径 `frontend/src/agent/ChangeListPanel.tsx:252-279, 286-300`，且无逐字/对照切换。
- 「在正文里看」仅在 `onScreen !== null` 时传入预览回调；不可预览节点测试明确断言按钮不存在。`frontend/src/agent/ChangeListPanel.tsx:652-770`、`ChangeListPanel.test.tsx:2505-2509`。点击按钮使用 `stop()` 后只调用 `actions.preview.toggle`，测试断言只递增一次且 `aria-pressed` 变化：`ChangeListPanel.test.tsx:2488-2502`。
- 手动布局选择保存在模块级 `chosenLayout`，组件重挂仍读取同一 `layoutKey`；`frontend/src/agent/changeText.tsx:41,219-224`，测试 `ChangeListPanel.test.tsx:2440-2458`。
- 卡片外框与限高框均为 `overflow: clip`：`ChangeListPanel.tsx:653`，`changeText.tsx:135-151`；全文 grep 未发现实现中的 `overflow-hidden` 或 `overflow: "hidden"`（注释仅说明为何不用 hidden）。

## 自己复现的变异

以下均在评审树临时改一处，测试后恢复；没有改评审树提交。

1. **CLAMP_SHOW_LINES 4→5**
   - 命令：备份 `frontend/src/diff.ts`，替换 `export const CLAMP_SHOW_LINES = 4;` 为 `5`，运行 `cd frontend && npx vitest run src/agent/ChangeListPanel.test.tsx`，再恢复文件。
   - 结果：红，`ChangeListPanel.test.tsx:2556` 断言失败，期望 `maxHeight="112px"`，变异后实际对应 5 行高度。83 passed / 1 failed。
   - 该失败直接命名“露 4 行”，不是共享计数噪声。

2. **长改动阈值错误（200→201）**
   - 命令：临时将 `frontend/src/diff.ts:251` 的 `LONG_CHANGED_CHARS = 200` 改为 `201`，运行同一 `ChangeListPanel.test.tsx`，再恢复。
   - 结果：红，`ChangeListPanel.test.tsx:2486` 附近的“200/201 字界线”测试失败；83 passed / 1 failed。该测试会把正好 200 字误判成长改动，故门槛被真正钉住。

3. **结构与溢出合同**
   - 命令：`grep -R -n 'overflow:.*hidden\\|overflow-hidden' frontend/src/agent/ChangeListPanel.tsx frontend/src/agent/changeText.tsx`。
   - 结果：无实现匹配；实现中的外框 `ChangeListPanel.tsx:653` 与限高框 `changeText.tsx:138-151` 都是 `overflow: clip`。D37 通过。

4. **不可预览条目错误出现“在正文里看”**
   - 现有测试：`ChangeListPanel.test.tsx:2505-2509` 对计划节点正文明确断言“展开全文”存在且“在正文里看”为 null。
   - 代码证据：`ChangeListPanel.tsx:743-747` 只在 `onScreen === null` 时传 `preview={null}`；`changeText.tsx:279-287` 只在 `preview !== null` 画按钮。
   - 结论：静态门槛与组件测试均成立；该分支具备可失败断言。

5. **手动切换不记忆**
   - 现有测试：`ChangeListPanel.test.tsx:2440-2458` 首次点击“对照”，清理后以同一 item id 重挂，仍断言 pressed 为“对照”。
   - 代码证据：`changeText.tsx:41,219-224` 的模块级 Map 写入和初始化读取同一 `layoutKey`。
   - 结论：若删除 Map 写入/读取，重挂断言会红；该行为被实际组件测试钉住。

## 定向测试

在评审树 `frontend/` 下运行：

`npm run typecheck && npx vitest run src/agent/ChangeListPanel.test.tsx src/diff.test.ts`

结果：typecheck 绿；测试 `114` 文件/`0` 失败（定向输出中的项目统计为 PASS 114 FAIL 0）。

## 复用与边界

- 文本 diff 继续复用正式 `frontend/src/diff.ts` 的 `diffChars`、`diffLayout`、`diffShape`、`foldUnchanged`、`markClass`、`CLAMP_SHOW_LINES` 与长改动常量；没有另写一套判据或颜色逻辑。`changeText.tsx:1-14`。
- 采纳、放弃、重出、历史点、热刷新仍由正式 `ChangeListPanel` 负责，`TextChange` 仅展示并通过显式 `TextPreview` 回调请求预览，未复制写入路径。
- 本评审按要求未驱动真浏览器；浏览器步骤需主代理先向用户确认。