import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 章纲 / 卷纲 / 参考资料正文的单编抬头上那颗「字」（作者 2026-10-01：「章纲卷纲、参考资料等编辑器页面也应该有工具栏上的那些
 * 字体、布局调整的按钮」）。
 *
 * jsdom 那边守得住「按钮在、是同一个组件、改的是同一份设置、行内样式跟着变」（`doc-typography.test.tsx`），**量不出那一列
 * 真的变宽了**：那边所有 `getBoundingClientRect` 都是 0。所以这里真点、真量：单编里换「宽」→ 编辑区那一列变宽 → 回到正文页
 * 那一列也是宽的 → 刷新还在。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = resolve(HERE, "../../.tmp/doc-typography");

let world: World;

// 宽度三档是 620 / 760 / 900；视口要宽到中间那一块装得下「宽」，量出来的才是那一档本身，不是被两侧栏夹出来的数。
test.use({ viewport: { width: 1680, height: 1002 } });

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const VOLUME_OUTLINE =
  "青绫纸这条线从入司铺到认纸，收在南衙认账。沈砚从查案的人变成被查的人：名册上多出来的那一行、南市那场火、火班里少掉的那个人，一路把他推到对质那一夜。";
const CHAPTER_OUTLINE = "沈砚翻到名册第三十七行，墨点盖住了一个名字。程录事说那一行本来就是空的，可纸背上透出来的笔画不是空的。";

async function width(target: Locator): Promise<number> {
  return target.evaluate((node) => node.getBoundingClientRect().width);
}

async function openVolumeOutline(page: Page) {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await page.locator('[data-volume-heading="v1"]').hover();
  await page.getByRole("button", { name: "展开卷一 · 青绫卷纲全屏编辑" }).click();
  return page.getByRole("region", { name: "卷一 · 青绫卷纲文档" });
}

/**
 * 截给作者 / CONTROL 看的图：过渡快进到终态、鼠标挪开，免得截到半截颜色和悬停底色；焦点放掉，免得 Esc 还回「字」的那一圈
 * 键盘焦点框被看成画错了。
 */
async function shoot(page: Page, name: string) {
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, name), animations: "disabled" });
}

test("卷纲单编里打开「字」换「宽」：编辑区那一列当场变宽，回到正文页那一列也是宽的，刷新还在", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();
  const manuscriptStandard = await width(manuscript);

  const volumeDoc = await openVolumeOutline(page);
  const editor = volumeDoc.getByRole("textbox", { name: "卷一 · 青绫卷纲" });
  await expect(editor).toBeVisible();
  // 样书的卷纲是空的；写一段进去，截图里看得出那一列有多宽。
  await editor.fill(VOLUME_OUTLINE);
  const standard = await width(editor);
  // 前提：起点是「标准」，单编和正文页量出来是同一个宽。
  expect(standard).toBe(manuscriptStandard);

  await volumeDoc.getByRole("button", { name: "排版设置" }).click();
  const measure = page.getByRole("group", { name: "宽度" });
  await measure.getByRole("button", { name: "宽", exact: true }).click();
  await expect(measure.getByRole("button", { name: "宽", exact: true })).toHaveAttribute("aria-pressed", "true");

  // 当场变宽：900 那一档减掉两边各 56 的页边（`px-14`）。
  await expect.poll(() => width(editor)).toBe(900 - 2 * 56);
  expect(await width(editor)).toBeGreaterThan(standard);
  // 这一片往左长，整片落在单编那一栏里——往右长会被这一栏的 overflow-hidden 切掉。
  const panel = page.getByRole("group", { name: "排版" });
  const [panelBox, docBox] = await Promise.all([panel.boundingBox(), volumeDoc.boundingBox()]);
  expect(panelBox && docBox).toBeTruthy();
  expect(panelBox!.x).toBeGreaterThanOrEqual(docBox!.x);
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(docBox!.x + docBox!.width);
  await shoot(page, "volume-outline-typography-open.png");

  // Esc 只收这一片，人还在单编里（单编自己也听 Esc，那一下是「退出单编」）。
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(volumeDoc).toBeVisible();
  await shoot(page, "volume-outline-single.png");

  // 同一份设置：正文页那一列也是宽的。
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(manuscript).toBeVisible();
  expect(await width(manuscript)).toBe(900 - 2 * 56);

  // 刷新还在（那一份落在 localStorage），单编里也还是宽的。
  await page.reload();
  await expect(manuscript).toBeVisible();
  expect(await width(manuscript)).toBe(900 - 2 * 56);
  const again = await openVolumeOutline(page);
  await expect.poll(() => width(again.getByRole("textbox", { name: "卷一 · 青绫卷纲" }))).toBe(900 - 2 * 56);
});

test("章纲单编、参考资料单编的抬头上都有那颗「字」（截图）", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await page.locator('[data-chapter-heading="c2"]').hover();
  await page.getByRole("button", { name: "展开第2章全屏编辑" }).click();
  const chapterDoc = page.getByRole("region", { name: "第2章章纲文档" });
  const chapterEditor = chapterDoc.getByRole("textbox", { name: "第2章章纲" });
  await expect(chapterEditor).toBeVisible();
  await chapterEditor.fill(CHAPTER_OUTLINE);
  await expect(chapterDoc.getByRole("button", { name: "排版设置" })).toBeVisible();
  await shoot(page, "chapter-outline-single.png");
  await page.getByRole("button", { name: "退出第2章全屏编辑" }).click();

  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  await page.locator('[data-material-body="m1"]').hover();
  await page.getByRole("button", { name: "展开参考资料正文全屏编辑" }).click();
  const materialDoc = page.getByRole("region", { name: "参考资料正文文档" });
  await expect(materialDoc.getByRole("textbox", { name: "参考资料正文" })).toBeVisible();
  await expect(materialDoc.getByRole("button", { name: "排版设置" })).toBeVisible();
  await shoot(page, "material-body-single.png");
});
