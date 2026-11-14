import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 故事计划「大纲」页两处（作者 10-06 在 5174 上用 Agentation 圈的）：
 *
 * 1. 顶上那一条抬头（「大纲」小标题 + 全书「N 字」）：「去掉这一栏」——这一格最上面直接是左边「卷与章」那条快速道和右边那一块。
 * 2. 「卷与章」那条快速道上「加个勾选框，显示节拍」（10-06）；10-07 改名「显示全部节拍」、挪到卷胶囊下面，勾上列所有章的节拍、不勾只列
 *    当前章：缺省不勾、只列当前章 → 勾上 → 三章的节拍都在 → 刷新（重开页面）还勾着、三章都在 → 取消 → 只剩当前章。
 *    ~~缺省勾着；取消 → 章树、章卡里当前章的节拍不列~~。
 *
 * 真后端、样例书（第 1 章两拍、第 2 章一拍、第 3 章三拍，一共八章），创作页先开第 3 章「青绫纸」（当前章）。不拦网络（README 第 1 条）。
 * 截图 `.tmp/outline-page-tweaks/`：`1-no-header.png` 去掉抬头之后的整页、`2-beats-current.png` 不勾（只列当前章）、`3-beats-all.png` 勾上（全部章）。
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
const toggle = (page: Page) => rail(page).getByRole("checkbox", { name: "显示全部节拍" });
/** 章树、章卡里列着的节拍那一块各几份（当前章那一份；「这一章还没有节拍」那一句也算一份）。 */
async function lists(page: Page) {
  return {
    rail: await page.locator('[data-outline-beats="rail"]').count(),
    card: await page.locator('[data-outline-beats="card"]').count(),
  };
}

async function goToOutline(page: Page) {
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(surface(page)).toBeVisible();
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("顶上那一条抬头没了；「显示全部节拍」缺省不勾、只列当前章 → 勾上，三章都在 → 刷新还勾着 → 取消，只剩当前章", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("青绫纸");
  await goToOutline(page);

  // —— 1. 抬头没了：这一格里没有「大纲」两个字、没有全书字数；最上面直接是快速道那一行 ——
  await expect(surface(page).getByText("大纲", { exact: true })).toHaveCount(0);
  await expect(surface(page).getByText(/^\d+ 字$/)).toHaveCount(0);
  /*
    ~~这一格最上面直接是「卷与章」那条快速道~~：作者 11-14 批的左侧导航把它挪进常驻的列表栏（列表栏顶上「大纲 ＋新增卷」那一行是七页同一个骨架的
    页头，单子 order-left-rail；全书字数没回来）。这一格里照旧没有抬头（上面两句）。
  */
  await expect(page.locator('[data-list-column] aside[aria-label="卷与章"]')).toHaveCount(1);
  await shoot(page, "1-no-header.png");

  // —— 2. 缺省不勾：章树、章卡里只列当前章（第 3 章）那三拍 ——
  await expect(toggle(page)).not.toBeChecked();
  expect(await lists(page)).toEqual({ rail: 1, card: 1 });
  await expect(page.locator('[data-outline-beats="rail"] [data-outline-beat]')).toHaveCount(3);
  await shoot(page, "2-beats-current.png");

  // 勾上：有节拍的三章都列，六拍都在（一拍都没有的那五章不摆「这一章还没有节拍」）。
  await toggle(page).check();
  await expect.poll(() => lists(page)).toEqual({ rail: 3, card: 3 });
  await expect(page.locator('[data-outline-beats="rail"] [data-outline-beat]')).toHaveCount(6);
  await expect(page.locator('[data-outline-beats="card"] [data-outline-beat]')).toHaveCount(6);
  await shoot(page, "3-beats-all.png");

  // 刷新（整页重开，从存下的外观设置读回来）：还勾着、三章都在。
  await page.reload();
  await goToOutline(page);
  await expect(toggle(page)).toBeChecked();
  await expect.poll(() => lists(page)).toEqual({ rail: 3, card: 3 });
  await expect(page.locator('[data-outline-beats="card"] [data-outline-beat]')).toHaveCount(6);

  // 取消：只剩当前章——刷新之后当前章回到开书时的第一章，就是带「正在写」的那一张章卡。
  await toggle(page).uncheck();
  await expect.poll(() => lists(page)).toEqual({ rail: 1, card: 1 });
  const only = page.locator("[data-outline-row]").filter({ has: page.locator('[data-outline-beats="card"]') });
  await expect(only).toHaveCount(1);
  await expect(only.locator("[data-writing-now]")).toHaveCount(1);
});
