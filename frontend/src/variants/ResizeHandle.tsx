import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  effectiveRightWidth,
  fitGroupWidth,
  fitWidths,
  groupWidth,
  getAppearance,
  pairedRange,
  railInRow,
  railWidth,
  rightMaxWidth,
  setAppearance,
  useAppearance,
  LEFT_RANGE,
  RIGHT_RANGE,
} from "../appearance";
import { Glyph } from "../ui";

/**
 * 侧栏和正文之间那条**可以按住拖**的分割线（作者 2026-09-20：「左侧栏右侧栏应当在与正文
 * 部分的分割线上能够拖动，分别能够调整左侧栏、右侧栏的显示宽度」）。
 *
 * ## 它长在分割线上，不是分割线旁边
 *
 * 画出来只有 1px 的那条边**抓不住**——鼠标要对准一个像素。所以这里是一条 9px 宽的透明
 * 热区，骑在那条边上（`-right-1` / `-left-1` 各探出去一点），指上去才显出一条高亮。
 * 作者看到的还是那条 1px 的线，手感却有 9px。
 *
 * ## 拖动时的两件小事，缺一件就很难受
 *
 * - **不要选中文字**：拖过正文时浏览器默认会一路把字刷蓝。按下就在 `<body>` 上写
 *   `user-select: none`，松手撤掉。~~只在热区上写 `select-none`~~ 不够：鼠标早就离开
 *   热区了，选区是在它经过的那些元素上产生的。
 * - **鼠标形状**：同样写在 `<body>` 上。只写在热区上的话，拖到正文上方时光标会变回
 *   文字光标，看着像「已经松手了」。
 *
 * 用 `setPointerCapture`：拖出窗口、拖到 iframe 上、拖得比渲染还快，事件都还在这一个
 * 元素上。不捕获的话鼠标一旦离开热区就收不到 `pointermove`，宽度卡在半路。
 *
 * ## 键盘也够得着
 *
 * `role="separator"` + `tabIndex=0` + 左右方向键（按住 Shift 走大步）。一条只能用鼠标
 * 拖的分割线，对只用键盘的人等于这个功能不存在。
 *
 * 按住拖的那一套在 `useWidthDrag`：右边那条线中间那颗交换按钮按住也拖这条线（作者 2026-10-20，`CollabBoundary`），两处走的是那一份。
 */
export function ResizeHandle({
  side,
  fill = false,
  floor,
  controls,
  group,
}: {
  side: "left" | "right";
  /** 标签页两组中间那条线（`tabs/TabsWorkbench.tsx`）：定宽的是哪一组、哪一个宽（`fixedGroup`）。不传照旧（右栏那条，换没换位置各拖各的宽）。 */
  group?: GroupWidth;
  /**
   * 填满外面那一格，不自己骑在边上：右边那条外面套着 `CollabBoundary`（线上多一颗交换按钮），骑在哪条边由那一层定。
   * 不传就照旧自己骑在边上（左栏那条）。
   */
  fill?: boolean;
  /**
   * 左栏那条：这一页的左栏最窄画多宽（`railWidth`，`LeftRail` 递进来）。从画出来的那个宽起拖，拖不到比它窄——夹在它上面没动的那一下
   * 不写，存的那个共用宽度不改（别的页照旧是作者拖的那个宽）。不传是 `LEFT_RANGE.min`。
   */
  floor?: number;
  /**
   * 左栏那条：它拖的是哪一栏（那一栏的 `id`，`aria-controls`）。10-12 起这条边不一定在那一栏里面（`LeftRail` 把它挂到糊外面那一层，
   * 见那个文件头），读屏、测试靠这一项认它管谁。
   */
  controls?: string;
}) {
  const drag = useWidthDrag(side, { floor, group });
  const { range, widthNow, apply, grows } = drag;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "调整左侧栏宽度" : "调整右侧栏宽度"}
      aria-valuenow={widthNow()}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-controls={controls}
      tabIndex={0}
      data-resize-handle={side}
      {...drag.pointer}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          apply(widthNow() + (grows ? -step : step));
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          apply(widthNow() + (grows ? step : -step));
        }
      }}
      className={`absolute cursor-col-resize select-none touch-none ${
        fill
          ? "inset-0 group-hover/boundary:after:bg-(color:--c-b87819)"
          : `inset-y-0 z-20 w-[9px] ${side === "left" ? "-right-1" : "-left-1"}`
      } after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition hover:after:bg-(color:--c-b87819) focus-visible:after:bg-(color:--c-b87819) focus-visible:outline-none`}
    />
  );
}

/**
 * 交换按钮上按下以后挪过多远（px，横竖合起来的直线距离）才算拖（CONTROL 10-20 定）。没挪过就松手是点击、照旧交换。
 */
export const SWAP_DRAG_THRESHOLD = 4;

/**
 * 按住左右拖一格宽度的那一套：**只有这一份**。侧栏的线（`ResizeHandle`）和协作栏那条线中间的交换按钮（`CollabBoundary`，作者 2026-10-20：
 * 「你应该改成按住按钮也能拖动」）都走它，别各抄一份——抄了，两处的上下限、换没换拖哪个宽度、松手收尾迟早对不上。
 *
 * - `threshold`：按下以后挪过多远（横竖合起来的直线距离，`> threshold`）才算拖。线上是 0：一按下就是拖、`<body>` 当场写上那两笔。
 *   交换按钮上是 `SWAP_DRAG_THRESHOLD`：没挪过就松手是点击。算拖之前宽度不动、`<body>` 不动；一旦算拖，宽度从按下那一点起算（不吃掉
 *   门槛那几个像素，线照旧在指针底下）。
 * - 一旦算拖，**松手带出来的那一下 click 不算**（`clickEndsDrag`）。只问鼠标那一下（`detail` 不为 0）：拖完要是没跟着 click（松在别处、
 *   `pointercancel`），记号留到下一次按下才清，键盘回车 / 空格那一下（`detail` 为 0）不能被它吞掉。
 * - `live`：此刻在不在拖（算拖之后、松手之前）。交换按钮拿它把自己的光标换成 `col-resize`。
 */
/**
 * 标签页两组中间那条线拖的是哪一组的哪一个宽（`tabs/tabModel.ts` 的 `fixedGroup`）。`pairSpace`：两组放同一种（`pairedGroups`）时两组合起来多宽，按两组同一套
 * 上下限拖（`appearance.ts` 的 `pairedRange`）；不传或 0 照旧按右栏那一套。
 */
export type GroupWidth = { side: "left" | "right"; width: "collab" | "page"; pairSpace?: number };

function useWidthDrag(side: "left" | "right", { floor, threshold = 0, group }: { floor?: number; threshold?: number; group?: GroupWidth }) {
  /** 拖的是存着的哪一个宽：标签页里照 `group`（协作那一格 `rightWidth` / 右组那一页 `rightWidthSwapped`），没有标签页照换没换位置。 */
  const pageWidth = () => (group !== undefined ? group.width === "page" : getAppearance().panesSwapped);
  /** 往右拖是变宽：左栏那条；标签页里定宽的是左组（协作在左组）时也是。 */
  const grows = side === "left" || group?.side === "left";
  const pairSpace = group?.pairSpace ?? 0;
  const range =
    side === "left"
      ? { min: railWidth(LEFT_RANGE.min, floor), max: LEFT_RANGE.max }
      : pairSpace > 0
        ? pairedRange(pairSpace, window.innerWidth, getAppearance().leftWidth, railInRow(getAppearance().railPosition))
        : { min: RIGHT_RANGE.min, max: rightMaxWidth(window.innerWidth, getAppearance().leftWidth, railInRow(getAppearance().railPosition)) };
  const dragging = useRef<{ startX: number; startY: number; startWidth: number; live: boolean } | null>(null);
  /** 这一次按下有没有算成拖。按下时清，算拖时置上；`clickEndsDrag` 读完就清。 */
  const dragged = useRef(false);
  const [live, setLive] = useState(false);

  // 拖到一半组件被卸掉（换页、换书）时，`<body>` 上那两笔要撤干净——留着的话整个应用
  // 从此选不中字，而且没有任何东西说得出为什么。
  useEffect(() => () => releaseBody(), []);

  /**
   * 屏幕上此刻这一格多宽。右栏读按窗口夹过的那个数（`effectiveRightWidth`）：窗口变窄过的话，从看得见的宽度起拖，不跳。左栏同理读这一页
   * 画出来的那个宽（夹过这一页的最窄，`railWidth`）。
   */
  const widthNow = () =>
    side === "left"
      ? railWidth(getAppearance().leftWidth, floor)
      : group !== undefined
        ? groupWidth(getAppearance(), group.width, window.innerWidth, pairSpace)
        : effectiveRightWidth(getAppearance(), window.innerWidth);

  /*
    只写拖的那一边（`fitWidths` 夹过）。~~两边一起写~~：从前拖左栏可能把右栏一起推窄（「正文那 520px」要两边一起让），推完的数也存下来；
    2026-10-01 起中间那一格不再挡拖动（挤小了盖模糊，`centerSqueeze.ts`），右栏只在「窗口减左栏」装不下时让——那是画的时候按窗口夹
    （`effectiveRightWidth`），不改存下的数：左栏拖回去，右栏回到作者拖的那个宽度。
  */
  const apply = (next: number) => {
    const held = getAppearance();
    if (side === "left") {
      const wanted = Math.max(next, range.min);
      // 这一页夹在它自己的最窄上、屏幕上没动：不写（存的若比它窄，那是别的页上拖的，留着）。
      if (wanted === widthNow()) return;
      setAppearance({
        leftWidth: fitWidths(wanted, effectiveRightWidth(held, window.innerWidth), window.innerWidth, railInRow(held.railPosition)).left,
      });
      return;
    }
    // 两组放同一种时按两组同一套上下限夹（`fitGroupWidth`），存下的就是画得出来的那个数，互换写过去也一样。
    const right = group !== undefined ? fitGroupWidth(held, next, window.innerWidth, pairSpace) : fitWidths(held.leftWidth, next, window.innerWidth, railInRow(held.railPosition)).right;
    // 换没换各记各的（`appearance.ts` 的 `rightWidthSwapped`）：换过时右边那一格放的是正文 / 计划 / 世界观，拖的是它那一个宽度。标签页里照 `group`。
    setAppearance(pageWidth() ? { rightWidthSwapped: right } : { rightWidth: right });
  };

  /** 从这一下起算拖：`<body>` 写上那两笔。 */
  const goLive = (held: { live: boolean }) => {
    held.live = true;
    dragged.current = true;
    setLive(true);
    holdBody();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    // 只认主键。右键拖动会在按下的那一刻就弹出菜单，然后留下一个永远收不到
    // `pointerup` 的拖动状态。
    if (event.button !== 0) return;
    event.preventDefault();
    dragged.current = false;
    const held = { startX: event.clientX, startY: event.clientY, startWidth: widthNow(), live: false };
    dragging.current = held;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (threshold === 0) goLive(held);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const held = dragging.current;
    if (held === null) return;
    const moved = event.clientX - held.startX;
    if (!held.live) {
      if (Math.hypot(moved, event.clientY - held.startY) <= threshold) return;
      goLive(held);
    }
    // 左栏往右拖是变宽，右栏往右拖是变窄——两边的符号相反。标签页里协作在左组时，那一格往右拖变宽（`grows`）。
    apply(held.startWidth + (grows ? moved : -moved));
  };

  const stop = (event: ReactPointerEvent<HTMLElement>) => {
    const held = dragging.current;
    if (held === null) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!held.live) return;
    setLive(false);
    releaseBody();
  };

  /** 这一下 click 是不是拖完松手带出来的（是的话调用方别把它当点击）。读一次就清。 */
  const clickEndsDrag = (event: ReactMouseEvent) => {
    const yes = dragged.current && event.detail !== 0;
    dragged.current = false;
    return yes;
  };

  return {
    range,
    widthNow,
    apply,
    grows,
    live,
    clickEndsDrag,
    pointer: { onPointerDown, onPointerMove, onPointerUp: stop, onPointerCancel: stop },
  };
}

/**
 * 协作栏和中间那一块之间那条线：照旧按住拖（`ResizeHandle side="right"`），**线的竖向中间多一颗「交换」**（作者 2026-10-01：
 * 「移动到侧边协作栏与中心正文区域的边界线时，除了可以移动，中部再添加一个交换icon按钮，点击后侧边协作栏与中心区域交换位置……交换后
 * 移动到同样的边界线上点击交换按钮还能交换回去」）。换的是什么、宽度怎么跟着走，见 `paneSwap.ts`。
 *
 * - **骑在哪条边上**：没换时协作栏在右边，线是它的左边；换了协作栏在中间，线是它的右边。两种都是「右边那一格的左边」——拖它改的
 *   照旧是 `rightWidth`，往右拖照旧是变窄，符号不用翻。
 * - **换完线会挪**：换没换右边那一格各记一个宽度（`appearance.ts` 的 `rightWidthSwapped`，换过去默认窗口一半），所以一换，这条线
 *   就跳到新的位置。~~换完线还在原处~~（第一版两边共用 `rightWidth` 时是这样）。按钮跟着线走：鼠标还没动时它照旧亮着，鼠标一动
 *   离开了线就藏，指到新位置上再出、再点换回来（作者：「交换后移动到同样的边界线上点击交换按钮还能交换回去」）。键盘点的焦点一直在
 *   按钮上（同一个节点，没卸），再按一次就换回来。
 * - **按钮什么时候看得见**：指到线上（含按钮自己），或者键盘焦点落到线上 / 按钮上。**鼠标点出来的焦点不算**：按住线拖完、点完交换，
 *   焦点还留在线上或按钮上，算的话按钮会一直挂在那里，直到点别处。看不见时连指针也不吃（`pointer-events: none`）：一颗透明的按钮
 *   照样挡点击，会把正文那一列滚动条中间那一截挡成点不着。**一直在 DOM 里**（同底栏那颗「收起协作栏」的道理）：Tab、Shift+Tab
 *   两个方向都停得上去，停上去就现身。
 * - ~~**按在按钮上不起拖**：按钮和线是兄弟，不是线的子节点——按钮上的 `pointerdown` 走不到线的拖动处理上。~~ 作者 2026-10-20 改了：
 *   有人反馈「线拖不动」，对方指上去看到的就是这颗按钮，自然去拖它（「是对方理解有误，以为应该拖住按钮。你应该改成按住按钮也能拖动」）。
 *   现在**按住按钮左右拖 = 拖这条线**，和按在线上拖走同一段（`useWidthDrag`）：宽度跟手、`<body>` 上那两笔、捕获指针、换没换各拖各的
 *   那个宽度、上下限、右键 / `pointercancel` 的收尾都是那一份。按钮和线照旧是兄弟、不是线的子节点（`role="separator"` 的子节点在读屏器
 *   那边是「仅展示」，按钮会被吞掉），所以按钮自己挂那几个处理器，不靠冒泡到线上。
 * - **点一下照旧是交换**：按下以后挪过 `SWAP_DRAG_THRESHOLD`（4px，横竖合起来的直线距离）才算拖，没挪过就松手是点击。一旦算拖，松手
 *   带出来的那一下 click 不算、不交换——拖完鼠标多半还在按钮上（按钮跟着线走）。拖的时候按钮上的光标是 `col-resize`，写在行内：
 *   `index.css` 的 `button { cursor: pointer }` 不在层里，类名压不过它。
 * - **拖的时候按钮一直看得见**：指针捕获在按钮上，指针跑出去（夹在上下限上、线不跟了）也照样算指在按钮上，外面这一层收不到
 *   `pointerleave`。松手以后照旧：鼠标离开线就藏。
 * - **键盘**：线上 Tab 一下到按钮，回车 / 空格是原生按钮自己的点（照旧交换）；线上的左右方向键照旧。
 * - `aria-label` 说的是这一下会怎样：「把协作栏换到中间」/「把协作栏换回右边」。悬停的字（`title`）多一句「按住左右拖可调宽度」：
 *   看得见的人才拖，读屏念的还是按下去会怎样。
 */
/*
  ~~产品里协作栏和中间那一块之间的那条线~~：作者 11-15 批的标签页（单子 order-tabs 第 2、7 节）起协作是右组里的一个标签，互换是两组整组对换，换成两组中间
  那颗常驻的 `TabSwapButton`（~~指到线上才出~~）；标签页里 `UnifiedSidebar` 不画 column 那一种，这颗也就不挂了。只剩单挂 column 那一种的地方（测试）用到它。
*/
export function CollabBoundary() {
  const appearance = useAppearance();
  const swapped = appearance.panesSwapped;
  const [hovered, setHovered] = useState(false);
  const [keyFocus, setKeyFocus] = useState(false);
  /** 这一下焦点是不是按下鼠标带来的（`pointerdown` 在 `focus` 之前）。是的话不算「键盘焦点到它」。 */
  const pointing = useRef(false);
  const drag = useWidthDrag("right", { threshold: SWAP_DRAG_THRESHOLD });
  const shown = hovered || keyFocus;
  const label = swapped ? "把协作栏换回右边" : "把协作栏换到中间";

  return (
    <div
      data-collab-boundary=""
      className={`group/boundary absolute inset-y-0 z-20 w-[9px] ${swapped ? "-right-1" : "-left-1"}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDownCapture={() => {
        pointing.current = true;
      }}
      onPointerUpCapture={() => {
        pointing.current = false;
      }}
      onPointerCancelCapture={() => {
        pointing.current = false;
      }}
      onFocus={() => {
        if (!pointing.current) setKeyFocus(true);
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setKeyFocus(false);
      }}
    >
      <ResizeHandle side="right" fill />
      <button
        type="button"
        data-pane-swap=""
        aria-label={label}
        title={`${label}（按住左右拖可调宽度）`}
        {...drag.pointer}
        onClick={(event) => {
          if (drag.clickEndsDrag(event)) return;
          setAppearance({ panesSwapped: !swapped });
        }}
        // 看不看得见写在行内：jsdom 不跑样式表，「指上去才出」只有写在这里才问得到。光标同理，而且类名压不过 `index.css` 的 `button`。
        style={{
          opacity: shown ? 1 : 0,
          pointerEvents: shown ? "auto" : "none",
          cursor: drag.live ? "col-resize" : undefined,
        }}
        className="absolute left-1/2 top-1/2 grid h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer touch-none select-none place-items-center rounded-full bg-white text-[14px] text-(color:--c-8d8277) shadow-[0_2px_8px_var(--c-r73-58-43-0_16)] ring-1 ring-(color:--c-d8cfc4) transition-[opacity,color,box-shadow] hover:text-(color:--c-b87819) hover:ring-(color:--c-b87819) focus-visible:text-(color:--c-b87819) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)"
      >
        <Glyph name="swap" />
      </button>
    </div>
  );
}

/**
 * 标签页两组中间那颗「左右两栏互换」（作者 11-15 批，单子 order-tabs 第 2 节）：~~指到线上才出~~ 常驻在分隔线顶上；点一下两组整组对换（`onSwap`）。
 * **按住它左右拖 = 拖这条线**，同 `CollabBoundary` 那颗（作者 2026-10-20「你应该改成按住按钮也能拖动」，这一条没推翻）：挪过 `SWAP_DRAG_THRESHOLD`
 * 才算拖，算拖以后松手带出来的那一下 click 不换；拖的是定宽那一组的那个宽（`group`）。
 */
export function TabSwapButton({
  group,
  onSwap,
  onBeforeSwapPointer,
  keepFocusOnPointer = false,
  className,
}: {
  group: GroupWidth;
  onSwap: (info: { keyboard: boolean }) => void;
  /** 指针按下互换钮（失焦前）调用，用于在「交换区域时不修改布局宽度」模式下抢在 blur 之前记下原焦点与选区。 */
  onBeforeSwapPointer?: () => void;
  /** 为 true 时在鼠标主键 mousedown 阻止默认夺焦（不影响点击与键盘 Tab/Enter），避免点击互换钮先令编辑器失焦。 */
  keepFocusOnPointer?: boolean;
  className: string;
}) {
  const drag = useWidthDrag("right", { threshold: SWAP_DRAG_THRESHOLD, group });
  return (
    <button
      type="button"
      data-tab-swap=""
      aria-label="左右两栏互换"
      title="左右两栏互换（按住左右拖可调宽度）"
      {...drag.pointer}
      onPointerDown={(event) => {
        if (event.button === 0) onBeforeSwapPointer?.();
        drag.pointer.onPointerDown(event);
      }}
      onMouseDown={(event) => {
        if (event.button !== 0) return;
        onBeforeSwapPointer?.();
        if (keepFocusOnPointer) event.preventDefault();
      }}
      onClick={(event) => {
        if (drag.clickEndsDrag(event)) return;
        onSwap({ keyboard: event.detail === 0 });
      }}
      // 光标写在行内：类名压不过 `index.css` 的 `button { cursor: pointer }`。
      style={{ cursor: drag.live ? "col-resize" : undefined }}
      className={`${className} touch-none select-none`}
    >
      <Glyph name="swap" />
    </button>
  );
}

/*
  ~~`CollabSplitHandle`（协作那一格上下两半之间那条可以按住拖的分割线，作者 2026-09-26）、`COLLAB_SPLIT_MIN_TOP` / `COLLAB_SPLIT_MIN_TOP_WITH_LIVE` /
  `COLLAB_SPLIT_MIN_BOTTOM`~~——第二期（作者 11-15，单子 order-tabs 5.2「完全拿掉协作栏上半截的「提议列表」卡和「上下文」卡那两个容器」）：上半那一格没了，这条线跟着拆。
  存着的 `appearance.collabSplit` 留着不读（旧设置文件里有这一格，读回来照旧认得）。
*/

/** 拖动时 `<body>` 上的那两笔。几处共用（这里三条、故事线那一块的两条，`outline/StorySplit.tsx`），免得一处写了一处忘了。 */
export function holdBody(cursor: "col-resize" | "row-resize" = "col-resize"): void {
  document.body.style.userSelect = "none";
  document.body.style.cursor = cursor;
}

export function releaseBody(): void {
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
}
