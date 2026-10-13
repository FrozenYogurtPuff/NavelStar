/**
 * 底部协作栏（`CollabDock` 的 `[data-collab-dock]`：白胶囊 + 底下 `pb-6`，收起时高 0）此刻从底下**真压住** `box` 多高（px）。
 *
 * 横着和 `box` 有交叠、上沿又在 `box` 下沿以上，才是 `box.bottom − max(协作栏上沿, box.top)`；别的情况一律 0：没挂、收起（高 0）、
 * 换过位置后它在中间那一格底下（横着错开）、整个在 `box` 下面（故事线上下排时它压的是下面的详情，不是上面的大纲）。
 *
 * ~~按 `--collab-dock-space`（协作栏多高）整截扣~~：那是「协作栏一定盖在这一块底下」的前提，只在左右排成立（10-14 fe 查出来：上下排时
 * 大纲拖节点的贴边带从可见范围的 17% 处就开始了）。两处共用：故事线详情顶上要让出来的那一截（`StorySplit` 的 `detailsHeadHeight`），
 * 拖大纲节点时看得见的下沿（`OutlineWorkbench` 的 `startAutoScroll`，每一帧重量：拖的时候协作栏可能长高、收起）。
 */
export function collabDockCover(box: { top: number; bottom: number; left: number; right: number }): number {
  const dock = document.querySelector<HTMLElement>("[data-collab-dock]");
  if (dock === null) return 0;
  const bar = dock.getBoundingClientRect();
  if (bar.height > 0 && bar.left < box.right && bar.right > box.left && bar.top < box.bottom) return box.bottom - Math.max(bar.top, box.top);
  return 0;
}
