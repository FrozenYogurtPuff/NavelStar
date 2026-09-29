import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAppearance } from "../appearance";
import {
  FLOAT_DRAG_THRESHOLD,
  FLOAT_MIN_OPACITY,
  FLOAT_TAB_STRIP_HEIGHT,
  FLOAT_TABS_OFFSET,
  activateTab,
  activeTabOf,
  addTab,
  closeTab,
  closeWindow,
  createWindow,
  detachTab,
  fitRect,
  focusWindow,
  getFloatLayout,
  isOutsideTabStrip,
  minimizeWindow,
  moveRect,
  moveTab,
  resizeRect,
  setWindowOpacity,
  setWindowRect,
  updateFloatLayout,
  useFloatLayout,
  type Edges,
  type FloatWindow,
  type Rect,
  type Viewport,
} from "../floatLayout";
import { ACTION_FAB_CLASS, Glyph } from "../ui";

/**
 * 正文界面的浮窗——**外壳**：常驻那颗按钮、悬停出来的窗口列表、一个个浮窗（标签页条、拖、缩放、透明度）。每个标签页里这一版什么
 * 都不放。规则（多大、夹在哪、怎么拆、怎么记）全在 `floatLayout.ts`，这里只管指针、键盘和画。
 *
 * ## 摆在哪、盖在谁上面
 *
 * - **按钮**：正文那一列的左下角，离左边章树 24px；底边在底部协作栏上方 24px（`--collab-dock-space` 是那条栏此刻多高，`CollabDock`
 *   量的），协作栏收起时就落到离窗口底 24px。右下角是协作栏收起后那颗按钮的默认位置（`CollabDock` 的 `defaultFab`），顶上正中是
 *   live 胶囊，底部正中是协作栏，左下角和这三样都不叠；横着挪到协作栏左边也不行——正文窄的时候协作栏左沿离这一列左边只有 56px，
 *   放不下一颗 44px 的按钮再各留一道缝，所以竖着让到协作栏上面。协作栏收起时和那颗一左一右、同样离底 24，看得出是同一类按钮。
 * - **层级**：浮窗那一整层是 `z-[25]`：在正文（节拍标签 `z-[22]` 及以下）上面；在底部协作栏、它收起后那颗按钮、顶栏菜单（都是 `z-30`）
 *   和各种确认框 / 设置框（`z-40` / `z-50`）下面——作者第一段要的是「悬浮的小窗」，不是盖住协作栏的第二层对话框。按钮和列表是 `z-30`：
 *   浮窗拖到左下角也盖不住它，不然找不回「新建窗口」。节拍模式下正文里那颗「移除范围」小圈是 `z-30`，也在浮窗上面（只在调节拍时出现）。
 * - 那一层自己是一个层叠上下文（`fixed inset-0` + `z-[25]`，不吃指针）：窗口之间的上下层用 `zIndex` 1…n 排，n 多大都跑不出这一层。
 *   **DOM 顺序不跟着上下层变**（按 id 排，也就是按建的先后）：React 挪一个节点等于把它摘下来再插回去，里面有焦点的元素（正在拖的
 *   透明度滑条）会当场失焦。
 *
 * ## 不抢正文的光标
 *
 * 浮窗和列表上按下鼠标**不挪焦点**（`mousedown` 上 `preventDefault`）：作者在正文里打着字，点一下浮窗上的「+」或者拖一下窗口，回来
 * 接着打，光标还在原处。只有透明度滑条例外——原生滑条要拿到焦点才拖得动。拖的时候 `<body>` 上写 `user-select: none`（同
 * `ResizeHandle`），划过正文不刷蓝。键盘照常：Tab 进得来，从列表按回车点开的窗口会把焦点给那个窗口。
 *
 * 拖动的 `pointermove` / `pointerup` 挂在 `window` 上，不用 `setPointerCapture`：拖着一个标签页挪顺序时 React 会挪它的节点，拆出去时
 * 它干脆换到另一个窗口里——被捕获的那个节点一离开文档，捕获就断了。
 */

/** 离开按钮和列表之后，列表再等这么久才收起：从按钮挪到列表的路上、手抖出去一下，列表不该没了。 */
const LIST_CLOSE_DELAY = 250;
/** 从列表点开 / 新建之后，窗口那一圈提示亮多久。 */
const FLASH_MS = 900;
/** 按钮离正文那一列左边、离底部协作栏（或窗口底）各多远。同 `CollabDock` 的 `FAB_MARGIN`。 */
const LAUNCHER_MARGIN = 24;

function viewportNow(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

function useViewport(): Viewport {
  const [viewport, setViewport] = useState(viewportNow);
  useEffect(() => {
    const resize = () => setViewport(viewportNow());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return viewport;
}

function holdBody(cursor: string): void {
  document.body.style.userSelect = "none";
  document.body.style.cursor = cursor;
}

function releaseBody(): void {
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
}

/** 按下鼠标不挪焦点、不开始选字（见文件头「不抢正文的光标」）。透明度滑条除外。 */
function keepFocus(event: ReactMouseEvent): void {
  if (event.target instanceof Element && event.target.closest("input") !== null) return;
  event.preventDefault();
}

type Tracker = {
  move: (event: PointerEvent) => void;
  end: (event: PointerEvent, cancelled: boolean) => void;
};

/**
 * 一次拖动：从按下那一刻起，把这一个指针的 `pointermove` / `pointerup` / `pointercancel` 接到 `window` 上，松手就摘掉。返回「现在就
 * 停」——组件拖到一半被卸掉（换页）时要调它，否则 `<body>` 上那两笔永远撤不掉，整个应用从此选不中字。
 */
function track(start: ReactPointerEvent, cursor: string, tracker: Tracker): () => void {
  const pointerId = start.pointerId;
  holdBody(cursor);
  const stop = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    releaseBody();
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    tracker.move(event);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    tracker.end(event, false);
  };
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    tracker.end(event, true);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  return stop;
}

/** 建的先后（ULID 按时间排）——列表的行序、DOM 顺序都用它，不随上下层变。 */
function byCreation(windows: readonly FloatWindow[]): FloatWindow[] {
  return [...windows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

type Ghost = { rect: Rect; title: string };

export function FloatWindows() {
  const layout = useFloatLayout();
  const viewport = useViewport();
  const [flash, setFlash] = useState<{ id: string; at: number } | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const frames = useRef(new Map<string, HTMLElement>());
  /** 键盘从列表点开的那一个：画出来之后把焦点给它。 */
  const pendingFocus = useRef<string | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);

  useEffect(() => () => stopDrag.current?.(), []);

  useEffect(() => {
    if (flash === null) return;
    const timer = window.setTimeout(() => setFlash(null), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    frames.current.get(id)?.focus({ preventScroll: true });
  }, [layout, flash]);

  const reveal = (windowId: string, moveFocus: boolean) => {
    if (moveFocus) pendingFocus.current = windowId;
    updateFloatLayout((current) => focusWindow(current, windowId));
    setFlash({ id: windowId, at: Date.now() });
  };

  const create = (moveFocus: boolean) => {
    let created: string | null = null;
    updateFloatLayout((current) => {
      const next = createWindow(current, viewportNow());
      created = next.windowId;
      return next.layout;
    });
    if (created !== null) reveal(created, moveFocus);
  };

  const beginDrag = (event: ReactPointerEvent, cursor: string, tracker: Tracker) => {
    stopDrag.current?.();
    const stop = track(event, cursor, {
      move: tracker.move,
      end: (end, cancelled) => {
        stopDrag.current = null;
        tracker.end(end, cancelled);
      },
    });
    stopDrag.current = stop;
  };

  const ordered = byCreation(layout.windows);
  const stackOf = new Map(layout.windows.map((win, index) => [win.id, index + 1]));

  return (
    <>
      <div
        data-float-layer=""
        className="pointer-events-none fixed inset-0 z-[25]"
      >
        {ordered.map((win) => (
          <FloatWindowFrame
            key={win.id}
            win={win}
            rect={fitRect(win, viewport)}
            stack={stackOf.get(win.id) ?? 1}
            flashing={flash?.id === win.id}
            frameRef={(node) => {
              if (node === null) frames.current.delete(win.id);
              else frames.current.set(win.id, node);
            }}
            beginDrag={beginDrag}
            onGhost={setGhost}
          />
        ))}
        {ghost !== null && (
          <div
            data-float-ghost=""
            aria-hidden="true"
            style={{
              left: ghost.rect.left,
              top: ghost.rect.top,
              width: ghost.rect.width,
              height: ghost.rect.height,
              zIndex: layout.windows.length + 1,
            }}
            className="absolute rounded-xl border-2 border-dashed border-[#b87819]/60 bg-white/45"
          >
            <div
              style={{ marginLeft: FLOAT_TABS_OFFSET - 2, height: FLOAT_TAB_STRIP_HEIGHT - 2 }}
              className="flex items-center"
            >
              <span className="rounded-md bg-white px-2 py-0.5 text-[12px] text-[#38332e] shadow-[0_1px_2px_rgba(73,58,43,0.12)]">
                {ghost.title}
              </span>
            </div>
          </div>
        )}
      </div>
      <FloatLauncher
        windows={ordered}
        onReveal={reveal}
        onCreate={create}
        onMinimize={(windowId) => updateFloatLayout((current) => minimizeWindow(current, windowId))}
        onClose={(windowId) => updateFloatLayout((current) => closeWindow(current, windowId))}
      />
    </>
  );
}

/** 八个缩放热区：四条边、四个角。右下角那一块小一圈，给透明度滑条让地方（滑条也往里让了 `pr-4`）。 */
const RESIZE_HANDLES: readonly { key: string; edges: Edges; cursor: string; className: string }[] = [
  { key: "top", edges: { top: true }, cursor: "ns-resize", className: "-top-1 left-3 right-3 h-2" },
  { key: "bottom", edges: { bottom: true }, cursor: "ns-resize", className: "-bottom-1 left-3 right-3 h-2" },
  { key: "left", edges: { left: true }, cursor: "ew-resize", className: "-left-1 bottom-3 top-3 w-2" },
  { key: "right", edges: { right: true }, cursor: "ew-resize", className: "-right-1 bottom-3 top-3 w-2" },
  { key: "top-left", edges: { top: true, left: true }, cursor: "nwse-resize", className: "-left-1 -top-1 h-3 w-3" },
  { key: "top-right", edges: { top: true, right: true }, cursor: "nesw-resize", className: "-right-1 -top-1 h-3 w-3" },
  { key: "bottom-left", edges: { bottom: true, left: true }, cursor: "nesw-resize", className: "-bottom-1 -left-1 h-3 w-3" },
  { key: "bottom-right", edges: { bottom: true, right: true }, cursor: "nwse-resize", className: "-bottom-1 -right-1 h-2.5 w-2.5" },
];

function FloatWindowFrame({
  win,
  rect,
  stack,
  flashing,
  frameRef,
  beginDrag,
  onGhost,
}: {
  win: FloatWindow;
  /** 这一刻画在哪：记下的位置大小夹进当前可视区域之后的那一份（`fitRect`）。拖、缩放都从它起算。 */
  rect: Rect;
  stack: number;
  flashing: boolean;
  frameRef: (node: HTMLElement | null) => void;
  beginDrag: (event: ReactPointerEvent, cursor: string, tracker: Tracker) => void;
  onGhost: (ghost: Ghost | null) => void;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeTab = activeTabOf(win);
  const percent = Math.round(win.opacity * 100);

  // 当前那个标签页滚进视野（刚用「+」开的那个在最右边，一排放不下时会在外面）。只改这一格的 `scrollLeft`，不用 `scrollIntoView`：
  // 那个会顺着祖先一路滚，把正文也带走。
  useEffect(() => {
    const listBox = tabListRef.current;
    const chip = listBox?.querySelector<HTMLElement>(`[data-float-tab="${win.activeTabId}"]`);
    if (listBox == null || chip == null) return;
    // 这一格是 `relative`：标签页的 `offsetLeft` 就是它在这一格内容里的位置，不随滚动变。
    const start = chip.offsetLeft;
    const end = start + chip.offsetWidth;
    if (start < listBox.scrollLeft) listBox.scrollLeft = start;
    else if (end > listBox.scrollLeft + listBox.clientWidth) listBox.scrollLeft = end - listBox.clientWidth;
  }, [win.activeTabId, win.tabs.length]);

  /** 按住标签条的空白处：拖整个窗口。按在按钮、标签页上的不算——那些各有各的事。 */
  const onStripPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, [data-float-tab]") !== null) return;
    event.preventDefault();
    const origin = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    beginDrag(event, "grabbing", {
      move: (move) =>
        updateFloatLayout((current) =>
          setWindowRect(current, win.id, moveRect(origin, move.clientX - startX, move.clientY - startY, viewportNow())),
        ),
      end: () => {},
    });
  };

  const onResizePointerDown = (event: ReactPointerEvent, edges: Edges, cursor: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const origin = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    beginDrag(event, cursor, {
      move: (move) =>
        updateFloatLayout((current) =>
          setWindowRect(
            current,
            win.id,
            resizeRect(origin, edges, move.clientX - startX, move.clientY - startY, viewportNow()),
          ),
        ),
      end: () => {},
    });
  };

  /**
   * 按住一个标签页：先切到它（同 Chrome，按下就切）。挪过 `FLOAT_DRAG_THRESHOLD` 才算拖，拖起来分两种：
   *
   * - **这个窗口只剩这一个标签页**：拖它 = 拖整个窗口，不拆。
   * - 不止一个：在标签条附近左右挪 = 调顺序；拖出标签条超过 `FLOAT_DETACH_DISTANCE`，画一个虚线框说「松手新窗口在这里」，松手就拆成
   *   新窗口（大小同这个窗口，标签页摆回指针底下）；拖回条里就取消。
   */
  const onTabPointerDown = (event: ReactPointerEvent<HTMLDivElement>, tabId: string, title: string) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-float-tab-close]") !== null) return;
    event.preventDefault();
    updateFloatLayout((current) => activateTab(current, win.id, tabId));
    const origin = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    // 指针按在这个标签页的哪一处：拆出去之后把新窗口摆得让它还在指针底下（量不到就当按在最左边）。
    const grab = Math.min(Math.max(0, startX - event.currentTarget.getBoundingClientRect().left), 60);
    const landing = (x: number, y: number) =>
      fitRect(
        {
          left: x - FLOAT_TABS_OFFSET - grab,
          top: y - FLOAT_TAB_STRIP_HEIGHT / 2,
          width: origin.width,
          height: origin.height,
        },
        viewportNow(),
      );
    let mode: "pending" | "window" | "tab" = "pending";
    beginDrag(event, "grabbing", {
      move: (move) => {
        const dx = move.clientX - startX;
        const dy = move.clientY - startY;
        if (mode === "pending") {
          if (Math.hypot(dx, dy) < FLOAT_DRAG_THRESHOLD) return;
          const live = getFloatLayout().windows.find((one) => one.id === win.id);
          mode = live !== undefined && live.tabs.length > 1 ? "tab" : "window";
        }
        if (mode === "window") {
          updateFloatLayout((current) => setWindowRect(current, win.id, moveRect(origin, dx, dy, viewportNow())));
          return;
        }
        if (isOutsideTabStrip(origin, move.clientX, move.clientY)) {
          onGhost({ rect: landing(move.clientX, move.clientY), title });
          return;
        }
        onGhost(null);
        const to = tabIndexAt(stripRef.current, tabId, move.clientX);
        if (to !== null) updateFloatLayout((current) => moveTab(current, win.id, tabId, to));
      },
      end: (end, cancelled) => {
        onGhost(null);
        if (cancelled || mode !== "tab" || !isOutsideTabStrip(origin, end.clientX, end.clientY)) return;
        const at = landing(end.clientX, end.clientY);
        updateFloatLayout((current) => detachTab(current, win.id, tabId, at, viewportNow()).layout);
      },
    });
  };

  return (
    <section
      ref={frameRef}
      data-float-window={win.id}
      data-flash={flashing ? "" : undefined}
      aria-label={`浮窗：${activeTab.title}`}
      tabIndex={-1}
      onPointerDownCapture={() => updateFloatLayout((current) => focusWindow(current, win.id))}
      onMouseDown={keepFocus}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        zIndex: stack,
        // 透明度作用在**整个窗口这一层**（作者：「小窗连带上面显示的内容会逐渐变透明」），不是只作用在里面那块内容上。
        opacity: win.opacity,
        display: win.minimized ? "none" : undefined,
      }}
      className={`pointer-events-auto absolute flex flex-col rounded-xl border border-[#dbd0c2] bg-white text-[#38332e] shadow-[0_12px_32px_rgba(73,58,43,0.18)] outline-none transition-[box-shadow] focus-visible:ring-2 focus-visible:ring-[#b87819]/50 ${
        flashing ? "ring-[3px] ring-[#d49a3d]/80" : ""
      }`}
    >
      <div
        ref={stripRef}
        data-float-tabstrip=""
        onPointerDown={onStripPointerDown}
        style={{ height: FLOAT_TAB_STRIP_HEIGHT, touchAction: "none" }}
        className="flex shrink-0 cursor-grab select-none items-center gap-0.5 rounded-t-xl border-b border-[#e8e0d6] bg-[#f4f0ea] px-1.5"
      >
        <StripButton
          label="最小化"
          glyph="minimize"
          onClick={() => updateFloatLayout((current) => minimizeWindow(current, win.id))}
        />
        <StripButton
          label="关闭窗口"
          glyph="close"
          onClick={() => updateFloatLayout((current) => closeWindow(current, win.id))}
        />
        {/*
          标签页多到一排放不下：先一起变窄（见下面每个标签页上那一段），窄到底了就在这一格里横着滚（滚动条藏起来，触控板 / 滚轮照滚），
          当前那个总滚进视野里（上面那个 effect）。「+」和右边那截拖动用的空白不跟着滚，永远在。
        */}
        <div
          ref={tabListRef}
          role="tablist"
          aria-label="标签页"
          className="relative ml-1.5 flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          {win.tabs.map((tab) => {
            const active = tab.id === win.activeTabId;
            return (
              <div
                key={tab.id}
                data-float-tab={tab.id}
                data-active={active ? "" : undefined}
                onPointerDown={(event) => onTabPointerDown(event, tab.id, tab.title)}
                style={{ touchAction: "none" }}
                /*
                  一排放不下时标签页一起变窄（同 Chrome）：当前那个最窄 64px，别的最窄 40px；别的那几个窄到 72px 以下就把小叉藏起来，
                  让出来的地方给名字（`@container` + `@min-[72px]:`，量的是这个标签页自己多宽）。再窄就在这一排里横着滚。
                */
                className={`@container flex h-[26px] max-w-[150px] flex-1 basis-[150px] cursor-default items-center rounded-md pl-2 pr-0.5 text-[12px] ${
                  active
                    ? "min-w-[64px] bg-white text-[#38332e] shadow-[0_1px_2px_rgba(73,58,43,0.14)]"
                    : "min-w-[40px] text-[#8d8277] hover:bg-white/60"
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  // 变窄之后名字只剩一两个字，悬停看全名（同 Chrome）。
                  title={tab.title}
                  onClick={() => updateFloatLayout((current) => activateTab(current, win.id, tab.id))}
                  className="min-w-0 flex-1 cursor-default truncate text-left"
                >
                  {tab.title}
                </button>
                <button
                  type="button"
                  data-float-tab-close=""
                  aria-label="关闭标签页"
                  title="关闭标签页"
                  onClick={() => updateFloatLayout((current) => closeTab(current, win.id, tab.id))}
                  className={`${active ? "grid" : "hidden @min-[72px]:grid"} h-5 w-5 shrink-0 place-items-center rounded text-[13px] text-[#a0958a] hover:bg-[#efe8df] hover:text-[#5c554e]`}
                >
                  <Glyph name="close" />
                </button>
              </div>
            );
          })}
        </div>
        <StripButton
          label="新标签页"
          glyph="plus"
          onClick={() => updateFloatLayout((current) => addTab(current, win.id))}
        />
        {/* 标签右边那一截空白：按住它拖整个窗口（`onStripPointerDown`）。至少留这么宽，标签页再多也挤不没。 */}
        <div data-float-drag="" aria-hidden="true" className="h-full min-w-7 flex-1" />
      </div>
      {/* 这一版每个标签页里什么都不放（作者：「具体小窗显示什么这一版先不做」）。按在这里拖不动窗口。 */}
      <div role="tabpanel" aria-label={activeTab.title} data-float-body="" className="min-h-0 flex-1" />
      <div className="flex h-[26px] shrink-0 items-center justify-end rounded-b-xl pr-4">
        <input
          type="range"
          min={Math.round(FLOAT_MIN_OPACITY * 100)}
          max={100}
          step={5}
          value={percent}
          aria-label="透明度"
          aria-valuetext={`透明度 ${percent}%`}
          title={`透明度 ${percent}%`}
          onChange={(event) =>
            updateFloatLayout((current) => setWindowOpacity(current, win.id, Number(event.target.value) / 100))
          }
          className="h-1 w-[88px] cursor-pointer accent-[#172c2a]"
        />
      </div>
      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.key}
          data-float-resize={handle.key}
          aria-hidden="true"
          onPointerDown={(event) => onResizePointerDown(event, handle.edges, handle.cursor)}
          style={{ cursor: handle.cursor, touchAction: "none" }}
          className={`absolute ${handle.className}`}
        />
      ))}
    </section>
  );
}

/**
 * 在标签条里左右拖时，指针在第几个位置：数一数**别的**标签页里中线在指针左边的有几个。量的是 DOM；量不出来（没排版，jsdom）就
 * 不挪。
 */
function tabIndexAt(strip: HTMLElement | null, draggedId: string, x: number): number | null {
  if (strip === null) return null;
  const others = [...strip.querySelectorAll<HTMLElement>("[data-float-tab]")].filter(
    (chip) => chip.dataset.floatTab !== draggedId,
  );
  const boxes = others.map((chip) => chip.getBoundingClientRect());
  if (boxes.length === 0 || boxes.every((box) => box.width === 0)) return null;
  return boxes.filter((box) => box.left + box.width / 2 < x).length;
}

function StripButton({ label, glyph, onClick }: { label: string; glyph: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[14px] text-[#8d8277] hover:bg-[#e9e2d8] hover:text-[#4d4742]"
    >
      <Glyph name={glyph} />
    </button>
  );
}

/**
 * 常驻那颗按钮 + 悬停出来的窗口列表（作者第 3 段：「hover 在上面时会弹出 tooltip 显示所有浮窗窗口的情况，参考 windows 的任务栏折叠
 * 显示同一应用的 item」）。
 *
 * - 鼠标停上去（键盘 Tab 到它也算）→ 列表出来；鼠标离开按钮和列表 `LIST_CLOSE_DELAY` 之后收起；Esc 收起；点列表外面收起。
 *   列表和按钮之间那道缝是列表自己的 `pb-2`：鼠标从按钮往上挪，一路都在这一格里，不会中途收起。
 * - **点按钮 = 开 / 收列表**（给键盘和触控用）。触控的「悬停」不算：那一下紧跟着就是点，算了的话一点就开了又关。
 * - 每一行：`(这个窗口有几个标签页) 当前那个标签页的名字`，后面「最小化」（开着时）/「放大」（最小化了时）和「关闭」。点这一行本身
 *   → 最小化了的先打开，放到最上面、亮一下那一圈。最下面固定一行「新建窗口」。
 * - 行序是建的先后，不跟着上下层变：点一下哪个窗口，列表里的行不跳。
 */
function FloatLauncher({
  windows,
  onReveal,
  onCreate,
  onMinimize,
  onClose,
}: {
  windows: readonly FloatWindow[];
  onReveal: (windowId: string, moveFocus: boolean) => void;
  onCreate: (moveFocus: boolean) => void;
  onMinimize: (windowId: string) => void;
  onClose: (windowId: string) => void;
}) {
  const appearance = useAppearance();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hovering = useRef(false);
  const quietFocus = useRef(false);
  const closeTimer = useRef<number | null>(null);

  const cancelClose = () => {
    if (closeTimer.current === null) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      if (rootRef.current?.contains(document.activeElement) !== true) return;
      // 焦点在列表里时还给按钮。还给它这一下别又把列表开起来（下面 `onFocus`）。
      quietFocus.current = true;
      buttonRef.current?.focus();
      quietFocus.current = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target) === true) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      data-float-launcher=""
      style={{
        left: appearance.leftWidth + LAUNCHER_MARGIN,
        bottom: `calc(var(--collab-dock-space, 0px) + ${LAUNCHER_MARGIN}px)`,
      }}
      className="fixed z-30"
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        hovering.current = true;
        cancelClose();
        setOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        hovering.current = false;
        cancelClose();
        closeTimer.current = window.setTimeout(() => {
          closeTimer.current = null;
          setOpen(false);
        }, LIST_CLOSE_DELAY);
      }}
      onFocus={() => {
        if (quietFocus.current) return;
        cancelClose();
        setOpen(true);
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && rootRef.current?.contains(event.relatedTarget) === true) return;
        if (!hovering.current) setOpen(false);
      }}
      onMouseDown={keepFocus}
    >
      <button
        ref={buttonRef}
        type="button"
        data-float-launcher-button=""
        aria-label="浮窗"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          cancelClose();
          setOpen((was) => !was);
        }}
        // 那一身皮和底部协作栏收起后那颗是同一份（`ACTION_FAB_CLASS`）。
        className={ACTION_FAB_CLASS}
      >
        <Glyph name="floatWindow" />
      </button>
      {/* 列表在按钮**后面**（DOM 里）：键盘从按钮按 Tab 下去就进列表，画出来它照样在按钮上方（`bottom-full`）。 */}
      {open && (
        <div className="absolute bottom-full left-0 pb-2">
          <div
            id={listId}
            role="group"
            aria-label="浮窗列表"
            data-float-list=""
            className="w-[264px] rounded-xl border border-[#dbd0c2] bg-white p-1.5 text-[13px] text-[#4d4742] shadow-[0_10px_28px_rgba(73,58,43,0.18)]"
          >
            {windows.map((win) => {
              const title = activeTabOf(win).title;
              return (
                <div
                  key={win.id}
                  data-float-row={win.id}
                  data-minimized={win.minimized ? "" : undefined}
                  className="flex items-center gap-0.5 rounded-lg hover:bg-[#f5f1eb]"
                >
                  <button
                    type="button"
                    data-float-row-main=""
                    onClick={(event) => {
                      setOpen(false);
                      // 键盘按的（`detail` 是 0）把焦点交给那个窗口；鼠标点的不挪焦点，作者回正文接着打字。
                      onReveal(win.id, event.detail === 0);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-2 pl-2.5 text-left"
                  >
                    <span data-float-row-count="" className="shrink-0 tabular-nums text-[#a0958a]">
                      ({win.tabs.length})
                    </span>
                    <span
                      data-float-row-title=""
                      className={`truncate ${win.minimized ? "text-[#a0958a]" : "text-[#38332e]"}`}
                    >
                      {title}
                    </span>
                    {win.minimized && <span className="sr-only">（已最小化）</span>}
                  </button>
                  {win.minimized ? (
                    <RowButton label="放大" glyph="restore" onClick={() => onReveal(win.id, false)} />
                  ) : (
                    <RowButton label="最小化" glyph="minimize" onClick={() => onMinimize(win.id)} />
                  )}
                  <RowButton label="关闭" glyph="close" onClick={() => onClose(win.id)} />
                </div>
              );
            })}
            <button
              type="button"
              data-float-new=""
              onClick={(event) => {
                setOpen(false);
                onCreate(event.detail === 0);
              }}
              className={`flex w-full items-center gap-2 rounded-lg border border-dashed border-[#d8cfc4] px-2.5 py-2 text-left text-[#8d8277] transition-colors hover:border-[#c4b5a3] hover:bg-[#faf7f3] hover:text-[#5c554e] ${
                windows.length > 0 ? "mt-1" : ""
              }`}
            >
              <Glyph name="plus" className="text-[15px]" />
              新建窗口
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function RowButton({ label, glyph, onClick }: { label: string; glyph: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[15px] text-[#8d8277] hover:bg-[#ebe4da] hover:text-[#4d4742]"
    >
      <Glyph name={glyph} />
    </button>
  );
}
