import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  effectiveRightWidth,
  fitWidths,
  groupWidth,
  getAppearance,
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
          ? "inset-0 group-hover/boundary:after:bg-[#b87819]"
          : `inset-y-0 z-20 w-[9px] ${side === "left" ? "-right-1" : "-left-1"}`
      } after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition hover:after:bg-[#b87819] focus-visible:after:bg-[#b87819] focus-visible:outline-none`}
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
/** 标签页两组中间那条线拖的是哪一组的哪一个宽（`tabs/tabModel.ts` 的 `fixedGroup`）。 */
export type GroupWidth = { side: "left" | "right"; width: "collab" | "page" };

function useWidthDrag(side: "left" | "right", { floor, threshold = 0, group }: { floor?: number; threshold?: number; group?: GroupWidth }) {
  /** 拖的是存着的哪一个宽：标签页里照 `group`（协作那一格 `rightWidth` / 右组那一页 `rightWidthSwapped`），没有标签页照换没换位置。 */
  const pageWidth = () => (group !== undefined ? group.width === "page" : getAppearance().panesSwapped);
  /** 往右拖是变宽：左栏那条；标签页里定宽的是左组（协作在左组）时也是。 */
  const grows = side === "left" || group?.side === "left";
  const range =
    side === "left"
      ? { min: railWidth(LEFT_RANGE.min, floor), max: LEFT_RANGE.max }
      : { min: RIGHT_RANGE.min, max: rightMaxWidth(window.innerWidth, getAppearance().leftWidth) };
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
        ? groupWidth(getAppearance(), group.width, window.innerWidth)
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
        leftWidth: fitWidths(wanted, effectiveRightWidth(held, window.innerWidth), window.innerWidth).left,
      });
      return;
    }
    const right = fitWidths(held.leftWidth, next, window.innerWidth).right;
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
        className="absolute left-1/2 top-1/2 grid h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer touch-none select-none place-items-center rounded-full bg-white text-[14px] text-[#8d8277] shadow-[0_2px_8px_rgba(73,58,43,0.16)] ring-1 ring-[#d8cfc4] transition-[opacity,color,box-shadow] hover:text-[#b87819] hover:ring-[#b87819] focus-visible:text-[#b87819] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b87819]"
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
export function TabSwapButton({ group, onSwap, className }: { group: GroupWidth; onSwap: () => void; className: string }) {
  const drag = useWidthDrag("right", { threshold: SWAP_DRAG_THRESHOLD, group });
  return (
    <button
      type="button"
      data-tab-swap=""
      aria-label="左右两栏互换"
      title="左右两栏互换（按住左右拖可调宽度）"
      {...drag.pointer}
      onClick={(event) => {
        if (drag.clickEndsDrag(event)) return;
        onSwap();
      }}
      // 光标写在行内：类名压不过 `index.css` 的 `button { cursor: pointer }`。
      style={{ cursor: drag.live ? "col-resize" : undefined }}
      className={`${className} touch-none select-none`}
    >
      <Glyph name="swap" />
    </button>
  );
}

/**
 * 协作那一格上下两半之间那条**可以按住拖**的分割线（作者 2026-09-26：「这个上半部分和下半部分的栏之间的分割线，也变成可以上下拖拽
 * 调整高度的」）。上半是上下文卡 + live mode 面板，下半是对话。
 *
 * **手感照左右那两条**（`ResizeHandle`）：9px 的透明热区骑在那条 1px 的线上，指上去才显出同一种琥珀色的线；拖动时 `<body>` 上写
 * `user-select: none` 和光标；捕获指针；键盘 ↑↓（Shift 走大步）。只是方向横过来、光标换成 `row-resize`。
 *
 * 拖的是**上半的高度上限**（`appearance.collabSplit`，按这一格的比例存）：往下拖上半能长高、对话变矮，往上拖反之。两头停住的地方：
 *
 * - 上半至少露出两张卡的抬头——再矮就连「这里有东西、点开能看」都读不出来了：
 *   - live mode 面板在（设置里开着）时：它排在最上面（作者 2026-09-26：「右侧上栏中 live mode 放在上面，上下文 放在 下面」），下限是
 *     **量出来的**：上下文卡「上下文 · N 项」那一行的下沿（再多 4px 露出它的边）。面板摊开着，那一截就排在两行抬头中间，下限跟着它
 *     高——作者要拖得更矮，先把面板收起来（真浏览器量的：面板收着时是 95px，摊开着、不在预览时 144px，预览中 226px 起，队列越长越高）。
 *     ~~定死 96px~~：只在面板收着时两行都露着，面板默认是摊开的，那时 96px 里上下文那一行整个看不见（截图里看到的）。
 *     量不到（没排版）时退回 `COLLAB_SPLIT_MIN_TOP_WITH_LIVE`（两张都收着时的那个数）。
 *   - 面板不在时 `COLLAB_SPLIT_MIN_TOP`：上下文卡那一行抬头整行露着。~~只有这一档~~（上下文卡原来在最上面）。
 * - 对话至少 `COLLAB_SPLIT_MIN_BOTTOM`：一张提议卡（抬头、两行预览、一排按钮）整张放得下——对话那一片再矮，作者在里面什么都做不了。
 *
 * 上半的内容比拖出来的高度矮时（卡折着、面板收着），**线停在内容底下**，不往下拖出一片空白：这一格量的是上限（`max-height`），内容
 * 多高它就多高。上限照拖的存下：作者之后展开卡、面板里多了几条，上半就长到他拖的那个位置为止——他拖的就是「最多给上面这么多」。
 *
 * 双击：回到默认（最多一半，`collabSplit = null`）。
 */
export const COLLAB_SPLIT_MIN_TOP = 52;
export const COLLAB_SPLIT_MIN_TOP_WITH_LIVE = 95;
export const COLLAB_SPLIT_MIN_BOTTOM = 220;

export function CollabSplitHandle({
  view,
  dock,
}: {
  /** 协作那一格正在说的那一条（`data-collab-view="live"`）：比例按它的高度算，`max-height` 的百分比也是对它。 */
  view: RefObject<HTMLElement | null>;
  /** 上半那一格（`data-context-dock`）。 */
  dock: RefObject<HTMLElement | null>;
}) {
  const dragging = useRef<{ startY: number; startHeight: number } | null>(null);
  useEffect(() => () => releaseBody(), []);

  /** 此刻量到的：这一格多高、上半从哪儿起、上半现在多高。量不到（没挂上、藏着）是 `null`。 */
  const measure = () => {
    const outer = view.current?.getBoundingClientRect();
    const inner = dock.current?.getBoundingClientRect();
    if (outer === undefined || inner === undefined || outer.height <= 0) return null;
    return { viewHeight: outer.height, top: inner.top - outer.top, height: inner.height };
  };

  /**
   * 上半的下限（见上面）：面板在就是上下文卡抬头那一行的下沿（这一格滚到顶时量），不在就是 `COLLAB_SPLIT_MIN_TOP`。
   */
  const minTop = () => {
    const box = dock.current;
    if (box === null || box.querySelector("[data-live-panel]") === null) return COLLAB_SPLIT_MIN_TOP;
    /*
      上下文卡作者 11-14（单子 order-collab-layout-abcf · B） 起默认收成输入框上面那一排标签、摊开才画：不在时上半只有面板那一张，露它那一行抬头就够（同面板不在时那一档）。
      卡抬头那一行 ~~`[data-next-round] > button`（整行是一颗开关）~~ 现在是一行字 + 收起那一颗，认 `data-next-round-head`。
    */
    if (box.querySelector("[data-next-round]") === null) return COLLAB_SPLIT_MIN_TOP;
    const head = box.querySelector<HTMLElement>("[data-next-round] > [data-next-round-head]");
    if (head === null) return COLLAB_SPLIT_MIN_TOP_WITH_LIVE;
    const bottom = head.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop;
    return bottom > 0 ? Math.max(COLLAB_SPLIT_MIN_TOP_WITH_LIVE, Math.ceil(bottom) + 4) : COLLAB_SPLIT_MIN_TOP_WITH_LIVE;
  };

  /** 把上半的上限设成 `height`（px），夹在两头之间，按比例存进程序设置。 */
  const apply = (height: number) => {
    const now = measure();
    if (now === null) return;
    const min = minTop();
    const max = Math.max(min, now.viewHeight - now.top - COLLAB_SPLIT_MIN_BOTTOM);
    const clamped = Math.min(Math.max(height, min), max);
    setAppearance({ collabSplit: Math.round((clamped / now.viewHeight) * 10000) / 10000 });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const now = measure();
    if (now === null) return;
    event.preventDefault();
    dragging.current = { startY: event.clientY, startHeight: now.height };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    holdBody("row-resize");
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = dragging.current;
    if (held === null) return;
    apply(held.startHeight + (event.clientY - held.startY));
  };

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId) === true) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    releaseBody();
  };

  const split = getAppearance().collabSplit;
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="调整上下文与对话的分界"
      aria-valuenow={Math.round((split ?? 0.5) * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      data-collab-split-handle=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={() => setAppearance({ collabSplit: null })}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16;
        const now = measure();
        if (now === null) return;
        if (event.key === "ArrowUp") {
          event.preventDefault();
          apply(now.height - step);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          apply(now.height + step);
        }
      }}
      className="absolute inset-x-0 -top-1 z-20 h-[9px] cursor-row-resize select-none touch-none after:absolute after:inset-x-0 after:top-1/2 after:h-px after:-translate-y-1/2 after:bg-transparent after:transition hover:after:bg-[#b87819] focus-visible:after:bg-[#b87819] focus-visible:outline-none"
    />
  );
}

/** 拖动时 `<body>` 上的那两笔。几处共用（这里三条、故事线那一块的两条，`outline/StorySplit.tsx`），免得一处写了一处忘了。 */
export function holdBody(cursor: "col-resize" | "row-resize" = "col-resize"): void {
  document.body.style.userSelect = "none";
  document.body.style.cursor = cursor;
}

export function releaseBody(): void {
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
}
