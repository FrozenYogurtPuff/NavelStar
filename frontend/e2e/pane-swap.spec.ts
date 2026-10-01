import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 协作栏和中间那一块交换位置（作者 2026-10-01：「移动到侧边协作栏与中心正文区域的边界线时，除了可以移动，中部再添加一个交换icon按钮，
 * 点击后侧边协作栏与中心区域交换位置，方便用户在与ai对话时集中精力看中央部分；交换后移动到同样的边界线上点击交换按钮还能交换回去」）。
 *
 * 真后端、样例书、真鼠标真键盘，没有 `page.route`。jsdom 那边（`src/variants/pane-swap.test.tsx`）守结构：谁排第几、宽度从哪来、
 * 设置记没记；这里量的是**屏幕上真的落在哪**：协作栏那一块的左右两边落在中间、比正文那一块宽，正文那一块正好 `rightWidth` 宽；
 * 换过去之后正文照常打字、打的字落到磁盘上；拖线改的是右边那一格；刷新还是换过去的样子；同一颗按钮换回来；键盘回车也能换。
 *
 * 截图 `.tmp/swap-panes/`：指到分界线时的按钮、交换后的创作页、交换后的故事计划页。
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

type Box = { x: number; y: number; width: number; height: number };

function collab(page: Page): Locator {
  return page.getByRole("complementary", { name: "统一侧边栏" });
}

function line(page: Page): Locator {
  return page.getByRole("separator", { name: "调整右侧栏宽度" });
}

function swapButton(page: Page): Locator {
  return page.locator("[data-pane-swap]");
}

/** 创作页正文那一列（`<main>`，里面是「章节正文」）。 */
function writeColumn(page: Page): Locator {
  return page.locator("main").filter({ has: page.getByRole("textbox", { name: "章节正文" }) });
}

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到");
  return found;
}

const right = (b: Box) => b.x + b.width;

/** 程序设置那一份（localStorage）。 */
async function stored(page: Page): Promise<{ panesSwapped?: boolean; rightWidth?: number }> {
  return page.evaluate(() => JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") ?? "{}"));
}

/** 指到分界线的竖向正中（先落在线的上半截，再挪到正中：真人是沿着线找过去的）。 */
async function hoverLineMiddle(page: Page): Promise<Box> {
  const b = await box(line(page));
  const x = b.x + b.width / 2;
  await page.mouse.move(x, b.y + b.height / 4);
  await page.mouse.move(x, b.y + b.height / 2, { steps: 4 });
  return b;
}

/** 按住线的上四分之一处往右拖 `dx`（正中是交换按钮，按在它上面不起拖）。 */
async function dragLine(page: Page, dx: number) {
  const b = await box(line(page));
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
}

/** 截图之前把会动的停住：过渡冻结由 `animations: "disabled"` 管。 */
async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

function saveStatus(page: Page) {
  return page.getByRole("banner").getByText(/^(已保存|保存中|未保存)$/);
}

test("创作页：指到分界线出交换按钮，点了协作栏换到中间、正文换到右边；照常打字存盘；拖线、刷新、同一颗换回来；键盘回车也能换", async ({
  page,
  world,
}) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();

  // 起点：协作栏在右边、316 宽，正文那一列在中间。按钮平时看不见、不挡指针。
  const tree = await box(page.getByRole("complementary").first());
  const before = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(before.side.width)).toBe(316);
  expect(Math.round(right(before.side))).toBe(WIDTH);
  await expect(swapButton(page)).toHaveCSS("opacity", "0");
  await expect(swapButton(page)).toHaveCSS("pointer-events", "none");

  // 指到线上 → 按钮出在线的竖向正中。
  const lineBox = await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await expect(swapButton(page)).toHaveAccessibleName("把协作栏换到中间");
  const button = await box(swapButton(page));
  expect(Math.abs(button.y + button.height / 2 - (lineBox.y + lineBox.height / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(button.x + button.width / 2 - (lineBox.x + lineBox.width / 2))).toBeLessThanOrEqual(1);
  await shoot(page, "1-hover-swap-button.png");
  await page.screenshot({
    path: resolve(SHOTS, "1b-hover-swap-button-zoom.png"),
    clip: { x: lineBox.x - 90, y: button.y - 50, width: 180, height: button.height + 100 },
    animations: "disabled",
  });

  // 点它（真鼠标点在按钮正中）。
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);

  const swapped = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  // 协作栏那一块：左边贴着章树，右边贴着正文那一块——落在中间。
  expect(Math.round(swapped.side.x)).toBe(Math.round(right(tree)));
  expect(Math.round(right(swapped.side))).toBe(Math.round(swapped.column.x));
  // 正文那一块在最右边，正好是 rightWidth 宽；协作栏比它宽（占的是剩下那一大块）。
  expect(Math.round(right(swapped.column))).toBe(WIDTH);
  expect(Math.round(swapped.column.width)).toBe(316);
  expect(swapped.side.width).toBeGreaterThan(swapped.column.width);
  expect(Math.round(swapped.side.width)).toBe(WIDTH - Math.round(tree.width) - 316);
  // 线在屏幕上还在原处（右边那一格宽度没变；热区从协作栏左边骑到右边，差的是那 1px 边线在哪一侧），指针还落在线上，
  // 按钮还在、说的是「换回去」。
  const lineAfter = await box(line(page));
  const pointerX = lineBox.x + lineBox.width / 2;
  expect(pointerX).toBeGreaterThanOrEqual(lineAfter.x);
  expect(pointerX).toBeLessThanOrEqual(right(lineAfter));
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await expect(swapButton(page)).toHaveAccessibleName("把协作栏换回右边");
  // 底部协作栏跟着正文那一列走：铺在右边那一格底下。
  const dock = await box(page.locator("[data-collab-dock]"));
  expect(Math.round(dock.x)).toBe(Math.round(swapped.column.x));
  expect(Math.round(right(dock))).toBe(WIDTH);
  await page.mouse.move(700, 450);
  await expect(swapButton(page)).toHaveCSS("opacity", "0");
  await shoot(page, "2-write-swapped.png");

  // 正文在窄栏里照常写：点进第一行、打几个字，存到磁盘上。（点正中会点到浮在正文下半截上的底栏；点最上沿会点到那一拍的标签、进节拍模式。）
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("灯下无人");
  await expect(page.getByRole("button", { name: "完成节拍范围调整" })).toHaveCount(0);
  await expect(saveStatus(page)).toHaveText("保存中");
  await expect(saveStatus(page)).toHaveText("已保存");
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("灯下无人");

  // 正文按钮条上的「字」、章内查找在窄栏里也整个落在窗口里（「字」那一片换过去往左长）。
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
  expect((await box(find)).x).toBeGreaterThanOrEqual(swapped.column.x);
  await find.getByRole("button", { name: "关闭章内查找" }).click();

  // 拖线：改的是右边那一格（正文那一块）。往左拖 60，它宽 60。
  await dragLine(page, -60);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(376);
  expect(Math.round((await box(writeColumn(page))).width)).toBe(376);
  expect(Math.round(right(await box(writeColumn(page))))).toBe(WIDTH);

  // 刷新：还是换过去的样子，宽度也还是拖过的。
  await page.reload();
  await expect(manuscript).toBeVisible();
  const reloaded = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(right(reloaded.column))).toBe(WIDTH);
  expect(Math.round(reloaded.column.width)).toBe(376);
  expect(Math.round(right(reloaded.side))).toBe(Math.round(reloaded.column.x));
  // 刷新后开在第一章；回到青绫纸，打的那几个字在。
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(manuscript).toContainText("灯下无人");

  // 同一条线上同一颗按钮，点了换回来：协作栏回到右边、还是 376 宽，正文那一列回到中间。
  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveAccessibleName("把协作栏换回右边");
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(false);
  const back = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(right(back.side))).toBe(WIDTH);
  expect(Math.round(back.side.width)).toBe(376);
  expect(Math.round(back.column.x)).toBe(Math.round(right(tree)));
  expect(Math.round(right(back.column))).toBe(Math.round(back.side.x));

  // 键盘：焦点落到线上 → Tab 到按钮 → 回车换过去，再回车换回来（原生按钮自己的点）。
  await page.mouse.move(700, 450);
  await line(page).focus();
  await page.keyboard.press("Tab");
  await expect(swapButton(page)).toBeFocused();
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);
  expect(Math.round(right(await box(writeColumn(page))))).toBe(WIDTH);
  await expect(swapButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(false);
  expect(Math.round(right(await box(collab(page))))).toBe(WIDTH);
});

test("故事计划页：换一次，协作栏占中间那一大块，这一页的主体在右边、rightWidth 宽", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "故事线" })).toBeVisible();
  const row = collab(page).locator("xpath=..");
  const body = row.locator(":scope > :not(aside)").first();

  const before = { side: await box(collab(page)), body: await box(body) };
  expect(Math.round(before.body.x)).toBe(0);
  expect(Math.round(right(before.side))).toBe(WIDTH);

  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);

  const after = { side: await box(collab(page)), body: await box(body) };
  expect(Math.round(after.side.x)).toBe(0);
  expect(Math.round(right(after.side))).toBe(Math.round(after.body.x));
  expect(Math.round(right(after.body))).toBe(WIDTH);
  expect(Math.round(after.body.width)).toBe(316);
  expect(after.side.width).toBeGreaterThan(after.body.width);
  // 故事线那一栏跟着主体到了右边那一格里。
  expect((await box(page.getByRole("complementary", { name: "故事线" }))).x).toBeGreaterThanOrEqual(after.body.x - 0.5);
  await page.mouse.move(700, 450);
  await shoot(page, "3-plan-swapped.png");
});

test("协作栏换到中间照常用：进一段对话、展开提议卡、滚动、在底栏输入框里打字", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  proposeTextRounds(world, {
    threadId: "e2e-pane-swap",
    chapterId: "c3",
    rounds: [
      [{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }],
      [{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }],
      [{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }],
    ],
  });
  await page.addInitScript(() =>
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ panesSwapped: true })),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // 协作栏在中间那一大块。
  const tree = await box(page.getByRole("complementary").first());
  const side = await box(collab(page));
  expect(Math.round(side.x)).toBe(Math.round(right(tree)));
  expect(Math.round(right(side))).toBe(Math.round((await box(writeColumn(page))).x));

  // 进那段对话：三轮、每轮一张提议卡。
  await collab(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const pane = collab(page).locator('[data-collab-scroll="live"]');
  await expect(collab(page).locator("[data-proposed-item-id]")).toHaveCount(3, { timeout: 30_000 });

  // 展开一张提议卡。
  const expand = collab(page).locator("[data-card-expand]").first();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  await expect(expand).toHaveAttribute("aria-expanded", "true");

  // 滚得动：滚轮落在对话那一片上。
  await pane.evaluate((el) => {
    el.scrollTop = 0;
  });
  const paneBox = await box(pane);
  await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + paneBox.height / 2);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // 底栏输入框（跟着正文那一列在右边）照常能打字。
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.click();
  await composer.pressSequentially("这一段雨写得太满了");
  await expect(composer).toHaveValue("这一段雨写得太满了");
  const composerBox = await box(composer);
  expect(composerBox.x).toBeGreaterThanOrEqual((await box(writeColumn(page))).x);
  await page.mouse.move(700, 450);
  await shoot(page, "4-collab-in-the-middle.png");
});

/**
 * 右栏拖到窗口宽的 70%、中间那一格挤小了盖模糊（作者 2026-10-01 追加）。真鼠标拖线，量计算样式：被挤小的那一格 `filter` 里有
 * `blur(`、带着 `inert`，里面刚打的字还在 DOM 里；底栏挪到协作栏底下、协作栏的滚动区垫出底栏那么高；拉回来模糊没了、能点能打字。
 * 换过位置再来一遍：这回被挤的是中间的协作栏。
 */
test("右栏拖到 70% 停住；中间那一格挤小了糊上、点不动、内容还在；拉回来能打字；换过位置协作栏被挤同样糊上", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("风起");
  await expect(saveStatus(page)).toHaveText("已保存");
  const tree = await box(page.getByRole("complementary").first());
  const column = writeColumn(page);
  const veil = async (locator: Locator) =>
    locator.evaluate((el) => ({ filter: getComputedStyle(el).filter, inert: el.hasAttribute("inert") }));

  // 跟手：按住线往左拖，不松手就糊上；拖回来，不松手就恢复。
  const grip = await box(line(page));
  const gx = grip.x + grip.width / 2;
  const gy = grip.y + grip.height / 4;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx - 450, gy, { steps: 5 });
  expect((await veil(column)).filter).toContain("blur(");
  await page.mouse.move(gx, gy, { steps: 5 });
  expect((await veil(column)).filter).toBe("none");
  await page.mouse.up();
  // 糊上那一下焦点被挪走（inert），拉回来还回去：不用再点，接着打的字落在刚才那个光标后面。
  await expect(manuscript).toBeFocused();
  await page.keyboard.type("又");
  await expect(manuscript).toContainText("风起又");

  // 往左拖 900：右栏要 1216，停在 1440 的 70% = 1008；再往左拖也不动。
  await dragLine(page, -900);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(1008);
  expect(Math.round((await box(collab(page))).width)).toBe(1008);
  await dragLine(page, -150);
  expect((await stored(page)).rightWidth).toBe(1008);
  expect(Math.round((await box(collab(page))).width)).toBe(1008);

  // 中间只剩 1440 − 232 − 1008 = 200，窄过 520：糊上、inert，里面刚打的字还在。
  expect(Math.round((await box(column)).width)).toBe(WIDTH - Math.round(tree.width) - 1008);
  const squeezed = await veil(column);
  expect(squeezed.filter).toContain("blur(");
  expect(squeezed.inert).toBe(true);
  await expect(manuscript).toContainText("风起");
  // 点不动：焦点先放到别处，再点在糊着的那一块正文上——不 inert 的话这一下会把焦点放进正文。
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const textBox = await box(manuscript);
  await page.mouse.click(textBox.x + 40, textBox.y + 40);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).not.toBe("章节正文");
  // 底栏挪到协作栏（右边那一格）底下；协作栏的滚动区底边垫出底栏那么高。
  const dock = await box(page.locator("[data-collab-dock]"));
  expect(Math.round(dock.x)).toBe(WIDTH - 1008);
  const dockHeight = await page.locator("[data-collab-dock]").evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(dockHeight).toBeGreaterThan(0);
  const padded = await collab(page)
    .locator("[data-collab-scroll]:visible")
    .last()
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
  expect(padded).toBeGreaterThanOrEqual(dockHeight);
  await page.mouse.move(700, 450);
  await shoot(page, "5-center-squeezed-blur.png");

  // 拉回来：右栏 1008 − 700 = 308，中间 900：模糊没了、不 inert；点进去打字，存下去。
  await dragLine(page, 700);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(308);
  const clear = await veil(column);
  expect(clear.filter).toBe("none");
  expect(clear.inert).toBe(false);
  await expect(manuscript).toContainText("风起");
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("云涌");
  await expect(saveStatus(page)).toHaveText("已保存");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("云涌");
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("风起");

  // 换过位置：右边那一格是正文，拉到 70%，中间的协作栏被挤到 200 < 260，糊上；拉回来恢复。
  await hoverLineMiddle(page);
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);
  const body = collab(page).locator("[data-collab-body]");
  await dragLine(page, -900);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(1008);
  expect(Math.round((await box(column)).width)).toBe(1008);
  expect((await veil(body)).filter).toContain("blur(");
  expect((await veil(body)).inert).toBe(true);
  expect((await veil(column)).inert).toBe(false);
  // 线和交换按钮不在糊上的那一层里：照样拖得回来。
  expect(await line(page).evaluate((el) => el.closest("[inert]") === null)).toBe(true);
  await page.mouse.move(700, 450);
  await shoot(page, "6-swapped-collab-squeezed-blur.png");
  await dragLine(page, 700);
  await expect.poll(async () => (await veil(body)).inert).toBe(false);
  expect((await veil(body)).filter).toBe("none");
  await expect(collab(page).getByRole("button", { name: "＋ 新对话" }).first()).toBeVisible();
});
