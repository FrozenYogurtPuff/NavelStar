import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗压在谁上面、在谁下面（CONTROL 09-30：「浮窗是作者自己摆的，它压在页面上这些常驻的浮层上面（协作栏、live 胶囊、浮窗按钮、
 * 协作按钮），但在所有『临时弹出、要作者当下处理』的东西下面」；几档在 `src/layers.ts`）。
 *
 * 从前浮窗那一层在协作栏、live 胶囊底下：浮窗右上角的 ↗ 挪到胶囊底下就点不到，拉低了右下角的缩放角压在协作栏底下拖不动。
 *
 * 判据量的是**那一点上最上面的是谁**（`document.elementFromPoint`），不是读类名——类名只是意图，层叠上下文一套错，类名对着也照样被盖住。
 * 每一处先断「真的叠上了」（那一点同时在两样东西的框里），不然问的是两处没叠着的地方，怎么改都绿。再用真鼠标点 ↗、拖缩放角。
 *
 * 不拦网络（README 第 1 条）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/float-layers");

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const center = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const inside = (p: Point, b: Box) => p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height;

/** 真鼠标：按下、分几步挪过去、松手。 */
async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const list = (page: Page) => page.locator("[data-float-list]");
const frame = (page: Page, windowId: string) => page.locator(`[data-float-window="${windowId}"]`);
const allFrames = (page: Page) => page.locator("[data-float-window]");

/** 鼠标先挪到右栏正中（那里没有会悬停弹出的东西），再悬停到浮窗按钮上。 */
async function openList(page: Page) {
  await page.mouse.move(1300, 450);
  await expect(list(page)).toBeHidden();
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
}

async function newWindow(page: Page): Promise<string> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await openList(page);
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  await expect(allFrames(page)).toHaveCount(before.length + 1);
  const after = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  const created = after.find((one) => !before.includes(one));
  if (created == null) throw new Error("没有多出一个窗口");
  await page.mouse.move(1300, 450);
  return created;
}

/** 从目录在这一页开一张卡（同 `float-cards.spec.ts`）。 */
async function openFromDirectory(win: Locator, key: string) {
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="${key}"]`);
  if ((await row.count()) === 0) await win.locator(`[data-float-sidebar] [data-row-id="group:${key.split(":")[0]}"]`).click();
  await row.click();
  await expect(win.locator(`[data-float-body] [data-card="${key}"]`)).toBeVisible();
}

const revealOf = (win: Locator) => win.locator("[data-float-reveal]");
const cornerOf = (win: Locator) => win.locator('[data-float-resize="bottom-right"]');

/**
 * 把窗口摆成：右上角 ↗ 的中心落在 `revealAt`，右下角缩放角的中心落在 `cornerY` 那一条横线上（横向跟着 ↗：窗口右沿不动）。
 * 先按住标签条右边的空白挪位置，再拖缩放角改高度——两下都起在没被别的东西压着的地方。
 */
async function place(page: Page, win: Locator, revealAt: Point, cornerY: number) {
  const start = await box(win);
  const reveal = center(await box(revealOf(win)));
  const right = revealAt.x + (start.x + start.width - reveal.x);
  const top = revealAt.y - (reveal.y - start.y);
  const blank = center(await box(win.locator("[data-float-drag]")));
  await drag(page, blank, { x: blank.x + (right - start.width - start.x), y: blank.y + (top - start.y) });
  const corner = center(await box(cornerOf(win)));
  await drag(page, corner, { x: corner.x, y: cornerY });
  await page.mouse.move(1300, 450);
}

/**
 * `at` 那一点上最上面的那个元素，是不是在 `selector` 那一个里面（选第一个）。不是的话交回它是谁，红的时候看得出被谁压着。
 */
async function topmostIs(page: Page, at: Point, selector: string): Promise<string> {
  return page.evaluate(
    ({ at, selector }) => {
      const target = document.querySelector(selector);
      if (target === null) return `找不到 ${selector}`;
      const hit = document.elementFromPoint(at.x, at.y);
      if (hit !== null && target.contains(hit)) return "yes";
      return `no: ${hit?.outerHTML.slice(0, 160) ?? "null"}`;
    },
    { at, selector },
  );
}

/** 开着的那个框（`role="dialog"`）那一整层——遮罩连同框——是不是 `at` 那一点上最上面的。 */
async function dialogLayerOnTop(page: Page, dialog: Locator, at: Point): Promise<string> {
  return dialog.evaluate((node, at) => {
    const layer = node.parentElement ?? node;
    const hit = document.elementFromPoint(at.x, at.y);
    if (hit !== null && layer.contains(hit)) return "yes";
    return `no: ${hit?.outerHTML.slice(0, 160) ?? "null"}`;
  }, at);
}

/** 点亮 live 胶囊：发一句话、放行闸（同 `live-capsule-float.spec.ts`）。 */
async function lightTheCapsule(page: Page, lit: World) {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.fill("请分两步处理这一段");
  await page.getByRole("button", { name: "发送" }).click();
  await lit.waitForGate!();
  lit.releaseGate!();
  await expect(page.locator("[data-live-capsule]")).toBeVisible({ timeout: 30_000 });
}

test("浮窗压在 live 胶囊和底部协作栏上面：↗ 和缩放角那一点上是浮窗自己的，真鼠标点得到 ↗、拖得动缩放角；胶囊底下弹出的拖动条又压在浮窗上", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const lit = await startGatedWorld();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(lit.baseURL);
  await lightTheCapsule(page, lit);
  // 前提：这一档胶囊是浮着的（够宽）——浮着的那一枚才是「常驻的浮层」，占一行时它就是页面里的一行。
  await expect(page.locator("[data-live-capsule-float]")).toHaveCount(1);
  const capsule = page.locator("[data-live-capsule]");
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });

  const id = await newWindow(page);
  const win = frame(page, id);
  await openFromDirectory(win, "concept:k1");
  const capsuleBox = await box(capsule);
  const composerBox = await box(composer);
  await place(page, win, center(capsuleBox), center(composerBox).y);

  // —— 真的叠上了：↗ 那一点在胶囊里，缩放角那一点在协作栏的输入框里。——
  const reveal = center(await box(revealOf(win)));
  const corner = center(await box(cornerOf(win)));
  expect(inside(reveal, await box(capsule)), "↗ 没摆进胶囊里").toBe(true);
  expect(inside(corner, await box(composer)), "缩放角没摆进协作栏的输入框里").toBe(true);

  // —— 那两点上最上面的是浮窗自己的那颗 ↗、那个角。——
  expect(await topmostIs(page, reveal, `[data-float-window="${id}"] [data-float-reveal]`)).toBe("yes");
  expect(await topmostIs(page, corner, `[data-float-window="${id}"] [data-float-resize="bottom-right"]`)).toBe("yes");
  // 截图前等新建时亮的那一圈褪掉（`FLASH_MS`），截的是平常的样子。
  await expect(win).not.toHaveAttribute("data-flash", "");
  await page.screenshot({ path: resolve(SHOTS, "1-float-over-capsule-and-dock.png"), animations: "disabled" });

  // —— 真鼠标拖缩放角（它压在协作栏上）：窗口跟着变大小。——
  const before = await box(win);
  await drag(page, corner, { x: corner.x + 30, y: corner.y - 40 });
  const after = await box(win);
  expect(Math.abs(after.width - (before.width + 30))).toBeLessThanOrEqual(2);
  expect(Math.abs(after.height - (before.height - 40))).toBeLessThanOrEqual(2);
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);

  // —— 真鼠标点 ↗（它压在胶囊上）：主界面打开这张卡——世界观页、沈砚。——
  const revealNow = center(await box(revealOf(win)));
  expect(inside(revealNow, await box(capsule)), "拖完缩放角 ↗ 跑出了胶囊").toBe(true);
  await page.mouse.click(revealNow.x, revealNow.y);
  await expect(page.getByRole("textbox", { name: "设定标题" })).toHaveValue("沈砚");
  await expect(win).toBeVisible();

  // —— 胶囊底下弹出来的拖动条：临时弹出，压在浮窗上。窗口挪开让出计数那一格（鼠标要指得到它），但仍盖着拖动条要出来的那一块。——
  const count = capsule.locator("[data-live-count]");
  const countBox = await box(count);
  const winBox = await box(win);
  const blank = center(await box(win.locator("[data-float-drag]")));
  await drag(page, blank, { x: blank.x + (countBox.x + countBox.width + 12 - winBox.x), y: blank.y });
  await page.mouse.move(1300, 450);
  const moved = await box(win);
  expect(moved.x).toBeGreaterThan(countBox.x + countBox.width);
  // 窗口这时压着胶囊的右半截：胶囊上那一点是浮窗的。
  const capsuleNow = await box(capsule);
  const onCapsule = { x: moved.x + 12, y: capsuleNow.y + capsuleNow.height / 2 };
  expect(inside(onCapsule, capsuleNow)).toBe(true);
  expect(await topmostIs(page, onCapsule, `[data-float-window="${id}"]`)).toBe("yes");

  await count.hover();
  const scrubber = page.locator("[data-live-scrubber]");
  await expect(scrubber).toBeVisible();
  const scrubberBox = await box(scrubber);
  const onScrubber = { x: Math.max(scrubberBox.x, moved.x) + 16, y: scrubberBox.y + scrubberBox.height / 2 };
  expect(inside(onScrubber, scrubberBox) && inside(onScrubber, moved), "拖动条和浮窗没叠上").toBe(true);
  expect(await topmostIs(page, onScrubber, "[data-live-scrubber]")).toBe("yes");
  await page.screenshot({ path: resolve(SHOTS, "3-capsule-scrubber-over-float.png"), animations: "disabled" });

  // 拖动条收了，胶囊落回浮窗底下。
  await page.mouse.move(1300, 450);
  await expect(scrubber).toBeHidden();
  expect(await topmostIs(page, onCapsule, `[data-float-window="${id}"]`)).toBe("yes");
});

/** 作品菜单 →「项目设置」开设置框；交回那个框。 */
async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog");
  await expect(settings).toBeVisible();
  return settings;
}

/** Esc 关设置框；开框时作品菜单不收（关框时焦点还回那一行，见 `VariantA` 那一段），自己收掉——它盖着右栏上头。 */
async function closeSettings(page: Page, settings: Locator) {
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "作品菜单" }).click();
  await expect(page.getByRole("button", { name: "项目设置" })).toBeHidden();
}

test("临时弹出的东西压在浮窗上：设置框、选择框（同一处）、浮窗按钮悬停出来的列表、顶栏作品菜单", async ({ page }) => {
  const world = await startSampleWorld();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });

  // 摆在同一处：↗ 在顶上正中（胶囊浮着时的位置），缩放角压在协作栏的输入框上。
  const id = await newWindow(page);
  const win = frame(page, id);
  await openFromDirectory(win, "concept:k1");
  await place(page, win, { x: 720, y: 100 }, center(await box(composer)).y);
  let reveal = center(await box(revealOf(win)));
  const corner = center(await box(cornerOf(win)));
  expect(inside(corner, await box(composer))).toBe(true);
  const ownReveal = `[data-float-window="${id}"] [data-float-reveal]`;
  const ownCorner = `[data-float-window="${id}"] [data-float-resize="bottom-right"]`;
  expect(await topmostIs(page, reveal, ownReveal)).toBe("yes");
  expect(await topmostIs(page, corner, ownCorner)).toBe("yes");

  // —— 设置框（模态框）：那两点上最上面的是它那一层。——
  let settings = await openSettings(page);
  expect(await dialogLayerOnTop(page, settings, reveal)).toBe("yes");
  expect(await dialogLayerOnTop(page, settings, corner)).toBe("yes");
  await closeSettings(page, settings);

  // —— 选择框（`PickerHost`）：从「上下文」里「＋ 添加正文」开。——
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const context = page.getByRole("region", { name: "上下文" });
  if (!(await context.isVisible())) {
    const current = sidebar.locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await sidebar.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(context).toBeVisible();
  const toggle = context.getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await context.getByRole("button", { name: "＋ 添加正文", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "添加哪一章正文" });
  await expect(picker).toBeVisible();
  expect(await dialogLayerOnTop(page, picker, reveal)).toBe("yes");
  expect(await dialogLayerOnTop(page, picker, corner)).toBe("yes");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  // 框都关了：那两点又是浮窗自己的。
  expect(await topmostIs(page, corner, ownCorner)).toBe("yes");
  expect(await topmostIs(page, reveal, ownReveal)).toBe("yes");

  // —— 浮窗按钮悬停出来的列表：按钮没被盖住，列表弹出来那一块压着窗口。——
  const winBox = await box(win);
  await openList(page);
  const listBox = await box(list(page));
  const onList = { x: Math.max(listBox.x, winBox.x) + 16, y: listBox.y + listBox.height / 2 };
  expect(inside(onList, listBox) && inside(onList, winBox), "列表和浮窗没叠上").toBe(true);
  expect(await topmostIs(page, onList, "[data-float-list]")).toBe("yes");
  // 列表收了，按钮那一格落回去：那一点又是浮窗的。
  await page.mouse.move(1300, 450);
  await expect(list(page)).toBeHidden();
  expect(await topmostIs(page, onList, `[data-float-window="${id}"]`)).toBe("yes");

  // —— 截图：往左拉宽（拖左边，右沿、底边不动），设置框开着时窗口左半截露在遮罩底下，看得出框压着它。宽过 520 之后卡片顶上那一条换成宽的
  // 那一种（↗ 前面多出「在主界面打开」几个字），↗ 往左挪了一截——重新量一次，还在顶上正中那一带；缩放角不动。——
  const edge = center(await box(win.locator('[data-float-resize="left"]')));
  await drag(page, edge, { x: edge.x - 360, y: edge.y });
  await page.mouse.move(1300, 450);
  expect(center(await box(cornerOf(win)))).toEqual(corner);
  reveal = center(await box(revealOf(win)));
  expect(Math.abs(reveal.x - 720)).toBeLessThan(60);
  expect(await topmostIs(page, reveal, ownReveal)).toBe("yes");
  settings = await openSettings(page);
  expect(await dialogLayerOnTop(page, settings, reveal)).toBe("yes");
  expect(await dialogLayerOnTop(page, settings, corner)).toBe("yes");
  await page.mouse.move(1300, 450);
  await page.screenshot({ path: resolve(SHOTS, "2-modal-over-float.png"), animations: "disabled" });
  await closeSettings(page, settings);

  // —— 顶栏「作品菜单」（下拉菜单）：窗口挪到右上角、压着菜单弹出来的那一块（按钮本身露着），菜单开着时那一块是菜单的。——
  const menuButton = page.getByRole("button", { name: "作品菜单" });
  const buttonBox = await box(menuButton);
  const start = await box(win);
  const grip = center(await box(win.locator("[data-float-drag]")));
  await drag(page, grip, { x: grip.x + (1440 - start.x), y: grip.y + (buttonBox.y + buttonBox.height + 8 - start.y) });
  await page.mouse.move(1300, 600);
  const cornerWin = await box(win);
  expect(cornerWin.y).toBeGreaterThan(buttonBox.y + buttonBox.height);
  await menuButton.click();
  const menu = page.getByRole("button", { name: "项目设置" }).locator("..");
  await expect(menu).toBeVisible();
  const menuBox = await box(menu);
  const onMenu = { x: Math.max(menuBox.x, cornerWin.x) + 16, y: menuBox.y + menuBox.height / 2 };
  expect(inside(onMenu, menuBox) && inside(onMenu, cornerWin), "作品菜单和浮窗没叠上").toBe(true);
  expect(await menu.evaluate((node, at) => {
    const hit = document.elementFromPoint(at.x, at.y);
    return hit !== null && node.contains(hit) ? "yes" : `no: ${hit?.outerHTML.slice(0, 160) ?? "null"}`;
  }, onMenu)).toBe("yes");
  await menuButton.click();
  await expect(menu).toBeHidden();
  expect(await topmostIs(page, onMenu, `[data-float-window="${id}"]`)).toBe("yes");
});
