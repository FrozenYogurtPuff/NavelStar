/**
 * 图标栏上弹出来的那几张，同一时间只有一张（作者 11-21「合，叠一下那处接着修」，单子 order-rail-one-popup）：
 * - 悬停列表（`IconRail` 的 `RailTabsList`，正文、历史这几颗）和浮窗列表（`FloatWindows.tsx` 的 `FloatLauncher`）：一张弹出来，另一张**当场**收，
 *   不等各自离开以后那 250ms。~~各收各的：鼠标从「浮窗」挪到旁边「历史」，历史那张当场弹、浮窗那张还要 250ms 才收，这一下叠着两张~~（RAILHOVER 报告第 6 节）。
 *   弹的那一处在同一个事件里喊一声（`announceRailPopup`），别的那张在听（`onRailPopup`）、收起来；两边的 `setState` 在同一个事件里，同一次画出来，没有叠着的那一帧。
 * - 「更多」菜单（点开的）开着时：悬停列表、浮窗列表都不弹（`railMenuOpen`），菜单留着。理由：菜单是作者点开的，路过的悬停不该把它抢掉——
 *   在左时从「更多」斜着往右上挪进菜单，会擦过上面「设置」那一颗；在上时往下挪也可能擦过旁边那一颗。Esc、点外面、再点「更多」收了菜单，悬停照旧。
 *   反过来点开「更多」那一下，开着的悬停列表 / 浮窗列表当场收（同上，它也喊一声）。
 * 点出来那张「已经开着」小列表（`OpenCopiesMenu`，章树点一章、清单点一张卡时弹的）也听这一声：图标栏上弹出来哪一张，它都当场收。~~只管图标栏这几张；小列表由悬停列表
 * 自己收（`TabsApi.dismissCopies`）~~——浮窗列表弹出来时它还在、两张叠着（RAILONEPOPUP 报告第 5 节，SIDEBARSTRIP fe 那一支顺手改）。
 */
export type RailPopup = "hover" | "float" | "more";

const listeners = new Set<(who: RailPopup) => void>();
let menuOpen = false;

/** 这一张要弹出来了：别的那几张当场收。 */
export function announceRailPopup(who: RailPopup): void {
  for (const listener of [...listeners]) listener(who);
}

/** 听别的那几张弹出来（`who` 是弹出来的那一张，自己喊的自己也会收到，按 `who` 认）。返回取消。 */
export function onRailPopup(listener: (who: RailPopup) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 「更多」菜单开着没有：开着时悬停列表、浮窗列表不弹。 */
export function railMenuOpen(): boolean {
  return menuOpen;
}

/** 「更多」那一颗记它的菜单开着没有（开、收、卸下时都要记）。 */
export function setRailMenuOpen(open: boolean): void {
  menuOpen = open;
}
