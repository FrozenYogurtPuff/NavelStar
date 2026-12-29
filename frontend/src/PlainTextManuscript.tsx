import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  CHARACTER_COUNT_RULE,
  defaultBeatColor,
  manuscriptCharacterCount,
  manuscriptParagraphRanges,
  paragraphIndexAt,
  paragraphSpanByNumber,
  type ManuscriptParagraphRange,
} from "./manuscript";
import {
  NO_BANDS,
  NO_BEAT_LABELS,
  type LiveBand,
  type LiveBeatLabel,
  type LiveFaint,
} from "./liveShadow";
import { DIFF_SIDE, diffTint, markClass } from "./diff";
import { startAutoScroll } from "./dragAutoScroll";
import { useDataColor } from "./theme/dataColor";
import { editorLayoutStamp, editorOffsetOf, editorPointAt, editorText, editorTextLength } from "./editorOffsets";
import { editEndingAt, lineAround, mapSelection, mergeTyping, pastedText, plainText, textChangeSpan } from "./textChange";
import type { TextEdit } from "./findReplace";
import { FONTS, useAppearance, type Appearance } from "./appearance";
import { textMetrics } from "./textLayout";
import type { HeaderCover } from "./variants/headerRevealHook";
import type {
  BeatRangeUpdate,
  BeatTextRange,
  ManuscriptSelection,
  WritingTarget,
} from "./types";

/**
 * 节拍浮标签要落在正文两行之间的空隙里。下面两个数是在**真浏览器**里量的
 * （headless chromium 1228 + 真 webfont 自托管，不是拿 line-height 推的）：
 *
 * - 正文 `text-[20px] leading-[2.15]`（见下面编辑器那个 div）→ 行盒 43px；
 * - 字形盒（ascent+descent）：Noto Serif SC 实测 **29px**，掉回 Songti SC 是 28px；
 * - 行间真空隙 = 行高 − 字形盒 = 43 − 29 = **14px**（回退字体下反而宽 1px，取窄的）。
 *
 * **2026-09-29 在真产品页面上重量过一遍**（正文换成自带的 `Noto Serif SC Variable` / `Noto Sans SC Variable` 那一笔，
 * 见 `appearance.ts` 的 `FONTS`）：20px 下两份自带字体的字形盒都是 29、行盒 43，标签下沿离字形盒顶 1px、离油墨 7.0 / 7.2px；
 * 28px 字形盒 40，离字形盒顶 4px。**这几个数不用改**——倒是 09-13 到 09-29 之间正文其实一直掉在 Songti SC（28）上，
 * 那段时间「29」反而不是屏幕上的样子。16px 那一档 12px 高的标签比行间空隙（宋 11.4 / 黑 10.4）高，下沿压进字形盒 0.5px，
 * 离油墨还有 3.9 / 5.1px；这 0.5px 改前改后一样，由下面的公式定，不是换字带来的。
 *
 * 还有一件不量就会认错的事：`visual.rects[0].top` 来自 `Range.getClientRects()`，
 * 而它给的 rect 高实测就是 29 = **字形盒**，不是 43 的行盒。所以 `rects[0].top`
 * 是这一行的**字形盒顶**，空隙是 `[top − 14, top]`，中点落在 `top − 7`。
 *
 * 标签本体 `text-[11px] py-0 leading-[12px]` 实测高 12px：居中放进 14px 的空隙，
 * 上下各余 1px，实测油墨间距上 7.06px / 下 7.17px——两边一样宽。
 * 原来写的 `top - 22` 是把 22px 整个顶进 14px 的空隙里：往上啃掉上一行字形盒 8px
 * （油墨只剩 2.71px），下沿贴死自己这行的字顶。作者看到的「压着上一行」就是它。
 *
 * 量法与原始数据在
 * `docs/tasks/archive/2026-09/08-30-beat-range-drag-in-adjust/research/label-gap-measure.md`。
 */
const BEAT_LABEL_HEIGHT = 12;

/**
 * 正文那一列的排版变了（栏宽、样式、字体）之后，等这么久里不再变才重量一次。拖栏时每一帧都在变，逐帧量是几十上百次；100ms 在
 * 拖动中的一帧（16ms）之上、在松手后作者看得出「慢了」之下。见 `PlainTextManuscript` 里挂 `ResizeObserver` 那一段。
 */
export const REMEASURE_SETTLE_MS = 100;

/*
 * 上面那几个数都是**在 20px 这一个字号上量的**。2026-09-20 起字号是作者自己挑的
 * （`appearance.ts` 的 `fontSize`，~~16–28~~ 11-19 起 12–48 手填），所以它们全部改成按字号算的比例（11-19 起再按行距算，`textLayout.ts`）：
 *
 * - `MANUSCRIPT_LEADING` 行高倍数，没动，20 × 2.15 = 43 就是量到的那个行盒；
 * - `GLYPH_RATIO` 字形盒占字号的比例，29 / 20 = 1.45，量出来的那两个数的比；
 * - 于是行间真空隙 = 字号 × (2.15 − 1.45) = 字号 × 0.7，在 20px 上正好还是 **14**。
 *
 * **不留 `const … = 14`**：留着的话作者把字号调到 28，节拍标签会照 14px 的空隙去摆，
 * 而那里的空隙已经是 20px——标签会偏上 3px，屏幕上看着像贴着上一行。写成比例，
 * 20px 这一档的数一个没变，别的档才跟着对。
 */
/*
 * ~~`MANUSCRIPT_LEADING` / `GLYPH_RATIO` 两个常数和 `manuscriptLineGap`、`manuscriptLineBox`、`manuscriptParagraphGap` 三个按字号算的式子写在这里~~——
 * 作者 11-19 的文本设置（行距、段前段后、段落间显示空行，单子 order-1119-layout-text B）以后，行盒、行间空隙、段与段之间多出来的那一道都不再只看字号：
 * 挪进 `textLayout.ts` 的 `textMetrics`，这几个数原样跟过去（「1.5 倍行距」就是原来的 2.15，升级上来一个像素不变）。下面讲的「行间那道空隙」「段与段之间
 * 多出来的那一道」是怎么来的、为什么是这个形状，照旧成立。
 *
 * 段落之间比行与行之间**多出来**的那一道空隙（来历）：作者 2026-09-20：「现在行间距与段落间距的间距相同，看不出哪一行是换行，哪一行是 line wrap。」
 * ——他那本从 TXT 导进来的书**是单个 `\n` 分段**，而 `white-space: pre-wrap` 把一个 `\n` 画得和一次自动折行一模一样，所以整本书没有一处看得出段落。
 * 正文的字号与行高**写在行内样式上**，不走 `text-[20px] leading-[2.15]` 那两个类：占位的高度是从这两个数算出来的，三个数必须出自同一处；而且 jsdom
 * 不认样式表、只认行内样式，「段间距 > 行间距」那一条因此能在单元测试里读计算样式比出来。
 */

/**
 * 「一个 Enter 就是新的一段」——和 `manuscript.ts` 的 `manuscriptParagraphRanges` 同一刀，
 * 同一个正则。两处各写一刀的话，画出来的段和节拍吸附认的段迟早对不上。
 */
const PARAGRAPH_SEPARATOR = /\n(?:[\t ]*\n)*/g;

/**
 * 段与段之间塞的那个**不含一个字**的占位。
 *
 * 为什么是这个形状（在真浏览器里试过才定的）：`display:inline-block` + `width:0` +
 * `vertical-align:top`，高度比行盒高出一道空隙。它以行内盒的身份参与那一行的行盒计算，
 * 把行盒从 43 顶到 57，多出来的 14px 落在**这一段最后一行的下面**——正是段间距该在的
 * 地方。
 *
 * **关键是它不含文字**，所以取字的三条路一条都不受影响：`innerText`、`textContent`、
 * `Range#toString()` 三个都实测原样round-trip。也就是说
 * `normalizeEditorText` / `rangeOffset` / `domPointAtOffset` **一个字都不用改**——正文的
 * 偏移量换算是这个仓库里最不该被顺手动的东西，这一条绕开了它。
 */
function paragraphGapNode(gapHeight: number): HTMLElement {
  const spacer = document.createElement("span");
  spacer.dataset.paragraphGap = "";
  // 读屏器不该在两段之间念出一个空元素来。
  spacer.setAttribute("aria-hidden", "true");
  const style = paragraphGapStyle(gapHeight);
  spacer.style.display = style.display;
  spacer.style.width = style.width;
  spacer.style.height = style.height;
  spacer.style.verticalAlign = style.verticalAlign;
  return spacer;
}

/**
 * 占位的样子（形状的来历见 `paragraphGapNode` 抬头）。编辑器那一个（`paragraphGapNode`）和 diff 视图那一个
 * （`PreviewManuscript`）**读这同一份**：两处各写一份的话，段距在正文里改了、预览里还是旧的。
 */
export function paragraphGapStyle(gapHeight: number): { display: string; width: string; height: string; verticalAlign: string } {
  return { display: "inline-block", width: "0", height: `${gapHeight}px`, verticalAlign: "top" };
}

/**
 * 这一段字里哪几处要补占位：**单个 `\n` 分段**的那几个 `\n` 的下标（同 `renderEditorText`，同一个 `PARAGRAPH_SEPARATOR`）。
 * diff 视图（`PreviewManuscript`）拿它在同样的地方插同样的占位——不插的话，单个 `\n` 分段的书（作者那本）一进预览段落就挤成一片。
 */
export function paragraphGapOffsets(text: string): number[] {
  const at: number[] = [];
  PARAGRAPH_SEPARATOR.lastIndex = 0;
  let match = PARAGRAPH_SEPARATOR.exec(text);
  while (match !== null) {
    if (match[0] === "\n") at.push(match.index);
    match = PARAGRAPH_SEPARATOR.exec(text);
  }
  return at;
}

/**
 * 这个浏览器认不认 `text-indent: … each-line`（Chrome 146、Firefox 121 起；caniuse 全球约 88%，不到作者 10-20 定的 95%，
 * `docs/spec/frontend/browser-support.md`）。不认的浏览器把整条 `text-indent` 声明丢掉——设几字都不缩进（真 Firefox 109 里核过：
 * 样式里根本没有这一格）。那时走兜底：每段开头一个占位（`paragraphIndentStyle`）。
 */
export function supportsEachLineIndent(): boolean {
  return typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports("text-indent", "1em each-line");
}

/**
 * 不认 `each-line` 时，每一段开头（每一处强制换行之后、后面还有字的地方）那个**不含一个字**的占位：首行缩进的兜底。整块那一行的第一行
 * 照旧走 `text-indent`（不带 `each-line`，哪个浏览器都认）；回车敲出来的那一段在浏览器包的 `<div>` 里，`text-indent` 继承下去，也缩。
 *
 * 同段距那个占位（`paragraphGapNode`）一个道理：**不含文字**，`innerText` / `textContent` / `Range#toString()` 一个字不多，正文那串字和
 * 偏移换算一个字都不用改。形状是在真浏览器里一样一样试出来的（Chromium 151、真 Firefox 109，几种做法并排：点首字、点缩进那块空白、Home /
 * ⌘←、← / →、打字、输入法组字、退格、回车）：
 *
 * - `display: inline-block` + 宽 N em + **高 0**。高 0 是要紧的：Chromium 不把空的、零高的行内块当光标停靠处，光标、打的字、组字都落在它
 *   后面，八样和认 `each-line` 时一模一样。~~`contenteditable="false"`~~：光标掉到编辑区那个 `<div>` 上，字打到缩进外面。~~把一段字包进一层
 *   带左内边距的 `<span>`~~：回车分出来的那一段，`text-indent` 加上抄过去的内边距，缩进两倍。
 * - Firefox 109 有两处要补（`nudgeCaretPastIndent` / `clearIndentBeforeDelete`）：回到行首（Home、⌘←）光标停在占位**前面**，打的字落到缩进外；
 *   段首退格先删掉的是占位（缩进没了，再按一下才合段）。
 * - 粘贴进来的多段字、Firefox 回车改出来的 `<div>` 里的换行，当场不补占位，下一次重铺（换章回来）才有——同段距那个占位。缩进敲没了的
 *   那一段同理。占位落到了一行中间（合段之后）当场拿掉（`dropStrayIndents`），不留一截空白。
 */
export function paragraphIndentStyle(indent: number): { display: string; width: string; height: string; marginLeft: string } {
  // 悬挂缩进（作者 11-19 的文本设置，负数）：占位不占宽、往左拉回那几个字（左边整块已经多缩了这么多，`textMetrics` 的 `padLeft`），每段第一行就伸出去。
  return indent >= 0
    ? { display: "inline-block", width: `${indent}em`, height: "0", marginLeft: "" }
    : { display: "inline-block", width: "0", height: "0", marginLeft: `${indent}em` };
}

function paragraphIndentNode(indent: number): HTMLElement {
  const spacer = document.createElement("span");
  spacer.dataset.paragraphIndent = "";
  spacer.setAttribute("aria-hidden", "true");
  applyIndentStyle(spacer, indent);
  return spacer;
}

function applyIndentStyle(spacer: HTMLElement, indent: number): void {
  const style = paragraphIndentStyle(indent);
  spacer.style.display = style.display;
  spacer.style.width = style.width;
  spacer.style.height = style.height;
  spacer.style.marginLeft = style.marginLeft;
}

/**
 * 这一段字里哪几处要补缩进的占位：每一处分段（同 `PARAGRAPH_SEPARATOR`，连着的空行算一处）**后面**那个字的下标，后面没字了（整章收尾的换行）
 * 不补——补了会多画出一行空行来，认 `each-line` 的浏览器那里什么都没有。diff 视图（`PreviewManuscript`）拿它在同样的地方插同样的占位。
 */
export function paragraphIndentOffsets(text: string): number[] {
  const at: number[] = [];
  PARAGRAPH_SEPARATOR.lastIndex = 0;
  let match = PARAGRAPH_SEPARATOR.exec(text);
  while (match !== null) {
    const after = match.index + match[0].length;
    if (after < text.length) at.push(after);
    match = PARAGRAPH_SEPARATOR.exec(text);
  }
  return at;
}

/**
 * 正文那一套排版（「字」面板六项：字体、字号、宽度、背景、首行缩进、段距）落到样式上是哪几格。
 *
 * **编辑器和 diff 视图读这同一份**（作者 2026-09-28：「diff 应该跟随显示设置的调整改变呈现」）：live 预览时正文区整块换成
 * `PreviewManuscript`，~~它的字号行距是从正文那块照抄的（`font-serif text-[20px] leading-[2.15]`、`max-w-[760px]`、写死的底色墨色）~~
 * ——照抄的是「字」面板出现之前的那一份，作者调了字号、宽度、背景，一进预览就全回到默认，整章像换了一本书。
 *
 * - `surface`：滚动那一层的底色；
 * - `column`：正文那一列的最大宽度；
 * - `text`：字体、字号、行高、墨色、首行缩进，和段距（`--paragraph-gap`，给作者当场敲出来的那一段，见编辑器那一格）；
 * - `gap`：单个 `\n` 分段处那个占位（`paragraphGapStyle`）；
 * - `indent`：不认 `each-line` 的浏览器里每段开头那个缩进的占位（`paragraphIndentStyle`）；认的浏览器是 `null`，一个占位都不插。
 *
 * 首行缩进：认 `each-line` 照旧 `Nem each-line`，一个像素不变；不认就只写 `Nem`（缩整块的第一行），别的段靠 `indent` 那个占位。
 */
export function manuscriptLook(appearance: Appearance): {
  surface: CSSProperties;
  column: CSSProperties;
  text: CSSProperties;
  gap: ReturnType<typeof paragraphGapStyle>;
  indent: ReturnType<typeof paragraphIndentStyle> | null;
  metrics: ReturnType<typeof textMetrics>;
} {
  const eachLine = supportsEachLineIndent();
  const metrics = textMetrics(appearance);
  /* 文本之前 / 之后（悬挂缩进时左边再多那几个字）：编辑区本来左右各 4px（`px-1`），写进行内样式要连它一起写，不然把那 4px 盖掉。是 0 就不写，照旧走类。 */
  const pad = (chars: number) => (chars > 0 ? `calc(0.25rem + ${chars}em)` : undefined);
  return {
    // 底色、墨色：~~「字」里挑的那一档（`BACKGROUNDS`）~~——并进了主题的「正文纸面」（主题第 2 段）：纸面是调色板里那一格，挑了别的纸面时整栏是另一块区域
    // （`theme/engine.ts` 的 `paper`），这两格在那一块里另有值，墨色按纸面自己的深浅算。默认主题下还是原来那两个色（`#fffdf9` / `#302d2a`）。
    // `backgroundColor` 不写 `background`：行内的简写会把背景图那条规则（`background-image`，`theme/engine.ts` 的 `imageRules`）压掉。
    surface: { backgroundColor: "var(--c-fffdf9)" },
    // ~~`MEASURE_WIDTH[appearance.measure]` 三档~~：作者 11-19 起按 px 存一个数（`measureWidth`）。
    column: { maxWidth: appearance.measureWidth },
    text: {
      fontFamily: FONTS.find((one) => one.id === appearance.font)?.stack,
      fontSize: `${metrics.fontSize}px`,
      lineHeight: metrics.lineHeight,
      color: "var(--c-302d2a)",
      textIndent: metrics.textIndent !== 0 ? `${metrics.textIndent}em${eachLine ? " each-line" : ""}` : undefined,
      paddingLeft: pad(metrics.padLeft),
      paddingRight: pad(metrics.padRight),
      ["--paragraph-gap" as string]: `${metrics.paragraphExtra}px`,
    },
    gap: paragraphGapStyle(metrics.gapHeight),
    indent: eachLine ? null : paragraphIndentStyle(metrics.textIndent),
    metrics,
  };
}

/**
 * 字号（或段距）改了，**已经铺在屏幕上的那些占位要跟着改高**——而且只改它们的高，不重铺内容。
 *
 * 重铺一遍当然也对，但那会把光标丢掉（`renderEditorText` 之后要 `resetFocus`）。作者在
 * 正文里写着字、顺手把字号调大一档，光标不该因此跑掉。
 */
function retuneParagraphGaps(editor: HTMLElement, gapHeight: number): void {
  const height = `${gapHeight}px`;
  editor.querySelectorAll<HTMLElement>("[data-paragraph-gap]").forEach((one) => {
    one.style.height = height;
  });
}

/**
 * 把一章正文铺进编辑器：**文字一个不改**，只在段与段之间塞上面那个占位。
 *
 * ~~`editor.textContent = text`~~ 是它替下来的那一句。
 *
 * 只在「单个 `\n`」那种分段上补：分段处本来就有空行的（样例那本书、作者手敲的旧稿），
 * 空行自己已经占掉一整个行盒，段落早就看得出来，再补一道只会把正文撑散。
 */
function renderEditorText(
  editor: HTMLElement,
  text: string,
  /** 单个 `\n` 分段处那个占位多高（px，`textMetrics` 的 `gapHeight`）。 */
  gapHeight: number,
  /** 不认 `each-line` 时缩进几字（每段开头补 `paragraphIndentNode`）；认的浏览器是 `null`，不补。 */
  indent: number | null,
): void {
  editor.textContent = "";
  // 一次铺文里每段的排版相同。只在首次遇到分段时建样板，后面复制属性，省去逐段设置样式。
  let gapTemplate: HTMLElement | undefined;
  let indentTemplate: HTMLElement | undefined;
  PARAGRAPH_SEPARATOR.lastIndex = 0;
  let from = 0;
  let match = PARAGRAPH_SEPARATOR.exec(text);
  while (match !== null) {
    if (match.index > from) {
      editor.append(document.createTextNode(text.slice(from, match.index)));
    }
    if (match[0] === "\n") {
      gapTemplate ??= paragraphGapNode(gapHeight);
      editor.append(gapTemplate.cloneNode(false));
    }
    editor.append(document.createTextNode(match[0]));
    from = match.index + match[0].length;
    if (indent !== null && from < text.length) {
      indentTemplate ??= paragraphIndentNode(indent);
      editor.append(indentTemplate.cloneNode(false));
    }
    match = PARAGRAPH_SEPARATOR.exec(text);
  }
  if (from < text.length) {
    editor.append(document.createTextNode(text.slice(from)));
  }
}

/** 「字」里的首行缩进改了：已经铺着的缩进占位只改宽，不重铺（同 `retuneParagraphGaps`，重铺会把光标丢掉）。 */
function retuneParagraphIndents(editor: HTMLElement, indent: number): void {
  editor.querySelectorAll<HTMLElement>("[data-paragraph-indent]").forEach((one) => {
    // 回车（Firefox）在整章末尾补的那个 0 宽、不可编辑的占位（`paragraphBreakHTML`）不跟着缩：它只是让浏览器画出新的那一行。
    if (one.getAttribute("contenteditable") === "false") return;
    applyIndentStyle(one, indent);
  });
}

const isIndent = (node: Node | null | undefined): node is HTMLElement =>
  node instanceof HTMLElement && node.dataset.paragraphIndent !== undefined;

/** 这一处（DOM 里的一个点）紧挨着的后一个 / 前一个节点：文本节点中间不算挨着。 */
function nodeAfter(node: Node, offset: number): Node | null {
  if (node.nodeType === Node.TEXT_NODE) return offset >= (node.textContent?.length ?? 0) ? node.nextSibling : null;
  return node.childNodes[offset] ?? null;
}

function nodeBefore(node: Node, offset: number): Node | null {
  if (node.nodeType === Node.TEXT_NODE) return offset === 0 ? node.previousSibling : null;
  return offset > 0 ? (node.childNodes[offset - 1] ?? null) : null;
}

/**
 * 光标停在缩进占位**前面**（或里面）时挪到它后面：Firefox 109 回到行首（Home、⌘←）会停在那里，接着打的字落到缩进外面。两处在
 * 偏移里（`editorOffsets.ts`）是同一个数（占位不含字），挪了不改任何偏移，只改字落在哪。只挪折叠的光标；挪过返回 `true`。
 */
function nudgeCaretPastIndent(editor: HTMLElement, selection: Selection): boolean {
  if (!selection.isCollapsed || selection.anchorNode === null || !editor.contains(selection.anchorNode)) return false;
  const at = selection.anchorNode;
  const indent = isIndent(at) ? at : nodeAfter(at, selection.anchorOffset);
  if (!isIndent(indent) || indent.parentNode === null) return false;
  const next = indent.nextSibling;
  if (next !== null && next.nodeType === Node.TEXT_NODE) selection.collapse(next, 0);
  else selection.collapse(indent.parentNode, [...indent.parentNode.childNodes].indexOf(indent) + 1);
  return true;
}

/**
 * 段首退格 / 段尾 Delete 删的是**两段之间唯一那个换行**时（两段之间隔着空行的，删一个还剩一个，那一段照旧是一段、占位照留）：缩进的占位先
 * 拿掉，浏览器再删换行。不拿的话 Firefox 109 先删的是占位——缩进没了、段没合，要再按一下。
 */
function clearIndentBeforeDelete(editor: HTMLElement, key: "Backspace" | "Delete"): void {
  const selection = window.getSelection();
  if (selection === null || !selection.isCollapsed || selection.anchorNode === null || !editor.contains(selection.anchorNode)) return;
  const at = selection.anchorNode;
  const offset = selection.anchorOffset;
  if (key === "Backspace") {
    // 光标紧跟在占位后面，占位前面那一截字以一个（不是连着几个）换行收尾。
    const indent = nodeBefore(at, offset);
    if (!isIndent(indent)) return;
    const before = indent.previousSibling;
    const text = before !== null && before.nodeType === Node.TEXT_NODE ? (before.textContent ?? "") : "";
    if (text.endsWith("\n") && !text.endsWith("\n\n")) indent.remove();
    return;
  }
  // Delete：光标在段尾。要删的那个换行在它后面：同一个文本节点里剩下的正好是一个换行，或者后面那个文本节点正好是一个换行（中间可能隔着
  // 段距占位）；再后面紧跟一个占位。
  let node: Node | null = at.nodeType === Node.TEXT_NODE && offset < (at.textContent?.length ?? 0) ? at : nodeAfter(at, offset);
  if (node instanceof HTMLElement && node.dataset.paragraphGap !== undefined) node = node.nextSibling;
  if (node === null || node.nodeType !== Node.TEXT_NODE) return;
  const rest = (node.textContent ?? "").slice(node === at ? offset : 0);
  if (rest === "\n" && isIndent(node.nextSibling)) node.nextSibling.remove();
}

/**
 * 这个浏览器在正文里按回车，会不会把那一段前后两截各包进一个 `<div>`：**Firefox，所有版本**（CONTROL 10-20 在真应用里核过：local-29 和 88b7ad3，
 * Firefox 158 / 109）。原来那几个 `\n` 文本还留在里面，按 `innerText` 取字（`normalizeEditorText`）在块和块之间又多算一个换行——分出来那一段
 * **前后各多一个 `\n`**，作者刷新一下就看到平白多出两行空行；不认 `each-line` 的 Firefox 里分出来那一段首字还缩进两倍（`div` 继承了
 * `text-indent`，又带着占位）。Chromium 包的 `<div>` 取字是对的，照旧由它自己处理。
 *
 * 认的是引擎（UA 里的 `Firefox/`），不是特性：这是同一个特性在两个引擎里的编辑行为不一样，不真按一次回车测不出来。
 */
export function enterSplitsIntoBlocks(): boolean {
  return typeof navigator !== "undefined" && /\bFirefox\//.test(navigator.userAgent);
}

/**
 * Firefox 里按一次回车（或 Shift+回车）插进去的那一截：**同重铺出来的样子**（`renderEditorText`）——段距占位、一个 `\n`、缩进占位（不认
 * `each-line` 时）。认 `each-line` 时只在后面没字了才补一个 0 宽的缩进占位：块末尾那个 `\n` 后面什么都没有的话，浏览器不画出新的那一行，接着
 * 打的字落到换行前面（真 Firefox 158 量的：「卯。Y⏎」）。占位都不含字，正文那串字正好多一个 `\n`。
 *
 * 末尾补的那一个是 `contenteditable="false"`：~~可编辑的~~——真 Firefox 158 里接着打的字打进了它里面（光标放进它后面的文本节点也挡不住），缩进 2 字时
 * 那一段缩两倍（80px，占位是个行内块，里面又继承一份 `text-indent`）；不可编辑就打不进去（真 Firefox 158 并排量过）。只在 Firefox 这一路出现，Chromium
 * 里不可编辑的占位会让光标掉到编辑区上（`paragraphIndentStyle` 抬头），那边走不到这里。
 */
export function paragraphBreakHTML(gapHeight: number, indent: number | null, atEnd: boolean): string {
  let tail = "";
  if (indent !== null) tail = paragraphIndentNode(indent).outerHTML;
  else if (atEnd) {
    const line = paragraphIndentNode(0);
    line.setAttribute("contenteditable", "false");
    tail = line.outerHTML;
  }
  return `${paragraphGapNode(gapHeight).outerHTML}\n${tail}`;
}

/**
 * 回车（Firefox）插完以后，那一截以缩进占位收尾时：把光标放进紧跟着占位的那个文本节点开头（整章末尾没有就补一个空的）。~~停在占位后面那个空当~~：
 * 真 Firefox 158 接着打的字打进了占位里面（占位是个行内块，里面又继承一份 `text-indent`，认 each-line 时那一段缩两倍，换章回来才好）；Firefox 109
 * 光标停在占位里面。光标在文本节点里，两边打的字都落进那个节点。空的文本节点不含字，取字一个不多。
 */
function caretIntoTextAfterIndent(selection: Selection): void {
  const at = selection.anchorNode;
  if (at === null) return;
  const offset = selection.anchorOffset;
  const before = nodeBefore(at, offset);
  const after = nodeAfter(at, offset);
  const indent = isIndent(at) ? at : isIndent(before) ? before : isIndent(after) ? after : null;
  if (indent === null) return;
  let text = indent.nextSibling;
  if (!(text instanceof Text)) {
    text = document.createTextNode("");
    indent.after(text);
  }
  selection.collapse(text, 0);
}

/** 光标后面还有没有字（这一下回车是不是按在整章最末尾）。 */
function caretAtEnd(editor: HTMLElement, selection: Selection): boolean {
  if (selection.rangeCount === 0) return false;
  const rest = document.createRange();
  rest.selectNodeContents(editor);
  const at = selection.getRangeAt(0);
  try {
    rest.setStart(at.endContainer, at.endOffset);
  } catch {
    return false;
  }
  return rest.toString() === "";
}

/** 落在一行中间的缩进占位（合段、删掉一截之后）：拿掉，不留一截空白。行首 = 前面是换行、一个块、或者什么都没有。 */
function dropStrayIndents(editor: HTMLElement): void {
  editor.querySelectorAll<HTMLElement>("[data-paragraph-indent]").forEach((one) => {
    let before = one.previousSibling;
    while (before !== null && before.nodeType === Node.TEXT_NODE && before.textContent === "") before = before.previousSibling;
    if (before === null) return;
    if (before.nodeType === Node.TEXT_NODE && (before.textContent ?? "").endsWith("\n")) return;
    if (before instanceof HTMLElement && (before.tagName === "BR" || getComputedStyle(before).display === "block")) return;
    one.remove();
  });
}

/*
 * `ManuscriptSelection` 原来定义在这里。2026-09-09「协作 + 正在参考上三页」之后
 * 它由 session 存着（跨页要活下来），而 session 不该反过来 import 一个正文组件，
 * 所以形状搬去了 `types.ts`，说明也在那边。这里只用，不再是它的家。
 */

export type ManuscriptBeatBand = {
  id: string;
  title: string;
  range: BeatTextRange | null;
  colorIndex: number;
  color?: string;
  active: boolean;
};

type RelativeRect = {
  top: number;
  left: number;
  width: number;
  height: number;
};

type BeatVisual = ManuscriptBeatBand & {
  from: number;
  to: number;
  color: string;
  rects: readonly RelativeRect[];
  startHandle: { top: number; left: number; width: number };
  endHandle: { top: number; left: number; width: number };
  removeHandle: { top: number; left: number };
  startParagraphIndex: number;
  endParagraphIndex: number;
  paragraphCount: number;
  characterCount: number;
};

/**
 * live 那一条候选范围量出来的样子。
 *
 * 和 `BeatVisual` 分开一份，是因为它们是**两层**：真实色带画的是作品里现在的样子，
 * 候选画的是一条还没被采纳的提议。混进 `beatVisuals` 的话，「正在调整节拍」那一整套
 * （把手、浮标、点一下切过去）会连着候选一起长出来，而候选是拖不动也点不着的
 * ——它还不是一条真的节拍（prd：真实数据不随显示改变）。
 *
 * `rects` 为空 = 这一段在正文里量不出位置（空段、偏移落在节点外、浏览器一个矩形都不给）。
 * 照 L2 那条「定位不住就不画」处理：宁可不画，也不画一段位置是猜的色带。
 */
type LiveBandVisual = { band: LiveBand; rects: readonly RelativeRect[] };

type BeatDrag = {
  beatId: string;
  edge: "start" | "end";
  pointerId: number;
  paragraphs: readonly ManuscriptParagraphRange[];
  activeIndex: number;
  fixedParagraphIndex: number;
  previousOriginalSpan: { start: number; end: number } | null;
  nextOriginalSpan: { start: number; end: number } | null;
  previousRecoveryStart: number;
  nextRecoveryEnd: number;
  minimumParagraphIndex: number;
  maximumParagraphIndex: number;
  originalUpdates: readonly BeatRangeUpdate[];
};

type InitialBeatDrag = {
  beatId: string;
  /**
   * 接管这次按下的是哪一种模式。初始选区模式按下即成立一段；调整模式按下什么都不画，
   * 直到指针真的跨过段落才有草稿。分不出这两件事，调整模式下每一次点击都会先把范围闪成一段。
   */
  mode: "initial" | "adjust";
  pointerId: number;
  anchorParagraphIndex: number;
  /**
   * 按下点所在的段落，**没有**夹过。`anchorParagraphIndex` 是给范围算的，会被夹在
   * 「隔壁的隔壁」之间；而「点一下切节拍」要切的是手指真按在哪个节拍上，夹过之后
   * 点远处会切到边界那个节拍去。两个用途，两个数。
   */
  pressedParagraphIndex: number;
  paragraphs: readonly ManuscriptParagraphRange[];
  originalUpdates: readonly BeatRangeUpdate[];
  originalSpans: Readonly<Record<string, { start: number; end: number } | null>>;
};

/**
 * 一次性的「把这一段选中，并滚进视野」。
 *
 * ~~今天只有章内查找在驱它~~ 2026-09-12 起两处在驱它：章内查找，和底栏那条引用条（点它
 * 滚到被引用的那一处，作者：「点击下方引用区域时，会scroll到文本选区部分」）。章内查找那边：作者按 ↑↓ 换一处命中，选中要真的落在正文上，不是另铺一层
 * 高亮浮层——正文上已经有节拍色带在画了，两层会打架，而浏览器原生选区本来就是「当前
 * 这一处」最准的画法。
 *
 * `requestId` 是**承重**的，形状照 `WritingTarget`（`types.ts`）：同一处连按两次是
 * 两次请求，消费者拿 `handledRevealRef` 记住吃过哪一号。少了它，作者自己在正文里点
 * 一下挪开光标之后，任何一次重渲染都会把选区拽回那一处——那是一个动作，不是一份长期
 * 状态。
 */
export type ManuscriptReveal = {
  start: number;
  end: number;
  requestId: number;
  /**
   * **作者的手在别处，不许把选区放进正文**（章内查找：打字、输入法上屏、回车、点 ↑↓ / 区分大小写，都是手在查找框里的时候）。
   * 命中那一处由编辑器自己画（选区浮层，同焦点移走以后那一段选区的画法），记成这一层存着的选区、照样报上去（底栏引用条照旧
   * 印出那几个字），需要的话滚进视野；原生选区、焦点一样都不碰。
   *
   * 为什么要这一手：原生选区放进可编辑区，Chrome 会把焦点一起挪进来——查找框里接着打的字、按的回车就落进正文，换掉选中的命中
   * （10-14 真浏览器量的，main 13a296d 上「北衙」打着打着成了「衙衙」）。不给（底栏引用条、粘贴后放光标）照旧选中原生选区。
   */
  keepFocus?: boolean;
};

/**
 * 回复里的段落链接点过来（作者 10-21 转来的使用意见第 7 条：「第44章第77—94段」点一下跳到正文那几段，`agent/paragraphLinks.tsx`）：第 `from`
 * 到第 `to` 段（段号同 `read_chapter`，1 起）。`requestId` 同 `ManuscriptReveal`：同一处连点两次也是两次。
 */
export type ManuscriptJump = { from: number; to: number; requestId: number };

/**
 * 卡上 ↗ 进 live、退出以后回到原来那一处（作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」）：正文这一格登记「此刻
 * 滚到哪」的读法（`register`，卸掉时交 `null`），回去时滚回那一处（`restore`，每一号一次）。只有创作页正文那一格接它；浮窗里那几份不接。
 */
export type ManuscriptScrollMemory = {
  register: (read: (() => number) | null) => void;
  restore: { top: number; requestId: number } | null;
};

/** 跳过去之后第 `from` 段的头一行离滚动区顶上多远（同 `liveAnchor`、`landing.ts` 的 `LANDING_TOP`）。 */
const JUMP_TOP = 72;

/** 打字时光标下面至少留多少空白（`scroll-padding-bottom`，FINDWRITE 第 6 节）。 */
export const CARET_ROOM_BELOW = 120;
/** 那几段底色闪多久（毫秒）：先停一小会儿再淡掉，同协作栏跳到一轮落地那一下（`JumpRail` 的 `flash`、`CollabRound` 的 `flashRing`）。 */
export const PARAGRAPH_FLASH_MS = 1400;

/**
 * 跳过去的那几段闪一下：一行一块、满行高（同选区浮层的量法），颜色同正式页面那层淡黄（`::selection` 那一色，`multiply` 只染底）。走 Web
 * Animations、不走定时器（不认的浏览器才退回定时器），放完就撤，什么都不留。不吃指针、不碰选区和焦点。
 */
function ParagraphFlash({ rects, onDone }: { rects: readonly RelativeRect[]; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    if (typeof element.animate !== "function") {
      const timer = window.setTimeout(() => done.current(), PARAGRAPH_FLASH_MS);
      return () => window.clearTimeout(timer);
    }
    const animation = element.animate(
      [
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: 0.3 },
        { opacity: 0, offset: 1 },
      ],
      { duration: PARAGRAPH_FLASH_MS, easing: "ease-out", fill: "forwards" },
    );
    animation.onfinish = () => done.current();
    return () => animation.cancel();
  }, []);
  return (
    <div ref={ref} data-paragraph-flash="" aria-hidden="true" className="pointer-events-none absolute inset-0 z-[5] mix-blend-multiply">
      {rects.map((rect, index) => (
        <div
          key={`flash-${index}`}
          data-paragraph-flash-block=""
          className="absolute rounded-[3px] bg-(color:--c-f4dba4)"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
        />
      ))}
    </div>
  );
}

/**
 * 拆章按着的时候（作者 11-12「鼠标停在两段之间，会出现一条细线和「✂ 在这里拆分章节」，点它就进入拆分」，单子 `orders/order-split-merge-redesign.md`）：
 * 段与段之间那条线。拆点只在段落边界（`chapterSplit.ts` 的 `splitCandidates`，外面算好交进来）。
 */
export type ManuscriptSplitLine = {
  /** 能拆的那几处（UTF-16 偏移，每一处是一段的段首）。 */
  candidates: readonly number[];
  /** 线上那几个字（「✂ 在这里拆分章节」）。 */
  label: string;
  /** 点了那条线：外面开小确认（`pending` 换成这一处）。 */
  onPick: (offset: number) => void;
  /** 小确认开着的那一处：线和下半截的淡色底一直画着，确认挂在线下面（`confirm`）。 */
  pending: number | null;
  confirm: ReactNode;
};

type SplitBoundary = { offset: number; y: number };

/**
 * 段与段之间那条线（`ManuscriptSplitLine`）。每一处的高度量一次（正文变了、排版宽度变了再量），指针移动时只找最近的那一处——一章几百段，
 * 每动一下量几百个 Range 会卡。量的口径同别的浮层（`rangeRects`：相对滚动区内容的坐标，跟着正文一起卷）。
 *
 * 线的位置 = 上一段最后一行的底和这一段第一行的顶正中间。指针离那一处不到 `SPLIT_HOVER_SLOP` 才出线；线本身是一条 14px 高、点得到的带子
 * （只在按着拆章时有，平常不抢光标），带子上那颗「✂ 在这里拆分章节」。线出着时，线以下到正文末尾铺一层淡色底：那一截是要拆走的。
 * 量不到矩形（jsdom、字还没排完）的那几处不画。
 */
const SPLIT_HOVER_SLOP = 14;

function SplitLineLayer({
  line,
  text,
  scrollRef,
  editorRef,
  topInset,
}: {
  line: ManuscriptSplitLine;
  text: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  editorRef: RefObject<HTMLDivElement | null>;
  /**
   * 滚动区顶上留的空白（`PlainTextManuscript` 的 `topInset`）：变了字在滚动区里整体挪一截，量好的那几处高度跟着作废——放进 `measure` 的依赖里重量
   * （编辑区自己的宽高没变，`ResizeObserver` 不报）。拆章没拆成时工具栏底下多出「还有改动没存上……」那一行，那一整块变高，就是这一下（11-19 HEADERPIN
   * 跑旧 e2e author-split-merge 红出来的：线量在旧位置，指针停在两段正中出不来线）。
   */
  topInset: number;
}) {
  const [boundaries, setBoundaries] = useState<readonly SplitBoundary[]>([]);
  const [box, setBox] = useState<{ left: number; width: number; bottom: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const candidatesKey = line.candidates.join(",");

  const measure = useCallback(() => {
    const scroll = scrollRef.current;
    const editor = editorRef.current;
    if (scroll === null || editor === null) return;
    const ranges = manuscriptParagraphRanges(text);
    const wanted = new Set(line.candidates);
    const found: SplitBoundary[] = [];
    ranges.forEach((range, index) => {
      if (index === 0 || !wanted.has(range.from)) return;
      const previous = ranges[index - 1];
      const above = rangeRects(editor, scroll, Math.max(previous.from, previous.to - 1), previous.to);
      const below = startRect(editor, scroll, range.from, text.length);
      if (above.length === 0 || below === null) return;
      const bottom = Math.max(...above.map((rect) => rect.top + rect.height));
      found.push({ offset: range.from, y: (bottom + below.top) / 2 });
    });
    setBoundaries(found);
    const scrollRect = scroll.getBoundingClientRect();
    const editorRect = editor.getBoundingClientRect();
    const style = window.getComputedStyle(editor);
    const padLeft = Number.parseFloat(style.paddingLeft) || 0;
    const padRight = Number.parseFloat(style.paddingRight) || 0;
    const last = text.length > 0 ? rangeRects(editor, scroll, text.length - 1, text.length) : [];
    const textBottom = last.length > 0 ? Math.max(...last.map((rect) => rect.top + rect.height)) : editorRect.bottom - scrollRect.top + scroll.scrollTop;
    setBox({
      left: editorRect.left - scrollRect.left + scroll.scrollLeft + padLeft,
      width: Math.max(0, editorRect.width - padLeft - padRight),
      bottom: textBottom + 6,
    });
    // `candidatesKey` 代 `line.candidates`：外面每一拍给的是新数组，内容一样就不重量。
    // `topInset` 不在函数体里读，是「重量一次」的号（见上面那个参数）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidatesKey, editorRef, scrollRef, text, topInset]);

  useLayoutEffect(() => {
    measure();
    const editor = editorRef.current;
    if (editor === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(editor);
    return () => observer.disconnect();
  }, [editorRef, measure]);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (scroll === null) return;
    const onMove = (event: PointerEvent) => {
      const scrollRect = scroll.getBoundingClientRect();
      const y = event.clientY - scrollRect.top + scroll.scrollTop;
      let best: SplitBoundary | null = null;
      for (const one of boundaries) {
        if (best === null || Math.abs(one.y - y) < Math.abs(best.y - y)) best = one;
      }
      setHover(best !== null && Math.abs(best.y - y) <= SPLIT_HOVER_SLOP ? best.offset : null);
    };
    const onLeave = () => setHover(null);
    scroll.addEventListener("pointermove", onMove);
    scroll.addEventListener("pointerleave", onLeave);
    return () => {
      scroll.removeEventListener("pointermove", onMove);
      scroll.removeEventListener("pointerleave", onLeave);
    };
  }, [boundaries, scrollRef]);

  const shown = line.pending ?? hover;
  const at = shown === null ? null : (boundaries.find((one) => one.offset === shown) ?? null);
  if (box === null) return null;
  return (
    <>
      {at !== null && (
        /*
          要拆走的那一截：线以下到正文末尾一层淡色底（作者看得出拆走的是哪些）。**画在字底下**（`z-[1]`，正文是 `z-[2]`，同选区浮层）：
          ~~和线同一层（`z-[6]`）、块上挂 `mix-blend-multiply`~~——那一层带 `z-index` 自成层叠上下文，块只跟透明的那一层混，盖在字上就是一层半透明色，
          把下半截的字洗浅了（c3 截图 2 看到的）。
        */
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1]">
          <div
            data-split-preview={at.offset}
            className="absolute rounded-[4px] bg-(color:--c-f6ead8)"
            style={{ top: at.y, left: box.left - 8, width: box.width + 16, height: Math.max(0, box.bottom - at.y) }}
          />
        </div>
      )}
    <div data-split-line-layer="" className="pointer-events-none absolute inset-0 z-[6]">
      {at !== null && (
        <>
          <button
            type="button"
            data-split-line={at.offset}
            aria-label={`${line.label}（第 ${boundaries.indexOf(at) + 2} 段前）`}
            onClick={() => line.onPick(at.offset)}
            className="pointer-events-auto absolute flex cursor-pointer items-center"
            style={{ top: at.y - 7, left: box.left - 8, width: box.width + 16, height: 14 }}
          >
            <span aria-hidden="true" className="h-px flex-1 bg-(color:--c-c58b3c)" />
            <span className="mx-2 shrink-0 rounded-full border border-(color:--c-e2c79f) bg-(color:--c-fffaf1) px-2 py-0.5 text-[12px] leading-4 text-(color:--c-8a5a1c) shadow-[0_1px_3px_var(--c-r73-58-43-0_12)]">
              {line.label}
            </span>
            <span aria-hidden="true" className="h-px w-6 shrink-0 bg-(color:--c-c58b3c)" />
          </button>
          {line.pending === at.offset && line.confirm !== null && (
            <div data-split-confirm-anchor="" className="pointer-events-auto absolute z-[7]" style={{ top: at.y + 12, left: box.left }}>
              {line.confirm}
            </div>
          )}
        </>
      )}
    </div>
    </>
  );
}

type PlainTextManuscriptProps = {
  /**
   * **嵌进浮窗那张章卡里**（设计 `docs/float-cards-design.md` §5，F3′）。不给就是主界面那一份，样子、行为一个字节不变。给了：
   *
   * - 窄边距、不自己滚（外面卡片区在滚），编辑区不撑到一屏高；字号按作者那一档缩到 `EMBEDDED_FONT_SCALE`（小窗里 20px 一行只剩十来个字）。
   * - 节拍标签照画，但**只是字**：不能点、不进调整（节拍模式只在主界面）。
   * - 外面把字改了（主界面在写这一章、浮窗是只读镜像）要重铺时，**只清落在这个编辑区里的选区**。主界面那一份照旧清全局选区；
   *   这里也清全局的话，主界面每敲一个字，镜像重铺一次，就把主界面的光标清掉一次。
   */
  embedded?: boolean;
  /**
   * 底色（`manuscriptLook` 的纸色）的不透明度，一个 CSS 值（可以是 `var(...)`）。浮窗里给：窗口调透明度时正文的底色跟着窗口背景走，
   * 字不跟（字在外面那一层按自己的数淡）。不给就是整色，主界面不给。
   */
  surfaceAlpha?: string;
  /** 拆章按着时段与段之间那条线（`ManuscriptSplitLine`）；不给 / `null` = 不画，平常的样子一个字节不变。 */
  splitLine?: ManuscriptSplitLine | null;
  /**
   * 正文只读：这一章正在被拆 / 合（`session.frozenChapters`）。**真的闸在会话那一层**（`setDraftText` 不收冻结那一章
   * 的字），这里是让作者一眼看出来、光标也落不进去。
   *
   * 预览打字会让它作废的那几类时也只读（`session.typingLock`，作者 11-01）。**这一种没有会话那一层的闸**：要挡的是作者在这里打字，闸就是
   * 这一格；正文别的写入口那时候要么本来挂着 `liveLocked`（⌘Z、节拍把手、浮窗里的正文……），要么是作者拿主意（在别的卡上按「应用」）。
   */
  readOnly?: boolean;
  chapterKey: string;
  chapterTitle: string;
  text: string;
  /**
   * 撤销 / 重做交回来的那一份字（`useDraftHistory` 的 `onRestore`，⌘Z / ⇧⌘Z / Ctrl+Y、按钮条那两颗都走它），每一次一个号。`text` 换成它的那一下
   * 编辑区有焦点的话，光标落在被撤回 / 重做的那一处的末尾（常见编辑器都这样，单子 order-fe-editor-b2 第一条）；别的外面改字照原来的光标换算过去
   * （`applyOutsideText`）。不给就都按换算走。
   */
  restoredText?: { text: string; requestId: number } | null;
  resetSelectionToken: number;
  /**
   * 「把存着的那段选区放回正文」的一次性请求，形状照 `resetSelectionToken`（变一次做一次）。关章内查找时用：查找开着的时候命中只画在
   * 浮层上（`ManuscriptReveal.keepFocus`），关掉就把它变成正文里真的选区、焦点回正文，作者接着在那一处写（常见编辑器关查找框都是这样：
   * 命中留着选中，光标回到文档里）。原生选区已经在正文里（作者自己点进来选过了）就不动他的；什么都没存着也不抢焦点。
   */
  restoreSelectionToken?: number;
  /**
   * 挂上那一刻把光标 / 选区摆回这一处（作者 11-15 批的标签页，单子 order-tabs「两个正文标签各自的……光标……来回切都在」）：只摆一次、不滚（滚到哪由这个标签的
   * 记忆摆，`data-page-scroll`）。Chrome 把选区放进可编辑的那一格时会顺手把焦点给它——所以只给刚操作的那一组当前那个标签递（`VariantAWrite` 认
   * `useTabFocused`），另一组那一页挂上时不抢焦点。
   */
  /**
   * `chapterId`：等到这一章才摆（重开书那一下，FINDWRITE 第 3 节：会话开书先停在第一章、标签页那一层随后才摆到这个标签那一章，挂上那一刻还不是它）。
   * 不给是挂上那一刻就摆（原来那样）。
   */
  restoreCaret?: { from: number; to: number; focus?: boolean; chapterId?: string } | null;
  beatBands?: readonly ManuscriptBeatBand[];
  /**
   * live 正画着的那一条提议在**这一章**正文上的候选范围（`liveBandsOf`，红绿口径同树上）。
   *
   * **和 `beatBands` 是两层，不是一层**：真实色带照旧按作品里现在的样子画，候选另铺一层
   * 罩在上面。合成一层的话，候选就成了「作品现在是这样」——而它还没被采纳，作者一眼看
   * 过去会以为范围已经改了（prd：真实数据不随显示改变）。
   *
   * **缺省值是模块级的 `NO_BANDS`，不是就地写一个 `[]`。** 就地写的那个每次渲染都是一个
   * 新数组，量那一趟（`measureBeatVisuals`）的 `useCallback` 身份跟着变，它那个
   * layout effect 每轮重跑一次、每轮 `setState` 一次——React 直接报 "Maximum update
   * depth exceeded"，而且报的是**没传这个 prop 的那些老测试**（`manuscript.test.tsx`、
   * `beatRangeDrag.test.tsx` 一片红），看着像它们自己坏了。
   */
  liveBands?: readonly LiveBand[];
  /**
   * live 正画着的节拍提议在这一章正文里**节拍标签**上的 diff（`liveShadow.ts` 的 `liveBeatLabelsOf`，作者 2026-09-27：「也要显示
   * 现在节拍的那个行上小字标题，也是在 diff 的背景色和颜色里」）。书里已有的那一行按记号换样子；书里还没有的那一行（`added`）在
   * `at` 那一处另画一行。缺省值同 `liveBands`，是模块级的空表（理由见那一段）。
   */
  liveBeatLabels?: readonly (LiveBeatLabel & LiveFaint)[];
  /**
   * 切到一条节拍提议时正文滚到哪儿（`liveBeatAnchorOf`，作者 2026-09-27：「正文部分跳转到 beat 所在的开头」）。`key` 变一次滚一次
   * ——同一条停着不动时作者自己滚开了，不把他拽回来。
   */
  liveAnchor?: { key: string; at: number } | null;
  /**
   * 点了候选色带 / 那条界之后做什么（L7x：回侧栏看那张卡）。
   *
   * **是一个回调，不是这一层自己去找卡**：这一层不知道协作栏在哪、也不该知道
   * （同 `onBeatAtCaret` 那一族）。不给就照旧不吃指针。
   */
  onLiveBandClick?: () => void;
  /**
   * 编辑区里的字变了。`edits`：作者这一下改在哪儿（按光标认出来的那一处，`textChange.ts` 的 `editEndingAt`；EXP-BATCH16 单 36 · R14）——节拍交界上
   * 回车、接着打、粘贴的那一句归哪个节拍要靠它。认不出来（光标不在改动末尾、选着一段……）就不给，外面退回剥公共头尾那条路。
   */
  onTextChange: (text: string, edits?: readonly TextEdit[]) => void;
  /** 覆盖编辑面的可访问名；创作页不传时仍叫「章节正文」。 */
  ariaLabel?: string;
  /** 覆盖空白编辑面的提示；创作页不传时仍使用原文案。 */
  placeholder?: string;
  /** 离开编辑面时立即提交所属写入队列。 */
  onBlur?: () => void;
  /** 独立文档面挂载后把输入焦点交给编辑器。 */
  autoFocus?: boolean;
  onSelectionChange?: (selection: ManuscriptSelection | null) => void;
  onBeatRangesDraft?: (updates: readonly BeatRangeUpdate[]) => void;
  onBeatRangesCommit?: (
    updates: readonly BeatRangeUpdate[],
    reason: "start" | "end" | "initial" | "drag",
    activeBeatId: string,
  ) => void;
  onBeatRangeRemove?: (beatId: string) => void;
  onBeatAtCaret?: (beatId: string) => void;
  onBeatModeExit?: () => void;
  initialBeatSelection?: boolean;
  onInitialBeatSelectionComplete?: () => void;
  onInitialBeatSelectionCancel?: () => void;
  writingTarget?: WritingTarget | null;
  onWritingTargetHandled?: () => void;
  reveal?: ManuscriptReveal | null;
  /**
   * live 里 ✓ 写成之后切到正式页面时，**改完的那一截**在哪（作者 2026-09-26：「应该将当前页切换到最近审批确认的这个条目的正式
   * 页面」）：滚进视野、罩一层淡黄，**不动选区**。
   *
   * ~~走 `reveal`（选中那一截）~~：选中就是作者的选区——底栏引用条当场冒出那几个字，走开到下一条还挂着，下一句话会把它当「当前
   * 选区」一起带给 AI（真浏览器截图里看到的）。落点只是给作者看一眼，不该替他选东西。
   *
   * 作者在这一页上一动字，偏移就对不上了：那一层随即撤掉（量的时候比对这一号到来那一刻的正文）。
   */
  landing?: ManuscriptReveal | null;
  /**
   * 回复里的段落链接点过来（`ManuscriptJump`）：第 `from` 段的头一行滚到滚动区顶上往下 `JUMP_TOP`（**不管看不看得见都滚**：作者点的是「跳到这一段」），
   * 第 `from` 到 `to` 段闪一下底色（`ParagraphFlash`）。段号照编辑区此刻的正文现换算（`paragraphSpanByNumber`，同采纳正文提议那一份）。起段不在
   * 这一章里：滚到这一章开头、不闪。**不碰选区、不抢焦点**：作者在底栏框里打着的字照旧在那儿。
   */
  jump?: ManuscriptJump | null;
  /** 见 `ManuscriptScrollMemory`。不给 = 不登记、不滚回去。 */
  scrollMemory?: ManuscriptScrollMemory | null;
  /**
   * 滚动区顶上叠着的那一整块多高（章节抬头 + 工具栏 + 底下那几行，`VariantAWrite` 的 `data-header-zone`；作者 11-19 抬头随滚动收起，单子
   * order-1119-layout-text C）：滚动区顶上留这么高一块空白（`padding-top`），字一开头不在那一块底下。收起 / 出来不改这个数，只有那一整块自己变高变矮
   * （查找条开合、抬头折行）才变——变了重量一次节拍标签那一套（标签按滚动区量位置，空白一变字就挪了）。不给 / 0 = 上面没有叠着的东西（同从前）。
   */
  topInset?: number;
  /**
   * 叠着的那一块此刻盖住滚动区顶上多少、自己滚过去时该写多少 `scrollTop`（`headerRevealHook.ts` 的 `HeaderCover`）。章内查找、段落链接、切到一条节拍提议
   * 那几下滚到「顶上往下 72px」量的是**露出来那一块的顶**，不是滚动区的顶——不然那一处正好落在工具栏底下。不给 = 不盖（同从前）。
   */
  headerCover?: HeaderCover | null;
  /*
   * ~~`openPanelToken`：「在当前位置打开协作卡」的一次性请求。形状照 `resetSelectionToken`：
   * **变一次就做一次**，不是一份「卡该开着」的状态——卡开着没开着仍然是这一层自己的事（作者
   * 点一下正文就该关掉），外面只是偶尔来敲一下门。~~
   *
   * ~~今天只有正文上头那条按钮条的「AI 辅助 ✦」在敲：那颗按钮和正文里那个 ✦ 小标记
   * 是同一件事，走的也就是同一句 `setPanelVisibility(true)`——**没有光标就没有卡**
   * 这条规矩因此不用在两个地方各写一遍，`focus === null` 时这一句本来就什么都不画。~~
   *
   * ~~`renderSelectionPanel`：The card is intentionally rendered by the parent; this component
   * only owns placement.~~
   *
   * 作者 2026-09-12：「取消正文中点击、或选择文本时的小圆点按钮和弹出对话框。取而代之地，职能移交给下方的输入框」。
   * 这两个口子连同它们背后那一整套（✦ 小标记的定位、3 秒淡出、「打字推着走的光标不算刻意
   * 放置」那张键表、卡片的定位与点外面关掉）一起撤了。这一层剩下的只有**报选区**
   * （`onSelectionChange`）、外面来的「选中并滚到那一处」（`reveal`）和「清掉选区」
   * （`resetSelectionToken`）——底栏那条引用条要的正好是这三样：它印的字从报上去的选区算，
   * 点它走 `reveal`，它的 × 走 `resetSelectionToken`。
   */
};

/** 嵌在浮窗里时字号按作者那一档缩到几成（默认 20px → 14px，同 F1 那一版只读正文的字号）。 */
export const EMBEDDED_FONT_SCALE = 0.7;

/** 选区的两头有没有一头落在 `root` 里。 */
function selectionTouches(root: HTMLElement | null, selection: Selection): boolean {
  if (root === null) return false;
  return (
    (selection.anchorNode !== null && root.contains(selection.anchorNode)) ||
    (selection.focusNode !== null && root.contains(selection.focusNode))
  );
}

/** 可选色带不传时也必须保持同一引用，不能让量尺寸的 layout effect 每次重跑。 */
const NO_BEAT_BANDS: readonly ManuscriptBeatBand[] = [];

export function manuscriptBeatColor(index: number): string {
  return defaultBeatColor(index);
}

/**
 * 正文里 `[from, to)` 那一段落在滚动容器坐标系里的几个矩形（跨行就是几行几个）。
 *
 * **真实色带和候选色带量的是同一件事，所以只有这一份。** 各量各的话，同一段字在两层上
 * 会错开一两像素——而这两层正是要叠着读的：露出来的那截红就是「要让出去的一段」，错开
 * 就读成了别的意思。
 *
 * 量不到回空表：空段、偏移落在节点外、或者浏览器一个矩形都不给（jsdom 没有排版，真浏览器
 * 里字还没排完也会这样）。上头照 L2 那条「定位不住就不画」处理。
 */
function rangeRects(
  editor: HTMLElement,
  scroll: HTMLElement,
  from: number,
  to: number,
): RelativeRect[] {
  const startPoint = domPointAtOffset(editor, from);
  const endPoint = domPointAtOffset(editor, to);
  const range = document.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
  } catch {
    return [];
  }
  const clientRects =
    typeof range.getClientRects === "function"
      ? Array.from(range.getClientRects()).filter(
          (rect) => rect.height > 0 && rect.width > 2,
        )
      : [];
  const fallbackRect =
    typeof range.getBoundingClientRect === "function"
      ? range.getBoundingClientRect()
      : { height: 0, width: 0, top: 0, left: 0 };
  const sourceRects =
    clientRects.length > 0
      ? clientRects
      : fallbackRect.height > 0 && fallbackRect.width > 2
        ? [fallbackRect]
        : [];
  const scrollRect = scroll.getBoundingClientRect();
  return sourceRects.map((rect) => ({
    top: rect.top - scrollRect.top + scroll.scrollTop,
    left: rect.left - scrollRect.left + scroll.scrollLeft,
    width: Math.max(2, rect.width),
    height: rect.height,
  }));
}

/** 正文里 `[from, to)` 那一段的 `Range`。偏移落在节点外时是 `null`。 */
function rangeBetween(editor: HTMLElement, from: number, to: number): Range | null {
  const startPoint = domPointAtOffset(editor, from);
  const endPoint = domPointAtOffset(editor, to);
  const range = document.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
  } catch {
    return null;
  }
  return range;
}

/**
 * 一个空格多宽（这一份字体、字号，加上字距）：浏览器给选中的换行处画的就是这么宽一小截（10-14 量的：样例书 20px 宋体，空格 5.1 + 字距
 * `tracking-[0.01em]` 0.2 = 5.3，和原生那一截对上）。量不到（jsdom 没有 canvas）按 0.25em。
 */
const spaceWidths = new Map<string, number>();
function spaceWidth(style: CSSStyleDeclaration): number {
  const fontSize = Number.parseFloat(style.fontSize) || 16;
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  let width = spaceWidths.get(font);
  if (width === undefined) {
    const context = typeof document === "undefined" ? null : document.createElement("canvas").getContext?.("2d") ?? null;
    width = fontSize * 0.25;
    if (context !== null) {
      context.font = font;
      const measured = context.measureText(" ").width;
      if (measured > 0) width = measured;
    }
    spaceWidths.set(font, width);
  }
  return width + (Number.parseFloat(style.letterSpacing) || 0);
}

/**
 * 选区浮层那几块（`selectionVisuals`：原生选区离开正文以后接上它）。**照浏览器自己画选区的样子量**，点一下协作栏，选区不换样子：
 *
 * - **一行一块、满行高**：`line-height` 那么高（样例书 20px 字、行高 43），不是字那么高（29）——上下各 7 的行距也涂上，几行连成一片，
 *   同 `::selection`。~~`rangeRects` 那几块、`rounded-[2px]`~~ 只有字高，一行一条带圆角的，叠在原生那层上就是作者截到的「两层」。
 * - **同一行的几块并成一块**：一行里跨了几个字节点（段落之间的占位）也只画一块。块是不透明的，叠两块看不出来，但一块就够了。
 * - **跨到下一行的那几行，行尾多一小截**：浏览器给选中的换行画一个空格宽，自动折行的那几行涂到正文那一栏的右沿。这里统一画「行尾 + 一个空格
 *   宽，不过右沿」——两种量到的都对得上（10-14 真浏览器：984.2 → 989.5 是折行、479.2 → 484.5 是换行）。只选到换行处、一个字没有的那一行
 *   （空段）也是那一小截。选区的最后一行不加：选区停在那一行里。
 * - 末尾那一行要是只是一个换行处（选到了下一行的行首），浏览器那一行不涂，这里也不画。
 *
 * 量不到回空表（同 `rangeRects`）。
 */
function selectionLineRects(editor: HTMLElement, scroll: HTMLElement, from: number, to: number): RelativeRect[] {
  const range = rangeBetween(editor, from, to);
  if (range === null || typeof range.getClientRects !== "function") return [];
  const lines: { top: number; bottom: number; left: number; right: number }[] = [];
  for (const rect of Array.from(range.getClientRects())) {
    if (rect.height <= 0) continue;
    const middle = rect.top + rect.height / 2;
    const line = lines.find((one) => middle > one.top && middle < one.bottom);
    if (line === undefined) {
      lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
    } else {
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
      line.left = Math.min(line.left, rect.left);
      line.right = Math.max(line.right, rect.right);
    }
  }
  lines.sort((a, b) => a.top - b.top);
  while (lines.length > 0 && lines[lines.length - 1].right - lines[lines.length - 1].left < 1) lines.pop();
  if (lines.length === 0) return [];
  const style = getComputedStyle(editor);
  const leading = Number.parseFloat(style.lineHeight);
  const editorRect = editor.getBoundingClientRect();
  const columnRight = editorRect.right - (Number.parseFloat(style.paddingRight) || 0);
  const lineEnd = spaceWidth(style);
  const scrollRect = scroll.getBoundingClientRect();
  return lines.map((line, index) => {
    const glyphs = line.bottom - line.top;
    const height = Number.isFinite(leading) && leading > glyphs ? leading : glyphs;
    const top = line.top + glyphs / 2 - height / 2;
    const right = index < lines.length - 1 ? Math.max(line.right, Math.min(line.right + lineEnd, columnRight)) : line.right;
    return {
      top: top - scrollRect.top + scroll.scrollTop,
      left: line.left - scrollRect.left + scroll.scrollLeft,
      width: Math.max(1, right - line.left),
      height,
    };
  });
}

/** 焦点落进去就会把文档选区换进去的那几种：文本框、能打字的输入框、可编辑区。 */
const NON_TEXT_INPUTS = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);
function takesTyping(element: HTMLElement): boolean {
  if (element instanceof HTMLTextAreaElement || element.isContentEditable) return true;
  return element instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(element.type);
}

/**
 * 浏览器此刻是不是在这个编辑区里画着原生选区：选区碰到这里面（起点或终点在里面）、而且没折叠。**不看焦点**：章内查找按 ↑↓ / 回车选中一处
 * 命中时，焦点在查找框里，选区照样落在正文上、照样画着（`ManuscriptReveal`）。
 */
function nativeSelectionPaintsIn(editor: HTMLElement | null): boolean {
  const selection = typeof window === "undefined" ? null : window.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return false;
  return selectionTouches(editor, selection);
}

/**
 * 选区浮层接上的时候，那一段字也换成选区的字色（`index.css` 的 `::highlight(manuscript-kept-selection)`，同 `::selection` 的 `color`）。
 * 浮层画在字底下，只管底色；夜间那一档是浅色字，原生选区会把字换成深色，浮层换不了，用 CSS 自定义高亮换（不支持的浏览器字色照旧）。
 * 主界面、浮窗章卡、全屏编辑各登记各的一段，合成同一个 `Highlight`。
 */
const KEPT_SELECTION_HIGHLIGHT = "manuscript-kept-selection";
const keptSelectionRanges = new Map<symbol, Range>();
function publishKeptSelections(): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return;
  if (keptSelectionRanges.size === 0) CSS.highlights.delete(KEPT_SELECTION_HIGHLIGHT);
  else CSS.highlights.set(KEPT_SELECTION_HIGHLIGHT, new Highlight(...keptSelectionRanges.values()));
}

/**
 * 正文里**一个点**（拆的切点）落在哪儿。
 *
 * 不走 `rangeRects`：塌缩的区间 `getClientRects()` 回的是空表，`getBoundingClientRect()`
 * 回的那个矩形宽度是 0，会被那边 `width > 2` 那道筛子滤掉——一条界本来就没有宽度，
 * 要的是它的高度和左边那一条线的位置。
 */
/**
 * 书里已有的那一行节拍标签画成什么样（颜色一律照正文 diff 那一套，`diff.ts` 的 `markClass`）：要删掉的红底删除线；起点挪走了、留在
 * 旧位置的淡红；原地改了终点 / 次序的淡绿（作者那一单的说法：「旧位置淡红、新位置淡绿之类」）。
 */
function labelMarkClass(mark: Exclude<LiveBeatLabel, { of: "added" }> & LiveFaint): string {
  switch (mark.of) {
    case "removed":
      return markClass("removed", mark.faint);
    case "movedFrom":
      return markClass("removed", true);
    // 原地改了的那一枚两版里都在（`diffTint`，不带是哪一侧）：换看法时不藏它。
    case "changed":
      return diffTint("added", true);
  }
}

/**
 * 正文上那一段候选色带 / 那一条界是哪一侧（diff 三种看法，`DIFF_SIDE`）：删掉的那一截、要消失的那一条界是旧版那一侧，加上的那一截、要多出来的
 * 那一条界是新版那一侧。色带的底色写在 `style` 上，`diffView.css` 那几条带 `!important`，压淡照样压得住。**那一条界不压淡**（挂不带底色的
 * `before` / `after`）：它就是 2px 宽的一道实色，压到四成就看不见了。
 */
function bandSide(of: LiveBand["of"]): string {
  switch (of) {
    case "removed":
      return DIFF_SIDE.removed;
    case "added":
      return DIFF_SIDE.added;
    case "mergeAt":
      return DIFF_SIDE.before;
    case "splitAt":
      return DIFF_SIDE.after;
  }
}

/**
 * 正文里 `at` 那一处**开头那个字**的位置。节拍标签、切过去时滚到的那一处都用它。
 *
 * ~~`caretRect`（折叠的 Range）~~：节拍的开头一律在段首，而 Chrome 对折叠在行首的 Range 常常回一个全零的矩形——真浏览器里量不到，
 * 标签画不出来、也滚不过去（jsdom 里桩出来的矩形看不出这件事）。量开头那一个字就稳了；`at` 已经在正文末尾、后面没有字时才退回
 * `caretRect`。
 */
function startRect(editor: HTMLElement, scroll: HTMLElement, at: number, length: number): RelativeRect | null {
  if (at < length) {
    const rects = rangeRects(editor, scroll, at, at + 1);
    if (rects.length > 0) return rects[0];
  }
  return caretRect(editor, scroll, at);
}

function caretRect(
  editor: HTMLElement,
  scroll: HTMLElement,
  at: number,
): RelativeRect | null {
  const point = domPointAtOffset(editor, at);
  const range = document.createRange();
  try {
    range.setStart(point.node, point.offset);
    range.collapse(true);
  } catch {
    return null;
  }
  if (typeof range.getBoundingClientRect !== "function") return null;
  const rect = range.getBoundingClientRect();
  if (rect.height <= 0) return null;
  const scrollRect = scroll.getBoundingClientRect();
  return {
    top: rect.top - scrollRect.top + scroll.scrollTop,
    left: rect.left - scrollRect.left + scroll.scrollLeft,
    width: 0,
    height: rect.height,
  };
}

/**
 * 存下去的正文：屏幕上空几行，书里就是几行（单子 order-fe-editor-r 第一条）。和偏移换算是**同一份**数出来的（`editorOffsets.ts` 的 `editorText`，
 * 规矩见那个文件的抬头）。~~`innerText`~~：Chromium 回车造出来的空行（`<div><br></div>`）它数三个换行、屏幕上只空一行，回车两次、粘贴带空行的字
 * 都多存一个 `\n`，刷新以后屏幕上空两行（exp 11-04 R1）。
 *
 * 不收拢作者自己打的连续空行、不裁头尾：屏幕上空两行，书里就是两行。
 */
function normalizeEditorText(root: HTMLElement): string {
  return editorText(root).replaceAll("\u00a0", " ");
}

/**
 * 浏览器回车包出来的 `<div>`（Chromium）上面那道段距（编辑区的 `[&>div:not([data-tight])]:mt-[var(--paragraph-gap)]`）：**只在重铺以后那里也有段距的
 * 分段上给**——`renderEditorText` 只在「正好一个 `\n`」的分段处补占位（`paragraphGapOffsets`），这一段字头前面正好是那样一个 `\n` 才给，别的标
 * `data-tight` 不给。~~每个 `<div>` 都给~~：回车两次造出来的空行 `<div><br></div>` 和它后面那一段各顶一道，屏幕上空一行比刷新以后宽两道段距
 * （单子 order-fe-editor-r 第一条：刷新前后两段的间距要一样）。
 *
 * 跟着存下去的那串字判（同一把尺），每交一次字（`commitEditorText`）对一遍；和上一次一样就不碰，DOM 不动。
 *
 * **先把每个 `<div>` 的字头都问完，再一起改属性**（EXP-BATCH6 单 24 · R4）：~~问一个、改一个~~——改属性是一次 DOM 变动，`editorOffsets` 的那份
 * layout 跟着作废，问下一个 `<div>` 时整章重建一遍（每个元素 `getComputedStyle`）；标几个就重建几遍，一次粘几百段空行隔开的字卡到改之前的三四倍。
 * 一起问的时候 DOM 没动过，几百个问的都是同一份 layout；`data-tight` 只管段距、不改 `display`，先问后改得到的字头和问一个改一个一样。
 *
 * **DOM 从上一次对完到现在一点没动，就不再对一遍**（同单 24）：一次粘几百段，Chromium 把每一小步的 `input` 攒到整条命令做完才一起派——600 段空行
 * 隔开的字是 1800 个，个个看到的都是已经铺满的那一份 DOM，~~每一个都把 1200 个 `<div>` 的字头问一遍~~（一次 0.4 ms，合起来比改之前取 `innerText`
 * 那一套还多 0.3 s）。「一点没动」认 `editorLayoutStamp`：那份口径连属性一起听，谁改了哪个 `<div>` 的 `data-tight`、动了哪一处字，它都作废换新的。
 */
const blockGapsMarkedAt = new WeakMap<HTMLElement, object>();

function markBlockGaps(editor: HTMLElement, text: string): void {
  if (blockGapsMarkedAt.get(editor) === editorLayoutStamp(editor)) return;
  const blocks = [...editor.children].filter((child) => child.tagName === "DIV");
  if (blocks.length > 0) {
    const gapAt = new Set(paragraphGapOffsets(text));
    const tight = blocks.map((child) => {
      const start = editorOffsetOf(editor, child, 0);
      return start === null || !gapAt.has(start - 1);
    });
    blocks.forEach((child, index) => {
      if (tight[index] !== child.hasAttribute("data-tight")) child.toggleAttribute("data-tight", tight[index]);
    });
  }
  // 改完属性那一下口径作废：记的是改完以后那一份，下一次交字时 DOM 没再动就直接回。
  blockGapsMarkedAt.set(editor, editorLayoutStamp(editor));
}

/*
 * DOM 里的一个点 ⇄ 正文第几个字：**和存下去的字（`normalizeEditorText`）同一份数出来的**，块和块之间、`<br>` 那里的换行都数进去，
 * 两个方向走同一份（`editorOffsets.ts`）。~~`Range#toString()`：「和回车包的 div / br 无关」~~——它只数文本节点，Chromium 回车包的那个 `<div>`
 * 在存下的字里多一个换行，它一个不数；这一次打开里按过几次回车，后面的偏移就少算几格（单子 order-fe-editor-b2 第三条：引用栏、工具栏
 * 「粘贴」、查找高亮、节拍范围都偏）。
 */
function rangeOffset(root: HTMLElement, node: Node, offset: number): number {
  return editorOffsetOf(root, node, offset) ?? normalizeEditorText(root).length;
}

function domPointAtOffset(
  root: HTMLElement,
  targetOffset: number,
): { node: Node; offset: number } {
  return editorPointAt(root, targetOffset);
}

/** 把原生选区放到正文第 `anchor` 到第 `focus` 个字（两个一样就是一个光标）。 */
function placeSelection(editor: HTMLElement, selection: Selection, anchor: number, focus: number): void {
  const length = editorTextLength(editor);
  const start = domPointAtOffset(editor, clamp(anchor, 0, length));
  const end = domPointAtOffset(editor, clamp(focus, 0, length));
  selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
}

/**
 * 这一个 `input` 说明正在组的那个字已经没了：不是组字的 `input`（`isComposing` 是假、`inputType` 不是组字那几种）却在「正在组字」的时候来了。
 * 浏览器丢掉一次组字（组字所在的节点被删掉、切了章……）是不发 `compositionend` 的（exp 11-03 在真 Chromium 里看到的），`composingRef` 就卡在真上。
 * 说不出 `inputType` 的（jsdom 里的 `fireEvent.input`）不算：认不出来就照旧当它是组字里的那一下。
 */
function composingLost(event: Event): boolean {
  const input = event as InputEvent;
  return input.isComposing === false && typeof input.inputType === "string" && input.inputType !== "" && !input.inputType.includes("Composition");
}

function caretOffsetFromPoint(
  editor: HTMLElement,
  clientX: number,
  clientY: number,
): number | null {
  const documentWithCaret = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = documentWithCaret.caretPositionFromPoint?.(clientX, clientY);
  if (position !== null && position !== undefined) {
    if (!editor.contains(position.offsetNode)) return null;
    return rangeOffset(editor, position.offsetNode, position.offset);
  }
  const range = documentWithCaret.caretRangeFromPoint?.(clientX, clientY);
  if (range === null || range === undefined || !editor.contains(range.startContainer)) {
    return null;
  }
  return rangeOffset(editor, range.startContainer, range.startOffset);
}

/**
 * 视口纵坐标 `clientY` 落在哪一段：量每一段在屏幕上的矩形，**不做命中测试**。落在两段之间的空隙里算上面那一段；在第一段上面算第一段。
 *
 * 拖节拍时自动滚动那一帧拿它重算落点（`autoScrollWhileDragging`）。~~在可见区边上那一点 `caretPositionFromPoint`~~：边上总压着
 * 东西——正跟着落点挪的那颗把手（落点到哪它画到哪，正好停在指针那一列的边上）、底下浮着的协作栏——探到的是它们不是正文，回
 * null，落点就停住不动、正文照滚（e2e 量出来的：起点停在第 28 段，正文已经滚到第 25 段之前）。
 *
 * 段落从上到下排，二分，一帧只量十来段。量不出矩形的（空段）往前找最近一段量得出的。
 */
function paragraphIndexAtClientY(
  editor: HTMLElement,
  paragraphs: readonly ManuscriptParagraphRange[],
  clientY: number,
): number | null {
  const topOf = (index: number): number | null => {
    const paragraph = paragraphs[index];
    if (paragraph.to <= paragraph.from) return null;
    const start = domPointAtOffset(editor, paragraph.from);
    const end = domPointAtOffset(editor, paragraph.to);
    const range = document.createRange();
    try {
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
    } catch {
      return null;
    }
    const tops = Array.from(range.getClientRects())
      .filter((rect) => rect.height > 0)
      .map((rect) => rect.top);
    return tops.length === 0 ? null : Math.min(...tops);
  };
  let low = 0;
  let high = paragraphs.length - 1;
  let found: number | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    let probe = middle;
    let top = topOf(probe);
    while (top === null && probe > low) {
      probe -= 1;
      top = topOf(probe);
    }
    if (top === null) {
      low = middle + 1;
    } else if (top <= clientY) {
      found = probe;
      low = middle + 1;
    } else {
      high = probe - 1;
    }
  }
  if (found !== null) return found;
  for (let index = 0; index < paragraphs.length; index += 1) {
    if (topOf(index) !== null) return index;
  }
  return null;
}

/**
 * 作者这一下改在哪儿（单 36 · R14）：光标停在改动末尾（`textChange.ts` 的 `editEndingAt`）。选着一段（拖着划过来的、浏览器替换了一截还选着的）、
 * 光标不在编辑区里、对不上（光标后面那截不是旧版的结尾）都回 `undefined`——外面退回剥公共头尾，同从前。
 */
function typedEdits(editor: HTMLElement, before: string, next: string): readonly TextEdit[] | undefined {
  const selection = window.getSelection();
  if (selection === null || selection.focusNode === null || !selection.isCollapsed) return undefined;
  if (!editor.contains(selection.focusNode)) return undefined;
  const caret = editorOffsetOf(editor, selection.focusNode, selection.focusOffset);
  if (caret === null) return undefined;
  const edit = editEndingAt(before, next, caret);
  return edit === null ? undefined : [edit];
}

/**
 * 正文滚动区此刻**看得见**的上下沿（client 坐标）：就是滚动区自己的上下沿。~~创作页底下浮着协作栏（`[data-collab-dock]`），横着压在
 * 正文这一列上时作者眼里正文的下沿是它的上沿~~——作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上，谁也不压正文。
 */
/**
 * 正文露在外面的那一截（视口坐标）。`covered`：滚动区顶上被叠着的那一块（章节抬头 + 工具栏，`headerCover`）盖住多少——拖节拍时挨着「露出来那一块的上沿」
 * 才开始往上滚，不是挨着工具栏底下藏着的那条滚动区上沿（那条线在工具栏里，指针拖进工具栏才滚就晚了）。
 */
function manuscriptViewport(container: HTMLElement, covered = 0): { top: number; bottom: number } {
  const box = container.getBoundingClientRect();
  return { top: Math.min(box.bottom, box.top + covered), bottom: box.bottom };
}

function closestParagraphIndex(
  paragraphs: readonly ManuscriptParagraphRange[],
  offset: number,
): number {
  let closestIndex = 0;
  let closestDistance = Number.POSITIVE_INFINITY;
  paragraphs.forEach((paragraph, index) => {
    const distance =
      offset < paragraph.from
        ? paragraph.from - offset
        : offset > paragraph.to
          ? offset - paragraph.to
          : 0;
    if (distance < closestDistance) {
      closestIndex = index;
      closestDistance = distance;
    }
  });
  return closestIndex;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function PlainTextManuscript({
  chapterKey,
  chapterTitle,
  text,
  restoredText = null,
  resetSelectionToken,
  restoreSelectionToken = 0,
  restoreCaret = null,
  beatBands = NO_BEAT_BANDS,
  liveBands = NO_BANDS,
  liveBeatLabels = NO_BEAT_LABELS,
  liveAnchor = null,
  onLiveBandClick,
  onTextChange,
  ariaLabel = "章节正文",
  placeholder = "在这里开始写这一章……",
  onBlur,
  autoFocus = false,
  onSelectionChange,
  onBeatRangesDraft,
  onBeatRangesCommit,
  onBeatRangeRemove,
  onBeatAtCaret,
  onBeatModeExit,
  initialBeatSelection = false,
  onInitialBeatSelectionComplete,
  onInitialBeatSelectionCancel,
  writingTarget = null,
  reveal = null,
  landing = null,
  jump = null,
  scrollMemory = null,
  topInset = 0,
  headerCover = null,
  onWritingTargetHandled,
  readOnly = false,
  embedded = false,
  surfaceAlpha,
  splitLine = null,
}: PlainTextManuscriptProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  /*
   * 顶上叠着的那一块（`headerCover`）：自己滚过去的那几下按「露出来那一块的顶」摆，判「看不看得见」也按它。经 ref 读，那几段 effect / callback 不用跟着它换身份。
   * 不给的时候两样都退回从前（盖住 0、`contentTop - gap`）。
   */
  const headerCoverRef = useRef(headerCover);
  headerCoverRef.current = headerCover;
  const coveredNow = () => headerCoverRef.current?.now() ?? 0;
  const scrollTopToShow = (scroll: HTMLDivElement, contentTop: number, gap: number) =>
    headerCoverRef.current?.scrollTopFor(contentTop, gap, scroll.scrollTop) ?? Math.max(0, contentTop - gap);
  const editorRef = useRef<HTMLDivElement>(null);
  const previousChapterRef = useRef<string | null>(null);
  const lastEditorTextRef = useRef(text);
  /**
   * 输入法正在组合一个字的时候为 `true`（`compositionstart` 到 `compositionend`）。
   *
   * 拼音、注音、假名这些输入法在真正上屏之前，会把候选串一路写进 contentEditable
   * 里，每敲一个字母都发一次 `input`。那串东西**不是作者写下的字**，是输入法的
   * 工作台。把它当成正文会连出三件错事：
   *
   *  1. 节拍范围跟着它一路重算，标记在屏幕上跳；
   *  2. 防抖只有 300 毫秒，组合中一停顿，`ni hv` 这样的半成品就落进包里了——
   *     这一条不是观感问题，是**数据问题**；
   *  3. ~~光标旁的标记跟着候选串跑。~~（2026-09-12 正文里那颗标记撤了，这一条随它作废；
   *     前两条照旧。）
   *
   * 所以组合期间这三件一件都不做，等 `compositionend` 一次性做完。
   *
   * **组合期间外面改了这一章，也不重铺**（单子 order-fe-editor-b2 第二条）：重铺把组字所在的节点删掉，Chromium 丢掉这次组字、不发
   * `compositionend`，这一格就卡在真上——之后打的标点、数字不存，顶栏照样「已保存」（exp 11-03 真 Chromium 复现）。外面那一版等组完了合
   * （`finishComposition`）。**它也不许卡死**：换章重铺、失焦、来了一个不是组字的 `input`（`composingLost`）都把它放下。
   */
  const composingRef = useRef(false);
  /** 最新交进来的那一份字。组合期间外面改了字时 `text` 先不铺，组完了 `finishComposition` 拿它合。 */
  const textRef = useRef(text);
  textRef.current = text;
  /** 撤销 / 重做交回来的那一份（`restoredText`）用过哪一号：同一号只让光标落一次。 */
  const handledRestoredRef = useRef<number | null>(null);
  /** 作者在正文里拖着一段字挪地方：拖起那一刻那一段的范围。放下时先删它、再插（`onDrop`）。 */
  const dragFromHereRef = useRef<{ from: number; to: number } | null>(null);
  const previousResetTokenRef = useRef(resetSelectionToken);
  const previousRestoreTokenRef = useRef(restoreSelectionToken);
  const onTextChangeRef = useRef(onTextChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onBeatRangesDraftRef = useRef(onBeatRangesDraft);
  const onBeatRangesCommitRef = useRef(onBeatRangesCommit);
  const onBeatRangeRemoveRef = useRef(onBeatRangeRemove);
  const onBeatAtCaretRef = useRef(onBeatAtCaret);
  const onBeatModeExitRef = useRef(onBeatModeExit);
  const onInitialBeatSelectionCompleteRef = useRef(
    onInitialBeatSelectionComplete,
  );
  const onInitialBeatSelectionCancelRef = useRef(
    onInitialBeatSelectionCancel,
  );
  const onWritingTargetHandledRef = useRef(onWritingTargetHandled);
  const handledWritingTargetRef = useRef<number | null>(null);
  const handledRevealRef = useRef<number | null>(null);
  const dragDraftRef = useRef<readonly BeatRangeUpdate[] | null>(null);
  /**
   * 这次接管的拖动有没有**跨过段落**。判据是段落序号变过，不是像素距离：段落是本项目
   * 的最小语义单位，而 jsdom 里没有真实排版，像素阈值不可测。调整模式靠它分开
   * 「拖了一段范围」和「只是点了一下」。
   */
  const initialDragMovedRef = useRef(false);
  /**
   * 拖节拍时指针最后一次在哪（client 坐标）：按下、每个 pointermove 记一次。拖到正文上 / 下沿时自动滚动那一圈（`startAutoScroll`）
   * 每一帧拿它看压没压在边上、滚过之后拿它重算落点——指针停着不动时不会再有 pointermove，只剩这一份。
   */
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * 自动滚动那一帧要做的事（按新的滚动位置重算落点）：两条拖动的 effect 每跑一次换成自己最新的那一份。滚动那一圈本身不跟着它们
   * 重起——见 `dragPointerId` 那个 effect。
   */
  const edgeFrameRef = useRef<(() => void) | null>(null);
  /** 排版六样，跟着人走不跟着书走（`appearance.ts`）。落到样式上是哪几格由 `manuscriptLook` 说，diff 视图读同一份。 */
  const authorAppearance = useAppearance();
  // 节拍色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`）。只在画标签、色带、句柄那几处换，量位置、存回去的都是原值。
  const shownData = useDataColor("paper");
  const appearance = embedded
    ? // 固定行距是 px、不跟着字号走：缩字号时它一起缩，不然小窗里一行字配一大截行距（作者 11-19 的文本设置）。
      { ...authorAppearance, fontSize: Math.round(authorAppearance.fontSize * EMBEDDED_FONT_SCALE), lineFixed: authorAppearance.lineFixed * EMBEDDED_FONT_SCALE }
    : authorAppearance;
  const look = manuscriptLook(appearance);
  /** 不认 `each-line`、首行缩进走每段开头那个占位（`paragraphIndentStyle`）。 */
  const indentFallback = look.indent !== null;
  /**
   * 缩进占位那几手（光标挪到占位后面、段首退格 / 段尾 Delete 先拿掉占位）要不要上：不认 `each-line`，或者 Firefox（回车在整章末尾插一个 0 宽的
   * 占位，`paragraphBreakHTML`；不上的话 Firefox 先删的是那个看不见的占位，那一下退格像是没按）。
   */
  const indentHelpers = indentFallback || enterSplitsIntoBlocks();
  /** Firefox 里回车插进去的那一截照此刻的排版画（`paragraphBreakHTML`）：监听只挂一次，读这一格。 */
  const breakLookRef = useRef({ gapHeight: look.metrics.gapHeight, indent: indentFallback ? look.metrics.textIndent : null });
  breakLookRef.current = { gapHeight: look.metrics.gapHeight, indent: indentFallback ? look.metrics.textIndent : null };
  const [beatVisuals, setBeatVisuals] = useState<readonly BeatVisual[]>([]);
  const [liveVisuals, setLiveVisuals] = useState<readonly LiveBandVisual[]>([]);
  /** 书里还没有、另画的那几行节拍标签（`liveBeatLabels` 里的 `added`）和量到的位置。 */
  const [liveLabelVisuals, setLiveLabelVisuals] = useState<
    readonly { label: Extract<LiveBeatLabel, { of: "added" }> & LiveFaint; rect: RelativeRect }[]
  >([]);
  const [selectionVisuals, setSelectionVisuals] = useState<readonly RelativeRect[]>([]);
  /**
   * 浏览器此刻在不在这个编辑区里画原生选区（`nativeSelectionPaintsIn`）。画着的时候选区浮层不画：任何时刻屏幕上只有一层选区底色（作者 10-13：
   * 「现在选中文本，有两层阴影，能不能合并成一层，感觉是个 ui bug」）。原生选区离开正文（焦点去了协作栏的框）浮层才接上。
   */
  const [nativeSelectionHere, setNativeSelectionHere] = useState(false);
  const keptSelectionToken = useRef(Symbol("kept-selection"));
  /** 正式页面上改完的那一截（`landing`）：范围和量到的矩形。`null` = 没有，或者作者动过字、对不上了。 */
  const [landingVisual, setLandingVisual] = useState<{ from: number; to: number; rects: readonly RelativeRect[] } | null>(null);
  /** 段落链接跳过来那一下要闪的那几段（`jump`）：哪一号、量到的矩形。放完就是 `null`。 */
  const [jumpFlash, setJumpFlash] = useState<{ requestId: number; rects: readonly RelativeRect[] } | null>(null);
  /** 这一号 `landing` 到来那一刻的正文：之后量的时候正文不是它了（作者动过字），那一层就撤掉。 */
  const landingBaseRef = useRef<{ requestId: number; text: string } | null>(null);
  const savedSelectionRef = useRef<{
    chapterKey: string;
    text: string;
    from: number;
    to: number;
  } | null>(null);
  const [dragging, setDragging] = useState<BeatDrag | null>(null);
  const [initialDragging, setInitialDragging] =
    useState<InitialBeatDrag | null>(null);

  onTextChangeRef.current = onTextChange;
  onSelectionChangeRef.current = onSelectionChange;
  onBeatRangesDraftRef.current = onBeatRangesDraft;
  onBeatRangesCommitRef.current = onBeatRangesCommit;
  onBeatRangeRemoveRef.current = onBeatRangeRemove;
  onBeatAtCaretRef.current = onBeatAtCaret;
  onBeatModeExitRef.current = onBeatModeExit;
  onInitialBeatSelectionCompleteRef.current =
    onInitialBeatSelectionComplete;
  onInitialBeatSelectionCancelRef.current = onInitialBeatSelectionCancel;
  onWritingTargetHandledRef.current = onWritingTargetHandled;

  const resetFocus = useCallback(() => {
    savedSelectionRef.current = null;
    setSelectionVisuals([]);
    setNativeSelectionHere(false);
    const nativeSelection = window.getSelection();
    // 嵌在浮窗里：只清自己这一块里的（见 `embedded`）。
    if (nativeSelection !== null && (!embedded || selectionTouches(editorRef.current, nativeSelection))) {
      nativeSelection.removeAllRanges();
    }
    onSelectionChangeRef.current?.(null);
  }, [embedded]);

  const measureSelectionVisuals = useCallback(() => {
    const saved = savedSelectionRef.current;
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    if (
      saved === null ||
      saved.chapterKey !== chapterKey ||
      editor === null ||
      scroll === null
    ) {
      setSelectionVisuals([]);
      return;
    }
    const rawText = normalizeEditorText(editor);
    if (rawText.slice(saved.from, saved.to) !== saved.text) {
      savedSelectionRef.current = null;
      setSelectionVisuals([]);
      return;
    }
    setSelectionVisuals(selectionLineRects(editor, scroll, saved.from, saved.to));
  }, [chapterKey]);

  const measureBeatVisuals = useCallback(() => {
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    if (editor === null || scroll === null) {
      setBeatVisuals([]);
      setLiveVisuals([]);
      setLandingVisual(null);
      return;
    }
    const rawText = normalizeEditorText(editor);
    // 正式页面上改完的那一截（`landing`）：和候选那一层同一趟量。
    if (landing === null) {
      landingBaseRef.current = null;
      setLandingVisual(null);
    } else {
      if (landingBaseRef.current?.requestId !== landing.requestId) {
        landingBaseRef.current = { requestId: landing.requestId, text: rawText };
      }
      if (landingBaseRef.current.text !== rawText) {
        setLandingVisual(null);
      } else {
        const from = clamp(Math.min(landing.start, landing.end), 0, rawText.length);
        const to = clamp(Math.max(landing.start, landing.end), from, rawText.length);
        setLandingVisual({ from, to, rects: rangeRects(editor, scroll, from, to) });
      }
    }
    const paragraphs = manuscriptParagraphRanges(rawText);
    const scrollRect = scroll.getBoundingClientRect();
    const editorRect = editor.getBoundingClientRect();
    const handleLeft =
      editorRect.left - scrollRect.left + scroll.scrollLeft;
    const handleWidth = editorRect.width;
    const nextVisuals: BeatVisual[] = [];

    for (const band of beatBands) {
      if (band.range === null || paragraphs.length === 0) continue;
      const from = clamp(
        Math.min(band.range.start, band.range.end),
        0,
        rawText.length,
      );
      const to = clamp(
        Math.max(band.range.start, band.range.end),
        from,
        rawText.length,
      );
      if (to <= from) continue;
      const rects = rangeRects(editor, scroll, from, to);
      if (rects.length === 0) continue;
      const first = rects[0];
      const last = rects[rects.length - 1];
      const startParagraphIndex = closestParagraphIndex(paragraphs, from);
      const endParagraphIndex = closestParagraphIndex(
        paragraphs,
        Math.max(from, to - 1),
      );
      nextVisuals.push({
        ...band,
        from,
        to,
        color: band.color ?? manuscriptBeatColor(band.colorIndex),
        rects,
        startHandle: {
          // 这里的 22 **不是**标签那个被量翻的 22：句柄只在调整态出现，和标签互斥
          // （标签是 `!beatModeActive`），它是个要按的东西，不是一行小字，
          // 顶在行上方留出手指的地方是对的。所以这一波不跟着改。
          top: Math.max(6, first.top - 22),
          left: handleLeft,
          width: handleWidth,
        },
        endHandle: {
          top: last.top + last.height + 1,
          left: handleLeft,
          width: handleWidth,
        },
        removeHandle: {
          top: Math.max(4, first.top - 8),
          left: Math.min(
            handleLeft + handleWidth - 18,
            first.left + first.width + 7,
          ),
        },
        startParagraphIndex,
        endParagraphIndex,
        paragraphCount: endParagraphIndex - startParagraphIndex + 1,
        characterCount: manuscriptCharacterCount(rawText, from, to),
      });
    }
    setBeatVisuals(nextVisuals);

    /*
      候选那一层和真实那一层**在同一趟里量**，用的是同一个 `scrollRect`、同一份正文。
      分两趟量的话，中间只要有一次重排，两层就落在两套坐标上——而它们正是要叠着读的。
    */
    const nextLive: LiveBandVisual[] = [];
    for (const band of liveBands) {
      // 两档「界」（拆要多出来的、合要消失的）量的都是一个点，不是一段。
      if (band.of === "splitAt" || band.of === "mergeAt") {
        const rect = caretRect(editor, scroll, clamp(band.at, 0, rawText.length));
        if (rect !== null) nextLive.push({ band, rects: [rect] });
        continue;
      }
      const from = clamp(Math.min(band.start, band.end), 0, rawText.length);
      const to = clamp(Math.max(band.start, band.end), from, rawText.length);
      if (to <= from) continue;
      const rects = rangeRects(editor, scroll, from, to);
      if (rects.length === 0) continue;
      nextLive.push({ band, rects });
    }
    setLiveVisuals(nextLive);

    // 书里还没有的那几行节拍标签：量它开头那个字的位置，摆法同真标签（见下面节拍标签那一段）。
    const nextLabels: { label: Extract<LiveBeatLabel, { of: "added" }> & LiveFaint; rect: RelativeRect }[] = [];
    for (const label of liveBeatLabels) {
      if (label.of !== "added") continue;
      const rect = startRect(editor, scroll, clamp(label.at, 0, rawText.length), rawText.length);
      if (rect !== null) nextLabels.push({ label, rect });
    }
    setLiveLabelVisuals(nextLabels);
    measureSelectionVisuals();
  }, [beatBands, liveBands, liveBeatLabels, landing, measureSelectionVisuals]);

  const syncSelection = useCallback(() => {
    // 组合期间不报选区。守在这里而不是在每个调用点：`onInput`、`onKeyUp`（组合中每敲
    // 一个字母都发）、`onMouseUp` 与 `document` 上那个 `selectionchange` 监听都走这一条
    // 路，守一处就够。（~~`onScroll`~~ 那一路 2026-09-12 随 ✦ 小标记撤了：滚动不改选区，
    // 它从前重算一遍只是为了把标记和卡挪到新位置。）
    if (composingRef.current) return;
    const editor = editorRef.current;
    const nativeSelection = window.getSelection();
    if (
      editor === null ||
      nativeSelection === null ||
      nativeSelection.rangeCount === 0 ||
      nativeSelection.anchorNode === null ||
      nativeSelection.focusNode === null ||
      !editor.contains(nativeSelection.anchorNode) ||
      !editor.contains(nativeSelection.focusNode)
    ) {
      return;
    }
    // 不认 `each-line`：光标停在缩进占位前面就挪到后面（挪了会再来一次 `selectionchange`，那一次照常往下走）。
    if ((!supportsEachLineIndent() || enterSplitsIntoBlocks()) && nudgeCaretPastIndent(editor, nativeSelection)) return;
    setNativeSelectionHere(nativeSelectionPaintsIn(editor));

    const range = nativeSelection.getRangeAt(0);
    const rawText = normalizeEditorText(editor);
    const start = rangeOffset(editor, range.startContainer, range.startOffset);
    const end = rangeOffset(editor, range.endContainer, range.endOffset);
    const from = clamp(Math.min(start, end), 0, rawText.length);
    const rawTo = clamp(Math.max(start, end), from, rawText.length);
    const rawSelectedText = rawText.slice(from, rawTo);
    const hasTextRange = from < rawTo && rawSelectedText.trim() !== "";
    const to = hasTextRange ? rawTo : from;
    const selectedText = hasTextRange ? rawSelectedText : "";
    if (hasTextRange) {
      savedSelectionRef.current = {
        chapterKey,
        text: selectedText,
        from,
        to: rawTo,
      };
      const scroll = scrollRef.current;
      setSelectionVisuals(
        scroll === null ? [] : selectionLineRects(editor, scroll, from, rawTo),
      );
    } else {
      savedSelectionRef.current = null;
      setSelectionVisuals([]);
    }

    // `paragraphIndex` 的切法搬去了 `manuscript.ts` 的 `paragraphIndexAt`（原样搬，没改）：
    // 底栏引用条上「光标所在那一段」读的是同一刀，两处各切一次迟早对不上。
    onSelectionChangeRef.current?.({
      from,
      to,
      text: selectedText,
      paragraphIndex: paragraphIndexAt(rawText, from),
    });
    // ~~A fresh non-empty selection opens the card. A fresh caret only exposes the small marker.
    // When the author closes the card, the same focus remains and therefore stays closed.~~
    // 作者 2026-09-12 撤了卡和小标记（「职能移交给下方的输入框」）：选中一段、点一个位置，
    // 这一层都只报上去，屏幕上的反应是底栏输入框上方那条引用，不在正文上。
  }, [chapterKey]);

  /**
   * 把编辑器里现在这份文本交出去，顺带把光标旁那些东西对齐一次。
   *
   * `onInput` 与 `onCompositionEnd` 走的是同一条路——上屏那一刻和普通敲一个字，
   * 对这一层来说是同一件事：文本变成了这个样子。
   */
  const commitEditorText = useCallback(
    (editor: HTMLElement) => {
      if (!supportsEachLineIndent()) dropStrayIndents(editor);
      const before = lastEditorTextRef.current;
      const next = normalizeEditorText(editor);
      markBlockGaps(editor, next);
      lastEditorTextRef.current = next;
      onTextChangeRef.current(next, typedEdits(editor, before, next));
      syncSelection();
    },
    [syncSelection],
  );

  /**
   * 外面把这一章的字换成了 `next`（撤销 / 重做、全自动模式往这一章采纳、拆合落定、历史还原……）：重铺，**编辑区有焦点的话光标跟过去**
   * （单子 order-fe-editor-b2 第一条）。~~一律 `resetFocus()`~~：选区清掉、焦点还在，Chrome 把光标放到 0，接着打的字存在章首（exp 11-03：30k 字
   * 长章末尾 ⌘Z 之后打的字，存下的正文以它开头）。
   *
   * - `"map"`：原来的光标（选区两头）按这一次改动**的每一处**分别换算过去（`textChange.ts` 的 `mapSelection`：那一处在前面跟着挪长度差、在后面不动、
   *   落在被改的字里放到那一处新字末尾；order-fe-editor-r 第二条）；一头落进被改的字就收成一个光标。原来没有光标（焦点在、选区不在这里）就放在改动末尾。
   * - `"changeEnd"`：撤销 / 重做——放在被改的那一段新字的末尾。
   * - 一个数：就放在那儿（组完字合过以后，`finishComposition`）。
   *
   * 编辑区没焦点（作者的手在别处：按钮条、协作栏）：照旧清选区，不把焦点抢回来。光标落到看不见的地方时滚过去（同 `reveal`，上头留 72px）。
   */
  const applyOutsideText = useCallback(
    (editor: HTMLElement, next: string, caretTo: "map" | "changeEnd" | number) => {
      const before = lastEditorTextRef.current;
      const selection = window.getSelection();
      const focused = document.activeElement === editor;
      let held: { anchor: number; focus: number } | null = null;
      if (focused && selection !== null && selection.rangeCount > 0 && selection.anchorNode !== null && selection.focusNode !== null) {
        const anchor = editorOffsetOf(editor, selection.anchorNode, selection.anchorOffset);
        const focus = editorOffsetOf(editor, selection.focusNode, selection.focusOffset);
        if (anchor !== null && focus !== null) held = { anchor, focus };
      }
      const look = breakLookRef.current;
      renderEditorText(editor, next, look.gapHeight, look.indent);
      lastEditorTextRef.current = next;
      // 重铺了：组字所在的节点没了，浏览器不会再为它发 `compositionend`。
      composingRef.current = false;
      const typingElsewhere = document.activeElement instanceof HTMLElement && document.activeElement !== editor && document.activeElement.isContentEditable;
      if (!focused && typingElsewhere && (selection === null || !selectionTouches(editor, selection))) {
        /*
          作者正在另一块可编辑的正文里打字（同一章开了两份，那一份打的字这一份跟着重铺——作者 11-19 多开，单子 order-1119-layout-text D 第 3 条；浮窗里的章卡同理）：
          选区是那一块的，**不清、不报**——~~`resetFocus()`~~ 清的是整页选区，那一块的光标跟着没了，接着打的字一个个倒着插在章首（e2e `tabs-multi.spec.ts` 量到的）。
          只收掉这一块自己画的那一层。
        */
        savedSelectionRef.current = null;
        setSelectionVisuals([]);
        setNativeSelectionHere(false);
        return;
      }
      if (!focused || selection === null) {
        resetFocus();
        return;
      }
      const span = textChangeSpan(before, next);
      let anchor: number;
      let focus: number;
      if (typeof caretTo === "number") {
        anchor = focus = caretTo;
      } else if (span === null) {
        anchor = held?.anchor ?? 0;
        focus = held?.focus ?? 0;
      } else if (caretTo === "changeEnd" || held === null) {
        anchor = focus = span.afterEnd;
      } else {
        // 按每一处分别换算（`mapSelection`）：外面一次改了两处、光标停在两处之间没动的字里，照原样跟着那几个字走。
        ({ anchor, focus } = mapSelection(before, next, held));
      }
      savedSelectionRef.current = null;
      setSelectionVisuals([]);
      placeSelection(editor, selection, anchor, focus);
      syncSelection();
      const scroll = scrollRef.current;
      if (embedded || scroll === null) return;
      const rect = startRect(editor, scroll, focus, next.length);
      if (rect !== null && (rect.top < scroll.scrollTop + coveredNow() || rect.top + rect.height > scroll.scrollTop + scroll.clientHeight)) {
        scroll.scrollTop = scrollTopToShow(scroll, rect.top, 72);
      }
    },
    [embedded, resetFocus, syncSelection],
  );

  /**
   * 这一次组字完了：`compositionend`，或者浏览器把它丢了没发（`onInput` 里的 `composingLost`、失焦，见那两处）。组合期间外面没改字：照常交出去。
   * 改了（那时没铺，见下面那个 layout effect）：作者组进来的字合到外面那一版上（`mergeTyping`），铺一遍、光标放在组进来那几个字后面，交出去。
   */
  const finishComposition = useCallback(
    (editor: HTMLElement) => {
      composingRef.current = false;
      const base = lastEditorTextRef.current;
      const outside = textRef.current;
      if (outside === base) {
        commitEditorText(editor);
        return;
      }
      const merged = mergeTyping(base, normalizeEditorText(editor), outside);
      if (merged.caret < 0) {
        applyOutsideText(editor, outside, "map");
        return;
      }
      applyOutsideText(editor, merged.text, merged.caret);
      if (merged.text !== outside) onTextChangeRef.current(merged.text);
    },
    [applyOutsideText, commitEditorText],
  );

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (editor === null) return;

    if (previousChapterRef.current !== chapterKey) {
      renderEditorText(editor, text, look.metrics.gapHeight, indentFallback ? look.metrics.textIndent : null);
      lastEditorTextRef.current = text;
      previousChapterRef.current = chapterKey;
      // 组字中换了章：组字所在的节点跟着整章换掉，浏览器不发 `compositionend`。
      composingRef.current = false;
      resetFocus();
      return;
    }
    if (text === lastEditorTextRef.current) return;
    // 组字中：先不铺（见 `composingRef`）。组完了 `finishComposition` 拿最新那一份合。
    if (composingRef.current) return;
    const restored = restoredText !== null && restoredText.text === text && handledRestoredRef.current !== restoredText.requestId;
    if (restored) handledRestoredRef.current = restoredText.requestId;
    applyOutsideText(editor, text, restored ? "changeEnd" : "map");
    // 依赖里**故意不带排版那几样（`look.metrics`）**：字号、行距、段距、缩进变了不重铺（会把光标丢掉），
    // 只由下面那个 effect 把已有占位的高度（宽度）调一遍。这里读它们只是为了新铺的那一份。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyOutsideText, chapterKey, resetFocus, restoredText, text]);

  useLayoutEffect(() => {
    if (autoFocus) editorRef.current?.focus({ preventScroll: true });
  }, [autoFocus, chapterKey]);

  // 换章、重铺和回车生成的占位已经用了当前排版。只有设置变化或浏览器撤销找回旧节点时才要遍历整章。
  const retuneSpacers = useCallback((editor: HTMLElement) => {
    retuneParagraphGaps(editor, look.metrics.gapHeight);
    if (indentFallback) retuneParagraphIndents(editor, look.metrics.textIndent);
  }, [look.metrics.gapHeight, look.metrics.textIndent, indentFallback]);

  // 首次挂载时上面的 renderEditorText 已按当前设置铺好，跳过紧接着的整章扫描。
  const previousRetune = useRef(retuneSpacers);
  useLayoutEffect(() => {
    if (previousRetune.current === retuneSpacers) return;
    previousRetune.current = retuneSpacers;
    if (editorRef.current) retuneSpacers(editorRef.current);
  }, [retuneSpacers]);

  /*
    节拍标签、色带、选区高亮都是量出来再绝对定位的：字挪了就得重量。换章、改字、窗口缩放之外，**「字」里会改排版的那五样**（段距、
    字号、字体、宽度、首行缩进）一变，字也整片挪了——~~只在换章、改字时量~~：那时改完段距，段落往上收了，标签还挂在原来的高度，
    「未拆的信」吊在上一段的行尾（fe-para-spacing 在真浏览器里量出来的；字号那几样原来就这样，段距让它显眼了）。背景不改排版，不在里面。
    排在调占位高度那一个后面：先调高、再量。
  */
  useLayoutEffect(() => {
    measureBeatVisuals();
  }, [
    chapterKey,
    measureBeatVisuals,
    text,
    appearance.font,
    appearance.measureWidth,
    // 作者 11-19 的文本设置那几样（字号、行距、段前段后、空行、缩进）：落到像素上的那几个数一个变了就重量（`textMetrics`）。
    look.metrics.fontSize,
    look.metrics.lineHeight,
    look.metrics.gapHeight,
    look.metrics.paragraphExtra,
    look.metrics.padLeft,
    look.metrics.padRight,
    look.metrics.textIndent,
  ]);

  useEffect(() => {
    if (
      writingTarget === null ||
      writingTarget.chapterId !== chapterKey ||
      handledWritingTargetRef.current === writingTarget.requestId
    ) {
      return;
    }
    const scroll = scrollRef.current;
    if (scroll === null) return;
    const editor = editorRef.current;
    const wanted = writingTarget.find ?? "";
    const rawText = editor === null ? "" : normalizeEditorText(editor);
    const at = wanted === "" ? -1 : rawText.indexOf(wanted);
    if (editor !== null && at >= 0) {
      /*
        全书搜索点过来（单子 FINDWRITE 第 2 节，作者 12-22 清单 14「点正文命中，只跳到那一章的开头」）：滚到这一章里第一处，那几个字亮一下
        （同段落链接那一下的 `ParagraphFlash`），光标放在那几个字后面、焦点进正文（作者接着就能打字）。量不到位置（还没排版）先不记这一号，
        下一次重画再试（同 `jump`）。滚到哪记在滚动区上（`data-search-jump`，判据读它）。
      */
      const end = at + wanted.length;
      const rect = startRect(editor, scroll, at, rawText.length);
      if (rect === null) return;
      /*
        **等一帧再落、落了才吃掉这一号。** 在正文页点另一章的命中：会话先换到那一章，这一拍画的是**眼前这个标签**这一页（换了章），它的这个 effect 先跑；
        标签页那一层随后才把这个标签摆回原来那一章、给那一章新开一个标签（`TabsProvider` 的「会话 → 标签」）。当场落的话，眼前这一页吃掉了这一号、清掉，
        新开的那个标签挂上时已经没有这一号了——作者落在章首（e2e find-write 抓到的）。等一帧：这一页被摆回原章时 cleanup 撤掉这一帧，这一号留给新标签。
      */
      const requestId = writingTarget.requestId;
      const frame = window.requestAnimationFrame(() => {
        if (!editor.isConnected || handledWritingTargetRef.current === requestId) return;
        handledWritingTargetRef.current = requestId;
        scroll.scrollTop = scrollTopToShow(scroll, rect.top, JUMP_TOP);
        const top = scroll.scrollTop;
        const caret = rangeBetween(editor, end, end);
        const nativeSelection = window.getSelection();
        if (caret !== null && nativeSelection !== null) {
          editor.focus({ preventScroll: true });
          nativeSelection.removeAllRanges();
          nativeSelection.addRange(caret);
          // 放光标不该挪滚动：浏览器顺手滚了就滚回来（同 `restoreCaret`）。
          if (scroll.scrollTop !== top) scroll.scrollTop = top;
        }
        scroll.dataset.searchJump = `${at}:${end}`;
        // 号取负的：`jumpFlash` 也给段落链接用，那一路的号从 1 往上数，两路同时闪时 `key` 不撞。
        setJumpFlash({ requestId: -requestId, rects: selectionLineRects(editor, scroll, at, end) });
        onWritingTargetHandledRef.current?.();
      });
      return () => window.cancelAnimationFrame(frame);
    }
    if (writingTarget.beatId === null) {
      scroll.scrollTop = 0;
      if (wanted !== "") scroll.dataset.searchJump = "start";
      handledWritingTargetRef.current = writingTarget.requestId;
      onWritingTargetHandledRef.current?.();
      return;
    }
    const visual = beatVisuals.find((item) => item.id === writingTarget.beatId);
    if (visual === undefined) {
      const targetBand = beatBands.find((item) => item.id === writingTarget.beatId);
      if (targetBand?.range === null) {
        scroll.scrollTop = 0;
        handledWritingTargetRef.current = writingTarget.requestId;
        onWritingTargetHandledRef.current?.();
      }
      return;
    }
    scroll.scrollTop = scrollTopToShow(scroll, visual.rects[0]?.top ?? 0, 72);
    handledWritingTargetRef.current = writingTarget.requestId;
    onWritingTargetHandledRef.current?.();
    // `text`：搜索那一路量不到位置时等下一次重画再试（同 `jump`）。
  }, [beatBands, beatVisuals, chapterKey, writingTarget, text]);

  /**
   * 章内查找点名的那一处（还有底栏引用条、粘贴后放光标，都走 `reveal`）：选中它，需要的话滚到看得见。
   *
   * ~~**不抢焦点。** 作者这时候手在查找框里，`editor.focus()` 会把他打的字截走。选区是文档级的，不焦点也画得出来（浏览器画得淡一些，
   * 这是它的规矩，不是这里的 bug）。~~ 这里确实没调 `focus()`，可 `addRange` 把选区放进可编辑区时 Chrome 把焦点一起挪了进来（10-14 真浏览器
   * 量的，main 13a296d）：查找框里接着打的字、按的回车落进正文，换掉选中的命中——「北衙」打着打着成了「衙衙」，回车把命中换成一个换行，
   * 作者的书被悄悄改坏。所以章内查找那几下（`keepFocus`）**不碰原生选区**：命中记成这一层存着的选区、画在选区浮层上（同焦点移走以后那一段
   * 选区的画法），照样报上去，焦点留在查找框里。原生选区这时要是还落在正文里（作者点进正文选过一段，再点 ↓ 按钮），先撤掉，免得屏幕上两处
   * 都像选区。别的几路（底栏引用条、粘贴后放光标）作者的手不在别的框里，照旧选中原生选区，焦点跟着进正文正是要的。
   *
   * **只在看不见的时候滚。** 每按一次 ↑↓ 都硬滚一次，正文会在已经看得见的两处之间
   * 来回弹。jsdom 里所有 rect 都是 0，于是这一段在测试里从不触发——滚屏这件事本来就
   * 只有真浏览器量得准（同一个理由写在文件头上那段行距注释里）。
   *
   * **`useLayoutEffect`，放完 / 撤完原生选区当场记下它在不在这里**（~~`useEffect`~~，`nativeSelectionHere`）：底栏引用条那一下把原生选区
   * 放进正文时，选区浮层可能还画着（作者先点了协作栏）；查找那几下把正文里的原生选区撤掉时，浮层要当场接上。等 `selectionchange` 来再记会
   * 晚一帧：两层叠一帧，或者一帧什么都没有（e2e 逐帧量到过两层叠的那一帧）。layout effect 里的更新在这一帧画之前就做完。
   */
  // 挂上那一刻摆回光标（`restoreCaret`，只一次；章换了不再摆——那是另一个标签的事）。带 `chapterId` 的等到那一章再摆（重开书，见 `restoreCaret`）。
  const caretToRestore = useRef(restoreCaret);
  useLayoutEffect(() => {
    const wanted = caretToRestore.current;
    if (wanted !== null && wanted.chapterId !== undefined && wanted.chapterId !== chapterKey) return;
    caretToRestore.current = null;
    const editor = editorRef.current;
    const nativeSelection = window.getSelection();
    if (wanted === null || editor === null || nativeSelection === null) return;
    // 焦点从上一个标签的正文交过来（`focus`，见 `tabs/inTabs.ts` 的 `TabFocusHandoffContext`）：先把焦点拿过来——空章放不进选区也得拿。
    if (wanted.focus === true) editor.focus({ preventScroll: true });
    const rawText = normalizeEditorText(editor);
    const from = clamp(Math.min(wanted.from, wanted.to), 0, rawText.length);
    const to = clamp(Math.max(wanted.from, wanted.to), from, rawText.length);
    const range = rangeBetween(editor, from, to);
    if (range === null) return;
    const scroll = scrollRef.current;
    const top = scroll?.scrollTop ?? 0;
    nativeSelection.removeAllRanges();
    nativeSelection.addRange(range);
    // 放选区不该挪滚动（滚到哪由这个标签的记忆摆）：浏览器顺手滚了就滚回来。
    if (scroll !== null && scroll.scrollTop !== top) scroll.scrollTop = top;
  }, [chapterKey]);

  useLayoutEffect(() => {
    if (reveal === null || handledRevealRef.current === reveal.requestId) {
      return;
    }
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    const nativeSelection = window.getSelection();
    if (editor === null || scroll === null || nativeSelection === null) return;
    handledRevealRef.current = reveal.requestId;
    // 正在组字：选区挪走会把这次组字弄丢（同重铺），这一号不做——外面那一版组完才铺，到那时它说的偏移也对不上了。
    if (composingRef.current) return;

    const rawText = normalizeEditorText(editor);
    const from = clamp(Math.min(reveal.start, reveal.end), 0, rawText.length);
    const to = clamp(Math.max(reveal.start, reveal.end), from, rawText.length);
    const range = rangeBetween(editor, from, to);
    if (range === null) return;
    if (reveal.keepFocus === true) {
      if (selectionTouches(editor, nativeSelection)) nativeSelection.removeAllRanges();
      // 记法同 `syncSelection`：一段全是空白的不算选中，报成那一处的光标。
      const picked = rawText.slice(from, to);
      const hasTextRange = from < to && picked.trim() !== "";
      savedSelectionRef.current = hasTextRange ? { chapterKey, text: picked, from, to } : null;
      setSelectionVisuals(hasTextRange ? selectionLineRects(editor, scroll, from, to) : []);
      onSelectionChangeRef.current?.({
        from,
        to: hasTextRange ? to : from,
        text: hasTextRange ? picked : "",
        paragraphIndex: paragraphIndexAt(rawText, from),
      });
    } else {
      nativeSelection.removeAllRanges();
      nativeSelection.addRange(range);
    }
    // 两种走法都当场记下原生选区在不在这里：查找那几下它不在（浮层画命中），别的几下它在（浮层撤）。
    setNativeSelectionHere(nativeSelectionPaintsIn(editor));

    const rect = range.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    if (rect.height > 0 && (rect.top < scrollRect.top + coveredNow() || rect.bottom > scrollRect.bottom)) {
      scroll.scrollTop = scrollTopToShow(scroll, rect.top - scrollRect.top + scroll.scrollTop, 72);
    }
  }, [chapterKey, reveal]);

  /**
   * 「把存着的那段选区放回正文」（`restoreSelectionToken`，关章内查找时）：命中那一处变成正文里真的选区、焦点回正文。原生选区已经在正文里
   * 选着一段（作者自己点进来选过）就不动；存着的那段对不上正文了（替换改了字）、或者什么都没存，也不动、不抢焦点。
   */
  useEffect(() => {
    if (previousRestoreTokenRef.current === restoreSelectionToken) return;
    previousRestoreTokenRef.current = restoreSelectionToken;
    const editor = editorRef.current;
    const saved = savedSelectionRef.current;
    const nativeSelection = window.getSelection();
    if (editor === null || nativeSelection === null || saved === null || saved.chapterKey !== chapterKey) return;
    if (nativeSelection.rangeCount > 0 && !nativeSelection.isCollapsed && selectionTouches(editor, nativeSelection)) return;
    if (normalizeEditorText(editor).slice(saved.from, saved.to) !== saved.text) return;
    const range = rangeBetween(editor, saved.from, saved.to);
    if (range === null) return;
    editor.focus({ preventScroll: true });
    nativeSelection.removeAllRanges();
    nativeSelection.addRange(range);
  }, [chapterKey, restoreSelectionToken]);

  /**
   * 正式页面上改完的那一截：每一号滚一次，只在看不见的时候滚（同 `reveal` 那一段的口径），**不碰选区**。
   */
  /**
   * 书里已有的那几行节拍标签上的 diff 记号，按节拍 id。同一拍叠了几层时后写的赢（正看着的那一条排在最后，同色带那一层）。
   */
  const labelMarks = new Map<string, Exclude<LiveBeatLabel, { of: "added" }> & LiveFaint>();
  for (const label of liveBeatLabels) if (label.of !== "added") labelMarks.set(label.beatId, label);

  /**
   * 切到一条节拍提议：正文滚到那一拍的开头（`liveAnchor`），开头那一行摆在滚动区顶上往下 72px（同 `reveal` 滚过去那一下的留白）。
   * **不管看不看得见都滚**：作者要的是「跳到 beat 所在的开头」，不是「看不见才挪」。每个 `key` 滚一次；量不到位置（还没排版）时
   * 先不记这一号，下一次重画再试。
   */
  const handledAnchorRef = useRef<string | null>(null);
  useEffect(() => {
    // 眼下没有要对准的（看的不是节拍那几类、或者不在这一章）：记的那一号清掉，绕一圈回到同一条时照样再滚一次。
    if (liveAnchor === null) {
      handledAnchorRef.current = null;
      return;
    }
    if (handledAnchorRef.current === liveAnchor.key) return;
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    if (editor === null || scroll === null) return;
    const length = normalizeEditorText(editor).length;
    const rect = startRect(editor, scroll, clamp(liveAnchor.at, 0, length), length);
    if (rect === null) return;
    handledAnchorRef.current = liveAnchor.key;
    scroll.scrollTop = scrollTopToShow(scroll, rect.top, 72);
    // 对准的是正文里哪一处，记在滚动区上（判据读它：jsdom 不排版，滚到的像素说明不了对准的是哪儿）。
    scroll.dataset.liveAnchorAt = String(liveAnchor.at);
  }, [liveAnchor, text]);

  /*
    回复里的段落链接点过来（`jump`）：每一号滚一次。量不到位置（这一章还没排版、编辑区藏着）先不记这一号，下一次重画再试；这一章一个字都没有就直接
    滚到头。跳到哪儿记在滚动区上（`data-paragraph-jump`，判据读它：jsdom 不排版，滚到的像素说明不了对准的是哪儿）。
  */
  const handledJumpRef = useRef<number | null>(null);
  useEffect(() => {
    if (jump === null || handledJumpRef.current === jump.requestId) return;
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    if (editor === null || scroll === null) return;
    const rawText = normalizeEditorText(editor);
    const span = paragraphSpanByNumber(rawText, jump.from, jump.to);
    if (span === null) {
      handledJumpRef.current = jump.requestId;
      scroll.scrollTop = 0;
      scroll.dataset.paragraphJump = "start";
      setJumpFlash(null);
      return;
    }
    const rect = startRect(editor, scroll, span.start, rawText.length);
    if (rect === null) return;
    handledJumpRef.current = jump.requestId;
    scroll.scrollTop = scrollTopToShow(scroll, rect.top, JUMP_TOP);
    scroll.dataset.paragraphJump = `${span.start}:${span.end}`;
    setJumpFlash({ requestId: jump.requestId, rects: selectionLineRects(editor, scroll, span.start, span.end) });
  }, [jump, text]);

  /*
    卡上 ↗ 那一路（`scrollMemory`）：挂着就登记「此刻滚到哪」；退出 live 以后滚回 ↗ 之前那一处，每一号一次。正文是这一下才换上来的（预览刚收、刚换回这一章），
    排版还没撑到那么高时写下去会被夹小：每一帧再写一次，到了（差不过 1px）或者试满 30 帧才记这一号。
  */
  const registerScroll = scrollMemory?.register ?? null;
  useEffect(() => {
    if (registerScroll === null) return;
    registerScroll(() => scrollRef.current?.scrollTop ?? 0);
    return () => registerScroll(null);
  }, [registerScroll]);
  const restoreScroll = scrollMemory?.restore ?? null;
  const handledRestoreRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (restoreScroll === null || handledRestoreRef.current === restoreScroll.requestId) return;
    const scroll = scrollRef.current;
    if (scroll === null) return;
    let frame = 0;
    let tries = 0;
    const settle = () => {
      scroll.scrollTop = restoreScroll.top;
      if (Math.abs(scroll.scrollTop - restoreScroll.top) <= 1 || tries >= 30) {
        handledRestoreRef.current = restoreScroll.requestId;
        return;
      }
      tries += 1;
      frame = requestAnimationFrame(settle);
    };
    settle();
    return () => cancelAnimationFrame(frame);
  }, [restoreScroll, text]);

  const handledLandingRef = useRef<number | null>(null);
  useEffect(() => {
    if (landing === null || handledLandingRef.current === landing.requestId) return;
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    if (editor === null || scroll === null) return;
    handledLandingRef.current = landing.requestId;
    const rawText = normalizeEditorText(editor);
    const from = clamp(Math.min(landing.start, landing.end), 0, rawText.length);
    const to = clamp(Math.max(landing.start, landing.end), from, rawText.length);
    const startPoint = domPointAtOffset(editor, from);
    const endPoint = domPointAtOffset(editor, to);
    const range = document.createRange();
    try {
      range.setStart(startPoint.node, startPoint.offset);
      range.setEnd(endPoint.node, endPoint.offset);
    } catch {
      return;
    }
    const rect = range.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    if (rect.height > 0 && (rect.top < scrollRect.top + coveredNow() || rect.bottom > scrollRect.bottom)) {
      scroll.scrollTop = scrollTopToShow(scroll, rect.top - scrollRect.top + scroll.scrollTop, 72);
    }
  }, [landing]);

  /*
    **正文那一列的实际排版一变就重量**（作者 2026-09-29：「节奏在正文中的显示严重错位了……刷新了一下又对了」）。

    ~~`window` 的 `resize` 时重量~~：正文那一列的宽度不只跟着窗口变。拖左边目录栏、拖右边侧栏，窗口一像素没动，正文那一列窄了、
    居中的那一栏整个挪了，标签还挂在原处——fe-beat-remeasure 在真浏览器里量到横着错 25–66px；热更新只换了样式（正文那一列的
    内边距变了）时横着错 88px，也没有 `resize`。所以改成直接看正文：

    - `ResizeObserver` 看两样：滚动区的**宽度**（两边栏一拖、窗口一缩，它就变；只变高度——查找条开合、抬头多一行——不影响标签的
      相对坐标，不量），和正文那一框的**宽和高**（样式换了、字换了行数，它就变）。窗口缩放也落在滚动区宽度上，那一条监听因此删掉。
    - `document.fonts` 每加载完一批字体（`loadingdone`）量一次；挂上时还有字体在路上，就再等一次 `ready`。字形换了，折行就可能变。
    - **合并成一次**：连着报变化时（拖栏时每一帧都在变），等 `REMEASURE_SETTLE_MS` 里不再变了才量一次。拖一次栏量个位数次，不是每
      像素一次；代价是拖的过程中标签慢半拍，松手就对齐。
    - 量的还是 `measureBeatVisuals` 这一个（色带、选区高亮、live 候选、正式页面的淡黄落点都在它里面一起量），不另写一份。它每次渲染
      身份都可能变，所以经 `measureRef` 调，这里只挂一次。
  */
  const measureRef = useRef(measureBeatVisuals);
  measureRef.current = measureBeatVisuals;

  /*
   * 顶上叠着的那一块（`headerCover`）要知道正文滚动区是哪一个：挂上报一声、卸下报一声。嵌在别处的（`embedded`，没有自己的滚动区）不报。
   * 那一块变高变矮（`topInset`：查找条开合、抬头折行）时顶上的空白跟着变，字在滚动区里挪了——节拍标签、色带按滚动区量位置，当场重量一次（这一帧画之前）。
   * 收起 / 出来不改 `topInset`，不重量。
   */
  useLayoutEffect(() => {
    if (embedded || headerCover === null) return;
    headerCover.attach(scrollRef.current);
    return () => headerCover.attach(null);
  }, [embedded, headerCover]);
  const insetMeasuredRef = useRef(topInset);
  useLayoutEffect(() => {
    if (insetMeasuredRef.current === topInset) return;
    insetMeasuredRef.current = topInset;
    measureRef.current();
  }, [topInset]);
  useEffect(() => {
    const scroll = scrollRef.current;
    const editor = editorRef.current;
    if (scroll === null || editor === null) return;
    let alive = true;
    let timer: number | null = null;
    const schedule = () => {
      if (!alive) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (alive) measureRef.current();
      }, REMEASURE_SETTLE_MS);
    };

    const seen = new Map<Element, { width: number; height: number }>();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            let changed = false;
            for (const entry of entries) {
              const { width, height } = entry.contentRect;
              const before = seen.get(entry.target);
              seen.set(entry.target, { width, height });
              // 刚挂上时报的那一次是起点：挂上那一刻已经量过了（上面那个 `useLayoutEffect`）。
              if (before === undefined) continue;
              if (before.width !== width) changed = true;
              if (entry.target === editor && before.height !== height) changed = true;
            }
            if (changed) schedule();
          });
    observer?.observe(scroll);
    observer?.observe(editor);

    const fonts = typeof document !== "undefined" && "fonts" in document ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", schedule);
    if (fonts?.status === "loading") void fonts.ready.then(schedule, () => undefined);

    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
      observer?.disconnect();
      fonts?.removeEventListener?.("loadingdone", schedule);
    };
  }, []);

  useEffect(() => {
    if (previousResetTokenRef.current === resetSelectionToken) return;
    previousResetTokenRef.current = resetSelectionToken;
    resetFocus();
  }, [resetFocus, resetSelectionToken]);

  /*
    Firefox 里的回车（`insertParagraph`）、Shift+回车（`insertLineBreak`）：不让浏览器把那一段包成两个 `<div>`（`enterSplitsIntoBlocks` 抬头），自己插
    `paragraphBreakHTML` 那一截。用 `execCommand("insertHTML")` 插：那一笔进浏览器自己的撤销栈，⌘Z / Ctrl+Z 一下撤回原样（真 Firefox 109 / 158
    里核过）；~~自己拆文本节点、插节点~~：撤销栈里没有这一笔，撤销会把别的东西撤乱（段距占位那段注释讲过）。插完光标放进缩进占位后面那个文本节点
    （`caretIntoTextAfterIndent`：Firefox 109 会停在占位里面，158 接着打的字会打进占位）。组字中的回车是上屏，不碰。别的浏览器一个字不碰（Chromium
    包的 `<div>` 取字是对的）。
  */
  useEffect(() => {
    const editor = editorRef.current;
    if (editor === null || !enterSplitsIntoBlocks()) return;
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType !== "insertParagraph" && event.inputType !== "insertLineBreak") return;
      if (composingRef.current || event.isComposing) return;
      const selection = window.getSelection();
      if (selection === null || selection.rangeCount === 0 || !editor.contains(selection.anchorNode)) return;
      const look = breakLookRef.current;
      const html = paragraphBreakHTML(look.gapHeight, look.indent, caretAtEnd(editor, selection));
      event.preventDefault();
      document.execCommand("insertHTML", false, html);
      const after = window.getSelection();
      if (after !== null && editor.contains(after.anchorNode)) caretIntoTextAfterIndent(after);
    };
    editor.addEventListener("beforeinput", onBeforeInput);
    return () => editor.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  useEffect(() => {
    const onDocumentSelectionChange = () => {
      const editor = editorRef.current;
      const nativeSelection = window.getSelection();
      // 每一次都问：选区离开这里（点了协作栏的框、点了别的地方）也是一次 `selectionchange`，那一下浮层要接上。
      setNativeSelectionHere(nativeSelectionPaintsIn(editor));
      if (
        editor !== null &&
        nativeSelection !== null &&
        (editor.contains(nativeSelection.anchorNode) ||
          editor.contains(nativeSelection.focusNode))
      ) {
        syncSelection();
      }
    };
    document.addEventListener("selectionchange", onDocumentSelectionChange);
    return () =>
      document.removeEventListener(
        "selectionchange",
        onDocumentSelectionChange,
      );
  }, [syncSelection]);

  /** 选区浮层这一刻画不画：有一段存着的选区、而且浏览器没在这里画原生那层。 */
  const keptSelectionShown = selectionVisuals.length > 0 && !nativeSelectionHere;
  // 浮层画着的时候，同一段登记进 `::highlight`（字色）；不画、换了一段、卸掉都撤。和浮层同一拍（layout effect），不差一帧。
  useLayoutEffect(() => {
    const token = keptSelectionToken.current;
    const saved = savedSelectionRef.current;
    const editor = editorRef.current;
    const range = keptSelectionShown && saved !== null && editor !== null ? rangeBetween(editor, saved.from, saved.to) : null;
    if (range === null) return;
    keptSelectionRanges.set(token, range);
    publishKeptSelections();
    return () => {
      keptSelectionRanges.delete(token);
      publishKeptSelections();
    };
  }, [keptSelectionShown, selectionVisuals]);

  const rangeFromParagraphs = useCallback(
    (
      paragraphs: readonly ManuscriptParagraphRange[],
      startIndex: number,
      endIndex: number,
    ): BeatTextRange | null => {
      if (
        startIndex < 0 ||
        endIndex < startIndex ||
        endIndex >= paragraphs.length
      ) {
        return null;
      }
      return {
        start: paragraphs[startIndex].from,
        end: paragraphs[endIndex].to,
      };
    },
    [],
  );

  const paragraphSpanForBand = useCallback(
    (
      band: ManuscriptBeatBand | null,
      paragraphs: readonly ManuscriptParagraphRange[],
    ): { start: number; end: number } | null => {
      if (band?.range === null || band === null) return null;
      return {
        start: closestParagraphIndex(paragraphs, band.range.start),
        end: closestParagraphIndex(
          paragraphs,
          Math.max(band.range.start, band.range.end - 1),
        ),
      };
    },
    [],
  );

  const updatesForBoundary = useCallback(
    (drag: BeatDrag, paragraphIndex: number): readonly BeatRangeUpdate[] => {
      const active = beatBands[drag.activeIndex];
      const previous =
        drag.activeIndex > 0 ? beatBands[drag.activeIndex - 1] : null;
      const next =
        drag.activeIndex < beatBands.length - 1
          ? beatBands[drag.activeIndex + 1]
          : null;
      const target = clamp(
        paragraphIndex,
        drag.minimumParagraphIndex,
        drag.maximumParagraphIndex,
      );
      const updates: BeatRangeUpdate[] = [];

      if (drag.edge === "start") {
        updates.push({
          beatId: active.id,
          range: rangeFromParagraphs(
            drag.paragraphs,
            target,
            drag.fixedParagraphIndex,
          ),
        });
        if (previous !== null) {
          updates.push({
            beatId: previous.id,
            range:
              drag.previousOriginalSpan === null
                ? rangeFromParagraphs(
                    drag.paragraphs,
                    drag.previousRecoveryStart,
                    target - 1,
                  )
                : rangeFromParagraphs(
                    drag.paragraphs,
                    drag.previousOriginalSpan.start,
                    target - 1,
                  ),
          });
        }
        return updates;
      }

      updates.push({
        beatId: active.id,
        range: rangeFromParagraphs(
          drag.paragraphs,
          drag.fixedParagraphIndex,
          target,
        ),
      });
      if (next !== null) {
        updates.push({
          beatId: next.id,
          range:
            drag.nextOriginalSpan === null
              ? rangeFromParagraphs(
                  drag.paragraphs,
                  target + 1,
                  drag.nextRecoveryEnd,
                )
              : rangeFromParagraphs(
                  drag.paragraphs,
                  target + 1,
                  drag.nextOriginalSpan.end,
                ),
        });
      }
      return updates;
    },
    [beatBands, paragraphSpanForBand, rangeFromParagraphs],
  );

  const paragraphIndexAtPoint = useCallback(
    (
      paragraphs: readonly ManuscriptParagraphRange[],
      clientX: number,
      clientY: number,
    ) => {
      const editor = editorRef.current;
      if (editor === null) return null;
      const offset = caretOffsetFromPoint(editor, clientX, clientY);
      if (offset === null) return null;
      return closestParagraphIndex(paragraphs, offset);
    },
    [],
  );

  /**
   * 自动滚动那一帧，指针此刻压着第几段：指针最后在哪，纵坐标夹进**正文露在可见区里的那一截**（`manuscriptViewport`），按矩形认段
   * （`paragraphIndexAtClientY`）。指针拖出了可见区（上下）时落在看得见的最边上那一段，滚一点往前走一点；不认横坐标，拖到页边
   * 也照样跟着走。
   */
  const paragraphIndexAtDragEdge = useCallback(
    (paragraphs: readonly ManuscriptParagraphRange[]): number | null => {
      const at = dragPointerRef.current;
      const editor = editorRef.current;
      const container = scrollRef.current;
      if (at === null || editor === null || container === null) return null;
      const column = editor.getBoundingClientRect();
      const view = manuscriptViewport(container, coveredNow());
      const top = Math.max(view.top, column.top) + 1;
      const bottom = Math.min(view.bottom, column.bottom) - 1;
      if (bottom < top) return null;
      return paragraphIndexAtClientY(editor, paragraphs, clamp(at.y, top, bottom));
    },
    [],
  );

  /**
   * 一次拖节拍期间，拖到正文滚动区上 / 下沿就跟着滚（`dragAutoScroll.ts`）；回一个「停」，拖动那一侧在收尾时调。
   * 滚的是正文自己这一层（`scrollRef`），不是整个页面。嵌在浮窗章卡里的那一份不自己滚、也没有节拍模式，不起。
   * 松手 / 取消由拖动那一侧收尾时停；另外这一个指针失去捕获、窗口失焦（拖到一半切走了，松手可能根本不回来）也停滚——只停滚，
   * 拖动本身照旧等松手。
   */
  const autoScrollWhileDragging = useCallback(
    (pointerId: number, onEdgeFrame: () => void): (() => void) => {
      const container = scrollRef.current;
      if (embedded || container === null) return () => undefined;
      const stopScrolling = startAutoScroll({
        container,
        viewport: () => manuscriptViewport(container, coveredNow()),
        pointer: () => dragPointerRef.current,
        onEdgeFrame,
      });
      const lost = (event: PointerEvent) => {
        if (event.pointerId === pointerId) stopScrolling();
      };
      window.addEventListener("lostpointercapture", lost, true);
      window.addEventListener("blur", stopScrolling);
      return () => {
        stopScrolling();
        window.removeEventListener("lostpointercapture", lost, true);
        window.removeEventListener("blur", stopScrolling);
      };
    },
    [embedded],
  );

  useEffect(() => {
    if (dragging === null) return;
    /** `locate` 认指针压着第几段：指针那一路命中测试（`paragraphIndexAtPoint`），自动滚动那一帧按矩形（`paragraphIndexAtDragEdge`）。 */
    const updatesAt = (
      locate: (paragraphs: readonly ManuscriptParagraphRange[]) => number | null,
    ) => {
      const paragraphIndex = locate(dragging.paragraphs);
      return paragraphIndex === null
        ? null
        : updatesForBoundary(dragging, paragraphIndex);
    };
    const atPointer = (event: PointerEvent) =>
      (paragraphs: readonly ManuscriptParagraphRange[]) =>
        paragraphIndexAtPoint(paragraphs, event.clientX, event.clientY);
    const draft = (updates: readonly BeatRangeUpdate[] | null) => {
      if (updates === null) return;
      dragDraftRef.current = updates;
      onBeatRangesDraftRef.current?.(updates);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId !== dragging.pointerId) return;
      dragPointerRef.current = { x: event.clientX, y: event.clientY };
      draft(updatesAt(atPointer(event)));
    };
    edgeFrameRef.current = () => draft(updatesAt(paragraphIndexAtDragEdge));
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== dragging.pointerId) return;
      const updates = dragDraftRef.current ?? updatesAt(atPointer(event));
      if (updates !== null) {
        onBeatRangesCommitRef.current?.(
          updates,
          dragging.edge,
          dragging.beatId,
        );
      }
      dragDraftRef.current = null;
      setDragging(null);
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId !== dragging.pointerId) return;
      onBeatRangesDraftRef.current?.(dragging.originalUpdates);
      dragDraftRef.current = null;
      setDragging(null);
    };
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => {
      edgeFrameRef.current = null;
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  }, [dragging, paragraphIndexAtPoint, updatesForBoundary, paragraphIndexAtDragEdge]);

  const beginBeatDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    band: ManuscriptBeatBand,
    edge: "start" | "end",
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const editor = editorRef.current;
    if (editor === null || band.range === null) return;
    const paragraphs = manuscriptParagraphRanges(normalizeEditorText(editor));
    if (paragraphs.length === 0) return;

    const activeIndex = beatBands.findIndex((item) => item.id === band.id);
    if (activeIndex < 0) return;
    const activeSpan = paragraphSpanForBand(band, paragraphs);
    if (activeSpan === null) return;
    const adjacentIndex = edge === "start" ? activeIndex - 1 : activeIndex + 1;
    const adjacent = beatBands[adjacentIndex] ?? null;
    const adjacentSpan = paragraphSpanForBand(adjacent, paragraphs);
    const earlierSpan =
      activeIndex > 1
        ? paragraphSpanForBand(beatBands[activeIndex - 2], paragraphs)
        : null;
    const laterSpan =
      activeIndex < beatBands.length - 2
        ? paragraphSpanForBand(beatBands[activeIndex + 2], paragraphs)
        : null;
    let minimumParagraphIndex = activeSpan.start;
    let maximumParagraphIndex = activeSpan.end;

    if (edge === "start") {
      if (adjacentSpan !== null) {
        minimumParagraphIndex = adjacentSpan.start;
      } else {
        const earlier = beatBands
          .slice(0, Math.max(0, activeIndex - 1))
          .reverse()
          .map((item) => paragraphSpanForBand(item, paragraphs))
          .find((span) => span !== null);
        minimumParagraphIndex = earlier === undefined ? 0 : earlier.end + 1;
      }
    } else if (adjacentSpan !== null) {
      maximumParagraphIndex = adjacentSpan.end;
    } else {
      const later = beatBands
        .slice(activeIndex + 2)
        .map((item) => paragraphSpanForBand(item, paragraphs))
        .find((span) => span !== null);
      maximumParagraphIndex =
        later === undefined ? paragraphs.length - 1 : later.start - 1;
    }

    const affected = [band, adjacent].filter(
      (item): item is ManuscriptBeatBand => item !== null,
    );
    const originalUpdates = affected.map((item) => ({
      beatId: item.id,
      range: item.range,
    }));
    dragDraftRef.current = originalUpdates;
    dragPointerRef.current = { x: event.clientX, y: event.clientY };
    setDragging({
      beatId: band.id,
      edge,
      pointerId: event.pointerId,
      paragraphs,
      activeIndex,
      fixedParagraphIndex:
        edge === "start" ? activeSpan.end : activeSpan.start,
      previousOriginalSpan: paragraphSpanForBand(
        activeIndex > 0 ? beatBands[activeIndex - 1] : null,
        paragraphs,
      ),
      nextOriginalSpan: paragraphSpanForBand(
        activeIndex < beatBands.length - 1
          ? beatBands[activeIndex + 1]
          : null,
        paragraphs,
      ),
      previousRecoveryStart:
        earlierSpan === null ? 0 : earlierSpan.end + 1,
      nextRecoveryEnd:
        laterSpan === null ? paragraphs.length - 1 : laterSpan.start - 1,
      minimumParagraphIndex,
      maximumParagraphIndex,
      originalUpdates,
    });
  };

  const updatesForInitialRange = useCallback(
    (
      beatId: string,
      paragraphs: readonly ManuscriptParagraphRange[],
      startIndex: number,
      endIndex: number,
      originalSpans?: Readonly<
        Record<string, { start: number; end: number } | null>
      >,
    ): readonly BeatRangeUpdate[] => {
      const activeIndex = beatBands.findIndex((item) => item.id === beatId);
      if (activeIndex < 0) return [];
      const previous = activeIndex > 0 ? beatBands[activeIndex - 1] : null;
      const next =
        activeIndex < beatBands.length - 1
          ? beatBands[activeIndex + 1]
          : null;
      const updates: BeatRangeUpdate[] = [
        {
          beatId,
          range: rangeFromParagraphs(paragraphs, startIndex, endIndex),
        },
      ];
      const previousSpan =
        previous === null
          ? null
          : (originalSpans?.[previous.id] ??
            paragraphSpanForBand(previous, paragraphs));
      if (previous !== null && previousSpan !== null) {
        updates.push({
          beatId: previous.id,
          range: rangeFromParagraphs(
            paragraphs,
            previousSpan.start,
            Math.min(previousSpan.end, startIndex - 1),
          ),
        });
      }
      const nextSpan =
        next === null
          ? null
          : (originalSpans?.[next.id] ??
            paragraphSpanForBand(next, paragraphs));
      if (next !== null && nextSpan !== null) {
        updates.push({
          beatId: next.id,
          range: rangeFromParagraphs(
            paragraphs,
            Math.max(nextSpan.start, endIndex + 1),
            nextSpan.end,
          ),
        });
      }
      return updates;
    },
    [beatBands, paragraphSpanForBand, rangeFromParagraphs],
  );

  const beatModeActive = beatBands.some((band) => band.active);

  /**
   * 「点一下切到那个节拍」全项目只剩这一份实现。
   *
   * 从**段落序号**出发，不从光标出发：调整模式下正文的 pointerdown 已经被
   * `preventDefault()` 了，浏览器不再移动光标，读 `window.getSelection()` 读到的是
   * **上一次**的位置，会切到错误的节拍。这不是理论问题，是 `preventDefault` 的直接后果。
   */
  const switchBeatToParagraph = useCallback(
    (
      paragraphIndex: number,
      paragraphs: readonly ManuscriptParagraphRange[],
    ) => {
      const hit = beatBands.find((band) => {
        const span = paragraphSpanForBand(band, paragraphs);
        return (
          span !== null &&
          paragraphIndex >= span.start &&
          paragraphIndex <= span.end
        );
      });
      if (hit !== undefined) onBeatAtCaretRef.current?.(hit.id);
    },
    [beatBands, paragraphSpanForBand],
  );

  const beginInitialBeatSelection = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    // 调整模式（`beatModeActive && !initialBeatSelection`）下正文上的按下也归这条路：
    // 范围由拖动改，浏览器不再自己划词。`dragging !== null` 是给横向起止控制柄让路——
    // 它是 editor 的兄弟节点，本来就不冒泡到这里，这一条是保险。
    const takeoverActive = initialBeatSelection || beatModeActive;
    if (!takeoverActive || initialDragging !== null || dragging !== null) return;
    const activeIndex = beatBands.findIndex((item) => item.active);
    const active = beatBands[activeIndex];
    const editor = editorRef.current;
    if (active === undefined || editor === null) return;
    event.preventDefault();
    event.stopPropagation();
    resetFocus();
    const paragraphs = manuscriptParagraphRanges(normalizeEditorText(editor));
    const paragraphIndex = paragraphIndexAtPoint(
      paragraphs,
      event.clientX,
      event.clientY,
    );
    if (paragraphIndex === null) return;
    const previous = activeIndex > 0 ? beatBands[activeIndex - 1] : null;
    const next =
      activeIndex < beatBands.length - 1
        ? beatBands[activeIndex + 1]
        : null;
    const previousPrevious =
      activeIndex > 1 ? beatBands[activeIndex - 2] : null;
    const nextNext =
      activeIndex < beatBands.length - 2
        ? beatBands[activeIndex + 2]
        : null;
    const previousPreviousSpan = paragraphSpanForBand(
      previousPrevious,
      paragraphs,
    );
    const nextNextSpan = paragraphSpanForBand(nextNext, paragraphs);
    const minimum = previousPreviousSpan?.end !== undefined
      ? previousPreviousSpan.end + 1
      : 0;
    const maximum = nextNextSpan?.start !== undefined
      ? nextNextSpan.start - 1
      : paragraphs.length - 1;
    const anchor = clamp(paragraphIndex, minimum, maximum);
    const affectedBands = [previous, active, next].filter(
      (item): item is ManuscriptBeatBand => item !== null,
    );
    const originalUpdates = affectedBands.map((item) => ({
      beatId: item.id,
      range: item.range,
    }));
    const originalSpans = Object.fromEntries(
      affectedBands.map((item) => [
        item.id,
        paragraphSpanForBand(item, paragraphs),
      ]),
    );
    const mode = initialBeatSelection ? "initial" : "adjust";
    if (mode === "initial") {
      // 初始选区模式按下即成立一段——那时这个节拍本来就没有范围。
      const updates = updatesForInitialRange(
        active.id,
        paragraphs,
        anchor,
        anchor,
        originalSpans,
      );
      dragDraftRef.current = updates;
      onBeatRangesDraftRef.current?.(updates);
    } else {
      // 调整模式下按下什么都不画：这个节拍已经有范围了，先闪成一段再被切换覆盖回去是抖动；
      // 更糟的是 pointerup 那条路一旦出岔子，范围就真的被压成一段留在那儿了。
      dragDraftRef.current = null;
    }
    initialDragMovedRef.current = false;
    dragPointerRef.current = { x: event.clientX, y: event.clientY };
    setInitialDragging({
      beatId: active.id,
      mode,
      pointerId: event.pointerId,
      anchorParagraphIndex: anchor,
      pressedParagraphIndex: paragraphIndex,
      paragraphs: paragraphs.slice(minimum, maximum + 1).map((paragraph, index) => ({
        ...paragraph,
        index: minimum + index,
      })),
      originalUpdates,
      originalSpans,
    });
  };

  useEffect(() => {
    if (initialDragging === null) return;
    /** `locate` 认指针压着第几段：指针那一路命中测试，自动滚动那一帧按矩形（同起止把手那一条）。 */
    const updatesAt = (
      locate: (paragraphs: readonly ManuscriptParagraphRange[]) => number | null,
    ) => {
      const editor = editorRef.current;
      if (editor === null) return null;
      const fullParagraphs = manuscriptParagraphRanges(normalizeEditorText(editor));
      const paragraphIndex = locate(fullParagraphs);
      if (paragraphIndex === null) return null;
      const allowedIndices = initialDragging.paragraphs.map(
        (paragraph) => paragraph.index,
      );
      const minimum = Math.min(...allowedIndices);
      const maximum = Math.max(...allowedIndices);
      const current = clamp(paragraphIndex, minimum, maximum);
      // 跨没跨段,要拿**没夹过**的段落序号来判——夹过的那两个数在允许范围之外会双双
      // 落到同一个边界上:按下在 p3、拖到 p2 而允许范围只到 p2,anchor 和 current 都是 2,
      // 整段路程就此隐形,一次真拖动被读成点击,反手切到按下点所属的那个节拍去。
      // 「夹过的数不能拿来判身份」在切换那一侧已经认过一次（`pressedParagraphIndex`,
      // 见 `:104-109`）,这里是同一个洞的另一半。夹过的 anchor 只管算范围。
      if (paragraphIndex !== initialDragging.pressedParagraphIndex) {
        initialDragMovedRef.current = true;
      }
      return updatesForInitialRange(
        initialDragging.beatId,
        fullParagraphs,
        Math.min(initialDragging.anchorParagraphIndex, current),
        Math.max(initialDragging.anchorParagraphIndex, current),
        initialDragging.originalSpans,
      );
    };
    const atPointer = (event: PointerEvent) =>
      (paragraphs: readonly ManuscriptParagraphRange[]) =>
        paragraphIndexAtPoint(paragraphs, event.clientX, event.clientY);
    const draft = (updates: readonly BeatRangeUpdate[] | null) => {
      if (updates === null) return;
      // 调整模式下**没跨段就还是什么都不画**——这是按下那一处「先不画」的另一半。
      // 手指落下总会抖出几个 pointermove，每一个都会把这个节拍压成按下的那一段、
      // 顺手把前一个节拍清零；而松手走的是切换那条路，它不回滚任何东西，
      // 于是压过去的范围就那么留在屏幕上了。切换本身也会读到这份被压过的范围，
      // 切到错的节拍上去（AC4 第二条钉的就是这个）。
      if (initialDragging.mode === "adjust" && !initialDragMovedRef.current) {
        return;
      }
      dragDraftRef.current = updates;
      onBeatRangesDraftRef.current?.(updates);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== initialDragging.pointerId) return;
      dragPointerRef.current = { x: event.clientX, y: event.clientY };
      draft(updatesAt(atPointer(event)));
    };
    edgeFrameRef.current = () => draft(updatesAt(paragraphIndexAtDragEdge));
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== initialDragging.pointerId) return;
      const updates = dragDraftRef.current ?? updatesAt(atPointer(event));
      if (initialDragging.mode === "initial") {
        if (updates !== null) {
          onBeatRangesCommitRef.current?.(
            updates,
            "initial",
            initialDragging.beatId,
          );
        }
        dragDraftRef.current = null;
        setInitialDragging(null);
        onInitialBeatSelectionCompleteRef.current?.();
        return;
      }
      if (initialDragMovedRef.current) {
        if (updates !== null) {
          onBeatRangesCommitRef.current?.(
            updates,
            "drag",
            initialDragging.beatId,
          );
        }
      } else {
        // 没跨过段落 = 一次点击：只把当前节拍切到按下点那一个，不写任何范围。
        const editor = editorRef.current;
        if (editor !== null) {
          switchBeatToParagraph(
            initialDragging.pressedParagraphIndex,
            manuscriptParagraphRanges(normalizeEditorText(editor)),
          );
        }
      }
      dragDraftRef.current = null;
      setInitialDragging(null);
      // 调整模式不调 `onInitialBeatSelectionComplete`：那是初始选区模式的收尾，
      // 消费端拿它把整个模式关掉（`VariantAWrite.tsx` 的 `setInitialBeatId(null)`）。
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId !== initialDragging.pointerId) return;
      onBeatRangesDraftRef.current?.(initialDragging.originalUpdates);
      dragDraftRef.current = null;
      setInitialDragging(null);
      // 与 Escape 同一条口径：只有初始选区模式才因为取消而退出，调整模式回滚完留在原地。
      if (initialDragging.mode === "initial") {
        onInitialBeatSelectionCancelRef.current?.();
      }
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => {
      edgeFrameRef.current = null;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  }, [
    initialDragging,
    paragraphIndexAtPoint,
    switchBeatToParagraph,
    updatesForInitialRange,
    paragraphIndexAtDragEdge,
  ]);

  /**
   * 拖动期间的自动滚动：只跟着**这一次拖动**起停（按下时起、松手 / 取消 / Esc 收掉拖动时停），不跟着上面两条拖动的 effect 重起。
   *
   * ~~在拖动的 effect 里起~~：起止把手那一条的 effect 跟着 `updatesForBoundary` 变，而它跟着 `beatBands` 变——自动滚动每一帧重算
   * 落点、上面接住草稿重画一遍，`beatBands` 就换一个数组，effect 拆了重装，滚动那一圈也跟着从头起：上一帧的时间点、攒着的不满
   * 一像素的零头每帧清零。慢速时（刚进边上那一条）每帧该挪零点几像素，攒不起来就一下都不滚；每帧都按「第一帧」那 16.7ms 算，
   * 120Hz 的屏滚得是 60Hz 的两倍。变异「鼠标不动就不滚」也因此咬不住（每一帧都当指针刚动过）。
   */
  const dragPointerId = dragging?.pointerId ?? initialDragging?.pointerId ?? null;
  useEffect(() => {
    if (dragPointerId === null) return;
    return autoScrollWhileDragging(dragPointerId, () => edgeFrameRef.current?.());
  }, [dragPointerId, autoScrollWhileDragging]);

  useEffect(() => {
    if (!initialBeatSelection && !beatModeActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (initialDragging !== null) {
        onBeatRangesDraftRef.current?.(initialDragging.originalUpdates);
        setInitialDragging(null);
      }
      // 调整模式下 Escape 只回滚这一次拖动，人留在模式里：`onInitialBeatSelectionCancel`
      // 是初始选区模式的退出回调，消费端拿它把节拍整个取消掉。
      if (initialBeatSelection) {
        onInitialBeatSelectionCancelRef.current?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [beatModeActive, initialBeatSelection, initialDragging]);

  const activeVisual = beatVisuals.find((visual) => visual.active) ?? null;

  /*
    **节拍调整态两侧那两块压暗的页边，内沿贴着正文那一列的两边**（作者 09-30 截图：「节拍选区编辑时，两侧阴影区域未根据当前
    设置的宽度等进行调整」）。

    ~~`width: max(0px, calc(50% - 324px))`~~——324 是「标准」那一档 760 的一半减去那一列左右各 56 的内边距（`px-14`），只有标准
    那一档对：「字」里调成宽（900），两块各往正文里盖进 70px（作者截图上就是它）；调成窄（620），正文两边各空出 70px 没压暗。
    窗口比那一档还窄时那一列撑满、两边只剩 56px 的内边距，那个式子又算成 0 到 56 之间，一样贴不上。

    改成**直接量**：正文那一框（`editorRef`）的左右边，对着两块页边挂的那一层（`frameRef`）的左右边，差多少两块就多宽。量的是
    屏幕上真的那一列，所以宽度三档、窗口大小、两边栏宽、那一列的内边距怎么变都贴得上，不必再抄一份宽度（字号、首行缩进不动那一
    列的两边，本来就不影响）。

    **不走上面那套防抖重量**（`REMEASURE_SETTLE_MS`）：那一套要走遍每一拍量字形，贵，所以攒着量；这里只是两个矩形。拖栏时
    `ResizeObserver` 每报一次就量一次，宽度直接写到那两颗按钮的 `style` 上（不经 React 重画一遍），同一帧里就跟上，不慢半拍。
    两颗按钮的 `style` 因此不许再由 React 管（JSX 里不给 `style`），不然下一次重画会把量出来的宽度盖掉。
  */
  const frameRef = useRef<HTMLDivElement>(null);
  const leftMarginRef = useRef<HTMLButtonElement>(null);
  const rightMarginRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!beatModeActive) return;
    const frame = frameRef.current;
    const editor = editorRef.current;
    const left = leftMarginRef.current;
    const right = rightMarginRef.current;
    if (frame === null || editor === null || left === null || right === null) return;
    const hug = () => {
      const outer = frame.getBoundingClientRect();
      const column = editor.getBoundingClientRect();
      left.style.width = `${Math.max(0, column.left - outer.left)}px`;
      right.style.width = `${Math.max(0, outer.right - column.right)}px`;
    };
    hug();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(hug);
    // 那一层变宽变窄（窗口、两边栏），和正文那一框变宽变窄（「字」里换宽度、那一列的内边距变了）——两样都看。
    observer.observe(frame);
    observer.observe(editor);
    return () => observer.disconnect();
  }, [beatModeActive]);

  return (
    <div
      ref={scrollRef}
      /* 正文背景 ~~`bg-[#fffdf9]`~~ ~~现在是作者挑的一档~~——主题的正文纸面（`manuscriptLook`）。
         **底色和墨色是一对，一起换**——只换底色的话，选到「夜间」就是深底深字（现在墨色按纸面自己的深浅算）。
         `data-theme-bg-key`：开着背景图时这一层也铺图（底色写在行内，认不出类名，`theme/engine.ts` 的 `imageRules`）。 */
      style={{
        ...(surfaceAlpha === undefined
          ? look.surface
          : { background: `color-mix(in srgb, ${String(look.surface.backgroundColor)} calc(${surfaceAlpha} * 100%), transparent)` }),
        // 顶上叠着的那一块（`topInset`）底下留空白；浏览器自己把光标滚进来（打字到边上、Tab 进来）时也让出这一块（`scroll-padding-top`）。
        ...(topInset > 0 && !embedded ? { paddingTop: topInset, scrollPaddingTop: topInset } : {}),
        /*
          打字时光标下面留一截空白（单子 FINDWRITE 第 6 节：「写到章末时，光标贴着窗口最底下」）：浏览器自己把光标滚进来时（打字、回车、方向键挪光标）
          让出底下 `CARET_ROOM_BELOW` 这一截。只有浏览器滚光标那一下认它，作者自己滚（滚轮、拖滚动条）不受影响、不被拽回去。章末那一截最多到正文底下
          留的那段（`pb-16` + `py-5`，作者 11-14 · A 定的，没动）。
        */
        ...(embedded ? {} : { scrollPaddingBottom: CARET_ROOM_BELOW }),
      }}
      data-theme-bg-key={surfaceAlpha === undefined ? "fffdf9" : undefined}
      // 滚到哪记在这个标签的记忆里（作者 11-15 批的标签页，单子 order-tabs：「每个标签记着自己的样子……滚动位置」，`pageMemory.tsx`）：切走再切回来、两个正文标签各是各的。
      data-page-scroll={embedded ? undefined : `write:manuscript:${chapterKey}`}
      className={embedded ? "relative" : "relative min-h-0 flex-1 overflow-y-auto"}
      onPointerDown={(event) => {
        if (!beatModeActive || initialBeatSelection) return;
        const editor = editorRef.current;
        if (editor === null || editor.contains(event.target as Node)) return;
        const rect = editor.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right) {
          onBeatModeExitRef.current?.();
        }
      }}
    >
      {/*
        撑到全章那么高的一层，两侧页边就挂在它上面。

        这一层看着多余，其实是这两颗页边按钮唯一站得住的地方。它们是
        `absolute inset-y-0`，而 `absolute` 量的是**最近那个定位祖先的 padding box**。
        从前最近的那个是外面这个滚动容器——滚动容器的 padding box 就是它露在外面的
        那一屏，不是它里面那一长条正文。于是两侧的暗色只有一屏高，而且跟着正文一起
        往上卷：作者 2026-09-09 实测报的原话是「滚动正文后，下方 dim 部分消失」。
        `h-full` 换不掉这个毛病，`100%` 量的是同一个盒子。

        所以要有一层**真的和正文一样高**的东西给它们量。这一层里装着正文那一栏，
        高度就是正文的高度；`min-h-full` 保底一屏，短章也不会缩成一小块。

        `min-h-full` 是从下面那一栏搬上来的，不是新加的：百分比高度得有个确定高度的
        父盒子才算得出来，搬上来之后下面那一栏的父盒子高度是 auto，写在那里也是个
        不生效的类名。保底一屏这件事本身没变，换了一层做。

        底下那些绝对定位的东西（节拍标签、色带、起止控制柄~~、✦、协作卡~~——后两样 2026-09-12
        撤了）**故意留在外面**：
        它们只用 top/left 点定位，不拉伸，而这一层的左上角和滚动容器 padding box 的
        左上角在 scrollTop=0 时是同一个点——它们那套 `rect.top - scrollRect.top +
        scroll.scrollTop` 的坐标一个数都不用改。
      */}
      <div ref={frameRef} className="relative min-h-full">
        {beatModeActive && (
          <>
            {/* 两块多宽由上面那段量了写进 `style`（`frameRef` 那一段），这里不给 `style`。 */}
            <button
              ref={leftMarginRef}
              type="button"
              aria-label={
                initialBeatSelection
                  ? "取消设置节拍初始范围（左页边）"
                  : "退出节拍范围调整（左页边）"
              }
              onClick={() =>
                initialBeatSelection
                  ? onInitialBeatSelectionCancelRef.current?.()
                  : onBeatModeExitRef.current?.()
              }
              className="absolute inset-y-0 left-0 z-10 bg-(color:--c-172c2a)/18 transition"
            />
            <button
              ref={rightMarginRef}
              type="button"
              aria-label={
                initialBeatSelection
                  ? "取消设置节拍初始范围（右页边）"
                  : "退出节拍范围调整（右页边）"
              }
              onClick={() =>
                initialBeatSelection
                  ? onInitialBeatSelectionCancelRef.current?.()
                  : onBeatModeExitRef.current?.()
              }
              className="absolute inset-y-0 right-0 z-10 bg-(color:--c-172c2a)/18 transition"
            />
          </>
        )}
        {/*
          正文那一列多宽 ~~`max-w-[760px]`~~ ~~现在是作者挑的三档之一（作者 2026-09-20：
          「宽度（也就是每一行首尾的 width 占正文面积的比例，可以选择宽、标准、窄）」）~~：作者 11-19 起是按 px 存的一个数
          （`appearance.ts` 的 `measureWidth`，档位和范围在 `textLayout.ts`），760 还是「标准」那一档。

          ~~**底栏那个输入框也读同一个数**（`CollabDock` 的 composer 位）：这两处从来就是
          「和正文同宽」的一对~~——作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上，不再和正文同宽。

          底边 ~~`pb-52`（208px，为浮在下面的输入框留的那段空）~~ 收成 `pb-16`：输入框不压正文了（作者 11-14 · A：输入框挪进协作栏最底下），
          留的只是章末一段呼吸的地方。
        */}
        <div
          style={look.column}
          className={embedded ? "mx-auto px-1 pb-3 pt-1" : "mx-auto px-14 pb-16 pt-7"}
        >
          <div
            ref={editorRef}
            contentEditable={!readOnly}
            suppressContentEditableWarning
            role="textbox"
            aria-label={ariaLabel}
            aria-placeholder={placeholder}
            aria-multiline="true"
            aria-readonly={readOnly ? true : undefined}
            data-placeholder={placeholder}
            spellCheck={false}
            /*
             * `[&>div:not([data-tight])]:mt-[var(--paragraph-gap)]` 是给**作者当场敲出来的那一段**的。
             *
             * 实测：在这个 `pre-wrap` 的可编辑区里按一次回车，Chrome 不是往文本里插一个
             * `\n`，而是把后面整段裹进一个 `<div>`（这一条是 2026-09-20 在真浏览器里量
             * 出来的，不是推的）。那一下不会重铺内容——`useLayoutEffect` 只在换章或外面
             * 改了字时才重铺——所以刚敲出来的那一段拿不到上面那个占位。不给 `<div>` 也
             * 补一道的话，作者按下回车之后**看不出自己分了段**，而那正是这一条要治的事。
             *
             * 两套机制说的是同一件事，数也是同一个（`--paragraph-gap`）。下一次重铺会把
             * `<div>` 归一成「文本 + 占位」，不会越积越多。
             *
             * 字号与行高写在 `style` 上是为了和占位的高度同出一源（见文件头那一段）。
             *
             * **首行缩进走 `text-indent`，一个字符都不往正文里插。** 作者要的是
             * 「首行缩进字数」，而正文那串字是 AI 的「改第 5 段」、live diff、光标偏移
             * 换算共同依赖的东西——往里插两个全角空格，那些定位会整体错位，而屏幕上
             * 完全看不出来。
             *
             * `each-line` 这个关键字是必须的：`white-space: pre-wrap` 里一个 `\n` 只是
             * 一次强制换行，**不是新的块**，所以光写 `text-indent: 2em` 只会缩进整篇的
             * 第一行。`each-line` 让每一次强制换行之后都缩进，而自动折行不缩——正是
             * 「首行缩进」这四个字的意思。2026-09-20 在真浏览器里验过：首行左沿 40px、
             * 折行 0px、下一段首行 40px。
             *
             * 单位用 `em` 不用 px：作者存的是**几个字**，换字号时缩进跟着字走。
             *
             * 不认 `each-line` 的浏览器（Chrome 146、Firefox 121 之前）整条声明丢掉：那时只写 `Nem`，别的段开头靠一个不含字的占位
             * （`paragraphIndentStyle` 抬头，作者 10-20 定的「不到 95% 就兜底」）。
             *
             * 这几样的取值在 `manuscriptLook` 里，diff 视图（`PreviewManuscript`）读同一份。
             */
            style={look.text}
            className={
              embedded
                ? "relative z-[2] min-h-[4em] whitespace-pre-wrap break-words px-1 py-3 tracking-[0.01em] outline-none caret-(color:--c-9a5a00) empty:before:pointer-events-none empty:before:text-(color:--c-b8afa6) empty:before:content-[attr(data-placeholder)] [&>div:not([data-tight])]:mt-[var(--paragraph-gap)]"
                : "relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 tracking-[0.01em] outline-none caret-(color:--c-9a5a00) empty:before:pointer-events-none empty:before:text-(color:--c-b8afa6) empty:before:content-[attr(data-placeholder)] [&>div:not([data-tight])]:mt-[var(--paragraph-gap)]"
            }
            onPointerDown={(event) => {
              /*
                主键在正文里按下去：浏览器接手这里的选区（落一个光标、或者拖着划一段），浮层这一刻就撤。等 `selectionchange` 来再撤会慢
                一拍：那个事件是异步派的，拖出来的原生选区先画了一帧，浮层还在，两层叠着（e2e 逐帧量到过 1 帧）。之后的 `selectionchange`
                照常按真的选区重算。
              */
              if (event.button === 0) setNativeSelectionHere(true);
              beginInitialBeatSelection(event);
            }}
            onBlur={(event) => {
              // 失焦时还挂着「正在组字」：浏览器失焦会先把组字结掉、发 `compositionend`，这时候还挂着就是那一次被丢了（见 `composingRef`）。放下、
              // 把屏幕上的字交出去，再让外面落盘（`onBlur`）。
              if (composingRef.current) finishComposition(event.currentTarget);
              onBlur?.();
              /*
                焦点离开正文（点进协作栏的框……）：原生选区跟着搬走，选区浮层要接上。只等 `selectionchange` 会空几帧——那个事件异步派，
                React 再排一拍（e2e 量到过：点完协作栏紧接着那一次采样浮层还没有，下一次才有，中间那几帧选区什么底色都没有）。两手：

                - 焦点去的是能打字的地方（输入框、文本框、别处的可编辑区）：浏览器一定把文档选区换进那里，这一下就记成「不在这里」，
                  浮层跟着这次失焦一起画出来。
                - 去别处（按钮、空白处）选区可能还留在正文里画着：下一帧画之前（rAF 回调里，这时焦点、选区都换完了）按真的选区记一次，
                  `flushSync` 当场提交（同 `centerSqueeze.ts`）。

                之后的 `selectionchange` 照常再记一遍，结果一样。
              */
              const next = event.relatedTarget;
              if (next instanceof HTMLElement && !(editorRef.current?.contains(next) ?? false) && takesTyping(next)) {
                setNativeSelectionHere(false);
              }
              window.requestAnimationFrame(() => {
                flushSync(() => setNativeSelectionHere(nativeSelectionPaintsIn(editorRef.current)));
              });
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              // 上屏的那一下由这里交出去，不等下一个 `input`：浏览器之间
              // `compositionend` 与最后一个 `input` 谁先谁后并不一致，等它就有可能
              // 等不到。两个都到了也无妨——文本一样，第二次是空操作。
              // 组合期间外面改过这一章的话，这里合（`finishComposition`）。
              finishComposition(event.currentTarget);
            }}
            onInput={(event) => {
              const input = (event.nativeEvent as InputEvent).inputType;
              if (input === "historyUndo" || input === "historyRedo") retuneSpacers(event.currentTarget);
              if (composingRef.current) {
                // 组字里的那几下不交（见 `composingRef`）；可来的要是一个不是组字的 `input`，那次组字已经被浏览器丢了：放下，照常交。
                if (composingLost(event.nativeEvent)) finishComposition(event.currentTarget);
                return;
              }
              commitEditorText(event.currentTarget);
            }}
            /*
              粘贴、拖放一律按纯文本插（单子 order-fe-editor-b2 第四条）。~~交给浏览器~~：从 Word、网页、微信粘进来，Chromium 把剪贴板里的 HTML 原样插进
              来——屏幕上有粗体、颜色、图片，存下的是 `innerText`（`<p>` 还多出一行空行），刷新以后格式、图都没了，刷新之前偏移也跟着歪。取 `text/plain`、
              换行规整成 `\n`，用 `execCommand("insertText")` 插：走正常的 `input` → 交出去那条路，浏览器自己的撤销栈里也是这一笔（单编里 ⌘Z 照样撤得掉）。
              ~~`contenteditable="plaintext-only"`~~：MDN 版本表 × caniuse 全球用量算是 96%（Firefox 136 起才认，11-03 算的），过了 95% 那条线，
              可不认的浏览器把这个值当无效、整块变成不能编辑（真 Firefox 109 那一档就是）；它还改 Chromium 回车的样子（不再包 `<div>`，
              `enter-paragraphs.spec.ts` 守的就是那个）。不用。只读时 `contentEditable` 是假，浏览器根本不派 `paste` / `drop` 进来；这里再守一句。
            */
            onPaste={(event) => {
              if (readOnly) return;
              event.preventDefault();
              // 粘进来的空行去掉、每段一行，同导入一个口径（`textChange.ts` 的 `pastedText`，作者 11-19，单子 order-1119-layout-text B 第 7 条）。
              // 头一截、末一截要看粘完以后那一行（光标前那半行、后那半行）：段末粘「\n贴一」那个换行是另起一段，不是空行。
              const pasteInto = event.currentTarget;
              const pasteSelection = window.getSelection();
              const pasteRange = pasteSelection !== null && pasteSelection.rangeCount > 0 ? pasteSelection.getRangeAt(0) : null;
              const pasteFrom = pasteRange === null ? null : editorOffsetOf(pasteInto, pasteRange.startContainer, pasteRange.startOffset);
              const pasteTo = pasteRange === null ? null : editorOffsetOf(pasteInto, pasteRange.endContainer, pasteRange.endOffset);
              const around = pasteFrom === null || pasteTo === null ? undefined : lineAround(editorText(pasteInto), pasteFrom, pasteTo);
              const value = pastedText(event.clipboardData.getData("text/plain"), around);
              if (value !== "") document.execCommand("insertText", false, value);
            }}
            onDragStart={(event) => {
              const selection = window.getSelection();
              const editor = event.currentTarget;
              if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return;
              const range = selection.getRangeAt(0);
              const from = editorOffsetOf(editor, range.startContainer, range.startOffset);
              const to = editorOffsetOf(editor, range.endContainer, range.endOffset);
              dragFromHereRef.current = from === null || to === null ? null : { from, to };
            }}
            onDragEnd={() => {
              dragFromHereRef.current = null;
            }}
            onDrop={(event) => {
              if (readOnly) return;
              event.preventDefault();
              const source = dragFromHereRef.current;
              dragFromHereRef.current = null;
              // 只拖进来图片、文件（没有字）：什么都不插。
              const value = plainText(event.dataTransfer.getData("text/plain"));
              const editor = event.currentTarget;
              const selection = window.getSelection();
              let at = caretOffsetFromPoint(editor, event.clientX, event.clientY);
              if (value === "" || selection === null || at === null) return;
              // 自己删、自己插，不让浏览器在拖完以后再删一次源头（`move` 时它会删）。
              event.dataTransfer.dropEffect = "copy";
              editor.focus({ preventScroll: true });
              if (source !== null) {
                // 在正文里拖一段挪地方：放回它自己身上是什么都不做；不然先删掉原来那一段，落点在它后面的跟着往前挪。
                if (at >= source.from && at <= source.to) return;
                placeSelection(editor, selection, source.from, source.to);
                document.execCommand("delete");
                if (at > source.to) at -= source.to - source.from;
              }
              placeSelection(editor, selection, at, at);
              document.execCommand("insertText", false, value);
            }}
            onKeyDown={(event) => {
              // 不认 `each-line` 时段首退格、段尾 Delete 先拿掉缩进的占位（`clearIndentBeforeDelete`）。组字中的按键归输入法。
              if (!indentHelpers || composingRef.current || event.nativeEvent.isComposing) return;
              if (event.key === "Backspace" || event.key === "Delete") clearIndentBeforeDelete(event.currentTarget, event.key);
            }}
            onMouseUp={syncSelection}
            onKeyUp={syncSelection}
          />
        </div>
      </div>

      {/*
        浮窗里（`embedded`）：节拍标签只是字——摆法同下面主界面那一份，不能点、不进调整。
      */}
      {embedded &&
        beatVisuals.map((visual) => (
          <span
            key={`label-${visual.id}`}
            data-float-beat-label={visual.id}
            className="pointer-events-none absolute z-[4] flex items-center gap-2 px-1 py-0 text-[11px] font-medium leading-[12px] tracking-[0.08em]"
            style={{
              top: Math.max(6, visual.rects[0].top - look.metrics.lineGap / 2 - BEAT_LABEL_HEIGHT / 2),
              left: visual.rects[0].left - 3,
              color: `color-mix(in srgb, ${shownData(visual.color)} 68%, var(--c-8d847a))`,
            }}
          >
            <span className="h-px w-4 opacity-65" style={{ background: shownData(visual.color) }} />
            <span>{visual.title}</span>
          </span>
        ))}

      {!embedded && !beatModeActive &&
        beatVisuals.map((visual) => {
          const mark = labelMarks.get(visual.id);
          return (
          <button
            type="button"
            key={`label-${visual.id}`}
            aria-label={`调整节拍「${visual.title}」的正文范围`}
            data-live-beat-label={mark?.of}
            /*
              要删掉的那一拍、起点挪走后留在旧位置的那一枚是旧版那一侧（`DIFF_SIDE.before`）：显示新版时整枚（连同前面那一小截线）不画，新位置那一枚
              在下面绿的那一份里。原地改了的那一枚两版都在，不挂。
            */
            className={`${mark?.of === "removed" || mark?.of === "movedFrom" ? `${DIFF_SIDE.before} ` : ""}absolute z-[4] flex items-center gap-2 rounded-md px-1 py-0 text-[11px] font-medium leading-[12px] tracking-[0.08em] outline-none transition hover:bg-white/85 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)/40`}
            style={{
              // 在行间空隙里居中：空隙中点是 `rects[0].top − 空隙/2`，
              // 再把标签自己的一半让回去。两个数的来历见文件顶上那段注释。
              // `Math.max(6, ...)` 是第一行的保护：上面没有行，别跑出容器。
              top: Math.max(
                6,
                visual.rects[0].top -
                  look.metrics.lineGap / 2 -
                  BEAT_LABEL_HEIGHT / 2,
              ),
              left: visual.rects[0].left - 3,
              // 画着 diff 的那一行字色交给 `markClass`（行内样式会压过类）。
              color: mark === undefined ? `color-mix(in srgb, ${shownData(visual.color)} 68%, var(--c-8d847a))` : undefined,
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={() => onBeatAtCaretRef.current?.(visual.id)}
          >
            <span
              className="h-px w-4 opacity-65"
              style={{ background: shownData(visual.color) }}
            />
            <span className={mark === undefined ? undefined : `px-1 ${labelMarkClass(mark)}`}>{visual.title}</span>
          </button>
          );
        })}

      {/*
        live 正看着一条节拍提议时，书里**还没有**的那一行标签（新添的那一拍、拆出来的那一拍、起点挪到的新位置）：摆法同上面的真标签
        （行间空隙里、贴着那一拍开头那个字），样子是正文 diff 的新增色（`markClass`）。不能点——那一拍还没采纳，调它的范围无从谈起。
      */}
      {!beatModeActive &&
        liveLabelVisuals.map(({ label, rect }, index) => (
          <span
            key={`live-label-${index}`}
            data-live-beat-label="added"
            data-live-beat-label-at={label.at}
            aria-hidden="true"
            // 整枚是新版那一侧（`DIFF_SIDE.after`）：显示旧版时连同前面那一小截线一起不画。名字那一格自己带绿底（`markClass`）。
            className={`${DIFF_SIDE.after} pointer-events-none absolute z-[4] flex items-center gap-2 px-1 py-0 text-[11px] font-medium leading-[12px] tracking-[0.08em]`}
            style={{
              top: Math.max(6, rect.top - look.metrics.lineGap / 2 - BEAT_LABEL_HEIGHT / 2),
              left: rect.left - 3,
            }}
          >
            <span className={`h-px w-4 ${label.faint ? "bg-(color:--c-2f6b41)/40" : "bg-(color:--c-2f6b41)"}`} />
            <span className={`px-1 ${markClass("added", label.faint)}`}>{label.title}</span>
          </span>
        ))}

      {beatModeActive &&
        beatVisuals.map((visual) =>
          visual.rects.map((rect, index) => (
            <div
              key={`${visual.id}-${index}`}
              aria-hidden="true"
              className="pointer-events-none absolute z-[3] rounded-[3px]"
              style={{
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
                background: `color-mix(in srgb, ${shownData(visual.color)} ${visual.active ? 28 : 12}%, transparent)`,
                boxShadow: visual.active
                  ? `inset 0 -2px color-mix(in srgb, ${shownData(visual.color)} 72%, transparent)`
                  : "none",
              }}
            />
          )),
        )}

      {/*
        live 的候选范围：**另一层**，罩在真实色带上面。

        - `pointer-events-none`、`aria-hidden`：它不是一条能动的节拍。作者要改它得先
          采纳那一条提议（prd：应用之后才算数）。
        - 顺序照 `liveBandsOf` 给的（红先绿后），绿因此画在红上面：两段叠着时露出来的
          那截红正好是「要让出去的一段」。倒过来摆屏幕上只剩一片红。
        - 半透明：底下是作者的字，盖死了这一层就成了一块色板。
        - `z-[5]` 在真实色带（3）和节拍标签（4）之上——它说的是「此刻在看的是这一条」。
          标签仍然点得着（这一层不吃指针）。
      */}
      {landingVisual !== null && (
        /*
          正式页面上改完的那一截（`landing`）：一层淡黄（颜色同选区，`index.css` 的 `::selection`；`multiply` 只染底、字照旧是深的），读起来就是「指着这儿」，
          但它不是选区。在选区那一层底下。量不到矩形（jsdom、字还没排完）时照样挂着这一格，只是一块都不画。
        */
        <div
          data-formal-landing={`${landingVisual.from}:${landingVisual.to}`}
          aria-hidden="true"
          // `multiply` 挂在这一格上、不挂在里面那几块上：这一格带 `z-index`，自成一个层叠上下文，里面的块只会跟这一格（透明）混，
          // 盖在字上就是一块实色（真浏览器截图里看到过）。
          className="pointer-events-none absolute inset-0 z-[5] mix-blend-multiply"
        >
          {landingVisual.rects.map((rect, index) => (
            <div
              key={`landing-${index}`}
              className="absolute rounded-[3px] bg-(color:--c-f4dba4)"
              style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
            />
          ))}
        </div>
      )}
      {splitLine !== null && <SplitLineLayer line={splitLine} text={text} scrollRef={scrollRef} editorRef={editorRef} topInset={topInset} />}
      {jumpFlash !== null && (
        <ParagraphFlash
          key={jumpFlash.requestId}
          rects={jumpFlash.rects}
          onDone={() => setJumpFlash((held) => (held?.requestId === jumpFlash.requestId ? null : held))}
        />
      )}
      {keptSelectionShown && (
        /*
          选区浮层：焦点移走以后（点进底部协作栏的框）正文那段选区还看得见（`b16cc81`）。**只在原生选区不在这里画的时候画**
          （`nativeSelectionHere`），接上以后照原生那层的样子：颜色同 `index.css` 的 `::selection`（`#f4dba4`，不透明），一行一块满行高
          （`selectionLineRects`），**画在字底下**（`z-[1]`，正文是 `z-[2]`）——原生选区本来就画在正文那一层里、字的底下、节拍色带的底下，
          这里同一个先后。字色交给 `::highlight`（`KEPT_SELECTION_HIGHLIGHT`）。~~`z-[6]`、`rounded-[2px] bg-[#d9a84e]/35`~~：只有字那么高、
          一行一条带圆角，盖在字上；原生选区还在的时候它也画，作者 10-13 截到的就是两层叠在一起。
        */
        <div data-selection-overlay aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1]">
          {selectionVisuals.map((rect, index) => (
            <div
              key={`selection-${index}`}
              className="absolute bg-(color:--c-f4dba4)"
              style={{
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
              }}
            />
          ))}
        </div>
      )}

      {liveVisuals.map((visual, index) =>
        visual.band.of === "splitAt" || visual.band.of === "mergeAt" ? (
          /*
            一条界。**两档同一个形状、只换颜色**：拆要多出来的那一条画绿，合要消失的
            那几条画红。长得不一样的话，作者得先学两套记号才读得懂同一件事。
          */
          <div
            key={`live-${index}`}
            data-live-band={visual.band.of}
            aria-hidden={onLiveBandClick === undefined}
            onClick={onLiveBandClick}
            className={`${bandSide(visual.band.of)} absolute z-[5] rounded-full ${onLiveBandClick === undefined ? "pointer-events-none" : "cursor-pointer"} ${visual.band.of === "splitAt" ? "bg-(color:--c-2f6b41)" : "bg-(color:--c-9d5050)"}`}
            style={{
              top: visual.rects[0].top,
              left: visual.rects[0].left - 1,
              width: 2,
              height: visual.rects[0].height,
            }}
          />
        ) : (
          visual.rects.map((rect, at) => (
            <div
              key={`live-${index}-${at}`}
              data-live-band={visual.band.of}
              aria-hidden={onLiveBandClick === undefined}
              onClick={onLiveBandClick}
              className={`${bandSide(visual.band.of)} absolute z-[5] rounded-[3px] ${onLiveBandClick === undefined ? "pointer-events-none" : "cursor-pointer"}`}
              style={{
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
                background:
                  visual.band.of === "removed"
                    ? "color-mix(in srgb, var(--c-e3bcbc) 52%, transparent)"
                    : "color-mix(in srgb, var(--c-a8cdb4) 52%, transparent)",
                boxShadow:
                  visual.band.of === "removed"
                    ? "inset 0 -2px var(--c-d09a9a)"
                    : "inset 0 -2px var(--c-74b089)",
              }}
            />
          ))
        ),
      )}

      {activeVisual !== null && (
        <>
          <div
            className="pointer-events-none absolute z-[22] flex max-w-[360px] items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium shadow-sm"
            style={{
              top: Math.max(5, activeVisual.startHandle.top - 27),
              left: activeVisual.startHandle.left + 8,
              color: shownData(activeVisual.color),
              background: `color-mix(in srgb, ${shownData(activeVisual.color)} 13%, var(--c-fffdf9))`,
              borderLeft: `3px solid ${shownData(activeVisual.color)}`,
            }}
          >
            <span className="truncate">{chapterTitle}</span>
            <span className="opacity-45">·</span>
            <span className="truncate">{activeVisual.title}</span>
            <span title={CHARACTER_COUNT_RULE} className="shrink-0 tabular-nums opacity-70">
              {activeVisual.paragraphCount} 段 · {activeVisual.characterCount} 字
            </span>
          </div>
          <button
            type="button"
            aria-label={`移除节拍「${activeVisual.title}」的正文范围`}
            className="absolute z-30 grid h-5 w-5 place-items-center rounded-full border bg-(color:--c-fffdf9) text-[14px] leading-none shadow-sm transition hover:scale-110"
            style={{
              top: activeVisual.removeHandle.top,
              left: activeVisual.removeHandle.left,
              borderColor: shownData(activeVisual.color),
              color: shownData(activeVisual.color),
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={() => onBeatRangeRemoveRef.current?.(activeVisual.id)}
          >
            ×
          </button>
          <div
            className="pointer-events-none absolute z-20 flex h-[22px] items-center"
            style={{
              top: activeVisual.startHandle.top,
              left: activeVisual.startHandle.left,
              width: activeVisual.startHandle.width,
            }}
          >
            <span
              className="h-px flex-1 opacity-60"
              style={{ background: shownData(activeVisual.color) }}
            />
            <button
              type="button"
              role="slider"
              aria-orientation="vertical"
              aria-label={`调整节拍「${activeVisual.title}」起始段落`}
              aria-valuemin={1}
              aria-valuemax={activeVisual.endParagraphIndex + 1}
              aria-valuenow={activeVisual.startParagraphIndex + 1}
              aria-valuetext={`第 ${activeVisual.startParagraphIndex + 1} 段`}
              className="pointer-events-auto mx-2 grid h-5 w-11 shrink-0 touch-none place-items-center rounded-full border bg-(color:--c-fffdf9) shadow-sm outline-none transition hover:scale-105 focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)/50"
              style={{
                borderColor: shownData(activeVisual.color),
                cursor: "ns-resize",
              }}
              onPointerDown={(event) =>
                beginBeatDrag(event, activeVisual, "start")
              }
            >
              <span className="flex flex-col gap-[2px]">
                <span className="h-px w-3" style={{ background: shownData(activeVisual.color) }} />
                <span className="h-px w-3" style={{ background: shownData(activeVisual.color) }} />
                <span className="h-px w-3" style={{ background: shownData(activeVisual.color) }} />
              </span>
            </button>
            <span
              className="h-px flex-1 opacity-60"
              style={{ background: shownData(activeVisual.color) }}
            />
          </div>
          <div
            className="pointer-events-none absolute z-20 flex h-[22px] items-center"
            style={{
              top: activeVisual.endHandle.top,
              left: activeVisual.endHandle.left,
              width: activeVisual.endHandle.width,
            }}
          >
            <span
              className="h-px flex-1 opacity-60"
              style={{ background: shownData(activeVisual.color) }}
            />
            <button
              type="button"
              role="slider"
              aria-orientation="vertical"
              aria-label={`调整节拍「${activeVisual.title}」结束段落`}
              aria-valuemin={activeVisual.startParagraphIndex + 1}
              aria-valuemax={Math.max(
                activeVisual.startParagraphIndex + 1,
                manuscriptParagraphRanges(text).length,
              )}
              aria-valuenow={activeVisual.endParagraphIndex + 1}
              aria-valuetext={`第 ${activeVisual.endParagraphIndex + 1} 段`}
              className="pointer-events-auto mx-2 grid h-5 w-11 shrink-0 touch-none place-items-center rounded-full border bg-(color:--c-fffdf9) shadow-sm outline-none transition hover:scale-105 focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)/50"
              style={{
                borderColor: shownData(activeVisual.color),
                cursor: "ns-resize",
              }}
              onPointerDown={(event) =>
                beginBeatDrag(event, activeVisual, "end")
              }
            >
              <span className="flex flex-col gap-[2px]">
                <span className="h-px w-3" style={{ background: shownData(activeVisual.color) }} />
                <span className="h-px w-3" style={{ background: shownData(activeVisual.color) }} />
                <span className="h-px w-3" style={{ background: shownData(activeVisual.color) }} />
              </span>
            </button>
            <span
              className="h-px flex-1 opacity-60"
              style={{ background: shownData(activeVisual.color) }}
            />
          </div>
        </>
      )}

    </div>
  );
}
