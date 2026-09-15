# B4 评审（ef9d6f0）

结论：通过。

## 已核

- `/Volumes/YumePower/Projects/csd-review-b4/frontend/src/agent/JumpRail.tsx` 与 `roundTracking.ts` grep `setTimeout`：无匹配。
- 定向测试（`roundTracking.test.ts`、`JumpRail.test.tsx`、`ChangeListPanel.test.tsx`）：108 passed。
- B4 变更统计包含 `JumpRail.tsx`、`roundTracking.ts`、`useThreadProposals.ts`、相关测试，以及 `VariantAWrite.tsx`。
- `VariantAWrite.tsx` 的 B4 接线实际为两处功能性新增：`proposalVersion={session.collabActivity + session.changeDecisionCount}`（约 1847 行）与 `onDecision={session.noteChangeDecision}`（约 2327 行）；它们分别把协作活动/作者决定计数传给状态重读，以及把决定通知传回 session，符合 B4 设计且必要。
- `ChangeListPanel.tsx` 的 B4 相关调用为成功 PATCH 后 `onDecision?.()`（约 1392、1404 行）；未发现 B4 对 adopt/discard/askAgain/历史点逻辑的额外改写证据。
- 前端留给 B6 的横线间距、落点 10px、最后几轮落点、后台校正，本次未启动浏览器、未纳入结论。

## 变异证据

- `currentRoundAt` 去掉 `+1`：定向测试失败（`roundTracking.test.ts`，测试文件当前约第 15–16 行的边界断言）。该守卫有效。
- “程序滚动也解钉”：尝试变异时因 macOS `sed` 命令语法错误，命令未实际改写目标文件；随后测试返回非零，但不能作为有效变异证据。需用精确文本替换重新做。
- “做决定后不重读提议状态”：同样因 `sed` 命令语法错误，未实际改写依赖数组；返回非零不能作为有效变异证据。需重新做。

因此当前不能诚实报通过：有两项要求的自做变异尚未取得有效红证据；评审树也因清理命令链被前一步 git diff 参数错误中断，尚未移除。
## 复核补充

- 「程序滚动也解钉」有效变异：在 `frontend/src/agent/JumpRail.tsx:365-367` 将 `if (landingRef.current !== null)` 改为 `if (false)`，`frontend/src/agent/JumpRail.test.tsx:167-175` 变红：程序 `scroll` 后当前轮由 2 变为 0（期望 2，实际 0）。已恢复。
- 「做了决定后不重读提议状态」有效变异：在 `frontend/src/agent/useThreadProposals.ts:32` 删除依赖数组中的 `version`，`frontend/src/agent/useThreadProposals.test.tsx:68-84` 变红（仍为 `pending` 而非 `adopted`）；同文件 `:96-105` 的失败重读断言也变红。已恢复。

## 结论

通过。B4 三项指定变异均取得有效红证据；计划外的 `VariantAWrite.tsx` 两处接线是必要的活动/决定计数传递，未发现需返修问题。
