# 执行计划：当前故事时间推导

## 1 · 模型层

- [ ] `model.ts`：加 `StoryTimeTier` / `StoryTime` 类型。
- [ ] `model.ts`：`explicitTimeAt(work, at)` —— 收集覆盖该位置的 ref，按 beat / chapter 两组分别判定，返回命中值或冲突列表。
- [ ] `model.ts`：`inheritedTimeAt(work, refs)` —— 沿节点与祖先找最近有值者。
- [ ] `model.ts`：`buildCarriedTable(work)` —— 一次遍历全部 slot 求 resolved，再前缀填充 carried 与 carriedFrom；`WeakMap` 缓存。
- [ ] `model.ts`：`currentStoryTime(work, at, override?)` 串起五层，产出 `source` 文案。
- [ ] `model.ts`：删除 `effectiveTime` 与其 `// P2` 标记。

**门槛**：单元测试覆盖四层 + beat 优先 + 同级冲突跳层 + 空作品 + 全书无标注 + 端点失效。

## 2 · fixture

- [ ] 确认现有 fixture 能造出四层各自的样例；缺什么补什么（当前 `n5` 的 beat 级 `t0` 已经是回忆样例）。
- [ ] 补一组**同级冲突**样例：两个不同线的节点各自 chapter 级覆盖同一章且时间不同。

## 3 · 会话层

- [ ] `session.tsx`：`useChapter()` 改用 `currentStoryTime`，位置传 `{ chapterId, beatId: session.beatId }`。
- [ ] `session.tsx`：把 `timeOverride` 的 `null` / `""` sentinel 在边界处转换成模型层的 `undefined` / `null`，不让 sentinel 进模型。
- [ ] 保持 `derived` 与 `time` 两个返回值的语义（`derived` = 无覆盖时的结果，供面板显示「当前默认」）。

## 4 · 徽章

- [ ] `VariantAWrite.tsx`：主按钮与副行显示层级来源句。
- [ ] 冲突 chip「N 处冲突」+ 面板顶部冲突列表，点选走 `setTimeOverride`。
- [ ] 面板底部「去计划页查看这 N 处」。
- [ ] 4 处「有效时点」文案改名；grep 复查无残留。

## 5 · 收尾

- [ ] `npm run typecheck`
- [ ] `npm run test:run`
- [ ] `npm run build`
- [ ] 浏览器回归：切章、切节拍（回忆段落显示更早时间）、覆盖与重置、冲突面板与跳转。

## 回滚点

阶段 1–2 是纯新增 + 测试，可独立提交。阶段 3 起会改动运行时行为，与阶段 4 一起提交。

## 交给下游的合同

`currentStoryTime` 稳定后，P2b 时间轴页、P3 时序图纵轴、P4 注入合同直接消费，不再各自实现时间解析。
