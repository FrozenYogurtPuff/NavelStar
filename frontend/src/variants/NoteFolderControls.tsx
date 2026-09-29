import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { FLOAT_DRAG_THRESHOLD } from "../floatLayout";
import { LAYER } from "../layers";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Caret, Glyph } from "../ui";

/**
 * 浮窗侧栏「笔记」那一组整理用的几样零件（作者 09-29：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次
 * 嵌套，可以拖动文件进行组织」）：行上那颗按钮点开的小下拉、文件夹改名那一格、删文件夹之前的确认框、拖动。怎么拼在 `FloatSidebar.tsx`。
 *
 * **不抢正文的光标**（浮窗外壳那一条，`FloatWindows.tsx` 文件头）：按钮、行上按下去不挪焦点（外壳的 `keepFocus` 挡着），拖的时候
 * `<body>` 上写 `user-select: none`，划过正文不刷蓝。只有改名那一格要拿焦点打字——改完（回车 / Esc / 点别处）把焦点还给改名之前
 * 在的地方（多半是正文），光标还在原处。
 */

/* ———————————————————————————— 小下拉 ———————————————————————————— */

export type MenuChoice = {
  readonly key: string;
  readonly label: string;
  readonly glyph?: string;
  /** 删除那一项：红字。 */
  readonly danger?: boolean;
  readonly onSelect: () => void;
};

/**
 * 一颗按钮 + 点开的小下拉（「＋ 新建」：新建笔记 / 新建文件夹；文件夹行的「···」：改名 / 删除）。下拉挂在按钮底下、右边对齐；目录那一格
 * 底下放不下就翻到按钮上面。点外面、按 Esc、点了一项都收起；按钮灰掉（live 开始画 diff）也收起。
 *
 * `reveal`：悬停在这一行上才出来（文件夹行，`TreeList` 的 `group/row`）；下拉开着时一直在，键盘停在上面时也在。
 */
export function MenuButton({
  label,
  title,
  disabled,
  choices,
  boundary,
  reveal = false,
  className,
  children,
}: {
  /** 读屏名，也是下拉那一格的名字。 */
  label: string;
  title: string;
  disabled: boolean;
  choices: readonly MenuChoice[];
  /** 下拉往下放不下时翻上去：量的是这一格（目录滚动的那一格）。 */
  boundary: RefObject<HTMLElement | null>;
  reveal?: boolean;
  className: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [upward, setUpward] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target) === true) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // 开了先往下放，量一下：底下出了目录那一格、上面又放得下，就翻上去（画出来之前就翻好，不闪）。jsdom 量出来全是 0，不翻。
  useLayoutEffect(() => {
    if (!open) {
      setUpward(false);
      return;
    }
    const menu = menuRef.current?.getBoundingClientRect();
    const trigger = rootRef.current?.getBoundingClientRect();
    const bounds = boundary.current?.getBoundingClientRect();
    if (menu === undefined || trigger === undefined || bounds === undefined || menu.height === 0) return;
    if (menu.bottom > bounds.bottom && trigger.top - menu.height - 4 >= bounds.top) setUpward(true);
  }, [open, boundary]);

  return (
    <span
      ref={rootRef}
      data-menu-open={open ? "" : undefined}
      className={`relative flex shrink-0 ${
        reveal && !open ? "opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100" : ""
      }`}
    >
      <button
        type="button"
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        data-row-action=""
        onClick={() => setOpen((was) => !was)}
        className={className}
      >
        {children}
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          className={`absolute right-0 z-20 min-w-[116px] rounded-lg border border-[#e3d9cc] bg-white py-1 shadow-[0_8px_22px_rgba(73,58,43,0.16)] ${
            upward ? "bottom-full mb-1" : "top-full mt-1"
          }`}
        >
          {choices.map((choice) => (
            <button
              key={choice.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                choice.onSelect();
              }}
              className={`flex w-full items-center gap-2 whitespace-nowrap px-2.5 py-1.5 text-left text-[12px] ${
                choice.danger === true ? "text-[#a4574b] hover:bg-[#f8ebe8]" : "text-[#4d4742] hover:bg-[#f5f1eb]"
              }`}
            >
              {choice.glyph !== undefined && <Glyph name={choice.glyph} className="w-3 shrink-0 text-[12px] text-[#a0958a]" />}
              {choice.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/* ———————————————————————————— 改名那一格 ———————————————————————————— */

/**
 * 文件夹正在改名时那一行（`TreeList` 的 `replaceRow` 换上来的：文件夹那一行本身是一整颗按钮，按钮里放不了输入框）。一出来就拿到焦点、
 * 名字全选（新建的文件夹：「新建文件夹」四个字全选着，直接打就是新名字）。
 *
 * - **回车定名**（输入法正在拼字的那一下回车是在选字，不算）；**Esc 取消**——保留原来的名字（新建的就是「新建文件夹」）；
 * - 点别处也算定名（同 Finder）：焦点走了（`blur`），或者在别处按下了鼠标（浮窗里按下去不挪焦点，等不到 `blur`）；
 * - 回车、Esc、点在浮窗里别处：焦点还给改名之前在的地方（多半是正文，光标还在原处）。焦点自己走了的（点进了正文、别的输入框）不拽回来。
 */
export function FolderRenameRow({
  rowId,
  paddingLeft,
  expandable,
  open,
  initial,
  boundary,
  onCommit,
  onCancel,
}: {
  rowId: string;
  paddingLeft: number;
  expandable: boolean;
  open: boolean;
  initial: string;
  /** 只滚目录那一格让这一行露出来（不用 `scrollIntoView`：它顺着祖先一路滚，会把正文也带走）。 */
  boundary: RefObject<HTMLElement | null>;
  onCommit: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const rowRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const opener = useRef<Element | null>(null);
  const settled = useRef(false);
  const latest = useRef({ value, onCommit, onCancel });
  latest.current = { value, onCommit, onCancel };

  const finish = (how: "commit" | "cancel", giveBack: boolean) => {
    if (settled.current) return;
    settled.current = true;
    if (how === "commit") latest.current.onCommit(latest.current.value);
    else latest.current.onCancel();
    const back = opener.current;
    if (giveBack && back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    opener.current = document.activeElement;
    const input = inputRef.current;
    if (input === null) return;
    input.focus({ preventScroll: true });
    input.select();
    const list = boundary.current;
    const row = rowRef.current;
    if (list === null || row === null) return;
    const at = row.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (at.top < box.top) list.scrollTop -= box.top - at.top + 8;
    else if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom + 8;
    // 只在挂上那一刻：之后名字怎么打都不再抢焦点、不再滚。
  }, []);

  // 在这一行外面按下鼠标：算定名（浮窗里按下去不挪焦点，输入框等不到 blur）。
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rowRef.current?.contains(event.target) === true) return;
      finish("commit", true);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  return (
    <div
      ref={rowRef}
      data-row-id={rowId}
      data-row-renaming=""
      style={{ paddingLeft }}
      className="flex min-w-0 items-center gap-1.5 rounded-lg bg-white py-[3px] pr-1 ring-1 ring-[#e0c58a]"
    >
      {expandable ? <Caret open={open} className="text-[#a79b8d]" /> : <span aria-hidden="true" className="w-3.5 shrink-0" />}
      <Glyph name="folder" className="shrink-0 text-[13px] text-[#a0958a]" />
      <input
        ref={inputRef}
        aria-label="文件夹名"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            finish("commit", true);
            return;
          }
          if (event.key === "Escape") {
            // 这一下 Esc 只管改名：别让外面那几个（下拉、窗口列表）也收一次。
            event.preventDefault();
            event.stopPropagation();
            finish("cancel", true);
          }
        }}
        onBlur={() => finish("commit", false)}
        className="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-[#3f3934] outline-none"
      />
    </div>
  );
}

/* ———————————————————————————— 删之前的确认框 ———————————————————————————— */

/**
 * 删文件夹之前那一问（CONTROL 定：删文件夹连里面一起删，删之前弹确认、说清数目）。长相照仓库里那几个确认框（`NameDialog` /
 * `PackagePanel`）：盖住整页的遮罩、420 宽的白卡、右下角「取消 / 删除」。**不用 `window.confirm`**：那个框截不到图、也不能自己摆字号。
 *
 * 一打开焦点在「取消」上（这一下要毁东西，手滑的回车不该就是删）；Esc、点遮罩 = 取消；Tab 圈在框里；关掉之后焦点还给打开之前在的地方
 * （多半是正文）。
 */
export function ConfirmDeleteDialog({
  message,
  onCancel,
  onConfirm,
}: {
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const messageId = useId();

  useEffect(() => {
    const opener = document.activeElement;
    cancelRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return createPortal(
    <div
      data-note-folder-confirm=""
      className={`fixed inset-0 ${LAYER.confirm} grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]`}
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label="删除文件夹"
        aria-describedby={messageId}
        tabIndex={-1}
        className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <p id={messageId} className="text-[14px] leading-6 text-[#3f3934]">
          {message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-[#9b4f45] px-4 py-2 text-[13px] text-white transition hover:bg-[#86433a]"
          >
            删除
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ———————————————————————————— 拖动 ———————————————————————————— */

/** 拖的是哪一样：一张笔记、一个文件夹（连它下面的一起）。`carried` 是跟着走的那几行（画淡）。 */
export type DragItem = {
  readonly kind: "note" | "folder";
  readonly id: string;
  readonly carried: ReadonlySet<string>;
};

/** 松手会放到哪：哪个文件夹（`null` = 最外层），亮哪一行。 */
export type DropSpot = { readonly folderId: string | null; readonly rowId: string };

export type NoteDrag = { readonly item: DragItem; readonly spot: DropSpot | null };

/** 拖到目录那一格上下边这么近，那一格自己滚。 */
const EDGE_SCROLL_PX = 28;

/**
 * 目录里拖笔记 / 文件夹（作者 09-29：「可以拖动文件进行组织」）。按下去**挪过 `FLOAT_DRAG_THRESHOLD`（4px）才算拖**，不到就是一次点击
 * （打开笔记 / 折展文件夹，照旧）；拖过的那一下松手，浏览器补发的那一次指针点击吞掉（键盘的点击 `detail` 是 0，不吞）。Esc 取消。
 *
 * 落点问调用方（`spotAt`：指针底下那个元素 → 放到哪、亮哪一行；放不了是 `null`，那一行不亮、松手什么都不做）。松手那一刻以指针底下为准。
 * 拖到目录那一格上下边附近那一格自己滚；指针在一行上停着，交给 `onHover`（悬停一会儿把折着的文件夹摊开）。
 *
 * 指针的 move / up 挂在 `window` 上、不用 `setPointerCapture`（同外壳拖标签页那一套）：拖的时候要知道指针底下是哪一行，捕获了就只知道
 * 按下去的那一行。
 */
export function useNoteDrag({
  enabled,
  pick,
  spotAt,
  onDrop,
  onHover,
  scroller,
}: {
  /** live 锁着、没有整理的权限：不起拖；拖到一半锁上了，当场取消。 */
  enabled: boolean;
  /** 按下去的那一行能不能拖、拖的是什么。 */
  pick: (rowId: string) => DragItem | null;
  spotAt: (target: Element, item: DragItem) => DropSpot | null;
  onDrop: (item: DragItem, spot: DropSpot) => void;
  onHover: (rowId: string | null) => void;
  scroller: RefObject<HTMLElement | null>;
}): {
  drag: NoteDrag | null;
  onPointerDown: (event: ReactPointerEvent) => void;
  onClickCapture: (event: ReactMouseEvent) => void;
} {
  const [drag, setDrag] = useState<NoteDrag | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  /** 刚拖完：浏览器接着补发的那一次指针点击不算点（同 `fabDrag` 的 `swallowClick`）。 */
  const swallow = useRef(false);
  const latest = useRef({ pick, spotAt, onDrop, onHover });
  latest.current = { pick, spotAt, onDrop, onHover };

  // 卸掉（换页、关窗口）时拖到一半：收干净，不然 `<body>` 上那两笔永远撤不掉，整个应用从此选不中字。
  useEffect(() => () => stopRef.current?.(), []);
  useEffect(() => {
    if (!enabled) stopRef.current?.();
  }, [enabled]);

  const onPointerDown = (event: ReactPointerEvent) => {
    swallow.current = false;
    if (!enabled || event.button !== 0 || !(event.target instanceof Element)) return;
    // 行上的按钮（「＋」「···」）、改名那一格、下拉里面：各有各的事，不起拖。
    if (event.target.closest("[data-row-action], [role='menu'], input") !== null) return;
    const row = event.target.closest<HTMLElement>("[data-row-id]");
    const rowId = row?.dataset.rowId;
    if (rowId === undefined) return;
    const item = latest.current.pick(rowId);
    if (item === null) return;
    stopRef.current?.();

    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let moving = false;
    let lastY = startY;
    let lastSpot: DropSpot | null = null;
    let scrollTimer: number | null = null;

    const edgeScroll = () => {
      const list = scroller.current;
      if (list === null) return;
      const box = list.getBoundingClientRect();
      if (box.height === 0) return;
      if (lastY < box.top + EDGE_SCROLL_PX) list.scrollTop -= Math.ceil((box.top + EDGE_SCROLL_PX - lastY) / 3);
      else if (lastY > box.bottom - EDGE_SCROLL_PX) list.scrollTop += Math.ceil((lastY - (box.bottom - EDGE_SCROLL_PX)) / 3);
    };

    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (scrollTimer !== null) window.clearInterval(scrollTimer);
      if (moving) {
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
      stopRef.current = null;
      latest.current.onHover(null);
      setDrag(null);
    };

    const spotUnder = (target: EventTarget | null): DropSpot | null =>
      target instanceof Element ? latest.current.spotAt(target, item) : null;

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      if (!moving) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < FLOAT_DRAG_THRESHOLD) return;
        moving = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        scrollTimer = window.setInterval(edgeScroll, 30);
      }
      lastY = move.clientY;
      lastSpot = spotUnder(move.target);
      const hovered = move.target instanceof Element ? move.target.closest<HTMLElement>("[data-row-id]") : null;
      latest.current.onHover(hovered?.dataset.rowId ?? null);
      const spot = lastSpot;
      setDrag((held) =>
        held !== null && held.item === item && held.spot?.rowId === spot?.rowId && held.spot?.folderId === spot?.folderId
          ? held
          : { item, spot },
      );
    };

    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      const wasMoving = moving;
      // 松手那一刻指针底下是哪儿（最后一次 move 之后指针可能又挪过一点）；那一下没落在元素上（jsdom 里发在 window 上）就用最后一次 move 的。
      const spot = up.target instanceof Element ? spotUnder(up.target) : lastSpot;
      stop();
      if (!wasMoving) return;
      swallow.current = true;
      if (spot !== null) latest.current.onDrop(item, spot);
    };

    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId !== pointerId) return;
      const wasMoving = moving;
      stop();
      if (wasMoving) swallow.current = true;
    };

    const onKey = (key: KeyboardEvent) => {
      if (key.key !== "Escape" || !moving) return;
      key.preventDefault();
      key.stopPropagation();
      stop();
      swallow.current = true;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    stopRef.current = stop;
  };

  const onClickCapture = (event: ReactMouseEvent) => {
    if (!swallow.current) return;
    swallow.current = false;
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return { drag, onPointerDown, onClickCapture };
}
