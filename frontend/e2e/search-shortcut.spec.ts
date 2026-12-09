import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 「搜索全书」上印的 ⌘K、搜索框角上印的 Esc，真按键（作者 09-29 同意修）。
 *
 * 这一条只有真浏览器答得了：⌘K 按在正文（`contenteditable`）里时，浏览器自己也想接这一下，拦没拦住、正文里有没有多出一个
 * 「k」，jsdom 里看不出来。平台按页面自己报的那一个算（`src/platform.ts`）；Windows 那一条在页面加载前把平台换掉。
 *
 * 不拦网络（README 第 1 条）。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const searchBox = (page: Page) => page.getByRole("textbox", { name: "搜索全书", exact: true });
const editor = (page: Page) => page.getByRole("textbox", { name: "章节正文" });

async function openWrite(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(editor(page)).toBeVisible();
  await expect(editor(page)).not.toHaveText("");
}

test("Mac：光标在正文里按 ⌘K 打开搜索，正文一个字没多；Esc 关掉", async ({ page }) => {
  await openWrite(page);
  const apple = await page.evaluate(() => /mac/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform));
  test.skip(!apple, "这一条按的是 ⌘；在非苹果机器上跑时由下一条（Ctrl+K）守");
  await expect(page.getByRole("button", { name: /搜索全书/ })).toContainText("⌘ K");

  const before = await editor(page).textContent();
  await editor(page).click();
  await page.keyboard.press("Meta+K");
  await expect(searchBox(page)).toBeVisible();
  await expect(searchBox(page)).toBeFocused();
  expect(await editor(page).textContent()).toBe(before);

  await page.keyboard.type("青绫");
  await expect(page.getByRole("list", { name: "搜索结果" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toHaveCount(0);
  // 只关搜索：人还在创作页，正文还在。
  await expect(editor(page)).toBeVisible();
});

test("Windows：按钮印 Ctrl+K，按 Ctrl+K 打开，Esc 关掉", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => ({ platform: "Windows" }), configurable: true });
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "Win32", configurable: true });
  });
  await openWrite(page);
  await expect(page.getByRole("button", { name: /搜索全书/ })).toContainText("Ctrl+K");

  const before = await editor(page).textContent();
  await editor(page).click();
  await page.keyboard.press("Control+K");
  await expect(searchBox(page)).toBeVisible();
  expect(await editor(page).textContent()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toHaveCount(0);
});
