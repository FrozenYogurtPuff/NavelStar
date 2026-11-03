import type { Page } from "@playwright/test";

/** 某一刻的样子：页面上每张提议卡的状态（`data-card-status`，按页面上的先后），和提议列表那一行数（`data-live-panel-counts`，live 没开时是 `null`）。 */
export type StatusShape = { cards: string[]; counts: string | null };

/**
 * 从现在起记下卡上状态和提议列表那一行出现过的每一种样子，按先后、连着一样的只记一次。交回读它的那只手。
 *
 * 用 MutationObserver 记：闪一下的那一种（采纳搬到后端之后，接书和清单重读之间卡上闪过的「失败」，几十毫秒）等到最后再数早就没了。
 */
export async function watchStatusTrail(page: Page): Promise<() => Promise<StatusShape[]>> {
  await page.evaluate(() => {
    const trail: { cards: string[]; counts: string | null }[] = [];
    let last = "";
    const read = () => {
      const cards = [...document.querySelectorAll("[data-card-status]")].map((one) => one.getAttribute("data-card-status") ?? "");
      const counts = document.querySelector("[data-live-panel-counts]")?.textContent ?? null;
      const key = JSON.stringify([cards, counts]);
      if (key === last) return;
      last = key;
      trail.push({ cards, counts });
    };
    read();
    new MutationObserver(read).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-card-status"],
    });
    (window as unknown as { __statusTrail: typeof trail }).__statusTrail = trail;
  });
  return () => page.evaluate(() => [...(window as unknown as { __statusTrail: StatusShape[] }).__statusTrail]);
}

/** 记下的样子里出现过「失败」的那几种：有一张卡是 failed，或者提议列表那一行「失败」那一档不是 0。 */
export function failedShapes(trail: readonly StatusShape[]): StatusShape[] {
  return trail.filter((one) => one.cards.includes("failed") || /失败 [1-9]/.test(one.counts ?? ""));
}
