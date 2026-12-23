import { expect, test as base, type Page } from "@playwright/test";
import { goTo, railItem } from "./lib/nav";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 卷头右键菜单（单子 UIPOLISH 1）真浏览器里那几样 jsdom 看不出来的：
 * - 灰着那一项真的是灰的（返修 2：原先那一档颜色没定义，浏览器退回正文色，第一卷的「上移」看着和「下移」一样）；浅色、深色各量一次。
 * - 画着 AI 影子（进审阅）时三项都灰着，悬停说的是同一处别的改动那一句。
 * 顺带：时序图第一次进来，样例书主线停在点最多的那一层（返修 2：5 个点，同改前）。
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

const menu = (page: Page) => page.locator("[data-row-menu]");
const colorOf = (page: Page, label: string) =>
  menu(page).getByRole("menuitem", { name: label }).evaluate((one) => getComputedStyle(one).color);

async function openVolumeMenu(page: Page) {
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.locator("[data-tree-head][data-tree-row]").first().click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}：第一卷的「上移」灰着，看得出和「下移」不一样`, async ({ page }) => {
    if (theme === "dark") {
      await page.addInitScript(() =>
        window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ theme: { id: "night", custom: { from: "night", bg: null } } })),
      );
    }
    await page.goto("/");
    await openVolumeMenu(page);
    await expect(menu(page).getByRole("menuitem", { name: "上移" })).toBeDisabled();
    await expect(menu(page).getByRole("menuitem", { name: "下移" })).toBeEnabled();
    const [off, on] = [await colorOf(page, "上移"), await colorOf(page, "下移")];
    expect(off, "灰着那一项和能点的一个颜色").not.toBe(on);
    // 灰着那一档是调色板里那一个（`--c-b5aca2`），不是退回来的正文色。
    const palette = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--c-b5aca2)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(off).toBe(palette);
  });
}

test("进审阅时卷头菜单三项都灰着，悬停说的是同一处别的改动那一句", async ({ page, world }) => {
  await proposeToolRounds(world, {
    threadId: "e2e-structure-edits",
    chapterId: "c3",
    rounds: [[{ tool: "propose_beat", args: { action: "rename", id: "b5", title: "未拆的信（改）", rationale: "e2e" } }]],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await page.getByRole("button", { name: "进入审阅提议" }).click();
  await page.locator("[data-tree-head][data-tree-row]").first().click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  for (const label of ["重命名", "上移", "下移"]) {
    const item = menu(page).getByRole("menuitem", { name: label });
    await expect(item).toBeDisabled();
    await expect(item).toHaveAttribute("title", new RegExp(`先不能${label}`));
  }
});

test("时序图第一次进来：样例书主线停在点最多的那一层（5 个点）", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "时序图");
  await expect(page.locator("[data-chart-mark]").first()).toBeVisible();
  await expect(page.locator("[data-chart-mark]")).toHaveCount(5);
});
