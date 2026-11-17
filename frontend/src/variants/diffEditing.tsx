import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";

/**
 * 在 diff 上直接改（作者 10-15 第 4 条：「diff 界面可以直接修改……用户可以直接在上面修改提议文本」）：画 diff 的那一块本身就是能打字的
 * （`contentEditable`），改的是「改完之后」那一份字。
 *
 * ## 怎么做到的
 *
 * - **画照旧由 React 画**（同不能改的时候那一份：逐字 / 按段按句、红删绿增、换行记号），只是那一块挂上 `contentEditable`，不能落光标的几样
 *   挂 `contentEditable={false}`：删掉的那几截（`data-edit-skip`，字不算进「改后」）、换行记号和几道间距（同样不算）、正文里不归这一条管的
 *   那一截（`data-edit-locked`：字算进去，光标进不去）。
 * - **每打一下读回来、整块重画**：作者打字时浏览器自己改了 DOM，React 不知道；所以每一下都按「改后」那一份字（`textOf`：能落光标的字 + 锁着的字，
 *   不算删掉的那几截和记号）读回来，交给上面重算 diff，**整块换一份新挂的**（`key` 换一次：浏览器自己生的那几个节点留在旧的那一块里，一起扔掉），
 *   光标按「改后那一份里第几个字」放回去（`caretOffset` / `placeCaret`）。
 * - **输入法组字时不读、不重画**：候选串在 DOM 里，组完那一下（`compositionend`）再读。
 * - **回车、粘贴自己接**：回车插一个 `\n`（一行的格子不收），粘贴只收纯文字——浏览器自己做的话会塞进 `<div>` / 带格式的一串。
 * - ⌘Z / ⇧⌘Z 走这一块自己记的那几步（整块重画之后浏览器的撤销栈对不上了）。
 *
 * 空了（删光了）也要有地方落光标：末尾一颗不占字的锚（`ANCHOR`，里面一个零宽空格，读回来时去掉）。
 */

/** 零宽空格：锚里那一个字。写成 `fromCharCode`——源码里直接写看不见，写转义又会被工具解码成真字符。 */
export const ZWSP = String.fromCharCode(0x200b);

/** 一块可改的 diff 上那几样的记号（画的那一头挂，读字、放光标的这一头认）。 */
export const EDIT_SKIP = { "data-edit-skip": "", contentEditable: false } as const;
export const EDIT_LOCKED = { "data-edit-locked": "", contentEditable: false } as const;

/** 读回「改后」那一份字：能落光标的字、锁着的字；删掉的那几截、记号、间距不算；浏览器偶尔插的 `<br>` 算一个换行。 */
export function textOf(host: HTMLElement): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? "";
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.editSkip !== undefined) return;
    if (node.tagName === "BR") {
      out += "\n";
      return;
    }
    node.childNodes.forEach(walk);
  };
  host.childNodes.forEach(walk);
  return out.replaceAll(ZWSP, "");
}

/** 光标（选区的焦点那一头）在「改后」那一份里是第几个字；不在这一块里是 `null`。 */
export function caretOffset(host: HTMLElement): number | null {
  const selection = host.ownerDocument.getSelection();
  if (selection === null || selection.rangeCount === 0) return null;
  const focus = selection.focusNode;
  if (focus === null || !host.contains(focus)) return null;
  let count = 0;
  let found: number | null = null;
  const walk = (node: Node): boolean => {
    if (node === focus && node.nodeType === Node.TEXT_NODE) {
      const before = (node.nodeValue ?? "").slice(0, selection.focusOffset);
      found = count + before.replaceAll(ZWSP, "").length;
      return true;
    }
    if (node === focus) {
      // 焦点在一个元素上：它前面那几个孩子算进去。
      const children = [...node.childNodes].slice(0, selection.focusOffset);
      for (const child of children) count += lengthOf(child);
      found = count;
      return true;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      count += (node.nodeValue ?? "").replaceAll(ZWSP, "").length;
      return false;
    }
    if (!(node instanceof HTMLElement)) return false;
    if (node.dataset.editSkip !== undefined) return false;
    if (node.tagName === "BR") {
      count += 1;
      return false;
    }
    for (const child of node.childNodes) if (walk(child)) return true;
    return false;
  };
  for (const child of host.childNodes) if (walk(child)) break;
  return found;
}

function lengthOf(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replaceAll(ZWSP, "").length;
  if (!(node instanceof HTMLElement) || node.dataset.editSkip !== undefined) return 0;
  if (node.tagName === "BR") return 1;
  return [...node.childNodes].reduce((sum, child) => sum + lengthOf(child), 0);
}

/** 把光标放到「改后」那一份第 `offset` 个字那里：落在能改的字上（锁着的、删掉的那几截里落不进去），找不到就落在末尾那颗锚上。 */
export function placeCaret(host: HTMLElement, offset: number): void {
  const selection = host.ownerDocument.getSelection();
  if (selection === null) return;
  let count = 0;
  const found: { target: { node: Text; at: number } | null; last: { node: Text; at: number } | null } = { target: null, last: null };
  const walk = (node: Node, locked: boolean) => {
    if (found.target !== null) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue ?? "";
      const shown = text.replaceAll(ZWSP, "").length;
      if (!locked) {
        if (offset >= count && offset <= count + shown) {
          // 锚里只有那一个零宽空格：落在它后面。
          found.target = { node: node as Text, at: text === ZWSP ? 1 : offset - count };
        }
        found.last = { node: node as Text, at: text.length };
      }
      count += shown;
      return;
    }
    if (!(node instanceof HTMLElement) || node.dataset.editSkip !== undefined) return;
    const inner = locked || node.dataset.editLocked !== undefined;
    node.childNodes.forEach((child) => walk(child, inner));
  };
  host.childNodes.forEach((child) => walk(child, false));
  const spot = found.target ?? found.last;
  if (spot === null) return;
  const range = host.ownerDocument.createRange();
  range.setStart(spot.node, spot.at);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 在光标处插一段纯文字（回车、粘贴）：先删掉选中的那一截，插一个文字节点，光标落在它后面。 */
function insertPlain(host: HTMLElement, text: string): void {
  const selection = host.ownerDocument.getSelection();
  if (selection === null || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.commonAncestorContainer)) return;
  range.deleteContents();
  const node = host.ownerDocument.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export type EditableHost = {
  /** 挂在那一块上的 `key`：每读回来一次换一个，整块重挂（单给，不和 `props` 一起展开）。 */
  key: number;
  /** 挂在那一块上的：`ref`、能不能改、那几个事件。 */
  props: {
    ref: (element: HTMLElement | null) => void;
    contentEditable?: true;
    suppressContentEditableWarning?: true;
    spellCheck?: false;
    "data-diff-edit"?: "";
    onInput?: (event: FormEvent<HTMLElement>) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
    onPaste?: (event: ClipboardEvent<HTMLElement>) => void;
    onCompositionStart?: () => void;
    onCompositionEnd?: (event: FormEvent<HTMLElement>) => void;
  };
  /** 这一刻画哪一份字：作者手上的（打字时先于存下去、先于上面换新）。 */
  text: string;
  /** 末尾那颗锚（能改的时候才画）。 */
  anchor: ReactNode;
  /** 从外面换一份（撤销一处、恢复原稿）：同打字一样记一步、交给 `onChange`。 */
  replace: (next: string) => void;
};

/**
 * 一块可改的 diff 的那一套：`value` 是上面给的「改后」（存下去、读回来的那一份），作者打字时这里先拿着自己那一份（`text`），上面换新了而作者没在
 * 等着存的时候才跟上面走。
 *
 * - `accept`：读回来的字收不收（正文那一种：只许改这一条管的那一截，改到外面去的不收，整块照原样重画）。不给就都收。
 * - `oneLine`：回车不收（名字、标题那几格）。
 */
export function useEditableHost({
  value,
  enabled,
  oneLine = false,
  accept,
  onChange,
}: {
  value: string;
  enabled: boolean;
  oneLine?: boolean;
  accept?: (next: string) => boolean;
  onChange: (next: string) => void;
}): EditableHost {
  const [text, setText] = useState(value);
  const [revision, setRevision] = useState(0);
  const hostRef = useRef<HTMLElement | null>(null);
  /** 重挂之后光标放哪（`null` = 不放：不是这一块里打的字引起的重画）。 */
  const caretRef = useRef<number | null>(null);
  const composing = useRef(false);
  /** 作者自己改的那几步（⌘Z / ⇧⌘Z）。 */
  const history = useRef<{ undo: string[]; redo: string[] }>({ undo: [], redo: [] });
  /** 上面最后一次给的那一份：作者手上的和它一样，就说明没有在等着存的。 */
  const settledRef = useRef(value);

  // 上面换新了（存上了读回来、别处恢复了原稿）：作者手上的和上一份一样（没有在等着存的），就跟上去。
  useEffect(() => {
    if (value === settledRef.current) return;
    const mine = text;
    const before = settledRef.current;
    settledRef.current = value;
    if (mine === before || mine === value) {
      if (mine !== value) {
        setText(value);
        setRevision((at) => at + 1);
      }
    }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const host = hostRef.current;
    const offset = caretRef.current;
    if (host === null || offset === null) return;
    caretRef.current = null;
    host.focus({ preventScroll: true });
    placeCaret(host, offset);
  }, [revision]);

  const commit = (next: string, caret: number | null) => {
    if (next === text) {
      // 没变（删了一截删掉的、敲在锁着的上）：DOM 已经被浏览器改过，照原样重画一次。
      caretRef.current = caret;
      setRevision((at) => at + 1);
      return;
    }
    if (accept !== undefined && !accept(next)) {
      caretRef.current = caret;
      setRevision((at) => at + 1);
      return;
    }
    history.current.undo.push(text);
    history.current.redo = [];
    setText(next);
    caretRef.current = caret;
    setRevision((at) => at + 1);
    onChange(next);
  };

  const readBack = () => {
    const host = hostRef.current;
    if (host === null) return;
    commit(textOf(host), caretOffset(host));
  };

  const step = (from: "undo" | "redo") => {
    const stack = history.current[from];
    const next = stack.pop();
    if (next === undefined) return;
    history.current[from === "undo" ? "redo" : "undo"].push(text);
    setText(next);
    caretRef.current = next.length;
    setRevision((at) => at + 1);
    onChange(next);
  };

  const replace = (next: string) => {
    if (next === text) return;
    history.current.undo.push(text);
    history.current.redo = [];
    setText(next);
    setRevision((at) => at + 1);
    onChange(next);
  };

  if (!enabled) {
    return {
      key: revision,
      props: {
        ref: (element) => {
          hostRef.current = element;
        },
      },
      text: value,
      anchor: null,
      replace: () => {},
    };
  }
  return {
    key: revision,
    props: {
      ref: (element) => {
        hostRef.current = element;
      },
      contentEditable: true,
      suppressContentEditableWarning: true,
      spellCheck: false,
      "data-diff-edit": "",
      onInput: () => {
        if (composing.current) return;
        readBack();
      },
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
        readBack();
      },
      onKeyDown: (event) => {
        if (composing.current || event.nativeEvent.isComposing) return;
        const mod = event.metaKey || event.ctrlKey;
        if (mod && event.key.toLowerCase() === "z") {
          event.preventDefault();
          step(event.shiftKey ? "redo" : "undo");
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          if (oneLine) return;
          const host = hostRef.current;
          if (host === null) return;
          insertPlain(host, "\n");
          readBack();
        }
      },
      onPaste: (event) => {
        event.preventDefault();
        const host = hostRef.current;
        if (host === null) return;
        const pasted = event.clipboardData.getData("text/plain");
        insertPlain(host, oneLine ? pasted.replaceAll(/\r?\n/g, " ") : pasted.replaceAll("\r\n", "\n"));
        readBack();
      },
    },
    text,
    anchor: (
      <span data-edit-anchor="" className="inline">
        {ZWSP}
      </span>
    ),
    replace,
  };
}

/**
 * 悬停一处改动时那颗小气泡（作者 10-15 第 4 条：「对于红项、绿项以及红绿混项，移动到上方时还会显示弹窗 tooltip，有撤销按钮」）：「撤销这一处」，
 * 点了这一处回到书里现在的字、别处不动（`diffEdit.ts` 的 `undoHunk`）。
 *
 * 认哪一处：画的那一头给每一片改动挂 `data-hunk`（同一处的几片同一个号）；这里在外面那一层听悬停，挪到气泡上不收（离开那一下留一小会儿）。
 *
 * 指着的那一处整处加深一档（作者 10-17：「需要将 hover 的部分也高亮（红的更红、绿的更绿……）以标明正在指向的部分」）：气泡出着时 `hovered` 是它那一处，
 * 画的那一头照 `hunkMarks` 给那一处的每一片（红绿混的那一处就是红的那一截和绿的那一截）挂 `data-hunk-hover`，颜色在 `diffView.css`。跟着气泡走，不跟着
 * 鼠标走：移到气泡上照旧深着，气泡收起才回原样。
 */
export function useHunkBubble(onUndo: ((hunk: number) => void) | null): {
  hostHandlers: { onMouseOver: (event: MouseEvent<HTMLElement>) => void; onMouseLeave: () => void };
  bubble: ReactNode;
  /** 气泡出着的那一处（`data-hunk` 的号）；没出是 `null`。 */
  hovered: number | null;
} {
  const [shown, setShown] = useState<{ hunk: number; left: number; top: number } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHide = () => {
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  };
  const hideSoon = () => {
    cancelHide();
    hideTimer.current = setTimeout(() => setShown(null), 220);
  };
  useEffect(() => () => cancelHide(), []);
  if (onUndo === null) return { hostHandlers: { onMouseOver: () => {}, onMouseLeave: () => {} }, bubble: null, hovered: null };
  return {
    hovered: shown?.hunk ?? null,
    hostHandlers: {
      onMouseOver: (event) => {
        const mark = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-hunk]") : null;
        if (mark === null) {
          if (shown !== null) hideSoon();
          return;
        }
        cancelHide();
        const hunk = Number(mark.dataset.hunk);
        if (shown?.hunk === hunk) return;
        const box = mark.getBoundingClientRect();
        setShown({ hunk, left: box.left, top: box.top });
      },
      onMouseLeave: hideSoon,
    },
    bubble:
      shown === null
        ? null
        : createPortal(
            <div
              role="tooltip"
              data-hunk-bubble={shown.hunk}
              onMouseEnter={cancelHide}
              onMouseLeave={hideSoon}
              style={{ left: shown.left, top: shown.top - 6 }}
              className={`fixed ${LAYER.popup} -translate-y-full rounded-lg border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) p-0.5 shadow-[0_8px_22px_var(--c-r73-58-43-0_16)]`}
            >
              <button
                type="button"
                // 按下去不抢走那一块的焦点（作者正在那里打字，撤完接着打）。
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setShown(null);
                  onUndo(shown.hunk);
                }}
                className="whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] text-(color:--c-5a5149) transition-colors hover:bg-(color:--c-f2eee8) hover:text-(color:--c-3f372f)"
              >
                撤销这一处
              </button>
            </div>,
            document.body,
          ),
  };
}

/**
 * 一片改动挂的那两格：`data-hunk`（它是第几处，悬停认得出）、`data-hunk-hover`（气泡此刻出在它这一处，`diffView.css` 照它加深一档）。没动的那几片
 * （`hunk` 是 `null`）两格都不挂。
 */
export function hunkMarks(hunk: number | null | undefined, hovered: number | null): { "data-hunk"?: number; "data-hunk-hover"?: "" } {
  if (hunk === null || hunk === undefined) return {};
  return { "data-hunk": hunk, "data-hunk-hover": hunk === hovered ? "" : undefined };
}
