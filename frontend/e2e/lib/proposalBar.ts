import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 输入框正上方那一条（第二期 2c，作者 11-15 单子 order-tabs 5.2，`variants/ProposalBar.tsx`）：「提议 N 条 · M 条待处理 · 第 N 轮：……」（5.2 补 2）+ ⌃，
 * 不在预览、有待处理时带「进入审阅提议」。点它往上弹出一栏：最上面一格是 live 胶囊条（预览时），下面一行一项。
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

/**
 * 等 live 进了预览、把胶囊亮出来：**AI 顺势进的预览弹出栏收着**（`liveEnteredBy`，第二期 2c），那一条上写「预览中 n/N」，胶囊在收着的那一栏里——等到那一句（或者
 * 弹出栏已经开着、胶囊已经在），点开，交回胶囊（「审阅提议导航」）。~~直接等胶囊出现~~：AI 顺势进的那一种胶囊不在眼前，等到超时（第二期全量 @f0d258f 22 条红在这）。
 */
export async function openCapsule(page: Page, timeout = 30_000): Promise<Locator> {
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await expect(proposalBar(page).locator("[data-proposal-previewing]").or(capsule).first()).toBeVisible({ timeout });
  await openProposalPopup(page);
  await expect(capsule).toBeVisible();
  return capsule;
}

/**
 * 提议列表各段都开着（作者 11-21 起这张列表按状态分段、缺省只开待处理，处理过的几行在收着的段里不画，单子 order-proposal-sections）。问的是行本身的老测试
 * （次序、每一行的状态图标、各档的数和行对得上、点第几行）在页面脚本跑之前把「各段都开着」写进这台电脑的外观记录（`navelstar.appearance.v1` 的 `proposalSections`，
 * 同作者把各段都点开过），处理过的那几行照旧画。别的外观照原样留着。分段本身（先后、缺省开收、跳过去自己打开）在 `proposal-sections.spec.ts`。在 `page.goto` 之前调。
 */
export async function allProposalSectionsOpen(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const key = "navelstar.appearance.v1";
    let held: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
      if (typeof parsed === "object" && parsed !== null) held = parsed as Record<string, unknown>;
    } catch {
      held = {};
    }
    held.proposalSections = { adopted: true, rejected: true, superseded: true, stale: true, reverted: true, pending: true };
    window.localStorage.setItem(key, JSON.stringify(held));
  });
}
