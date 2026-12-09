import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 搜到的那句话在章纲里，点进去就落在章纲（大纲页「卷与章」那一章的章纲框），不进正文（作者 09-29 同意修）。
 *
 * 真后端、真搜：词先写进第 3 章的章纲——样例书的章都没有章纲，「鸢尾暗记」全书别处也没有，搜出来只会有章纲这一条。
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

const WORD = "鸢尾暗记";

test("搜一个只在章纲里的词，点结果落到那一章的章纲，不在正文", async ({ page }) => {
  const saved = await page.request.put(`${world.backendBase}/chapters/c3/outline`, {
    data: { text: `沈砚在信封背面认出${WORD}，决定先不声张。` },
  });
  expect(saved.ok()).toBe(true);

  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("button", { name: /搜索全书/ }).click();
  await page.getByRole("textbox", { name: "搜索全书", exact: true }).fill(WORD);

  const list = page.getByRole("list", { name: "搜索结果" });
  const hits = list.getByRole("button");
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toHaveAttribute("aria-label", /^打开章「.*青绫纸」的章纲$/);
  await hits.first().click();

  const outline = page.getByRole("textbox", { name: /^章纲 · .*青绫纸$/ });
  await expect(outline).toBeFocused();
  await expect(outline).toHaveValue(new RegExp(WORD));
  await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveCount(0);
});
