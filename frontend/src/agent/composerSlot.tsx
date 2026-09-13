import { createContext, useContext } from "react";
import type { ReactNode } from "react";

/**
 * 「这一页的正文底下留了一个位置给协作输入框」。
 *
 * 作者 2026-09-10 实测：「把这个改成在正文底栏浮动吧，就像 codex 那样」。输入框原
 * 来长在右侧栏「协作」那一段的身体里，要搬到正文那一列的下沿去浮着——可它周围那
 * 一整套（runtime、这一轮的上下文清单、发送之前 flush 待写入、失败分流）全在
 * `CollabThread` 里，而 `CollabThread` 挂在侧边栏那一段上。
 *
 * **搬的是画到哪里，不是搬组件。** 所以这里只递一个 DOM 节点：正文那一列在自己
 * 底下留一个挂点，把它放进这个 context；`CollabThread` 拿到就 `createPortal` 过去，
 * 拿不到就照旧画在原地。`send`、`running`、清空、失败提示全在原来那棵 React 树上
 * 一个字没动——portal 换的只是 DOM 位置，React 的父子关系和 context 照旧穿过去。
 *
 * 被明确否掉的两条路（作者的派工里点名不许）：
 *
 * - ~~把 `CollabThread` 拆成两半，一半留侧边栏、一半挂正文底下~~ ——那样
 *   runtime、messages、`running` 得在两半之间对上，一个中间态没同步好就是「按钮
 *   灰着但话发出去了」这一类。
 * - ~~把 assistant runtime 提到上层~~ ——它今天挂在脉络上（`threadId` 变就换一
 *   条），提上去等于把「这条脉络是哪一条」也一起提上去。
 *
 * 值是 `HTMLElement | null`，`null` 就是「这一页没有这么个位置」。故事计划页和世界
 * 观页根本不提供它（那两页没有正文那一列），于是它们上头的输入框照旧留在侧边栏
 * 里——不是加了一条判断，是没人给挂点。
 */
const ComposerSlotContext = createContext<HTMLElement | null>(null);

/**
 * 把挂点交给底下的 `CollabThread`。
 *
 * 挂点必须用 `useState<HTMLElement | null>` + callback ref 拿，**不能用 `useRef`**：
 * portal 要在渲染时就读到那个节点，而 `useRef` 是在这一遍渲染之后才填上的，第一遍
 * 读到的永远是 `null`，输入框会先在侧边栏里闪一下再跳过去。`useState` 那一支填上
 * 就重渲染一次，第二遍就是对的。
 */
export function ComposerSlotProvider({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: ReactNode;
}) {
  return (
    <ComposerSlotContext.Provider value={slot}>
      {children}
    </ComposerSlotContext.Provider>
  );
}

/** 这一页给协作输入框留的位置；`null` 表示没有，照旧画在原地。 */
export function useComposerSlot(): HTMLElement | null {
  return useContext(ComposerSlotContext);
}
