import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗调透明度：文字衰减是背景的一半（作者 09-29：「都是100%，当调整滑块到80%的时候，浮窗背景是80%，而正文是90%」），真浏览器里量：
 *
 * 同一张卡（第 3 章，嵌着正文编辑器，目录侧栏开着），滑条在 100% / 50% / 10% 各量一遍**实际显示出来的**不透明度——每一块从它往上把
 * 计算出来的 opacity 乘起来，再乘上它自己底色的 alpha：
 *
 * - 外壳 = s：窗口的底色、描边、投影；标签条；卡片顶上那一条按钮；滑条那一行；侧栏的底色；嵌进来的正文编辑器的底色。
 * - 文字 = (1 + s) / 2：卡片上的字（章名、正文编辑器里的字、链接小签）、侧栏里的字。
 *
 * 父链一起乘，所以「窗口那一层也挂了 s、文字又挂 (1+s)/2」相乘成更淡的，这里当场对不上。截图放 `.tmp/cards-f3/`，三张同一张卡。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/cards-f3");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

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

/**
 * 这一块实际显示出来的不透明度：父链上每一层计算出来的 opacity 乘起来；`withBackground` 时再乘上它自己底色的 alpha（量底色那几块）。
 * 颜色可能是 `rgba(…)`，也可能是 `color(srgb … / a)`（`color-mix` 算出来的那种），两种都认。
 */
async function shown(locator: Locator, withBackground = false): Promise<number> {
  return locator.evaluate((node, background) => {
    const alphaOf = (color: string) => {
      const rgba = /^rgba?\(([^)]*)\)$/.exec(color);
      if (rgba !== null) {
        const parts = rgba[1].split(/[\s,/]+/).filter((part) => part !== "");
        return parts.length > 3 ? Number(parts[3]) : 1;
      }
      const modern = /\/\s*([\d.]+)\s*\)$/.exec(color);
      if (modern !== null) return Number(modern[1]);
      return 1;
    };
    let product = background ? alphaOf(getComputedStyle(node).backgroundColor) : 1;
    for (let at: Element | null = node; at !== null; at = at.parentElement) product *= Number(getComputedStyle(at).opacity);
    return product;
  }, withBackground);
}

test("滑条 s：外壳（底色、描边、投影、标签条、按钮、侧栏底色、正文编辑器底色）= s，字（卡片、正文编辑器、侧栏）= (1+s)/2，不相乘", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // 开一个窗口，挪到正文上面、拉宽到侧栏贴左挤内容（≥ 520），开第 3 章，目录开着。
  await page.getByRole("button", { name: "浮窗", exact: true }).hover();
  await page.locator("[data-float-list]").getByRole("button", { name: /新建窗口/ }).click();
  const win = page.locator("[data-float-window]");
  await expect(win).toHaveCount(1);
  const blank = await box(win.locator("[data-float-drag]"));
  const origin = await box(win);
  await drag(page, center(blank), { x: center(blank).x + (300 - origin.x), y: center(blank).y + (120 - origin.y) });
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: 300 + 600, y: 120 + 560 });
  await win.locator('[data-float-sidebar] [data-row-id="group:chapter"]').click();
  await win.locator('[data-float-sidebar] button[data-row-id="chapter:c3"]').click();
  await expect(win.locator('[data-float-body] [data-card="chapter:c3"]')).toBeVisible();
  await expect(win.locator("[data-float-sidebar]")).toBeVisible();

  const editor = win.getByRole("textbox", { name: "浮窗正文 · 第3章 青绫纸" });
  // 正文编辑器自己那一层底色（`manuscriptLook` 的纸色）：编辑区 → 那一列 → 撑满的那一层 → 带底色的那一层。
  const surface = editor.locator("xpath=../../..");
  const slider = win.getByRole("slider", { name: "透明度" });

  const measureAt = async (s: number, shot: string) => {
    const text = (1 + s) / 2;
    // 外壳
    expect(await shown(win)).toBeCloseTo(1, 6);
    expect(await shown(win, true)).toBeCloseTo(s, 6);
    const border = await win.evaluate((node) => getComputedStyle(node).borderTopColor);
    expect(border).toMatch(new RegExp(`${s === 1 ? "rgb\\(219, 208, 194\\)" : `rgba\\(219, 208, 194, ${s}\\)`}`));
    // 投影那一道（颜色 73,58,43）：alpha = 0.18 × s。窗口的 box-shadow 带过渡（新窗口那一圈闪光要退），轮询到它停下；颜色经过 oklab
    // 换算、alpha 按 8 位存，容差 0.01。
    await expect
      .poll(async () => {
        const shadow = await win.evaluate((node) => getComputedStyle(node).boxShadow);
        const found = /rgba?\(73, 58, 43(?:, ([\d.]+))?\)/.exec(shadow);
        return found === null ? Number.NaN : Math.abs(Number(found[1] ?? 1) - 0.18 * s);
      })
      .toBeLessThan(0.01);
    for (const part of ["[data-float-tabstrip]", "[data-float-card-bar]", "[data-float-slider-row]"]) {
      expect(await shown(win.locator(part)), part).toBeCloseTo(s, 6);
    }
    expect(await shown(win.locator("[data-float-sidebar]"), true)).toBeCloseTo(s, 3);
    expect(await shown(surface, true)).toBeCloseTo(s, 3);
    // 文字
    expect(await shown(win.locator('[data-card="chapter:c3"] [data-field="title"]'))).toBeCloseTo(text, 6);
    expect(await shown(editor)).toBeCloseTo(text, 6);
    expect(await shown(win.locator("[data-card-link]").first())).toBeCloseTo(text, 6);
    expect(await shown(win.locator('[data-float-sidebar] button[data-row-id="chapter:c3"]'))).toBeCloseTo(text, 6);
    await page.screenshot({ path: resolve(SHOTS, shot), clip: { x: 280, y: 100, width: 640, height: 600 } });
  };

  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 100%");
  await measureAt(1, "8-opacity-100.png");

  await slider.focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 50%");
  await measureAt(0.5, "9-opacity-50.png");

  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 10%");
  await measureAt(0.1, "10-opacity-10.png");
});
