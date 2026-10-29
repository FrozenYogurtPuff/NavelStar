import type { Locator } from "@playwright/test";

/**
 * 标题是 `title` 的那几张提议卡上**进预览**的那一颗：卡头 ↗（作者 10-28：「点击卡片的逻辑改为展开/收起。卡片原来点击会定位的行为，改为卡片右上角添加一个
 * 跳转按钮，类似 ↗」；单子 order-fe-copy-everywhere）。~~标题那一行是那颗进预览的按钮（`getByRole("button", { name: 标题 })`）~~：标题现在只是字，点卡身是
 * 展开 / 收起。只算能进预览的那几颗（悬停「在正文里看这一处」；已处理那几张的 ↗ 是「看当时的改动」（~~「滚到这条」~~，作者 10-29；失败的不画 ↗），原来它们的标题也不是按钮），数法同原来。
 */
export function previewJumps(root: Locator, title: string): Locator {
  const exact = new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return root
    .locator("li[data-fold-block]")
    .filter({ has: root.page().locator("[data-card-title]", { hasText: exact }) })
    .getByRole("button", { name: "在正文里看这一处", exact: true });
}
