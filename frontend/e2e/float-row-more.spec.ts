import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗目录文件夹行、笔记行上那颗 20px 的「···」：**三个点整个落在按钮框里，不压侧栏右边线**（CONTROL 09-30）。
 *
 * ~~字符 `more`（三个 U+00B7）~~：中文字体里每个点占满 1em，10px 字号 + 收紧字距量出来 27px 宽，塞在 20px 的按钮里右边伸出 7px，
 * 刚好压在侧栏右边线上。现在是画出来的三个点（`ui.tsx` 的 `moreDots`）。jsdom 量不出排版，只有这里量得到。
 *
 * 量两样，都要在按钮框里：记号那一格（`Glyph` 外面那个 span——字符那一版宽 27px 的就是它），和它里面的东西实际占的框（Range，
 * 不管是字还是画）。按钮自己的右边要在侧栏右边线（`border-right`）左边。宽窗口（侧栏贴左挤内容）、窄窗口（侧栏盖在卡片上）各量一遍。
 * 截图放 `.tmp/notes-move/`：宽窗口里文件夹行、笔记行悬停时的样子（2 倍）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/notes-move");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ deviceScaleFactor: 2 });

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const center = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const list = (page: Page) => page.locator("[data-float-list]");
const sidebar = (w: Locator) => w.locator("[data-float-sidebar]");
const row = (w: Locator, id: string) => sidebar(w).locator(`button[data-row-id="${id}"]`);

const FOLDER = "01K6C00000000000000000FA01";
const NOTE = "01K6C00000000000000000NA01";

type Rect = { left: number; right: number; top: number; bottom: number };
type Measured = { button: Rect; glyph: Rect; ink: Rect; line: number };

/** 按钮、记号那一格、记号里面实际占的框（Range）、侧栏右边线的左沿（x）。 */
function measure(button: Locator): Promise<Measured> {
  return button.evaluate((node) => {
    const rect = (box: DOMRect) => ({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
    const glyph = node.firstElementChild!;
    const range = document.createRange();
    range.selectNodeContents(glyph);
    const nav = node.closest("[data-float-sidebar]")!;
    const edge = nav.getBoundingClientRect().right - parseFloat(getComputedStyle(nav).borderRightWidth);
    return {
      button: rect(node.getBoundingClientRect()),
      glyph: rect(glyph.getBoundingClientRect()),
      ink: rect(range.getBoundingClientRect()),
      line: edge,
    };
  });
}

function expectInside(inner: Rect, outer: Rect, what: string) {
  expect(inner.left, `${what} 左边`).toBeGreaterThanOrEqual(outer.left);
  expect(inner.right, `${what} 右边`).toBeLessThanOrEqual(outer.right);
  expect(inner.top, `${what} 上边`).toBeGreaterThanOrEqual(outer.top);
  expect(inner.bottom, `${what} 下边`).toBeLessThanOrEqual(outer.bottom);
}

test("文件夹行、笔记行上的「···」：三个点的外框都在按钮框里，按钮不压侧栏右边线", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const folder = await page.request.post(`${world.baseURL}/api/note-folders`, { data: { id: FOLDER, title: "人物", parentId: null } });
  expect(folder.ok()).toBe(true);
  const note = await page.request.post(`${world.baseURL}/api/notes`, { data: { id: NOTE, body: "青绫纸的来路" } });
  expect(note.ok()).toBe(true);

  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await launcher(page).hover();
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  const w = page.locator("[data-float-window]").first();
  // 挪到左上、拉到够高（默认大小是可视区域的 1/5，目录那几行装不下）。先量窄的（侧栏盖在卡片上），再拉宽量宽的（侧栏贴左挤内容）。
  const blank = await box(w.locator("[data-float-drag]"));
  const origin = await box(w);
  await drag(page, center(blank), { x: center(blank).x + (300 - origin.x), y: center(blank).y + (70 - origin.y) });

  const rows = (): [Locator, Locator, string][] => [
    [row(w, `folder:note:${FOLDER}`), sidebar(w).getByRole("button", { name: "「人物」的更多操作" }), "4-more-folder-row.png"],
    [row(w, `note:${NOTE}`), sidebar(w).getByRole("button", { name: "「青绫纸的来路」的更多操作" }), "5-more-note-row.png"],
  ];

  for (const [width, mode] of [
    [400, "overlay"],
    [620, "push"],
  ] as const) {
    const corner = await box(w.locator('[data-float-resize="bottom-right"]'));
    await drag(page, center(corner), { x: 300 + width, y: 70 + 560 });
    await expect(sidebar(w)).toHaveAttribute("data-float-sidebar", mode);
    if ((await row(w, `folder:note:${FOLDER}`).count()) === 0) await row(w, "group:note").click();
    for (const [line, more, shot] of rows()) {
      await line.hover();
      await expect(more).toBeVisible();
      const m = await measure(more);
      const what = `${mode} ${shot}`;
      expect(m.button.right - m.button.left, what).toBe(20);
      expectInside(m.glyph, m.button, `${what} 记号那一格`);
      expectInside(m.ink, m.button, `${what} 三个点`);
      expect(m.button.right, `${what} 按钮压到侧栏右边线`).toBeLessThanOrEqual(m.line);
      if (mode !== "push") continue;
      // 截图：悬停着那一行连同侧栏右边线（2 倍）。
      const nav = await box(sidebar(w));
      const at = await box(line);
      await page.screenshot({
        path: resolve(SHOTS, shot),
        clip: { x: nav.x, y: at.y - 28, width: nav.width + 24, height: at.height + 56 },
        animations: "disabled",
      });
    }
  }
});
