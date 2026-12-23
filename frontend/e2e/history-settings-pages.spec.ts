import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { goTo, openHistory, openSettings, rail, railItem, settingsCategory, settingsPage, type RailPage } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 历史、设置从弹窗改成图标栏里的两页；九页各记各的状态；正文按钮条的 ▤ 换成「本章历史」（作者 11-15 批，单子 order-history-settings-pages）。判据照单子第 6 节：
 * - 图标栏左下 历史 / 浮窗 / 设置 / 更多；眼前那一页那一颗是选中的样子，浮窗、更多从来不是；
 * - 第 2 节那个例子原样走一遍（正文第 3 章滚到中间 → 本章历史 → 单项 · 第 3 章 → 正文回到原位 → 历史还是第 3 章、点开的还开着），前后截图；
 * - 九页之间来回切，每一页回来都是原来的样子；
 * - 历史：全书 / 单项各自的选中互不影响，「此项历史 ›」「在全书里看这一份 ›」两头能跳，四处「此…历史」和「本章历史」落到对的那一项，「本章」那一档没有了；
 * - 设置：五类都能打开，搜得到小节标题，「前往设置」落到模型，书架上的设置还是弹窗；
 * - 截图：和 exp 原型 r5-1440 同样的 12 张（先存几份再截），`.tmp/histpage/`。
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/histpage");

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const answer = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(answer.ok, `${method} ${route} → ${answer.status}`).toBe(true);
  return answer.json();
}

/** 第 3 章换成的那一份长稿：够长，正文那一格滚得动。 */
const LONG = Array.from({ length: 48 }, (_, at) => `第${at + 1}段：夜雨把青绫纸的边角泡软了，沈砚把它摊在灯下一寸一寸地看，看那一道火漆印。`).join("\n");

/**
 * 先存几份（单子：「先存几份再截」），每两份之间真改一笔：开写前 → 第 1 章开头加一句、北衙描述改一句 → 入司改了开头 → 第 3 章换成长稿 → 青绫纸换成长稿 →
 * 第 3 章第 20 段改一个字 → 青绫纸又改了一段。（第一次写的时候后端自己另存一份「当天第一次改动前」。）
 */
async function seedVersions(world: World) {
  await api(world, "POST", "/history", { label: "开写前" });
  const work = (await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] };
  const first = work.chapters.find((chapter) => chapter.id === "c1");
  if (first === undefined) throw new Error("样书里没有第 1 章");
  await api(world, "PUT", "/chapters/c1/text", { text: `${first.text}\n巡夜司的灯笼一盏盏亮起来，照着他身上那件借来的旧袍子。` });
  await api(world, "PUT", "/cards/concept/k4/text", { timePointId: null, text: "文官档案所在。与南衙、巡夜司有心照不宣的界限，旧档里写作「北衙门」。" });
  await api(world, "POST", "/history", { label: "入司改了开头" });
  await api(world, "PUT", "/chapters/c3/text", { text: LONG });
  await api(world, "POST", "/history", { label: "青绫纸换成长稿" });
  await api(world, "PUT", "/chapters/c3/text", { text: LONG.replace("第20段：", "第20段（改过）：") });
  await api(world, "POST", "/history", { label: "青绫纸又改了一段" });
}

/** 正文那一格会滚的那一层（同 `beat-drag-autoscroll.spec.ts`）。 */
const manuscriptScroller = (page: Page): Locator =>
  page.getByRole("textbox", { name: "章节正文" }).locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");

const historyTab = (page: Page, name: "全书" | "单项") => page.getByRole("tablist", { name: "全书或单项" }).getByRole("tab", { name, exact: true });
const itemRow = (page: Page, key: string) => page.locator(`[data-history-item="${key}"]`);
const versionRow = (page: Page, title: string) =>
  page.getByRole("listbox", { name: "历史版本列表" }).getByRole("option").filter({ has: page.locator("[data-row-title]", { hasText: title }) });

async function openChapter(page: Page, title: string) {
  await goTo(page, "正文");
  await page.locator("[data-tree-row] [data-chapter-row]", { hasText: title }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

test("图标栏左下：历史 / 浮窗 / 设置 / 更多，从上到下；历史、设置是页（眼前那一页那一颗亮），浮窗、更多从来不亮", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "正文");
  const tops = await Promise.all((["历史", "浮窗", "设置", "更多"] as const).map(async (label) => (await railItem(page, label).boundingBox())!.y));
  expect([...tops].sort((a, b) => a - b), "左下那一组的先后不对").toEqual(tops);
  const current = rail(page).locator('[aria-current="page"]');
  await expect(current).toHaveCount(1);
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");

  await openHistory(page);
  await expect(current).toHaveCount(1);
  await expect(railItem(page, "历史")).toHaveAttribute("aria-current", "page");
  await expect(railItem(page, "正文")).not.toHaveAttribute("aria-current", "page");

  await openSettings(page);
  await expect(current).toHaveCount(1);
  await expect(railItem(page, "设置")).toHaveAttribute("aria-current", "page");

  // 弹出来的两颗：开着也不亮，亮的还是设置。
  await railItem(page, "更多").click();
  await expect(page.locator("[data-rail-more-menu]")).toBeVisible();
  await expect(railItem(page, "更多")).not.toHaveAttribute("aria-current", "page");
  await expect(railItem(page, "设置")).toHaveAttribute("aria-current", "page");
  // 「更多」里没有「历史版本…」了（历史是一页）。
  await expect(page.locator("[data-rail-more-menu]").getByRole("button", { name: /历史版本/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await railItem(page, "浮窗").hover();
  await expect(page.locator("[data-float-list]")).toBeVisible();
  await expect(railItem(page, "浮窗")).not.toHaveAttribute("aria-current", "page");
  await expect(current).toHaveCount(1);
});

test("第 2 节那个例子：正文第 3 章滚到中间 → 本章历史 → 单项 · 第 3 章（亮「历史」）→ 点「正文」回到第 3 章原来的位置 → 点「历史 · 3 青绫纸」那个标签还是第 3 章、点开的那一格还开着", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  await seedVersions(world);
  await page.goto("/");
  await openChapter(page, "青绫纸");
  const scroller = manuscriptScroller(page);
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight), { message: "第 3 章不够长，滚不动" }).toBeGreaterThan(400);
  const middle = await scroller.evaluate((el) => {
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
    return el.scrollTop;
  });
  await page.waitForTimeout(200);
  await shoot(page, "example-1-正文第3章滚到中间.png");

  await page.getByRole("button", { name: "本章历史", exact: true }).click();
  await expect(railItem(page, "历史")).toHaveAttribute("aria-current", "page");
  await expect(historyTab(page, "单项")).toHaveAttribute("aria-selected", "true");
  await expect(itemRow(page, "chapter:c3")).toHaveAttribute("aria-selected", "true");
  const timeline = page.locator('[data-item-timeline="chapter:c3"]');
  await expect(timeline.getByRole("heading", { level: 1 })).toHaveText("青绫纸");
  const cards = timeline.locator("[data-item-card]");
  await expect(cards).toHaveCount(3);
  // 最新那一格缺省开着；再点开第二格。
  await expect(cards.nth(0).getByRole("button", { name: /青绫纸又改了一段/ })).toHaveAttribute("aria-expanded", "true");
  const second = cards.nth(1).getByRole("button", { name: /青绫纸换成长稿/ });
  await expect(second).toHaveAttribute("aria-expanded", "false");
  await second.click();
  await expect(second).toHaveAttribute("aria-expanded", "true");
  await shoot(page, "example-2-本章历史-单项第3章.png");

  await goTo(page, "正文");
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("青绫纸");
  await expect.poll(() => manuscriptScroller(page).evaluate((el) => el.scrollTop), { message: "回到正文没回到原来的位置" }).toBeGreaterThan(middle - 3);
  expect(Math.abs((await manuscriptScroller(page).evaluate((el) => el.scrollTop)) - middle)).toBeLessThanOrEqual(3);
  await shoot(page, "example-3-回到正文原来的位置.png");

  /*
    ~~再点图标栏「历史」~~：作者 11-15 批的标签页（单子 order-tabs 第 1 节）起「本章历史」开的是「历史 · 3 青绫纸」那一个标签，图标栏「历史」开的是
    「历史 · 全书」那一份（整书视图每种一份），点开的那一格记在「历史 · 3 青绫纸」那个标签里——从那个标签回去。
  */
  await page.getByRole("tab", { name: "历史 · 3 青绫纸", exact: true }).click();
  await expect(railItem(page, "历史")).toHaveAttribute("aria-current", "page");
  await expect(historyTab(page, "单项")).toHaveAttribute("aria-selected", "true");
  await expect(itemRow(page, "chapter:c3")).toHaveAttribute("aria-selected", "true");
  const again = page.locator('[data-item-timeline="chapter:c3"] [data-item-card]');
  await expect(again.nth(0).getByRole("button", { name: /青绫纸又改了一段/ })).toHaveAttribute("aria-expanded", "true");
  await expect(again.nth(1).getByRole("button", { name: /青绫纸换成长稿/ })).toHaveAttribute("aria-expanded", "true");
  await shoot(page, "example-4-再回历史还是第3章.png");
});

test("九页之间来回切：每一页回来都是原来的样子（筛选、排序、选中的那一份 / 那一类）", async ({ page, world }) => {
  test.setTimeout(150_000);
  await seedVersions(world);
  await page.goto("/");
  const set: [RailPage | "历史" | "设置", () => Promise<void>, () => Promise<void>][] = [
    [
      "故事线",
      () => page.getByRole("searchbox", { name: "筛选故事线" }).or(page.getByRole("textbox", { name: "筛选故事线" })).fill("北衙"),
      () => expect(page.getByLabel("筛选故事线")).toHaveValue("北衙"),
    ],
    [
      "大纲",
      () => page.getByRole("button", { name: "有章纲", exact: true }).click(),
      () => expect(page.getByRole("button", { name: "有章纲", exact: true })).toHaveAttribute("aria-pressed", "true"),
    ],
    [
      "时间轴",
      () => page.getByLabel("筛选时间点").fill("青绫"),
      () => expect(page.getByLabel("筛选时间点")).toHaveValue("青绫"),
    ],
    [
      "时序图",
      () => page.getByRole("button", { name: "全书章序", exact: true }).click(),
      () => expect(page.getByText("图上画出所有线，颜色和这里一样。", { exact: true })).toBeVisible(),
    ],
    [
      "设定卡",
      () => page.getByRole("button", { name: "按分类", exact: true }).click(),
      () => expect(page.getByRole("button", { name: "按分类", exact: true })).toHaveAttribute("aria-pressed", "true"),
    ],
    [
      "参考资料",
      () => page.getByLabel("搜索设定与参考资料").fill("青绫"),
      () => expect(page.getByLabel("搜索设定与参考资料")).toHaveValue("青绫"),
    ],
    [
      "历史",
      () => versionRow(page, "入司改了开头").click(),
      () => expect(versionRow(page, "入司改了开头")).toHaveAttribute("aria-selected", "true"),
    ],
    [
      "设置",
      () => settingsCategory(page, "skills").click(),
      () => expect(settingsCategory(page, "skills")).toHaveAttribute("aria-current", "page"),
    ],
  ];
  const visit = async (label: RailPage | "历史" | "设置") => {
    await railItem(page, label).click();
    await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
  };
  for (const [label, change] of set) {
    await visit(label);
    await change();
  }
  // 倒着、再正着各走一遍：每一页回来都是改过的样子。
  for (const [label, , check] of [...set].reverse()) {
    await visit(label);
    await check();
  }
  for (const [label, , check] of set) {
    await visit(label);
    await check();
  }
});

test("历史：全书 / 单项各自的选中互不影响；「此项历史 ›」切到单项、选中那一样，「在全书里看这一份 ›」切回全书、选中那一份；全书的筛选里没有「本章」", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  await seedVersions(world);
  await page.goto("/");
  await openHistory(page);
  await expect(historyTab(page, "全书")).toHaveAttribute("aria-selected", "true");
  // 筛选只剩三档：全部 / 手动保存 / 删除。
  await expect(page.locator("[data-history-filter]")).toHaveText(["全部", "手动保存", "删除"]);
  await expect(page.getByRole("button", { name: /^本章/ })).toHaveCount(0);

  await versionRow(page, "入司改了开头").click();
  const detail = page.locator('[data-history-pane="detail"]');
  const itemLink = detail.locator('[data-item-history^="concept:"]').first();
  await expect(itemLink).toHaveText(/此项历史 ›/);
  await itemLink.click();
  await expect(historyTab(page, "单项")).toHaveAttribute("aria-selected", "true");
  await expect(itemRow(page, "concept:k4")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-item-timeline="concept:k4"]').getByRole("heading", { level: 1 })).toHaveText("北衙");

  // 单项那一半换一样，全书那边选中的那一份不丢。
  await itemRow(page, "concept:k1").click();
  await historyTab(page, "全书").click();
  await expect(versionRow(page, "入司改了开头")).toHaveAttribute("aria-selected", "true");
  await historyTab(page, "单项").click();
  await expect(itemRow(page, "concept:k1")).toHaveAttribute("aria-selected", "true");

  // 「在全书里看这一份 ›」：切到全书、选中那一份。
  await itemRow(page, "chapter:c3").click();
  const card = page.locator('[data-item-timeline="chapter:c3"] [data-item-card]').filter({ hasText: "青绫纸换成长稿" });
  await card.locator("[data-show-in-book]").click();
  await expect(historyTab(page, "全书")).toHaveAttribute("aria-selected", "true");
  await expect(versionRow(page, "青绫纸换成长稿")).toHaveAttribute("aria-selected", "true");
});

test("四处「此…历史」和正文按钮条的「本章历史」：都换到历史页单项、选中对的那一样", async ({ page, world }) => {
  test.setTimeout(150_000);
  await seedVersions(world);
  await page.goto("/");
  const landed = async (key: string) => {
    await expect(railItem(page, "历史")).toHaveAttribute("aria-current", "page");
    await expect(historyTab(page, "单项")).toHaveAttribute("aria-selected", "true");
    await expect(itemRow(page, key)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`[data-item-timeline="${key}"]`)).toBeVisible();
  };

  // 本章历史（第 1 章）。
  await openChapter(page, "入司");
  await page.getByRole("button", { name: "本章历史", exact: true }).click();
  await landed("chapter:c1");

  // 此卡历史（北衙）。
  await goTo(page, "设定卡");
  await page.locator('[data-world-list] [data-setting-row="k4"]').click();
  await page.getByRole("button", { name: "此卡历史", exact: true }).click();
  await landed("concept:k4");

  // 此节点历史（故事线第一个节点）。
  await goTo(page, "故事线");
  await page.locator('[data-outline-row="n1"]').first().click();
  await page.getByRole("button", { name: "此节点历史", exact: true }).click();
  await landed("planNode:n1");

  // 此时间点历史（入司夜）。
  await goTo(page, "时间轴");
  const work = (await api(world, "GET", "/work")) as { timeNodes: { id: string; title: string; kind: string }[] };
  const point = work.timeNodes.find((node) => node.kind === "point" && node.title === "入司夜")!;
  const folder = work.timeNodes.find((node) => node.kind === "folder")!;
  await page.getByRole("button", { name: /^入司夜/ }).first().click();
  await page.getByRole("button", { name: "此时间点历史", exact: true }).click();
  await landed(`timeNode:${point.id}`);

  // 此时间文件夹历史。
  await goTo(page, "时间轴");
  await page.getByRole("button", { name: folder.title, exact: true }).first().click();
  await page.getByRole("button", { name: "此时间文件夹历史", exact: true }).click();
  await landed(`timeNode:${folder.id}`);
});

test("设置：列表栏两组（本书 · 写作守则；通用 · 模型 / 技能 / 智能体人设 / 作品文件夹 / 开发者），六类都打得开；搜「上下文窗口」只剩模型；「前往设置」落到模型；书架上的设置还是弹窗", async ({
  page,
}) => {
  await page.goto("/");
  await openSettings(page);
  await expect(page.locator('[data-settings-group="book"] [data-settings-name]')).toHaveText(["写作守则"]);
  // 「开发者」（单子 order-debug-mode 第 1 节，11-16）排在通用那一组最后；「外观」（主题，单子 order-themes 第 4 节，11-17）排在最前。
  // 「正文排版」（单子 order-1119-layout-text B 第 1 条，11-19）紧跟「外观」。
  // 「在 AI 工具里连接」紧跟「模型」（MCP 第一步 1b）。
  // 「关于」（EXP-BATCH46 第 2 条，12-09）排在「开发者」后面、通用那一组最后。
  // 「快捷键」（FINDWRITE 第 6 节，12-23）排在「作品文件夹」后面、「开发者」前面。「用量」（EXPORTUSE，12-23）紧跟「作品文件夹」。
  await expect(page.locator('[data-settings-group="general"] [data-settings-name]')).toHaveText(["外观", "正文排版", "模型", "在 AI 工具里连接", "技能", "智能体人设", "作品文件夹", "用量", "快捷键", "开发者", "关于"]);
  for (const [id, title] of [
    ["rules", "写作守则"],
    ["appearance", "外观"],
    ["typography", "正文排版"],
    ["model", "模型"],
    ["connect", "在 AI 工具里连接"],
    ["skills", "技能"],
    ["persona", "智能体人设"],
    ["works", "作品文件夹"],
    ["usage", "用量"],
    ["shortcuts", "快捷键"],
    ["developer", "开发者"],
    ["about", "关于"],
  ] as const) {
    await settingsCategory(page, id).click();
    await expect(settingsPage(page).getByRole("heading", { level: 1 })).toHaveText(title);
  }
  await page.getByLabel("搜索设置").fill("上下文窗口");
  await expect(page.locator("[data-settings-name]")).toHaveText(["模型"]);
  await page.getByLabel("搜索设置").fill("");

  // 「前往设置」（样书没配模型，协作栏底下那条停用告示里那一颗）：换到设置页、落到模型。
  await settingsCategory(page, "skills").click();
  await goTo(page, "正文");
  // 单 COPYSET（作者 11-25）：~~「去设置里配」~~ 改叫「前往设置」，屏幕上一个旧叫法都不剩。
  await expect(page.getByText("去设置里配")).toHaveCount(0);
  await expect(page.locator("[data-collab-dock]").getByRole("button", { name: "前往设置", exact: true })).toBeVisible();
  await shoot(page, "copyset-1-对话停用-前往设置.png");
  await page.getByRole("button", { name: "前往设置" }).first().click();
  await expect(railItem(page, "设置")).toHaveAttribute("aria-current", "page");
  await expect(settingsCategory(page, "model")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 书架上那颗照旧是弹窗，只有通用那几类。
  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("list", { name: "这台机器上的作品" })).toBeVisible();
  await page.getByRole("button", { name: /^设置$/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("navigation", { name: "设置分类" }).getByRole("button")).not.toContainText(["写作守则"]);
});

/*
  书架上那颗设置（CONTROL 11-15：书里那一支 `SettingsModal scope="work"`（框叫「项目设置」）连同 `SETTINGS_TITLE` 删了以后加的守）：照旧开框、框叫「设置」、
  只有通用那几类（模型 / 作品文件夹 / 技能 / 智能体人设 / 开发者，`categoriesFor("home")` 的先后；~~四类~~：11-16 加了「开发者」，单子 order-debug-mode 第 1 节「书架上的设置弹窗里也有」），
  落在「作品文件夹」；每一类都点得开、右边换成那一类；没有「写作守则」、屏幕上没有「项目设置」四个字；右上角关得掉、关了还在书架上。
*/
test("书架上的设置：照旧是框、叫「设置」，只有通用五类、落在「作品文件夹」，五类都打得开，没有写作守则、没有「项目设置」，关得掉", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "入司");
  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("list", { name: "这台机器上的作品" })).toBeVisible();
  await page.getByRole("button", { name: /^设置$/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(dialog).toBeVisible();
  const nav = dialog.getByRole("navigation", { name: "设置分类" });
  // 「外观」（主题，单子 order-themes 第 4 节：书架页那个设置弹窗里也有）排最前；打开照旧落在「作品文件夹」。
  // 「正文排版」（11-19）紧跟「外观」，书架上的框里也有（跟着这台电脑）。
  // 「在 AI 工具里连接」（MCP 第一步 1b）紧跟「模型」，书架上的框里也有（连接钥匙、地址跟着这台电脑）。
  // 「关于」（EXP-BATCH46 第 2 条）排最后，书架上的框里也有（版本号跟着程序走）。
  // 「快捷键」（FINDWRITE 第 6 节）书架上的框里也有，按 `SETTINGS_CATEGORIES` 的先后排在「智能体人设」后面。
  await expect(nav.getByRole("button")).toHaveText(["外观", "正文排版", "模型", "在 AI 工具里连接", "作品文件夹", "用量", "技能", "智能体人设", "快捷键", "开发者", "关于"]);
  await expect(nav.getByRole("button", { name: "作品文件夹", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(dialog.getByLabel("作品文件夹的路径")).toBeVisible();

  const opens: [string, (box: Locator) => Locator][] = [
    // 样书没配档案，「服务商档案」那个列表是空的（量不出高度）；认那一节的抬头。
    ["模型", (box) => box.getByText("服务商档案", { exact: true })],
    ["技能", (box) => box.locator("[data-skills-root]")],
    ["智能体人设", (box) => box.locator("[data-persona-panel]")],
    ["作品文件夹", (box) => box.getByLabel("作品文件夹的路径")],
    ["开发者", (box) => box.getByRole("switch", { name: "开发者模式" })],
    ["外观", (box) => box.locator("[data-appearance-panel]")],
    ["正文排版", (box) => box.locator("[data-typography-panel]")],
    ["在 AI 工具里连接", (box) => box.locator("[data-connect-panel]")],
    // 「关于」（EXP-BATCH46 第 2 条）：版本号 + 更新说明；e2e 的后端是开发版，版本印「开发版」、说明那一节说没有。
    ["关于", (box) => box.locator("[data-about-panel]")],
  ];
  for (const [label, panel] of opens) {
    await nav.getByRole("button", { name: label, exact: true }).click();
    await expect(nav.getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(panel(dialog)).toBeVisible();
  }
  await expect(dialog.getByText("写作守则", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/项目设置/)).toHaveCount(0);
  await expect(page.locator('[aria-label*="项目设置"]')).toHaveCount(0);

  await dialog.getByRole("button", { name: "关闭设置", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("list", { name: "这台机器上的作品" })).toBeVisible();
});

test("截图：同 exp 原型 r5-1440 的 12 张（先存几份再截）", async ({ page, world }) => {
  test.setTimeout(180_000);
  await seedVersions(world);
  await page.goto("/");
  await openChapter(page, "入司");
  await shoot(page, "00-正文.png");
  const pages: [RailPage, string][] = [
    ["故事线", "01-故事线.png"],
    ["大纲", "02-大纲.png"],
    ["时间轴", "03-时间轴.png"],
    ["时序图", "04-时序图.png"],
    ["设定卡", "05-设定卡.png"],
    ["参考资料", "06-参考资料.png"],
  ];
  for (const [label, name] of pages) {
    await goTo(page, label);
    await page.waitForTimeout(500);
    await shoot(page, name);
  }
  await openHistory(page);
  await historyTab(page, "全书").click();
  await versionRow(page, "入司改了开头").click();
  await expect(page.locator('[data-history-pane="detail"]')).toContainText("入司改了开头");
  await page.waitForTimeout(500);
  await shoot(page, "07-历史-全书.png");

  await openChapter(page, "入司");
  await page.getByRole("button", { name: "本章历史", exact: true }).click();
  await expect(itemRow(page, "chapter:c1")).toHaveAttribute("aria-selected", "true");
  await page.waitForTimeout(600);
  await shoot(page, "08-历史-本章（从正文点历史图标进来）.png");

  await goTo(page, "设定卡");
  await page.locator('[data-world-list] [data-setting-row="k4"]').click();
  await page.getByRole("button", { name: "此卡历史", exact: true }).click();
  await expect(itemRow(page, "concept:k4")).toHaveAttribute("aria-selected", "true");
  await page.waitForTimeout(600);
  await shoot(page, "09-历史-设定卡（从此卡历史进来）.png");

  await openSettings(page);
  await settingsCategory(page, "model").click();
  await page.waitForTimeout(600);
  await shoot(page, "10-设置-模型.png");
  await settingsCategory(page, "rules").click();
  await page.waitForTimeout(400);
  await shoot(page, "11-设置-写作守则.png");
});
