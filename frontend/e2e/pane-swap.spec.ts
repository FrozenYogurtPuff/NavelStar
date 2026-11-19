import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { RAIL_BAR_HEIGHT, railItem } from "./lib/nav";

/**
 * ~~协作栏和中间那一块交换位置（作者 2026-10-01，`variants/paneSwap.ts`）：指到分界线出交换按钮，点了协作栏换到中间、正文 / 计划 / 世界观换到右边那一格~~
 * ——作者 11-15 批的标签页（单子 order-tabs 第 2 节）起**左右互换是两组整组对换**：分隔线顶上那颗互换按钮常驻（~~指到线上才出~~），点了左组、右组整组
 * 换位置；宽度跟着内容走（协作那一格窄、在左在右同一个宽，页面占剩下的，`tabs/tabModel.ts` 的 `fixedGroup`）。真浏览器里量的还是原来那几件事：
 *
 * - 正文在右组照常打字存盘，「字」那一片、章内查找整个落在窗口里；拖线、刷新、换回来；键盘（线上 Tab 到按钮、回车）。
 * - 故事计划四个视图、世界观在右组：整页在右组里、左栏在列表栏里，不横滚、点得动。
 * - 协作在左组照常用：进对话、展开提议卡、滚、在输入框里打字。
 * - 定宽那一组拖到 70% 停住，页面被挤糊上、点不动、字还在；拉回来能打字。~~换过位置中间的协作栏被挤糊上~~：协作定宽，不在中间被挤。
 * - 按住互换按钮左右拖 = 拖线（作者 2026-10-20，没推翻）。
 *
 * 1440 宽时：~~图标栏 68 +~~ 列表栏 240 + 页面那一组 ~~732~~ 800 + 协作那一组 400（两组中间那条线不占宽，压在协作那一格靠里的边上）。图标栏 11-19 起缺省在上
 * （作者「以后就是最上边栏」），不占这一行、占顶上 58 高。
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
const SHOTS = resolve(HERE, "../../.tmp/swap-panes");
const WIDTH = 1440;
/** 协作那一格的默认宽：~~316~~ 400（作者 11-14（单子 order-collab-layout-abcf · A））。 */
const DEFAULT_RIGHT = 400;

type Box = { x: number; y: number; width: number; height: number };

const collab = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const line = (page: Page): Locator => page.getByRole("separator", { name: "调整右侧栏宽度" });
const swapButton = (page: Page): Locator => page.locator("[data-tab-swap]");
const group = (page: Page, side: "left" | "right"): Locator => page.locator(`[data-tab-group="${side}"]`);
/** 正文那一列（`<main>`，里面是「章节正文」）。 */
const writeColumn = (page: Page): Locator => page.locator("main").filter({ has: page.getByRole("textbox", { name: "章节正文" }) });

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到");
  return found;
}

const right = (b: Box) => b.x + b.width;
const middle = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/** 程序设置那一份（localStorage）。 */
async function stored(page: Page): Promise<{ rightWidth?: number; rightWidthSwapped?: number | null }> {
  return page.evaluate(() => JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") ?? "{}"));
}

/** 按住分隔线（上半截，避开顶上那颗按钮）横着拖 `dx`。 */
async function dragLine(page: Page, dx: number) {
  const b = await box(line(page));
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
}

/** 截图之前把会动的停住：过渡冻结由 `animations: "disabled"` 管。 */
async function shoot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

async function openChapter(page: Page, title: string) {
  await page.locator("[data-list-column]").getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

/** 等两帧：松手带出来的那一下 click、随后的重画都过去了，再问「换没换」。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

const collabOn = async (page: Page) => ((await group(page, "left").locator('[aria-label="统一侧边栏"]').count()) > 0 ? "left" : "right");

test("正文在右组（互换以后）：照常打字存盘，「字」、章内查找整个在窗口里；拖线改的是协作那一格、刷新还在；同一颗换回来；键盘回车也能换", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await openChapter(page, "青绫纸");
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  const list = await box(page.locator("[data-list-column]"));

  // 起点：协作在右组、默认宽、贴着窗口右边；按钮常驻（~~平时看不见、指到线上才出~~）。
  const before = await box(group(page, "right"));
  expect(Math.round(before.width)).toBe(DEFAULT_RIGHT);
  expect(Math.round(right(before))).toBe(WIDTH);
  await page.mouse.move(700, 450);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await expect(swapButton(page)).toHaveAccessibleName("左右两栏互换");

  await swapButton(page).click();
  await expect.poll(() => collabOn(page)).toBe("left");
  // 协作那一组到了左边：从列表栏右沿起、还是那个宽；正文那一组占剩下的、贴着窗口右边。
  const side = await box(group(page, "left"));
  const column = await box(writeColumn(page));
  expect(Math.round(side.x)).toBe(Math.round(right(list)));
  expect(Math.round(side.width)).toBe(DEFAULT_RIGHT);
  expect(Math.round(right(column))).toBe(WIDTH);
  expect(column.x).toBeGreaterThanOrEqual(right(side));
  await page.mouse.move(700, 450);
  await shoot(page, "2-write-in-right-group.png");

  // 正文在右组照常写：点进第一行、打几个字，存到磁盘上。（点最上沿会点到那一拍的标签、进节拍模式。）
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("灯下无人");
  await expect(page.getByRole("button", { name: "完成节拍范围调整" })).toHaveCount(0);
  await expect(saveStatus(page)).toHaveText("已保存");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("灯下无人");

  // 「字」那一片（在右组往左长）、章内查找整个落在窗口里。
  await writeColumn(page).getByRole("button", { name: "排版设置" }).click();
  const typography = await box(page.getByRole("group", { name: "排版" }));
  expect(typography.x).toBeGreaterThanOrEqual(0);
  expect(right(typography)).toBeLessThanOrEqual(WIDTH);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "排版" })).toHaveCount(0);
  await writeColumn(page).getByRole("button", { name: "章内查找" }).click();
  const find = page.getByRole("search", { name: "章内查找" });
  await page.getByRole("textbox", { name: "查找" }).fill("灯下");
  await expect(find.getByText("第 1 / 共 1 处")).toBeVisible();
  expect(right(await box(find))).toBeLessThanOrEqual(WIDTH);
  expect((await box(find)).x).toBeGreaterThanOrEqual(column.x);
  await find.getByRole("button", { name: "关闭章内查找" }).click();

  // 拖线：协作在左组，线是它的右边——往右拖 60 它宽 60（~~换没换都是往右拖变窄~~），改的还是协作那一个宽。
  await dragLine(page, 60);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 60);
  expect(Math.round((await box(group(page, "left"))).width)).toBe(DEFAULT_RIGHT + 60);
  expect(Math.round(right(await box(writeColumn(page))))).toBe(WIDTH);

  // 刷新：还是换过去的样子（记在这本书的标签记录里），宽度也还是拖过的，打的字在。
  await page.waitForTimeout(600);
  await page.reload();
  await expect(manuscript).toBeVisible();
  // 协作那一格挂上以后才数得到它在哪一组（刚刷新那一拍数出来是「不在左组」）。
  await expect.poll(() => collabOn(page)).toBe("left");
  expect(Math.round((await box(group(page, "left"))).width)).toBe(DEFAULT_RIGHT + 60);
  await expect(manuscript).toContainText("灯下无人");

  // 同一颗换回来：协作回到右边、还是拖过的那个宽，正文那一组从列表栏右沿起。
  await swapButton(page).click();
  await expect.poll(() => collabOn(page)).toBe("right");
  const back = await box(group(page, "right"));
  expect(Math.round(right(back))).toBe(WIDTH);
  expect(Math.round(back.width)).toBe(DEFAULT_RIGHT + 60);
  expect(Math.round((await box(group(page, "left"))).x)).toBe(Math.round(right(list)));

  // 键盘：焦点落到线上 → Tab 到按钮 → 回车换过去，再回车换回来（原生按钮自己的点），焦点一直在按钮上。
  await page.mouse.move(700, 450);
  await line(page).focus();
  await page.keyboard.press("Tab");
  await expect(swapButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => collabOn(page)).toBe("left");
  await expect(swapButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => collabOn(page)).toBe("right");
});

test("故事计划页在右组：四个视图整页在右组里、左栏在列表栏里；故事线那一页不横滚、详情整张看得见；协作在左组、输入框在它底下", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "故事线").click();
  const lines = page.getByRole("complementary", { name: "故事线" });
  await expect(lines).toBeVisible();
  await swapButton(page).click();
  await expect.poll(() => collabOn(page)).toBe("left");

  const list = await box(page.locator("[data-list-column]"));
  const side = await box(group(page, "left"));
  const body = await box(group(page, "right"));
  // ~~列表栏从 68 起（图标栏在它左边）~~：图标栏缺省在上（作者 11-19），列表栏贴着窗口左边、在图标栏下面。
  expect(Math.round(list.x)).toBe(0);
  expect(Math.round(list.y)).toBe(RAIL_BAR_HEIGHT);
  expect(Math.round(list.width)).toBe(240);
  expect(Math.round(side.x)).toBe(Math.round(right(list)));
  expect(Math.round(right(body))).toBe(WIDTH);
  // 线的清单（故事线的左栏）在列表栏里，不在右组里。
  expect(await lines.evaluate((el) => el.closest("[data-list-column]") !== null)).toBe(true);
  // 输入框在协作（左组）底下。
  const dock = await box(page.locator("[data-collab-dock]"));
  expect(dock.x).toBeGreaterThanOrEqual(side.x - 1);
  expect(right(dock)).toBeLessThanOrEqual(right(side) + 1);
  // 主列 + 详情按那一块自己的宽排（`paneFit.ts`）：不横滚，详情整张在窗口里、在右组里。
  const pane = page.locator('[data-pane-fit="故事线"]');
  const [scrollWidth, clientWidth] = await pane.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  const details = await box(page.locator("[data-plan-details]"));
  expect(details.x).toBeGreaterThanOrEqual(body.x);
  expect(right(details)).toBeLessThanOrEqual(WIDTH);
  // 左栏照常点得动。
  await lines.getByRole("button", { name: /^主线\s*\d*( \d+ 个节点)?$/ }).click();
  await expect(lines.getByRole("button", { name: /^主线\s*\d*( \d+ 个节点)?$/ })).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(700, 450);
  await shoot(page, "3-plan-in-right-group.png");

  for (const pane of ["大纲", "时间轴", "时序图"] as const) {
    await railItem(page, pane).click();
    await expect(railItem(page, pane)).toHaveAttribute("aria-current", "page");
    const cell = await box(group(page, "right"));
    expect(Math.round(right(cell)), pane).toBe(WIDTH);
    expect(Math.round((await box(group(page, "left"))).width), pane).toBe(DEFAULT_RIGHT);
    expect(await page.locator(`[data-pane-fit="${pane}"]`).evaluate((el) => el.closest('[data-tab-group="right"]') !== null), pane).toBe(true);
    await page.mouse.move(700, 450);
    await shoot(page, `3-plan-in-right-group-${pane}.png`);
  }
});

test("世界观页在右组：设定卡看得见、点得到；清单（列表栏）点另一张卡，开在右组", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "设定卡").click();
  const card = page.locator("[data-world-main]");
  await expect(card).toBeVisible();
  await swapButton(page).click();
  await expect.poll(() => collabOn(page)).toBe("left");

  const body = await box(group(page, "right"));
  expect(Math.round(right(body))).toBe(WIDTH);
  // 设定卡看得见：右组正中那一点打到的是设定卡里面的东西。
  const hit = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-world-main]") !== null,
    { x: body.x + body.width / 2, y: body.y + 300 },
  );
  expect(hit).toBe(true);
  // 清单照常点得动：点另一张设定卡，开在右组（刚操作的那一组）、右边换成它。按行的名字点（关系那一行的 b 端也写着「程录事」）。
  await page.locator("[data-world-list]").getByRole("button", { name: "程录事", exact: true }).click();
  await expect(card.getByRole("textbox", { name: "设定标题" })).toHaveValue("程录事");
  await expect(group(page, "right").getByRole("tab", { name: "程录事", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.mouse.move(700, 450);
  await shoot(page, "7-world-in-right-group.png");
});

test("协作在左组照常用：进一段对话、展开提议卡、滚动、在输入框里打字", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  await proposeTextRounds(world, {
    threadId: "e2e-pane-swap",
    chapterId: "c3",
    rounds: [
      [{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }],
      [{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }],
      [{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }],
    ],
  });
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await swapButton(page).click();
  await expect.poll(() => collabOn(page)).toBe("left");

  const list = await box(page.locator("[data-list-column]"));
  const side = await box(collab(page));
  expect(Math.round(side.x)).toBe(Math.round(right(list)));
  expect(right(side)).toBeLessThanOrEqual((await box(writeColumn(page))).x + 1);

  // 进那段对话：三轮、每轮一张提议卡。
  await collab(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const pane = collab(page).locator('[data-collab-scroll="live"]');
  await expect(collab(page).locator("[data-proposed-item-id]")).toHaveCount(3, { timeout: 30_000 });

  // 展开一张提议卡。
  const expand = collab(page).locator("[data-card-expand]").first();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  await expect(expand).toHaveAttribute("aria-expanded", "true");

  // 滚得动：滚轮落在对话那一片的上沿附近。
  await pane.evaluate((el) => {
    el.scrollTop = 0;
  });
  const paneBox = await box(pane);
  await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + 30);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // 输入框在协作底下，照常能打字。
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.click();
  await composer.pressSequentially("这一段雨写得太满了");
  await expect(composer).toHaveValue("这一段雨写得太满了");
  const composerBox = await box(composer);
  const sideNow = await box(collab(page));
  expect(composerBox.x).toBeGreaterThanOrEqual(sideNow.x);
  expect(right(composerBox)).toBeLessThanOrEqual(right(sideNow));
  await page.mouse.move(700, 450);
  await shoot(page, "4-collab-in-left-group.png");
});

/**
 * 定宽那一组拖到窗口宽的 70%、页面被挤小了盖模糊（作者 2026-10-01 追加）。真鼠标拖线，量计算样式：被挤小的那一页 `filter` 里有 `blur(`、带着 `inert`，
 * 里面刚打的字还在 DOM 里；拉回来模糊没了、能点能打字。互换以后再来一遍：协作在左组，往右拖到 70%，右组的正文被挤糊上。
 * ~~换过位置：中间的协作栏被挤糊上~~——协作那一格定宽，不在中间被挤。
 */
test("协作那一格拖到 70% 停住；正文被挤小了糊上、点不动、内容还在；拉回来能打字；互换以后（协作在左组）一样", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await openChapter(page, "青绫纸");
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("风起");
  await expect(saveStatus(page)).toHaveText("已保存");
  const list = await box(page.locator("[data-list-column]"));
  const column = writeColumn(page);
  const veil = async (locator: Locator) => locator.evaluate((el) => ({ filter: getComputedStyle(el).filter, inert: el.hasAttribute("inert") }));

  // 跟手：按住线往左拖，不松手就糊上；拖回来，不松手就恢复。
  const grip = await box(line(page));
  const gx = grip.x + grip.width / 2;
  const gy = grip.y + grip.height / 2;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx - 450, gy, { steps: 5 });
  expect((await veil(column)).filter).toContain("blur(");
  await page.mouse.move(gx, gy, { steps: 5 });
  expect((await veil(column)).filter).toBe("none");
  await page.mouse.up();
  // 糊上那一下焦点被挪走（inert），拉回来还回去：接着打的字落在刚才那个光标后面。
  await expect(manuscript).toBeFocused();
  await page.keyboard.type("又");
  await expect(manuscript).toContainText("风起又");

  // 往左拖 900：协作那一格要 1300，停在 1440 的 70% = 1008；再往左拖也不动。
  await dragLine(page, -900);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(1008);
  expect(Math.round((await box(group(page, "right"))).width)).toBe(1008);
  await dragLine(page, -150);
  expect((await stored(page)).rightWidth).toBe(1008);

  // 正文只剩 1440 − ~~68 −~~ 240 − 1008 = ~~124~~ 192（图标栏缺省在上，不占这一行，作者 11-19），照样窄过 520：糊上、inert，里面刚打的字还在；点不动。
  expect(Math.round((await box(column)).width)).toBe(192);
  const squeezed = await veil(column);
  expect(squeezed.filter).toContain("blur(");
  expect(squeezed.inert).toBe(true);
  await expect(manuscript).toContainText("风起");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const textBox = await box(manuscript);
  await page.mouse.click(textBox.x + 40, textBox.y + 40);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).not.toBe("章节正文");
  // 线、互换按钮不在糊着的那一层里。
  expect(await line(page).evaluate((el) => el.closest("[inert]") === null)).toBe(true);
  expect(await swapButton(page).evaluate((el) => el.closest("[inert]") === null)).toBe(true);
  await page.mouse.move(700, 450);
  await shoot(page, "5-page-squeezed-blur.png");

  // 拉回来：协作 1008 − 700 = 308，模糊没了、不 inert；点进去打字，存下去。
  await dragLine(page, 700);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(308);
  const clear = await veil(column);
  expect(clear.filter).toBe("none");
  expect(clear.inert).toBe(false);
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("云涌");
  await expect(saveStatus(page)).toHaveText("已保存");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("云涌");

  // 互换：协作在左组（还是 308 宽），线是它的右边。往右拖 900：协作停在 1008，右组的正文被挤糊上；往左拉回来恢复。
  await swapButton(page).click();
  await expect.poll(() => collabOn(page)).toBe("left");
  expect(Math.round((await box(group(page, "left"))).x)).toBe(Math.round(right(list)));
  expect(Math.round((await box(group(page, "left"))).width)).toBe(308);
  await dragLine(page, 900);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(1008);
  await expect.poll(async () => (await veil(writeColumn(page))).inert).toBe(true);
  expect((await veil(writeColumn(page))).filter).toContain("blur(");
  expect((await veil(collab(page))).inert).toBe(false);
  await page.mouse.move(700, 450);
  await shoot(page, "6-swapped-page-squeezed-blur.png");
  await dragLine(page, -700);
  await expect.poll(async () => (await veil(writeColumn(page))).inert).toBe(false);
  expect((await veil(writeColumn(page))).filter).toBe("none");
});

/** 拖的这一刻：按钮正中在哪、它上面的光标；`<body>` 上那两笔；指针（`at`）底下是不是那颗按钮。 */
async function swapButtonNow(page: Page, at: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const button = document.querySelector<HTMLElement>("[data-tab-swap]")!;
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return {
      x: rect.left + rect.width / 2,
      opacity: style.opacity,
      cursor: style.cursor,
      bodyCursor: document.body.style.cursor,
      bodySelect: document.body.style.userSelect,
      underPointer: document.elementFromPoint(x, y)?.closest("[data-tab-swap]") === button,
    };
  }, at);
}

/**
 * 按住那颗互换按钮左右拖（作者 2026-10-20：「是对方理解有误，以为应该拖住按钮。你应该改成按住按钮也能拖动」；标签页里没推翻）。量画出来的宽度，
 * 拖到一半问按钮跟没跟着线；松手那一刻鼠标还在按钮上，问换没换。
 */
test("按住互换按钮左右拖 = 拖线：宽度跟手、按钮跟着线走、松手不交换、刷新还在；挪 2px 松手照旧是点击、换过去；协作在左组时按住它往右拖是协作变宽", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await openChapter(page, "青绫纸");
  expect(Math.round((await box(group(page, "right"))).width)).toBe(DEFAULT_RIGHT);
  await expect(swapButton(page)).toHaveAttribute("title", "左右两栏互换（按住左右拖可调宽度）");

  // 1. 按住按钮正中往左拖：协作那一格跟手变宽，按钮跟着线走，`<body>` 上那两笔，按钮上的光标是拖的那种。
  const start = middle(await box(swapButton(page)));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 60, start.y, { steps: 6 });
  expect(Math.round((await box(group(page, "right"))).width)).toBe(DEFAULT_RIGHT + 60);
  let now = await swapButtonNow(page, { x: start.x - 60, y: start.y });
  expect(Math.abs(now.x - (start.x - 60))).toBeLessThanOrEqual(1);
  expect(Math.abs(now.x - middle(await box(line(page))).x)).toBeLessThanOrEqual(1);
  expect(now.cursor).toBe("col-resize");
  expect(now.bodyCursor).toBe("col-resize");
  expect(now.bodySelect).toBe("none");
  await page.screenshot({
    path: resolve(SHOTS, "8-drag-swap-button.png"),
    clip: { x: start.x - 60 - 120, y: Math.max(0, start.y - 40), width: 240, height: 120 },
    animations: "disabled",
  });
  // 往右拖过了头（协作夹在最窄 260，线不跟了）：按钮停在线上。
  await page.mouse.move(start.x + 250, start.y, { steps: 6 });
  expect(Math.round((await box(group(page, "right"))).width)).toBe(260);
  now = await swapButtonNow(page, { x: start.x + 250, y: start.y });
  expect(now.underPointer).toBe(false);
  expect(Math.abs(now.x - middle(await box(line(page))).x)).toBeLessThanOrEqual(1);
  // 拖回到往左 120 处松手：这一刻鼠标还在按钮上——松手带出来的 click 不交换。
  await page.mouse.move(start.x - 120, start.y, { steps: 6 });
  expect((await swapButtonNow(page, { x: start.x - 120, y: start.y })).underPointer).toBe(true);
  await page.mouse.up();
  await settle(page);
  expect(await collabOn(page)).toBe("right");
  expect(Math.round((await box(group(page, "right"))).width)).toBe(DEFAULT_RIGHT + 120);
  expect((await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 120);
  now = await swapButtonNow(page, { x: start.x - 120, y: start.y });
  expect(now.cursor).toBe("pointer");
  expect(now.bodyCursor).toBe("");
  expect(now.bodySelect).toBe("");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(Math.round((await box(group(page, "right"))).width)).toBe(DEFAULT_RIGHT + 120);

  // 2. 按住按钮挪 2px 就松手：还是点击，照旧换过去；宽度一个像素没动、`<body>` 没写过。
  const tap = middle(await box(swapButton(page)));
  await page.mouse.move(tap.x, tap.y);
  await page.mouse.down();
  await page.mouse.move(tap.x + 2, tap.y);
  expect((await swapButtonNow(page, { x: tap.x + 2, y: tap.y })).bodyCursor).toBe("");
  await page.mouse.up();
  await expect.poll(() => collabOn(page)).toBe("left");
  expect((await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 120);
  expect(Math.round((await box(group(page, "left"))).width)).toBe(DEFAULT_RIGHT + 120);

  // 3. 协作在左组：线是它的右边。按住按钮往右拖 80：协作那一格变宽 80（~~换过时拖的是换过时那一个宽~~：拖的还是协作那一个宽）。松手时鼠标还在按钮上：不换回去。
  const back = middle(await box(swapButton(page)));
  await page.mouse.move(back.x, back.y);
  await page.mouse.down();
  await page.mouse.move(back.x + 80, back.y, { steps: 6 });
  expect(Math.round((await box(group(page, "left"))).width)).toBe(DEFAULT_RIGHT + 200);
  expect((await swapButtonNow(page, { x: back.x + 80, y: back.y })).underPointer).toBe(true);
  await page.mouse.up();
  await settle(page);
  expect(await collabOn(page)).toBe("left");
  expect((await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 200);
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect.poll(() => collabOn(page)).toBe("left");
  expect(Math.round((await box(group(page, "left"))).width)).toBe(DEFAULT_RIGHT + 200);
});
