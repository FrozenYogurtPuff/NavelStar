import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { clickRailPage, exportManuscript, goTo, openMore, pinRail, rail, railItem, type RailPage } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 左侧导航（作者 11-14 批，单子 order-left-rail）：拆掉顶栏，换页挪进最左边的图标栏；七页的左栏一个骨架、常驻。判据照单子第 4 节：
 * - 1440×900、1280×800 两种窗口下七页都没糊（`[data-squeezed]` 0 个），各截一张（`.tmp/left-rail/`，交活的截图）；
 * - 七页之间来回切：图标栏、列表栏、协作栏是同一个 DOM 节点，对话滚到的位置、输入框没发的字都在；
 * - 顶上没有顶栏：书名能改名、「已保存」照常、回书架能用；
 * - 原来「···」里每一项都从「设置 / 更多」打得开，世界观页也能；
 * - 时序图左栏点线，图上换成那一条的节点；
 * - 窗口矮过整条图标栏：中间换页那几组自己滚、每一项滚得到点得到，书架、浮窗 / 设置 / 更多整颗在窗口里，「更多」弹出来的菜单不被裁。
 */
const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(["model-a"]);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/left-rail");

async function configureModel(world: World, provider: FakeChatProvider) {
  const put = (route: string, body: unknown) =>
    fetch(`${world.backendBase}${route}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  await put("/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: ["model-a"] });
  await put("/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const composer = (page: Page) => page.getByRole("textbox", { name: "对这一章说点什么" });

/** 照原型那七张的样子摆每一页（同一本样书）：选中的东西同 `proto-rail4.mjs` 截的那一刻。 */
async function stage(page: Page, world: World, label: RailPage) {
  await goTo(page, label);
  if (label === "正文") {
    await page.locator("[data-list-column]").getByText("入司", { exact: true }).click();
    await expect(composer(page)).toBeVisible();
  }
  if (label === "故事线") {
    await page.getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: "主线", exact: true }).getByRole("textbox", { name: "1 标题", exact: true }).click();
  }
  if (label === "时间轴") {
    await page.locator("[data-list-column]").getByRole("button", { name: /^入司夜/ }).click();
  }
  if (label === "设定卡") {
    const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { concepts: { id: string; title: string }[] };
    const card = work.concepts.find((one) => one.title === "北衙")!;
    await page.getByRole("tab", { name: "卡片", exact: true }).click();
    await page.locator(`[data-world-list] [data-setting-row="${card.id}"]`).click();
  }
  await page.waitForTimeout(400);
}

const PAGES: RailPage[] = ["正文", "故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料"];

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test(`${width}×${height}：七页都没糊，图标栏亮的是这一页；各截一张`, async ({ page, world, provider }) => {
    await configureModel(world, provider);
    await page.setViewportSize({ width, height });
    await page.goto("/");
    for (const [index, label] of PAGES.entries()) {
      await stage(page, world, label);
      await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
      await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(1);
      await expect.soft(page.locator("[data-squeezed]"), `${label} 糊了`).toHaveCount(0);
      await shoot(page, `${width}-${index}-${label}.png`);
    }
    // 历史、设置两页（作者 11-15 批，单子 order-history-settings-pages：「1440×900、1280×800 两种窗口下，历史页、设置页和别的七页一样不挤」）。
    for (const label of ["历史", "设置"] as const) {
      // 1280×800 放不下，历史、设置挪进了「更多」（作者 11-17，单子 order-rail-overflow）：从「更多」里点；亮的是「更多」上那个小点（图标栏里没有亮的那一颗）。
      await clickRailPage(page, label);
      if ((await railItem(page, label).count()) > 0) {
        await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
        await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(1);
      } else {
        await expect(railItem(page, "更多").locator("[data-rail-more-current]")).toBeVisible();
        await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(0);
      }
      await page.waitForTimeout(400);
      await expect.soft(page.locator("[data-squeezed]"), `${label} 糊了`).toHaveCount(0);
      // 中间那一块不横滚、不被挤到比 360 还窄（同各页「最少要多宽」那一档）。
      const main = page.locator(label === "历史" ? "[data-history-page]" : "[data-settings-page]");
      const box = (await main.boundingBox())!;
      expect.soft(box.width, `${label} 中间那一块 ${box.width}`).toBeGreaterThan(360);
      expect.soft(await main.evaluate((el) => el.scrollWidth - el.clientWidth), `${label} 中间那一块横着滚了`).toBeLessThanOrEqual(1);
    }
  });
}

test("七页之间来回切：图标栏、列表栏、协作栏是同一个节点，对话滚到的位置、输入框没发的字都还在", async ({ page, world, provider }) => {
  await configureModel(world, provider);
  provider.say(Array.from({ length: 60 }, (_, at) => `第 ${at + 1} 行：巡夜司的灯一盏一盏亮起来。`).join("\n"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await goTo(page, "正文");
  await composer(page).fill("把第一章写得再冷一点");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const live = page.locator('[data-collab-scroll="live"]');
  await expect(live).toContainText("第 60 行");
  // 滚到中间某一处（不在顶、不在底），切页回来比这个数。
  const scrolled = await live.evaluate((el) => {
    el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
    return el.scrollTop;
  });
  expect(scrolled, "对话不够长，滚不动").toBeGreaterThan(100);
  await composer(page).fill("还没发的这一句");
  // 给三样常驻的节点各记一个记号：换页后还是带着记号的那一个 = 没重挂。
  await page.evaluate(() => {
    for (const selector of ["[data-icon-rail]", "[data-list-column]", '[data-collab-host="pane"]']) {
      (document.querySelector(selector) as HTMLElement & { __keep?: string }).__keep = selector;
    }
  });
  for (const label of [...PAGES.slice(1), "正文" as const]) {
    await goTo(page, label);
    await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
    const kept = await page.evaluate(() =>
      ["[data-icon-rail]", "[data-list-column]", '[data-collab-host="pane"]'].map(
        (selector) => (document.querySelector(selector) as (HTMLElement & { __keep?: string }) | null)?.__keep ?? null,
      ),
    );
    expect(kept, `${label}：重挂了`).toEqual(["[data-icon-rail]", "[data-list-column]", '[data-collab-host="pane"]']);
    await expect(composer(page), `${label}：输入框里的字没了`).toHaveValue("还没发的这一句");
    expect(Math.abs((await live.evaluate((el) => el.scrollTop)) - scrolled), `${label}：对话滚动位置变了`).toBeLessThanOrEqual(2);
  }
});

test("顶上没有顶栏：书名在列表栏最上面、能改名；「已保存」照常；回书架能用", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("banner")).toHaveCount(0);
  const row = page.locator("[data-book-title-row]");
  await expect(row.getByTestId("save-status")).toHaveText("已保存");
  await row.getByRole("button", { name: "给作品起名" }).click();
  const field = row.getByRole("textbox");
  await field.fill("巡夜录·改");
  await field.press("Enter");
  await expect(row.getByRole("button", { name: "给作品起名" })).toContainText("巡夜录·改");
  await expect(row.getByTestId("save-status")).toHaveText("已保存");
  // 换一页，书名那一行还是同一行（在列表栏里，不在页面里）。
  await goTo(page, "时序图");
  await expect(row.getByRole("button", { name: "给作品起名" })).toContainText("巡夜录·改");
  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("list", { name: "这台机器上的作品" })).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
});

/*
  作者 11-15 批的单子（order-history-settings-pages）：~~「设置」开设置框、「更多」里有「历史版本…」~~——设置、历史都是图标栏里的一页，「更多」里只剩
  作品包 / 导入 / 导出 / 数据迁移。这一条守的照旧是「原来「···」里每一项都还找得到」。
*/
test("原来「···」里每一项，世界观页上从「设置 / 历史 / 更多」都打得开", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "设定卡");
  await railItem(page, "设置").click();
  await expect(page.locator("[data-settings-page]")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await railItem(page, "历史").click();
  await expect(page.locator("[data-history-page]")).toBeVisible();
  await goTo(page, "设定卡");
  for (const [item, dialog] of [
    ["导出 / 导入作品包…", "导出 / 导入作品包"],
    ["导入 TXT / Word", "导入 TXT / Word"],
    ["数据迁移…", "数据迁移"],
  ] as const) {
    await openMore(page, item);
    const box = page.getByRole("dialog", { name: dialog }).first();
    await expect(box, `「${item}」没打开`).toBeVisible();
    // 有的框 Esc 关（历史版本、设置），有的只认自己那颗「关闭…」（作品包）：先按 Esc，还在就点那一颗。框本身怎么关不是这一单的事。
    await page.keyboard.press("Escape");
    if (await box.isVisible()) await box.getByRole("button", { name: /^关闭/ }).first().click();
    await expect(page.getByRole("dialog"), `「${item}」关不掉`).toHaveCount(0);
  }
  // 「导出整书…」开小框，照缺省点「导出」下载一份 .txt（EXPORTUSE；~~不开框、直接下载~~）。
  const download = page.waitForEvent("download");
  await exportManuscript(page);
  expect((await download).suggestedFilename()).toMatch(/\.txt$/);
  // 「项目设置」不在「更多」里了（挪成了「设置」那一项）。
  await railItem(page, "更多").click();
  await expect(page.locator("[data-rail-more-menu]").getByRole("button")).toHaveText([
    /导出 \/ 导入作品包…/,
    /导入 TXT \/ Word/,
    /导出整书/,
    /数据迁移…/,
  ]);
});

test("时序图：左栏线的清单当图例，点哪条线图上就换成哪条线的节点", async ({ page, world }) => {
  await page.goto("/");
  await goTo(page, "时序图");
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as {
    lines: { id: string; title: string }[];
    nodes: { lineId: string; title: string; parentId: string | null }[];
  };
  // 图那一块（列头那几颗节点按钮在图外面、同一块里）。
  const chart = page.locator('[data-pane-fit="时序图"]');
  const legend = page.locator("[data-list-column]");
  await expect(page.getByRole("combobox", { name: "故事线" })).toHaveCount(0);
  for (const line of work.lines) {
    await legend.getByRole("button", { name: new RegExp(`^${line.title}`) }).click();
    await expect(legend.getByRole("button", { name: new RegExp(`^${line.title}`) })).toHaveAttribute("aria-pressed", "true");
    const roots = work.nodes.filter((node) => node.lineId === line.id && node.parentId === null).map((node) => node.title);
    for (const title of roots) await expect(chart).toContainText(title);
    const others = work.nodes.filter((node) => node.lineId !== line.id && node.parentId === null).map((node) => node.title);
    for (const title of others) await expect(chart).not.toContainText(title);
  }
});

/*
  窗口矮过整条图标栏（约 600px）：原来整条不滚，中间那几组被挤出窗口、点不到（e2e 在 330～480 高的窗口里量到「设定卡」在视口外，`diff-landing.spec.ts`
  点它点满 3 分钟）。现在只有中间那几组自己滚（`data-rail-pages`）：每一项滚进来以后整颗在窗口里、点得到；书架钉在顶上、浮窗 / 设置 / 更多钉在
  底下，整颗在窗口里；「更多」弹出来的菜单整个在窗口里、点得到（不经过会裁的那一层）。
*/
/*
  ~~书架、浮窗 / 设置 / 更多整颗在窗口里~~：作者 11-17（单子 order-rail-overflow）起放不下时左下那几颗挪进「更多」，400 高时历史、浮窗、设置都在「更多」里，图标栏底下只剩「更多」
  （挪的先后、点得开那一套见 rail-overflow.spec.ts）。这一条照旧守中间那几组滚得动、「更多」的菜单不被裁。
*/
test("窗口矮（1440×400）：图标栏中间那几组自己滚，七页每一项滚得到、点得到；书架、更多整颗在窗口里（历史 / 浮窗 / 设置挪进了「更多」）；「更多」的菜单不被裁", async ({ page }) => {
  // 守的是竖着那一条（窗口矮了中间那几组竖着滚）：11-19 起图标栏缺省在上，这一条钉在左边，判据不改（横着那一种在 rail-position.spec.ts）。
  await pinRail(page, "left");
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.goto("/");
  const inWindow = (box: { y: number; height: number } | null) => box !== null && box.y >= -0.5 && box.y + box.height <= 400.5;
  for (const label of ["书架", "更多"] as const) {
    const item = label === "书架" ? page.getByRole("button", { name: "回到书架", exact: true }) : railItem(page, label);
    expect(inWindow(await item.boundingBox()), `${label}不整颗在窗口里`).toBe(true);
  }
  for (const label of ["历史", "浮窗", "设置"] as const) await expect(railItem(page, label), `${label}还在图标栏里`).toHaveCount(0);
  for (const label of PAGES) {
    const item = railItem(page, label);
    // 不靠 Playwright 自己滚：先照浏览器的办法滚进来（`scrollIntoView`），再量它在不在窗口里——中间那一层不滚的话这一步滚不动，量出来在窗口外。
    await item.evaluate((node) => node.scrollIntoView({ block: "nearest" }));
    expect(inWindow(await item.boundingBox()), `${label}滚不进窗口`).toBe(true);
    await item.click({ trial: true, timeout: 5_000 });
  }
  await goTo(page, "参考资料");
  await expect(railItem(page, "参考资料")).toHaveAttribute("aria-current", "page");
  await railItem(page, "更多").click();
  const menu = page.locator("[data-rail-more-menu]");
  await expect(menu).toBeVisible();
  expect(inWindow(await menu.boundingBox()), "「更多」的菜单出了窗口").toBe(true);
  const last = menu.getByRole("button").last();
  expect(await last.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), "「更多」菜单最后一项被盖着 / 裁着").toBe(true);
  await shoot(page, "short-window-400.png");
});
