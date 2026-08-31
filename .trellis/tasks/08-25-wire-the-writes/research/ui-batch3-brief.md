# 界面验收第 3 批 · 任务书

```
worktree/分支  wtw-fe-ui3      base  wire-the-writes      agent  claude   评审  pi
```

用户在 38270 的验收现场提的三条，**都已定案**，不要重新讨论要不要做。
第 1、2 条是从 `main` 继承来的既有界面，不属于本树 feature 范围，用户明确要求就在这棵树里做；
另一棵树合并时会在同一处冲突（**都是删除，好处理**），不用管。

## 开工前

1. `python3 ./.trellis/scripts/task.py start 08-25-wire-the-writes`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有），两行：`name=froyo` / `initialized_at=<ISO8601>`
3. `cd frontend && npm ci`

## 只准动

```
frontend/src/variants/VariantA.tsx
frontend/src/variants/VariantA.test.tsx
frontend/src/variants/PickerHost.tsx
frontend/src/pickers.ts
frontend/src/variants/WorldWorkbench.test.tsx        （只改被口径改变波及的断言）
frontend/src/variants/TimelineWorkbench.test.tsx     （同上）
```

**不准动**：`session.tsx`、`api/**`、`VariantAWrite.tsx`、`model.ts`。
本批只改界面，不碰写入链，也不碰 `planNodeAtCaret` 自己。

---

## 第 1 条 · 删掉计划树侧栏那行提示语

`VariantA.tsx:840` 那个 `<div>`：「最深的一层在线上编辑；上面每一层都留着，只用于参考和导航。」
**整条删掉**，连它的容器 div 一起。

**别误删**：中间栏祖先层卡片右上角那个 `<Tag>参考与导航</Tag>`（同一文件，字面不同），那个留着。

---

## 第 2 条 · 「⟳ 此刻」按钮 + 黄色 miss 提示 → 换成常驻高亮

### 拿掉

- `VariantA.tsx:800-836` 一带：`aria-label="跳到此刻对应的计划节点"` 那颗按钮、它外面那个 `<div className="mb-4">`
- `nowMiss` / `setNowMiss` 状态（`:700`）、`missNode`（`:794`）、整个黄色 `role="status"` 块（含
  「「X」上没有节点对应到这里。」「没有任何计划节点对应到这里。」和跨线入口按钮）
- 线筛选按钮 onClick 里的 `setNowMiss(null)`（`:800`）
- `goToNowNode` 整个函数（`:754-792`）

拿掉之后侧栏顶部**只剩「线」那排筛选，紧接着就是树**。这是用户原话确认的形态。

### 换上

计划树常驻高亮「光标当前对应的那个计划节点」：

```ts
// 在渲染作用域里算一次，不要在 NodeTree 里按节点算——那是 O(节点数) 次全书遍历
const caretAnswer = planNodeAtCaret(currentWork, {
  chapterId: session.chapterId ?? "",
  beatId: session.beatId,
});
const caretNodeId = caretAnswer.kind === "one" ? caretAnswer.nodeId : null;
```

`caretNodeId` 顺着 `NodeTree` 的递归往下传（它已经在传 `depth` / `onSelect`）。

**四条硬要求**：

1. **高亮和「选中」是两件事，必须能同时成立、且看得出区别。** 选中态现在是
   琥珀色边框 + `bg-[#fff8e8]`（`:303`）；高亮是「整行浅色底 + 左侧竖线」。
   一个节点既被选中又在光标处时，两者都要在，谁都不许把谁盖掉
2. **竖线属于那一行，不属于那棵子树。** `NodeTree` 最外层那个
   `<div className="relative">` 里装着**这一行的按钮 + 全部后代行**——把竖线挂在它上面，
   会画成一条罩住整个子树的长竖线。竖线要挂在那颗 `<button>` 上
3. **不许有布局位移。** 加竖线不能把这一行往右推（用绝对定位 / `ring` / `inset` 一类，
   别用会占位的 `border-l` + `pl-`）
4. **给测试留一个不靠 CSS class 的抓手**：高亮那一行的 `<button>` 上挂 `aria-current`
   （没命中的行**不许**有这个属性）。断言 class 字符串是脆的，断言语义属性不是

**不再需要任何失败通知**——没命中就是没有高亮，不出提示、不出黄条。
「节点在另一条线上」这个旧的 miss 情形自动消解了：侧栏本来就把所有线的树都渲染出来，
高亮直接落在它所在的那条线上。

### `several` 分支怎么安置（协调端已定，见 `coordinator-decisions.md` #19）

**不高亮，并且把因此不可达的 picker 一并删掉。**

- `VariantA.tsx` 里 `openPicker({ kind: "planNode", … })` 那个调用点：删
- `PickerHost.tsx:67` 的 `kind: "planNode"` 联合分支 + `:143-155` 的渲染分支：删
- `pickers.ts:229` 的 `planNodePickerRows`：删（**已核**：除 PickerHost 外无调用点，
  `pickers.test.ts` 里没有它的直接测试）
- `model.ts` 的 `PlanNodeChoice` / `PlanNodeAtCaret` **保留不动**——`kind` 的三分是模型的诚实答案，
  高亮正是靠 `kind === "one"` 来判别的

`VariantA.test.tsx:589` 起那一整个 `describe("node tree: which plan node is this passage")`
里靠按钮驱动的用例（drills / says this line has nothing / drops the notice / asks when two nodes…
共 7 条）随按钮一起删，换成下面的新用例。**不许把它们改成直接调内部函数来保命。**

---

## 第 3 条 · 顶栏 NowStrip 只跟当前页

`VariantA.tsx:47-124`。现在两页的漂移**同时**挂在栏上：
「⚠ 世界观页正在查看「青绫抵司」」「⚠ 时间轴页正在查看「名册被点」」，右边并排两个「⟳ 回到此刻」。

改成：**当前页是哪一页，就只显示那一页的提醒和那一页的「回到此刻」**，
而且**只有当前页确实拨到了别的时间才出现**，停在此刻上就什么都不显示。

口径（协调端已定，见 `coordinator-decisions.md` #20）：

| 当前页 | 显示 |
| --- | --- |
| `surface === "world"` | 只有世界观页那一条 + 它的按钮 |
| `surface === "plan" && planPane === "timeline"` | 只有时间轴页那一条 + 它的按钮 |
| `surface === "write"`（创作页） | 两条都不显示，只剩「◷ 此刻 入司夜」 |
| `surface === "plan"` 的 `tree` / `chronology` pane | 同上，什么都不显示 |

创作页那一档是用户定的。树 / 编年那一档是我按同一口径外推的：这两个 pane 本来就不按
`worldTimeId` 或 `timeNodeId` 读，编年页打开一行会先切到时间轴 pane
（`ChronologyWorkbench.tsx:477-480`）。**如果你在代码里读出别的意图，用 `ask` 阻塞问，别自己改口径。**

**形状要求：`drift` 最多只有一条，所以把它写成单值，不要写成数组再 `.map()`。**
「并排两个按钮」这件事应该由类型结构堵死，而不是靠约定。

左边那段「◷ 此刻 入司夜」不动。

### 这条会动到用户上一轮已经验过的居中

`NowStrip` 里那段长注释解释了为什么文字是绝对定位、按钮在另一层：**把按钮整个拿掉，
文字一个像素都不会动**。按钮从两个变一个、变零，中心位置都不许跳。

- `WorldWorkbench.test.tsx` 里那条 `centres the strip on the whole bar, not on the strip plus its button`
  （约 `:620-645`）**必须保留且仍然绿**。它钉的是「按钮不是被居中那一层的后代」这个结构
- 那段注释一个字都不许丢

---

## 能证伪的测试（每一条都要能被指定的改法弄红）

改完**逐个做变异实验**，把「改成什么 → 哪条测试红」写进交付报告。只报「全绿」不算交付。

| 变异 | 必须变红的 |
| --- | --- |
| 把第 1 条那行提示语加回来 | 侧栏不再有这句话的断言 |
| 高亮条件从 `kind === "one"` 放宽到也覆盖 `several` | 「两个节点对时间有分歧时不高亮任何一行」 |
| 把 `aria-current` 挂到所有行 | 「只有光标对应的那一行有 `aria-current`」 |
| 竖线挂到 `NodeTree` 最外层 `div` 而不是 button | 「高亮不罩住子树」 |
| 去掉当前页那道门（恢复成两条都算） | 「创作页一条提醒都没有」+「世界观页只有一条」 |
| 把 drift 改回数组并 push 两条 | 同上 |
| 把「只有拨走了才显示按钮」去掉 | 既有的两条（`queryByLabelText(…回到此刻)` 为 null） |
| 把按钮挪进被居中那一层 | `centres the strip on the whole bar…` |

新用例至少覆盖：

- 世界观页与时间轴页**同时**都拨走了 → 在世界观页上只有一条 ⚠、一颗按钮；
  切到时间轴 pane → 只有另一条、另一颗。**这条是整改的核心，必须有**
- 创作页 → `queryByText(/正在查看/)` 为 null、`queryByLabelText(/回到此刻/)` 为 null，
  但「◷ 此刻 X」还在
- 计划页的树 pane → 同样都为 null
- 光标所在段落有唯一对应节点 → 树里那一行有 `aria-current`，别的行没有
- 两个节点对时间有分歧 → 一行都没有 `aria-current`，也没有任何 dialog 弹出
- 光标那一章没有任何节点覆盖 → 一行都没有 `aria-current`，**且没有任何提示块**

## 验证

```
cd frontend && npm run verify       # api:check && typecheck && test:run && build
```

`npm run verify` 全绿 **且** 上面那张变异表逐条验过，才算做完。

## 交付

做完提交到 `wtw-fe-ui3`，**不合并、不推 main**。
`worker_done` 里给：提交 hash、变异表的实测结果、以及任何你按 `ask` 之外自己定的小事。

---

## 公共部分（与前几波同，逐条照办）

### 与你无关的报错：抄一句报上去，别动手

终端上会冒出各种与你的任务无关的报错——MCP 连不上、配额打满、后台工具要你重启进程。
**判据一句话：这条报错是不是你被派来做的那件事？** 不是的话：**抄一句原文报上来，接着干自己的活。**
不要 kill 进程、不要跑修复命令、不要重启任何东西。**抄原文，别转述。**

### `worker_done` 发不出去时怎么办

`orca orchestration send` 用双引号内联时**反引号里的东西会被 shell 当命令执行**。
正确写法：正文先写进带引号的 heredoc 文件，再 `--body "$(cat 文件)"`。

**重试两次还发不出去就停下**，改成：把结论写进终端、**第一行写提交 hash**、
一句话说清做完了什么、然后停在那里。协调者靠巡检分支收活。反复重试只会让你看起来还在干活。

### 其它

- **只准动上面列的文件**
- **禁止执行** `orca orchestration run-create` / `run-use` / `run-current`
- **有问题走 `orca orchestration ask` 阻塞提问**，不要「先按自己的想法做着回头再说」
- **上浮只传路径 / 状态 / 决策 / blocker，10 行以内**，不要贴代码、diff、终端日志、测试输出
- 心跳 20 分钟一次
