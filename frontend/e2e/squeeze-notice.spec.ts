import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 挤窄糊上的那一格正中一张不糊的牌子（作者 10-06：「在因为大小缩小而虚化玻璃的界面上标明当前区域显示不下，请放大以恢复显示」）。
 *
 * 真浏览器、真拖分隔线：把中间那一格拖到最窄（右栏拉到窗口宽的 70%，中间只剩 200 来宽）→ 那一格糊着、正中一张牌子，牌子本身不糊、
 * 在那一格的框里居中、字折得开 → 拖回来 → 牌子没了、那一格不糊。牌子出现 / 消失和糊上 / 撤掉**在同一帧**：页面里挂一个帧计数（每次
 * `requestAnimationFrame` 加一）和一个 `MutationObserver`，记下 `data-squeezed` 变的那一帧、牌子挂上 / 卸下的那一帧，两两对得上。
 *
 * 三处：创作页正文那一列、故事计划页（故事线视图，糊的是整个中间那一格连左栏）、换过位置后在中间的协作栏。不拦网络（README 第 1 条）。
 * 截图 `.tmp/squeeze-notice/`：`1-write.png`、`2-plan.png`、`3-collab-swapped.png`。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/squeeze-notice");

const notice = (page: Page) => page.locator("[data-squeeze-notice]");
const line = (page: Page) => page.getByRole("separator", { name: "调整右侧栏宽度" });

/** 按住分隔线的上四分之一处（正中是交换按钮）横着拖 `dx`。 */
async function dragLine(page: Page, dx: number) {
  const b = (await line(page).boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
}

/** 页面里挂上帧计数和变动记录：`data-squeezed` 变了记一笔（那一块糊上 / 撤掉），牌子挂上 / 卸下记一笔，各带当时是第几帧。 */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frame: number; __log: [string, number][] };
    w.__frame = 0;
    w.__log = [];
    const tick = () => {
      w.__frame += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const isNotice = (node: Node) => node instanceof HTMLElement && node.matches("[data-squeeze-notice]");
    new MutationObserver((records) => {
      for (const one of records) {
        if (one.type === "attributes" && !(one.target as HTMLElement).hasAttribute("data-squeeze-quiet")) {
          w.__log.push([(one.target as HTMLElement).hasAttribute("data-squeezed") ? "veil+" : "veil-", w.__frame]);
        }
        for (const node of one.addedNodes) if (isNotice(node)) w.__log.push(["notice+", w.__frame]);
        for (const node of one.removedNodes) if (isNotice(node)) w.__log.push(["notice-", w.__frame]);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-squeezed"] });
  });
}

/** 记下来的那几笔里，`a` 第一次出现那一帧和 `b` 第一次出现那一帧是同一帧。 */
async function sameFrame(page: Page, a: string, b: string) {
  const log = await page.evaluate(() => (window as unknown as { __log: [string, number][] }).__log);
  const at = (kind: string) => log.find((one) => one[0] === kind)?.[1];
  expect(at(a), `${a} 没记到：${JSON.stringify(log)}`).not.toBeUndefined();
  expect(at(b), `${b} 和 ${a} 不在同一帧：${JSON.stringify(log)}`).toBe(at(a));
}

/**
 * 糊着、牌子在：那一块的 filter 里有 blur、它 inert；牌子不在任何糊着 / inert 的里面、自己的 filter 是 none、说的就是那一句、整张落在
 * 那一块的框里、左右居中（差不过 2px）。
 */
async function expectVeiledWithNotice(page: Page, veiled: Locator) {
  await expect(veiled).toHaveAttribute("data-squeezed", "");
  expect(await veiled.evaluate((el) => getComputedStyle(el).filter)).toContain("blur");
  await expect(notice(page)).toHaveCount(1);
  const card = notice(page).getByRole("status");
  await expect(card).toBeVisible();
  // 就这一句，一字不差（作者 10-06 改定）。
  await expect(card).toHaveText("拓宽本栏宽度以完整显示", { useInnerText: true });
  expect(
    await notice(page).evaluate((el) => ({
      inside: el.closest("[data-squeezed], [inert]") !== null,
      filter: getComputedStyle(el).filter,
      events: getComputedStyle(el).pointerEvents,
    })),
  ).toEqual({ inside: false, filter: "none", events: "none" });
  const area = (await veiled.boundingBox())!;
  const shown = (await card.boundingBox())!;
  expect(shown.x).toBeGreaterThanOrEqual(area.x);
  expect(shown.x + shown.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
  expect(Math.abs(shown.x + shown.width / 2 - (area.x + area.width / 2))).toBeLessThanOrEqual(2);
}

async function expectClear(page: Page, veiled: Locator) {
  await expect(notice(page)).toHaveCount(0);
  await expect(veiled).not.toHaveAttribute("data-squeezed", /.*/);
  await expect(veiled).not.toHaveAttribute("inert", /.*/);
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("创作页：正文那一列拖到最窄 → 糊着、正中一张不糊的牌子（和糊同一帧）；拖回来 → 牌子同一帧没了", async ({ page }) => {
  await page.goto("/");
  await railItem(page, "正文").click();
  const column = page.locator("main").filter({ has: page.getByRole("textbox", { name: "章节正文" }) });
  await expect(column).toBeVisible();
  await expect(notice(page)).toHaveCount(0);

  await record(page);
  await dragLine(page, -1000);
  await expectVeiledWithNotice(page, column);
  // 中间只剩 200 来宽：那一句折得开，不溢出那一块。
  expect((await column.boundingBox())!.width).toBeLessThan(260);
  await sameFrame(page, "veil+", "notice+");
  await shoot(page, "1-write.png");

  await record(page);
  await dragLine(page, 1000);
  await expectClear(page, column);
  await sameFrame(page, "veil-", "notice-");
});

test("故事计划页（故事线）：拖到最窄 → 整个中间那一格（连左栏）糊着、一张牌子；拖回来 → 没了", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(page.getByRole("tree", { name: "故事线大纲" })).toBeVisible();

  await dragLine(page, -1000);
  const veiled = page.locator("[data-squeezed]").filter({ has: page.locator('[data-pane-fit="故事线"]') });
  await expectVeiledWithNotice(page, veiled);
  await shoot(page, "2-plan.png");

  await dragLine(page, 1000);
  await expect(notice(page)).toHaveCount(0);
  await expect(page.locator("[data-squeezed]")).toHaveCount(0);
});

/*
  ~~换过位置：中间的协作栏被挤到最窄 → 糊着、同一张牌子~~——作者 11-15 批的标签页里协作那一格定宽、不在中间被挤（`tabs/tabModel.ts` 的 `fixedGroup`）。
  换成互换以后那一种：协作在左组，把它拖到 70%，右组的正文被挤到最窄——糊着、同一张牌子，牌子不跟着糊；拖回来没了。
*/
test("互换以后（协作在左组、正文在右组）：协作那一格拖到 70%，右组的正文被挤到最窄 → 糊着、同一张牌子；拖回来 → 没了", async ({ page }) => {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.locator("[data-tab-swap]").click();
  const column = page.locator('[data-tab-group="right"] main').filter({ has: page.getByRole("textbox", { name: "章节正文" }) });
  await expect(column).toBeVisible();
  await expect(notice(page)).toHaveCount(0);

  // 协作在左组：线是它的右边，往右拖它变宽，停在 70%；右组的正文只剩 1440 − 308 − 1008 = 124。
  await record(page);
  await dragLine(page, 1000);
  await expectVeiledWithNotice(page, column);
  expect((await column.boundingBox())!.width).toBeLessThan(260);
  await sameFrame(page, "veil+", "notice+");
  await shoot(page, "3-swapped-page-squeezed.png");

  await record(page);
  await dragLine(page, -1000);
  await expectClear(page, column);
  await sameFrame(page, "veil-", "notice-");
  await expect(page.locator("[data-squeezed]")).toHaveCount(0);
});
