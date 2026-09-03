# Agentation 标注留档 · 写作台侧边栏合并

采集自 `http://localhost:5173/`(本仓 dev server,`VariantA`),2026-09-03 23:48–23:49。
来源:Agentation 3.0.2 工具栏 → agentation-mcp(:4747)→ `agentation_get_all_pending`。
留档原因:作者可能清空 Agentation 会话;下游执行树是 `newsideui`(worktree),需要一份不依赖 :4747 的副本。
**这一批不是全部** —— 作者当时还没标完,后续新增的标注继续往这份文档里追加。

原始 JSON 副本:同目录 `agentation-标注-侧边栏合并.json`(逐字,含 id / timestamp / elementPath)。

---

## 1. 页边协作 + 协作脉络合并成一个侧边栏(要三个原型)

- id `mtlp99az-6pquto` · 2026-09-03 23:48:29 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <MarginPanel>`
- elementPath `.relative > .flex > .relative > .flex`
- element `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <MarginPanel> flex min`
- nearbyText (空)

> 这个页边协作和协作脉络能不能合并起来?现在页边协作是查看所有的上下文,对应的计划、设定关系等。这些最终的计划是用于协作脉络的上下文。这二者能不能拆掉tab页,拼在一个侧边栏中?可以接受上下是两个section能够toggle的情况,但不认为是最优解,你可以同时做出三个这样的新原型,不需要实现功能,只做UI,我们稍后看看哪个更好。

要点:
- 拆掉 tab 页,合进同一个侧边栏。
- 「上下两个 section 可 toggle」可接受但不是最优解。
- **同时产出三个原型**,只做 UI、不实现功能,之后横向对比选一个。

## 2. 当前故事时间选择器也并进侧边栏的页边协作

- id `mtlp9l3j-amipup` · 2026-09-03 23:48:45 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <CurrentStoryTimePicker>`
- elementPath `.flex > .relative > .flex > .flex`
- element `<VariantA> ... <CurrentStoryTimePicker> button [当前故事时间:入司夜]`
- nearbyText `◷入司夜`

> 这个部分也合并到侧边栏的页边协作里。

## 3. 章名前面补章编号,字体样式要与章名区分

- id `mtlpa2en-2ac8g6` · 2026-09-03 23:49:07 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <StructureTree>`
- elementPath `.min-h-0 > .mb-5 > div > .group`
- element `<VariantA> ... <StructureTree> button "·名册13"`
- nearbyText `·名册13`

> 章名前面最好还是有个章编号,如果写第二章 名册感觉冗余,写个2 名册也可以。注意章编号的字体样式要稍微不同,能看出和章名部分是两个part。

要点:
- 编号可以是纯数字(`2 名册`),不必写「第二章」。
- 编号与章名要在字体样式上分成两个 part,视觉上能看出来。
