import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  defaultBeatColor,
  manuscriptCharacterCount,
  manuscriptParagraphRanges,
  type ManuscriptParagraphRange,
} from "./manuscript";
import type { BeatRangeUpdate, BeatTextRange, WritingTarget } from "./types";

/**
 * 按这些键，作者是在挑位置，不是在写字。方向键、行首行尾、翻页——
 * 都是刻意把光标放到某处，所以标记应该重新出现。
 */
const CARET_PLACEMENT_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/**
 * 节拍浮标签要落在正文两行之间的空隙里。下面两个数是在**真浏览器**里量的
 * （headless chromium 1228 + 真 webfont 自托管，不是拿 line-height 推的）：
 *
 * - 正文 `text-[20px] leading-[2.15]`（见下面编辑器那个 div）→ 行盒 43px；
 * - 字形盒（ascent+descent）：Noto Serif SC 实测 **29px**，掉回 Songti SC 是 28px；
 * - 行间真空隙 = 行高 − 字形盒 = 43 − 29 = **14px**（回退字体下反而宽 1px，取窄的）。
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
 * `.trellis/tasks/08-30-beat-range-drag-in-adjust/research/label-gap-measure.md`。
 */
const MANUSCRIPT_LINE_GAP = 14;
const BEAT_LABEL_HEIGHT = 12;

export type ManuscriptSelection = {
  /** UTF-16 offsets in the current plain-text chapter. */
  from: number;
  to: number;
  /** Empty when the focus is a caret rather than a non-empty range. */
  text: string;
  paragraphIndex: number;
};

export type ManuscriptBeatBand = {
  id: string;
  title: string;
  range: BeatTextRange | null;
  colorIndex: number;
  color?: string;
  active: boolean;
};

type PositionedFocus = ManuscriptSelection & {
  panelTop: number;
  panelLeft: number;
  markerTop: number;
  markerLeft: number;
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
 * 今天只有章内查找在驱它：作者按 ↑↓ 换一处命中，选中要真的落在正文上，不是另铺一层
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
};

type PlainTextManuscriptProps = {
  chapterKey: string;
  chapterTitle: string;
  text: string;
  resetSelectionToken: number;
  beatBands?: readonly ManuscriptBeatBand[];
  onTextChange: (text: string) => void;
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
   * 「在当前位置打开协作卡」的一次性请求。形状照 `resetSelectionToken`：**变一次就
   * 做一次**，不是一份「卡该开着」的状态——卡开着没开着仍然是这一层自己的事（作者
   * 点一下正文就该关掉），外面只是偶尔来敲一下门。
   *
   * 今天只有正文上头那条按钮条的「AI 辅助 ✦」在敲：那颗按钮和正文里那个 ✦ 小标记
   * 是同一件事，走的也就是同一句 `setPanelVisibility(true)`——**没有光标就没有卡**
   * 这条规矩因此不用在两个地方各写一遍，`focus === null` 时这一句本来就什么都不画。
   */
  openPanelToken?: number;
  /** The card is intentionally rendered by the parent; this component only owns placement. */
  renderSelectionPanel: (
    selection: ManuscriptSelection,
    closePanel: () => void,
  ) => ReactNode;
};

export function manuscriptBeatColor(index: number): string {
  return defaultBeatColor(index);
}

function normalizeEditorText(root: HTMLElement): string {
  // Keep this a normal text surface. Do not trim, collapse blank lines, or otherwise
  // reinterpret the author's input in the prototype.
  return (root.innerText ?? root.textContent ?? "").replaceAll("\u00a0", " ");
}

function rangeOffset(root: HTMLElement, node: Node, offset: number): number {
  // Range#toString keeps this implementation independent of paragraph wrappers. The editor may
  // acquire div/br nodes after Enter, while the exposed authority remains plain text.
  const probe = document.createRange();
  probe.selectNodeContents(root);
  try {
    probe.setEnd(node, offset);
  } catch {
    return normalizeEditorText(root).length;
  }
  return probe.toString().length;
}

function domPointAtOffset(
  root: HTMLElement,
  targetOffset: number,
): { node: Node; offset: number } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, targetOffset);
  let lastTextNode: Node | null = null;
  let node = walker.nextNode();
  while (node !== null) {
    lastTextNode = node;
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) {
      return { node, offset: remaining };
    }
    remaining -= length;
    node = walker.nextNode();
  }
  if (lastTextNode !== null) {
    return {
      node: lastTextNode,
      offset: lastTextNode.textContent?.length ?? 0,
    };
  }
  return { node: root, offset: 0 };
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
  resetSelectionToken,
  beatBands = [],
  onTextChange,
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
  openPanelToken = 0,
  onWritingTargetHandled,
  renderSelectionPanel,
}: PlainTextManuscriptProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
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
   *  3. 光标旁的标记跟着候选串跑。
   *
   * 所以组合期间这三件一件都不做，等 `compositionend` 一次性做完。
   */
  const composingRef = useRef(false);
  /**
   * 光标旁那颗 ✦ 只跟「刻意放置光标」走，不跟「打字把光标推着走」走。
   *
   * 判据是**这一次光标移动是不是打字造成的**，不是**距上一次输入过了多久**：
   * 后者是个新的时间阈值，正在写的人只要停顿够久就又会被它戳一下。
   * 打字（含输入法组合）把它置真并当场藏掉标记；鼠标点击、方向键、拖选把它置假，
   * 之后原来那 3 秒淡出照旧。
   */
  const caretMovedByInputRef = useRef(false);
  const previousResetTokenRef = useRef(resetSelectionToken);
  const previousOpenPanelTokenRef = useRef(openPanelToken);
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
  const focusRef = useRef<PositionedFocus | null>(null);
  const dragDraftRef = useRef<readonly BeatRangeUpdate[] | null>(null);
  /**
   * 这次接管的拖动有没有**跨过段落**。判据是段落序号变过，不是像素距离：段落是本项目
   * 的最小语义单位，而 jsdom 里没有真实排版，像素阈值不可测。调整模式靠它分开
   * 「拖了一段范围」和「只是点了一下」。
   */
  const initialDragMovedRef = useRef(false);
  const lastEditorPointerRef = useRef<{
    x: number;
    y: number;
    at: number;
  } | null>(null);
  const [focus, setFocus] = useState<PositionedFocus | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [markerVisible, setMarkerVisible] = useState(false);
  const [markerHovered, setMarkerHovered] = useState(false);
  const [beatVisuals, setBeatVisuals] = useState<readonly BeatVisual[]>([]);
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

  const setPanelVisibility = useCallback((open: boolean) => {
    setPanelOpen(open);
    // 关掉卡片会把小标记放出来——但打字造成的那次「关卡片」不算，否则
    // `syncSelection` 里紧跟着的这一句会把上一行刚藏起来的标记又放回去。
    setMarkerVisible(
      !open && focusRef.current !== null && !caretMovedByInputRef.current,
    );
    if (open) setMarkerHovered(false);
  }, []);

  const resetFocus = useCallback(() => {
    const nativeSelection = window.getSelection();
    if (nativeSelection !== null) {
      nativeSelection.removeAllRanges();
    }
    focusRef.current = null;
    setFocus(null);
    setMarkerVisible(false);
    setMarkerHovered(false);
    setPanelVisibility(false);
    onSelectionChangeRef.current?.(null);
  }, [setPanelVisibility]);

  /** 打字：标记当场就藏，不等那 3 秒，也不等下一次 `syncSelection`。 */
  const markCaretMovedByInput = useCallback(() => {
    caretMovedByInputRef.current = true;
    setMarkerVisible(false);
  }, []);

  /** 刻意放置光标：鼠标点击、方向键、拖选。之后标记可以再出现。 */
  const markCaretPlacedDeliberately = useCallback(() => {
    caretMovedByInputRef.current = false;
  }, []);

  const measureBeatVisuals = useCallback(() => {
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    if (editor === null || scroll === null) {
      setBeatVisuals([]);
      return;
    }
    const rawText = normalizeEditorText(editor);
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
      const startPoint = domPointAtOffset(editor, from);
      const endPoint = domPointAtOffset(editor, to);
      const range = document.createRange();
      try {
        range.setStart(startPoint.node, startPoint.offset);
        range.setEnd(endPoint.node, endPoint.offset);
      } catch {
        continue;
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
      if (sourceRects.length === 0) continue;
      const rects = sourceRects.map((rect) => ({
        top: rect.top - scrollRect.top + scroll.scrollTop,
        left: rect.left - scrollRect.left + scroll.scrollLeft,
        width: Math.max(2, rect.width),
        height: rect.height,
      }));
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
  }, [beatBands]);

  const syncSelection = useCallback(() => {
    // 组合期间不动光标旁那些东西。守在这里而不是在每个调用点：`onInput`、
    // `onKeyUp`（组合中每敲一个字母都发）、`onMouseUp`、`onScroll` 与
    // `document` 上那个 `selectionchange` 监听都走这一条路，守一处就够。
    if (composingRef.current) return;
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    const nativeSelection = window.getSelection();
    if (
      editor === null ||
      scroll === null ||
      nativeSelection === null ||
      nativeSelection.rangeCount === 0 ||
      nativeSelection.anchorNode === null ||
      nativeSelection.focusNode === null ||
      !editor.contains(nativeSelection.anchorNode) ||
      !editor.contains(nativeSelection.focusNode)
    ) {
      return;
    }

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

    const rects = Array.from(range.getClientRects());
    let rangeRect = rects.at(-1) ?? range.getBoundingClientRect();
    let visualRight = rangeRect.right || rangeRect.left;
    let pointerAnchored = false;
    const computed = window.getComputedStyle(editor);
    const lineHeight = Number.parseFloat(computed.lineHeight) || 34;
    const recentPointer = lastEditorPointerRef.current;
    if (
      from === to &&
      recentPointer !== null &&
      performance.now() - recentPointer.at < 800
    ) {
      const caretCandidates: Array<{ rect: DOMRect; x: number }> = [];
      if (from > 0) {
        const previousStart = domPointAtOffset(editor, from - 1);
        const previousEnd = domPointAtOffset(editor, from);
        const previousRange = document.createRange();
        try {
          previousRange.setStart(previousStart.node, previousStart.offset);
          previousRange.setEnd(previousEnd.node, previousEnd.offset);
          const previousRect = Array.from(previousRange.getClientRects()).at(-1);
          if (previousRect !== undefined && previousRect.width > 0) {
            caretCandidates.push({ rect: previousRect, x: previousRect.right });
          }
        } catch {
          // The browser caret rect remains the fallback.
        }
      }
      if (from < rawText.length) {
        const nextStart = domPointAtOffset(editor, from);
        const nextEnd = domPointAtOffset(editor, from + 1);
        const nextRange = document.createRange();
        try {
          nextRange.setStart(nextStart.node, nextStart.offset);
          nextRange.setEnd(nextEnd.node, nextEnd.offset);
          const nextRect = Array.from(nextRange.getClientRects())[0];
          if (nextRect !== undefined && nextRect.width > 0) {
            caretCandidates.push({ rect: nextRect, x: nextRect.left });
          }
        } catch {
          // The browser caret rect remains the fallback.
        }
      }
      const closest = caretCandidates.sort(
        (left, right) =>
          Math.abs(left.rect.top + left.rect.height / 2 - recentPointer.y) -
          Math.abs(right.rect.top + right.rect.height / 2 - recentPointer.y),
      )[0];
      const closestDistance =
        closest === undefined
          ? Number.POSITIVE_INFINITY
          : Math.abs(
              closest.rect.top + closest.rect.height / 2 - recentPointer.y,
            );
      const nativeRectMissing =
        rangeRect.width === 0 &&
        rangeRect.height === 0 &&
        rangeRect.left === 0 &&
        rangeRect.top === 0;
      if (closest !== undefined && closestDistance <= lineHeight * 0.65) {
        rangeRect = closest.rect;
        visualRight = closest.x;
      } else if (nativeRectMissing || closestDistance > lineHeight * 0.65) {
        const editorRect = editor.getBoundingClientRect();
        const pointerX = clamp(
          recentPointer.x,
          editorRect.left + 2,
          editorRect.right - 2,
        );
        rangeRect = new DOMRect(
          pointerX,
          recentPointer.y - lineHeight / 2,
          1,
          lineHeight,
        );
        visualRight = pointerX;
        pointerAnchored = true;
      }
    }
    const visualHeight = rangeRect.height || lineHeight;
    const visualBottom = rangeRect.top + visualHeight;
    const scrollRect = scroll.getBoundingClientRect();
    const panelWidth = Math.min(430, Math.max(320, scroll.clientWidth - 48));
    const panelLeft = clamp(
      rangeRect.left - scrollRect.left,
      20,
      Math.max(20, scroll.clientWidth - panelWidth - 20),
    );
    const panelTop = Math.max(
      24,
      visualBottom - scrollRect.top + scroll.scrollTop + 14,
    );
    const markerLeft = clamp(
      pointerAnchored && recentPointer !== null
        ? recentPointer.x - scrollRect.left + scroll.scrollLeft - 14
        : visualRight - scrollRect.left + scroll.scrollLeft - 8,
      18,
      Math.max(18, scroll.clientWidth - 30),
    );
    const markerTop = Math.max(
      18,
      pointerAnchored && recentPointer !== null
        ? recentPointer.y - scrollRect.top + scroll.scrollTop - 14
        : visualBottom - scrollRect.top + scroll.scrollTop + 3,
    );
    const before = rawText.slice(0, from);
    const nextFocus: PositionedFocus = {
      from,
      to,
      text: selectedText,
      paragraphIndex: Math.max(0, before.split(/\n\s*\n/).length - 1),
      panelTop,
      panelLeft,
      markerTop,
      markerLeft,
    };
    const previous = focusRef.current;
    const sameLocation =
      previous !== null &&
      previous.from === nextFocus.from &&
      previous.to === nextFocus.to &&
      previous.text === nextFocus.text;

    focusRef.current = nextFocus;
    setFocus(nextFocus);
    setMarkerVisible(!hasTextRange && !caretMovedByInputRef.current);
    setMarkerHovered(false);
    onSelectionChangeRef.current?.(nextFocus);
    // A fresh non-empty selection opens the card. A fresh caret only exposes the small marker.
    // When the author closes the card, the same focus remains and therefore stays closed.
    if (!sameLocation) {
      setPanelVisibility(hasTextRange);
    }
  }, [setPanelVisibility]);

  /**
   * 把编辑器里现在这份文本交出去，顺带把光标旁那些东西对齐一次。
   *
   * `onInput` 与 `onCompositionEnd` 走的是同一条路——上屏那一刻和普通敲一个字，
   * 对这一层来说是同一件事：文本变成了这个样子。
   */
  const commitEditorText = useCallback(
    (editor: HTMLElement) => {
      const next = normalizeEditorText(editor);
      lastEditorTextRef.current = next;
      onTextChangeRef.current(next);
      syncSelection();
    },
    [syncSelection],
  );

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (editor === null) return;

    const chapterChanged = previousChapterRef.current !== chapterKey;
    const changedOutsideEditor = text !== lastEditorTextRef.current;
    if (chapterChanged || changedOutsideEditor) {
      editor.textContent = text;
      lastEditorTextRef.current = text;
      previousChapterRef.current = chapterKey;
      resetFocus();
    }
  }, [chapterKey, resetFocus, text]);

  useLayoutEffect(() => {
    measureBeatVisuals();
  }, [chapterKey, measureBeatVisuals, text]);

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
    if (writingTarget.beatId === null) {
      scroll.scrollTop = 0;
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
    scroll.scrollTop = Math.max(0, (visual.rects[0]?.top ?? 0) - 72);
    handledWritingTargetRef.current = writingTarget.requestId;
    onWritingTargetHandledRef.current?.();
  }, [beatBands, beatVisuals, chapterKey, writingTarget]);

  /**
   * 章内查找点名的那一处：选中它，需要的话滚到看得见。
   *
   * **不抢焦点。** 作者这时候手在查找框里，`editor.focus()` 会把他打的字截走。选区是
   * 文档级的，不焦点也画得出来（浏览器画得淡一些，这是它的规矩，不是这里的 bug）。
   *
   * **只在看不见的时候滚。** 每按一次 ↑↓ 都硬滚一次，正文会在已经看得见的两处之间
   * 来回弹。jsdom 里所有 rect 都是 0，于是这一段在测试里从不触发——滚屏这件事本来就
   * 只有真浏览器量得准（同一个理由写在文件头上那段行距注释里）。
   */
  useEffect(() => {
    if (reveal === null || handledRevealRef.current === reveal.requestId) {
      return;
    }
    const editor = editorRef.current;
    const scroll = scrollRef.current;
    const nativeSelection = window.getSelection();
    if (editor === null || scroll === null || nativeSelection === null) return;
    handledRevealRef.current = reveal.requestId;

    const rawText = normalizeEditorText(editor);
    const from = clamp(Math.min(reveal.start, reveal.end), 0, rawText.length);
    const to = clamp(Math.max(reveal.start, reveal.end), from, rawText.length);
    const startPoint = domPointAtOffset(editor, from);
    const endPoint = domPointAtOffset(editor, to);
    const range = document.createRange();
    try {
      range.setStart(startPoint.node, startPoint.offset);
      range.setEnd(endPoint.node, endPoint.offset);
    } catch {
      return;
    }
    nativeSelection.removeAllRanges();
    nativeSelection.addRange(range);

    const rect = range.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    if (rect.height > 0 && (rect.top < scrollRect.top || rect.bottom > scrollRect.bottom)) {
      scroll.scrollTop = Math.max(
        0,
        rect.top - scrollRect.top + scroll.scrollTop - 72,
      );
    }
  }, [reveal]);

  useEffect(() => {
    const onResize = () => measureBeatVisuals();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [measureBeatVisuals]);

  useEffect(() => {
    if (previousResetTokenRef.current === resetSelectionToken) return;
    previousResetTokenRef.current = resetSelectionToken;
    resetFocus();
  }, [resetFocus, resetSelectionToken]);

  /** 外面敲门：把卡打开。跟正文里那个 ✦ 小标记按下去走的是同一句。 */
  useEffect(() => {
    if (previousOpenPanelTokenRef.current === openPanelToken) return;
    previousOpenPanelTokenRef.current = openPanelToken;
    setPanelVisibility(true);
  }, [openPanelToken, setPanelVisibility]);

  useEffect(() => {
    const onDocumentSelectionChange = () => {
      const editor = editorRef.current;
      const nativeSelection = window.getSelection();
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

  useEffect(() => {
    if (dragging === null) return;
    const updatesAtEvent = (event: PointerEvent) => {
      const paragraphIndex = paragraphIndexAtPoint(
        dragging.paragraphs,
        event.clientX,
        event.clientY,
      );
      return paragraphIndex === null
        ? null
        : updatesForBoundary(dragging, paragraphIndex);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId !== dragging.pointerId) return;
      const updates = updatesAtEvent(event);
      if (updates === null) return;
      dragDraftRef.current = updates;
      onBeatRangesDraftRef.current?.(updates);
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== dragging.pointerId) return;
      const updates = dragDraftRef.current ?? updatesAtEvent(event);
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
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  }, [dragging, paragraphIndexAtPoint, updatesForBoundary]);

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
    const updatesAtEvent = (event: PointerEvent) => {
      const editor = editorRef.current;
      if (editor === null) return null;
      const fullParagraphs = manuscriptParagraphRanges(normalizeEditorText(editor));
      const paragraphIndex = paragraphIndexAtPoint(
        fullParagraphs,
        event.clientX,
        event.clientY,
      );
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
    const move = (event: PointerEvent) => {
      if (event.pointerId !== initialDragging.pointerId) return;
      const updates = updatesAtEvent(event);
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
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== initialDragging.pointerId) return;
      const updates = dragDraftRef.current ?? updatesAtEvent(event);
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
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  }, [
    initialDragging,
    paragraphIndexAtPoint,
    switchBeatToParagraph,
    updatesForInitialRange,
  ]);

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

  useEffect(() => {
    if (!markerVisible || markerHovered || panelOpen) return;
    const timeout = window.setTimeout(() => setMarkerVisible(false), 3000);
    return () => window.clearTimeout(timeout);
  }, [focus, markerHovered, markerVisible, panelOpen]);

  useEffect(() => {
    if (!panelOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      event.preventDefault();
      setPanelVisibility(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [panelOpen, setPanelVisibility]);

  const closePanel = useCallback(() => {
    // Do not clear the native range. The author can still see what is focused and reopen
    // the card from the marker at its lower-right edge.
    // 亲手关卡片是刻意的动作，所以标记该露出来。
    markCaretPlacedDeliberately();
    setPanelVisibility(false);
  }, [markCaretPlacedDeliberately, setPanelVisibility]);

  const activeVisual = beatVisuals.find((visual) => visual.active) ?? null;

  return (
    <div
      ref={scrollRef}
      className="relative min-h-0 flex-1 overflow-y-auto bg-[#fffdf9]"
      onScroll={() => focusRef.current !== null && syncSelection()}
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

        底下那些绝对定位的东西（节拍标签、色带、起止控制柄、✦、协作卡）**故意留在外面**：
        它们只用 top/left 点定位，不拉伸，而这一层的左上角和滚动容器 padding box 的
        左上角在 scrollTop=0 时是同一个点——它们那套 `rect.top - scrollRect.top +
        scroll.scrollTop` 的坐标一个数都不用改。
      */}
      <div className="relative min-h-full">
        {beatModeActive && (
          <>
            <button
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
              className="absolute inset-y-0 left-0 z-10 bg-[#172c2a]/18 transition"
              style={{ width: "max(0px, calc(50% - 324px))" }}
            />
            <button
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
              className="absolute inset-y-0 right-0 z-10 bg-[#172c2a]/18 transition"
              style={{ width: "max(0px, calc(50% - 324px))" }}
            />
          </>
        )}
        <div className="mx-auto max-w-[760px] px-14 pb-52 pt-7">
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label="章节正文"
            aria-multiline="true"
            spellCheck={false}
            className="relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 font-serif text-[20px] leading-[2.15] tracking-[0.01em] text-[#302d2a] outline-none caret-[#9a5a00] empty:before:pointer-events-none empty:before:text-[#b8afa6] empty:before:content-['在这里开始写这一章……']"
            onPointerDown={(event) => {
              markCaretPlacedDeliberately();
              lastEditorPointerRef.current = {
                x: event.clientX,
                y: event.clientY,
                at: performance.now(),
              };
              beginInitialBeatSelection(event);
            }}
            onKeyDown={(event) => {
              // 挑位置的键，不是写字的键。组合期间浏览器发的是 `Process`/229，
              // 落不进这张表，所以选候选字不会把标记放出来。
              if (CARET_PLACEMENT_KEYS.has(event.key)) {
                markCaretPlacedDeliberately();
              }
            }}
            onCompositionStart={() => {
              composingRef.current = true;
              // 组合也是打字。这里必须显式写一笔：候选串期间没有 `input` 能走到
              // 下面那条路（被 `composingRef` 挡掉了），光标却确实被输入推着走。
              markCaretMovedByInput();
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              // 上屏的那一下由这里交出去，不等下一个 `input`：浏览器之间
              // `compositionend` 与最后一个 `input` 谁先谁后并不一致，等它就有可能
              // 等不到。两个都到了也无妨——文本一样，第二次是空操作。
              commitEditorText(event.currentTarget);
            }}
            onInput={(event) => {
              // 置位在组合守卫之前：组合期间的 `input` 在下一行就掉头了，
              // 但它一样是打字。
              markCaretMovedByInput();
              if (composingRef.current) return;
              commitEditorText(event.currentTarget);
            }}
            onMouseUp={syncSelection}
            onKeyUp={syncSelection}
          />
        </div>
      </div>

      {!beatModeActive &&
        beatVisuals.map((visual) => (
          <button
            type="button"
            key={`label-${visual.id}`}
            aria-label={`调整节拍「${visual.title}」的正文范围`}
            className="absolute z-[4] flex items-center gap-2 rounded-md px-1 py-0 text-[11px] font-medium leading-[12px] tracking-[0.08em] outline-none transition hover:bg-white/85 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-[#b87819]/40"
            style={{
              // 在行间空隙里居中：空隙中点是 `rects[0].top − 空隙/2`，
              // 再把标签自己的一半让回去。两个数的来历见文件顶上那段注释。
              // `Math.max(6, ...)` 是第一行的保护：上面没有行，别跑出容器。
              top: Math.max(
                6,
                visual.rects[0].top -
                  MANUSCRIPT_LINE_GAP / 2 -
                  BEAT_LABEL_HEIGHT / 2,
              ),
              left: visual.rects[0].left - 3,
              color: `color-mix(in srgb, ${visual.color} 68%, #8d847a)`,
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={() => onBeatAtCaretRef.current?.(visual.id)}
          >
            <span
              className="h-px w-4 opacity-65"
              style={{ background: visual.color }}
            />
            <span>{visual.title}</span>
          </button>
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
                background: `color-mix(in srgb, ${visual.color} ${visual.active ? 28 : 12}%, transparent)`,
                boxShadow: visual.active
                  ? `inset 0 -2px color-mix(in srgb, ${visual.color} 72%, transparent)`
                  : "none",
              }}
            />
          )),
        )}

      {activeVisual !== null && (
        <>
          <div
            className="pointer-events-none absolute z-[22] flex max-w-[360px] items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium shadow-sm"
            style={{
              top: Math.max(5, activeVisual.startHandle.top - 27),
              left: activeVisual.startHandle.left + 8,
              color: activeVisual.color,
              background: `color-mix(in srgb, ${activeVisual.color} 13%, #fffdf9)`,
              borderLeft: `3px solid ${activeVisual.color}`,
            }}
          >
            <span className="truncate">{chapterTitle}</span>
            <span className="opacity-45">·</span>
            <span className="truncate">{activeVisual.title}</span>
            <span className="shrink-0 tabular-nums opacity-70">
              {activeVisual.paragraphCount} 段 · {activeVisual.characterCount} 字
            </span>
          </div>
          <button
            type="button"
            aria-label={`移除节拍「${activeVisual.title}」的正文范围`}
            className="absolute z-30 grid h-5 w-5 place-items-center rounded-full border bg-[#fffdf9] text-[14px] leading-none shadow-sm transition hover:scale-110"
            style={{
              top: activeVisual.removeHandle.top,
              left: activeVisual.removeHandle.left,
              borderColor: activeVisual.color,
              color: activeVisual.color,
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
              style={{ background: activeVisual.color }}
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
              className="pointer-events-auto mx-2 grid h-5 w-11 shrink-0 touch-none place-items-center rounded-full border bg-[#fffdf9] shadow-sm outline-none transition hover:scale-105 focus-visible:ring-2 focus-visible:ring-[#b87819]/50"
              style={{
                borderColor: activeVisual.color,
                cursor: "ns-resize",
              }}
              onPointerDown={(event) =>
                beginBeatDrag(event, activeVisual, "start")
              }
            >
              <span className="flex flex-col gap-[2px]">
                <span className="h-px w-3" style={{ background: activeVisual.color }} />
                <span className="h-px w-3" style={{ background: activeVisual.color }} />
                <span className="h-px w-3" style={{ background: activeVisual.color }} />
              </span>
            </button>
            <span
              className="h-px flex-1 opacity-60"
              style={{ background: activeVisual.color }}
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
              style={{ background: activeVisual.color }}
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
              className="pointer-events-auto mx-2 grid h-5 w-11 shrink-0 touch-none place-items-center rounded-full border bg-[#fffdf9] shadow-sm outline-none transition hover:scale-105 focus-visible:ring-2 focus-visible:ring-[#b87819]/50"
              style={{
                borderColor: activeVisual.color,
                cursor: "ns-resize",
              }}
              onPointerDown={(event) =>
                beginBeatDrag(event, activeVisual, "end")
              }
            >
              <span className="flex flex-col gap-[2px]">
                <span className="h-px w-3" style={{ background: activeVisual.color }} />
                <span className="h-px w-3" style={{ background: activeVisual.color }} />
                <span className="h-px w-3" style={{ background: activeVisual.color }} />
              </span>
            </button>
            <span
              className="h-px flex-1 opacity-60"
              style={{ background: activeVisual.color }}
            />
          </div>
        </>
      )}

      {focus !== null && !panelOpen && dragging === null && initialDragging === null && (
        <button
          type="button"
          tabIndex={markerVisible ? 0 : -1}
          aria-hidden={!markerVisible}
          className={`absolute z-40 grid h-7 w-7 place-items-center rounded-full border border-[#d9c39b] bg-[#fff8e9] text-[17px] text-[#a86612] shadow-[0_5px_18px_rgba(106,78,37,0.18)] transition-all duration-500 hover:scale-110 hover:bg-[#f7e6c0] ${
            markerVisible
              ? "pointer-events-auto scale-100 opacity-100"
              : "pointer-events-none scale-90 opacity-0"
          }`}
          style={{ top: focus.markerTop, left: focus.markerLeft }}
          aria-label={
            focus.from === focus.to ? "在当前位置打开协作" : "重新打开选区协作"
          }
          onMouseDown={(event) => {
            // Keep the underlying caret/range alive while the marker receives the click.
            event.preventDefault();
            event.stopPropagation();
          }}
          onMouseEnter={() => {
            setMarkerHovered(true);
            setMarkerVisible(true);
          }}
          onMouseLeave={() => {
            setMarkerHovered(false);
            setMarkerVisible(true);
          }}
          onFocus={() => {
            setMarkerHovered(true);
            setMarkerVisible(true);
          }}
          onBlur={() => {
            setMarkerHovered(false);
            setMarkerVisible(true);
          }}
          onClick={() => setPanelVisibility(true)}
        >
          ✦
        </button>
      )}
      {focus !== null && panelOpen && dragging === null && initialDragging === null && (
        <div
          ref={panelRef}
          className="absolute z-30 w-[min(430px,calc(100%-48px))]"
          style={{ top: focus.panelTop, left: focus.panelLeft }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {renderSelectionPanel(focus, closePanel)}
        </div>
      )}
    </div>
  );
}
