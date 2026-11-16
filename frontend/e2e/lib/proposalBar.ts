import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 输入框正上方那一条（第二期 2c，作者 11-15 单子 order-tabs 5.2，`variants/ProposalBar.tsx`）：「提议 N 条 · M 条待处理 · 第 N 轮：……」（5.2 补 2）+ ⌃，
 * 不在预览、有待处理时带「进入 live mode」。点它往上弹出一栏：最上面一格是 live 胶囊条（预览时），下面一行一项。
 */
export const proposalBar = (page: Page): Locator => page.locator("[data-proposal-bar]");

/** 那一条往上弹出的那一栏（开着时才在）。 */
export const proposalPopup = (page: Page): Locator => page.locator("[data-proposal-popup]");

/**
 * 把弹出栏打开（开着就不点）。作者自己点「进入」、卡上 ↗、一行「预览」进的预览，这一栏自己打开；**AI 在预览没开时提了新的、顺势进的预览这一栏收着**
 * （`liveEnteredBy`，第二期全量 @980cf00 collab-running U6：打开会盖住刚回来的话、失败那一格的「重试」）——要用胶囊上那几颗，先点开，作者也是这样点的。
 */
export async function openProposalPopup(page: Page): Promise<void> {
  if (await proposalPopup(page).isVisible()) return;
  await proposalBar(page).locator("[data-proposal-toggle]").click();
  await expect(proposalPopup(page)).toBeVisible();
}
