import { expect, test as base, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  第二期返修（order-tabs2-fixups ③，作者 11-16 看截图后定的）。作者原话：「提议x条和live mode合并到一个区域内，不要分割线，同时改掉所有live mode的说法，就叫做审阅提议等。
  原来原型里面标签页的折叠按钮很好看，现在改成最小化按钮不好看了，请改回去。最大化同理。标签页之间应该有分隔，现在看着都混到一起了。」

  D. 提议条和审阅那一块是一个区域：展开的那一块、底下那一行在同一个框里，中间没有分割线；框的下边贴着输入框白框（两个之间没有边框线、没有空隙）。
  E. 屏幕上（字、读屏名、悬停提示）不再有「live mode」：进入审阅提议、胶囊上、退出那一颗都是「审阅提议」这一套。
  F. 标签组两头那两颗是原型那颗「侧边面板」线条图标（~~「−」~~），收起以后竖条最上面的还原也是。
  G. 标签一块一块分开：相邻两个之间有空、每一块有自己的边；开 3 个、开 10 个都分得开。
  真浏览器、真后端，不拦网络。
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

const right = (page: Page) => page.locator('[data-tab-group="right"]');
const bar = (page: Page) => right(page).locator("[data-proposal-bar]");

async function openThread(page: Page, world: World) {
  await proposeTextRounds(world, { threadId: "e2e-fix2", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await page.goto("/");
  await right(page).locator('[data-thread-row="e2e-fix2"] > button').first().click();
  await expect(bar(page).locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 30_000 });
}

/** 提议条那个框和输入框白框：两个的几何和边框。 */
async function joint(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>('[data-tab-group="right"] [data-proposal-bar]')!;
    const dock = shell.closest<HTMLElement>("[data-collab-dock]")!;
    const box = dock.querySelector<HTMLElement>("[data-composer-box]")!;
    const a = shell.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const sa = getComputedStyle(shell);
    const sb = getComputedStyle(box);
    const head = shell.querySelector<HTMLElement>("[data-collab-head]");
    const popup = shell.querySelector<HTMLElement>("[data-proposal-popup]");
    return {
      gap: b.top - a.bottom,
      sameWidth: Math.abs(a.width - b.width) < 1,
      barBottomBorder: sa.borderBottomWidth,
      boxTopBorder: sb.borderTopWidth,
      boxTopRadius: sb.borderTopLeftRadius,
      headBottomBorder: head === null ? null : getComputedStyle(head).borderBottomWidth,
      popupInShell: popup === null ? null : shell.contains(popup),
      popupBorder: popup === null ? null : getComputedStyle(popup).borderBottomWidth,
    };
  });
}

test("D 提议条和审阅那一块是一个区域、没有分割线、下边接着输入框（不在审阅、审阅中展开、审阅中收起）", async ({ page, world }) => {
  test.setTimeout(120_000);
  await openThread(page, world);
  const closed = await joint(page);
  expect(closed).toMatchObject({ sameWidth: true, barBottomBorder: "0px", boxTopBorder: "0px", boxTopRadius: "0px", popupInShell: null });
  expect(Math.abs(closed.gap)).toBeLessThan(1);

  await bar(page).getByRole("button", { name: "进入审阅提议" }).click();
  await expect(bar(page).locator("[data-proposal-popup]")).toBeVisible();
  await expect(bar(page).getByRole("group", { name: "审阅提议导航" })).toBeVisible();
  const open = await joint(page);
  // 展开那一块在同一个框里，审阅那一格底下、展开那一块底下都没有分隔线。
  expect(open).toMatchObject({ popupInShell: true, headBottomBorder: "0px", popupBorder: "0px", barBottomBorder: "0px", boxTopBorder: "0px" });
  expect(Math.abs(open.gap)).toBeLessThan(1);

  await bar(page).getByRole("button", { name: "收起提议" }).click();
  await expect(bar(page).locator("[data-proposal-previewing]")).toHaveText("审阅中 1/1");
  const folded = await joint(page);
  expect(Math.abs(folded.gap)).toBeLessThan(1);
  expect(folded.boxTopBorder).toBe("0px");
});

test("E 屏幕上不再有「live mode」：进入审阅提议、胶囊、退出、收起时那一行、正文那一句——字、读屏名、悬停提示都是「审阅提议」那一套", async ({ page, world }) => {
  test.setTimeout(120_000);
  await openThread(page, world);
  const words = () =>
    page.evaluate(() => {
      const found: string[] = [];
      const seen = (text: string | null) => {
        if (text !== null && /live\s*mode/i.test(text)) found.push(text);
      };
      seen(document.body.innerText);
      for (const node of document.querySelectorAll("[aria-label], [title]")) {
        seen(node.getAttribute("aria-label"));
        seen(node.getAttribute("title"));
      }
      return found;
    });
  // 进之前：提议条上那颗。
  await expect(bar(page).getByRole("button", { name: "进入审阅提议" })).toHaveAttribute("title", "进入审阅提议");
  expect(await words()).toEqual([]);
  await bar(page).getByRole("button", { name: "进入审阅提议" }).click();
  const nav = bar(page).getByRole("group", { name: "审阅提议导航" });
  await expect(nav).toBeVisible();
  await expect(nav).toContainText("审阅提议");
  await expect(nav.getByRole("button", { name: "退出审阅" })).toBeVisible();
  await expect(right(page).getByText("正在审阅提议", { exact: true })).toBeVisible();
  expect(await words()).toEqual([]);
  await bar(page).getByRole("button", { name: "收起提议" }).click();
  await expect(bar(page).getByRole("button", { name: "退出审阅" })).toBeVisible();
  expect(await words()).toEqual([]);
  // 换到大纲页（审阅照旧开着）：那一页上也没有。~~大纲页锁着时那一句~~——这一条提议是改正文的，大纲不锁；锁着时那一句的新说法由 e2e outline-formal 按字守着。
  await railItem(page, "大纲").click();
  await expect(bar(page).getByRole("button", { name: "退出审阅" })).toBeVisible();
  expect(await words()).toEqual([]);
});

test("F 标签组两头那两颗是原型那颗侧边面板图标；收起以后竖条最上面的还原也是", async ({ page }) => {
  await page.goto("/");
  // 按钮里那颗图（~~`getAttribute` 取~~：图不在时它一直等到整条超时，刀 t10 那一趟红在超时上，不是断言）。
  const icon = (selector: string) => page.locator(`${selector} svg`);
  await expect(icon('[data-tab-minimize="left"]')).toHaveAttribute("data-icon", "group-fold-left");
  await expect(icon('[data-tab-minimize="right"]')).toHaveAttribute("data-icon", "group-fold-right");
  await expect(page.locator('[data-tab-minimize="left"]')).not.toHaveText("−");
  await page.locator('[data-tab-minimize="right"]').click();
  await expect(icon('[data-tab-restore="right"]')).toHaveAttribute("data-icon", "group-unfold-right");
  await page.locator('[data-tab-restore="right"]').click();
  await page.locator('[data-tab-minimize="left"]').click();
  await expect(icon('[data-tab-restore="left"]')).toHaveAttribute("data-icon", "group-unfold-left");
});

/** 左组标签：每一块的边、相邻两块之间空多少。 */
async function tabGaps(page: Page) {
  return page.evaluate(() => {
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-tab-group="left"] [role="tab"][data-tab-id]')];
    return {
      count: tabs.length,
      borders: tabs.map((tab) => getComputedStyle(tab).borderLeftWidth),
      radii: tabs.map((tab) => getComputedStyle(tab).borderTopLeftRadius),
      gaps: tabs.slice(1).map((tab, index) => tab.getBoundingClientRect().left - tabs[index].getBoundingClientRect().right),
    };
  });
}

test("G 标签一块一块分开：开 3 个、开 10 个（变窄、放不下的挪进「⌄ N」）相邻两个之间都有空、每一块自己有边、上面两角圆", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await railItem(page, "正文").click();
  const openChapter = async (title: string) => {
    await page.locator("[data-tree-row] [data-chapter-row]", { hasText: title }).first().click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
  };
  for (const title of ["名册", "青绫纸"]) await openChapter(title);
  const three = await tabGaps(page);
  expect(three.count).toBe(3);
  for (const gap of three.gaps) expect(gap).toBeGreaterThanOrEqual(2);
  expect(new Set(three.borders)).toEqual(new Set(["1px"]));
  expect(new Set(three.radii)).toEqual(new Set(["8px"]));

  for (const title of ["南市", "火班", "对质", "旧档重启", "认纸"]) await openChapter(title);
  await railItem(page, "故事线").click();
  await railItem(page, "大纲").click();
  const ten = await tabGaps(page);
  // 栏里画着的 + 「⌄」上的数 = 10（~~栏里 10 个、横着滚~~：作者 11-22 起放不下的挪进「⌄ N」，单子 order-tab-overflow）；画着的至少两个才量得出缝。
  const hidden = Number(await page.locator('[data-tab-list="left"]').getAttribute("data-tab-hidden-count"));
  expect(ten.count + hidden).toBe(10);
  expect(ten.count).toBeGreaterThanOrEqual(2);
  for (const gap of ten.gaps) expect(gap).toBeGreaterThanOrEqual(2);
  expect(new Set(ten.borders)).toEqual(new Set(["1px"]));
  await page.setViewportSize({ width: 1280, height: 800 });
  const narrow = await tabGaps(page);
  for (const gap of narrow.gaps) expect(gap).toBeGreaterThanOrEqual(2);
});
