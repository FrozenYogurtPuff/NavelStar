# Agentation 标注留档 · 写作台统一侧边栏

采集自 `http://localhost:5173/`(本仓 dev server,`VariantA`),2026-09-03 23:48 – 09-04 00:07,共 **7 条**,作者已标完。标注 5 的「时间观」经作者确认是 `世界观` 笔误(见该条)。
来源:Agentation 3.0.2 工具栏 → agentation-mcp(:4747)→ `agentation_get_all_pending`。
留档原因:Agentation 会话可能被清空,pending 列表不落盘;执行树 `newsideui` 是独立 worktree,只能看已提交的文件。

原始 JSON 逐字副本:同目录 `agentation-标注-侧边栏合并.json`(含 id / timestamp / element / elementPath / nearbyText)。

---

## 这 7 条合起来是一件事

七条里有六条指向同一个方向:**把散在各处的横栏和内嵌区块收进一个统一的侧边栏**。

- 现在 `MarginPanel`(页边协作)自己内部还分了两个 tab:`正在参考` 与 `协作脉络` —— 要拆掉 tab。
- `PlanWorkbench` / `WorldWorkbench` 各自顶上有一条又宽又带说明文字的横栏 —— 要删掉,栏里的按钮另找地方。
- `TopBar` 里的 `NowStrip`(此刻 / 当前故事时间 / 回到当前时刻)—— 要变成侧边栏的内容。
- `ConceptCard` 里的 `RelationSection`(关系)—— 要移进侧边栏。

第 7 条(章编号)与侧边栏无关,是独立的小改动。

**交付形态:三个并存的 UI 原型,只做 UI、不实现功能**,之后由作者横向对比选一个(见标注 1 原话)。

---

## 标注 1 — 页边协作 + 协作脉络合并,拆掉 tab(要三个原型)

- id `mtlp99az-6pquto` · 2026-09-03 23:48:29 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <MarginPanel>`
- 代码 `frontend/src/variants/VariantAWrite.tsx:711`(`MarginPanel`;tab 状态在 :712 附近,`正在参考` / `协作脉络` 两个按钮在 :757–:774)
- elementPath `.relative > .flex > .relative > .flex` · nearbyText (空)

> 这个页边协作和协作脉络能不能合并起来?现在页边协作是查看所有的上下文,对应的计划、设定关系等。这些最终的计划是用于协作脉络的上下文。这二者能不能拆掉tab页,拼在一个侧边栏中?可以接受上下是两个section能够toggle的情况,但不认为是最优解,你可以同时做出三个这样的新原型,不需要实现功能,只做UI,我们稍后看看哪个更好。

要点:
- 作者给的语义依据:页边协作(正在参考)是上下文——计划、设定关系;这些最终的计划正是协作脉络的上下文。所以二者本来是一条链,不该并列成 tab。
- 拆掉 tab,拼进同一个侧边栏。
- 「上下两个 section 可 toggle」**可接受但明确不是最优解** —— 三个原型里最多用掉一个,另两个要给出别的形态。
- 只做 UI,不实现功能。

## 标注 2 — 当前故事时间选择器并进侧边栏的页边协作

- id `mtlp9l3j-amipup` · 2026-09-03 23:48:45 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <CurrentStoryTimePicker>`
- 代码 `frontend/src/variants/VariantAWrite.tsx:379`(`CurrentStoryTimePicker`)
- elementPath `.flex > .relative > .flex > .flex` · nearbyText `◷入司夜`

> 这个部分也合并到侧边栏的页边协作里。

## 标注 3 — 删掉故事计划页顶部的宽横栏,右侧三个按钮另找地方

- id `mtlpwros-9owyfz` · 2026-09-04 00:06:46 +0800
- 组件链 `<Shell> <VariantA> <PickerHost> <Workbench> <PlanWorkbench> <PlanHeader>`
- 代码 `frontend/src/variants/VariantA.tsx:170`(`PlanHeader`;宿主 `PlanWorkbench` 在 :597)
- elementPath `.relative > .flex > .flex > .flex`
- nearbyText `还没有写进正文的安排故事计划用线和节点安排将要发生的事;时间轴只记录故事世界里的先后。节点树时序图◷时间轴`

> 这个栏有点太宽了,介绍也没有必要。可以考虑把右边的三个按钮改到其他地方,然后删掉这个栏。

要点:
- 「右边的三个按钮」= `节点树` / `时序图` / `时间轴`。
- 说明文字(「还没有写进正文的安排…」)整段不要。

## 标注 4 — 世界观页顶部的横栏同样删掉

- id `mtlpx84j-235sj9` · 2026-09-04 00:07:08 +0800
- 组件链 `<SessionState> <Shell> <VariantA> <PickerHost> <Workbench> <WorldWorkbench>`
- 代码 `frontend/src/variants/VariantA.tsx:1330`(`WorldWorkbench`)
- elementPath `.relative > .flex > .min-h-0 > .flex`
- nearbyText `世界之内 · 世界之外世界观设定是故事世界里成立的概念;资料是作者保留的外部材料。删除条目＋ 新建设定`

> 同样,这个栏也可以删掉。

要点:同标注 3 —— 说明文字不要,栏里的操作(`删除条目` / `＋ 新建设定`)需要另找落点。

**更正(我先前写错了,由执行方核出)**:`世界之内 · 世界之外` **不是切换器**,是这条栏上的静态 `Kicker`(`VariantA.tsx:1366`)。真正的 `设定` / `资料` 切换是左侧列表顶上的两个按钮(走 `session.setWorldPane`),不在这条栏里、不受这条标注影响。
所以这条实际要搬的只有 `删除条目` / `＋ 新建设定` 两个按钮。

## 标注 5 — 顶栏的「此刻」做成独立侧边栏

- id `mtlpxtlo-54by4n` · 2026-09-04 00:07:35 +0800
- 组件链 `<Shell> <VariantA> <PickerHost> <Workbench> <TopBar> <NowStrip>`
- 代码 `frontend/src/variants/VariantA.tsx:47`(`NowStrip`;宿主 `TopBar` 在 :107)
- elementPath `.relative > .flex > .shrink-0 > .flex`
- nearbyText `[before: "▥巡夜录本机项目 · 巡夜录.navelstar✎创作⌘故事计划◌世界观已保存·"] ◷此刻入司夜⚠ 时间轴页正在查看「名册被点」⟳ 回到当前时刻`

> 上面这个栏可以做到单独的侧边栏for时间观和故事计划。

**口径已由作者确认(2026-09-04)**:原话里的「时间观」是 `世界观` 的笔误。
所以这条的范围是:**在 `世界观` 与 `故事计划` 两个页面把 `NowStrip` 做成独立侧边栏**。
- `创作` 页不走这条 —— 按标注 2,那边是把 `当前故事时间` 收进页边协作。
- `时间轴` 页不在这条范围内(先前我按覆盖面更大的读法把它算进来过,作者澄清后**撤销**;要不要一起改由作者后续再定)。

## 标注 6 — 概念卡的关系区移进侧边栏

- id `mtlpy1g0-ciwwlr` · 2026-09-04 00:07:46 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WorldWorkbench> <ConceptCard> <RelationSection>`
- 代码 `frontend/src/variants/RelationSection.tsx:20`(调用点在 `frontend/src/variants/VariantA.tsx:790` 的 `ConceptCard` 里)
- elementPath `.grid > .min-h-[calc(100vh-155px)] > .mx-auto > .mt-8`
- nearbyText `[before: "沿用 初始 版本更新当前版本"] 关系0＋ 新建关系还没有关系连着这张卡。`

> 这部分移动到侧边栏。

## 标注 7 — 章名前补章编号,字体样式与章名区分(独立改动)

- id `mtlpa2en-2ac8g6` · 2026-09-03 23:49:07 +0800
- 组件链 `<VariantA> <PickerHost> <Workbench> <WriteWorkbench> <WriteSurface> <StructureTree>`
- 代码 `frontend/src/variants/VariantAWrite.tsx:32`(`StructureTree`)
- elementPath `.min-h-0 > .mb-5 > div > .group` · nearbyText `·名册13`

> 章名前面最好还是有个章编号,如果写第二章 名册感觉冗余,写个2 名册也可以。注意章编号的字体样式要稍微不同,能看出和章名部分是两个part。

要点:
- 编号可以是纯数字(`2 名册`),不必写「第二章」。
- 编号与章名在字体样式上分成两个 part,视觉上能看出来。
- 这条与侧边栏无关,三个原型里都应该带上(或只改一次、三个原型共用同一个 `StructureTree`)。
