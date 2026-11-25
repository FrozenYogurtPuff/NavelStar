import { expect, type Page } from "@playwright/test";
import { sampleText, type TextSample } from "./contrast";

/**
 * 默认主题对比度守卫（`default-contrast.spec.ts`、`default-contrast-collab.spec.ts`）共用的几样：不量哪几格、量之前等什么、怎么量、悬停才显的那一颗怎么显出来再量。
 *
 * 不量的（点名到那几格，别整片跳）：
 * - `[data-text-preview]`：「字正文排版」预览里前后两段示意文字，aria-hidden、故意画淡，看的是段距（CONTRAST）；
 * - `[data-status-ink]`：提议列表 / 合成卡每一行的状态墨点。颜色是作者 09-28 一格一格点名定的（`statusWords.ts` 的 `STATUS_INK`：「待处理变成较明亮的绿灯色」…），
 *   状态另有形状（每一档一个图标）、读屏标签、分段标题，不只靠颜色；CONTROL 11-25 定不动（CONTRAST3）；
 * - 正文里节拍的标签（「调整节拍「…」的正文范围」那一枚）：画的是节拍自己的颜色，数据色，同 CONTRAST 不管。
 */
export const EXEMPT = ["[data-text-preview]", "[data-status-ink]", "[aria-label^='调整节拍「'][aria-label$='」的正文范围']"].join(", ");

export type Failure = { where: string; text: string; ratio: number; fg: number[]; bg: number[] };

/** 量到了几个 SVG 图标（守卫写「至少量到 N 个」，防空对空：SVG 那一支没了，这个数就是 0）。 */
export type Seen = { svg: number };

export const report = (failures: Failure[]) => failures.map((one) => `${one.where}「${one.text}」${one.ratio} fg ${one.fg} bg ${one.bg}`).join("\n");

/** 等颜色过渡跑完（同 CONTRAST：切过来马上量会量到半路的颜色）。只等 CSS 过渡，不等一直转的动画。 */
export async function settleTransitions(page: Page): Promise<void> {
  await page.waitForTimeout(300);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((one) => one instanceof CSSTransition).map((one) => one.finished.catch(() => undefined))));
}

/**
 * 这一页现在的样子里，字和 SVG 图标对背后真实叠出来的底不到 3:1 的（量法 `contrast.ts`）。缺省先把鼠标挪开、焦点放掉：量的是平时的样子。
 * `keepPointer`：拖到半路那一下不挪（一挪就放下了）。`seen`：数量到的图标。
 */
export async function failuresOn(
  page: Page,
  where: string,
  options: { only?: string; placeholders?: boolean; keepPointer?: boolean; skipAlso?: string; seen?: Seen } = {},
): Promise<Failure[]> {
  if (options.keepPointer !== true) {
    await page.mouse.move(1436, 450);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  }
  await settleTransitions(page);
  const skip = options.skipAlso === undefined ? EXEMPT : `${EXEMPT}, ${options.skipAlso}`;
  const samples: TextSample[] = await sampleText(page, { skip, only: options.only, placeholders: options.placeholders, svg: true });
  expect(samples.length, `${where} 一个带字的元素都没量到`).toBeGreaterThan(0);
  if (options.seen !== undefined) options.seen.svg += samples.filter((one) => one.svg === true).length;
  return samples
    .filter((one) => !one.image && one.ratio < 3 - 0.005)
    .map((one) => ({ where, text: one.text, ratio: one.ratio, fg: one.fg, bg: one.bg }));
}

/**
 * 平时透明、指到它那一行才显的那一颗（删除「×」那一类，CONTRAST3）：鼠标挪到它那一组（最近一个 class 带 `group` / `group/名字` 的祖先）里、**不压在它
 * 自己身上**的一点——压在它自己身上量到的是它自己的悬停色（变红那一下），作者平时看到的是指着那一行时它的样子——等过渡跑完，只量它。
 * 显没显出来、量没量到都断言：选择器对不上或者它不再是「指到那一行才显」，这一条要红，不能空着过。
 */
export async function revealAndMeasure(page: Page, where: string, selector: string): Promise<Failure[]> {
  const point = await page.evaluate((selector) => {
    document.querySelectorAll("[data-guard-hover]").forEach((one) => one.removeAttribute("data-guard-hover"));
    const el = document.querySelector(selector);
    if (el === null) return "没有这一颗";
    el.setAttribute("data-guard-hover", "");
    const box = el.getBoundingClientRect();
    let group: Element | null = null;
    for (let node = el.parentElement; node !== null; node = node.parentElement) {
      if (/(^|\s)group(\/[\w-]+)?(\s|$)/.test(node.getAttribute("class") ?? "")) {
        group = node;
        break;
      }
    }
    if (group === null) return "它不在任何一组里";
    const g = group.getBoundingClientRect();
    const cy = Math.min(g.bottom - 2, Math.max(g.top + 2, box.top + box.height / 2));
    for (const px of [g.left + 6, g.left + g.width / 3, g.left + g.width / 2, g.right - 6]) {
      if (px >= box.left - 2 && px <= box.right + 2) continue;
      const top = document.elementFromPoint(px, cy);
      if (top !== null && group.contains(top) && !el.contains(top)) return [px, cy] as const;
    }
    return "那一组里找不到不压着它的一点";
  }, selector);
  expect(typeof point, `${where}「${selector}」：${typeof point === "string" ? point : ""}`).not.toBe("string");
  const [x, y] = point as readonly [number, number];
  await page.mouse.move(x, y);
  await settleTransitions(page);
  const opacity = await page.locator("[data-guard-hover]").evaluate((el) => {
    let value = 1;
    for (let node: Element | null = el; node !== null; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
    return getComputedStyle(el).visibility === "hidden" ? 0 : value;
  });
  expect(opacity, `${where}「${selector}」指到那一行以后没显出来`).toBeGreaterThan(0.5);
  const samples = await sampleText(page, { only: "[data-guard-hover]", svg: true });
  expect(samples.length, `${where}「${selector}」显出来了但一个都没量到`).toBeGreaterThan(0);
  await page.mouse.move(1436, 450);
  return samples
    .filter((one) => !one.image && one.ratio < 3 - 0.005)
    .map((one) => ({ where: `${where}（指到那一行）`, text: one.text, ratio: one.ratio, fg: one.fg, bg: one.bg }));
}
