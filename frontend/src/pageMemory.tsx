import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

/**
 * 九页各记各的状态（作者 11-15 批，单子 order-history-settings-pages）。作者原话：「左侧边栏，每个按钮（除了会出modal的那几个……），剩下出主界面的会记录
 * 当前的页面状态，比如我在正文里是xx章，然后我点击历史按钮看本章历史跳转到历史界面，那么我点正文按钮回去仍然是之前的位置之前的状态……这几个页面状态都是
 * 保持的，而且目前只有一个实例」。
 *
 * **怎么保：提到会话外面这一份记忆里，页面照旧卸掉**（单子：「一直挂着藏起来 / 提到 session，fe 定，判据只看行为」）。~~一直挂着藏起来~~：会话 context
 * 每打一个字换一份值，挂着的八页每个字都要跟着扫一遍（正文打字那一段早先量过：被跳过的子树照样要扫），九页一起挂着打字会卡；藏起来的页里还挂着各自的
 * 全局键盘 / 滚动监听，得一处处加闸。卸掉就没有这两样，代价是要记的东西要点名：
 *
 * - `useRemembered(key, initial)`：同 `useState`，值另存在这本书的记忆里，卸了再挂读回来。选中的东西、展开 / 收起、筛选和排序、没提交的输入用它。
 * - 滚到哪：会滚的那一层带 `data-page-scroll="页:名字"`，这一份记忆在捕获阶段听整页的 `scroll`，每滚一下记下那一层此刻的 `scrollTop`；
 *   页挂上时 `useRestorePageScroll(页)` 照记下的摆回去（内容是读回来才长高的，摆不到就逐帧再摆，最多 `RESTORE_FRAMES` 帧）。~~卸载时量一次~~：
 *   卸载那一刻节点在不在文档里说不准，量到的可能是 0。
 *
 * 一本书一份（挂在 `Workbench` 外面，换书整份换掉）；刷新整页不记（单子：「刷新整页记不记得照现在的规矩，不新加」）。没挂这一层（单挂某个组件的测试）时
 * `useRemembered` 退回普通的 `useState`、滚动不记不摆。
 */
export type PageMemory = {
  readonly values: Map<string, unknown>;
  readonly scrolls: Map<string, number>;
};

/**
 * 一份空的记忆。~~一本书一份~~——作者 11-15 批的标签页（单子 order-tabs 第 1 节「每个标签记着自己的样子……关掉就丢」）：**一个标签一份**，由标签层
 * （`tabs/TabsProvider.tsx`）给每个标签建一份、递给那个标签那一页外面的 `PageMemoryProvider`；关掉标签就扔。滚动照旧整页听（两组同时开着的两页键不会撞：
 * 同一个页面只有一份，各页带 id 的那几层键里带着 id）。
 */
export function createPageMemory(): PageMemory {
  return { values: new Map(), scrolls: new Map() };
}

const PageMemoryContext = createContext<PageMemory | null>(null);

/** 摆回滚动位置最多等几帧（内容读回来才长高：清单、正文、对照）。 */
const RESTORE_FRAMES = 90;

export function PageMemoryProvider({ children, memory: given }: { children: ReactNode; memory?: PageMemory }) {
  const [own] = useState<PageMemory>(createPageMemory);
  const memory = given ?? own;
  useEffect(() => {
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const key = target.dataset.pageScroll;
      if (key !== undefined) memory.scrolls.set(key, target.scrollTop);
    };
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, [memory]);
  return <PageMemoryContext.Provider value={memory}>{children}</PageMemoryContext.Provider>;
}

/**
 * 同 `useState`，值记在这本书的记忆里（`key` 全书唯一，惯例「页:名字」）：这一页卸掉再挂上读回来。没挂 `PageMemoryProvider` 时就是 `useState`。
 * 存进去的是值本身，不拷贝——别往里放会被就地改的东西。
 */
export function useRemembered<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const memory = useContext(PageMemoryContext);
  const [value, setValue] = useState<T>(() => {
    if (memory !== null && memory.values.has(key)) return memory.values.get(key) as T;
    const first = typeof initial === "function" ? (initial as () => T)() : initial;
    memory?.values.set(key, first);
    return first;
  });
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) =>
      setValue((held) => {
        const resolved = typeof next === "function" ? (next as (held: T) => T)(held) : next;
        memory?.values.set(key, resolved);
        return resolved;
      }),
    [memory, key],
  );
  return [value, set];
}

/** 只读这本书记忆里的一格（不订阅）；没记过 / 没挂这一层是 `undefined`。给「请求摆过没有」那类一次性的判断用。 */
export function usePageMemoryPeek(): (key: string) => unknown {
  const memory = useContext(PageMemoryContext);
  return useCallback((key: string) => memory?.values.get(key), [memory]);
}

/** 读记下的某一层滚到哪（`data-page-scroll` 的键）；没记过 / 没挂这一层是 `undefined`。给几页共用的那一层（列表栏的槽）换页时自己摆用。 */
export function usePageScrollPeek(): (key: string) => number | undefined {
  const memory = useContext(PageMemoryContext);
  return useCallback((key: string) => memory?.scrolls.get(key), [memory]);
}

/** 往这本书的记忆里写一格（不触发重画）。 */
export function usePageMemoryWrite(): (key: string, value: unknown) => void {
  const memory = useContext(PageMemoryContext);
  return useCallback((key: string, value: unknown) => memory?.values.set(key, value), [memory]);
}

/**
 * 这一页挂上时，把带 `data-page-scroll="{page}:…"` 的那几层滚回记下的位置（每一层各摆各的；内容还没长到那么高就逐帧再摆，最多 `RESTORE_FRAMES` 帧）。
 * 作者在等的那几帧里自己滚了（那一层的位置不是这里写的），那一层就不再摆。列表栏里那一截（`LeftRail` portal 进去的）也算这一页的。
 */
export function useRestorePageScroll(page: string): void {
  const memory = useContext(PageMemoryContext);
  // 不记「摆过了」：StrictMode 下挂上时 effect 先跑一次、收掉、再跑一次，记了的话第二次不摆、第一次的逐帧又被收掉了。摆本身跑几次都一样。
  useLayoutEffect(() => {
    if (memory === null) return;
    const prefix = `${page}:`;
    const wanted = [...memory.scrolls.entries()].filter(([key, top]) => key.startsWith(prefix) && top > 0);
    if (wanted.length === 0) return;
    const pending = new Map(wanted);
    const written = new Map<string, number>();
    let frames = 0;
    let handle = 0;
    const attempt = () => {
      for (const [key, top] of [...pending]) {
        const area = document.querySelector<HTMLElement>(`[data-page-scroll="${CSS.escape(key)}"]`);
        if (area === null) continue;
        const wrote = written.get(key);
        // 上一帧写过、这一帧位置不是写的那个数也不是 0：作者自己滚了，不再摆。
        if (wrote !== undefined && Math.abs(area.scrollTop - wrote) > 1 && area.scrollTop !== 0) {
          pending.delete(key);
          continue;
        }
        area.scrollTop = top;
        written.set(key, area.scrollTop);
        if (Math.abs(area.scrollTop - top) <= 1) pending.delete(key);
      }
      frames += 1;
      if (pending.size > 0 && frames < RESTORE_FRAMES) handle = window.requestAnimationFrame(attempt);
    };
    attempt();
    return () => window.cancelAnimationFrame(handle);
  }, [memory, page]);
}
