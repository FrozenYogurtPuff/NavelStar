import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 换页（作者 11-14 批的左侧导航，单子 order-left-rail）：~~顶栏三个页签「创作 / 故事计划 / 世界观」+ 底下「版图」那一排~~ → 最左边图标栏
 * （`IconRail.tsx`，`<nav aria-label="页面">`）里七项：正文；故事线 / 大纲 / 时间轴 / 时序图；设定卡 / 参考资料。「创作」「故事计划」「世界观」
 * 现在是分隔线上的字，点不了。
 *
 * 按名字找一定要 `exact` 而且限在图标栏里：「正文」两个字撞「跳到正文」「关联正文」「对应正文」，「故事线」撞「新建故事线」。
 */
export type RailPage = "正文" | "故事线" | "大纲" | "时间轴" | "时序图" | "设定卡" | "参考资料";

export const rail = (page: Page): Locator => page.getByRole("navigation", { name: "页面", exact: true });

/**
 * 图标栏左下那一组（作者 11-15：历史 / 浮窗 / 设置 / 更多；历史、设置是「页」），和标签页那一单加的「智能体」那一组的「协作」（作者 11-15，单子 order-tabs 第 3 节）。
 * 「调试」（单子 order-debug-mode 第 1 节）在「历史」上面，开发者模式开着才有。~~「书架」下面的「侧栏」~~：作者 11-20 挪出了图标栏（`sidebarToggle`）。
 */
export const railItem = (page: Page, label: RailPage | "历史" | "浮窗" | "设置" | "更多" | "协作" | "调试"): Locator =>
  rail(page).getByRole("button", { name: label, exact: true });

/**
 * 「侧栏」那一颗（作者 11-20「将侧栏按钮移动到图中书名左侧」，单子 order-1119-layout-text F 第 2 条，`tabs/SidebarToggle.tsx`）：侧栏展开时是书名左边的「收起侧栏」，
 * 收起时是那一条细竖条最上面的「展开侧栏」（作者 11-21，单子 order-sidebar-strip；~~最左那一组标签栏头~~）。同一时间只有一颗；按名字找，点了换成另一颗。
 */
export const sidebarToggle = (page: Page, state: "collapse" | "expand"): Locator =>
  page.getByRole("button", { name: state === "collapse" ? "收起侧栏" : "展开侧栏", exact: true });

/** 点图标栏那一颗：在正在操作的那一组新开一个那一页（作者 11-20「点了直接在当前栏目新建标签页开新标签」，单子 order-rail-hover 第 4 条）。回到开着的那一个用 `railSwitchTo`。 */
export async function goTo(page: Page, label: RailPage): Promise<void> {
  await railItem(page, label).click();
}

/** 图标栏悬停出来的那张「开着的这一种页面」列表（单子 order-rail-hover，`IconRail` 的 `RailTabsList`）。 */
export const railTabsList = (page: Page): Locator => page.locator("[data-rail-tabs]");

/**
 * 回到开着的那一页（作者 11-20 起图标栏点了是新开一个，单子 order-rail-hover 第 4 条；~~点图标栏那一颗：开着就切到开着的那一个~~）：鼠标停到图标栏那一颗上，
 * 在悬停出来的那张列表里点头一行（`row` 给了就点写着它的那一行，例如 `"3 青绫纸"`、`/浮窗/`）；一个都没开着就点「新建页面」。等列表收起（点了一行就收）。
 */
export async function railSwitchTo(page: Page, label: RailPage | "历史" | "设置" | "协作" | "调试", row?: string | RegExp): Promise<void> {
  await railItem(page, label).hover();
  const list = railTabsList(page);
  await expect(list).toBeVisible();
  const rows = list.locator("[data-open-copy]");
  if (row !== undefined) await rows.filter({ hasText: row }).first().locator("[data-open-copy-main]").click();
  else if ((await rows.count()) > 0) await rows.first().locator("[data-open-copy-main]").click();
  else await list.locator("[data-open-copy-new]").click();
  await expect(list).toHaveCount(0);
}

/** 左下那一组里打开一页的那几颗。 */
export type RailBottomPage = "调试" | "历史" | "设置";

/**
 * 左下那一组打开一页的那几颗（调试 / 历史 / 设置）：在图标栏里就点那一颗；窗口矮、放不下挪进了「更多」（作者 11-17，单子 order-rail-overflow：先挪调试，再历史、设置、浮窗）
 * 就点开「更多」点菜单里那一行。先等「更多」画出来：挪不挪是图标栏挂上那一刻量的（画出来之前就定了）。
 */
export async function clickRailPage(page: Page, label: RailBottomPage): Promise<void> {
  await expect(railItem(page, "更多")).toBeVisible();
  const item = railItem(page, label);
  if ((await item.count()) > 0) {
    await item.click();
    return;
  }
  await railItem(page, "更多").click();
  await page.locator("[data-rail-more-menu]").getByRole("button", { name: label, exact: true }).click();
}

/**
 * 原来顶栏 / 版图上的名字 → 图标栏里那一项。「故事计划」「世界观」单点时去的是那一页默认那一格（故事线 / 设定卡）——~~原来点页签回到那一页
 * 上次看的那一格~~：图标栏里每一格自己就是一项，要去哪一格点哪一项。
 */
export function railLabelOf(old: string): RailPage {
  switch (old) {
    case "创作":
      return "正文";
    case "故事计划":
      return "故事线";
    case "世界观":
      return "设定卡";
    default:
      return old as RailPage;
  }
}

/** 「更多」里的一项（原来作品菜单「···」里那几项：历史版本… / 作品包… / 导入 .txt / 导出整书 / 数据迁移…）。 */
export async function openMore(page: Page, item: string | RegExp): Promise<void> {
  await railItem(page, "更多").click();
  await page.locator("[data-rail-more-menu]").getByRole("button", { name: item }).click();
}

/** 「设置」（原来作品菜单里的「项目设置」）：~~开同一个设置框~~ 换到设置页（作者 11-15「设置也做成全局页面吧」）。 */
export async function openSettings(page: Page): Promise<void> {
  await clickRailPage(page, "设置");
}

/** 「历史」（~~「更多」里的「历史版本…」~~，作者 11-15：历史是图标栏里的一页）。 */
export async function openHistory(page: Page): Promise<void> {
  await clickRailPage(page, "历史");
}

/** 设置页的中间那一块（`SettingsPage`）。看「换到设置页了」、截图、`toBeHidden` 用它（一个元素）。 */
export const settingsPage = (page: Page): Locator => page.locator("[data-settings-page]");
/** 设置页列表栏里某一类（`data-settings-category`）。 */
export const settingsCategory = (page: Page, id: string): Locator => page.locator(`[data-settings-category="${id}"]`);

/**
 * 设置页的两截：列表栏（「设置」+ 搜索 +「设置分类」，`LeftRail` portal 进左边那一栏）和中间那一块。~~设置框（dialog「项目设置」）~~：框里两截在
 * 一个元素里，换成页以后不在了，往里找东西（`getByRole`、`locator`）要两截都包。**是两个元素**：别拿它 `toBeVisible` / 截图——那几处用 `settingsPage`。
 */
export const settingsArea = (page: Page): Locator => page.locator("aside[aria-label='设置'], [data-settings-page]");

/** 图标栏「设置」→ 列表栏里点那一类（~~作品菜单 →「项目设置」→ 左边那一类~~），等中间那一块换成它；回 `settingsArea`。 */
export async function openSettingsCategory(page: Page, label: string): Promise<Locator> {
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: label, exact: true }).click();
  await expect(settingsPage(page).locator("h1")).toHaveText(label);
  return settingsArea(page);
}

/** 历史页的中间那一块（`[data-history-page]`）。 */
export const historyPage = (page: Page): Locator => page.locator("[data-history-page]");

/**
 * 历史页的两截：列表栏（「历史」+「手动保存」+ 全书 | 单项 + 筛选 / 搜索 / 列表，或者单项那棵树）和中间那一块（详情 / 卡片）。~~「历史版本」面板（dialog）~~：
 * 同 `settingsArea`，是两个元素，看「换到历史页了」、截图用 `historyPage`。
 */
export const historyArea = (page: Page): Locator => page.locator("aside[aria-label='历史'], [data-history-page]");

/** 图标栏「历史」（停在作者上次看的那一样：全书或单项）；等历史页画出来，回 `historyArea`。 */
export async function openHistoryPage(page: Page): Promise<Locator> {
  await clickRailPage(page, "历史");
  await expect(historyPage(page)).toBeVisible();
  return historyArea(page);
}

/**
 * 图标栏「历史」→ 列表栏「全书」那一半（版本列表 + 详情）；回 `historyArea`。~~「更多」→「历史版本…」/ 正文按钮条 ▤「查看历史版本」开面板~~——作者 11-15：
 * 历史是一页；▤ 换成「本章历史」，落到单项 · 这一章，要看版本列表从图标栏进、切到「全书」。
 */
export async function openBookHistory(page: Page): Promise<Locator> {
  const history = await openHistoryPage(page);
  const tab = page.getByRole("tablist", { name: "全书或单项" }).getByRole("tab", { name: "全书", exact: true });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  return history;
}

/** 离开历史页（~~关掉面板：「关闭历史版本」~~）：点图标栏「正文」，等历史页卸掉。 */
export async function leaveHistory(page: Page): Promise<void> {
  await railItem(page, "正文").click();
  await expect(historyPage(page)).toHaveCount(0);
}

/**
 * 在章树里打开某一章（先在正文那一页）。作者 11-15 批的标签页起刷新会照这本书的标签记录摆回上次那一章（~~刷新以后总在第一章~~）：已经在这一章就不点——
 * 点当前那一章那一行是收起 / 展开它的节拍（作者 09-14），点下去节拍就收了。那一章在别的标签开着（重开以后标签记录摆回来的）弹小列表：点头一行切过去（`pickOpenCopy`）。
 */
export async function openChapterInTree(page: Page, title: string): Promise<void> {
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).toBeVisible();
  if (((await heading.textContent()) ?? "").trim() === title) return;
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await pickOpenCopy(page);
  await expect(heading).toHaveText(title);
}

/**
 * 换过位置 / 换回来（作者 11-15 批的标签页：两组整组对换，两组中间那颗常驻的互换钮 `[data-tab-swap]`）：协作那个标签落到 `side` 那一组。已经在那一边就不点
 * （标签记录会把上一回的换法带回来，刷新、重开以后可能本来就换过了）。先等协作那个标签出来再看在哪一组：刚刷新那一拍还没画，数出来是 0 会多点一次。
 *
 * ~~存 `panesSwapped: true` 再刷新~~：那个开关退休了，只在这本书还没有标签记录时照它摆一次；开书那一下就有一笔标签记录、刷新前当场写掉（49b1803），
 * 读回来的是记录、不换位置——CONTROL 整门槛 @71a6303 红在 world-rail，另外五份同因空对空绿（TABS-1-FIX / FIX2）。
 */
export async function putCollabOn(page: Page, side: "left" | "right"): Promise<void> {
  /*
    协作标签按种类找（`data-tab-kind="collab"`）：~~名字是「协作」的那个~~——第二期起协作标签可以开好几个，进了一条对话那个标签叫那条对话的名字（第一句话，
    单子 order-tabs 5.1），只有停在主页的才叫「协作」。有好几个时一起换，看第一个在哪一组就够。
  */
  const collab = '[role="tab"][data-tab-kind="collab"]';
  await expect(page.locator(collab).first()).toBeVisible();
  const there = page.locator(`[data-tab-group="${side}"] ${collab}`).first();
  if ((await there.count()) === 0) await page.locator("[data-tab-swap]").click();
  await expect(there).toBeVisible();
}

/** 图标栏的四个位置（`appearance.ts` 的 `railPosition`，作者 11-19：缺省在上）。 */
export type RailPosition = "top" | "left" | "bottom" | "right";

/**
 * 这一页从头到尾把图标栏摆在 `position`（每次开页、刷新之前写进这台电脑的外观设置，别的格照旧）。**量竖着那一条的 spec 用它钉在左边**：图标栏 11-19 起缺省在上
 * （作者「以后就是最上边栏」），那几条守的是竖着时的事（窗口矮了中间那几组自己滚、挪进「更多」按高量、浮窗列表往右弹……），竖着那一种照旧能选（左 / 右），判据
 * 原样留着；横着的那一套另在 `rail-position.spec.ts`。在 `page.goto` 之前调。
 */
export async function pinRail(page: Page, position: RailPosition): Promise<void> {
  await page.addInitScript((value) => {
    const key = "navelstar.appearance.v1";
    try {
      const raw = window.localStorage.getItem(key);
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
      window.localStorage.setItem(key, JSON.stringify({ ...stored, railPosition: value }));
    } catch {
      window.localStorage.setItem(key, JSON.stringify({ railPosition: value }));
    }
  }, position);
}

/** 图标栏竖着（在左 / 在右）时多宽（`appearance.ts` 的 `ICON_RAIL_WIDTH`）。 */
export const RAIL_WIDTH = 68;
/** 图标栏横着（在上 / 在下）时多高（`IconRail.tsx`：一项 47 + 上下各 5 + 一道边线）。`rail-position.spec.ts` 量着这个数。 */
export const RAIL_BAR_HEIGHT = 58;
/**
 * 量页面宽高的 spec 从「图标栏在左」挪到缺省「在上」（作者 11-19）：窗口宽少 `RAIL_WIDTH`、高多 `RAIL_BAR_HEIGHT`，图标栏下面那一块就和原来一样大——那几份的数
 * （夹到哪、停在哪、哪条线上换排法）都是按那一块排的，问的是页面本身，不是窗口多大。只改窗口，判据一个不改。
 */
export const sameRoomAsLeftRail = (width: number, height: number): { width: number; height: number } => ({
  width: width - RAIL_WIDTH,
  height: height + RAIL_BAR_HEIGHT,
});

/**
 * 点到已经开着的那一页（章树里一章、清单里一张卡、主页里一条对话……）弹的小列表（作者 11-19 多开、11-20 同一条对话能开两份，单子 order-1119-layout-text D 第 2、4 条，
 * `OpenCopiesMenu`）在：点头一行，切到开着的那一个——同从前点一下就切过去；等它收起。没弹什么都不做。小列表挂在点击那一下里（React 在那一下派发里就画完、
 * 摆好），点完当场就在——本章历史 / 此卡历史那几处也是（`TabsProvider` 收历史请求那一处 11-20 起是 layout effect，~~effect~~：小列表排到下一个调度任务，
 * 忙时这里当场数不到、history-take-back 红过；`tabs-multi.spec.ts` 拖慢调度任务那一条守着）。按「挂没挂上」认（~~`isVisible`~~：摆好之前那一拍是 `visibility: hidden`，认「看不看得见」会漏过去）；点那一行等它看得见。
 * 小列表本身（几行、贴着哪儿、×、键盘、新建页面）在 `tabs-multi.spec.ts`、`tabs-thread-twice.spec.ts`。
 */
export async function pickOpenCopy(page: Page): Promise<void> {
  const box = page.locator("[data-open-copies]");
  if ((await box.count()) === 0) return;
  await box.locator("[data-open-copy-main]").first().click();
  await expect(box).toHaveCount(0);
}
