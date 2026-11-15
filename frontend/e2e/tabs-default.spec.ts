import { expect, test as base, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 没有标签记录的书怎么摆（作者 11-15「新打开一本书时，默认左栏是正文，右栏是协作主页」；CONTROL 11-16 要求守产品那条路——vitest 里用 `initialSurface`
 * 从故事计划 / 世界观开书的那几份走不到这里，产品不传那个参数）。真后端、样书，不读 ./data。
 *
 * - 清掉这本书的标签记录开书：左组只有一个标签、是正文第一章，正文页就在左组里；右组只有一个标签、是协作，统一侧边栏在右组里；图标栏亮的是「正文」。
 * - 先去故事线（记录里存的是故事线）、再清掉记录重开：照样是正文第一章 + 协作——不拿「上次停在哪一种页面」当第一个标签。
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

const TABS_PREFIX = "navelstar.tabs.v1:";

/** 这本书第一章的章名（会话开书停在的那一章：`work.chapters[0]`）。 */
async function firstChapterTitle(world: World): Promise<string> {
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { chapters: { title: string }[] };
  const title = work.chapters[0]?.title;
  if (title === undefined) throw new Error("样书没有章");
  return title;
}

/** 之后每一次载入页面、程序的脚本跑起来之前，清掉标签记录（不在页面里清：标签层存盘是延后 400ms 的，清完到重开之间可能又写回去）。 */
async function clearTabRecordsOnLoad(page: Page) {
  await page.addInitScript((prefix) => {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith(prefix)) window.localStorage.removeItem(key);
  }, TABS_PREFIX);
}

const tabRecords = (page: Page) =>
  page.evaluate((prefix) => Object.keys(window.localStorage).filter((key) => key.startsWith(prefix)).length, TABS_PREFIX);

async function expectFreshBook(page: Page, title: string) {
  const left = page.locator('[data-tab-group="left"]');
  const right = page.locator('[data-tab-group="right"]');
  await expect(left.getByRole("tab")).toHaveCount(1);
  await expect(left.getByRole("tab")).toHaveAccessibleName(`1 ${title}`);
  await expect(left.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(left.getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(right.getByRole("tab")).toHaveCount(1);
  await expect(right.getByRole("tab")).toHaveAccessibleName("协作");
  await expect(right.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(right.getByRole("complementary", { name: "统一侧边栏" })).toBeVisible();
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
}

test("清掉标签记录开书：左组正文第一章、右组协作", async ({ page, world }) => {
  const title = await firstChapterTitle(world);
  await clearTabRecordsOnLoad(page);
  await page.goto("/");
  await expectFreshBook(page, title);
});

test("上次停在故事线、标签记录清掉了：重开照样是左组正文第一章、右组协作", async ({ page, world }) => {
  const title = await firstChapterTitle(world);
  await page.goto("/");
  await railItem(page, "故事线").click();
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  // 记录真的存过（不然下面「清掉」什么都没清）。
  await expect.poll(() => tabRecords(page)).toBe(1);
  await clearTabRecordsOnLoad(page);
  // 重开以后不再数记录：开书那几下会再存一份（延后 400ms），数到 1 也不说明没清掉。
  await page.reload();
  await expectFreshBook(page, title);
});
