/**
 * 「交换区域时不修改布局宽度」（作者 11-29，单子 order-fe-swap-keep-width）的重排锚点捕获与恢复。
 *
 * 勾选该选项后点击左右互换按钮时，两栏保持原宽不变，原本在宽栏里的页面换入窄栏（或反向）会发生文字重新折行、
 * 正文抬头折行展开（`useHeaderFold`）、故事线左右/上下切换（`StorySplit`）等重排。若只沿用浏览器原 `scrollTop`，
 * 用户的光标行与正在阅读的段落会被挤飞。
 *
 * 本模块负责：
 * 1. 互换前（含指针按下失焦前）捕获原焦点元素与选区/光标；
 * 2. 对左右两栏内每个可见滚动容器按优先级捕获锚点：
 *    - 优先 1：位于容器视口内的当前焦点 / 光标 / 选区（`contentEditable` Range 或 `<textarea>`/`<input>`）；
 *    - 优先 2：无视口内焦点时的阅读位置（贴底对话保持贴底、顶部保持顶部，否则定位到阅读线处可见文本节点/字符偏移或块级元素）；
 * 3. 互换提交后的 `useLayoutEffect` 内同步恢复 `scrollTop` 与焦点/选区（若未触发 `centerSqueeze` 模糊且非键盘点击互换钮），
 *    并在随后几帧（rAF + 短时 `ResizeObserver`）微调以消化抬头折叠等二次重排；用户触发 `wheel`/`pointerdown`/`touchstart`/`keydown`
 *    或手动改动滚动位置时立刻停止微调，绝不抢滚动条。
 */

export type FocusSnapshot =
  | {
      readonly kind: "input";
      readonly element: HTMLInputElement | HTMLTextAreaElement;
      readonly selectionStart: number | null;
      readonly selectionEnd: number | null;
      readonly selectionDirection: "forward" | "backward" | "none" | null;
      readonly inputScrollTop: number;
      readonly inputScrollRatio: number | null;
    }
  | {
      readonly kind: "range";
      readonly element: HTMLElement;
      readonly range: Range | null;
    }
  | {
      readonly kind: "element";
      readonly element: HTMLElement;
    };

export type ScrollAnchor =
  | { readonly scroller: HTMLElement; readonly kind: "top" }
  | { readonly scroller: HTMLElement; readonly kind: "bottom" }
  | {
      readonly scroller: HTMLElement;
      readonly kind: "range";
      readonly range: Range;
      readonly visualOffset: number;
      readonly coverBefore: number;
      readonly fallbackElement: HTMLElement | null;
    }
  | {
      readonly scroller: HTMLElement;
      readonly kind: "input";
      readonly element: HTMLInputElement | HTMLTextAreaElement;
      readonly visualOffset: number;
      readonly coverBefore: number;
      readonly caretFraction: number | null;
      readonly inputScrollTop: number;
      readonly inputScrollRatio: number | null;
    }
  | {
      readonly scroller: HTMLElement;
      readonly kind: "element";
      readonly element: HTMLElement;
      readonly visualOffset: number;
      readonly coverBefore: number;
    };

export type SwapSnapshot = {
  readonly focus: FocusSnapshot | null;
  readonly keepButtonFocus: boolean;
  readonly anchors: readonly ScrollAnchor[];
};

const BOTTOM_EPSILON = 4;
const TOP_EPSILON = 1;
const ADJUST_GUARD_MS = 120;
const FINISH_GRACE_MS = 60;
const BLOCK_SELECTOR =
  "article[data-round-index], [data-change-row], [data-item-card], [data-outline-node], [data-setting-row], [data-card-id], [data-paragraph], article, section, li, textarea, p, h1, h2, h3";

/**
 * 记录正处于互换重排补偿窗口内的滚动容器，供 `headerRevealHook` 区分「互换重排 / 浏览器 scroll-anchoring 引起的 scrollTop 变动」
 * 与「用户主动往上滚」，避免变宽导致 `scrollTop` 变小或 `topInset` 缩矮时把原本已收起的渐隐抬头误弹出来。
 * 用户一旦触发滚轮 / 点击 / 触摸 / 按键立即清除，绝不吞掉用户主动滚动。
 */
const adjustingScrollers = new WeakMap<HTMLElement, { expiresAt: number }>();

function markSwapScrollAdjust(scroller: HTMLElement, durationMs = ADJUST_GUARD_MS): void {
  const nextExpires = performance.now() + durationMs;
  const prev = adjustingScrollers.get(scroller);
  adjustingScrollers.set(scroller, { expiresAt: prev === undefined ? nextExpires : Math.max(prev.expiresAt, nextExpires) });
}

function finishSwapScrollAdjust(scroller: HTMLElement): void {
  const prev = adjustingScrollers.get(scroller);
  if (prev === undefined) return;
  const graceEnd = performance.now() + FINISH_GRACE_MS;
  adjustingScrollers.set(scroller, { expiresAt: Math.min(prev.expiresAt, graceEnd) });
}

function clearSwapScrollAdjust(scroller: HTMLElement): void {
  adjustingScrollers.delete(scroller);
}

/** 供滚动监听者（如 `headerRevealHook`）查询：这一次 `scroll` 是否源于互换重排的编程式 `scrollTop` 补偿或伴随的重排滚动锚定。 */
export function isSwapScrollAdjustment(scroller: HTMLElement): boolean {
  const entry = adjustingScrollers.get(scroller);
  if (entry === undefined) return false;
  if (performance.now() > entry.expiresAt) {
    adjustingScrollers.delete(scroller);
    return false;
  }
  return true;
}

function isTextInput(node: Element): node is HTMLInputElement | HTMLTextAreaElement {
  return node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement;
}

function isSqueezed(node: Element): boolean {
  return node.closest("[inert], [data-squeezed]") !== null;
}

function isHidden(node: Element): boolean {
  if (node.closest("[hidden]") !== null) return true;
  if (typeof getComputedStyle === "function") {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return true;
  }
  return false;
}

function clampScroll(scroller: HTMLElement, next: number): number {
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (!Number.isFinite(next)) return scroller.scrollTop;
  return Math.max(0, Math.min(max, next));
}

function firstNonZeroRect(rects: DOMRectList | readonly DOMRect[] | null | undefined): DOMRect | null {
  if (rects == null) return null;
  for (let i = 0; i < rects.length; i += 1) {
    const one = rects[i];
    if (one !== undefined && (one.height > 0 || one.width > 0)) return one;
  }
  return null;
}

function measureSpanRect(doc: Document, node: Text, start: number, end: number): DOMRect | null {
  if (start < 0 || end > node.length || start >= end) return null;
  try {
    const probe = doc.createRange();
    probe.setStart(node, start);
    probe.setEnd(node, end);
    const listRect = firstNonZeroRect(typeof probe.getClientRects === "function" ? probe.getClientRects() : null);
    if (listRect !== null) return listRect;
    const bound = probe.getBoundingClientRect();
    if (bound.height > 0 || bound.width > 0) return bound;
  } catch {
    return null;
  }
  return null;
}

/**
 * 量取一个 DOM `Range` 在视口中的顶边纵坐标。
 * 折叠光标落在空行、`\n` 后、`<br>` 处或文本节点末尾时，浏览器原生 `getBoundingClientRect()` 常返回全 0，
 * 这里依次用 `getClientRects()`、同节点相邻字符 range、相邻元素与最近块级祖先兜底，全程不改 DOM。
 */
export function measureRangeTop(range: Range): number | null {
  const container = range.startContainer;
  if (!container.isConnected) return null;

  const clientRect = firstNonZeroRect(typeof range.getClientRects === "function" ? range.getClientRects() : null);
  if (clientRect !== null) return clientRect.top;

  const direct = range.getBoundingClientRect();
  if (direct.height > 0 || direct.width > 0) return direct.top;

  const doc = container.ownerDocument ?? document;

  if (container.nodeType === Node.TEXT_NODE) {
    const textNode = container as Text;
    const text = textNode.textContent ?? "";
    const offset = Math.max(0, Math.min(range.startOffset, text.length));

    // 光标紧邻非换行字符时，量该字符可得到当前行的真实纵坐标。
    if (offset < text.length && text[offset] !== "\n") {
      const after = measureSpanRect(doc, textNode, offset, offset + 1);
      if (after !== null) return after.top;
    }
    if (offset > 0 && text[offset - 1] !== "\n") {
      const before = measureSpanRect(doc, textNode, offset - 1, offset);
      if (before !== null) return before.top;
    }
    // 落在 `\n` 上（空行或段首）：尝试相邻字符或前后兄弟元素（如 `<br>`、`[data-paragraph-gap]`）。
    if (offset < text.length) {
      const atNewline = measureSpanRect(doc, textNode, offset, offset + 1);
      if (atNewline !== null) return atNewline.top;
    }
    if (offset > 0) {
      const prevNewline = measureSpanRect(doc, textNode, offset - 1, offset);
      if (prevNewline !== null) return text[offset - 1] === "\n" ? prevNewline.bottom : prevNewline.top;
    }
    if (textNode.nextSibling instanceof HTMLElement) {
      const r = textNode.nextSibling.getBoundingClientRect();
      if (r.height > 0 || r.width > 0) return r.top;
    }
    if (textNode.previousSibling instanceof HTMLElement) {
      const r = textNode.previousSibling.getBoundingClientRect();
      if (r.height > 0 || r.width > 0) return r.bottom;
    }
  } else if (container instanceof Element) {
    const child = container.childNodes[range.startOffset] ?? container.childNodes[range.startOffset - 1] ?? null;
    if (child instanceof HTMLElement) {
      const r = child.getBoundingClientRect();
      if (r.height > 0 || r.width > 0) return r.top;
    } else if (child !== null && child.nodeType === Node.TEXT_NODE) {
      const textChild = child as Text;
      const idx = range.startOffset > 0 && container.childNodes[range.startOffset] === undefined ? Math.max(0, textChild.length - 1) : 0;
      const r = measureSpanRect(doc, textChild, idx, Math.min(textChild.length, idx + 1));
      if (r !== null) return r.top;
    }
    const own = container.getBoundingClientRect();
    if (own.height > 0 || own.width > 0) return own.top;
  }

  let parent = container.parentElement;
  while (parent !== null) {
    const r = parent.getBoundingClientRect();
    if (r.height > 0 || r.width > 0) return r.top;
    parent = parent.parentElement;
  }
  return null;
}

/**
 * 抢在互换按钮 `mousedown`/`pointerdown` 夺焦之前捕获 `[data-tab-groups]` 内的当前焦点与选区。
 */
export function captureFocusSnapshot(root: HTMLElement | null): FocusSnapshot | null {
  if (root === null) return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !root.contains(active)) return null;

  if (isTextInput(active)) {
    const scrollable = active.scrollHeight - active.clientHeight;
    let selectionStart: number | null = null;
    let selectionEnd: number | null = null;
    let selectionDirection: "forward" | "backward" | "none" | null = null;
    try {
      selectionStart = active.selectionStart;
      selectionEnd = active.selectionEnd;
      selectionDirection = active.selectionDirection;
    } catch {
      // 某些 input 类型（如 checkbox/range）不支持 selectionStart，按 null 处理。
    }
    return {
      kind: "input",
      element: active,
      selectionStart,
      selectionEnd,
      selectionDirection,
      inputScrollTop: active.scrollTop,
      inputScrollRatio: scrollable > 2 ? active.scrollTop / scrollable : null,
    };
  }

  const selection = window.getSelection();
  let range: Range | null = null;
  if (selection !== null && selection.rangeCount > 0) {
    const current = selection.getRangeAt(0);
    if (active.contains(current.startContainer) && active.contains(current.endContainer)) {
      range = current.cloneRange();
    }
  }
  const editableAttr = active.getAttribute("contenteditable");
  if (active.isContentEditable || editableAttr === "true" || editableAttr === "" || range !== null) {
    return { kind: "range", element: active, range };
  }
  return { kind: "element", element: active };
}

/** 这一栏顶上叠着的渐隐抬头此刻盖住了滚动区顶部多少像素（无叠抬头时为 0）。 */
function headerCoverHeight(scroller: HTMLElement, scrollerRect: DOMRect): number {
  const host = scroller.closest("[data-tab-group]") ?? scroller.parentElement;
  const zone = host?.querySelector<HTMLElement>("[data-header-state]") ?? null;
  if (zone === null) return 0;
  const r = zone.getBoundingClientRect();
  if (r.height <= 0 || r.bottom <= scrollerRect.top || r.top >= scrollerRect.bottom) return 0;
  return Math.max(0, r.bottom - scrollerRect.top);
}

function desiredVisualOffset(savedOffset: number, coverBefore: number, coverAfter: number, scrollerHeight: number): number {
  let target = savedOffset;
  // 若变宽后原本收起的叠抬头滑出盖住了原阅读行，稍微下移到抬头下方，避免锚点被盖住。
  if (coverAfter > coverBefore + 4 && target < coverAfter + 8) {
    target = Math.min(coverAfter + 12, Math.max(target, scrollerHeight * 0.45));
  }
  return Math.max(0, Math.min(target, Math.max(0, scrollerHeight - 16)));
}

function collectVisibleTextNodes(container: HTMLElement): Text[] {
  const doc = container.ownerDocument ?? document;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    const text = current as Text;
    if (text.length === 0) continue;
    const parent = text.parentElement;
    if (parent === null) continue;
    if (parent.closest('[aria-hidden="true"], [hidden], script, style') !== null) continue;
    nodes.push(text);
  }
  return nodes;
}

function nodeBottom(doc: Document, node: Text): number | null {
  try {
    const r = doc.createRange();
    r.selectNodeContents(node);
    const bound = r.getBoundingClientRect();
    if (bound.height > 0 || bound.width > 0) return bound.bottom;
    const first = firstNonZeroRect(typeof r.getClientRects === "function" ? r.getClientRects() : null);
    return first?.bottom ?? null;
  } catch {
    return null;
  }
}

/**
 * 在 `container` 内通过二分查找定位视口 `readingY` 处的可见文本节点与精确字符偏移，
 * 返回单字符（或非空）`Range` 及其顶边纵坐标。不依赖 `elementFromPoint`，因此不被浮层、抬头或 `SqueezeNotice` 遮挡。
 */
export function findVisibleTextAnchor(
  container: HTMLElement,
  scrollerRect: DOMRect,
  readingY: number,
): { range: Range; top: number } | null {
  const nodes = collectVisibleTextNodes(container);
  if (nodes.length === 0) return null;
  const doc = container.ownerDocument ?? document;

  // 二分找第一个底边 >= readingY 的文本节点（文本节点在文档流中纵坐标单调不减）。
  let lo = 0;
  let hi = nodes.length - 1;
  let foundIndex = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    let probeIdx = mid;
    let bottom = nodeBottom(doc, nodes[probeIdx]);
    // 跳过极少数零高度空白节点。
    while (bottom === null && probeIdx < hi) {
      probeIdx += 1;
      bottom = nodeBottom(doc, nodes[probeIdx]);
    }
    if (bottom === null) {
      hi = mid - 1;
      continue;
    }
    if (bottom >= readingY) {
      foundIndex = probeIdx;
      hi = mid - 1;
    } else {
      lo = probeIdx + 1;
    }
  }
  if (foundIndex === -1) foundIndex = nodes.length - 1;

  const targetNode = nodes[foundIndex];
  const content = targetNode.textContent ?? "";
  if (content.length === 0) return null;

  // 在命中文本节点内二分找第一个底边 >= readingY 的字符，锁定到精确折行。
  let cLo = 0;
  let cHi = content.length - 1;
  let charIndex = 0;
  let matchedRect: DOMRect | null = null;
  while (cLo <= cHi) {
    const mid = (cLo + cHi) >> 1;
    const rect = measureSpanRect(doc, targetNode, mid, mid + 1);
    if (rect === null) {
      cLo = mid + 1;
      continue;
    }
    if (rect.bottom >= readingY) {
      charIndex = mid;
      matchedRect = rect;
      cHi = mid - 1;
    } else {
      cLo = mid + 1;
    }
  }

  // 若正好落在换行符上，优先挪到紧邻的可打印字符，确保重排后 range 矩形稳定。
  if (content[charIndex] === "\n") {
    if (charIndex + 1 < content.length && content[charIndex + 1] !== "\n") {
      const nextRect = measureSpanRect(doc, targetNode, charIndex + 1, charIndex + 2);
      if (nextRect !== null) {
        charIndex += 1;
        matchedRect = nextRect;
      }
    } else if (charIndex > 0 && content[charIndex - 1] !== "\n") {
      const prevRect = measureSpanRect(doc, targetNode, charIndex - 1, charIndex);
      if (prevRect !== null) {
        charIndex -= 1;
        matchedRect = prevRect;
      }
    }
  }

  if (matchedRect === null) {
    matchedRect = measureSpanRect(doc, targetNode, charIndex, Math.min(content.length, charIndex + 1));
  }
  if (matchedRect === null) return null;
  // 确认落点至少在视口附近，避免抓到完全不可见的离屏节点。
  if (matchedRect.bottom < scrollerRect.top - 40 || matchedRect.top > scrollerRect.bottom + 80) return null;

  const range = doc.createRange();
  range.setStart(targetNode, charIndex);
  range.setEnd(targetNode, Math.min(content.length, charIndex + 1));
  return { range, top: matchedRect.top };
}

function findVisibleBlockAnchor(
  scroller: HTMLElement,
  scrollerRect: DOMRect,
  readingY: number,
): { element: HTMLElement; top: number; height: number } | null {
  const candidates = [...scroller.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)].filter((el) => {
    if (el === scroller || isHidden(el)) return false;
    // 跳过被嵌套在另一个非自身滚动容器里的节点（由内层滚动容器自己管）。
    const nearestScroll = el.parentElement?.closest<HTMLElement>("[data-page-scroll], [data-collab-scroll]");
    if (nearestScroll !== null && nearestScroll !== undefined && nearestScroll !== scroller && scroller.contains(nearestScroll)) {
      return false;
    }
    return true;
  });

  // 优先精确的回合 / 行 / 卡片项，再退回通用块级元素。
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.width <= 0) continue;
    if (r.bottom >= readingY && r.top <= scrollerRect.bottom) {
      return { element: el, top: r.top, height: r.height };
    }
  }
  return null;
}

function findScrollContainers(group: HTMLElement, focusEl: HTMLElement | null): HTMLElement[] {
  const found: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  const add = (el: HTMLElement) => {
    if (seen.has(el) || isHidden(el) || isTextInput(el)) return;
    seen.add(el);
    found.push(el);
  };

  for (const el of group.querySelectorAll<HTMLElement>("[data-page-scroll], [data-collab-scroll]")) {
    add(el);
  }
  // 兜底发现未标注 data-page-scroll / data-collab-scroll 的可见纵向滚动容器（如设置页或单测容器）。
  const all = [group, ...group.querySelectorAll<HTMLElement>("*")];
  for (const el of all) {
    if (seen.has(el) || isTextInput(el) || isHidden(el)) continue;
    const style = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    const oy = style?.overflowY ?? "";
    const isScrollableStyle = oy === "auto" || oy === "scroll" || el.className.includes?.("overflow-y-auto");
    if (!isScrollableStyle) continue;
    const scrolls = el.scrollHeight > el.clientHeight + 1;
    const hasFocus = focusEl !== null && el.contains(focusEl);
    if (scrolls || hasFocus) add(el);
  }
  return found;
}

/** 对单个滚动容器按优先级捕获锚点（导出以便单测直测）。 */
export function captureScrollerAnchor(scroller: HTMLElement, focus: FocusSnapshot | null): ScrollAnchor | null {
  const scrollerRect = scroller.getBoundingClientRect();
  const coverBefore = headerCoverHeight(scroller, scrollerRect);

  // 优先 1：用户当前焦点 / 光标 / 选区位于该滚动容器内且在可见视口范围内。
  if (focus !== null && scroller.contains(focus.element)) {
    if (focus.kind === "input") {
      const elRect = focus.element.getBoundingClientRect();
      const visible = elRect.height > 0 && elRect.bottom >= scrollerRect.top && elRect.top <= scrollerRect.bottom;
      if (visible) {
        const tallAutoGrow =
          focus.inputScrollRatio === null &&
          elRect.height > Math.max(120, scrollerRect.height * 0.35) &&
          focus.element.value.length > 0 &&
          focus.selectionStart !== null;
        const caretFraction = tallAutoGrow ? Math.max(0, Math.min(1, focus.selectionStart! / focus.element.value.length)) : null;
        const anchorY = caretFraction !== null ? elRect.top + caretFraction * elRect.height : elRect.top;
        return {
          scroller,
          kind: "input",
          element: focus.element,
          visualOffset: anchorY - scrollerRect.top,
          coverBefore,
          caretFraction,
          inputScrollTop: focus.inputScrollTop,
          inputScrollRatio: focus.inputScrollRatio,
        };
      }
    } else if (focus.kind === "range" && focus.range !== null) {
      const rangeTop = measureRangeTop(focus.range);
      if (rangeTop !== null && rangeTop >= scrollerRect.top - 40 && rangeTop <= scrollerRect.bottom + 40) {
        return {
          scroller,
          kind: "range",
          range: focus.range.cloneRange(),
          visualOffset: rangeTop - scrollerRect.top,
          coverBefore,
          fallbackElement: focus.element,
        };
      }
    }
  }

  // 优先 2：无视口内焦点时的阅读位置锚点。
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (scroller.scrollTop > 0 && maxScroll - scroller.scrollTop <= BOTTOM_EPSILON) {
    return { scroller, kind: "bottom" };
  }
  if (scroller.scrollTop <= TOP_EPSILON) {
    return { scroller, kind: "top" };
  }

  const readingY = scrollerRect.top + Math.min(coverBefore + 24, Math.max(16, scrollerRect.height * 0.35));

  // 正文或富文本编辑区优先定位到精确的可见文本节点/字符偏移。
  const editable = scroller.querySelector<HTMLElement>('[contenteditable="true"], [contenteditable=""], [role="textbox"][contenteditable]');
  if (editable !== null && !isHidden(editable)) {
    const hit = findVisibleTextAnchor(editable, scrollerRect, readingY);
    if (hit !== null) {
      return {
        scroller,
        kind: "range",
        range: hit.range,
        visualOffset: hit.top - scrollerRect.top,
        coverBefore,
        fallbackElement: editable,
      };
    }
  }

  // 结构化页面（协作回合、大纲节点、卡片、历史项等）定位到阅读线处首个可见块级元素；
  // 若该块很高（如长 AI 回复回合），进一步下钻到块内文本偏移，避免整块重排把阅读行挤出视口。
  const block = findVisibleBlockAnchor(scroller, scrollerRect, readingY);
  if (block !== null) {
    if (block.height > Math.max(180, scrollerRect.height * 0.55) && !isTextInput(block.element)) {
      const inner = findVisibleTextAnchor(block.element, scrollerRect, readingY);
      if (inner !== null) {
        return {
          scroller,
          kind: "range",
          range: inner.range,
          visualOffset: inner.top - scrollerRect.top,
          coverBefore,
          fallbackElement: block.element,
        };
      }
    }
    return {
      scroller,
      kind: "element",
      element: block.element,
      visualOffset: block.top - scrollerRect.top,
      coverBefore,
    };
  }

  const textHit = findVisibleTextAnchor(scroller, scrollerRect, readingY);
  if (textHit !== null) {
    return {
      scroller,
      kind: "range",
      range: textHit.range,
      visualOffset: textHit.top - scrollerRect.top,
      coverBefore,
      fallbackElement: null,
    };
  }

  return null;
}

/** 捕获左右两栏互换前的完整焦点与滚动锚点快照。 */
export function captureSwapSnapshot(
  root: HTMLElement | null,
  prePointerFocus: FocusSnapshot | null,
  keepButtonFocus: boolean,
): SwapSnapshot | null {
  if (root === null) return null;
  const liveFocus = captureFocusSnapshot(root);
  const validPreFocus =
    prePointerFocus !== null && prePointerFocus.element.isConnected && root.contains(prePointerFocus.element) ? prePointerFocus : null;
  const focus = keepButtonFocus ? null : (liveFocus ?? validPreFocus);

  const groups = [...root.querySelectorAll<HTMLElement>(':scope > [data-tab-group]:not([data-tab-minimized])')];
  const targets = groups.length > 0 ? groups : [root];
  const anchors: ScrollAnchor[] = [];
  const seenScrollers = new Set<HTMLElement>();

  for (const group of targets) {
    for (const scroller of findScrollContainers(group, focus?.element ?? null)) {
      if (seenScrollers.has(scroller)) continue;
      seenScrollers.add(scroller);
      const anchor = captureScrollerAnchor(scroller, focus);
      if (anchor !== null) anchors.push(anchor);
    }
  }

  return { focus, keepButtonFocus, anchors };
}

/** 同步将单个滚动容器恢复到对应锚点，返回写入后的 `scrollTop`（无法量取时返回 `null`）。 */
export function restoreSwapAnchor(anchor: ScrollAnchor): number | null {
  const { scroller } = anchor;
  if (!scroller.isConnected) return null;

  if (anchor.kind === "top") {
    if (scroller.scrollTop !== 0) {
      scroller.scrollTop = 0;
      markSwapScrollAdjust(scroller);
    }
    return scroller.scrollTop;
  }
  if (anchor.kind === "bottom") {
    const bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (scroller.scrollTop !== bottom) {
      scroller.scrollTop = bottom;
      markSwapScrollAdjust(scroller);
    }
    return scroller.scrollTop;
  }

  const scrollerRect = scroller.getBoundingClientRect();
  const coverAfter = headerCoverHeight(scroller, scrollerRect);
  const targetOffset = desiredVisualOffset(anchor.visualOffset, anchor.coverBefore, coverAfter, scrollerRect.height);

  if (anchor.kind === "range") {
    let currentTop = anchor.range.startContainer.isConnected ? measureRangeTop(anchor.range) : null;
    if (currentTop === null && anchor.fallbackElement !== null && anchor.fallbackElement.isConnected) {
      const r = anchor.fallbackElement.getBoundingClientRect();
      if (r.height > 0 || r.width > 0) currentTop = r.top;
    }
    if (currentTop === null) return null;
    const delta = currentTop - scrollerRect.top - targetOffset;
    if (Math.abs(delta) > 0.5) {
      scroller.scrollTop = clampScroll(scroller, scroller.scrollTop + delta);
      markSwapScrollAdjust(scroller);
    }
    return scroller.scrollTop;
  }

  if (anchor.kind === "input") {
    if (!anchor.element.isConnected) return null;
    if (anchor.inputScrollRatio !== null) {
      const maxInner = anchor.element.scrollHeight - anchor.element.clientHeight;
      if (maxInner > 2) {
        anchor.element.scrollTop = Math.round(anchor.inputScrollRatio * maxInner);
      }
    }
    const elRect = anchor.element.getBoundingClientRect();
    const anchorY = anchor.caretFraction !== null ? elRect.top + anchor.caretFraction * elRect.height : elRect.top;
    const delta = anchorY - scrollerRect.top - targetOffset;
    if (Math.abs(delta) > 0.5) {
      scroller.scrollTop = clampScroll(scroller, scroller.scrollTop + delta);
      markSwapScrollAdjust(scroller);
    }
    return scroller.scrollTop;
  }

  if (!anchor.element.isConnected) return null;
  const elRect = anchor.element.getBoundingClientRect();
  const delta = elRect.top - scrollerRect.top - targetOffset;
  if (Math.abs(delta) > 0.5) {
    scroller.scrollTop = clampScroll(scroller, scroller.scrollTop + delta);
    markSwapScrollAdjust(scroller);
  }
  return scroller.scrollTop;
}

/** 恢复原焦点与选区/光标（若原元素已被 `centerSqueeze` 模糊禁用则不强抢焦点）。 */
export function restoreFocusSnapshot(focus: FocusSnapshot | null): boolean {
  if (focus === null || !focus.element.isConnected || isSqueezed(focus.element)) return false;

  if (document.activeElement !== focus.element) {
    focus.element.focus({ preventScroll: true });
  }

  if (focus.kind === "input" && focus.selectionStart !== null && focus.selectionEnd !== null) {
    try {
      focus.element.setSelectionRange(focus.selectionStart, focus.selectionEnd, focus.selectionDirection ?? undefined);
    } catch {
      // 忽略不支持选区的 input 类型。
    }
  } else if (focus.kind === "range" && focus.range !== null) {
    if (
      focus.range.startContainer.isConnected &&
      focus.range.endContainer.isConnected &&
      focus.element.contains(focus.range.startContainer) &&
      focus.element.contains(focus.range.endContainer)
    ) {
      const selection = window.getSelection();
      if (selection !== null) {
        const same =
          selection.rangeCount === 1 &&
          selection.getRangeAt(0).startContainer === focus.range.startContainer &&
          selection.getRangeAt(0).startOffset === focus.range.startOffset &&
          selection.getRangeAt(0).endContainer === focus.range.endContainer &&
          selection.getRangeAt(0).endOffset === focus.range.endOffset;
        if (!same) {
          selection.removeAllRanges();
          selection.addRange(focus.range.cloneRange());
        }
      }
    }
  }

  return true;
}

/**
 * 在 `useLayoutEffect` 中调用：先同步恢复所有锚点与焦点（首帧不闪烁），
 * 随后在有限帧内通过 rAF + 短时 `ResizeObserver` 微调以消化 `useHeaderFold` / `StorySplit` 的二次重排。
 * 一旦用户手动滚轮、按下指针、触摸、按键或拖动滚动条，立即停止微调。
 */
export function applySwapSnapshot(
  snapshot: SwapSnapshot,
  options: { settleFrames?: number; settleMs?: number } = {},
): () => void {
  const settleFrames = options.settleFrames ?? 3;
  const settleMs = options.settleMs ?? 180;

  const run = (restoreFocus: boolean) => {
    for (const anchor of snapshot.anchors) {
      restoreSwapAnchor(anchor);
    }
    if (restoreFocus && !snapshot.keepButtonFocus) {
      restoreFocusSnapshot(snapshot.focus);
    }
  };

  for (const anchor of snapshot.anchors) {
    markSwapScrollAdjust(anchor.scroller, settleMs + ADJUST_GUARD_MS);
  }

  // 首帧同步恢复（useLayoutEffect 内、绘制之前）。
  run(true);

  if (settleFrames <= 0 || typeof requestAnimationFrame !== "function" || snapshot.anchors.length === 0) {
    for (const anchor of snapshot.anchors) finishSwapScrollAdjust(anchor.scroller);
    return () => {
      for (const anchor of snapshot.anchors) clearSwapScrollAdjust(anchor.scroller);
    };
  }

  let cancelled = false;
  let remaining = settleFrames;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let observer: ResizeObserver | null = null;

  const cancelEvents = ["wheel", "pointerdown", "mousedown", "touchstart", "keydown"] as const;

  const cancel = (byUser = false) => {
    if (cancelled) return;
    cancelled = true;
    for (const anchor of snapshot.anchors) {
      if (byUser) clearSwapScrollAdjust(anchor.scroller);
      else finishSwapScrollAdjust(anchor.scroller);
    }
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (observer !== null) {
      observer.disconnect();
      observer = null;
    }
    for (const eventName of cancelEvents) {
      window.removeEventListener(eventName, cancelByUser, true);
    }
  };

  const cancelByUser = () => {
    cancel(true);
  };

  for (const eventName of cancelEvents) {
    window.addEventListener(eventName, cancelByUser, true);
  }

  const scheduleTick = () => {
    if (cancelled || rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (cancelled) return;
      run(true);
      remaining -= 1;
      if (remaining > 0) {
        scheduleTick();
      } else if (observer === null) {
        cancel();
      }
    });
  };

  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(() => {
      if (cancelled) return;
      run(false);
    });
    for (const anchor of snapshot.anchors) {
      observer.observe(anchor.scroller);
      if (anchor.scroller.firstElementChild instanceof Element) {
        observer.observe(anchor.scroller.firstElementChild);
      }
      const host = anchor.scroller.closest("[data-tab-group]") ?? anchor.scroller.parentElement;
      const header = host?.querySelector<HTMLElement>("[data-header-state]");
      if (header !== null && header !== undefined) observer.observe(header);
    }
  }

  timerId = setTimeout(() => cancel(false), settleMs);
  scheduleTick();

  return () => cancel(false);
}
