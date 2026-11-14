import { screen, within } from "@testing-library/react";

/**
 * 只给测试：最左边图标栏（`IconRail.tsx`，`<nav aria-label="页面">`）里的一项——正文、故事线、大纲、时间轴、时序图、设定卡、参考资料、浮窗、设置、
 * 更多。作者 11-14 批的左侧导航拆了顶栏：~~「作品菜单」（「···」）~~ → 「更多」，~~菜单里的「项目设置」~~ → 「设置」那一项。
 *
 * 限在图标栏里找：「设置」「更多」这几个字在页面别处也有按钮叫（设置节点模板、显示更多……）。
 */
export function railButton(label: string): HTMLElement {
  return within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", { name: label });
}

/**
 * 原来顶栏 / 版图上的名字 → 图标栏里那一项：「创作」→ 正文；「故事计划」「世界观」→ 那一页缺省那一格（故事线 / 设定卡，`session.tsx` 的初值）。
 * ~~点页签回到那一页上次看的那一格~~：图标栏一项就是一格。别的名字原样（故事线 / 大纲 / 时间轴 / 时序图 / 设定卡 / 参考资料 / 回到书架……）。
 */
export function railLabel(old: string): string {
  return ({ 创作: "正文", 故事计划: "故事线", 世界观: "设定卡" } as Record<string, string>)[old] ?? old;
}
