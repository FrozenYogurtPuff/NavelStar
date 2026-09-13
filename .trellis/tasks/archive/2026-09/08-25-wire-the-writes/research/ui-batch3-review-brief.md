# 界面验收第 3 批 · 评审任务书

```
worktree/分支  wtw-fe-ui3-review     base  wtw-fe-ui3     agent  pi     被评  6ef8ab9
```

被评的三条改动是**用户在 38270 上当面定案的**，实现者已交付、`npm run verify` 我独立复现过
（23 文件 / 759 测试 / build 全绿）。你要评的不是「跑没跑通」，是**做出来的东西是不是用户要的那个**，
以及**那些绿是不是信息**。

## 开工前

1. `python3 ./.trellis/scripts/task.py start 08-25-wire-the-writes`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：`name=froyo` / `initialized_at=<ISO8601>`
3. `cd frontend && npm ci`
4. **原始任务书**（含四条硬要求、变异表、口径表）：`git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/ui-batch3-brief.md`
5. **两条口径决策**（#19 several 不高亮 / #20 只跟当前页外推到计划页）：
   `git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/coordinator-decisions.md`（看 B5 段）
6. 改动本身：`git diff 86d515b 6ef8ab9`（4 个文件，净 -58 行）

## 用户定案的形态（对着这个验，不是对着代码验）

1. **侧栏那行提示语整条删掉**。中间栏祖先层卡片上的 `参考与导航` Tag 是**另一个字面量，必须还在**。
2. **`⟳ 此刻` 按钮和它下面的黄色 miss 提示全部拿掉**，能力改成常驻反馈：计划树自动高亮
   「光标当前对应的那个计划节点」（`planNodeAtCaret` 算出来的那个），命中时**浅色底 + 左侧竖线**，
   没命中就没有高亮，**不再有任何失败通知**。用户原话确认的形态：
   **侧栏顶部只剩「线」那排筛选，紧接着就是树，树里那一行被高亮标出。**
3. **顶栏 NowStrip 只跟当前页**：世界观页只显示世界观页的提醒，时间轴页只显示时间轴页的；
   `回到此刻` **只留一个、只对应当前页**，且**只有当前页确实拨到了别的时间才出现**；
   左边 `◷ 此刻 入司夜` 不动。创作页两条提醒和按钮都不显示。

## 重点看这七处

- [ ] **左侧竖线挂在哪一层**。`NodeTree` 最外层那个 `<div className="relative">` **同时包着本行的 button
      和它所有后代行**——竖线挂在它上面会画满整棵子树。竖线必须只覆盖那一行。
- [ ] **`several`（两个节点对时间有分歧）不高亮**，这是决策 #19。理由是高亮回答「哪一个」，而 `several`
      正是模型说「没有哪一个」，点亮两行等于伪造答案。**顺带核实信息没丢**：同一冲突在创作页
      `VariantAWrite.tsx:474` 的「此处有 N 处互相矛盾的标注」里列着每条标注及其所属节点。
- [ ] **`planNode` picker 删干净了没有**：`VariantA.tsx` 调用点、`PickerHost.tsx` 的 kind 与渲染分支、
      `pickers.ts` 的 `planNodePickerRows` 三处。**留半截不可达的 picker 比删掉更糟**——
      下一个 grep 到 `planNode` 的人会以为那里有个功能。`model.ts` 的 `planNodeAtCaret` 与两个类型**应当还在**。
- [ ] **`drift` 必须是单值不是数组**。这是结构性约束：数组能装下两条，单值让「并排两个按钮」在类型上不可能。
      如果它被改回数组、只是渲染时取第一个，**判不通过**——那是靠约定而不是靠类型挡住的。
- [ ] **顶栏居中不能跳**。文字是整条栏居中的，按钮从两个变一个变没有时中心位置不能动。
      `WorldWorkbench.test.tsx:628` 的 `centres the strip on the whole bar, not on the strip plus its button`
      必须原样保留且绿；`NowStrip` 里解释「为什么文字绝对定位、按钮是独立兄弟」的那段长注释**一字不许丢**。
- [ ] **计划页的 tree / chronology 两个 pane 也什么都不显示**（决策 #20）。
      代价是明说过的：世界观页拨走后离开该页，顶栏不再提醒——**那是「只跟当前页」的含义，不是漏做**。
- [ ] **`aria-current` 只挂在被高亮那一行**，别的行没有。测试要靠这个语义钩子断言，不要断言 CSS 类名字符串。

## 变异表必须自己重跑，不许信表

实现者报了 8 条变异 M1–M8 全部按预期变红。**你要自己复现**，逐条记下你实测到的红是哪几条测试、
措辞对不对得上。**任何一条你跑不出红的，就是一条 finding**——红不可达的绿不是信息
（`.trellis/spec/guides/can-this-check-fail.md`）。

特别盯 **M2（高亮放宽到 several）** 和 **M4（竖线挂到外层 div）**：这两条守的是决策 #19 和上面第一处
重点，是本批最容易写出「怎么改都绿」的地方。

## 你不做的事

- **评审者不改代码，一行都不改。** findings 回给实现者返修,你复评。你一动手，被评的东西就没人评了。
- **不要合并、不要推 `main`、不要碰 `wire-the-writes`。**
- **禁止执行** `orca orchestration run-create` / `run-use` / `run-current`——`run-use` 会静默顶掉协调端的
  Run 绑定且没有任何提示。
- **`test-setup.ts` 缺 `/time-nodes/` 删除分支**那个洞（决策 #21）**不在本次评审范围内**，
  已另派线处理。看到了不用报。

## 与你无关的报错：抄一句报上去，别动手

终端上会冒出与你的任务无关的报错——MCP 连不上、配额打满、要你重启进程、建议跑某个 `doctor`。
判据一句话：**这条报错是不是你被派来做的那件事？** 不是的话**抄一句原文报上来，接着干自己的活**。
不要 kill 进程、不要跑修复命令、不要重启任何东西——那是在别人的机器上做事，不归你定。
**抄原文，别转述**：转述过的报错害得上面按错误的描述去动过机器。

## 交付

- 验证命令：`cd frontend && npm run verify`
- **上浮只传路径 / 状态 / 决策 / blocker，10 行以内。** 不要贴代码、diff、评审清单、终端日志、测试输出。
- `worker_done` 发不出去时**不要反复重试**：把结论写进终端，**第一行写提交 hash**,一句话说清结论，然后停下。
  协调端会巡检分支看到你的交付。
- 结论只有两种：**通过**，或**需返修 + 逐条 finding（文件:行 + 为什么 + 建议）**。
