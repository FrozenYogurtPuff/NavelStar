import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 开页那一下「上次开着哪条」落定了（EXP-BATCH13 单 32：刷新、重开书以后回到原来开着的那一条，`GET /agent/open-thread`）。
 *
 * 读回来之前协作格是初值「目录」，读回来紧接着可能换到那一条里——那一拍里去点目录里的一行会点空（行跟着目录一起藏了）。所以跨过刷新以后要点目录的，
 * 先等它：`VariantAWrite` 的 `CollabTab` 把这一刻写在 `[data-open-thread]` 上（`pending` 是还在读）。
 */
export async function openThreadSettled(page: Page): Promise<void> {
  await expect(page.locator("[data-open-thread]")).not.toHaveAttribute("data-open-thread", "pending");
}

/**
 * 回到目录：等开页那一下落定，眼前是正在说的那一条（刷新以后回到了原来开着的那一条里）就点「历史」。
 *
 * 看的是「正在说的那一条露没露着」，不是「要点的那一行在不在眼前」：停在目录上、目录还没读回来时那一行也不在，那时「历史」那一颗也不在（它长在正在说的
 * 那一条抬头上）。
 */
export async function backToDirectory(page: Page, sidebar: Locator): Promise<void> {
  await openThreadSettled(page);
  if (await sidebar.locator('[data-collab-view="live"]').isVisible()) await sidebar.getByRole("button", { name: "历史", exact: true }).click();
}

/** 从目录点进一条：先回到目录（`backToDirectory`），再点那一行。 */
export async function enterFromDirectory(page: Page, sidebar: Locator, row: Locator): Promise<void> {
  await backToDirectory(page, sidebar);
  await row.click();
}
