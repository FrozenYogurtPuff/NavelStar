# `bb-fe-w3-main-merge` 独立前端评审

评审对象：合并提交 `2a1192c` 的前端内容（当前评审 worktree 的对应合并结果）。
评审方式：先读取 `handover-to-backend-backfill.md`，再独立 grep / 源码核对；前端 scratch copy 仅用于破坏性证伪，未修改评审 worktree 实现与测试。

## 11 条不变式

1. **`nowTimeId` 全文无写入点：通过。** `session.tsx` 中 `nowTimeId` 由 `useMemo` 从 `currentStoryTime(...).id` 推导，只有暴露到 `Session` 和依赖它的查看时间逻辑；没有 `setNowTimeId` 或对它的赋值。`timeOverride` 是“本轮故事时间”覆盖，不是对 `nowTimeId` 的写入，因此没有绕道反写。

2. **三态查看时间：通过。** `worldTimeOverride` 与 `timelineNodeOverride` 都明确声明为 `string | null | undefined`，初始为 `undefined`（跟随 `nowTimeId`），`null` 保留为初始/未选中的合法查看值，字符串表示指定时点；计算使用 `override === undefined ? nowTimeId : override`，没有把 `undefined` 与 `null` 折叠。回到此刻通过 setter 写回 `undefined`，而不是钉住当前字符串。另有 `timeOverride: string | null` 使用 `null` 作为“无本轮覆盖”、空字符串作为初始的 sentinel，并在传入模型前转换为 `null`；这与两个页面查看时间的三态分工不同，未发现误合并。

3. **`contextOverrides` 是稀疏覆盖：通过。** session 只保存 `Record<string, ContextOverride>` 和按顺序保存的手动 additions；`applyContextOverrides` 每次从 `buildContextList(work, focus, nowId)` 重新生成默认清单，再按 entry id 覆盖。全仓没有把完整 `ContextList` 写入 session 的路径，也没有 `contextOverrides` 之外的整份自动清单状态。reset/remove 会清除对应稀疏键。

4. **列表 state 与 ref 双写：通过。** `nodes`/`nodesRef`、`timeNodes`/`timeNodesRef`、`concepts`/`conceptsRef`、`relations`/`relationsRef`、`beatsByChapter`/`beatsByChapterRef` 均存在；各自共享 setter 在写 state 前/同时写 ref。`setBeats` 还以 ref 当前值合并章节，避免一次 tick 内丢其他章节。删除/批量更新路径使用这些共享 setter。chapterTimePoints 是用函数式 state updater 的稀疏映射，不是被同步读取的列表 ref，未构成该不变式遗漏。

5. **`planWork` 依赖完整集合：通过。** `useMemo` 依赖数组包含 `nodes`, `timeNodes`, `concepts`, `relations`, `chapterTimePoints`, `beatsByChapter`；这些正是投影 Work 中被替换/派生的全部可变集合。

6. **投影只有一份：通过。** 三态 `not-yet` / `ended` / `active` 的区间判定只在 `model.ts` 的 `project()` 中实现。`conceptText()` 和 `planNodeAtCaret` 等调用只转调/消费 `project`，组件调用点也只消费 `project(...).state`；没有第二处相同的三态区间判定实现。

7. **`Tensed` 共用于 `Concept` 与 `Relation`：通过。** `types.ts` 中 `Concept = Tensed & ...`、`Relation = Tensed & ...`，共享 `description`、`snapshots`、`existsFrom`、`existsUntil`，未拆出第二份时态结构。

8. **`insertTimeNodeAfter` 全仓零命中：通过。** 使用合并提交 `2a1192c` 的独立 archive scratch 直接检查：`git show 2a1192c:frontend/src/session.tsx | grep -c insertTimeNodeAfter` 为 0，`PickerHost.tsx` 同样为 0。此前在当前 worktree 看到的残留来自错误的 `backend-backfill` 基线，不属于合并提交。

9. **`TreePicker` props 联合类型：通过。** `TreePickerProps` 用单选分支（`selectedId`/`onPick`）与多选分支（`selectedIds`/`onToggle`）的 discriminated union，另一分支字段明确为 `undefined`，没有统一成长度为一的多选。

10. **送出措辞单一实现：通过。** 顺序词、卡片版本标签、分组标题及发送文本均由 `contextList.ts` 的 `buildCardEntry` / `renderContextList` 生成。`VariantAWrite.tsx` 负责选择/覆盖哪些 entry 和 moments，没有另一份“先前/此刻/将来”措辞拼装逻辑。

11. **六个 rci 独占组件与 main 逐字节相同：通过。** 对 `TreePicker.tsx`、`PickerHost.tsx`、`TensedEditor.tsx`、`TimelineWorkbench.tsx`、`VersionRail.tsx`、`VersionDiff.tsx` 分别以 `git diff --no-index <(git show main:...) <(git show 2a1192c:...)` 比较，六项均返回 0。

## 协调端重点 A/B/C

### A｜`beat.range === null` 时回退整章正文

**结论：接受，属于新状态下的产品语义补全，不判回归。** 合并前的 rci 代码使用旧的 `beat.start`/`beat.end` 字段切片；合并后的 `Beat` 以可空 `range` 表示“节拍已命名但尚未有正文范围”。因此只有在此前不存在的 `range: null` 状态才触发回退；有 range 的原有路径仍严格使用 `chapter.text.slice(range.start, range.end)`，无 beat 的路径本来就使用整章正文。该回退避免空切片使 passage corpus 失去相关性权重，且与注释所述“未写节拍不能缩窄正文”一致。基于当前 rci fixture/旧路径，没有证据表明原有带有效范围的路径会走到该分支；若历史数据库中已存在 null range，它也应被视为该新状态而非旧有效范围行为。

### B｜`wordCount` 预算解法的反证

**结论：通过，测试覆盖仍在，属于测试隔离方案，不是生产接口扩张。** 在 scratch archive 副本中先移除测试设置 `budget.words = 310`，原测试边界失败（实际显示约 330 字，找不到约 303 字），证明默认 4000 不会偶然覆盖预算边界，`vi.hoisted` + `vi.mock(importOriginal)` 的覆盖确实生效。随后只在 scratch 的 `contextList.ts` 将 `spent + words <= budget` 故意改为恒真，预算断言与“手动加入超预算第一章”两条测试均失败；恢复后 39/39 通过。故“踢掉一章”的生产实现由测试守住，且改动没有污染实现方 worktree。

### C｜删除 `DEFAULT_BEAT_COLORS`

**结论：通过，且需区分两份位置。** 合并提交 `2a1192c` 中 `session.tsx` 对 `DEFAULT_BEAT_COLORS` 的 grep 为 0，说明合并后 session 中那份重复/零引用副本已删除；`manuscript.ts` 的 grep 为 2，说明 rci 带来的活跃定义及 `defaultBeatColor()` 引用仍保留，正是应保留的实现。此前在错误基线 worktree 上看到的 `session.tsx` 导入与引用不能用于否定合并结果。

## 只读验证结果

- 合并提交 `2a1192c` 的独立 archive scratch：`cd frontend && npm ci && npm run test:run` 通过，15 files / 482 tests。
- 原评审 worktree（错误基线）曾通过 `npm run typecheck`、328 tests、`npm run build`；该数字不代表合并提交，已由上面的 2a1192c scratch 全量测试纠正。
- `rtk proxy python3 -m pytest backend/tests`：通过，110 tests；仅有既有 Starlette/httpx deprecation warning。
- 已按要求先执行 `python3 ./.trellis/scripts/task.py start .trellis/tasks/08-23-work-package-and-read`，并创建 `.trellis/.developer`（gitignored）。

## 返修分类

重跑合并提交后，第 8 条与 C 均通过；11 条不变式全绿，A/B/C 均无返修意见。此前报告中的第 8 条小问题和 C 的否定结论均撤销，根因是评审 worktree 错基线而非合并实现。
