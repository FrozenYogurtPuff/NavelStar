import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { rail, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  图标栏上同一时间只有一张弹出来的列表（作者 11-21「合，叠一下那处接着修」，单子 order-rail-one-popup，`variants/railPopup.ts`）。真浏览器、真后端、样书。

  - 图标栏在上 / 在左各一遍：鼠标一步步从「浮窗」挪到旁边「历史」、再挪回「浮窗」——每次 DOM 一变就数屏幕上弹着几张（`watchPopups`），全程最多一张；
    弹出来那一刻另一张已经没了（不等 250ms）；停 600ms 还是那一张。别的收法照旧：移开收。
  - 「更多」点开着：移到「设置」「浮窗」上都不弹，菜单留着；Esc 收了菜单以后照旧弹。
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

const KEY = "navelstar.appearance.v1";
type Position = "top" | "left";
const LABEL: Record<Position, string> = { top: "顶部", left: "左侧" };
const hoverList = (page: Page): Locator => page.locator("[data-rail-tabs]");
const floatList = (page: Page): Locator => page.locator("[data-float-list]");
const moreMenu = (page: Page): Locator => page.locator("[data-rail-more-menu]");
const floatButton = (page: Page): Locator => rail(page).locator("[data-float-launcher-button]");
/** 正文那一块里一处空地（那里悬停不弹东西）。 */
const REST = { x: 640, y: 600 };
const POPUPS = "[data-rail-tabs], [data-float-list], [data-rail-more-menu]";

/** 只改存着的那一份里图标栏这一格（别的格照旧），刷新。 */
async function putRail(page: Page, position: Position): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      const raw = window.localStorage.getItem(key);
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
      window.localStorage.setItem(key, JSON.stringify({ ...stored, railPosition: value }));
    },
    { key: KEY, value: position },
  );
  await page.reload();
  await expect(rail(page)).toHaveAttribute("data-rail-position", position);
}

/** 从这一刻起数屏幕上同时弹着几张：DOM 每变一次数一次，记最多的那一次（`popupsMax`）。两张各画各的那一下（先弹一张、过一会儿才收另一张）一定数得到。 */
async function watchPopups(page: Page, popups: string = POPUPS): Promise<void> {
  await page.evaluate((selector) => {
    const box = window as unknown as { __popupsMax: number; __popupsWatch?: MutationObserver };
    const count = () => document.querySelectorAll(selector).length;
    box.__popupsWatch?.disconnect();
    box.__popupsMax = count();
    box.__popupsWatch = new MutationObserver(() => {
      box.__popupsMax = Math.max(box.__popupsMax, count());
    });
    box.__popupsWatch.observe(document.body, { childList: true, subtree: true });
  }, popups);
}
const popupsMax = (page: Page) => page.evaluate(() => (window as unknown as { __popupsMax: number }).__popupsMax);

/** 鼠标一步步挪到那一颗正中。 */
async function moveTo(page: Page, target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
}

async function openAt(page: Page, position: Position): Promise<void> {
  await page.goto("/");
  if (position !== "top") await putRail(page, position);
  await expect(rail(page)).toHaveAttribute("data-rail-position", position);
  await page.mouse.move(REST.x, REST.y);
}

for (const position of ["top", "left"] as const) {
  test(`图标栏在${LABEL[position]}：浮窗 → 历史、历史 → 浮窗，弹出来那一刻另一张已经收了（不等 250ms），全程屏幕上最多一张；移开照旧收`, async ({ page }) => {
    test.setTimeout(120_000);
    await openAt(page, position);
    const history = railItem(page, "历史");

    // 浮窗 → 历史。
    await moveTo(page, floatButton(page));
    await expect(floatList(page)).toBeVisible();
    await watchPopups(page);
    await moveTo(page, history);
    await expect(hoverList(page)).toHaveAttribute("data-rail-tabs", "history");
    expect(await floatList(page).count()).toBe(0);
    expect(await popupsMax(page)).toBe(1);
    await page.waitForTimeout(600);
    await expect(hoverList(page)).toHaveAttribute("data-rail-tabs", "history");
    await expect(floatList(page)).toHaveCount(0);

    // 历史 → 浮窗。
    await watchPopups(page);
    await moveTo(page, floatButton(page));
    await expect(floatList(page)).toBeVisible();
    expect(await hoverList(page).count()).toBe(0);
    expect(await popupsMax(page)).toBe(1);
    await page.waitForTimeout(600);
    await expect(floatList(page)).toBeVisible();
    await expect(hoverList(page)).toHaveCount(0);

    // 别的收法照旧：移开，浮窗那张收。
    await page.mouse.move(REST.x, REST.y, { steps: 4 });
    await expect(floatList(page)).toHaveCount(0);
  });

  test(`图标栏在${LABEL[position]}：「更多」点开着，移到「设置」「浮窗」上都不弹、菜单留着；Esc 收了菜单以后照旧弹`, async ({ page }) => {
    test.setTimeout(120_000);
    await openAt(page, position);
    await railItem(page, "更多").click();
    await expect(moreMenu(page)).toBeVisible();
    await watchPopups(page);
    await moveTo(page, railItem(page, "设置"));
    await moveTo(page, floatButton(page));
    await page.waitForTimeout(600);
    await expect(moreMenu(page)).toBeVisible();
    await expect(hoverList(page)).toHaveCount(0);
    await expect(floatList(page)).toHaveCount(0);
    expect(await popupsMax(page)).toBe(1);

    await page.keyboard.press("Escape");
    await expect(moreMenu(page)).toHaveCount(0);
    await moveTo(page, railItem(page, "设置"));
    await expect(hoverList(page)).toHaveAttribute("data-rail-tabs", "settings");
  });
}

/*
  点出来那张「已经开着」小列表（`OpenCopiesMenu`，章树点一章、清单点一张卡时弹的）开着时，移到图标栏「浮窗」上：浮窗列表弹出来那一刻它已经收了（SIDEBARSTRIP fe 那一支顺手一处，
  RAILONEPOPUP 报告第 5 节）。~~它只在点外面、Esc 时收（悬停列表弹出来时会收它，RAILHOVER 做的），浮窗列表照样弹、两张叠着~~。鼠标直接落到「浮窗」上（不一步步挪：路上擦过
  别的图标、悬停列表弹出来会先替它收掉那张小列表，量不到这一处）。
*/
for (const position of ["top", "left"] as const) {
  test(`图标栏在${LABEL[position]}：章树点开着的那一章弹出小列表，移到「浮窗」上，浮窗列表弹出来那一刻小列表已经收了，全程屏幕上最多一张`, async ({ page }) => {
    test.setTimeout(90_000);
    await openAt(page, position);
    const tree = page.locator("[data-list-column]");
    await tree.getByText("青绫纸", { exact: true }).click();
    await tree.getByText("入司", { exact: true }).click();
    const copies = page.locator("[data-open-copies]");
    await expect(copies).toBeVisible();
    await watchPopups(page, `${POPUPS}, [data-open-copies]`);
    await floatButton(page).hover();
    await expect(floatList(page)).toBeVisible();
    expect(await copies.count()).toBe(0);
    expect(await popupsMax(page)).toBe(1);
    await page.waitForTimeout(600);
    await expect(floatList(page)).toBeVisible();
    await expect(copies).toHaveCount(0);
  });
}
