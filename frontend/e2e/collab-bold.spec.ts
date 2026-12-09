import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { openSettingsCategory, railItem, settingsCategory, settingsPage } from "./lib/nav";
import { startEchoWorld, type World } from "./lib/world";

/**
 * 协作栏 Markdown 的粗体在中文字体下要一眼看得出来（SHELFSEARCHBOLD 第 3 条，作者 12-09 批；`agent/markdown.tsx` 的 `STRONG_CLASS`）。
 *
 * **量出来的，不是读类名**：同一句中文，回答里粗体一次、正文一次，各截一块图数「深色像素」——笔画实心的那些（默认主题是比底深的，深色主题是比底亮的，
 * 见 `inkOf`）。粗体要比正文明显多。默认主题、深色主题（夜墨）各量一次：深色主题里字色、底色都换过一遍，粗体那一档的字色要是比正文暗，实心的像素就少了。
 *
 * 修之前（`font-medium` + 另给一档字色）和修之后的两组数见 `BOLDER_BY` 的注释；阈值取两组之间。
 *
 * AI 的回答走回声模型（`startEchoWorld`，同 `collab-markdown.spec.ts`）：作者那句话就是一段 Markdown，回声回来的那一段过渲染。
 *
 * 截图 `.tmp/collab-bold/`（1440×900）：协作栏一段带粗体的回复、设置里「关于」的更新说明（同一个渲染器，`AboutPanel` 的 `ReleaseNotes`）。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startEchoWorld();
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
const SHOTS = resolve(HERE, "../../.tmp/collab-bold");

/**
 * 粗体那一块的深色像素至少是正文那一块的这么多倍。就用下面 `inkOf` 这个数法（1440×900、1 倍像素）：修之前（`font-medium` + 另一档字色）
 * 默认 490 / 404 = 1.21、夜墨 672 / 594 = 1.13；修之后（半粗、字色跟着正文）默认 633 / 404 = 1.57、夜墨 846 / 594 = 1.42。取在两组之间。
 * 原始输出在 SHELFSEARCHBOLD 的 worker-out（修之前那组是刀 k3 打回去时量的）。
 */
const BOLDER_BY = 1.3;

const SENTENCE = "夜里有人敲门，守灯人提着灯下楼。";
/**
 * 第一行是一句话：回声模型在前面加「收到：」。最后一行也是一句话：后缀「（这一轮钉在…）」接在它后面，不落进被量的那两段。
 */
const MESSAGE = ["粗细对照：", "", `**${SENTENCE}**`, "", SENTENCE, "", "以上。"].join("\n");

function sidebar(page: Page): Locator {
  return page.getByRole("complementary", { name: "统一侧边栏" });
}

/**
 * 回答里粗体那一句、正文那一句。都按「整段正好是这一句」找：作者自己那一格原样显示整段话（不过 Markdown，里面也有这一句、带着星号），
 * 整段对不上，不会被认成正文那一句；回答之外没有 `<strong>`。
 */
function pair(page: Page): { bold: Locator; plain: Locator } {
  const exactly = new RegExp(`^${SENTENCE}$`);
  return {
    bold: sidebar(page).locator("strong").filter({ hasText: exactly }),
    plain: sidebar(page).locator("p").filter({ hasText: exactly }).filter({ hasNot: page.locator("strong") }),
  };
}

type Ink = { pixels: number; weight: number; color: string; background: string; size: string; fontWeight: string };

/**
 * 那一句的字截一块图，数「深色像素」——笔画实心的那些：和底色（这块图里最多的那个颜色）的亮度差，到了**正文字色和底色之差的 3/4**（`SOLID`）。
 * 深色主题里字比底亮，量的是同一回事（差多少，不管往哪边差）。门槛按正文那一句的字色定（`reference`），粗体那一块拿同一道门槛数：粗体的字色要是
 * 比正文淡，实心的像素就少，这一样也一起量进去。另印一个 `weight`（每个像素的差加起来，按 0–1 算），只看不判。
 *
 * 框取那一句排出来的那一块（`Range` 量的字，不是整个 `<p>` 那一整行宽），四边各放 2px，抗锯齿的那一圈不被裁掉。
 */
async function inkOf(page: Page, target: Locator, reference: string): Promise<Ink> {
  await target.scrollIntoViewIfNeeded();
  const style = await target.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = range.getBoundingClientRect();
    const css = getComputedStyle(el);
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      color: css.color,
      size: css.fontSize,
      fontWeight: css.fontWeight,
    };
  });
  const pad = 2;
  const clip = {
    x: Math.max(0, Math.floor(style.rect.x - pad)),
    y: Math.max(0, Math.floor(style.rect.y - pad)),
    width: Math.ceil(style.rect.width + pad * 2),
    height: Math.ceil(style.rect.height + pad * 2),
  };
  const shot = await page.screenshot({ clip, animations: "disabled" });
  const counted = await page.evaluate(
    async ([src, ink, solid]) => {
      const img = await new Promise<HTMLImageElement>((done) => {
        const one = new Image();
        one.onload = () => done(one);
        one.src = src;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const g = canvas.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, img.width, img.height).data;
      const tally = new Map<number, number>();
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        tally.set(key, (tally.get(key) ?? 0) + 1);
      }
      let bg = 0;
      let most = -1;
      for (const [key, count] of tally) {
        if (count > most) {
          most = count;
          bg = key;
        }
      }
      const luma = (r: number, g2: number, b: number) => 0.2126 * r + 0.7152 * g2 + 0.0722 * b;
      const bgLuma = luma((bg >> 16) & 255, (bg >> 8) & 255, bg & 255);
      const [ir, ig, ib] = (/rgba?\(([^)]+)\)/.exec(ink)?.[1] ?? "0,0,0").split(/[\s,/]+/).map(Number);
      const cut = Math.abs(luma(ir, ig, ib) - bgLuma) * solid;
      let pixels = 0;
      let weight = 0;
      for (let i = 0; i < data.length; i += 4) {
        const d = Math.abs(luma(data[i], data[i + 1], data[i + 2]) - bgLuma);
        weight += d / 255;
        if (d >= cut) pixels += 1;
      }
      const hex = (n: number) => n.toString(16).padStart(2, "0");
      return {
        pixels,
        weight: Math.round(weight * 10) / 10,
        background: `#${hex((bg >> 16) & 255)}${hex((bg >> 8) & 255)}${hex(bg & 255)}`,
      };
    },
    [`data:image/png;base64,${shot.toString("base64")}`, reference, SOLID] as const,
  );
  return { ...counted, color: style.color, size: style.size, fontWeight: style.fontWeight };
}

/** 「实心」的线：和底色之差到了正文字色和底色之差的这么多。 */
const SOLID = 0.75;

async function measure(page: Page, theme: string): Promise<void> {
  const { bold, plain } = pair(page);
  await expect(bold).toBeVisible();
  await expect(plain).toBeVisible();
  const reference = await plain.evaluate((el) => getComputedStyle(el).color);
  const p = await inkOf(page, plain, reference);
  const b = await inkOf(page, bold, reference);
  const said = JSON.stringify({ theme, bold: b, plain: p, ratio: Math.round((b.pixels / p.pixels) * 100) / 100 });
  // 量的是同一号字、同一块底：两块图的底色一样，字号一样（不是拿大字比小字）。
  expect(b.background, said).toBe(p.background);
  expect(b.size, said).toBe(p.size);
  expect(p.pixels, said).toBeGreaterThan(200);
  test.info().annotations.push({ type: `ink-${theme}`, description: said });
  console.log(`[collab-bold] ${said}`);
  // `soft`：默认主题这一处不够，照样往下量深色主题（修之前那两组数都要量得出来），整条照样记红。
  expect.soft(b.pixels, said).toBeGreaterThanOrEqual(p.pixels * BOLDER_BY);
}

test("协作栏回答里同一句中文：粗体字的像素明显多于正文（默认主题、夜墨各量一次）", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  await page.getByRole("textbox", { name: "对这本书说点什么" }).fill(MESSAGE);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText("以上。", { exact: false }).last()).toBeVisible();

  await measure(page, "default");
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "1-协作栏-粗体回复.png"), animations: "disabled" });

  // —— 深色主题：设置 → 外观 → 夜墨，回到正文页再量同一段回答 ——
  await openSettingsCategory(page, "外观");
  await page.getByRole("radio", { name: "夜墨（深色）" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.locator("html")).toHaveAttribute("data-theme-dark", "");
  await railItem(page, "正文").click();
  await measure(page, "night");
});

const NOTES = [
  "## 新增",
  "",
  "- 书架上**没设备份文件夹时提示一句**，点「设置」直接到备份文件夹那一格。",
  "- 搜索框的提示字补上了**笔记**和**写作守则**。",
  "",
  "## 改进",
  "",
  "- 协作栏和更新说明里的**粗体**更容易看出来。",
].join("\n");

test("设置里「关于」的更新说明和协作栏同一个渲染器：粗体是半粗（截图）", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  // 开发时后端到运行文件夹里找 CHANGELOG.md（`data_migration._release_places`，同 `sample-changelog.spec.ts`）。
  await writeFile(join(world.runFolder, "CHANGELOG.md"), NOTES, "utf-8");
  await page.goto("/");
  await expect(sidebar(page)).toBeVisible();
  await openSettingsCategory(page, "关于");
  await expect(settingsCategory(page, "about")).toBeVisible();
  const notes = settingsPage(page).getByRole("region", { name: "更新说明" });
  const bold = notes.locator("strong", { hasText: "粗体" });
  await expect(bold).toBeVisible();
  const weights = await bold.evaluate((el) => ({
    bold: Number(getComputedStyle(el).fontWeight),
    around: Number(getComputedStyle(el.parentElement as HTMLElement).fontWeight),
  }));
  expect(weights.bold, JSON.stringify(weights)).toBeGreaterThanOrEqual(600);
  expect(weights.bold - weights.around, JSON.stringify(weights)).toBeGreaterThanOrEqual(200);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "2-设置-关于-更新说明.png"), animations: "disabled" });
});
