import type { CSSProperties } from "react";

/**
 * 右边协作栏和中间那一块交换位置（`appearance.panesSwapped`，作者 2026-10-01：「点击后侧边协作栏与中心区域交换位置，方便用户在与ai
 * 对话时集中精力看中央部分」）的摆法。三页（创作 / 故事计划 / 世界观）都换：每一页那一行都是「（这一页自己的左栏）｜中间那一块｜
 * 协作栏」，交换后是「（左栏）｜协作栏｜中间那一块」——**左栏留在最左边**，换的只是它右边那一大块和协作栏。
 *
 * ~~只在创作页换~~（CONTROL 2026-10-01 第一次返修）——作者否了：「另两页不能支持吗？？」。那两页换过去之后主体挤在 316 里没法用
 * （第一版截图：世界观总览的卡整张看不见），靠两件事解决：
 *
 * - **换过去以后右边那一格单独记一个宽度**（`appearance.rightWidthSwapped`，默认窗口宽的一半，`defaultSwappedRightWidth`）：
 *   没换时右边放的是协作栏，316 合适；换过去放的是主体，沿用 316 就挤坏了。拖线时换没换各改各的。
 * - **自带左栏的页面，那一条留在最左边**：创作页的章树、故事计划各视图左边那条（故事线 / 卷与章 / 时间轴的清单）、世界观的清单。
 *   时序图没有左栏，整块换。
 *
 * ~~右边那一格里还是放不下（故事线那一格的主列 + 详情最少 768）就照原来的规矩横向滚~~（作者 2026-10-01：「没有考虑过被压缩到较小比例
 * 的情况」）：各视图换过去以后按右边那一格自己的宽度排，窄了换紧凑摆法，窄到放不下糊上（`paneFit.ts`）。
 *
 * ## 换的是摆法，不是 DOM 次序
 *
 * DOM 里谁先谁后一个节点都不动。~~按 key 重排 DOM~~：React 重排就是把节点摘下来再插回去，代价是具体的——正文那一格是
 * contenteditable，摘下来插回去光标、选区当场丢，焦点掉回 `<body>`；每个滚动区的位置清成 0（`CollabDock.tsx` 头上「搬节点的两个
 * 代价」记的就是这一条）。只改画在哪，什么都不丢。两种摆法：
 *
 * - **创作页**：那一行本来就是「章树｜正文那一列｜协作栏」三个兄弟，用 flex 的 `order` 换后两个（`centerPaneStyle` /
 *   `collabPaneStyle`）。
 * - **故事计划页、世界观页总览**：这两页的左栏不是那一行的直接孩子——它埋在主体里面（故事计划那一块 > 某一视图 > 左栏 + 主列……），
 *   `order` 够不着。换过时那一行改成三列的网格（`swapRowStyle`：左栏 auto｜协作栏 1fr｜右边那一格），中间隔着的那几层包装
 *   `display: contents`（`swapThroughStyle`，自己不出盒子，孩子直接排进那一行的网格），左栏、右边那一块各自认一格（`swapCellStyle`
 *   套在外面那一层上：没换时它自己也是 `contents`，不出盒子、原来的排版一个像素不变）。~~大纲那一页顶上还有一条「大纲 · N 字」的抬头，
 *   换过时落在右边那一格的顶上（`head` 那一格）~~——那一条作者 10-06 让去掉了（「去掉这一栏」），`head` 那一格随它一起拿掉。
 * - **世界观页单编参考资料**：那一行本来就是「清单｜单编｜协作栏」三个兄弟，同创作页用 `order`。
 *
 * **代价照实记**：Tab 走的是 DOM 次序。换过之后从左栏按 Tab，先到右边那一块、再到中间的协作栏，和眼睛看的先后不一致。换过时
 * 故事计划页 / 世界观总览那几层包装是 `contents`，它们自己的底色、滚动不在了：世界观总览的清单、设定卡换过时各自滚（没换时是一起滚），
 * 单编进出时记的那个「总览滚到哪」也就不起作用。
 *
 * ## 宽度跟着位置走，不跟着内容走
 *
 * 换过之后中间那一格（协作栏）占剩下那一大块，右边那一格（原来中间的）是右栏宽——作者要「集中精力看中央部分」，协作栏换到中间就要
 * 变宽。拖那条线、上下限（`RIGHT_RANGE`、`rightMaxWidth` 的窗口 70%）、按这一刻的窗口夹（`fitWidths` / `effectiveRightWidth`）都对着
 * 「此刻右边那一格」那个宽度（换没换各一个）。窗口窄到放不下时也照旧：两边守着自己的宽度，挤的是中间那一格（这时是协作栏），挤小了盖
 * 模糊（`centerSqueeze.ts`）。
 *
 * ## 右边那一格的宽度走 CSS 变量
 *
 * 换到右边的是各页的主体，都是大组件。宽度要是写成数，它们就得订阅整份程序设置，拖栏宽时每一帧整页重画、正文每一帧重量一趟节拍标签。
 * 所以数只写在三页外面那一层（`CollabDock` 的根，它本来就订阅、而且重画时不带着三页重画）上的 `--pane-right-width`（已经按窗口夹过，
 * `effectiveRightWidth`），这里只引用变量；各页只订阅「换没换」那一位（`usePanesSwapped`）。
 */

/** 三页外面那一层（`CollabDock` 的根）上写着的「右边那一格多宽」。 */
export const PANE_RIGHT_WIDTH_VAR = "--pane-right-width";
/** 脱开 `CollabDock` 单独挂的时候（测试里单挂一页）变量不在，按换过时的默认宽度（窗口一半）摆。 */
const RIGHT_WIDTH = `var(${PANE_RIGHT_WIDTH_VAR}, 50vw)`;

/**
 * 同一层上写着的「协作栏底边要让出多高」：底栏压在协作栏上时（`collabUnderDock`）是底栏的高度，别的时候是 0。协作栏底下那两个
 * 滚动区（对话那一片 `CollabPane`、目录 `CollabHistory`）照它垫底边，同各页滚动区垫 `--collab-dock-space`。
 */
export const PANE_DOCK_SPACE_VAR = "--collab-pane-dock-space";

/** 创作页正文那一列、世界观页单编那一块（那一行的直接孩子）。没换时不给行内样式：照旧是它自己类名上的 `flex-1`。 */
export function centerPaneStyle(panesSwapped: boolean): CSSProperties | undefined {
  if (!panesSwapped) return undefined;
  return { order: 2, flex: "none", width: RIGHT_WIDTH };
}

/**
 * 协作栏（`UnifiedSidebar` 那一格）。没换时是右边那一格（按窗口夹过的那个宽）；换了是中间那一大块——创作页那一行是 flex（`order` +
 * `flex: 1`），故事计划 / 世界观总览那一行是网格（`gridArea`）。两样都写上，各自那一种排法只认自己那一样。
 */
export function collabPaneStyle(panesSwapped: boolean, rightWidth: number): CSSProperties {
  if (!panesSwapped) return { width: rightWidth };
  return { order: 1, flex: "1 1 0%", minWidth: 0, minHeight: 0, gridArea: "collab" };
}

/**
 * 故事计划页、世界观页总览那一行（`flex min-h-0 flex-1 overflow-hidden`）。换过时是三列的网格：左栏（自己多宽就多宽，没有就是 0）｜
 * 协作栏（剩下的）｜右边那一格（`--pane-right-width`）。~~顶上还有一行给大纲的抬头~~（那一条 10-06 去掉了），一行到底。
 */
export function swapRowStyle(panesSwapped: boolean): CSSProperties | undefined {
  if (!panesSwapped) return undefined;
  return {
    display: "grid",
    gridTemplateColumns: `auto minmax(0, 1fr) ${RIGHT_WIDTH}`,
    gridTemplateRows: "minmax(0, 1fr)",
    gridTemplateAreas: '"rail collab center"',
  };
}

/** 那一行和左栏 / 右边那一块之间隔着的那几层包装：换过时 `display: contents`，孩子直接排进那一行的网格。 */
export function swapThroughStyle(panesSwapped: boolean): CSSProperties | undefined {
  return panesSwapped ? { display: "contents" } : undefined;
}

export type SwapCell = "rail" | "center";

/**
 * 套在左栏 / 右边那一块外面的那一层。**没换时它是 `contents`**：不出盒子，里面那一块照旧是原来那个容器的孩子，排版一个像素不变。
 * 换过时它认网格里的那一格，是一个一格的网格，里面那一块填满它：
 *
 * - `scroll: "self"`（默认）：里面那一块自己会滚（时间轴的清单和详情、时序图）——高度给死成这一格的高，它照旧自己滚。
 * - `scroll: "cell"`：里面那一块原来是靠外面那层滚的（世界观总览的~~清单和~~设定卡：没换时~~两列~~清单和它一起在 `world-list-scroll` 里滚），
 *   换过时外面那层是 `contents`，就由这一格滚；里面那一块至少和这一格一样高（底色铺到底）。~~内容长了就撑高~~：撑不高（10-11 量的：一格
 *   795 高、卡连底边余量 1116 高，里面那一块量出来 795——`minmax(100%, max-content)` 那一行在定了高的这一格里没有余下的空间可长），卡
 *   溢出它往下长，照样是这一格滚。所以**挤窄要糊这一格，不糊里面那一块**（`centerSqueeze.ts` 的 `squeezeProps`）。世界观的清单 10-12 起
 *   是 `LeftRail`（能拖宽），不再套这一层：这一层会滚，拖动边会跟着滚走、右沿探出去的那一截被它裁掉；它直接认格（`swapPlaceStyle`），
 *   自己里面那一层滚。
 *
 * ~~`width` 给左栏：原来那几条左栏的宽是网格的列宽给的，到了这一行的 `auto` 列里要自己说~~——10-12 起左栏都是 `LeftRail`，宽度它自己写
 * （共用的 `leftWidth`），最后一个写死宽度的（世界观清单 340）也改了（作者 10-12：「世界观的页面也这样改下啊」），这个参数没人用了，拿掉。
 */
export function swapCellStyle(
  cell: SwapCell,
  panesSwapped: boolean,
  options: { scroll?: "self" | "cell" } = {},
): CSSProperties {
  if (!panesSwapped) return { display: "contents" };
  const byCell = options.scroll === "cell";
  return {
    gridArea: cell,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: byCell ? "minmax(100%, max-content)" : "minmax(0, 1fr)",
    minWidth: 0,
    minHeight: 0,
    overflow: byCell ? "hidden auto" : "hidden",
  };
}

/**
 * 直接认一格、不另套一层：那一块自己就是会滚的竖条，或者里面那一层会滚的竖条（故事线、卷与章、世界观总览那几条左栏，大纲的右边那一块）。
 * ~~或者是一条不滚的抬头（大纲的「大纲 · N 字」）~~（10-06 去掉了）。没换时不给行内样式；换过时认网格里那一格。~~`width` 同
 * `swapCellStyle`~~（拿掉了，见那一处）。
 */
export function swapPlaceStyle(cell: SwapCell, panesSwapped: boolean): CSSProperties | undefined {
  if (!panesSwapped) return undefined;
  return { gridArea: cell, minWidth: 0, minHeight: 0 };
}

/*
  ## 底下那几样浮层跟着中间那一格走

  底部协作栏（输入框）、它收起后那颗、~~浮窗按钮~~**跟着中间那一格**（CONTROL 2026-10-01 返修）：没换时中间是正文那一列（或那一页的主体），
  在它底下（从来如此）；换过以后中间是协作栏——对话在中间，输入框就在对话底下。~~换过以后跟着正文那一列去右边~~：第一版那样摆，对话
  在中间、输入框在右下角一条 204px 的窄栏里，两个下拉折成两行。

  中间那一格不管是谁，左右两边都是「左栏右沿」和「右边那一格的左边」，所以这几样换不换位置摆法都一样：底栏 `left: leftWidth`、
  `right: 右栏宽`（三页同一组坐标，切页不跳，从前就是这样）。只有一种例外：**中间那一格挤小糊上了**（`centerSqueeze.ts`），就挪到右边
  那一格（`right: 0`、`width: 右栏宽`）——留在中间是一条糊着的窄缝，输入框窄到打不了字。规矩合起来就是「跟着中间那一格，中间糊了就去
  右边」，判它只看 `useCenterSqueezed()` 那一位。

  ~~浮窗按钮为什么跟输入框、不跟正文：它摆在「底栏上方 24px、主内容区左下角」，和底栏（底边正中）、收起后那颗（右下角）是按同一块地方
  排开、互不相叠的一组；跟着正文去了右边那一格，它就悬在一块底下什么都没有的地方、还白白垫着底栏那么高。~~——作者 10-11 把它挪到了
  窗口左下角（「现在在正文区域左下角还是有点遮挡，应默认移动到左侧栏左下角」），不再跟着中间那一格，见 `FloatWindows.tsx` 文件头
  「摆在哪」。唯一还会碰上的是年表换过位置：没有左栏，协作栏从窗口左边铺起，按钮让到它上面。

  协作栏两个滚动区底边要垫底栏那么高（`PANE_DOCK_SPACE_VAR`），当且仅当底栏压在协作栏上：换过且中间没糊（协作栏在中间、底栏在它
  底下），或者没换但中间糊了（底栏挪去了右边那一格，那一格是协作栏）——也就是「换没换」和「糊没糊」恰好一真一假。
*/
export function collabUnderDock(panesSwapped: boolean, centerSqueezed: boolean): boolean {
  return panesSwapped !== centerSqueezed;
}
