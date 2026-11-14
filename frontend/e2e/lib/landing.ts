import { expect, type Locator, type Page } from "@playwright/test";
import { railItem } from "./nav";

/**
 * 量「落到改动上」的那一套（`src/landing.ts`，作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分」）。世界观那一页
 * （`diff-landing.spec.ts`）和章树、快速道、时间轴、故事线大纲（`diff-landing-rails.spec.ts`）量的是同一件事，所以一份。
 */

/** 同 `src/landing.ts` 的 `LANDING_TOP`（e2e 不 import 产品代码，数抄在这里）。 */
export const LANDING_TOP = 72;

export async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

type Box = { x: number; y: number; width: number; height: number };
const bottom = (b: Box) => b.y + b.height;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < bottom(b) && bottom(a) > b.y;

/**
 * 量落点：`mark` 在它最近那一层会滚的容器里看得见的那一截里、离顶 72±3（`exact`；滚不到那么远时不问）、正中打到的是它、不和顶栏 / live 卡
 * 抬头 / 底部协作栏相交。回那一层的 `scrollTop`。
 */
export async function landed(page: Page, mark: Locator, what: string, exact = true): Promise<number> {
  await expect(mark, `${what}：改动没画出来`).toBeVisible();
  await settle(page);
  const seen = await mark.evaluate((node) => {
    const el = node as HTMLElement;
    let scroll: HTMLElement | null = null;
    for (let at = el.parentElement; at !== null; at = at.parentElement) {
      const style = getComputedStyle(at);
      if ((style.overflowY === "auto" || style.overflowY === "scroll") && at.scrollHeight > at.clientHeight + 1) {
        scroll = at;
        break;
      }
    }
    // 量改动的开头那一截（前 40 像素，比 40 矮就整个）：落点说的是「从哪儿开始」，比一屏还高的那一块（新添的一整张卡）整个露不出来。
    const whole = el.getBoundingClientRect();
    const r = { left: whole.left, top: whole.top, width: whole.width, height: Math.min(whole.height, 40), bottom: whole.top + Math.min(whole.height, 40) };
    if (scroll === null) return { error: "没有会滚的那一层" } as const;
    const box = scroll.getBoundingClientRect();
    const top = box.top + scroll.clientTop;
    /*
      点的是改动**第一个行框**的左上角。~~外框（`getBoundingClientRect`）的左上角~~：改动从一行中间起、折到下一行时（10-14 起按半句排，
      「第31条：」没动、后面那半句先红后绿就是这样），外框的左边是行首，点到的是前面那几个没动的字，不是改动被盖着。
    */
    const first = el.getClientRects()[0] ?? whole;
    const hit = document.elementFromPoint(first.left + Math.min(4, first.width / 2), first.top + Math.min(first.height / 2, 8));
    return {
      offset: r.top - top,
      inside: r.top >= top - 0.5 && r.bottom <= top + scroll.clientHeight + 0.5 && r.top >= 0 && r.bottom <= window.innerHeight,
      atEnd: scroll.scrollTop >= scroll.scrollHeight - scroll.clientHeight - 1,
      // 改动本来就在内容最上面那一截（离内容顶不到 72）：滚到 0 也摆不到离顶 72，停在 0 就对。
      atStart: scroll.scrollTop <= 0.5 && r.top - top < 72,
      scrollTop: scroll.scrollTop,
      hit: hit !== null && (el.contains(hit) || hit.contains(el)),
      hitWhat: hit === null ? null : `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 40)}`,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    };
  });
  if ("error" in seen) throw new Error(`${what}：${seen.error}`);
  expect(seen.inside, `${what}：改动不在滚动区看得见的那一截里（${JSON.stringify(seen)}）`).toBe(true);
  expect(seen.hit, `${what}：改动被盖着（${JSON.stringify(seen)}）`).toBe(true);
  if (exact && !seen.atEnd && !seen.atStart) expect(Math.abs(seen.offset - LANDING_TOP), `${what}：落点离顶 ${seen.offset.toFixed(1)}，该是 ${LANDING_TOP}`).toBeLessThanOrEqual(3);
  for (const [name, locator] of [
    ["顶栏", page.locator("header").first()],
    ["live 卡抬头", page.locator("[data-live-head]")],
    ["底部协作栏", page.locator("[data-collab-dock]")],
  ] as const) {
    if ((await locator.count()) === 0) continue;
    const other = await locator.first().boundingBox();
    if (other !== null && other.height > 0) expect(overlaps(seen.rect, other), `${what}：改动和${name}相交`).toBe(false);
  }
  return seen.scrollTop;
}

/** 创作页、第 3 章，打开那一轮（协作历史里那一条）。 */
export async function openRound(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  return sidebar;
}

/**
 * 协作历史里那一轮上某一类提议的卡上进预览的那一颗：卡头 ↗（作者 10-28：「卡片原来点击会定位的行为，改为卡片右上角添加一个跳转按钮，类似 ↗」；单子
 * order-fe-copy-everywhere）。~~点它的标题~~：点卡身现在是展开 / 收起。
 */
export function card(sidebar: Locator, kind: string): Locator {
  return sidebar.locator(`li[data-card-kind="${kind}"] [data-card-jump]`).first();
}
