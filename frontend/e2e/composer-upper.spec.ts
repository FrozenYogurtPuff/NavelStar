import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 协作栏框上面那一块（`[data-composer-upper]`：停用告示、上下文标签、引用条）的高度上限（CONTROL 11-15 看 HISTPAGE 截图 07 / 08 / 10：1440×900 带停用告示时
 * 第三行标签只露半截、压在输入框提示字上）。~~最多 22vh~~ → 30vh；再放不下时露不出来的那一头渐隐（`CollabThread` 的 `useScrollEdges`）。
 *
 * 样书、不配模型（停用告示在），正文第 3 章：告示 + 三行标签一共 214px（探针量过）。
 * - 1440×900、1280×800：整块露着、不滚，每一枚标签整个在那一块里面，没有渐隐。
 * - 640 高：放不下 → 在自己里面滚，底边渐隐；滚到底以后顶边渐隐、底边不渐隐，最后一枚整个露出来。
 * 截图在 `.tmp/composer-upper/`。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/composer-upper");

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

const upper = (page: Page): Locator => page.locator("[data-collab-dock] [data-composer-upper]");

async function openChapter3(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByText("对话暂时停用")).toBeVisible();
  await expect(upper(page).locator('[data-context-chip="total"]')).toBeVisible();
}

/** 那一块的盒子、内容多高、露出来多高；每一枚标签的上下沿。 */
async function measure(page: Page) {
  return upper(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const chips = [...element.querySelectorAll<HTMLElement>("[data-context-chip]")].map((chip) => {
      const rect = chip.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    return {
      top: box.top,
      bottom: box.bottom,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      rows: new Set(chips.map((chip) => Math.round(chip.top))).size,
      chips,
      mask: getComputedStyle(element).maskImage || getComputedStyle(element).webkitMaskImage,
    };
  });
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
]) {
  test(`${size.width}×${size.height} 带停用告示：告示和三行标签整块露着、不滚、不渐隐，没有哪一枚被裁`, async ({ page }) => {
    await page.setViewportSize(size);
    await openChapter3(page);
    const got = await measure(page);
    expect(got.rows, "样书第 3 章该是三行标签（前提）").toBe(3);
    expect(got.scrollHeight, "内容比露出来的高：那一块在滚").toBeLessThanOrEqual(got.clientHeight + 1);
    for (const chip of got.chips) {
      expect(chip.top).toBeGreaterThanOrEqual(got.top - 0.5);
      expect(chip.bottom, "有一枚标签被那一块的下沿裁了").toBeLessThanOrEqual(got.bottom + 0.5);
    }
    await expect(upper(page)).not.toHaveAttribute("data-overflow-bottom", "");
    await expect(upper(page)).not.toHaveAttribute("data-overflow-top", "");
    expect(got.mask === "none" || got.mask === "" || got.mask === undefined).toBe(true);
    await shoot(page, `${size.width}x${size.height}-notice-chips.png`);
  });
}

test("窗口矮到放不下（1440×640）：在自己里面滚，底边渐隐；滚到底顶边渐隐、底边不渐隐，最后一枚整个露出来", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 640 });
  await openChapter3(page);
  const before = await measure(page);
  expect(before.scrollHeight, "这一档该放不下（前提）").toBeGreaterThan(before.clientHeight + 1);
  await expect(upper(page)).toHaveAttribute("data-overflow-bottom", "");
  await expect(upper(page)).not.toHaveAttribute("data-overflow-top", "");
  expect(before.mask).toContain("linear-gradient");
  await shoot(page, "1440x640-fade-bottom.png");

  await upper(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(upper(page)).toHaveAttribute("data-overflow-top", "");
  await expect(upper(page)).not.toHaveAttribute("data-overflow-bottom", "");
  const after = await measure(page);
  const last = after.chips.at(-1);
  if (last === undefined) throw new Error("一枚标签都没有");
  expect(last.bottom).toBeLessThanOrEqual(after.bottom + 0.5);
  await shoot(page, "1440x640-scrolled-fade-top.png");
});

/*
  窗口矮到协作栏装不下（CONTROL 11-15 整门槛 @0171895：diff-landing 1440×360 红在「协作目录那一行被挤没、点不到」）：协作格留着最小高度（160px，`CollabPane`），
  输入框那一截缩、只缩框上面那一块（在自己里面滚、底边渐隐），框和底下那一排整个露着、不被裁。
*/
test("窗口矮到装不下（1440×360）：协作格留着 ≥ 160px；框上面那一块缩到放得下、在自己里面滚、底边渐隐；框和底下那一排整个露着", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 360 });
  await openChapter3(page);
  // 协作格：常驻那一层（`paneHost`）里抬头那一行、输入框那一截之外的那一格（`CollabPane` 的根）。
  const pane = page.locator("[data-collab-host='pane'] > div:not([data-collab-head]):not([data-collab-dock])").first();
  const paneHeight = await pane.evaluate((element) => element.getBoundingClientRect().height);
  expect(paneHeight, "协作格被挤到最小高度以下").toBeGreaterThanOrEqual(159.5);
  const got = await measure(page);
  expect(got.scrollHeight, "框上面那一块该在自己里面滚（前提）").toBeGreaterThan(got.clientHeight + 1);
  await expect(upper(page)).toHaveAttribute("data-overflow-bottom", "");
  const dock = await page.locator("[data-collab-dock]").evaluate((element) => element.getBoundingClientRect());
  for (const target of [page.getByRole("textbox", { name: "对这一章说点什么" }), page.locator("[data-collab-dock] [data-composer-foot]")]) {
    const box = await target.boundingBox();
    if (box === null) throw new Error("量不到");
    expect(box.y, "被裁在协作栏上面").toBeGreaterThanOrEqual(dock.top - 0.5);
    expect(box.y + box.height, "露出协作栏下面").toBeLessThanOrEqual(dock.bottom + 0.5);
  }
  await shoot(page, "1440x360-short.png");
});
