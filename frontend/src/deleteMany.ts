import type { components } from "./api/schema";

/**
 * 作者自己在各页多选删除（BATCHDELETE 第 4 步，作者 11-21「正文、故事线、大纲、设定卡、参考资料等都要支持批量删除」；单子 `orders/order-batch-delete-4.md`，
 * PLAN `worker-out/batch-delete/plan.md` 4.2、4.3、5.1、8.1）：五页共用的那几样纯算——哪几类、按什么先后、底下那一行怎么说一批、删完正打开的那一章落到哪。
 *
 * 一批删除走后端那三条口子（dc8e90d）：`POST /deletions/impact`（一次影响面，后端去重）、`POST /deletions`（一个事务）、`POST /deletions/{batchId}/restore`（整批拿回）。
 */

/** 一批里的一样（`POST /deletions/impact` / `POST /deletions` 的 `items`）。 */
export type DeletionKind = components["schemas"]["BatchDeletionRef"]["kind"];
export type DeletionItem = { kind: DeletionKind; id: string };

/**
 * 类的先后（PLAN 4.3：章 → 时间点 → 计划节点 → 故事线 → 概念卡 → 关系卡 → 资料）：框里分段、底下那一行「108 章、2 个时间点」都照它排。
 * 后端删的先后是另一回事（故事线、计划节点、章……），框和那一行说给作者听，照作者眼里的先后。
 */
export const DELETION_KIND_ORDER: readonly DeletionKind[] = ["chapter", "timePoint", "planNode", "storyLine", "concept", "relation", "material"];

/** 「108 章」「2 个时间点」：数后面那个量词 + 名字。章不带「个」（同章树上「N 章」）。 */
const COUNT_WORD: Record<DeletionKind, string> = {
  chapter: "章",
  timePoint: "个时间点",
  planNode: "个计划节点",
  storyLine: "条故事线",
  concept: "张概念卡",
  relation: "张关系卡",
  material: "份资料",
};

export const countOfKind = (kind: DeletionKind, count: number): string => `${count} ${COUNT_WORD[kind]}`;

/**
 * 一批说成一句（底下那一行「已删除 108 章」、撤回成了「已撤回删除 108 章、2 个时间点。」）：每类一段，照 `DELETION_KIND_ORDER`，「、」隔开。
 * 同一样勾了两次只算一次。
 */
export function batchLabel(items: readonly DeletionItem[]): string {
  const seen = new Set<string>();
  const counts = new Map<DeletionKind, number>();
  for (const item of items) {
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  return DELETION_KIND_ORDER.filter((kind) => counts.has(kind))
    .map((kind) => countOfKind(kind, counts.get(kind) ?? 0))
    .join("、");
}

/**
 * 删完正打开的那一章落到哪（同单删一章那一条现成规则，`session.deleteChapter`）：落到**它后面第一章还在的**，后面一章都不剩就落到前面最近那一章，
 * 全删光是 `null`。没删到正打开的那一章：原样不动。`order` 是删之前全书的章序。
 */
export function chapterAfterDelete(order: readonly string[], current: string | null, doomed: ReadonlySet<string>): string | null {
  if (current === null || !doomed.has(current)) return current;
  const at = order.indexOf(current);
  if (at < 0) return null;
  for (let next = at + 1; next < order.length; next += 1) if (!doomed.has(order[next])) return order[next];
  for (let next = at - 1; next >= 0; next -= 1) if (!doomed.has(order[next])) return order[next];
  return null;
}
