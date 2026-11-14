import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { railItem } from "./lib/nav";

/**
 * 浮窗最后一行显示全（作者 10-10：「浮窗现在最后一行显示不全」，skills agent 派单 C3 第 1 条）。
 *
 * 复现出来的那一种：在卡上那一格正文（章纲、卷纲、节点正文、时间点说明、资料正文、笔记、章正文）**末尾接着打字**，浏览器把光标那一行
 * 卷进来时只卷到「刚好看见」——那一行贴着卡片滚动格的下沿（量到超出 1px），框自己的下内边距、边线都在外面。治在滚动格上
 * （`FloatCard.tsx` 的 `scroll-pt-2 scroll-pb-4`）：光标那一行底下留出和卡片上内边距一样多的空白。
 *
 * 量的是**最后一行本身**（memory「量会坏的那个元素」）：textarea 那几类量框的内容下沿（框高 = 内容高，内容下沿就是最后一行的下沿），
 * 章正文量最后一个字的字形框；不是量滚动格、也不是量卡片。另外每一类滚到底各量一次：最后一行字在格子里、底下留着空白。
 *
 * 用缺省大小的浮窗（新建出来那么大），正文没几行就要滚——作者最常见的就是这个大小。截图放 `.tmp/c3-float-card/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/c3-float-card");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const allFrames = (page: Page) => page.locator("[data-float-window]");

async function openWrite(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

async function newWindow(page: Page): Promise<Locator> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  await expect(allFrames(page)).toHaveCount(before.length + 1);
  const after = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  return page.locator(`[data-float-window="${after.find((one) => !before.includes(one))}"]`);
}

/** 从目录开一张卡，开完把目录收起来（缺省大小的窗口里目录是盖在卡上的抽屉）。 */
async function openFromDirectory(win: Locator, key: string) {
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="${key}"]`);
  if ((await row.count()) === 0) await win.locator(`[data-float-sidebar] [data-row-id="group:${key.split(":")[0]}"]`).click();
  await row.click();
  await expect(win.locator(`[data-float-body] [data-card="${key}"]`)).toBeVisible();
  if ((await win.locator("[data-float-sidebar]").count()) > 0) await win.getByRole("button", { name: "目录" }).click();
}

type Room = { below: number; topPadding: number; what: string };

/**
 * 光标那一行底下还剩多少：滚动格可视区的下沿减去最后一行的下沿。`topPadding` 是卡片自己的上内边距（「和上面一致的空白」）。
 * textarea：框的下沿减去下内边距和下边线（框高等于内容高，这就是最后一行的下沿）；章正文：最后一个字的字形框。
 */
async function roomBelowLastLine(win: Locator): Promise<Room> {
  return win.locator("[data-float-card-scroll]").evaluate((scroller) => {
    const bottom = scroller.getBoundingClientRect().bottom;
    const article = scroller.querySelector("article");
    const topPadding = article === null ? 0 : parseFloat(getComputedStyle(article).paddingTop);
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && scroller.contains(active)) {
      const style = getComputedStyle(active);
      const lineBottom = active.getBoundingClientRect().bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth);
      return { below: bottom - lineBottom, topPadding, what: `textarea「${active.value.split("\n").pop()}」` };
    }
    const editor = scroller.querySelector("[data-card-manuscript] [contenteditable]");
    const walker = document.createTreeWalker(editor ?? scroller, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? "").trim() !== "") last = node as Text;
    }
    if (last === null) return { below: Number.NaN, topPadding, what: "没有字" };
    const text = last.textContent ?? "";
    const range = document.createRange();
    range.setStart(last, Math.max(0, text.length - 1));
    range.setEnd(last, text.length);
    return { below: bottom - range.getBoundingClientRect().bottom, topPadding, what: `字「${text.slice(-6)}」` };
  });
}

/** 光标放到这一格正文的最末尾，接着一行一行打；每打一行量一次。 */
async function typeAtEnd(page: Page, win: Locator, field: Locator, lines: number): Promise<Room[]> {
  await field.click();
  await field.evaluate((node) => {
    if (node instanceof HTMLTextAreaElement) {
      node.setSelectionRange(node.value.length, node.value.length);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const rooms: Room[] = [];
  for (let at = 1; at <= lines; at += 1) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(`末尾第${at}行`);
    // 光标卷进来是浏览器在下一帧做的。
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    rooms.push(await roomBelowLastLine(win));
  }
  return rooms;
}

/** 每一行都在：最后一行的下沿在格子里，底下至少留着卡片上内边距那么多。 */
function expectRoom(rooms: readonly Room[], where: string) {
  for (const [at, room] of rooms.entries()) {
    expect(room.below, `${where} 打到第 ${at + 1} 行（${room.what}）：最后一行底下只剩 ${room.below.toFixed(1)}px`).toBeGreaterThanOrEqual(
      room.topPadding - 0.5,
    );
  }
}

const EDITABLE: readonly { key: string; field: (card: Locator) => Locator }[] = [
  { key: "chapterOutline:c1", field: (card) => card.locator("textarea") },
  { key: "volume:v1", field: (card) => card.locator("textarea") },
  { key: "planNode:n1", field: (card) => card.locator("textarea") },
  { key: "timeNode:sf1", field: (card) => card.locator("textarea") },
  { key: "material:m1", field: (card) => card.locator("textarea") },
  { key: "chapter:c4", field: (card) => card.locator("[data-card-manuscript] [contenteditable]") },
];

test("在卡上那一格正文末尾接着打字：每一类，打出来的最后一行底下都留着和上面一样的空白，不贴着、不压在下沿外面", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWrite(page);
  const win = await newWindow(page);
  for (const one of EDITABLE) {
    await openFromDirectory(win, one.key);
    const card = win.locator(`[data-float-body] [data-card="${one.key}"]`);
    expectRoom(await typeAtEnd(page, win, one.field(card), 9), one.key);
    if (one.key === "volume:v1") await win.screenshot({ path: resolve(SHOTS, "2-after-typing-last-line.png") });
  }

  // 笔记（整张就是一格正文）：新建一张，接着打。
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  await win.locator("[data-float-sidebar]").getByRole("button", { name: "新建", exact: true }).click();
  await win.locator("[data-float-sidebar]").getByRole("menu", { name: "新建", exact: true }).getByRole("menuitem", { name: "新建笔记" }).click();
  const note = win.locator('[data-float-body] [data-card^="note:"] textarea');
  await expect(note).toBeFocused();
  if ((await win.locator("[data-float-sidebar]").count()) > 0) await win.getByRole("button", { name: "目录" }).click();
  await page.keyboard.type("一张新笔记");
  expectRoom(await typeAtEnd(page, win, note, 9), "note");
});

test("每一类滚到底：最后一行字在格子里，底下留着和上面一样的空白", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWrite(page);
  const win = await newWindow(page);
  for (const key of ["chapter:c3", "chapterOutline:c1", "volume:v1", "beat:b1", "line:l1", "planNode:n1", "timeNode:sf1", "concept:k1", "relation:rel1", "material:m1"]) {
    await openFromDirectory(win, key);
    const scroller = win.locator("[data-float-card-scroll]");
    await scroller.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    const room = await roomBelowLastLine(win);
    expect(room.below, `${key}（${room.what}）滚到底，最后一行底下只剩 ${room.below.toFixed(1)}px`).toBeGreaterThanOrEqual(room.topPadding - 0.5);
  }
});

test("截图：顶上那颗「跳转 ↗」", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWrite(page);
  const win = await newWindow(page);
  await openFromDirectory(win, "volume:v1");
  const reveal = win.getByRole("button", { name: "在主界面打开" });
  await expect(reveal).toHaveText("跳转↗");
  await expect(win.locator("[data-card-readonly-note]")).toHaveCount(0);
  await win.screenshot({ path: resolve(SHOTS, "3-jump-button.png") });
});
