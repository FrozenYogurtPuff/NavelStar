import type { CSSProperties } from "react";
import type { Appearance } from "../appearance";

/**
 * 右边协作栏和中间那一块交换位置（`appearance.panesSwapped`，作者 2026-10-01：「点击后侧边协作栏与中心区域交换位置，方便用户在与ai
 * 对话时集中精力看中央部分」）的摆法。三页（创作 / 故事计划 / 世界观）每一页那一行都是「（左栏）｜中间那一块｜协作栏」，交换后是
 * 「（左栏）｜协作栏｜中间那一块」。
 *
 * ## 换的是摆法，不是 DOM 次序
 *
 * 用 flex 的 `order` 换左右，DOM 里谁先谁后一个节点都不动。~~按 key 重排 DOM~~：React 重排就是把节点摘下来再插回去，代价是具体的
 * ——正文那一格是 contenteditable，摘下来插回去光标、选区当场丢，焦点掉回 `<body>`；每个滚动区的位置清成 0（`CollabDock.tsx` 头上
 * 「搬节点的两个代价」记的就是这一条）。`order` 只改画在哪，什么都不丢。
 *
 * **代价照实记**：Tab 走的是 DOM 次序。换过之后从章树按 Tab，先到右边那一块、再到中间的协作栏，和眼睛看的先后不一致。
 *
 * ## 宽度跟着位置走，不跟着内容走
 *
 * 换过之后中间那一格（协作栏）`flex: 1`，右边那一格（原来中间的）是 `rightWidth`——作者要「集中精力看中央部分」，协作栏换到中间就要
 * 变宽，原来中间的缩到右边。于是 `rightWidth` 的意思从「协作栏多宽」变成「右边那一格多宽」：拖那条线、上下限（`RIGHT_RANGE`）、
 * 给中间让出 520px（`fitWidths`）都照旧对着它，一行不改。窗口窄到放不下时也照旧：两边那两格守着自己的宽度，挤的是中间那一格
 * （这时是协作栏）。
 *
 * 左栏（创作页的章树、世界观页单编时左边那条清单）不带 `order`（默认 0），一直在最左边。
 */

/** 中间那一块（创作页正文那一列、故事计划页 / 世界观页那一页的主体）。没换时不给行内样式：照旧是它自己类名上的 `flex-1`。 */
export function centerPaneStyle(
  appearance: Pick<Appearance, "panesSwapped" | "rightWidth">,
): CSSProperties | undefined {
  if (!appearance.panesSwapped) return undefined;
  return { order: 2, flex: "none", width: appearance.rightWidth };
}

/** 协作栏（`UnifiedSidebar` 那一格）。没换时是 `rightWidth` 宽；换了是中间那一大块。 */
export function collabPaneStyle(
  appearance: Pick<Appearance, "panesSwapped" | "rightWidth">,
): CSSProperties {
  if (!appearance.panesSwapped) return { width: appearance.rightWidth };
  return { order: 1, flex: "1 1 0%", minWidth: 0 };
}
