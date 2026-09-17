import { createContext, useContext, useMemo } from "react";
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
 * 值是 `HTMLElement | null`，`null` 就是「这一页没有这么个位置」。
 *
 * ~~**B8-3 起还有第二种挂点**：故事计划页和世界观页没有正文那一列，协作那一格（`CollabPane`）在自己最底下留一个~~——
 * LB（作者 2026-09-17「在所有页面，都应该有底部协作栏」、09-18「协作栏在低端居中且float」）起三页的输入框都在同一条底栏里。
 * 那个挂点**照旧留着**，只当后备：单独挂协作那一格（没有外面给的挂点）时输入框画在它最底下，不浮（`floating` 为 `false`）。
 *
 * **LB 起挂点是一个常驻的节点**（`variants/CollabDock.tsx`）：协作那一格只挂一份、换页不卸，输入框 portal 的容器
 * 也就不能跟着页面换——`createPortal` 的容器一换，React 会把里面那一整棵卸掉重挂。所以容器始终是同一个节点，挂在三页
 * 外面那一条底栏里，换页时它一动不动。
 */
type Slot = {
  readonly element: HTMLElement | null;
  /** 浮成那颗白胶囊（三页底部那一个），还是侧栏最底下那个白盒子（后备那一个）。 */
  readonly floating: boolean;
  /**
   * 引用条点得回正文不——点它是「正文滚到那一处」（`onQuoteReveal`）。**只有创作页有正文可滚**，另两页浮着但点不回去，
   * 引用条画成一行字。~~从前和 `floating` 是一个布尔~~：那时只有正文底下那一个浮着，浮着就等于有正文；LB 起三页都
   * 浮，两件事得分开说。
   */
  readonly revealsQuote: boolean;
  /** 「收起」那颗按钮按下去做什么（LB，作者 2026-09-17）；`null` 是这个位置不收起（后备那一个）。 */
  readonly onCollapse: (() => void) | null;
};

const ComposerSlotContext = createContext<Slot>({
  element: null,
  floating: true,
  revealsQuote: true,
  onCollapse: null,
});

/**
 * 把挂点交给底下的 `CollabThread`。
 *
 * 挂点必须用 `useState<HTMLElement | null>` + callback ref 拿，**不能用 `useRef`**：
 * portal 要在渲染时就读到那个节点，而 `useRef` 是在这一遍渲染之后才填上的，第一遍
 * 读到的永远是 `null`，输入框会先在侧边栏里闪一下再跳过去。`useState` 那一支填上
 * 就重渲染一次，第二遍就是对的。
 *
 * `floating`：缺省 `true`（主内容区底下那一个）。协作那一格底下那一个给 `false`。
 * `revealsQuote`：缺省跟着 `floating`——不给的调用方（协作那一格的后备挂点）意思没变。
 */
export function ComposerSlotProvider({
  slot,
  floating = true,
  revealsQuote = floating,
  onCollapse = null,
  children,
}: {
  slot: HTMLElement | null;
  floating?: boolean;
  revealsQuote?: boolean;
  onCollapse?: (() => void) | null;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ element: slot, floating, revealsQuote, onCollapse }),
    [slot, floating, revealsQuote, onCollapse],
  );
  return <ComposerSlotContext.Provider value={value}>{children}</ComposerSlotContext.Provider>;
}

/** 这一页给协作输入框留的位置；`null` 表示没有，照旧画在原地。 */
export function useComposerSlot(): HTMLElement | null {
  return useContext(ComposerSlotContext).element;
}

/** 那个位置是不是浮着的那一种。没有挂点时无意义。 */
export function useComposerSlotFloating(): boolean {
  return useContext(ComposerSlotContext).floating;
}

/** 引用条点得回正文不（只有创作页）。没有挂点时无意义。 */
export function useComposerSlotRevealsQuote(): boolean {
  return useContext(ComposerSlotContext).revealsQuote;
}

/** 「收起」按下去做什么；`null` 是这个位置不给收起。 */
export function useComposerSlotCollapse(): (() => void) | null {
  return useContext(ComposerSlotContext).onCollapse;
}
