import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 「上下文」那张卡怎么摊开（作者 11-14，单子 order-collab-layout-abcf · B）。
 *
 * ~~卡一直在、抬头那一行「上下文 · N 项」是开关~~——B 起默认收成输入框上面一排标签（`ContextChips`），卡只在摊开时画：点那一排里
 * 「共 N 项」那一枚（可访问名「上下文 · 共 N 项」）摊开，卡抬头「收起上下文」或再点那一枚收回。卡照旧只挂在正在说的那一条里（目录上没有）。
 * 各份 spec 原来各写一遍「进那一条 + 点抬头」，这里收成一份。
 */

/** 摊开着的那张卡（收着时不在）。 */
export const contextCard = (page: Page): Locator => page.getByRole("region", { name: "上下文" });

/** 输入框上面那一排标签里「共 N 项」那一枚。 */
export const contextToggle = (page: Page): Locator =>
  page.locator("[data-context-chips]").getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });

/**
 * 进到正在说的那一条（卡只挂在那里）：开页停在「历史」目录时，有标「当前」的那一行就点它，还没有一条对话就点目录抬头上那颗「＋ 新对话」
 * （正在说的那一条抬头上也有一颗同名的，看目录时它连同那一片一起 `hidden`：只点看得见的那一颗）。
 */
export async function enterLiveThread(page: Page): Promise<void> {
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const live = sidebar.locator('[data-collab-view="live"]');
  if (!(await live.isVisible())) {
    const current = sidebar.locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await sidebar.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(live).toBeVisible();
}

/** 进那一条、摊开那张卡；交回卡。 */
export async function openContextCard(page: Page): Promise<Locator> {
  await enterLiveThread(page);
  if (!(await contextCard(page).isVisible())) await contextToggle(page).click();
  await expect(contextToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(contextCard(page)).toBeVisible();
  return contextCard(page);
}
