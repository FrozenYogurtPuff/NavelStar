# 界面验收第 3 批评审

被评提交：`6ef8ab965638e85b65539d955407af0e90f2a401`

## 结论

**通过。** 未发现需要返修的 finding。

三条用户定案的界面形态均按任务书落地，且变异 M1–M8 均由对应测试打红；基线 `npm run verify` 全绿（23 files / 759 tests / build）。

## 形态核验

- 侧栏提示语及其容器已删除；中间栏祖先层的「参考与导航」仍保留。
- 「⟳ 此刻」计划节点按钮、黄色 miss 状态与不可达的 `planNode` picker 已完整删除；`model.ts` 的 `PlanNodeChoice` / `PlanNodeAtCaret` 保留。
- `planNodeAtCaret` 在 `PlanWorkbench` 渲染作用域只算一次，且仅 `kind === "one"` 产生 `caretNodeId`；`several` / `none` 均不高亮、不通知。
- 高亮行以 `aria-current` 标识；浅色罩层与左侧竖线均挂在该行 button 内，竖线绝对定位，不覆盖后代、不产生布局位移；选中态可与高亮同时存在。
- 创作页的冲突信息仍在 `VariantAWrite.tsx` 的「此处有 N 处互相矛盾的标注」中逐条列出时间与所属节点。
- NowStrip 的 `drift` 为 `NowDrift | null` 单值；世界观页与计划页 timeline pane 各只显示自己的漂移，创作页及 plan tree / chronology pane 不显示漂移或按钮。
- 左侧「此刻」文本保持；居中文字层与右侧按钮仍为兄弟，原有居中注释及 `centres the strip on the whole bar...` 测试保留。
- 改动范围严格为任务书允许的 4 个文件。

## 基线验证

```text
cd frontend && npm run verify
api:check ✓
typecheck ✓
23 test files / 759 tests ✓
build ✓
```

## 变异复现

| 变异 | 实测红灯 |
| --- | --- |
| M1 加回侧栏提示语 | `drops the sidebar's note about which layer is editable` |
| M2 `several` 也取一个候选高亮 | `highlights nothing when two nodes cover the caret and disagree about when` |
| M3 所有行都挂 `aria-current` | 唯一命中、several、none、跨线等 5 条语义断言变红 |
| M4 把竖线移到最外层 subtree div | `keeps the highlight on its own row rather than over the whole subtree`；同时命中选中/高亮共存用例 |
| M5 去掉当前页门，只按世界页 drift 决定 | 当前页切换核心用例、创作页静默、plan 其他 pane 静默，共 3 条变红 |
| M6 改回数组并 push 两页 drift | 同上 3 条变红 |
| M7 去掉「确实拨走」门（世界页和时间轴页均强制显示） | WorldWorkbench / TimelineWorkbench 各自“拨走后显示、回去后消失”用例变红 |
| M8 把按钮挪进居中文字层 | `centres the strip on the whole bar, not on the strip plus its button` |

M2 与 M4 两条关键变异均能直接打红其目标测试，绿灯有区分力。
