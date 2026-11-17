import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readChapterPlacesFromDisk } from "./lib/db";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 侧栏里拖章换顺序、换卷（作者 2026-09-30：「在侧边栏cursor移动到章节左侧的 · 附近时会变成可移动光标，此时按住章节拖动可以更换
 * 顺序（有虚影+插入线提示位置），松手后插入；也可以拖动到其它卷中。」）。
 *
 * 真鼠标：`page.mouse` 按住章那一行最左边的「·」一步步挪、松手。收尾问两处——**磁盘**上全书按顺序数下来的章（`第 N 章` 的 N 就是
 * 这个顺序）和每章落在哪一卷的第几格，和**侧栏**上每一组底下的号。第一条还问正文：拖之前放在正文里的光标，拖完还在原处、没有划选。
 *
 * 不拦网络（README 第 1 条）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/structure-edits");
/** 拖章进「未分卷」那一条的截图，和浮窗层级那几张放在一起（同一单，CONTROL 09-30）。 */
const LOOSE_SHOTS = resolve(HERE, "../../.tmp/float-layers");

test.afterAll(async () => {
  await disposeAllWorlds();
});

async function openWrite(page: Page, world: World) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

const rail = (page: Page) => page.locator("aside[data-float-rail]");
/** 侧栏里那一章的主按钮：名字是「· 6 对质」「▼ 1 入司 …」这样，抓手、号、章名打头（↗、× 两颗的名字里也有章名，不认它们）。 */
const chapterButton = (page: Page, title: string) =>
  rail(page).getByRole("button", { name: new RegExp(`^[·▼►] \\d+ ${title}(?: |$)`) });
/** 那一章最左边那个「·」——拖章的抓手。 */
const handleOf = (page: Page, title: string) => chapterButton(page, title).getByText("·", { exact: true });

async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

/** 创作页左栏那棵树：每一组的名字，和它底下每一章「号 章名」，都照屏幕上的先后。 */
async function sidebar(page: Page): Promise<[string, string[]][]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-tree-group]")].map((group) => {
      const head = group.firstElementChild?.querySelector(".truncate")?.textContent ?? "";
      const chapters = [...group.children].flatMap((child) => {
        const main = child.querySelector("button");
        const number = main?.querySelector(".tabular-nums");
        if (main == null || number == null) return [];
        return [`${number.textContent} ${main.querySelector(".truncate")?.textContent ?? ""}`];
      });
      return [head, chapters] as [string, string[]];
    }),
  );
}

const places = (world: World) =>
  readChapterPlacesFromDisk(world.packagePath).map((chapter) => [chapter.id, chapter.volumeId, chapter.position]);

test("同一卷里往下拖：路上有虚影、跟手的那一行和插入线，松手插到「对质」前面；号跟着变；正文里的光标没被抢走、没划选", async ({ page }) => {
  const world = await startSampleWorld();
  await openWrite(page, world);
  // 先在正文里放一个光标（点进第一章的正文）。
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await editor.click();
  const caret = () =>
    page.evaluate(() => {
      const selection = window.getSelection()!;
      return {
        focused: document.activeElement?.getAttribute("aria-label") ?? null,
        collapsed: selection.isCollapsed,
        offset: selection.focusOffset,
        text: selection.toString(),
      };
    });
  const before = await caret();
  expect(before.focused).toBe("章节正文");
  expect(before.collapsed).toBe(true);

  // 「·」上是抓手光标；章名上不是。
  const grip = handleOf(page, "青绫纸");
  await expect(grip).toHaveCSS("cursor", "grab");
  await expect(chapterButton(page, "青绫纸").getByText("青绫纸", { exact: true })).not.toHaveCSS("cursor", "grab");

  const from = await center(grip);
  const target = await center(chapterButton(page, "对质"));
  const aim = { x: target.x, y: target.box.y + target.box.height * 0.25 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(aim.x, aim.y, { steps: 12 });

  // 路上：原地一个淡的虚影，指针旁跟着半透明的那一行，「对质」上沿一条插入线。
  const ghost = page.locator("[data-drag-ghost]");
  await expect(ghost).toBeVisible();
  await expect(ghost).toContainText("青绫纸");
  const ghostBox = (await ghost.boundingBox())!;
  expect(Math.abs(ghostBox.x - (aim.x + 14))).toBeLessThanOrEqual(1);
  await expect(page.locator('[data-chapter-block="c3"]')).toHaveCSS("opacity", "0.4");
  const line = page.locator("[data-drop-line]");
  await expect(line).toBeVisible();
  const lineBox = (await line.boundingBox())!;
  const lowerRow = (await page.locator('[data-chapter-block="c6"]').boundingBox())!;
  expect(Math.abs(lineBox.y + lineBox.height / 2 - lowerRow.y)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: resolve(SHOTS, "6-drag-ghost-and-line.png"), clip: { x: 0, y: 60, width: 520, height: 640 } });

  await page.mouse.up();
  await expect(ghost).toHaveCount(0);
  await expect(line).toHaveCount(0);
  await expect
    .poll(() => places(world))
    .toEqual([
      ["c1", "v1", 0],
      ["c2", "v1", 1],
      ["c4", "v1", 2],
      ["c5", "v1", 3],
      ["c3", "v1", 4],
      ["c6", "v1", 5],
      ["c7", "v2", 0],
      ["c8", "v2", 1],
    ]);
  expect(await sidebar(page)).toEqual([
    ["卷一 · 青绫", ["1 入司", "2 名册", "3 南市", "4 火班", "5 青绫纸", "6 对质"]],
    ["卷二 · 未名", ["7 旧档重启", "8 认纸"]],
  ]);
  // 松手不是点了这一章：光标还在第一章的正文里、原处，一个字都没划上。
  expect(await caret()).toEqual(before);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("入司");
});

test("拖到别的卷那一行上：放进那一卷末尾，号跟着变", async ({ page }) => {
  const world = await startSampleWorld();
  await openWrite(page, world);
  const from = await center(handleOf(page, "名册"));
  const head = await center(rail(page).getByRole("button", { name: /^卷二 · 未名/ }));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(head.x, head.y, { steps: 14 });
  // 颜色合并（作者 11-17）以后拖到的那一格亮起来的底是 `#f6ead6`（~~`#f3e6d2` = rgb(243, 230, 210)~~，并进了那一格，类名没改）。
  await expect(rail(page).getByRole("button", { name: /^卷二 · 未名/ })).toHaveCSS("background-color", "rgb(246, 234, 214)");
  await page.mouse.up();

  await expect
    .poll(() => places(world))
    .toEqual([
      ["c1", "v1", 0],
      ["c3", "v1", 1],
      ["c4", "v1", 2],
      ["c5", "v1", 3],
      ["c6", "v1", 4],
      ["c7", "v2", 0],
      ["c8", "v2", 1],
      ["c2", "v2", 2],
    ]);
  expect(await sidebar(page)).toEqual([
    ["卷一 · 青绫", ["1 入司", "2 青绫纸", "3 南市", "4 火班", "5 对质"]],
    ["卷二 · 未名", ["6 旧档重启", "7 认纸", "8 名册"]],
  ]);
  await page.mouse.move(4, 4);
  await rail(page).screenshot({ path: resolve(SHOTS, "7-dragged-into-other-volume.png"), animations: "disabled" });
});

/*
  拖完松手那一下 click 不许当成「点了这一章」。真浏览器里**只有这一种拖法**会在松手时派 click：拖出去又拖回来、落回按下的那颗「·」上
  （实测事件序列）。拖到别处松手 Chrome 根本不派 click（pointerdown → gotpointercapture → pointerup → lostpointercapture），上面那几条
  拆掉那道闸照样绿——那道闸在真浏览器里守的就是这一条。
*/
test("拖出去又拖回来、在自己那颗「·」上松手：不切到那一章，一笔不写", async ({ page }) => {
  const world = await startSampleWorld();
  await openWrite(page, world);
  const before = places(world);
  const grip = await center(handleOf(page, "青绫纸"));
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 30, grip.y + 60, { steps: 8 });
  await expect(page.locator("[data-drag-ghost]")).toBeVisible();
  await page.mouse.move(grip.x, grip.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
  // 等松手那一轮（连同紧跟着的 click、它引起的那一次重画）都过去：两帧。
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  await expect(page.getByRole("heading", { level: 1 })).toContainText("入司");
  await expect(page.getByTestId("save-status")).not.toContainText("保存中");
  expect(places(world)).toEqual(before);
});

test("Esc 放弃、拖出这棵树松手：一笔不写", async ({ page }) => {
  const world = await startSampleWorld();
  await openWrite(page, world);
  const before = places(world);
  const from = await center(handleOf(page, "火班"));
  const to = await center(chapterButton(page, "入司"));

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await expect(page.locator("[data-drop-line]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
  await page.mouse.up();

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.move(700, to.y, { steps: 10 });
  await expect(page.locator("[data-drop-line]")).toHaveCount(0);
  await page.mouse.up();

  // 两次松手都不该写：等顶栏那颗点落定、再读盘。
  await expect(page.getByTestId("save-status")).not.toContainText("保存中");
  expect(places(world)).toEqual(before);
  expect(await sidebar(page)).toEqual([
    ["卷一 · 青绫", ["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质"]],
    ["卷二 · 未名", ["7 旧档重启", "8 认纸"]],
  ]);
});

test("贴着树的下沿按住不动，树自己往下滚，滚到的那一章照样落得下去", async ({ page }) => {
  const world = await startSampleWorld();
  // 视口矮一点，让这棵树装不下、滚得动。
  await page.setViewportSize({ width: 1440, height: 560 });
  await openWrite(page, world);
  const tree = page.locator("[data-tree-group]").first().locator("..");
  const overflow = await tree.evaluate((node) => node.scrollHeight - node.clientHeight);
  expect(overflow).toBeGreaterThan(80);
  await tree.evaluate((node) => {
    node.scrollTop = 0;
  });

  const from = await center(handleOf(page, "名册"));
  const treeBox = (await tree.boundingBox())!;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, treeBox.y + treeBox.height - 6, { steps: 10 });
  await expect.poll(() => tree.evaluate((node) => node.scrollTop)).toBeGreaterThanOrEqual(overflow - 1);

  // 滚到底之后「认纸」露出来了：落在它下半截，排到卷二末尾。
  const last = await center(chapterButton(page, "认纸"));
  await page.mouse.move(last.x, last.box.y + last.box.height * 0.75, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() => places(world).filter(([, volume]) => volume === "v2"))
    .toEqual([
      ["c7", "v2", 0],
      ["c8", "v2", 1],
      ["c2", "v2", 2],
    ]);
});

/*
  拖章时临时露出来的「未分卷」落点（CONTROL 09-30）：书里的章全在卷里时侧栏没有「未分卷」那一组，从前拖不出卷。拖起来那一刻树的最下面
  露一格虚线框，指上去亮，松手这一章进未分卷；不拖的时候不画。样例书正好是「章全在卷里」的那一种。
*/
test("章全在卷里：拖起来树的最下面露出「未分卷」那一格，指上去亮；松手这一章进未分卷——磁盘上它不在任何一卷里、号是最后一章，侧栏多出「未分卷」那一组", async ({
  page,
}) => {
  await mkdir(LOOSE_SHOTS, { recursive: true });
  const world = await startSampleWorld();
  await openWrite(page, world);
  const zone = page.locator("[data-loose-drop] [data-tree-head]");
  // 不拖的时候不画。
  await expect(zone).toHaveCount(0);

  const from = await center(handleOf(page, "青绫纸"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 16, { steps: 4 });
  await expect(zone).toBeVisible();
  await expect(zone).toHaveText("拖到这里：移出卷，放进未分卷");
  // 那一格在树的最下面：它下面没有别的组。
  expect(await page.locator("[data-tree-group]").last().getAttribute("data-loose-drop")).toBe("");
  // 这棵树装不下时先滚到底，让那一格露出来（这一条问的不是贴边自动滚，那一条在上面）。
  const tree = page.locator("[data-tree-group]").first().locator("..");
  await tree.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const zoneBox = await center(zone);
  const treeBox = (await tree.boundingBox())!;
  expect(zoneBox.y).toBeLessThan(treeBox.y + treeBox.height - 32);
  // 指在那一格的右端：跟手的那一行在指针右上方，这样它落在栏外，截图里那句话不被它盖住。
  const target = { x: zoneBox.box.x + zoneBox.box.width - 12, y: zoneBox.y };
  await page.mouse.move(target.x, target.y, { steps: 14 });
  await expect(zone).toHaveAttribute("data-lit", "");
  // 颜色合并（作者 11-17）以后拖到的那一格亮起来的底是 `#f6ead6`（~~`#f3e6d2` = rgb(243, 230, 210)~~，并进了那一格，类名没改）。
  await expect(zone).toHaveCSS("background-color", "rgb(246, 234, 214)");
  await expect(page.locator("[data-drop-line]")).toHaveCount(0);
  await page.screenshot({
    path: resolve(LOOSE_SHOTS, "4-drag-into-unvolumed.png"),
    clip: { x: 0, y: 60, width: 520, height: 840 },
    animations: "disabled",
  });

  await page.mouse.up();
  await expect(zone).toHaveCount(0);
  await expect
    .poll(() => places(world))
    .toEqual([
      ["c1", "v1", 0],
      ["c2", "v1", 1],
      ["c4", "v1", 2],
      ["c5", "v1", 3],
      ["c6", "v1", 4],
      ["c7", "v2", 0],
      ["c8", "v2", 1],
      ["c3", null, 0],
    ]);
  expect(await sidebar(page)).toEqual([
    ["卷一 · 青绫", ["1 入司", "2 名册", "3 南市", "4 火班", "5 对质"]],
    ["卷二 · 未名", ["6 旧档重启", "7 认纸"]],
    ["未分卷", ["8 青绫纸"]],
  ]);
  // 再拖一章：书里已经有「未分卷」那一组了，不再另画那一格。
  const next = await center(handleOf(page, "名册"));
  await page.mouse.move(next.x, next.y);
  await page.mouse.down();
  await page.mouse.move(next.x + 8, next.y + 16, { steps: 4 });
  await expect(page.locator("[data-drag-ghost]")).toBeVisible();
  await expect(zone).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});
