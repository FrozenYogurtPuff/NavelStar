# B5 前端评审

- 基线：`collab-sidebar-d` `518d09d`（`518d09df1ea794d45b7284f12073748b35c6aca3`）。
- 评审树：`/Volumes/YumePower/Projects/csd-review-b5`；未在主检出运行前端命令。
- 结论：通过。

## 只读 import 边界

逐行检查了 `frontend/src/agent/ReadOnlyProposal.tsx` 与 `frontend/src/agent/CollabHistory.tsx` 的实际 import。未发现 `ChangeListPanel`、会话、撤回相关符号或模块；只读历史通过独立 `ReadOnlyProposal` 渲染提议，没有 live-chat machinery。测试自身的 import 审计位于 `frontend/src/agent/collab-history.test.tsx:657-675`，并覆盖两份文件。

`CollabTab` 的提交差异仅见于 `frontend/src/variants/VariantAWrite.tsx`：新增 `HistoryGroupBy` / `ThreadFilter` 类型导入、`historyGroupBy` 与 `historyFilter` 两份 state，以及将当前章、章顺序、排法和筛选回调传给 `CollabHistory`（`frontend/src/variants/VariantAWrite.tsx:72`、`:1535-1536`、`:1719-1725`）。未见其他 B5 逻辑混入。

## 变异证据

每次均先 grep 确认锚点唯一；临时改动后运行目标测试，恢复后用 `git diff --exit-code` 确认生产文件干净。

1. **只读 import Composer**
   - 锚点：`frontend/src/agent/ReadOnlyProposal.tsx:1`，替换次数 1。
   - 临时加入 `import { Composer } from "./CollabThread";`。
   - `npx vitest run src/agent/collab-history.test.tsx -t '不 import 任何会写的东西'` 红。
   - 红点：`frontend/src/agent/collab-history.test.tsx:671`，明确报告 `ReadOnlyProposal.tsx import 了 Composer`。
   - 恢复后 `ReadOnlyProposal.tsx` diff 干净。

2. **拿掉「已删除的章 / 认不出钉在哪」两组兜底**
   - 锚点：`frontend/src/agent/CollabHistory.tsx:558-577`，临时插入 `if (group.kind !== "chapter") return null;`，替换次数 1。
   - `npx vitest run src/agent/collab-history.test.tsx -t '按章'` 红。
   - 红点：`frontend/src/agent/collab-history.test.tsx:495`，期望四组但变异后缺少两组。
   - 对应测试还在 `frontend/src/agent/collab-history.test.tsx:291` 断言「已删除的章」组及其内容。
   - 恢复后 `CollabHistory.tsx` diff 干净。

3. **「当前」条目误进只读**
   - 锚点：`frontend/src/agent/CollabHistory.tsx:534-540`，将当前条目的 `onBackToLive()` 临时换成 `onOpen(...)`，替换次数 1。
   - `npx vitest run src/agent/collab-history.test.tsx -t '当前这一章那条'` 红。
   - 红点：`frontend/src/agent/collab-history.test.tsx:252`，只读 region 仍存在，且历史未收起。
   - 实际守卫位于 `frontend/src/agent/CollabHistory.tsx:536-540`，当前条目不会进入 `openId`。
   - 恢复后 `CollabHistory.tsx` diff 干净。

## 问题

0 条。

REVIEW-DONE B5 结论=通过 问题 0 条。
