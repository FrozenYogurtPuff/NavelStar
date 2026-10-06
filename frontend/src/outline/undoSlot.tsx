import { createContext, useContext, useState, type ReactNode } from "react";
import { EMPTY_UNDO, type UndoState } from "./undo";

type Held = { bookKey: string; state: UndoState };

type UndoSlot = { state: UndoState; set: (next: UndoState) => void };

const UndoContext = createContext<{ held: Held | null; setHeld: (next: Held) => void } | null>(null);

/**
 * 大纲的撤回那一叠挂在整页外面（`App.tsx` 的 `Shell`）：换到创作页再回来，故事计划页卸了又挂，⌘Z 照样撤得动刚才那几步。
 * 换了一本书就是空的——上一本书的那几步说的是别的书里的节点。同一本书被整本换过（历史还原、导入之后重读）也一样：调用方把「换过
 * 几次」拼进键里（`OutlineWorkbench`）。
 */
export function OutlineUndoProvider({ children }: { children: ReactNode }) {
  const [held, setHeld] = useState<Held | null>(null);
  return <UndoContext.Provider value={{ held, setHeld }}>{children}</UndoContext.Provider>;
}

/** 外面挂了 `OutlineUndoProvider` 就用那一份，没挂（单测直接渲染大纲）就用组件自己的一份。 */
export function useUndoSlot(bookKey: string): UndoSlot {
  const shared = useContext(UndoContext);
  const [local, setLocal] = useState<Held | null>(null);
  const held = shared?.held ?? local;
  const setHeld = shared?.setHeld ?? setLocal;
  return {
    state: held !== null && held.bookKey === bookKey ? held.state : EMPTY_UNDO,
    set: (state) => setHeld({ bookKey, state }),
  };
}
