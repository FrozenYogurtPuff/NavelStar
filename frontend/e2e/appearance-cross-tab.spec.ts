import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 同一个地址开着两页时，排版 / 栏宽设置互相盖掉（order-fe-appearance-cross-tab；作者 10-30 转来的用户反馈：「字体设置不同步，有时候切换了
 * 一些页面之类的情况，字体设置就又改回去了」）。NavelStar 开着时包再双击一次，会在浏览器里再开一页同地址的（`backend/launcher.py` 头上
 * 「单实例」那一条）。
 *
 * ~~`appearance.ts` 开页时读一次 localStorage，之后只认自己这一页改的~~：甲页换了字体，乙页屏幕上照旧是旧的；乙页随便改一格，开页时那
 * 一整份写回去，甲页换的字体就被盖掉，刷新回到旧的。现在听 `storage`：别的窗口写了，这一页重读。
 *
 * 真浏览器、同一个 context（共用一份 localStorage）开两页，同一个地址：
 *
 * - 甲页「字」里换黑体 → 乙页**不刷新**正文就换成黑体；
 * - 乙页真鼠标拖一下左栏 → 存下的那一份字体还是黑体、左栏是拖过的宽；甲页的左栏也跟着变宽；
 * - 甲页刷新 → 正文还是黑体。
 *
 * 不拦网络（README 第 1 条）。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const KEY = "navelstar.appearance.v1";
const SERIF = "Noto Serif SC Variable";
const SANS = "Noto Sans SC Variable";
const EDITOR = '[role="textbox"][aria-label="章节正文"]';

/** 计算样式里排第一的那个名字（同 `bundled-fonts.spec.ts`）。 */
const firstFamily = (page: Page) =>
  page.evaluate(
    (selector) => getComputedStyle(document.querySelector(selector)!).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, ""),
    EDITOR,
  );

const stored = (page: Page) =>
  page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}") as { font?: string; leftWidth?: number }, KEY);

/** 左栏多宽：量列表栏那一整栏（作者 11-14 批的左侧导航，常驻；里面那个 `aside` 比它窄 1px——栏右边那条线）。 */
const railWidth = async (page: Page) => Math.round((await page.locator("[data-list-column]").boundingBox())!.width);

async function openChapter(page: Page) {
  await page.goto(world.baseURL);
  await toChapter(page);
}

/** 进创作页、开第 3 章。 */
async function toChapter(page: Page) {
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("button", { name: /青绫纸/ }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("青绫纸");
}

test("甲页「字」里换黑体 → 乙页不刷新就换了；乙页拖一下左栏 → 甲页刷新以后还是黑体", async ({ page: a, context }) => {
  const b = await context.newPage();
  await openChapter(a);
  await openChapter(b);
  expect(await firstFamily(a)).toBe(SERIF);
  expect(await firstFamily(b)).toBe(SERIF);

  await a.getByRole("button", { name: "排版设置" }).click();
  await a.getByRole("group", { name: "排版" }).getByRole("group", { name: "字体" }).getByRole("button", { name: "黑体" }).click();
  await a.keyboard.press("Escape");
  expect(await firstFamily(a)).toBe(SANS);
  expect((await stored(a)).font).toBe("sans");

  // 乙页没刷新、没碰过：正文自己换成黑体。
  await expect.poll(() => firstFamily(b), { message: "乙页没跟上甲页换的字体" }).toBe(SANS);

  // 乙页真鼠标拖一下左栏（默认 ~~232~~ 240——作者 11-14 批的左侧导航，往右 60）。
  expect(await railWidth(b)).toBe(240);
  const edge = (await b.locator('[data-resize-handle="left"]').boundingBox())!;
  const x = edge.x + edge.width / 2;
  // 竖着取看得见的那一截正中（同 `rail-squeeze-handle.spec.ts`）：边可能比窗口高。
  const y = (Math.max(edge.y, 0) + Math.min(edge.y + edge.height, 900)) / 2;
  await b.mouse.move(x, y);
  await b.mouse.down();
  await b.mouse.move(x + 30, y, { steps: 3 });
  await b.mouse.move(x + 60, y, { steps: 3 });
  await b.mouse.up();
  await expect.poll(() => railWidth(b)).toBe(300);

  // 乙页写下去的那一份：字体是甲页换的黑体，不是乙页开页时的宋体。
  expect(await stored(b)).toMatchObject({ font: "sans", leftWidth: 300 });
  // 甲页也跟着乙页：左栏不刷新就变宽，字体没被盖回去。
  await expect.poll(() => railWidth(a), { message: "甲页没跟上乙页拖的左栏" }).toBe(300);
  expect(await firstFamily(a)).toBe(SANS);

  await a.reload();
  await toChapter(a);
  expect(await firstFamily(a)).toBe(SANS);
  expect(await railWidth(a)).toBe(300);
});
