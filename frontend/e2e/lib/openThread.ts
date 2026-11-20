import { expect, type Locator, type Page } from "@playwright/test";
import { pickOpenCopy } from "./nav";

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
 *
 * 标签页里先按协作那一组**挂上的标签**认（「标签 → 这一格」：这一格跟着挂上的标签走）：挂上的不是主页「协作」，就等那一条露出来（或者那个标签回了主页——
 * 记着的那一条已经删了）再看。~~落定了就一次性看露没露~~：照标签记录开的书，那一条要等「记着的那几条还在不在」那一问回来才钉上（`VariantAWrite` 的
 * `recordChecked`），这之前 `data-open-thread` 已经落定（初值「目录」）——满负载下那一问慢，一次性看就看早了，没点「列表」，目录里那一行永远等不到
 * （fe-railfit 整门槛 @d10e9bc collab-empty-book 红在这一拍；单跑 10 次不红）。不在标签页里（协作格不在哪一组里）照旧一次性看。
 */
export async function backToDirectory(page: Page, sidebar: Locator): Promise<void> {
  await openThreadSettled(page);
  const live = sidebar.locator('[data-collab-view="live"]');
  const group = page.locator("[data-tab-group]").filter({ has: sidebar });
  if ((await group.count()) === 1) {
    const home = group.getByRole("tab", { name: "协作", exact: true, selected: true });
    await expect(live.or(home).first()).toBeVisible();
  }
  if (await live.isVisible()) await sidebar.getByRole("button", { name: "列表", exact: true }).click();
}

/**
 * 从目录点进一条：先回到目录（`backToDirectory`），再点那一行。那一条在别的标签开着（作者 11-20 同一条对话能开两份）：弹小列表，点头一行切过去（`pickOpenCopy`，同从前）。
 */
export async function enterFromDirectory(page: Page, sidebar: Locator, row: Locator): Promise<void> {
  await backToDirectory(page, sidebar);
  await row.click();
  await pickOpenCopy(page);
}
