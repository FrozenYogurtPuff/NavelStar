import type { Locator, Page } from "@playwright/test";

/**
 * 换页（作者 11-14 批的左侧导航，单子 order-left-rail）：~~顶栏三个页签「创作 / 故事计划 / 世界观」+ 底下「版图」那一排~~ → 最左边图标栏
 * （`IconRail.tsx`，`<nav aria-label="页面">`）里七项：正文；故事线 / 大纲 / 时间轴 / 时序图；设定卡 / 参考资料。「创作」「故事计划」「世界观」
 * 现在是分隔线上的字，点不了。
 *
 * 按名字找一定要 `exact` 而且限在图标栏里：「正文」两个字撞「跳到正文」「关联正文」「对应正文」，「故事线」撞「新建故事线」。
 */
export type RailPage = "正文" | "故事线" | "大纲" | "时间轴" | "时序图" | "设定卡" | "参考资料";

export const rail = (page: Page): Locator => page.getByRole("navigation", { name: "页面", exact: true });

/** 图标栏左下那一组（作者 11-15：历史 / 浮窗 / 设置 / 更多；历史、设置是「页」）。 */
export const railItem = (page: Page, label: RailPage | "历史" | "浮窗" | "设置" | "更多"): Locator =>
  rail(page).getByRole("button", { name: label, exact: true });

export async function goTo(page: Page, label: RailPage): Promise<void> {
  await railItem(page, label).click();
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
  await railItem(page, "设置").click();
}

/** 「历史」（~~「更多」里的「历史版本…」~~，作者 11-15：历史是图标栏里的一页）。 */
export async function openHistory(page: Page): Promise<void> {
  await railItem(page, "历史").click();
}

/** 设置页的中间那一块（`SettingsPage`）。 */
export const settingsPage = (page: Page): Locator => page.locator("[data-settings-page]");
/** 设置页列表栏里某一类（`data-settings-category`）。 */
export const settingsCategory = (page: Page, id: string): Locator => page.locator(`[data-settings-category="${id}"]`);
