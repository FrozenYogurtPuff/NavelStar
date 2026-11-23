import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { goTo, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 七页行上那几颗操作小图标一律「× 🔒 ↗」（作者 11-15「统一成× 🔒↗ 吧」，exp EXP-BATCH30 · 导航2，单子 order-collab-rail-fixups-1115）：从左到右删除、锁、
 * 跳过去；某一页没有某一颗就空着不画，剩下的照同一个先后。~~↗ 在锁左边~~（作者 10-21）推翻了。
 *
 * 每一种行按 DOM 先后认那三颗（删除 = `aria-label` 以「删除」或「连内容删除」打头的按钮；锁 = `data-lock-target`；跳过去 = 「去故事计划改…」那颗按钮，或者字是「↗」的那一枚），
 * 只看这三种、不看别的按钮（故事线抬头上的「＋ 在末尾添节点」、齿轮）。行里嵌着的下一层行（章里的节拍、节点下面的子节点）不算这一行的。
 *
 * - 正文：卷、章 × 🔒 ↗；节拍 × 🔒（没有 ↗）。
 * - 故事线：线抬头 × 🔒（没有 ↗）；节点 × 🔒（~~节点 🔒~~）；左栏每条线 × 🔒。
 * - 大纲（卷与章）、时序图（线清单）：行上一颗都没有。
 * - 时间轴：时间点、文件夹 × 🔒（没有 ↗；~~时间点 🔒，没有删除~~）。
 * 节点、时间点、左栏那几颗 × 是 BATCHDELETE 第 1 步加的（作者要「时间点 / 故事线节点行旁加删除按钮」「故事线侧栏每条线悬停出「删除」「锁」两颗」）。
 * - 设定卡、参考资料：× 🔒 ↗。
 * 锁着的行（正文那一章、设定卡、参考资料各锁一条）：平时只露锁（× 和 ↗ 透明），指上去两边出来，锁的 x 坐标不变；正文那一行锁和字数不相交。
 * 截图在 `.tmp/row-icon-order/`（七页各一张指在行上的，锁着的行各一张）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/row-icon-order");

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

type Kind = "delete" | "lock" | "jump";

/** `row` 里按 DOM 先后的那几颗（删除 / 锁 / 跳过去）；`skip` 认出来的嵌在里面的下一层行不算。 */
async function iconsOf(row: Locator, skip = ""): Promise<Kind[]> {
  return row.evaluate((root, skipSelector) => {
    const out: string[] = [];
    // `querySelectorAll` 交回来的就是文档先后。
    for (const node of root.querySelectorAll<HTMLElement>("*")) {
      if (skipSelector !== "") {
        const nested = node.closest(skipSelector);
        if (nested !== null && nested !== root && root.contains(nested)) continue;
      }
      const label = node.getAttribute("aria-label") ?? "";
      // 时间轴文件夹那一行的 × 叫「连内容删除「X」」（同详情里那一颗的说法，CONTROL 11-21 定 × = 连内容删除），也是删除那一颗。
      if (node.tagName === "BUTTON" && (label.startsWith("删除") || label.startsWith("连内容删除"))) out.push("delete");
      else if (node.hasAttribute("data-lock-target")) out.push("lock");
      else if (node.tagName === "BUTTON" && label.startsWith("去故事计划改")) out.push("jump");
      // 字是「↗」的那一枚（不在「去故事计划改」那颗按钮里面：那颗上面已经算过）。
      else if (node.children.length === 0 && (node.textContent ?? "").trim() === "↗" && node.closest('button[aria-label^="去故事计划改"]') === null) out.push("jump");
    }
    return out;
  }, skip) as Promise<Kind[]>;
}

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type Book = { volumes: { id: string; title: string }[]; chapters: { id: string; title: string }[] };

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const opacity = (target: Locator) => target.evaluate((element) => Number(getComputedStyle(element).opacity));

test("正文：卷、章 × 🔒 ↗，节拍 × 🔒", async ({ page, world }) => {
  const book = (await api(world, "GET", "/work")) as Book;
  const volume = book.volumes[0];
  await page.goto("/");
  await goTo(page, "正文");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const volumeHead = page.locator(`[data-lock-target="volume:${volume.id}"]`).locator("xpath=ancestor::div[contains(@class,'group')][1]");
  expect(await iconsOf(volumeHead)).toEqual(["delete", "lock", "jump"]);
  const chapter = page.locator('[data-chapter-block="c1"] > [data-chapter-row]');
  await chapter.hover();
  expect(await iconsOf(chapter)).toEqual(["delete", "lock", "jump"]);
  await shoot(page, "1-正文-章.png");
  const beat = page.locator('[data-beat-row="b4"]');
  await beat.hover();
  expect(await iconsOf(beat)).toEqual(["delete", "lock"]);
  await shoot(page, "1-正文-节拍.png");
});

/*
  节拍那一行的锁和章那一行的锁对齐成一列（作者 11-15 回「可以」，单子 order-chapter-header-three-lines · B）：节拍那一行没有 ↗，↗ 那一格空着，锁照样落在
  「× 🔒 ↗」中间那一格。同一棵树里章行、节拍行的锁 x 坐标相同；删除那颗 × 也和章那一行的 × 对齐。
*/
test("正文章树：节拍那一行的锁和章那一行的锁上下对齐（↗ 那一格空着），× 也对齐", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "正文");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const chapter = page.locator('[data-chapter-block="c3"] > [data-chapter-row]');
  const beat = page.locator('[data-beat-row="b4"]');
  const lockOf = (row: Locator) => row.locator("[data-lock-target]").first();
  const removeOf = (row: Locator) => row.locator('button[aria-label^="删除"]').first();
  await chapter.hover();
  const [chapterLock, chapterRemove] = [await lockOf(chapter).boundingBox(), await removeOf(chapter).boundingBox()];
  await beat.hover();
  const [beatLock, beatRemove] = [await lockOf(beat).boundingBox(), await removeOf(beat).boundingBox()];
  if (chapterLock === null || beatLock === null || chapterRemove === null || beatRemove === null) throw new Error("量不到");
  expect(Math.abs(beatLock.x - chapterLock.x), `锁：章 ${chapterLock.x} / 节拍 ${beatLock.x}`).toBeLessThanOrEqual(0.5);
  expect(Math.abs(beatRemove.x - chapterRemove.x), `×：章 ${chapterRemove.x} / 节拍 ${beatRemove.x}`).toBeLessThanOrEqual(0.5);
  // 节拍那一行的字数指着时让到 × 左边，不叠在一起（字数让位带 `transition`，等它挪到位）。
  const count = beat.getByRole("button", { name: /^节拍「.+」字数 \d+$/ });
  await expect
    .poll(async () => {
      const box = await count.boundingBox();
      return box === null ? Number.POSITIVE_INFINITY : box.x + box.width;
    }, { message: "字数和 × 叠在一起" })
    .toBeLessThanOrEqual(beatRemove.x + 0.5);
  await shoot(page, "7-正文-节拍锁对齐.png");
});

test("故事线：线抬头 × 🔒，节点 × 🔒，左栏每条线 × 🔒", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "故事线");
  const header = page.getByRole("tree", { name: "故事线大纲" }).locator("header").filter({ has: page.locator('[data-lock-target^="story_line:"]') }).first();
  await header.hover();
  expect(await iconsOf(header)).toEqual(["delete", "lock"]);
  const node = page.locator("[data-outline-row]").first();
  await node.hover();
  expect(await iconsOf(node, "[data-outline-row]")).toEqual(["delete", "lock"]);
  const railLine = page.getByRole("complementary", { name: "故事线" }).locator('[data-rail-line-actions="l1"]').locator("xpath=..");
  await railLine.hover();
  expect(await iconsOf(railLine)).toEqual(["delete", "lock"]);
  await shoot(page, "2-故事线.png");
});

test("大纲（卷与章）、时序图（线清单）：行上一颗都没有", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "大纲");
  const volumes = page.locator("aside[aria-label='卷与章']");
  await expect(volumes).toBeVisible();
  await volumes.getByRole("button").filter({ hasText: "入司" }).first().hover();
  expect(await iconsOf(volumes)).toEqual([]);
  await shoot(page, "3-大纲.png");
  await goTo(page, "时序图");
  const legend = page.locator("aside[aria-label='时序图']");
  await expect(legend).toBeVisible();
  await legend.getByRole("button").first().hover();
  expect(await iconsOf(legend)).toEqual([]);
  await shoot(page, "5-时序图.png");
});

test("时间轴：时间点、文件夹 × 🔒（没有 ↗）", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "时间轴");
  const point = page.locator('[data-row-id="t3"]').first();
  if (!(await point.isVisible())) await page.locator('[data-row-id="sf3"] button').first().click();
  const holder = page.locator('[data-lock-target="time_point:t3"]').locator("xpath=..");
  await point.hover();
  expect(await iconsOf(holder)).toEqual(["delete", "lock"]);
  const folder = page.locator('[data-lock-target="time_point:sf3"]').locator("xpath=..");
  await page.locator('[data-row-id="sf3"]').hover();
  expect(await iconsOf(folder)).toEqual(["delete", "lock"]);
  await shoot(page, "4-时间轴.png");
});

test("设定卡、参考资料：× 🔒 ↗", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "设定卡");
  await page.getByRole("tab", { name: "卡片", exact: true }).click();
  const card = page.locator('[data-world-list] [data-setting-row="k4"]');
  await card.hover();
  expect(await iconsOf(card.locator("xpath=.."))).toEqual(["delete", "lock", "jump"]);
  await shoot(page, "6-设定卡.png");
  await goTo(page, "参考资料");
  const material = page.locator('[data-material-row="m1"]');
  await material.hover();
  expect(await iconsOf(material.locator("xpath=.."))).toEqual(["delete", "lock", "jump"]);
  await shoot(page, "7-参考资料.png");
});

/** 点锁、把鼠标挪开；回 [锁、×、↗ 那几颗] 平时 / 指上去两种时候的样子。 */
async function lockedRow(page: Page, row: Locator, holder: Locator, shot: string) {
  await row.hover();
  const lock = holder.locator("[data-lock-target]").first();
  await lock.click();
  await expect(lock).toHaveAttribute("aria-pressed", "true");
  // 等锁那一笔落定（`aria-busy` 没了）再挪开：判据问的是「平时」那个稳态。
  await expect(lock).not.toHaveAttribute("aria-busy", "true");
  await page.mouse.move(2, 2);
  const remove = holder.locator('button[aria-label^="删除"]').first();
  await expect.poll(() => opacity(remove), { message: "锁着、没指着：× 该看不见" }).toBe(0);
  // ~~读一次~~：锁那颗带 `transition-opacity`，门槛满负载时这一下读在渐变途中（@9ac7461 读到 0.037，截图里那颗是按下的、只是还淡），等它稳下来。
  await expect.poll(() => opacity(lock), { message: "锁着、没指着：锁该露着" }).toBeGreaterThan(0.3);
  const before = await lock.boundingBox();
  await row.hover();
  await expect.poll(() => opacity(remove), { message: "指上去 × 该出来" }).toBe(1);
  const after = await lock.boundingBox();
  if (before === null || after === null) throw new Error("量不到锁");
  expect(Math.abs(after.x - before.x), "指上去锁挪了位置").toBeLessThanOrEqual(0.5);
  await shoot(page, shot);
  await page.mouse.move(2, 2);
  return lock;
}

test("锁着的行：平时只露锁，指上去 × 和 ↗ 出来、锁不挪；正文那一章锁和字数不相交", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "正文");
  const chapter = page.locator('[data-chapter-block="c3"] > [data-chapter-row]');
  await expect(chapter).toBeVisible();
  const lock = await lockedRow(page, chapter, chapter, "8-锁着-正文章.png");
  const count = chapter.locator('[title^="按字符数"]').first();
  if ((await count.count()) > 0 && (await count.isVisible())) {
    const [a, b] = [await lock.boundingBox(), await count.boundingBox()];
    if (a !== null && b !== null) {
      const apart = a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height;
      expect(apart, "锁着那一章：锁和字数叠在一起").toBe(true);
    }
  }

  await goTo(page, "设定卡");
  await page.getByRole("tab", { name: "卡片", exact: true }).click();
  const card = page.locator('[data-world-list] [data-setting-row="k4"]');
  await lockedRow(page, card, card.locator("xpath=.."), "8-锁着-设定卡.png");

  await goTo(page, "参考资料");
  const material = page.locator('[data-material-row="m1"]');
  await lockedRow(page, material, material.locator("xpath=.."), "8-锁着-参考资料.png");
  await expect(railItem(page, "设定卡")).toBeVisible();
});
