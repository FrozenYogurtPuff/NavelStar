import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  删完底下那一行 5 秒后自己收（作者 11-21「最下侧的删除后toast大概5秒后消失」；单子 `orders/order-undo-toast.md`）。
  真浏览器只看两样：删一章 → 那一行出来 → 5 秒左右没了；指针停在上面不没、移开后从头数。⌘Z、换一句、撤回中那几支在 vitest（假时钟）。
  时间在页面里量（`performance.now()`，MutationObserver 记出来 / 没了那一刻，pointerleave 记离开那一刻）：不受 Playwright 往返的延迟影响；
  满负载时计时器只会晚到、不会早到，所以下限卡 4.9 秒，上限放宽到 7.5 秒。
*/

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

type Stamps = { shown?: number; left?: number; gone?: number };
type Watched = Window & { __undoStamps?: Stamps };

const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");
const acceptDialogs = (page: Page) => page.on("dialog", (dialog) => void dialog.accept());

async function openWrite(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(page.getByRole("complementary").first()).toBeVisible();
}

async function deleteChapterInTree(page: Page, id: string) {
  const row = page.locator(`[data-chapter-block="${id}"] [data-chapter-row]`).first();
  await row.hover();
  await row.getByRole("button", { name: /^删除「/ }).click();
}

/** 在页面里记：那一行出来、指针离开它、它没了那一刻。 */
async function watchBar(page: Page) {
  await page.evaluate(() => {
    const stamps: Stamps = {};
    (window as Watched).__undoStamps = stamps;
    new MutationObserver(() => {
      const bar = document.querySelector("[data-delete-undo]");
      const now = performance.now();
      if (bar !== null && stamps.shown === undefined) {
        stamps.shown = now;
        bar.addEventListener("pointerleave", () => {
          stamps.left = performance.now();
        });
      }
      if (bar === null && stamps.shown !== undefined && stamps.gone === undefined) stamps.gone = now;
    }).observe(document.body, { childList: true, subtree: true });
  });
}
const stamps = (page: Page): Promise<Stamps> => page.evaluate(() => ({ ...(window as Watched).__undoStamps }));

test("删一章 → 底下那一行出来 → 5 秒左右自己没了（页面里量：出来到没了 ≥ 4.9 秒、< 7.5 秒）", async ({ page }) => {
  acceptDialogs(page);
  await openWrite(page);
  await watchBar(page);
  await deleteChapterInTree(page, "c2");
  await expect(undoBar(page)).toContainText("已删除「第2章 名册」");
  await page.mouse.move(2, 2);
  await expect(undoBar(page)).toHaveCount(0, { timeout: 10_000 });
  const got = await stamps(page);
  const lasted = got.gone! - got.shown!;
  expect(lasted).toBeGreaterThanOrEqual(4900);
  expect(lasted).toBeLessThan(7500);
});

test("指针停在那一行上不没：停到出来 6 秒后还在；移开后从头数，离开到没了 ≥ 4.9 秒、< 7.5 秒", async ({ page }) => {
  acceptDialogs(page);
  await openWrite(page);
  await watchBar(page);
  await deleteChapterInTree(page, "c2");
  await expect(undoBar(page)).toContainText("已删除「第2章 名册」");
  await undoBar(page).locator("[data-delete-undo-note]").hover();
  await page.waitForFunction(
    () => {
      const shown = (window as Watched).__undoStamps?.shown;
      return shown !== undefined && performance.now() - shown >= 6000;
    },
    undefined,
    { timeout: 15_000 },
  );
  await expect(undoBar(page)).toContainText("已删除「第2章 名册」");
  await page.mouse.move(2, 2);
  await expect(undoBar(page)).toHaveCount(0, { timeout: 10_000 });
  const got = await stamps(page);
  expect(got.left, "指针离开那一下要记到").toBeDefined();
  const afterLeaving = got.gone! - got.left!;
  expect(afterLeaving).toBeGreaterThanOrEqual(4900);
  expect(afterLeaving).toBeLessThan(7500);
  expect(got.gone! - got.shown!).toBeGreaterThanOrEqual(10_900);
});
