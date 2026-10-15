import type { ChangeItemView } from "./api/writes";

/**
 * 这条对话里还待处理的提议新铸出来的那一样叫什么（单子 fe-pending-names，作者 10-15 贴的例子）。
 *
 * 作者贴的那一句：`计划节点新增 · 第二单元：… · 在「雨、屹立在锋刃之上」下 · 排在「01M4XG9MBKXHPRZTNFA493F709」之后`——排在后面的那一条
 * 是同一轮刚提的「第三单元占位」，还没应用。C 单（fe-skill-basis）把编号换成了「书里没有的一个计划节点」，不再印乱码了，可作者读到「书里
 * 没有」会以为指错了：那一条就摆在提议列表里。
 *
 * 所以查名字的那几样（「过程」那一句、`stepDescription`、提议卡上那几格）查书查不到时，再来这里查：**这条对话里还待处理的、新铸出这个 id
 * 的那一条提议**，用它提议里写的标题，后面跟一句 `NOT_APPLIED`——那一样书里还没有，作者去书里找是找不到的，得说清它还在提议列表里。
 *
 * - 只认**待处理**的：已采纳的书里有（查书就查到了），拒绝 / 替代 / 过期的书里永远不会有，说「书里没有的…」是对的。
 * - id 是后端提议那一刻铸的 ULID，全书唯一（`ids.ts`），所以按 id 查不分族；族只给「过程」那一句挑名词、认是哪一种卡用。
 * - 关系卡、对应正文、写作守则不在这里：关系卡和对应正文没有名字，守则没有谁会指着一条还没加进去的守则。
 */

export type PendingFamily = "chapter" | "volume" | "beat" | "timePoint" | "planNode" | "storyLine" | "material" | "concept" | "cardCategory";

export type PendingName = { readonly family: PendingFamily; readonly title: string };

/** 名字后面那一句：书里还没有，在提议列表里。照卡上那颗「应用」说。 */
export const NOT_APPLIED = "（还没应用）";

/**
 * 「过程」那一句里，查表交回的名字后面挂的那个看不见的记号：句子拼完以后在出口（`toolSummary.ts` 的 `finish`）上换成 `NOT_APPLIED`，
 * 并挪到外面那一对「」后面——「排在「第三单元占位」（还没应用）之后」，不是「排在「第三单元占位（还没应用）」之后」。同 `UNKNOWN_MARK` 那一套。
 * 用 `fromCharCode` 写：源码里直接写那个字符看不见，写转义又会被工具解码成真字符。
 */
export const PENDING_MARK = String.fromCharCode(0x2064);

/**
 * 每一类新增，新铸的 id、标题各在 payload 的哪一格（照 `contracts/proposal-payloads.json`）。标题缺省在 `title`；新建分类（D，`card_category.add`）
 * 的名字在 `name`（CONTROL 10-15：同一轮新建分类甲、再新建分类乙排在甲后面，乙的卡和「过程」原来说「书里没有的一个分类」）。
 */
const MINTS: Readonly<Record<string, { readonly family: PendingFamily; readonly id: string; readonly title?: string }>> = {
  "chapter.add": { family: "chapter", id: "chapterId" },
  "volume.add": { family: "volume", id: "volumeId" },
  "beat.add": { family: "beat", id: "beatId" },
  "time.point.add": { family: "timePoint", id: "id" },
  "plan.node.add": { family: "planNode", id: "id" },
  "story_line.add": { family: "storyLine", id: "id" },
  "material.add": { family: "material", id: "materialId" },
  "card.add": { family: "concept", id: "id" },
  "card_category.add": { family: "cardCategory", id: "id", title: "name" },
};

/**
 * 一份提议清单 → 新铸的 id 到它叫什么。`isPending` 问这一条现在是不是还待处理（缺省看条目自己的 `status`；「过程」那一边拿的是提议那一刻
 * 记下的快照，快照里永远是 `pending`，所以它另给一份现在的状态）。同一个 id 有好几条（「在此基础上修改」出来的几版）：后面的盖前面的。
 */
export function pendingNamesOf(
  items: readonly ChangeItemView[],
  isPending: (item: ChangeItemView) => boolean = (item) => item.status === "pending",
): ReadonlyMap<string, PendingName> {
  const names = new Map<string, PendingName>();
  for (const item of items) {
    const mint = MINTS[item.kind];
    if (mint === undefined || !isPending(item)) continue;
    const payload = typeof item.payload === "object" && item.payload !== null ? (item.payload as Record<string, unknown>) : {};
    const id = payload[mint.id];
    const title = payload[mint.title ?? "title"];
    if (typeof id !== "string" || id === "" || typeof title !== "string" || title.trim() === "") continue;
    names.set(id, { family: mint.family, title: title.trim() });
  }
  return names;
}
