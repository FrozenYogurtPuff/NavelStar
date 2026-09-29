import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

/**
 * 能拖的那几颗圆按钮**共用的一份拖法**：协作栏收起后那颗（`CollabDock` 的 `CollabFab`，作者 09-18：「可以四处拖动，点击后在原位置
 * 还原」）和浮窗那颗（`FloatWindows` 的 `FloatLauncher`，作者 09-29：「浮窗的action button也应该像协作的一样能随意拖动」）。
 * 两颗是同一件事，拖法只写这一处——各抄一份的话，改一颗另一颗不跟，两颗手感迟早不一样。
 *
 * - **拖和点分开**：按下之后挪动超过 `DRAG_THRESHOLD` 才算拖；拖过的那一下松手浏览器照样补发一次 `click`，吞掉它。**只吞指针
 *   那一次**：键盘 Enter / 空格触发的 `click` 的 `detail` 是 0，永远算点（拖完马上按键也不会被吞）。
 * - **拖不出窗口**：拖动中夹回可视区（`clampFab`）；窗口缩放后由调用处拿 `useViewportSize` 再夹一次。
 * - 按下时 `setPointerCapture`：拖快了指针离开按钮，移动照样送到它身上。
 */

/** 浮动按钮见方多大（`h-11 w-11`）。拖动时夹回窗口里要用。 */
export const FAB_SIZE = 44;
/** 按下之后挪动超过这么多像素才算拖；不到就是点（手抖一下不该把一次点击吞掉）。 */
export const DRAG_THRESHOLD = 4;

export type FabPosition = { readonly left: number; readonly top: number };

/** 按钮左上角夹回窗口里：拖不出去，窗口缩小了也夹回来。 */
export function clampFab(position: FabPosition, width: number, height: number): FabPosition {
  return {
    left: Math.min(Math.max(0, position.left), Math.max(0, width - FAB_SIZE)),
    top: Math.min(Math.max(0, position.top), Math.max(0, height - FAB_SIZE)),
  };
}

/** 窗口此刻多大，缩放时跟着变（按钮据此夹回可视区）。 */
export function useViewportSize(): { width: number; height: number } {
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return viewport;
}

export type FabDragHandlers = {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
};

/**
 * 把一颗按钮变成能拖的：交回去的那几个处理器原样挂在按钮上。
 *
 * - `origin`：按下那一刻按钮的左上角在哪（拖动从它起算）。
 * - `onMove`：拖到了哪（已经夹进窗口）。
 * - `onPress`：真的点了一下（没拖过，或者键盘按的）。
 */
export function useFabDrag({
  origin,
  onMove,
  onPress,
}: {
  origin: () => FabPosition;
  onMove: (next: FabPosition) => void;
  onPress: () => void;
}): FabDragHandlers {
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: FabPosition;
    moved: boolean;
  } | null>(null);
  /** 刚拖完：浏览器接着补发的那一次指针 `click` 不算点。 */
  const swallowClick = useRef(false);

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const held = drag.current;
    if (held === null || held.pointerId !== event.pointerId) return;
    drag.current = null;
    if (held.moved) swallowClick.current = true;
  };

  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      swallowClick.current = false;
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin: origin(),
        moved: false,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event) => {
      const held = drag.current;
      if (held === null || held.pointerId !== event.pointerId) return;
      const dx = event.clientX - held.startX;
      const dy = event.clientY - held.startY;
      if (!held.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      held.moved = true;
      onMove(clampFab({ left: held.origin.left + dx, top: held.origin.top + dy }, window.innerWidth, window.innerHeight));
    },
    onPointerUp: endDrag,
    onPointerCancel: (event) => {
      endDrag(event);
      swallowClick.current = false;
    },
    onClick: (event) => {
      if (swallowClick.current) {
        swallowClick.current = false;
        if (event.detail !== 0) return;
      }
      onPress();
    },
  };
}
