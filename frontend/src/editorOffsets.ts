/**
 * 正文编辑区（`PlainTextManuscript`）里「第几个字」的那一套口径：DOM 里的一个点 ⇄ 正文那串字里的偏移。
 *
 * **只有一套，跟存下去的字同一个规矩**：存的字是 `innerText`（`normalizeEditorText`），偏移就按 `innerText` 的规矩数——块（`<div>`、`<p>`）
 * 前后要的换行、`<br>` 的那个换行都算进去（HTML 规范「rendered text collection steps」那一段：块前后各要 1 个换行、`<p>` 要 2 个，连着的几处合成
 * 最多的那一个数，开头、末尾的不算）。
 *
 * ~~`Range#toString()` 数偏移~~（「和回车包的 `<div>` 无关」）：它只数文本节点，块和块之间一个字都不算；Chromium 每按一次回车把新的一段包进
 * 一个 `<div>`，`innerText` 在那里多一个换行，这一次打开里按过几次回车，后面的偏移就少算几格——引给 AI 的「当前选区」、工具栏「粘贴」、
 * 查找高亮、节拍范围全跟着偏（exp 11-03 在真 Chromium 里复跑过：打三段，选「丑寅」，引用栏是「段子」）。
 *
 * jsdom 没有 `innerText`（存的字退回 `textContent`，块和块之间同样一个字不算），那里照 `textContent` 数，两边照样是同一个口径。
 *
 * 段距、缩进那两种占位（`data-paragraph-gap` / `data-paragraph-indent`）不含字，一个字都不算。
 */

type Item =
  | { kind: "text"; node: Text; length: number }
  | { kind: "br"; node: Element }
  /** 块 `element` 开头（`start`）/ 末尾（`end`）要的那几个换行。 */
  | { kind: "required"; count: number; element: Element; edge: "start" | "end" };

type Layout = {
  /** 每个间隙（第 i 个条目前面）落在正文第几个字；`gaps[items.length]` 是末尾。 */
  readonly gaps: readonly number[];
  readonly items: readonly Item[];
  /** 文本节点 → 它的条目序号。 */
  readonly textAt: ReadonlyMap<Node, number>;
  /** 元素 → 它的子节点开头、末尾两个间隙的条目序号（块自己前后那两个换行在这两个之外）；子节点 → 它自己（连同块前那个换行）开头的条目序号。 */
  readonly innerStart: ReadonlyMap<Node, number>;
  readonly innerEnd: ReadonlyMap<Node, number>;
  readonly outerStart: ReadonlyMap<Node, number>;
  readonly length: number;
};

const isSpacer = (element: Element): boolean =>
  element instanceof HTMLElement && (element.dataset.paragraphGap !== undefined || element.dataset.paragraphIndent !== undefined);

/** 这个元素前后要几个换行（块 1，`<p>` 2，别的 0）；不画出来的（`display: none`）是 `null`，整个不算。 */
function requiredBreaks(element: Element): number | null {
  if (isSpacer(element)) return 0;
  const display = getComputedStyle(element).display;
  if (display === "none") return null;
  if (element.tagName === "P") return 2;
  // 规范说的是「块级」：`block` / `flow-root` / `flex` / `grid` / `list-item` / `table`……（`inline-*` 不算）。
  return display !== "" && !display.startsWith("inline") && display !== "contents" ? 1 : 0;
}

function buildLayout(root: HTMLElement): Layout {
  // jsdom：存的字是 `textContent`（见 `normalizeEditorText`），这里也只数文本节点。
  const byInnerText = typeof root.innerText === "string";
  const items: Item[] = [];
  const textAt = new Map<Node, number>();
  const innerStart = new Map<Node, number>();
  const innerEnd = new Map<Node, number>();
  const outerStart = new Map<Node, number>();

  const visit = (node: Node) => {
    outerStart.set(node, items.length);
    if (node.nodeType === Node.TEXT_NODE) {
      textAt.set(node, items.length);
      items.push({ kind: "text", node: node as Text, length: (node as Text).data.length });
      return;
    }
    if (!(node instanceof Element)) return;
    const breaks = byInnerText ? requiredBreaks(node) : 0;
    if (breaks === null) {
      innerStart.set(node, items.length);
      innerEnd.set(node, items.length);
      return;
    }
    if (byInnerText && node.tagName === "BR") {
      items.push({ kind: "br", node });
      innerStart.set(node, items.length);
      innerEnd.set(node, items.length);
      return;
    }
    if (breaks > 0) items.push({ kind: "required", count: breaks, element: node, edge: "start" });
    innerStart.set(node, items.length);
    node.childNodes.forEach(visit);
    innerEnd.set(node, items.length);
    if (breaks > 0) items.push({ kind: "required", count: breaks, element: node, edge: "end" });
  };
  innerStart.set(root, 0);
  root.childNodes.forEach(visit);
  innerEnd.set(root, items.length);

  // 连着的几处「要换行」合成一处（最多的那个数），开头、末尾的不算；空的文本节点不隔开它们。
  const gaps = new Array<number>(items.length + 1);
  let at = 0;
  let pending = 0;
  let started = false;
  items.forEach((item, index) => {
    if (item.kind === "required") {
      gaps[index] = at;
      pending = Math.max(pending, item.count);
      return;
    }
    const length = item.kind === "br" ? 1 : item.length;
    if (length === 0) {
      gaps[index] = -1;
      return;
    }
    if (started) at += pending;
    pending = 0;
    started = true;
    gaps[index] = at;
    at += length;
  });
  gaps[items.length] = at;
  // 空文本节点前面那个间隙 = 它后面那个（它一个字不占）。
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (gaps[index] === -1) gaps[index] = gaps[index + 1];
  }
  return { gaps, items, textAt, innerStart, innerEnd, outerStart, length: at };
}

const layouts = new WeakMap<HTMLElement, { observer: MutationObserver | null; layout: Layout | null }>();

/**
 * 这个编辑区此刻的口径。**DOM 一动就作废**：挂一个 `MutationObserver`，取的时候先 `takeRecords()`——那是同步的，刚改完 DOM 当场就问也
 * 问得准（回调要等微任务，靠它会读到上一拍的）。一次按键里选区、色带、查找高亮要问好几十次，不缓存的话每问一次走一遍整章。
 */
function layoutOf(root: HTMLElement): Layout {
  let entry = layouts.get(root);
  if (entry === undefined) {
    const created: { observer: MutationObserver | null; layout: Layout | null } = { observer: null, layout: null };
    if (typeof MutationObserver !== "undefined") {
      created.observer = new MutationObserver(() => {
        created.layout = null;
      });
      created.observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
    }
    layouts.set(root, created);
    entry = created;
  }
  if (entry.observer === null || entry.observer.takeRecords().length > 0) entry.layout = null;
  if (entry.layout === null) entry.layout = buildLayout(root);
  return entry.layout;
}

/** 正文那串字有多长（同 `normalizeEditorText(root).length`）。 */
export function editorTextLength(root: HTMLElement): number {
  return layoutOf(root).length;
}

/** DOM 里的一个点（`Selection` / `Range` 的那种）落在正文第几个字。点不在这个编辑区里是 `null`。 */
export function editorOffsetOf(root: HTMLElement, node: Node, offset: number): number | null {
  if (node !== root && !root.contains(node)) return null;
  const layout = layoutOf(root);
  const textIndex = layout.textAt.get(node);
  if (textIndex !== undefined) {
    const item = layout.items[textIndex] as Extract<Item, { kind: "text" }>;
    return layout.gaps[textIndex] + Math.max(0, Math.min(offset, item.length));
  }
  if (node.nodeType === Node.TEXT_NODE) {
    // 不画出来的那一截里的字（`display: none` 里面）：算在它所在那一处。
    let outer: Node | null = node;
    while (outer !== null && !layout.outerStart.has(outer)) outer = outer.parentNode;
    return outer === null ? null : layout.gaps[layout.outerStart.get(outer)!];
  }
  const children = node.childNodes;
  const index =
    offset < children.length ? layout.outerStart.get(children[offset]) : layout.innerEnd.get(node);
  if (index !== undefined) return layout.gaps[index];
  return layout.innerStart.has(node) ? layout.gaps[layout.innerStart.get(node)!] : null;
}

const indexIn = (node: Node): number => Array.prototype.indexOf.call(node.parentNode?.childNodes ?? [], node);

/** 第 `index` 个条目前面那个间隙在 DOM 里是哪一点（`index` 是条目数就是整个编辑区的末尾）。 */
function gapPoint(root: HTMLElement, item: Item | undefined): { node: Node; offset: number } | null {
  if (item === undefined) return { node: root, offset: root.childNodes.length };
  if (item.kind === "text") return { node: item.node, offset: 0 };
  if (item.kind === "br") return item.node.parentNode === null ? null : { node: item.node.parentNode, offset: indexIn(item.node) };
  if (item.edge === "end") return { node: item.element, offset: item.element.childNodes.length };
  return item.element.parentNode === null ? null : { node: item.element.parentNode, offset: indexIn(item.element) };
}

/**
 * 正文第 `target` 个字在 DOM 里是哪一点（`editorOffsetOf` 反过来）。落在字上的，落进那个文本节点：两个文本节点挨着的那一处落在前一个的末尾（同
 * 原来那一份），一处换行后面紧跟着字的，落在那几个字的开头。不在字上的（空段、几个块之间那几个换行）：落在正好是这个数的那个间隙上——空段
 * `<div><br></div>` 里那个 `<br>` 前面、块的末尾。
 */
export function editorPointAt(root: HTMLElement, target: number): { node: Node; offset: number } {
  const layout = layoutOf(root);
  const want = Math.max(0, Math.min(target, layout.length));
  let lastText: Text | null = null;
  for (let index = 0; index < layout.items.length; index += 1) {
    const item = layout.items[index];
    if (item.kind !== "text" || item.length === 0) continue;
    const start = layout.gaps[index];
    if (start > want) break;
    if (want <= start + item.length) return { node: item.node, offset: want - start };
    lastText = item.node;
  }
  for (let index = 0; index <= layout.items.length; index += 1) {
    if (layout.gaps[index] !== want) continue;
    const point = gapPoint(root, layout.items[index]);
    if (point !== null) return point;
  }
  if (lastText !== null) return { node: lastText, offset: lastText.data.length };
  return { node: root, offset: 0 };
}
