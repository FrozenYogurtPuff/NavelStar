import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 协作栏和中间那一块交换位置（作者 2026-10-01：「移动到侧边协作栏与中心正文区域的边界线时，除了可以移动，中部再添加一个交换icon按钮，
 * 点击后侧边协作栏与中心区域交换位置，方便用户在与ai对话时集中精力看中央部分；交换后移动到同样的边界线上点击交换按钮还能交换回去」）。
 *
 * 真后端、样例书、真鼠标真键盘，没有 `page.route`。jsdom 那边（`src/variants/pane-swap.test.tsx`）守结构：谁排第几、宽度从哪来、
 * 设置记没记；这里量的是**屏幕上真的落在哪**：协作栏那一块的左右两边落在中间、比正文那一块宽，正文那一块正好 `rightWidth` 宽；
 * 换过去之后正文照常打字、打的字落到磁盘上；拖线改的是右边那一格；刷新还是换过去的样子；同一颗按钮换回来；键盘回车也能换。
 *
 * 三页都换（CONTROL 2026-10-01 第二次返修）：换过去右边那一格是另一个宽度（`rightWidthSwapped`，默认窗口一半，1440 宽时 720），
 * 故事计划页、世界观页自己的左栏留在最左边；底部协作栏跟着中间那一格（换过时在协作栏底下）。
 *
 * 按住那颗交换按钮左右拖 = 拖这条线（作者 2026-10-20：「你应该改成按住按钮也能拖动」），按下没挪过 4px 就松手照旧是点击（最后一条）。
 *
 * 截图 `.tmp/swap-panes/`：指到分界线时的按钮、三页换过去的样子（默认宽度）、中间挤小糊上的样子、按住按钮拖到一半。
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
/** 没换位置时右边那一格（协作栏）的默认宽：~~316~~ 400（作者 11-14（单子 order-collab-layout-abcf · A），右栏跟着加宽）。 */
const DEFAULT_RIGHT = 400;
/** 换过去、还没拖过时右边那一格多宽：窗口一半（`appearance.ts` 的 `defaultSwappedRightWidth`）。 */
const SWAPPED = 720;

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
async function stored(page: Page): Promise<{ panesSwapped?: boolean; rightWidth?: number; rightWidthSwapped?: number | null }> {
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

/**
 * 按住线的上四分之一处往右拖 `dx`。~~（正中是交换按钮，按在它上面不起拖）~~：作者 2026-10-20 起按住那颗按钮也拖线（最后一条 test），
 * 这里照旧按在上四分之一处，拖的是线自己。
 */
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

/**
 * 底部协作栏（输入框那一条）的左右边，和它里面那两格（模型、思维强度）在不在同一行——换过以后输入框在协作栏底下，宽度要够两格不折行。
 *
 * ~~两格都是 `<select>`，按标签名数两个~~：10-05 起思维强度是一颗写着那一档的按钮（点开是五档滑动条，`EffortSlider`），按标签名只数
 * 得到一个。改成按作者看得见的名字认这两格；问的还是同一件事。
 */
async function composerBar(page: Page): Promise<{ box: Box; oneLine: boolean }> {
  const composer = page.locator('[data-collab-slot="composer"]');
  const modelSelect = composer.getByRole("combobox", { name: "这本书用哪个模型", exact: true });
  const effortButton = composer.getByRole("button", { name: /^思考深度：/ });
  await expect(modelSelect).toBeVisible();
  await expect(effortButton).toBeVisible();
  const bar = await box(page.locator("[data-collab-dock]"));
  const model = await box(modelSelect);
  const effort = await box(effortButton);
  return { box: bar, oneLine: Math.abs(model.y + model.height / 2 - (effort.y + effort.height / 2)) <= 2 };
}

function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

test("创作页：指到分界线出交换按钮，点了协作栏换到中间、正文换到右边；照常打字存盘；拖线、刷新、同一颗换回来；键盘回车也能换", async ({
  page,
  world,
}) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();

  // 起点：协作栏在右边、默认宽（~~316~~ 400），正文那一列在中间。按钮平时看不见、不挡指针。
  // 左边那一栏量列表栏那一整栏（作者 11-14 批的左侧导航：各页左栏住在常驻的列表栏里，里面那个 `aside` 比它窄 1px——栏右边那条线；栏从图标栏 68 右边起）。
  const tree = await box(page.locator("[data-list-column]"));
  const before = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(before.side.width)).toBe(DEFAULT_RIGHT);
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
  // 正文那一块在最右边，是换过时那一个宽（还没拖过：窗口一半，720），不是没换时的默认宽；协作栏占剩下那一大块。
  expect(Math.round(right(swapped.column))).toBe(WIDTH);
  expect(Math.round(swapped.column.width)).toBe(SWAPPED);
  expect((await stored(page)).rightWidthSwapped ?? null).toBeNull();
  expect(Math.round(swapped.side.width)).toBe(WIDTH - Math.round(right(tree)) - SWAPPED);
  // 线跟着右边那一格挪到了新位置；按钮说的是「换回去」。
  // （热区 9px 骑在协作栏右边线上，中心和右边那一格的左边差那 1px 边线。）
  const lineNow = await box(line(page));
  expect(Math.abs(lineNow.x + lineNow.width / 2 - swapped.column.x)).toBeLessThanOrEqual(2);
  await expect(swapButton(page)).toHaveAccessibleName("把协作栏换回右边");
  // 底部协作栏跟着中间那一格：铺在协作栏底下（左右边都在协作栏那一块里），两个下拉一行放得下。
  const dock = await composerBar(page);
  expect(Math.round(dock.box.x)).toBeGreaterThanOrEqual(Math.round(swapped.side.x));
  expect(Math.round(right(dock.box))).toBeLessThanOrEqual(Math.round(right(swapped.side)));
  expect(dock.oneLine).toBe(true);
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

  // 拖线：改的是右边那一格（正文那一块）换过时那一个宽度。往左拖 60，它宽 60；没换时那一个（默认宽）不动。
  await dragLine(page, -60);
  await expect.poll(async () => (await stored(page)).rightWidthSwapped).toBe(SWAPPED + 60);
  expect((await stored(page)).rightWidth ?? DEFAULT_RIGHT).toBe(DEFAULT_RIGHT);
  expect(Math.round((await box(writeColumn(page))).width)).toBe(SWAPPED + 60);
  expect(Math.round(right(await box(writeColumn(page))))).toBe(WIDTH);

  // 刷新：还是换过去的样子，宽度也还是拖过的。
  await page.reload();
  await expect(manuscript).toBeVisible();
  const reloaded = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(right(reloaded.column))).toBe(WIDTH);
  expect(Math.round(reloaded.column.width)).toBe(SWAPPED + 60);
  expect(Math.round(right(reloaded.side))).toBe(Math.round(reloaded.column.x));
  // 刷新后开在第一章；回到青绫纸，打的那几个字在。
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(manuscript).toContainText("灯下无人");

  // 同一条线上同一颗按钮，点了换回来：协作栏回到右边、是没换时那一个宽（默认宽，一个像素没动过），正文那一列回到中间。
  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveAccessibleName("把协作栏换回右边");
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(false);
  const back = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(right(back.side))).toBe(WIDTH);
  expect(Math.round(back.side.width)).toBe(DEFAULT_RIGHT);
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

test("故事计划页：换过去，各视图自己的左栏留在最左边，协作栏在中间，主体在右边、是换过时那一个宽；故事线那一格不横滚、详情整张看得见", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "故事线").click();
  const lines = page.getByRole("complementary", { name: "故事线" });
  await expect(lines).toBeVisible();

  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);

  // 故事线：那条左栏 ~~208~~ ~~232~~ 240（~~272~~：2026-10-06 换成大纲，左栏只剩线胶囊；10-12 起和创作页章树共用 `leftWidth`，缺省 240）宽贴着
  // ~~窗口左边~~ 图标栏右边（作者 11-14 批的左侧导航），协作栏从它右沿铺到右边那一格，右边那一格 720 宽贴着窗口右边。
  // 量列表栏那一整栏（作者 11-14 批的左侧导航：线的清单住在常驻的列表栏里，从图标栏 68 右边起、缺省 240）。
  const rail = await box(page.locator("[data-list-column]"));
  const side = await box(collab(page));
  const center = page.locator('[data-swap-cell="center"]');
  const body = await box(center);
  expect(Math.round(rail.x)).toBe(68);
  expect(Math.round(rail.width)).toBe(240);
  expect(Math.round(side.x)).toBe(Math.round(right(rail)));
  expect(Math.round(right(side))).toBe(Math.round(body.x));
  expect(Math.round(right(body))).toBe(WIDTH);
  expect(Math.round(body.width)).toBe(SWAPPED);
  // 底栏在协作栏底下。
  const dock = await composerBar(page);
  // 输入框那一截在协作栏里，左右各差不过协作栏那一道 1px 的分界线（作者 11-14（单子 order-collab-layout-abcf · A））。
  expect(Math.abs(dock.box.x - side.x)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(right(dock.box) - right(side))).toBeLessThanOrEqual(1.5);
  // 主列 + 详情按右边那一格自己的宽度排（`paneFit.ts`）：720 放得下并排（≥ 700），不横滚，详情整张在窗口里。~~主列最少 420 + 详情
  // 348 比 720 宽，右边那一格横向滚~~（作者 2026-10-01：被挤窄的情况没考虑过，CONTROL 定：窄了换摆法、不整块横滚）。左栏照常点得动。
  const [scrollWidth, clientWidth] = await center.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  // 详情那一格（~~「节点详情」那几个字~~：大纲右边那一栏没选中时是一句「点大纲里的一个节点……」，按那一格认）。
  const details = await box(page.locator("[data-plan-details]"));
  expect(details.x).toBeGreaterThanOrEqual(body.x);
  expect(right(details)).toBeLessThanOrEqual(WIDTH);
  // 胶囊上带着节点数（「主线 6」），名字按开头认。
  await lines.getByRole("button", { name: /^主线\s*\d*( \d+ 个节点)?$/ }).click();
  await expect(lines.getByRole("button", { name: /^主线\s*\d*( \d+ 个节点)?$/ })).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(700, 450);
  await shoot(page, "3-plan-swapped.png");

  // 另三个视图：~~大纲、时间轴的左栏贴着左边；时序图没有左栏，协作栏从窗口左边起~~——作者 11-14 批的左侧导航：左栏都在列表栏里（图标栏右边，x 68），
  // 时序图的左栏是线的图例；协作栏都从列表栏右沿起。右边那一格都是 720。
  for (const [pane, railName] of [["大纲", "卷与章"], ["时间轴", null], ["时序图", null]] as const) {
    await page.getByRole("button", { name: pane, exact: true }).click();
    const cell = await box(page.locator('[data-swap-cell="center"], [data-testid="volumes-list-scroll"]').first());
    expect(Math.round(right(cell)), pane).toBe(WIDTH);
    const sideNow = await box(collab(page));
    expect(Math.round(right(sideNow)), pane).toBe(WIDTH - SWAPPED);
    if (railName !== null) expect(Math.round((await box(page.getByRole("complementary", { name: railName }))).x), pane).toBe(68);
    if (pane === "时间轴") expect(Math.round((await box(page.getByRole("textbox", { name: "筛选时间点" }))).x), pane).toBeLessThan(sideNow.x);
    expect(Math.round(sideNow.x), pane).toBe(Math.round(right(await box(page.locator("[data-list-column]")))));
    await page.mouse.move(700, 450);
    await shoot(page, `3-plan-swapped-${pane}.png`);
  }
});

test("世界观页：换过去，清单留在最左边，协作栏在中间，设定卡在右边看得见、点得到", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "设定卡").click();
  const card = page.locator("[data-world-main]");
  await expect(card).toBeVisible();

  await hoverLineMiddle(page);
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);

  // 量列表栏那一整栏（作者 11-14 批的左侧导航：清单住在常驻的列表栏里，从图标栏 68 右边起、缺省 240）。
  const list = await box(page.locator("[data-list-column]"));
  const side = await box(collab(page));
  const body = await box(page.locator('[data-swap-cell="center"]'));
  expect(Math.round(list.x)).toBe(68);
  // ~~340~~：10-12 起世界观清单和别的页左栏共用 `leftWidth`（作者：「世界观的页面也这样改下啊」），这里没设过，是缺省 ~~232~~ 240。
  expect(Math.round(list.width)).toBe(240);
  expect(Math.round(side.x)).toBe(Math.round(right(list)));
  expect(Math.round(right(side))).toBe(Math.round(body.x));
  expect(Math.round(right(body))).toBe(WIDTH);
  expect(Math.round(body.width)).toBe(SWAPPED);
  // 设定卡看得见：右边那一格正中那一点打到的是设定卡里面的东西。
  const hit = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-world-main]") !== null,
    { x: body.x + body.width / 2, y: body.y + 300 },
  );
  expect(hit).toBe(true);
  // 清单照常点得动：点另一张设定卡，右边换成它。
  // 按行的名字点（10-06 起那一行还挂着分类小标签、关系那一行的 b 端也写着「程录事」，按字点会点到关系上）。
  await page.locator('[data-swap-cell="rail"]').getByRole("button", { name: "程录事", exact: true }).click();
  await expect(card.getByRole("textbox", { name: "设定标题" })).toHaveValue("程录事");
  await page.mouse.move(700, 450);
  await shoot(page, "7-world-swapped.png");
});

test("协作栏换到中间照常用：进一段对话、展开提议卡、滚动、在底栏输入框里打字", async ({ page, world }) => {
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
  await page.addInitScript(() =>
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ panesSwapped: true })),
  );
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // 协作栏在中间那一大块。
  // 左边那一栏量列表栏那一整栏（作者 11-14 批的左侧导航：各页左栏住在常驻的列表栏里，里面那个 `aside` 比它窄 1px——栏右边那条线；栏从图标栏 68 右边起）。
  const tree = await box(page.locator("[data-list-column]"));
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
  // 滚轮落在对话那一片的上沿附近：下半截压着底栏（换过以后输入框在协作栏底下），落在输入框上滚的是输入框。
  await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + 30);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // 输入框在协作栏底下（换过时协作栏在中间），照常能打字。~~协作栏的对话那一片底边垫出底栏那么高~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框是协作栏
  // 最底下自己那一截，不压对话，不用再垫。
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.click();
  await composer.pressSequentially("这一段雨写得太满了");
  await expect(composer).toHaveValue("这一段雨写得太满了");
  const composerBox = await box(composer);
  const sideNow = await box(collab(page));
  expect(composerBox.x).toBeGreaterThanOrEqual(sideNow.x);
  expect(right(composerBox)).toBeLessThanOrEqual(right(sideNow));
  expect(await page.locator("[data-collab-dock]").evaluate((el) => el.closest('[aria-label="统一侧边栏"]') !== null)).toBe(true);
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
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();
  await manuscript.click({ position: { x: 80, y: 40 } });
  await manuscript.pressSequentially("风起");
  await expect(saveStatus(page)).toHaveText("已保存");
  // 左边那一栏量列表栏那一整栏（作者 11-14 批的左侧导航：各页左栏住在常驻的列表栏里，里面那个 `aside` 比它窄 1px——栏右边那条线；栏从图标栏 68 右边起）。
  const tree = await box(page.locator("[data-list-column]"));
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

  // 中间只剩 1440 − 68（图标栏）− 240（列表栏）− 1008 = 124，窄过 520：糊上、inert，里面刚打的字还在。
  expect(Math.round((await box(column)).width)).toBe(WIDTH - Math.round(right(tree)) - 1008);
  const squeezed = await veil(column);
  expect(squeezed.filter).toContain("blur(");
  expect(squeezed.inert).toBe(true);
  await expect(manuscript).toContainText("风起");
  // 点不动：焦点先放到别处，再点在糊着的那一块正文上——不 inert 的话这一下会把焦点放进正文。
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const textBox = await box(manuscript);
  await page.mouse.click(textBox.x + 40, textBox.y + 40);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).not.toBe("章节正文");
  // 输入框在协作栏（右边那一格）最底下。~~底栏挪到协作栏底下、协作栏的滚动区底边垫出底栏那么高~~——作者 11-14（单子 order-collab-layout-abcf · A）：它本来就在那儿，不用挪、不用垫。
  const dock = await box(page.locator("[data-collab-dock]"));
  // 左边差那一道 1px 的分界线。
  expect(Math.abs(dock.x - (WIDTH - 1008))).toBeLessThanOrEqual(1.5);
  expect(dock.height).toBeGreaterThan(0);
  await page.mouse.move(700, 450);
  await shoot(page, "5-center-squeezed-blur.png");

  // 拉回来：右栏 1008 − 700 = 308，中间 ~~900~~ 824：模糊没了、不 inert；点进去打字，存下去。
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

  // 换过位置：右边那一格是正文，拉到 70%，中间的协作栏被挤到 ~~200~~ 124 < 260，糊上；拉回来恢复。
  await hoverLineMiddle(page);
  await swapButton(page).click();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);
  const body = collab(page).locator("[data-collab-body]");
  // 换过去右边那一格是换过时那一个宽（默认 720），拉到 70% 改的也是它；没换时那一个（308）不动。
  expect(Math.round((await box(column)).width)).toBe(SWAPPED);
  await dragLine(page, -900);
  await expect.poll(async () => (await stored(page)).rightWidthSwapped).toBe(1008);
  expect((await stored(page)).rightWidth).toBe(308);
  expect(Math.round((await box(column)).width)).toBe(1008);
  expect((await veil(body)).filter).toContain("blur(");
  expect((await veil(body)).inert).toBe(true);
  expect((await veil(column)).inert).toBe(false);
  // 线和交换按钮不在糊上的那一层里：照样拖得回来。
  expect(await line(page).evaluate((el) => el.closest("[inert]") === null)).toBe(true);
  // 中间那一格（协作栏）糊上了：输入框是协作栏最底下那一截，跟着它一起糊着（~~底栏挪到右边那一格（正文）底下~~，作者 11-14（单子 order-collab-layout-abcf · A））；拉宽就回来。
  expect(Math.abs((await box(page.locator("[data-collab-dock]"))).x - (await box(collab(page))).x)).toBeLessThanOrEqual(1.5);
  expect(await page.locator("[data-collab-dock]").evaluate((el) => el.closest("[inert]") !== null)).toBe(true);
  await page.mouse.move(700, 450);
  await shoot(page, "6-swapped-collab-squeezed-blur.png");
  await dragLine(page, 700);
  await expect.poll(async () => (await veil(body)).inert).toBe(false);
  expect((await veil(body)).filter).toBe("none");
  // 拉回来：输入框照旧在协作栏底下、不糊了。
  const sideBack = await box(collab(page));
  expect(Math.abs((await box(page.locator("[data-collab-dock]"))).x - sideBack.x)).toBeLessThanOrEqual(1.5);
  await expect(collab(page).getByRole("button", { name: "＋ 新对话" }).first()).toBeVisible();
});

const middle = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/** 等两帧：松手带出来的那一下 click、随后的重画都过去了，再问「换没换」。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** 拖的这一刻：按钮正中在哪、亮没亮、它上面的光标；`<body>` 上那两笔；指针（`at`）底下是不是那颗按钮。 */
async function swapButtonNow(page: Page, at: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const button = document.querySelector<HTMLElement>("[data-pane-swap]")!;
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return {
      x: rect.left + rect.width / 2,
      opacity: style.opacity,
      cursor: style.cursor,
      bodyCursor: document.body.style.cursor,
      bodySelect: document.body.style.userSelect,
      underPointer: document.elementFromPoint(x, y)?.closest("[data-pane-swap]") === button,
    };
  }, at);
}

/**
 * 按住那颗交换按钮左右拖（作者 2026-10-20：「是对方理解有误，以为应该拖住按钮。你应该改成按住按钮也能拖动」）。量画出来的宽度（协作栏 /
 * 正文那一列的盒子），不只读 `aria-valuenow`；拖到一半问按钮跟没跟着线、亮没亮；松手那一刻鼠标还在按钮上，问换没换。
 */
test("按住线中间那颗交换按钮左右拖 = 拖线：宽度跟手、按钮跟着线走一直亮着、松手不交换、刷新还在；挪 2px 松手照旧是点击、换过去；换过位置按住它拖的是换过时那一个宽度", async ({
  page,
}) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(Math.round((await box(collab(page))).width)).toBe(DEFAULT_RIGHT);

  // 1. 指到线上让按钮出来，按住按钮正中往左拖：协作栏跟手变宽，按钮跟着线走、一直亮着，`<body>` 上那两笔，按钮上的光标是拖的那种。
  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  await expect(swapButton(page)).toHaveAttribute("title", "把协作栏换到中间（按住左右拖可调宽度）");
  await expect(swapButton(page)).toHaveAccessibleName("把协作栏换到中间");
  const start = middle(await box(swapButton(page)));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 60, start.y, { steps: 6 });
  expect(Math.round((await box(collab(page))).width)).toBe(DEFAULT_RIGHT + 60);
  let now = await swapButtonNow(page, { x: start.x - 60, y: start.y });
  expect(Math.abs(now.x - (start.x - 60))).toBeLessThanOrEqual(1);
  expect(Math.abs(now.x - middle(await box(line(page))).x)).toBeLessThanOrEqual(1);
  expect(now.opacity).toBe("1");
  expect(now.cursor).toBe("col-resize");
  expect(now.bodyCursor).toBe("col-resize");
  expect(now.bodySelect).toBe("none");
  await page.screenshot({
    path: resolve(SHOTS, "8-drag-swap-button.png"),
    clip: { x: start.x - 60 - 120, y: start.y - 60, width: 240, height: 120 },
    animations: "disabled",
  });
  // 往右拖过了头（协作栏夹在最窄 260，线不跟了，指针跑出按钮好远）：按钮停在线上、照样亮着。
  await page.mouse.move(start.x + 250, start.y, { steps: 6 });
  expect(Math.round((await box(collab(page))).width)).toBe(260);
  now = await swapButtonNow(page, { x: start.x + 250, y: start.y });
  expect(now.underPointer).toBe(false);
  // 线（和按钮）骑在协作栏的左边上：比协作栏的 x 多出那 1px 边线的一半上下，按线的正中比。
  expect(Math.abs(now.x - middle(await box(line(page))).x)).toBeLessThanOrEqual(1);
  expect(Math.abs(middle(await box(line(page))).x - (WIDTH - 260))).toBeLessThanOrEqual(2);
  expect(now.opacity).toBe("1");
  // 拖回到往左 120 处松手：这一刻鼠标还在按钮上（它跟着线回来了）——松手带出来的 click 不交换。
  await page.mouse.move(start.x - 120, start.y, { steps: 6 });
  expect((await swapButtonNow(page, { x: start.x - 120, y: start.y })).underPointer).toBe(true);
  await page.mouse.up();
  await settle(page);
  expect((await stored(page)).panesSwapped ?? false).toBe(false);
  const widened = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(widened.side.width)).toBe(DEFAULT_RIGHT + 120);
  expect(Math.round(right(widened.side))).toBe(WIDTH);
  expect(Math.round(right(widened.column))).toBe(Math.round(widened.side.x));
  expect((await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 120);
  now = await swapButtonNow(page, { x: start.x - 120, y: start.y });
  expect(now.cursor).toBe("pointer");
  expect(now.bodyCursor).toBe("");
  expect(now.bodySelect).toBe("");
  // 松手以后照旧：鼠标离开线就藏。
  await page.mouse.move(700, 450);
  await expect(swapButton(page)).toHaveCSS("opacity", "0");
  // 刷新还在。
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(Math.round((await box(collab(page))).width)).toBe(DEFAULT_RIGHT + 120);

  // 2. 按住按钮挪 2px 就松手：还是点击，照旧换过去；宽度一个像素没动、`<body>` 没写过。
  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  const tap = middle(await box(swapButton(page)));
  await page.mouse.move(tap.x, tap.y);
  await page.mouse.down();
  await page.mouse.move(tap.x + 2, tap.y);
  expect((await swapButtonNow(page, { x: tap.x + 2, y: tap.y })).bodyCursor).toBe("");
  expect(Math.round((await box(collab(page))).width)).toBe(DEFAULT_RIGHT + 120);
  await page.mouse.up();
  await expect.poll(async () => (await stored(page)).panesSwapped).toBe(true);
  expect((await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 120);
  expect(Math.round((await box(writeColumn(page))).width)).toBe(SWAPPED);
  await expect(swapButton(page)).toHaveAttribute("title", "把协作栏换回右边（按住左右拖可调宽度）");

  // 3. 换过位置：线跳到正文那一列（右边那一格）的左边。按住按钮往左拖 120：拖的是换过时那一个宽度，符号照线上那条（往左拖右边那一格
  // 变宽）；没换时那一个不动。松手时鼠标还在按钮上：不换回去。
  await page.mouse.move(700, 450);
  await hoverLineMiddle(page);
  await expect(swapButton(page)).toHaveCSS("opacity", "1");
  const back = middle(await box(swapButton(page)));
  expect(Math.abs(back.x - (WIDTH - SWAPPED))).toBeLessThanOrEqual(2);
  await page.mouse.move(back.x, back.y);
  await page.mouse.down();
  await page.mouse.move(back.x - 120, back.y, { steps: 6 });
  expect(Math.round((await box(writeColumn(page))).width)).toBe(SWAPPED + 120);
  expect((await swapButtonNow(page, { x: back.x - 120, y: back.y })).underPointer).toBe(true);
  await page.mouse.up();
  await settle(page);
  expect((await stored(page)).panesSwapped).toBe(true);
  expect((await stored(page)).rightWidthSwapped).toBe(SWAPPED + 120);
  expect((await stored(page)).rightWidth).toBe(DEFAULT_RIGHT + 120);
  const dragged = { side: await box(collab(page)), column: await box(writeColumn(page)) };
  expect(Math.round(dragged.column.width)).toBe(SWAPPED + 120);
  expect(Math.round(right(dragged.column))).toBe(WIDTH);
  expect(Math.round(right(dragged.side))).toBe(Math.round(dragged.column.x));
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(Math.round((await box(writeColumn(page))).width)).toBe(SWAPPED + 120);
});
