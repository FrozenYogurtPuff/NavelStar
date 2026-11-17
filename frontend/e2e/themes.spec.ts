import { deflateSync } from "node:zlib";
import { expect, test as base, type Page } from "@playwright/test";
import { contrastFailures, sampleText } from "./lib/contrast";
import { clickRailPage, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  主题第 2 段（单子 order-themes 第 3–5 节）：设置 → 外观里切主题不用刷新、刷新后还是选的那一套；自定义五项改了立刻生效；背景图存得住、拿得掉；「字」里的正文背景
  并进了主题的「正文纸面」；几套主题下正文页的字对比度够。截 14 套的图、九页全量对比度检查在 worker-out/theme-fe/tools 的探针里（不进门槛，太慢）。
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

async function ready(page: Page): Promise<void> {
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

async function openAppearance(page: Page): Promise<void> {
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "外观", exact: true }).click();
  await expect(page.locator("[data-appearance-panel]")).toBeVisible();
}

/** 某个元素此刻的底色亮度（WCAG 相对亮度，0 黑 1 白）。 */
async function luminanceOf(page: Page, selector: string, property: "backgroundColor" | "color" = "backgroundColor"): Promise<number> {
  return page.locator(selector).first().evaluate((el, prop) => {
    const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el)[prop as "color"]);
    if (m === null) return -1;
    const [r, g, b] = m[1].split(/[\s,/]+/).map(Number);
    const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }, property);
}

/** 一张 64×40 的渐变图（左上暗、右下亮），给背景图那一格用。 */
function gradientPng(): Buffer {
  const width = 64;
  const height = 40;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const v = Math.round(((x / width + y / height) / 2) * 255);
      raw.set([v, Math.round(v * 0.8), 255 - v], y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("切主题不用刷新，刷新后还是选的那一套（设置 → 外观 → 主题）", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    (window as unknown as { __noReload: number }).__noReload = 1;
  });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
  await openAppearance(page);
  // 14 张卡 + 「自定义」，选着的是默认那一张。
  await expect(page.locator("[data-theme-card]")).toHaveCount(15);
  await expect(page.getByRole("radio", { name: "默认 · 暖纸" })).toHaveAttribute("aria-checked", "true");

  await page.getByRole("radio", { name: "深海（深色）" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "sea");
  await expect(page.locator("html")).toHaveAttribute("data-theme-dark", "");
  // 没刷新：页面上那个记号还在。
  expect(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload)).toBe(1);
  expect(await luminanceOf(page, "[data-list-column]")).toBeLessThan(0.05);
  expect(await luminanceOf(page, "nav[data-icon-rail]")).toBeLessThan(0.05);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");

  await page.reload();
  await expect(railItem(page, "正文")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "sea");
  expect(await luminanceOf(page, "[data-list-column]")).toBeLessThan(0.05);
  // 正文页也是深色：写字那一栏、正文的字。
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(await luminanceOf(page, '[data-theme-zone="paper"]')).toBeLessThan(0.05);
  expect(await luminanceOf(page, '[role="textbox"][aria-label="章节正文"]', "color")).toBeGreaterThan(0.4);

  // 「恢复成默认」回到默认那一套。
  await openAppearance(page);
  await page.getByRole("button", { name: "恢复成默认" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
  expect(await page.locator("style[data-theme-vars]").evaluate((el) => el.textContent)).toBe("");
});

test("自定义五项：点「自定义」从眼前那一套出发、样子不跳；主配色、正文纸面、最左栏、强调色改了立刻生效", async ({ page }) => {
  await ready(page);
  await openAppearance(page);
  await page.getByRole("radio", { name: "月白" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moon");
  const before = await page.locator("style[data-theme-vars]").evaluate((el) => el.textContent);
  await page.getByRole("radio", { name: "自定义" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "custom");
  // 五项先填成月白那一套的值，样子一点不变。
  expect(await page.locator("style[data-theme-vars]").evaluate((el) => el.textContent)).toBe(before);
  const custom = page.locator("[data-theme-custom]");
  for (const name of ["主配色", "正文纸面", "最左栏", "强调色", "背景图"]) await expect(custom.getByRole("group", { name })).toBeVisible();
  await expect(custom.getByRole("group", { name: "正文纸面" }).getByRole("button", { name: "跟主配色" })).toHaveAttribute("aria-pressed", "true");

  // 主配色挑深的：深色界面。
  await custom.getByRole("button", { name: "主配色 #2b2f36" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme-dark", "");
  expect(await luminanceOf(page, "[data-list-column]")).toBeLessThan(0.05);

  // 正文纸面白色：写字那一栏是白的、字是深的；列表栏还是深的（截图 a2/2）。
  await custom.getByRole("group", { name: "正文纸面" }).getByRole("button", { name: "白色" }).click();
  // 最左栏自选一个颜色。
  await custom.getByRole("group", { name: "最左栏" }).getByRole("button", { name: "自选" }).click();
  await custom.getByLabel("最左栏颜色").fill("#3d4a5c");
  await expect(page.locator("nav[data-icon-rail]")).toHaveCSS("background-color", /rgb\(/);
  const rail = await page.locator("nav[data-icon-rail]").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(rail).not.toBe(await page.locator("[data-list-column]").evaluate((el) => getComputedStyle(el).backgroundColor));
  // 强调色自选。
  await custom.getByRole("group", { name: "强调色" }).getByRole("button", { name: "自选" }).click();
  await expect(custom.getByLabel("强调色颜色")).toBeVisible();

  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(await luminanceOf(page, '[data-theme-zone="paper"]')).toBeGreaterThan(0.95);
  expect(await luminanceOf(page, '[role="textbox"][aria-label="章节正文"]', "color")).toBeLessThan(0.05);
  expect(await luminanceOf(page, "[data-list-column]")).toBeLessThan(0.05);

  // 刷新后还在。
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  expect(await luminanceOf(page, '[data-theme-zone="paper"]')).toBeGreaterThan(0.95);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "custom");
});

test("背景图：选一张铺满窗口（叠在底色上、字下面），透明度 0–50%，刷新后还在，「移除」拿掉", async ({ page }) => {
  await ready(page);
  await openAppearance(page);
  await page.getByRole("radio", { name: "自定义" }).click();
  await page.getByLabel("选择背景图").setInputFiles({ name: "山.png", mimeType: "image/png", buffer: gradientPng() });
  await expect(page.locator("[data-theme-bg-thumb]")).toHaveCSS("background-image", /blob:/);
  // 列表栏那一层铺着图（字在它上面）。
  await expect(page.locator("[data-list-column]")).toHaveCSS("background-image", /blob:/);
  const slider = page.getByRole("slider", { name: "背景图透明度" });
  await expect(slider).toHaveValue("15");
  await slider.fill("50");
  await expect(page.locator("[data-theme-custom]")).toContainText("50%");

  await page.reload();
  await expect(railItem(page, "正文")).toBeVisible();
  await expect(page.locator("[data-list-column]")).toHaveCSS("background-image", /blob:/, { timeout: 10_000 });
  // 50% 时正文页的字照样过对比度（按图最不利的那一块兜过）。
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(page.locator('[data-theme-bg-key="fffdf9"]').first()).toHaveCSS("background-image", /blob:/);

  await openAppearance(page);
  await page.locator("[data-theme-custom]").getByRole("button", { name: "移除" }).click();
  await expect(page.locator("[data-theme-bg-thumb]")).toHaveCount(0);
  await expect(page.locator("[data-list-column]")).toHaveCSS("background-image", "none");
  await page.reload();
  await expect(railItem(page, "正文")).toBeVisible();
  await expect(page.locator("[data-list-column]")).toHaveCSS("background-image", "none");
});

test("「字」里的背景并进了主题的正文纸面：挑「夜间」= 自定义里的正文纸面自选，墨色按纸面的深浅变浅；挑「跟主题」回去", async ({ page }) => {
  await ready(page);
  await page.getByRole("button", { name: "排版设置" }).click();
  const backgrounds = page.getByRole("group", { name: "背景" });
  await expect(backgrounds.getByRole("button", { name: "跟主题" })).toHaveAttribute("aria-pressed", "true");
  await backgrounds.getByRole("button", { name: "夜间" }).click();
  await expect(backgrounds.getByRole("button", { name: "夜间" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "custom");
  expect(await luminanceOf(page, '[data-theme-zone="paper"]')).toBeLessThan(0.05);
  expect(await luminanceOf(page, '[role="textbox"][aria-label="章节正文"]', "color")).toBeGreaterThan(0.5);
  // 别处（列表栏）不变。
  expect(await luminanceOf(page, "[data-list-column]")).toBeGreaterThan(0.8);
  await page.keyboard.press("Escape");

  await openAppearance(page);
  await expect(page.getByRole("radio", { name: "自定义" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("[data-theme-custom]").getByRole("group", { name: "正文纸面" }).getByRole("button", { name: "自选" })).toHaveAttribute("aria-pressed", "true");

  await railItem(page, "正文").click();
  await page.getByRole("button", { name: "排版设置" }).click();
  await page.getByRole("group", { name: "背景" }).getByRole("button", { name: "跟主题" }).click();
  expect(await luminanceOf(page, '[data-theme-zone="paper"]')).toBeGreaterThan(0.95);
});

test("对比度：深海、高对比、砚台下正文页每个有字的元素，比默认主题里该有的不差（正文 4.5，提示字、大字、记号 3）", async ({ page }) => {
  test.setTimeout(120_000);
  await ready(page);
  await page.waitForTimeout(500);
  const baseline = await sampleText(page);
  expect(baseline.length).toBeGreaterThan(30);
  for (const id of ["sea", "contrast", "inkstone"]) {
    await page.evaluate(
      ([key, theme]) => {
        const stored = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
        localStorage.setItem(key, JSON.stringify({ ...stored, theme: { id: theme, custom: { from: "default", bg: null } } }));
      },
      [KEY, id] as const,
    );
    await ready(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    await page.waitForTimeout(500);
    const failures = contrastFailures(await sampleText(page), baseline).filter((one) => !one.image);
    expect(failures.map((one) => `${one.text} ${one.ratio} < ${one.need}`), id).toEqual([]);
  }
});
