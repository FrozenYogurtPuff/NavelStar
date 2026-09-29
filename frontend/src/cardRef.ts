/**
 * 一张卡是谁：哪一类的哪一条（设计 `docs/float-cards-design.md` §2.1）。**这个文件什么都不引**：浮窗布局（`floatLayout.ts`，e2e 也直接
 * 引它）要认得标签页里记的是哪张卡，但不该为此把模板表连同 `model.ts` 那一整串都拖进来。模板表在 `cardTemplates.ts`。
 */

/**
 * 十二类，按「全书卡片」清单里的先后（笔记 N2 排在最后：它不是书里哪一处的东西，是作者自己的草稿本；浮窗目录里它那一组反过来排
 * 最上面，见模板的 `topOfDirectory`）。**类名只写在这一处**：`CardKind` 从它推出来，`cardTemplates.ts` 里那几张按类名铺开的表
 * （`CARD_TEMPLATES` / `Entities` / `ERASED`）都是 `[K in CardKind]`——这里加一类，那几张表缺一格就编译不过。
 */
export const CARD_KINDS = [
  "chapter",
  "chapterOutline",
  "volume",
  "beat",
  "line",
  "planNode",
  "timeNode",
  "concept",
  "relation",
  "material",
  "writingRule",
  "note",
] as const;

export type CardKind = (typeof CARD_KINDS)[number];

/** 标签页里记的就是它：哪一类的哪一条。`chapter:c1` 和 `chapterOutline:c1` 是两张卡。 */
export type CardRef = { readonly kind: CardKind; readonly id: string };

export function refKey(one: CardRef): string {
  return `${one.kind}:${one.id}`;
}

export function sameRef(a: CardRef | null, b: CardRef | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.id === b.id;
}

export function isCardKind(value: unknown): value is CardKind {
  return typeof value === "string" && (CARD_KINDS as readonly string[]).includes(value);
}
