import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 故事计划「大纲」页两处（作者 10-06 在 5174 上用 Agentation 圈的）：
 *
 * 1. 顶上那一条抬头（「大纲」小标题 + 全书「N 字」）：「去掉这一栏」——这一格最上面直接是左边「卷与章」那条快速道和右边那一块。
 * 2. 「卷与章」上方「加个勾选框，显示节拍」：缺省勾着；取消 → 章树、章卡里当前章的节拍不列 → 刷新（重开页面）还是不列 → 勾上 → 回来。
 *
 * 真后端、样例书，创作页先开第 3 章「青绫纸」（当前章，三拍）。不拦网络（README 第 1 条）。截图 `.tmp/outline-page-tweaks/`：
 * `1-no-header.png` 去掉抬头之后的整页、`2-beats-on.png` 勾着、`3-beats-off.png` 不勾。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/outline-page-tweaks");

let world: World;
test.beforeAll(async () => {
  world = await startSampleWorld();
});
test.afterAll(async () => {
  await disposeAllWorlds();
});
test.use({ viewport: { width: 1440, height: 900 } });

const surface = (page: Page) => page.getByTestId("volumes-surface");
const rail = (page: Page) => page.getByRole("complementary", { name: "卷与章" });
const toggle = (page: Page) => rail(page).getByRole("checkbox", { name: "显示节拍" });
/** 章树、章卡里列着的节拍那一块各几份（当前章那一份；「这一章还没有节拍」那一句也算一份）。 */
async function lists(page: Page) {
  return {
    rail: await page.locator('[data-outline-beats="rail"]').count(),
    card: await page.locator('[data-outline-beats="card"]').count(),
  };
}

async function goToOutline(page: Page) {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(surface(page)).toBeVisible();
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("顶上那一条抬头没了；「显示节拍」缺省勾着 → 取消，节拍不见 → 刷新还是不见 → 勾上，回来", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("青绫纸");
  await goToOutline(page);

  // —— 1. 抬头没了：这一格里没有「大纲」两个字、没有全书字数；最上面直接是快速道那一行 ——
  await expect(surface(page).getByText("大纲", { exact: true })).toHaveCount(0);
  await expect(surface(page).getByText(/^\d+ 字$/)).toHaveCount(0);
  expect(await surface(page).evaluate((el) => el.firstElementChild?.querySelector('aside[aria-label="卷与章"]') !== null)).toBe(true);
  await shoot(page, "1-no-header.png");

  // —— 2. 缺省勾着：章树、章卡里列着当前章那三拍 ——
  await expect(toggle(page)).toBeChecked();
  expect(await lists(page)).toEqual({ rail: 1, card: 1 });
  await expect(page.locator('[data-outline-beats="rail"] [data-outline-beat]')).toHaveCount(3);
  await shoot(page, "2-beats-on.png");

  // 取消：两处一起没了。
  await toggle(page).uncheck();
  await expect(page.locator("[data-outline-beats]")).toHaveCount(0);
  await shoot(page, "3-beats-off.png");

  // 刷新（整页重开，从存下的外观设置读回来）：还是不勾、不列。
  await page.reload();
  await goToOutline(page);
  await expect(toggle(page)).not.toBeChecked();
  await expect(page.locator("[data-outline-beats]")).toHaveCount(0);

  // 勾上：回来。
  await toggle(page).check();
  await expect.poll(() => lists(page)).toEqual({ rail: 1, card: 1 });
});
