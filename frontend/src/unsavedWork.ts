/**
 * 这一页还有没有没存上的字——关页 / 刷新之前要不要拦一下的**唯一那一份条件**。两处用：
 *
 * - 会话那一层关页那一问（`session.tsx` 的 `beforeunload`，M1；作者 11-06 定 B）：有就让浏览器问「确定离开」。
 * - 页面版本对不上时那一下自动刷新（`staleVersion.ts`，单子 order-stale-page-cache「补」，CONTROL 11-13）：有就**不自动刷**，直接出顶上那一条，
 *   作者点「刷新」时浏览器那一问照常。~~自动刷新不看这个~~：撞上关页那一问，作者切回窗口时会凭空弹一个「确定离开」。
 *
 * 条件（`hasUnsavedWork`，照 9b43c51 之前 `session.tsx` 里那一行原样搬出来，两处不各抄一份）：
 * - 只能看的那一页（这本书在别的页面开着，`lease === "elsewhere"`）、刚拿到书那一遍重读还没回来（`catchingUp`）：不算——这一页一笔都不发，没有它的字。
 * - 写入链里还有没进包的（`queue.unsaved()`）：算。
 * - 外壳上那一块「没存进去的字」还在（`heldGone`：打字那一笔指着的东西不在书里了、扔掉、字摆出来，作者没点「知道了」）：算——那几个字只在这一页的
 *   内存里，刷了就没了。
 *
 * 版本那一边在会话外面（`StaleVersionNotice` 和 `SessionProvider` 是兄弟，作品选择主页上也要出得来），读不到会话里的 ref：会话挂上时把「现在算一次」
 * 登记在这里（`registerUnsavedProbe`），版本那一边问 `pageHasUnsavedWork()`。没登记（还没开书、作品选择主页）就是没有。
 */

export type UnsavedWorkState = {
  /** 这本书在别的页面开着，这一页只能看。 */
  readOnly: boolean;
  /** 刚拿到书、那一遍重读还没回来（照旧只能看）。 */
  catchingUp: boolean;
  /** 写入链里还有没进包的。 */
  queueUnsaved: boolean;
  /** 那一块「没存进去的字」里还有几笔。 */
  heldGone: number;
};

export function hasUnsavedWork(state: UnsavedWorkState): boolean {
  if (state.readOnly || state.catchingUp) return false;
  return state.queueUnsaved || state.heldGone > 0;
}

let probe: (() => boolean) | null = null;

/** 会话挂上时登记「现在算一次」；返回撤销登记的那一下（卸载时调，只撤自己那一份）。 */
export function registerUnsavedProbe(next: () => boolean): () => void {
  probe = next;
  return () => {
    if (probe === next) probe = null;
  };
}

/** 现在这一页有没有没存上的字；没有会话（还没开书）就是没有。 */
export function pageHasUnsavedWork(): boolean {
  return probe?.() ?? false;
}
