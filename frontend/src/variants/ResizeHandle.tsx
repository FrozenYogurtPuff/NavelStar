import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import {
  fitWidths,
  getAppearance,
  setAppearance,
  LEFT_RANGE,
  RIGHT_RANGE,
} from "../appearance";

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
 */
export function ResizeHandle({ side }: { side: "left" | "right" }) {
  const range = side === "left" ? LEFT_RANGE : RIGHT_RANGE;
  const dragging = useRef<{ startX: number; startWidth: number } | null>(null);

  // 拖到一半组件被卸掉（换页、换书）时，`<body>` 上那两笔要撤干净——留着的话整个应用
  // 从此选不中字，而且没有任何东西说得出为什么。
  useEffect(() => () => releaseBody(), []);

  const widthNow = () =>
    side === "left" ? getAppearance().leftWidth : getAppearance().rightWidth;

  const apply = (next: number) => {
    const held = getAppearance();
    const fitted =
      side === "left"
        ? fitWidths(next, held.rightWidth, window.innerWidth)
        : fitWidths(held.leftWidth, next, window.innerWidth);
    setAppearance({ leftWidth: fitted.left, rightWidth: fitted.right });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 只认主键。右键拖动会在按下的那一刻就弹出菜单，然后留下一个永远收不到
    // `pointerup` 的拖动状态。
    if (event.button !== 0) return;
    event.preventDefault();
    dragging.current = { startX: event.clientX, startWidth: widthNow() };
    event.currentTarget.setPointerCapture(event.pointerId);
    holdBody();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = dragging.current;
    if (held === null) return;
    const moved = event.clientX - held.startX;
    // 左栏往右拖是变宽，右栏往右拖是变窄——两边的符号相反。
    apply(held.startWidth + (side === "left" ? moved : -moved));
  };

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    releaseBody();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "调整左侧栏宽度" : "调整右侧栏宽度"}
      aria-valuenow={widthNow()}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      tabIndex={0}
      data-resize-handle={side}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          apply(widthNow() + (side === "left" ? -step : step));
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          apply(widthNow() + (side === "left" ? step : -step));
        }
      }}
      className={`absolute inset-y-0 z-20 w-[9px] cursor-col-resize select-none touch-none ${
        side === "left" ? "-right-1" : "-left-1"
      } after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition hover:after:bg-[#b87819] focus-visible:after:bg-[#b87819] focus-visible:outline-none`}
    />
  );
}

/** 拖动时 `<body>` 上的那两笔。两处共用，免得一处写了一处忘了。 */
function holdBody(): void {
  document.body.style.userSelect = "none";
  document.body.style.cursor = "col-resize";
}

function releaseBody(): void {
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
}
