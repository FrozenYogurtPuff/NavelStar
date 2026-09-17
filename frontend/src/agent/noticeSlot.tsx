import { createContext, useContext } from "react";
import type { ReactNode } from "react";

/**
 * 「协作这一格顶上留了一个位置给『对话暂时停用』那张告示」。
 *
 * CONTROL 2026-09-17 裁决（`09-14-collab-sidebar-d/prd.md` 第 179 行下面那一条）：开页停在目录（作者 2026-09-16「停在历史
 * 列表上，你自己点」）之后，告示跟着正在说的那一条一起被 `hidden` 藏住了——作者打开页面，看不到对话为什么用不了，
 * 目录那句「在下面写下想问的」还指着一片没有输入框的空白。所以告示提到这一格顶上，目录和对话两种视图都看得见，
 * 只挂这一处。
 *
 * **搬的是画到哪里，不是搬组件**，同 `composerSlot.tsx`：探模型、热刷新、「去设置里配」开的那个框全在
 * `CollabThread` 里一个字没动，它拿到挂点就 `createPortal` 过去，拿不到（单独挂这一格的那些测试）就照旧画在原地。
 */
const NoticeSlotContext = createContext<HTMLElement | null>(null);

/** 挂点照 `ComposerSlotProvider` 那样用 `useState` + callback ref 拿（`useRef` 第一遍读到的永远是 `null`）。 */
export function NoticeSlotProvider({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  return <NoticeSlotContext.Provider value={slot}>{children}</NoticeSlotContext.Provider>;
}

/** 这一格给停用告示留的位置；`null` 表示没有，照旧画在原地。 */
export function useNoticeSlot(): HTMLElement | null {
  return useContext(NoticeSlotContext);
}
