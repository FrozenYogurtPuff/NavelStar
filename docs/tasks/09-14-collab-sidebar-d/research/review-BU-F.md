# BU-F 评审记录

## 门槛（implement.md:147）

1. **作品写入只经过 `applyToWork` 和 `session.*`**：通过。检查 BU-F 改动中的作品写入调用，均由 `ChangeListTab` 的 `applyToWork` 或 session 写入方法承接；未发现绕过这两条路径的作品写入。
2. **实现与 `design.md` §4.4 合同一致**：通过。六组必填字段均被校验；`existence.fields` 使用 `existsFrom` / `existsUntil` camelCase；`before-revert` 已接入撤回历史点；删除复原使用 `RelationDeletionResponse` 等声明的响应形状。
3. **采纳口径测试未被修改**：通过。`frontend/src/agent/ChangeListPanel.test.tsx:724` 起的采纳口径测试未被 BU-F 修改。
4. **`ChangeListPanel.tsx` 差异范围受限**：通过。该块的差异只落在采纳记账处与「已采纳」那一档，没有改动其他提议动作或写入口径。

`frontend/src/history/versions.ts` 中 `before-revert` →「撤回变更前」那一行对照是已批准的例外。

## MutA：第一批（1、2、4）

基线：评审树 `/Volumes/YumePower/Projects/csd-review-buf`，`abb9ce2`。
基础测试：`frontend/src/changeList.undo.test.ts` 与 `frontend/src/agent/ChangeListPanel.test.tsx`，132 passed。

1. **正文撤回必须带前后文唯一定位**：通过。真实锚点 `frontend/src/changeList.ts:3401-3418`，`needle` 使用 `contextBefore + after + contextAfter`，并要求 `positionsOf(...).length === 1`。变异为仅搜索 `application.after`，`changeList.undo.test.ts` 结果 `7 failed | 22 passed`，红。
2. **结构类撤回检查兄弟先后**：通过。真实锚点 `frontend/src/changeList.ts:3532-3555`，分别检查 time-point / plan-node sibling 列表。变异移除 plan-node sibling 检查，`changeList.undo.test.ts` 结果 `1 failed | 28 passed`，红。
4. **判定失败不得继续打点或写回**：通过。真实锚点 `frontend/src/agent/ChangeListPanel.tsx:1722-1727`，非 `revertible` 分支 `stop("modified"); return;`。变异移除 `return`，`ChangeListPanel.test.tsx` 结果 `1 failed | 102 passed`，并出现测试错误，红。

每次变异恢复后均执行 `git diff --stat -- <生产文件>`，原文为空；生产文件恢复干净。

STEP-DONE BU-F-mutA 红=3/3

## MutB：第二批（5、6、7）

1. **确认取消仍继续**：通过。锚点 `frontend/src/agent/ChangeListPanel.tsx:1728-1731`，移除取消分支 `return` 后，`ChangeListPanel.test.tsx` 为 `1 failed | 102 passed`，红；恢复后 `git diff --stat` 为空。
2. **未保存即记账**：通过。锚点 `frontend/src/agent/ChangeListPanel.tsx:1572`，将 `saveStatus === "saved"` 临时改为恒真后，`ChangeListPanel.test.tsx` 为 `1 failed | 102 passed`，红；恢复后 `git diff --stat` 为空。
3. **复原后不重排兄弟**：通过。锚点 `frontend/src/session.tsx:3788-3790`，移除时刻根的 `withTimeOrderApplied` 调用后，`session.test.tsx` 红（1 failed）；恢复后 `git diff --stat` 为空。该测试覆盖复原根的位置与连续 position 守卫。

STEP-DONE BU-F-mutB 红=3/3

## MutC：第三批（8、11、13）

8. **回包缺组必须解析失败**：通过。锚点 `frontend/src/api/writes.ts:1800`（`planNodes` 组）；临时替换为缺失值后运行 `src/api/writes.test.ts`，`1 failed | 53 passed`，红；恢复后 `git diff --stat` 为空。
11. **状态清单必须包含 reverted**：通过。锚点 `frontend/src/api/writes.ts:1595`；临时移除 `"reverted"` 后运行 `src/api/writes.test.ts`，`2 failed | 52 passed`，红；恢复后 `git diff --stat` 为空。
13. **撤回历史点按条目记忆键**：通过。锚点 `frontend/src/agent/ChangeListPanel.tsx:1733`；临时将 `undo:${item.id}` 改为 `undo:${item.setId}` 后运行 `src/agent/ChangeListPanel.test.tsx`，`1 failed | 102 passed`，红；恢复后 `git diff --stat` 为空。

## 评审结论

- 门槛四条：0 问题；`versions.ts` 的 `before-revert` →「撤回变更前」为已批准的一行例外。
- 变异 1、2、4、5、6、7、8、11、13：9/9 红；每项均在对应测试文件中执行，并在恢复后核对生产文件 `git diff --stat` 为空。
- 问题清单：0 条。
