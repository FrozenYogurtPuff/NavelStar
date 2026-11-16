import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 「上下文」那张卡怎么摊开（作者 11-14，单子 order-collab-layout-abcf · B）。
 *
 * ~~卡一直在、抬头那一行「上下文 · N 项」是开关~~——B 起默认收成输入框上面一排标签（`ContextChips`），卡只在摊开时画：点那一排里
 * 「共 N 项」那一枚（可访问名「上下文 · 共 N 项」）摊开，卡抬头「收起上下文」或再点那一枚收回。卡照旧只挂在正在说的那一条里（目录上没有）。
 * 各份 spec 原来各写一遍「进那一条 + 点抬头」，这里收成一份。
 */

/**
 * 开着的那个上下文弹窗（关着时不在）。~~摊开着的那张卡（`region`，挂在正在说的那一条里）~~——第二期 2d（作者 11-15，单子 order-tabs 5.2）：换成盖在整页上的弹窗，
 * 主页上也开得了；关它是右上角「关闭上下文」或再点「共 N 项」。
 */
export const contextCard = (page: Page): Locator => page.getByRole("dialog", { name: "上下文" });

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
    // ~~有标「当前」的那一行就点它~~：主页不再标「当前」（作者 11-15，单子 order-tabs 5.1）。点「＋ 新对话」（开在新标签里）。
    await sidebar.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(live).toBeVisible();
}

/** 打开上下文弹窗；交回弹窗。~~先进那一条（卡只挂在那里）~~——第二期 2d 起弹窗不挂在哪一条里，主页上也开得了。 */
export async function openContextCard(page: Page): Promise<Locator> {
  if (!(await contextCard(page).isVisible())) await contextToggle(page).click();
  await expect(contextToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(contextCard(page)).toBeVisible();
  return contextCard(page);
}

/**
 * 关上上下文弹窗（开着才关）：右上角「关闭上下文」。弹窗是盖在整页上的（`aria-modal`，底下一层遮罩），开着时点不到输入框、「发送」——~~卡挂在那一条里、
 * 开着照样能发~~（第二期 2d）。要发一句先关它。
 */
export async function closeContextCard(page: Page): Promise<void> {
  const card = contextCard(page);
  if (!(await card.isVisible())) return;
  await card.getByRole("button", { name: "关闭上下文" }).click();
  await expect(card).toBeHidden();
}
