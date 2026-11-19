import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { closeContextCard, openContextCard } from "./lib/contextCard";
import { openMore, pinRail, railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * 浮窗压在谁上面、在谁下面（CONTROL 09-30：「浮窗是作者自己摆的，它压在页面上这些常驻的浮层上面（协作栏、live 胶囊、浮窗按钮、
 * 协作按钮），但在所有『临时弹出、要作者当下处理』的东西下面」；几档在 `src/layers.ts`）。~~live 胶囊~~ 2026-10-05 并进协作栏那张
 * live 卡的抬头，~~侧栏是页面本身，浮窗照样压着它~~——作者 2026-10-14 又挪到页面顶上的胶囊条（副标题那一行，顶栏是页面本身，浮窗照样压着它）；
 * 它上面计数悬停出来的拖动条是临时弹出的，压着浮窗。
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

const list = (page: Page) => page.locator("[data-float-list]");
const frame = (page: Page, windowId: string) => page.locator(`[data-float-window="${windowId}"]`);
const allFrames = (page: Page) => page.locator("[data-float-window]");

/** 悬停浮窗按钮之前鼠标先停在右栏正中（那里没有会悬停弹出的东西）。 */
const REST = { x: 1300, y: 450 };

async function newWindow(page: Page): Promise<string> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await (await openFloatList(page, REST)).getByRole("button", { name: /新建窗口/ }).click();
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

/** 点亮 live：发一句话、放行闸（同 `live-capsule-float.spec.ts`）。亮了 = 胶囊条上出现导航（~~协作栏那张卡的抬头上~~、~~浮着的胶囊~~）。 */
async function lightLive(page: Page, lit: World) {
  await railItem(page, "正文").click();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.fill("请分两步处理这一段");
  await page.getByRole("button", { name: "发送" }).click();
  await lit.waitForGate!();
  lit.releaseGate!();
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
}

/*
  ~~浮窗压在 live 胶囊和底部协作栏上面：↗ 和缩放角那一点上是浮窗自己的……胶囊底下弹出的拖动条又压在浮窗上~~——2026-10-05 胶囊并进协作栏
  那张 live 卡的抬头。这一条守的东西不变，对象换成那张卡：浮窗压在它上面（↗ 摆在抬头那一行上照样点得到），它抬头上弹出来的拖动条又压在
  浮窗上（`popup` > `float`，拖动条 portal 到 `<body>`，不被协作栏裁掉）。作者 2026-10-14 胶囊又挪到页面顶上的胶囊条，对象跟着换成它，守的东西照旧。
*/
test("浮窗压在胶囊条和底部协作栏上面：↗ 和缩放角那一点上是浮窗自己的，真鼠标点得到 ↗、拖得动缩放角；胶囊条上弹出的拖动条又压在浮窗上", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const lit = await startGatedWorld();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(lit.baseURL);
  await lightLive(page, lit);
  const head = page.getByRole("group", { name: "审阅提议导航" });
  // 前提：只有一份，~~在协作栏那张卡里~~——作者 2026-10-14 挪到页面顶上，在副标题那一行里（胶囊条，`LiveBar`）。顶栏没有自己的层级，浮窗照样压着它。
  await expect(page.getByRole("group", { name: "审阅提议导航" })).toHaveCount(1);
  await expect(page.locator("[data-collab-head]").getByRole("group", { name: "审阅提议导航" })).toHaveCount(1);
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });

  const id = await newWindow(page);
  const win = frame(page, id);
  await openFromDirectory(win, "concept:k1");

  /*
    ~~一次摆好：↗ 压在胶囊上、缩放角压在协作栏的输入框上~~——胶囊在顶上正中、输入框在中间那一列底下，两样上下对得齐；卡在右栏、输入框
    在中间，一扇窗的右沿对不齐两处。分两次摆：先让缩放角压在输入框上，再让 ↗ 压在胶囊条上（~~卡的抬头上~~）。
  */
  // —— 一、缩放角压在底部协作栏的输入框上：那一点上是浮窗自己的角，真鼠标拖得动。——
  const composerBox = await box(composer);
  await place(page, win, { x: center(composerBox).x, y: 200 }, center(composerBox).y);
  const corner = center(await box(cornerOf(win)));
  expect(inside(corner, await box(composer)), "缩放角没摆进协作栏的输入框里").toBe(true);
  expect(await topmostIs(page, corner, `[data-float-window="${id}"] [data-float-resize="bottom-right"]`)).toBe("yes");
  const before = await box(win);
  await drag(page, corner, { x: corner.x + 30, y: corner.y - 40 });
  const after = await box(win);
  expect(Math.abs(after.width - (before.width + 30))).toBeLessThanOrEqual(2);
  expect(Math.abs(after.height - (before.height - 40))).toBeLessThanOrEqual(2);
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);

  /*
    —— 二、窗口压在胶囊条上（~~↗ 摆在胶囊条上~~）：胶囊条上被窗口盖着的那一点是浮窗自己的；↗ 也是浮窗自己的，真鼠标点得到。——
    ~~把 ↗ 摆进胶囊条~~：作者 11-14 批的左侧导航把胶囊条挪进协作栏最上面那一行、贴着窗口顶（36 高）；浮窗上沿不出窗口顶 16px、↗ 在标签条
    下面一行（离窗口上沿 48），摆不进去。照旧按「↗ 对着胶囊条正中」去摆，上沿被夹住，窗口顶上那一截压着胶囊条。
  */
  const headBox = await box(head);
  await place(page, win, center(headBox), headBox.y + headBox.height + 260);
  const covering = await box(win);
  const overlapTop = Math.max(covering.y, headBox.y);
  const overlapBottom = Math.min(covering.y + covering.height, headBox.y + headBox.height);
  expect(overlapBottom - overlapTop, `窗口没压到胶囊条：${JSON.stringify({ covering, headBox })}`).toBeGreaterThan(4);
  const onHeadFirst = { x: center(headBox).x, y: (overlapTop + overlapBottom) / 2 };
  expect(inside(onHeadFirst, covering), "胶囊条正中那一点不在窗口上").toBe(true);
  expect(await topmostIs(page, onHeadFirst, `[data-float-window="${id}"]`)).toBe("yes");
  const reveal = center(await box(revealOf(win)));
  expect(await topmostIs(page, reveal, `[data-float-window="${id}"] [data-float-reveal]`)).toBe("yes");
  // 截图前等新建时亮的那一圈褪掉（`FLASH_MS`），截的是平常的样子。
  await expect(win).not.toHaveAttribute("data-flash", "");
  await page.screenshot({ path: resolve(SHOTS, "1-float-over-live-card.png"), animations: "disabled" });

  // 主界面打开这张卡——世界观页、沈砚。
  await page.mouse.click(reveal.x, reveal.y);
  await expect(page.getByRole("textbox", { name: "设定标题" })).toHaveValue("沈砚");
  await expect(win).toBeVisible();
  // 换到世界观页，胶囊条还在（只有一份）。
  await expect(head).toHaveCount(1);

  /*
    —— 胶囊条上弹出来的拖动条：临时弹出，压在浮窗上。——
    窗口挪到计数左边（鼠标要指得到计数），右沿离计数 12px、上沿比计数高一截：拖动条从计数正下方、以计数中线为轴往两边伸，左半截就落在
    窗口上。世界观页上协作那一格摆得和创作页不一样高，所以这里现量。
  */
  const count = head.locator("[data-live-count]");
  const countBox = await box(count);
  const winBox = await box(win);
  const blank = center(await box(win.locator("[data-float-drag]")));
  const dx = countBox.x - 12 - (winBox.x + winBox.width);
  const dy = countBox.y - 40 - winBox.y;
  await drag(page, blank, { x: blank.x + dx, y: blank.y + dy });
  await page.mouse.move(1300, 450);
  const moved = await box(win);
  expect(moved.x + moved.width).toBeLessThan(countBox.x);
  // 窗口这时压着胶囊条的左半截：胶囊条上那一点是浮窗的。
  const headNow = await box(head);
  const onHead = { x: moved.x + moved.width - 12, y: headNow.y + headNow.height / 2 };
  expect(inside(onHead, headNow), JSON.stringify({ moved, headNow })).toBe(true);
  expect(await topmostIs(page, onHead, `[data-float-window="${id}"]`)).toBe("yes");

  await count.hover();
  const scrubber = page.locator("[data-live-scrubber]");
  await expect(scrubber).toBeVisible();
  const scrubberBox = await box(scrubber);
  const onScrubber = { x: scrubberBox.x + 16, y: scrubberBox.y + scrubberBox.height / 2 };
  expect(inside(onScrubber, scrubberBox) && inside(onScrubber, moved), JSON.stringify({ scrubberBox, moved })).toBe(true);
  expect(await topmostIs(page, onScrubber, "[data-live-scrubber]")).toBe("yes");
  await page.screenshot({ path: resolve(SHOTS, "3-live-card-scrubber-over-float.png"), animations: "disabled" });

  // 拖动条收了，胶囊条上那一点还是浮窗的。
  await page.mouse.move(1300, 450);
  await expect(scrubber).toBeHidden();
  expect(await topmostIs(page, onHead, `[data-float-window="${id}"]`)).toBe("yes");
});

/**
 * 开一个模态框；交回那个框。~~作品菜单 →「项目设置」开设置框~~——作者 11-15「设置也做成全局页面吧」：书里的设置是一页、不弹框了。模态框那一层换成
 * 「更多」→「导出 / 导入作品包…」那一个（同一层 `LAYER.modal`，同一种遮罩），问的还是「模态框压在浮窗上」。
 */
async function openModal(page: Page): Promise<Locator> {
  await openMore(page, "导出 / 导入作品包…");
  const modal = page.getByRole("dialog", { name: "导出 / 导入作品包" });
  await expect(modal).toBeVisible();
  return modal;
}

/** 点框上的关闭（~~Esc 关设置框~~）。 */
async function closeModal(page: Page, modal: Locator) {
  await modal.getByRole("button", { name: "关闭导出 / 导入作品包" }).click();
  await expect(modal).toBeHidden();
}

test("临时弹出的东西压在浮窗上：模态框（作品包）、选择框（同一处）、浮窗按钮悬停出来的列表、顶栏作品菜单", async ({ page }) => {
  // 下面把浮窗挪到「列表往右弹出来的那一块」底下（竖着在左时那一块在列表栏上）：11-19 起图标栏缺省在上，列表往下弹、那一块贴着顶上，照这一套挪过去窗口会盖住图标栏、
  // 悬停不到「浮窗」那一颗。这一条守的是层级（弹出的压在浮窗上），钉在左边、判据不改；在上时列表压着浮窗另在 rail-position.spec.ts（开着浮窗量列表每一行最上面是它）。
  await pinRail(page, "left");
  const world = await startSampleWorld();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });

  // 摆在同一处：↗ 在顶上，缩放角压在协作栏的输入框上。~~↗ 在顶上正中（x 720，从前 live 胶囊浮着时的位置）~~——输入框 11-14 起在右边协作栏最底下
  // （作者，单子 order-collab-layout-abcf · A）：窗口右下那个缩放角摆到输入框左边沿往里一点，窗口往左铺在中间那一栏上，不盖住输入框上面那一排
  // 标签和协作栏里那张「上下文」卡（下面要从那儿开选择框）。
  const id = await newWindow(page);
  const win = frame(page, id);
  await openFromDirectory(win, "concept:k1");
  const box0 = await box(composer);
  const cornerToReveal = center(await box(cornerOf(win))).x - center(await box(revealOf(win))).x;
  await place(page, win, { x: box0.x + 8 - cornerToReveal, y: 100 }, center(box0).y);
  let reveal = center(await box(revealOf(win)));
  const corner = center(await box(cornerOf(win)));
  expect(inside(corner, await box(composer))).toBe(true);
  const ownReveal = `[data-float-window="${id}"] [data-float-reveal]`;
  const ownCorner = `[data-float-window="${id}"] [data-float-resize="bottom-right"]`;
  expect(await topmostIs(page, reveal, ownReveal)).toBe("yes");
  expect(await topmostIs(page, corner, ownCorner)).toBe("yes");

  // —— 模态框（~~设置框~~，11-15 起换成作品包那一个）：那两点上最上面的是它那一层。——
  let modal = await openModal(page);
  expect(await dialogLayerOnTop(page, modal, reveal)).toBe("yes");
  expect(await dialogLayerOnTop(page, modal, corner)).toBe("yes");
  await closeModal(page, modal);

  // —— 选择框（`PickerHost`）：从「上下文」里「＋ 添加正文」开。——
  // 上下文弹窗（第二期 2d：输入框上面那一行点「共 N 项」，`lib/contextCard.ts`），选择框开在它上面。
  const context = await openContextCard(page);
  await context.getByRole("button", { name: "＋ 添加正文", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "添加哪一章正文" });
  await expect(picker).toBeVisible();
  expect(await dialogLayerOnTop(page, picker, reveal)).toBe("yes");
  expect(await dialogLayerOnTop(page, picker, corner)).toBe("yes");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  // Esc 只收选择框，上下文弹窗还开着（它也是盖在整页上的一层，第二期 2d）：关上它。
  await closeContextCard(page);
  // 框都关了：那两点又是浮窗自己的。
  expect(await topmostIs(page, corner, ownCorner)).toBe("yes");
  expect(await topmostIs(page, reveal, ownReveal)).toBe("yes");

  /*
    —— 浮窗按钮悬停出来的列表：按钮没被盖住，列表弹出来那一块压着窗口。~~按钮没拖过时在章树右边，列表往上弹正好叠到窗口左半截~~；~~10-12 起
    先把按钮拖到窗口左边、紧挨着它，列表往上、往右弹，压着窗口左半截~~——作者 11-14 批的左侧导航：按钮是图标栏里一项、不能拖，列表往右弹在
    列表栏上面。反过来：先看列表弹在哪，把窗口挪过去压在那一块底下（左上角离列表左边 40、比列表顶高 40），量完挪回原处，后面照旧。——
  */
  const home = await box(win);
  await openFloatList(page, REST);
  const listAt = await box(list(page));
  await page.mouse.move(REST.x, REST.y);
  await expect(list(page)).toBeHidden();
  const grab = center(await box(win.locator("[data-float-drag]")));
  await drag(page, grab, { x: grab.x + (listAt.x + 40 - home.x), y: grab.y + (listAt.y - 40 - home.y) });
  await page.mouse.move(REST.x, REST.y);
  const winBox = await box(win);
  await openFloatList(page, REST);
  const listBox = await box(list(page));
  const onList = { x: Math.max(listBox.x, winBox.x) + 16, y: listBox.y + listBox.height / 2 };
  expect(inside(onList, listBox) && inside(onList, winBox), "列表和浮窗没叠上").toBe(true);
  expect(await topmostIs(page, onList, "[data-float-list]")).toBe("yes");
  // 列表收了，按钮那一格落回去：那一点又是浮窗的。
  await page.mouse.move(1300, 450);
  await expect(list(page)).toBeHidden();
  expect(await topmostIs(page, onList, `[data-float-window="${id}"]`)).toBe("yes");
  // 挪回原处：后面量缩放角、↗ 用的是原来那几个点。
  const away = await box(win);
  const grabBack = center(await box(win.locator("[data-float-drag]")));
  await drag(page, grabBack, { x: grabBack.x + (home.x - away.x), y: grabBack.y + (home.y - away.y) });
  await page.mouse.move(REST.x, REST.y);
  expect(await box(win)).toEqual(home);

  // —— 截图：往左拉宽（拖左边，右沿、底边不动），模态框开着时窗口左半截露在遮罩底下，看得出框压着它。宽过 520 之后卡片顶上那一条换成宽的
  // 那一种（↗ 前面多出「在主界面打开」几个字），↗ 往左挪了一截——重新量一次，还在顶上正中那一带；缩放角不动。——
  const edge = center(await box(win.locator('[data-float-resize="left"]')));
  await drag(page, edge, { x: edge.x - 360, y: edge.y });
  await page.mouse.move(1300, 450);
  expect(center(await box(cornerOf(win)))).toEqual(corner);
  // ↗ 只往左挪了一截（~~还在顶上正中那一带，x 720~~：摆法换了，比的是拉宽之前它在哪）。
  const revealBefore = reveal;
  reveal = center(await box(revealOf(win)));
  expect(Math.abs(reveal.x - revealBefore.x)).toBeLessThan(60);
  expect(await topmostIs(page, reveal, ownReveal)).toBe("yes");
  modal = await openModal(page);
  expect(await dialogLayerOnTop(page, modal, reveal)).toBe("yes");
  expect(await dialogLayerOnTop(page, modal, corner)).toBe("yes");
  await page.mouse.move(1300, 450);
  await page.screenshot({ path: resolve(SHOTS, "2-modal-over-float.png"), animations: "disabled" });
  await closeModal(page, modal);

  /*
    —— 「更多」弹出来的菜单（~~顶栏「作品菜单」，窗口挪到右上角~~）：作者 11-14 批的左侧导航，「更多」在图标栏左下、菜单往右弹、往上长。先看菜单
    弹在哪，把窗口挪过去压在那一块底下（左上角离菜单左边 40、比菜单顶高 40；按钮本身露着），菜单开着时那一块是菜单的。——
  */
  const menuButton = railItem(page, "更多");
  const buttonBox = await box(menuButton);
  const menu = page.locator("[data-rail-more-menu]");
  await menuButton.click();
  await expect(menu).toBeVisible();
  const menuAt = await box(menu);
  await menuButton.click();
  await expect(menu).toBeHidden();
  const start = await box(win);
  const grip = center(await box(win.locator("[data-float-drag]")));
  await drag(page, grip, { x: grip.x + (menuAt.x + 40 - start.x), y: grip.y + (menuAt.y - 40 - start.y) });
  await page.mouse.move(1300, 600);
  const cornerWin = await box(win);
  expect(cornerWin.x, "窗口压住了「更多」那颗按钮").toBeGreaterThan(buttonBox.x + buttonBox.width);
  await menuButton.click();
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
