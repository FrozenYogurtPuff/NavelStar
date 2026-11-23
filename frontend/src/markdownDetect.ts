import { markdownBlocks, type MarkdownBlock } from "./agent/markdown";

/**
 * 一格长字段（参考资料正文、笔记正文、设定卡描述）认不认成 Markdown（MDFIELDS，作者 11-22：「自动认出是 Markdown 就按 Markdown 显示……确实是
 * Markdown 才这样」；单子 order-markdown-fields 口径 1）。
 *
 * # 只认块级的明确信号
 *
 * 那三格里多半是作者自己写的中文：小说片段、人物小传、随手记。行内的 `**`、`*`、`_`、链接这些**一概不算**：正文里常有星号（「三*四」、
 * 一句话里强调用的星号）、下划线，认了就会把一段普通的字画成别的样子。块级的信号才算，按这一份解析（`markdownBlocks`，同画法那一份）
 * 认出来的块数：
 *
 * 1. **一张表格**，或者**一段收了尾的围栏代码**：单独一个就算。GFM 表格要表头一行 + 「|---|」那样的分隔行、两行格子数一样；围栏要
 *    一对 ```。普通中文里不会凑巧写出这两样。
 * 2. 剩下三种**每一个各记 1 分，到 2 分才算**：
 *    - 标题一行（`# ` 起、井号后面有空格）。正文里偶尔一句「# 」开头的话（作者打字时的记号、话题标签后面跟了空格），只有一处就不算；
 *    - 一份**至少两项**的列表。中文正文里偶尔一句「- 」开头的对白、「1. 」开头的一句，只有一项，不算；
 *    - 一段引用（`>` 起）。
 *
 *    为什么是 2：单独一个标题、一份两项的列表，在作者自己写的字里都可能是凑巧（两句「- 」开头的对白挨着，就是一份两项的列表）；
 *    模型写的资料几乎都是「几个小标题 + 下面几条」，两样一凑就是 2 分。宁可少认：认不出的照现在一样显示原文，什么都不丢；认错了是把
 *    作者的小说画成列表，那才突兀。
 *
 * 水平线（`---`、`***`）不算：正文里拿它当分节线很常见。
 */
export function looksLikeMarkdown(text: string): boolean {
  return markdownSignals(markdownBlocks(text)).markdown;
}

/** 两条以上算一份「成块」的列表（见上）。 */
export const LIST_MIN_ITEMS = 2;
/** 标题、列表、引用加起来到这么多分才算（见上）。 */
export const BLOCK_SCORE_MIN = 2;

export type MarkdownSignals = {
  /** 表格、收了尾的围栏代码：有一个就算。 */
  readonly strong: number;
  /** 标题、两项起的列表、引用：一个记 1 分。 */
  readonly score: number;
  readonly markdown: boolean;
};

/** 数信号（测试按它看每一种记了几分）。 */
export function markdownSignals(blocks: readonly MarkdownBlock[]): MarkdownSignals {
  let strong = 0;
  let score = 0;
  for (const block of blocks) {
    if (block.kind === "table") strong += 1;
    else if (block.kind === "code" && block.closed) strong += 1;
    else if (block.kind === "heading") score += 1;
    else if (block.kind === "list" && block.items.length >= LIST_MIN_ITEMS) score += 1;
    else if (block.kind === "quote") score += 1;
  }
  return { strong, score, markdown: strong > 0 || score >= BLOCK_SCORE_MIN };
}
