# Live mode 重开回归复验（2026-09-21）

> **2026-09-23 接管（前端）**：这份是 Codex 的在途记录，原样留档。其中「首次加载就把历史 pending 整批入队」那一支已撤（CONTROL 09-23 第 5 条），测试桩按 `threadId` 过滤已改回；文中「全绿」的数字以 CONTROL 09-23 按快照跑出的「全量红 37 条」为准。现行做法见 `design.md`「2026-09-23 接管收口」。

## 归属与合同

本次实际归属 `docs/tasks/09-14-live-mode`，不是 `docs/tasks/09-20-global-agent-model`（2026-12-18 挪进 `docs/tasks/archive/2026-09/`）的实现。旧 `frontend/src/variants/live-switch.test.tsx` 原本明确要求「重新打开：此刻之后的才亮，之前那一批不补亮」；作者本次改变了合同。因此本报告不声称旧合同已经要求恢复历史 pending，也不把旧测试的失败描述成旧合同遗漏。

新合同已经追加到本任务 `prd.md` / `design.md` / `implement.md`：显式退出后再打开时，当前对话中 ChangeListPanel 已定位且仍 pending 的条目全部初始化进 LiveCapsule；顺序沿用面板 `ordered` 的 rank；重复重开不累积；settled 不复活；换 thread 不串队列；同一对话的 round 不清 pending。

## 实际接线

集成测试位于 `frontend/src/variants/VariantAWrite.test.tsx:3680-3719`，使用真实 `VariantA`、真实协作栏/ChangeListPanel、真实 SessionProvider 与 LiveCapsule。它没有直接调用 `noteProposalLocated` 或伪造 session proposal 事件：清单由 `stubChangeList` 的真实 fetch 接线提供，ChangeListPanel 的历史 pending 会走真实 `onLocated` → session → 胶囊路径。测试以三条 `position` 为 2、0、1 的条目证明 UI 仍按 ordered/rank 显示 `1/3 → 2/3 → 3/3`，随后重复重开仍为 `1/3`；通过真实「放弃」写入与清单重读处理第一条，再重开得到 `1/2`，最后再次重开仍为 `1/2`。

设置桩仅为该测试返回 collaboration settings，并通过真实 `setLiveModeEnabled(false/true)` 驱动退出/重开。

## 旧实现红证据

在局部暂时移除本次 `frontend/src/session.tsx` 的重开初始化差异后运行：

```text
cd frontend && npx vitest run src/variants/VariantAWrite.test.tsx -t '重开集成'
```

实际失败：`frontend/src/variants/VariantAWrite.test.tsx:3701`，期望 `"1/3"`，实际 `"1/1"`；这不是环境错误，是导航胶囊真实可观察到的历史 pending 缺失。

同一实验同时证明集成测试不是只测纯 session：旧实现无法找到 `role="group" name="live mode 导航"` 的失败也曾出现于该测试的重开断言。

## 实现（初次实现时的行号，复验修订见末节）

- `frontend/src/session.tsx:1804-1809`：设置从 false 切 true 时，先执行 `enable`，再从当前 thread 的 `liveLocatedRef` 复制 pending id 为 arrived 并调用 `fireReadyProposals()`。初始化放在 `runLive(enable)` 之后，避免 enable 内部清理计时器把刚建立的 dwell timer 清掉。
- `frontend/src/session.tsx:1598-1608`：退出清运行态 arrived/fired，但保留 pending 定位快照供显式重开使用。
- `frontend/src/session.tsx:1892-1905`：threadPin 身份变化时清定位/到达/已发送缓存并清旧 live 队列，避免对话切换串入旧提议；同 thread 的 round 不触发此清账。
- `frontend/src/session.tsx:5757-5762`：settled 同步从三个缓存删除；ChangeListPanel 重复 settled 通知因此幂等，重开不复活。
- `frontend/src/liveMode.ts:197`：状态机注释同步为“状态机从空队列开始，session 随后从 pending 清单初始化”，不把底层 reducer 与上层清单快照混为一件事。

## 初次实现记录的额外变异（本轮仅独立复跑第一刀）

1. **只初始化第一条 / 只 picked 变异（本次要求的精确刀）**：将 `new Set(liveLocatedRef.current.keys())` 改成只取 `.slice(0, 1)`，同一集成测试失败：`VariantAWrite.test.tsx:3701`，期望 `1/3`，实际 `1/1`。
2. **删除 `fireReadyProposals()` 的旧刀**：此前同一 focused 测试真实失败，期望 `{at:1,total:3,unseen:2}`，实际 `null`。本次没有把这刀冒充为“只第一条”变异。
3. **删除 thread cache 清理**：`live-switch.test.tsx:330` 失败，期望导航 `null`，实际 `{at:1,total:2,unseen:1}`，证明换 thread 会混入旧 pending。
4. **删除 settled cache 清理**：`live-switch.test.tsx:318` 失败，期望 `{at:1,total:2,unseen:1}`，实际仍为 `{at:1,total:3,unseen:2}`，证明已处理条目会复活。

所有变异均通过脚本临时写入并在 `finally` 恢复；没有使用 `git restore`、`checkout`、清理共享文件或修改 data/backend/contracts。

## 初次实现验证数字（历史记录，非下述复验的命令结果）

Focused：

```text
cd frontend && npx vitest run src/variants/live-switch.test.tsx src/variants/live-stream.test.tsx src/variants/VariantAWrite.test.tsx
```

`3 files, 239 tests passed`。

修正文件名后的全部 live 相关测试：

```text
cd frontend && npx vitest run \
  src/liveMode.test.ts src/liveBands.test.tsx src/liveShadow.test.ts \
  src/liveTarget.test.ts src/variants/live-stream.test.tsx \
  src/variants/live-structure.test.tsx src/variants/live-switch.test.tsx \
  src/variants/liveShadowUi.test.ts src/variants/VariantAWrite.test.tsx
```

`9 files, 587 tests passed`。此前一次误把 `liveShadowUi.test.ts` 写成 `.tsx`，实际只跑了 8 文件；已修正并重新运行，最终数字以 9/587 为准。

```text
cd frontend && npm run typecheck
```

通过。

```text
cd frontend && npm run verify
```

`126 files, 3766 tests passed`；OpenAPI `api:check` 通过；typecheck 通过；build 通过。构建仅有既有的大 chunk warning（未导致失败）。

```text
git diff --check
```

通过。

## 当前修改范围

本单新增/修改：

- `frontend/src/session.tsx`
- `frontend/src/liveMode.ts`
- `frontend/src/variants/live-switch.test.tsx`
- `frontend/src/variants/VariantAWrite.test.tsx`
- `docs/tasks/09-14-live-mode/prd.md`
- `docs/tasks/09-14-live-mode/design.md`
- `docs/tasks/09-14-live-mode/implement.md`
- 本报告

未修改 `data/`、backend、contracts、backend spec；未提交、未切分支、未清理共享未跟踪文件。

## 未覆盖/边界

- 本次证明的是已挂载当前 thread 的真实 ChangeListPanel 历史定位快照，不是重新从后端扫描整个数据库；这符合设计中“已加载面板快照是初始化来源”的边界。
- `CollabThread` 的历史 `proposedItemId` 不被伪造为新到达事件；本次重开依赖 ChangeListPanel 的 `onLocated`，符合不把历史重挂当作新 arrival 的语义。
- 线程切换清账已由删除 cache 变异证明；同 thread 的 `round` 不清 pending 由现有 liveMode reducer 的 round 合同和全量 live 测试覆盖。


## 独立审查与修复（2026-09-22）

### 两个已证实并修复的问题

1. **父级 passive effect 清掉子级同次提交的新 thread 定位。** 新增 `frontend/src/variants/live-switch.test.tsx:285-306` 的子组件 effect 探针，修复前在 `:304` 真实失败：期望 `new-item`，实际 `undefined`。`frontend/src/session.tsx:1898-1911` 改为 layout effect，在 ChangeListPanel 的 passive 定位上报之前清旧缓存/队列。测试还断旧队列消失、新 thread 重开只有一条。
2. **重开后才读到的历史 pending 漏入队。** 新增 `live-switch.test.tsx:308-324`，修复前在 `:315` 真实失败：期望 `late`，实际 `undefined`。`session.tsx:1810` 标记当前 thread 已显式重开，`:5760` 让晚到定位补入 arrived；exit 清标记，thread 清账也经过 exit，所以首次加载/换 thread 仍不自动补亮历史。测试覆盖退出后 located 不显示、再次重开完整两条、换 thread 后历史不自动亮。

以上是本次**新合同**实现的时序漏洞，不是恢复旧「不补亮」合同。

### 本轮真实执行

- 红测：`cd frontend && npx vitest run src/variants/live-switch.test.tsx -t '换 thread 的清账|重开后才定位'`：**2 failed / 12 skipped**。原始输出 `/tmp/live-review-red.log`。
- 修复后 focused：`cd frontend && npx vitest run src/variants/live-switch.test.tsx src/variants/live-stream.test.tsx src/variants/VariantAWrite.test.tsx`：**3 files / 241 passed**。输出 `/tmp/live-review-focused.log`。
- `cd frontend && npm run typecheck`：通过。输出 `/tmp/live-review-typecheck.log`。
- 精确变异：`session.tsx:1811` 的 `new Set(liveLocatedRef.current.keys())` 临时改为 `new Set([...liveLocatedRef.current.keys()].slice(0, 1))`，执行 `cd frontend && npx vitest run src/variants/VariantAWrite.test.tsx -t '重开集成'`：**1 failed / 200 skipped**，退出码 1；`VariantAWrite.test.tsx:3701:24` 期望 `1/3`、实际 `1/1`。脚本 `finally` 原样恢复并比对为 True。输出 `/tmp/live-review-mutation.log`。
- 恢复后执行上文完整 9 文件命令：**9 files / 589 passed**。输出 `/tmp/live-review-all.log`。其中包含同 item、候选版本、round/dwell/退出现有回归；未声称逐项重做这些变异。
- `git diff --check`：通过。

本轮没有执行 `npm run verify`、build、api:check、真实浏览器或 backend 测试；上面的 126/3766 是初次实现记录，不能作为本轮修复后的全量结果。项目没有独立 lint script；本轮未另引入工具。

### 边界与实际改动

- 本轮额外修改只有 `frontend/src/session.tsx`、`frontend/src/variants/live-switch.test.tsx`、本报告与本任务 design/implement。没有改 frontend specs、backend/spec、contracts、data，没有提交、切分支或清理共享文件。
- 真实 VariantA/ChangeListPanel/LiveCapsule 全清单集成仍为 `VariantAWrite.test.tsx:3678-3717`（断言为 `:3701`）；新的 thread effect 测试使用最小子组件探针，不冒充完整 thread 切换浏览器测试。
- 已加载定位缓存而非数据库扫描仍是边界。重开后的当前 thread 接纳晚定位；退出或换 thread 终止该接纳状态。
- 未验证旧 thread 异步请求跨卸载回调的完整网络竞态、多个历史面板各自局部 rank 的全局一致性，以及真实浏览器渲染/滚动。当前 session 信号不携带 thread id；本次只修复当前组件 effect 的清账时序，未扩展事件合同。
