# 浏览器支持：caniuse ≥ 95%，不到就兜底

> 作者 2026-10-20：「支持到多旧的浏览器：你先不着急改，验证下现在用的特性是否在 caniuse >= 95% 的范围内，或对于不支持的特性是否
> 准备了 polyfill。如果绝大多数都可以的话，就按照这个标准来。」
>
> CONTROL 同一天核过 local-29 的包：绝大多数 ≥ 95% 或已经有特性检测 + 兜底，于是定下这个标准，补齐了不到线、又会坏事的三处。

---

## 标准

1. 用到的每一样 CSS / JS 特性（含依赖打进包里的），**caniuse 全球「完整支持」≥ 95%** 才能直接用。
2. 不到 95% 的，要有**特性检测 + 兜底**（或 polyfill）。不认的浏览器里要么照样能用，要么只是样子退回默认、什么都不坏——后一种要能说清楚
   「退回默认是什么样、为什么不坏事」。
3. **兜底那条路 e2e 要走一遍**。CI 里跑的 Chromium 什么都认，兜底那条路得在页面上把那一样「变成不认」才走得到：
   - 在页面脚本跑之前挂上（`page.addInitScript`），同不认的浏览器一打开就是那个样子；
   - 拦的是浏览器特性，**不拦请求**（e2e README 第 1 条不许 `page.route` / MSW / fetch 打桩）；
   - 同一条用例原路（真认）也跑一遍：兜底不许把原路换掉。认的浏览器一个像素不变。
   - 现成的几手在 `frontend/e2e/lib/browserFallbacks.ts`：`withoutEachLine`、`withoutScrollEnd`、`withIndent`。
4. 特性检测要检测**这一处实际要用的那一样**：`CSS.supports(...)`、`"onscrollend" in el`、读算出来的样式（`getComputedStyle`）。

## 已经兜底的三处（10-20）

| 特性 | 全球 | 不认的浏览器里会怎样 | 兜底在哪 | e2e |
|---|---|---|---|---|
| `text-indent: … each-line`（正文首行缩进） | ~88%（Chrome 146、Firefox 121 起） | 整条声明丢掉，设几字都不缩进 | `PlainTextManuscript.tsx`：`supportsEachLineIndent` → 每段开头一个不含字、高 0 的行内占位（`paragraphIndentStyle`），diff 视图同一份 | `browser-fallbacks.spec.ts`「首行缩进 2 字」两遍；`inline-edit-proposal.spec.ts`「正文那一条」兜底下再跑一遍 |
| `field-sizing: content`（大纲节点标题那一格） | ~87%（Firefox 152、Safari 26.2 起） | 停在 `rows={1}` 一行高、`overflow-hidden`，长标题只露第一行；停在 `cols` 那 20 个字宽，短标题把后面的小标签挤到下一行（10-21 标题先排之后） | `fieldSizingFallback.ts`：读算出来的 `field-sizing` 不是 `content` 就先写宽（`width: true`：`white-space: pre` 下量 `scrollWidth` + 光标 2px，空的按占位字给 em）、再按 `scrollHeight` 写高度，宽度变了重写 | `browser-fallbacks.spec.ts`「大纲节点标题」、`outline-title-first.spec.ts`「不认 field-sizing」（都是注入样式压成 `fixed`） |
| `scrollend`（对话里跳轮次之后的落点校正） | ~90%（Safari 26.2 起） | 只有「回到前台」那一下校正 | `JumpRail.tsx` 的 `useRoundJumps`：没有 `onscrollend` 时滚动停 `SCROLL_IDLE_MS` 当停下，走同一个 `settle` | `browser-fallbacks.spec.ts`「跳到第 8 轮」两遍 |

首行缩进那个占位的形状是在真 Chromium 151、真 Firefox 109 里几种做法并排试出来的（`PlainTextManuscript.tsx` 的 `paragraphIndentStyle`
抬头）：别改成 `contenteditable="false"`、别改成给一段字包一层带内边距的 `<span>`，那两种光标 / 回车都会出错。

`field-sizing` 别的几处（摘要两格、设定卡描述 `TensedEditor`、`AgentPicker`）不认时退回「最矮那一档 + 框里滚」或原生下拉的量法，字都看得到，
没有兜底，也不用。

## 贴着线过的（这次不动，再往上加用量前先想一想）

oklch 主题色 95.1%（没兜底）、`@property` 95.5%、容器查询 95.8%、`:has()` 95.9%、`inert` 96.4%。

不到 95%、但只影响样子的（不认就退回默认样子，不坏）：`accent-color`、`text-wrap: balance`、`mix-blend-mode`、滚动条样式、`ui-*` 字体名、
`content-visibility`。

已经先判再用的：`color-mix()` 全在 `@supports` 里带纯色兜底；`caretPositionFromPoint` 退 `caretRangeFromPoint`；`CSS.highlights`、
`navigator.userAgentData`、React 自己用的 Navigation API 都先判再用。

## 怎么核

CONTROL 的核查脚本在 `tools/control/browser-audit/`（12-08 进库；10-20 那一次的结果留在 `.worktree/control-tools/browser-audit/`。`README.md` 写了怎么重跑：doiuse 认得的 CSS、doiuse 认不出
的新写法、打包后 JS 里 < 95% 的 API 名字）。`ff109-probes/` 是在真 Firefox 109 / 158 里点的探针。加一样新特性之前，先在 caniuse 查一下全球
「完整支持」那一栏。
