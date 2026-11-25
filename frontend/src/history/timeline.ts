import type { components } from "../api/schema";
import { request, type Fetched } from "../api/writes";
import { dayHeading, dayKey } from "./versions";

/**
 * 历史面板那一条时间线里的删除条目（单 31 第一步，CONTROL 11-10 改：「最近删除」并进时间线、不过期；合同 `contracts/history-timeline.json`）。
 * 存档那一种照旧走 `GET /history`（`versions.ts`，摘要、筛「手动保存」「本章」都在那边）；删除这一种读 `GET /history/timeline?show=deleted`，
 * 面板按时间插进同一张按日期分段的列表（`mergeTimeline`）。
 *
 * - 删除条目一直留着、不过期、不设清空（作者「为什么非要已删除留30天呢？」）：前端一条都不按日子筛。
 * - 作者删的（`by: author`）「拿回」走通用口子 `POST /tombstones/{id}/restore`；AI 提议、作者采纳的（`by: proposal`）「拿回」就是提议卡上「撤回」
 *   那一个动作（`session.undoRemote`），时间线不绕过卡。
 * - 拿不回的照后端那一句说（`why`）；拿回过的留在时间线上，标「已拿回」。
 * 文案照 preamble「界面文案用常见软件的说法」。
 */

export type TimelineDeletion = components["schemas"]["TimelineDeletion"];
export type TimelineCarried = components["schemas"]["TimelineCarried"];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isDeletion(value: unknown): value is TimelineDeletion {
  return (
    isObject(value) &&
    value.type === "deletion" &&
    typeof value.at === "string" &&
    typeof value.tombstoneId === "string" &&
    typeof value.kind === "string" &&
    typeof value.title === "string" &&
    Array.isArray(value.carried) &&
    (value.by === "author" || value.by === "proposal") &&
    typeof value.restorable === "boolean"
  );
}

/**
 * 一页最多几条（合同 `limit` 最多 500）。删除条目不过期，更早的点列表最下面「加载更早的记录」接着往下取（EXP-BATCH45 第 2 条）。
 * ~~只取一次 500 条、`nextBefore` 没人用~~：第 501 条起永远看不到，搜也只在这 500 条里搜。
 */
export const DELETION_PAGE = 500;

/** 一页删除条目（新的在前）和往下接着取的位置（`nextBefore`，后端编的不透明字串，原样带回；`null` = 没有更早的了）。 */
export type DeletionPage = { entries: TimelineDeletion[]; nextBefore: string | null };

/**
 * 删除条目一页。`GET /history/timeline?show=deleted`。
 * - `q`：按名字搜（删了什么、连带删掉的名字，同 `deletionMatches`），后端在全部删除记录里搜，不只是已经读回来的那几页；
 * - `before`：上一页的 `nextBefore`，接着往下取。
 */
export async function fetchDeletions(options: { q?: string; before?: string | null } = {}): Promise<Fetched<DeletionPage>> {
  const params = new URLSearchParams({ show: "deleted", limit: String(DELETION_PAGE) });
  const q = (options.q ?? "").trim();
  if (q !== "") params.set("q", q);
  if (options.before !== undefined && options.before !== null) params.set("before", options.before);
  const answered = await request(`/history/timeline?${params.toString()}`, "GET");
  if (!answered.ok) return answered;
  const payload: Record<string, unknown> = isObject(answered.payload) ? answered.payload : {};
  const { entries, nextBefore } = payload;
  if (!Array.isArray(entries) || !(nextBefore === null || typeof nextBefore === "string")) {
    return { ok: false, failure: { kind: "invalid_response", detail: "时间线的响应形状不对。" } };
  }
  return { ok: true, value: { entries: entries.filter(isDeletion), nextBefore } };
}

/** 墓碑那几种叫什么（合同 `tombstones.routes`）。认不出的不编，退到「内容」。 */
const KIND_LABELS: Readonly<Record<string, string>> = {
  chapterRemove: "章",
  beatRemove: "节拍",
  timePointRemove: "时间点",
  relationRemove: "关系卡",
  planNodeRefRemove: "对应正文",
  conceptRemove: "设定卡",
  planNodeRemove: "计划节点",
  volumeDissolve: "卷",
  // 单 copy-pass B 段：时间轴上的文件夹统一叫「时间文件夹」（~~时间段~~）。
  timeFolderDissolve: "时间文件夹",
  // 卡在某一刻那一版：名字整句是后端拼的（B 段「设定卡「{卡}」（时间点：{时间点}）」），`deletionTitle` 原样印、不再套「{种类}「…」」；这一格只给认种类的地方用。
  cardVersionClear: "设定卡版本",
  cardCategoryRemove: "分类",
  storyLineRemove: "故事线",
  materialRemove: "参考资料",
  noteRemove: "笔记",
  noteFolderRemove: "笔记文件夹",
  writingRuleRemove: "写作守则",
};
export const deletionKindLabel = (kind: string): string => KIND_LABELS[kind] ?? "内容";

/**
 * 「删除：」「连带删除：」两行每一类几样怎么说，**同一张表**（单 COPYSET，作者 11-25「都做」）。~~连带那一行一律「N 个X」（「3 个章」「2 个设定卡」「1 个对应正文」），
 * 自己删那一行另一张表照后端 `NOUN`~~：同一样东西两种说法，删章确认框又写「4 处对应正文会消失」。
 * - 量词以后端 `batch_delete.NOUN` 为准：章（「3 章」，章自己就是量词）/ 条故事线 / 个计划节点 / 个时间点 / 张关系卡 / 张设定卡 / 份参考资料。
 * - 连带那几类照屏幕上别处已有的说法：对应正文「处」（删章、删节点确认框「N 处对应正文会消失」）、节拍「个」（提议卡上「N 个节拍」）、笔记「条」（删笔记文件夹那一句
 *   「N 条笔记」）、笔记文件夹「个」（同一句「N 个文件夹」）、设定卡版本「个」（历史页「N 个版本」）；字段值屏幕上别处没数过，用「个」。
 * - 表里没有的：名字照抄后端那个词（`carried[].kind`），量词用「个」，不编。
 */
const AMOUNTS: Readonly<Record<string, { unit: string; noun: string }>> = {
  chapter: { unit: "章", noun: "" },
  storyLine: { unit: "条", noun: "故事线" },
  planNode: { unit: "个", noun: "计划节点" },
  timePoint: { unit: "个", noun: "时间点" },
  relation: { unit: "张", noun: "关系卡" },
  concept: { unit: "张", noun: "设定卡" },
  material: { unit: "份", noun: "参考资料" },
  beat: { unit: "个", noun: "节拍" },
  textRef: { unit: "处", noun: "对应正文" },
  note: { unit: "条", noun: "笔记" },
  noteFolder: { unit: "个", noun: "笔记文件夹" },
  fieldValue: { unit: "个", noun: "字段值" },
  snapshot: { unit: "个", noun: "设定卡版本" },
};

/** 「3 章」「2 张设定卡」「4 处对应正文」；表里没有的「2 个somethingNew」。 */
function amountText(kind: string, count: number): string {
  const known = AMOUNTS[kind];
  return known === undefined ? `${count} 个${kind}` : `${count} ${known.unit}${known.noun}`;
}

/**
 * 名字整句由后端拼好的那几种（卡在某一刻那一版：「设定卡「X」（时间点：Y）」），前端不再套「{种类}「…」」。作者自己多选删的一批（`kind` 是 `batch`）名字是数
 * （「3 章」「2 张概念卡、1 张关系卡」，后端 `batch_delete.summary`）：照印，~~「内容「3 章」」~~。
 */
const WHOLE_TITLE_KINDS: ReadonlySet<string> = new Set(["cardVersionClear", "batch"]);

/** 列表那一行的名字：「章「青绫纸」」；卡在某一刻那一版照后端那一整句。 */
export const deletionTitle = (entry: Pick<TimelineDeletion, "kind" | "title">): string =>
  WHOLE_TITLE_KINDS.has(entry.kind) ? entry.title : `${deletionKindLabel(entry.kind)}「${entry.title}」`;

/** 「（夜试、名册）」；后端只给头几个名字，没列全的带「等」；一个名字都没有的不加括号。 */
const namesOf = (one: TimelineCarried): string =>
  one.names.length === 0 ? "" : `（${one.names.join("、")}${one.names.length < one.count ? " 等" : ""}）`;

/** 「连带删除：2 个节拍（夜试、名册）、1 处对应正文」；没有连带的是 `null`。量词同「删除：」那一行（`amountText`）。 */
export function carriedLine(carried: readonly TimelineCarried[]): string | null {
  const parts = carried.filter((one) => one.count > 0).map((one) => `${amountText(one.kind, one.count)}${namesOf(one)}`);
  return parts.length === 0 ? null : `连带删除：${parts.join("、")}`;
}

/**
 * 一批删除那一条自己删的（`deleted`，单 order-batch-own-vs-carried）：「删除：3 章（青绫纸、南市、火班）」，印在「连带删除」那一行上面；
 * ~~放在 `carried` 头上、印成「连带删除：3 个章（青绫纸、南市、火班）、……」~~（作者读着像那 3 章是被连带删的）。单个删除（`deleted` 是 null）是 `null`。
 */
export function deletedLine(deleted: readonly TimelineCarried[] | null | undefined): string | null {
  const parts = (deleted ?? [])
    .filter((one) => one.count > 0)
    .map((one) => `${amountText(one.kind, one.count)}${namesOf(one)}`);
  return parts.length === 0 ? null : `删除：${parts.join("、")}`;
}

/** 谁删的：作者自己；AI 提议、作者采纳的说是哪一条对话。 */
export function deletionByLine(entry: Pick<TimelineDeletion, "by" | "proposal">): string {
  if (entry.by === "author") return "你删除的";
  const thread = entry.proposal?.threadTitle ?? null;
  return thread === null || thread === "" ? "AI 提议、你采纳" : `AI 提议、你采纳（对话「${thread}」）`;
}

/*
  单 copy-pass B 段：把删掉的东西找回来一律叫**撤回删除**（~~拿回 / 复原 / 恢复~~），成功「已撤回删除{名字}。」，失败「撤回删除失败：{原因}」——
  时间线上这一颗和底下那一条（`deleteUndo.ts`）同一套话。
*/
export const RESTORE_DELETION = "撤回删除";
export const RESTORING_DELETION = "正在撤回删除…";
/** `title` 是 `deletionTitle` 那一句（「章「青绫纸」」）。 */
export const restoredLine = (title: string): string => `已撤回删除${title}。`;

/**
 * 作者自己多选删的一批（`POST /deletions` 删的，时间线上合成一条：`kind` 是 `batch`、带 `batchId`；BATCHDELETE 4b，CONTROL 11-24）。「撤回删除」是整批拿回
 * （`POST /deletions/{batchId}/restore`）：单拿其中一块后端回 409 `in_batch`。「全部应用」一起采纳删的那几条**不在这里**：那一路的批号记在采纳记录上、墓碑上没有，
 * 时间线上照旧一条一条（`by` 是 `proposal`、`batchId` 是 `null`），撤回同提议卡上那一颗「撤回」。
 */
export const isBatchDeletion = (entry: Pick<TimelineDeletion, "batchId">): entry is { batchId: string } =>
  typeof entry.batchId === "string" && entry.batchId !== "";
/** 一批那一条的按钮：看得出是整批回来（同提议卡上「撤回这一批」那一颗的叫法）。 */
export const RESTORE_BATCH = "撤回这一批";
/** 按钮旁边那一句：「这一批删的 3 章一起回来」。 */
export const batchRestoreHint = (title: string): string => `这一批删的 ${title}一起回来`;
/** 一批撤回成了（同底下那一行撤一批那一句，`entryUndoneLine`）：「已撤回删除 3 章。」。 */
export const batchRestoredLine = (title: string): string => `已撤回删除 ${title}。`;
/** 撤回删除失败那一句的前缀（单 copy-pass A 段第 1 条：后面接 `actionFailedLine` 那一句原因，三处同一个函数）。 */
export const RESTORE_FAILED = "撤回删除失败：";
export const ALREADY_RESTORED = "已撤回删除";
/** 按名字搜那一格（存档的名字、删除的名字和连带删掉的名字）。 */
export const TIMELINE_SEARCH_PLACEHOLDER = "按名字搜索";
export const NO_DELETIONS = "还没有删除记录。";

/** 这一条和搜的词对不对得上：删了什么（一批那一条是 `deleted` 里的名字）、连带删掉的名字（子串，同后端 `q`）。 */
export function deletionMatches(entry: Pick<TimelineDeletion, "title" | "carried" | "deleted">, needle: string): boolean {
  const word = needle.trim();
  if (word === "") return true;
  return entry.title.includes(word) || [...(entry.deleted ?? []), ...entry.carried].some((one) => one.names.some((name) => name.includes(word)));
}

/** 时间线上的一条：一份存档，或者一次删除。 */
export type TimelineItem<V> = { readonly type: "version"; readonly row: V } | { readonly type: "deletion"; readonly entry: TimelineDeletion };
export type TimelineSection<V> = { key: string; heading: string; items: TimelineItem<V>[] };

const atOf = <V extends { createdAt: string }>(item: TimelineItem<V>): number => {
  const at = Date.parse(item.type === "version" ? item.row.createdAt : item.entry.at);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/**
 * 一条时间线（CONTROL 11-10 改：「历史面板只有一条时间线，按时间排两种条目」）：存档和删除并在一起，新的在前，按本机日历上的日期切段（同 `historyTimeline`）。
 * 存档那几份是筛过的（「手动保存」「本章」、搜的词），删除那几条也是。
 */
export function mergeTimeline<V extends { createdAt: string }>(
  versions: readonly V[],
  deletions: readonly TimelineDeletion[],
  now: Date,
): TimelineSection<V>[] {
  const items: TimelineItem<V>[] = [
    ...versions.map((row) => ({ type: "version" as const, row })),
    ...deletions.map((entry) => ({ type: "deletion" as const, entry })),
  ].sort((a, b) => atOf(b) - atOf(a));
  const sections: TimelineSection<V>[] = [];
  for (const item of items) {
    const at = item.type === "version" ? item.row.createdAt : item.entry.at;
    const key = dayKey(at);
    const last = sections[sections.length - 1];
    if (last !== undefined && last.key === key) last.items.push(item);
    else sections.push({ key, heading: dayHeading(at, now), items: [item] });
  }
  return sections;
}

/** 日期段抬头右边那个数：「3 份」「2 次删除」「3 份 · 2 次删除」。 */
export function sectionCountLine<V>(items: readonly TimelineItem<V>[]): string {
  const versions = items.filter((one) => one.type === "version").length;
  const deletions = items.length - versions;
  return [versions > 0 ? `${versions} 个版本` : null, deletions > 0 ? `${deletions} 次删除` : null].filter((one) => one !== null).join(" · ");
}

/**
 * 拿不回是因为依赖也被删了（CONTROL 11-11 定：不加挑选参数，每条删除整块拿回；be d6ed56c 在时间线条目上加 `dependsOn`）：列出来让作者勾，
 * 按顺序先拿回依赖、再拿回这一条。老后端没有这一格、或者哪一项形状不对，就当没有那一项。
 */
export type DeletionDependency = components["schemas"]["TimelineDependency"];

export function dependenciesOf(entry: { readonly dependsOn?: unknown }): DeletionDependency[] {
  const held = entry.dependsOn;
  if (!Array.isArray(held)) return [];
  return held.filter(
    (one): one is DeletionDependency =>
      isObject(one) && typeof one.tombstoneId === "string" && typeof one.kind === "string" && typeof one.title === "string" && typeof one.restorable === "boolean",
  );
}

/** 依赖那几条的抬头、按钮上的字。 */
export const DEPENDS_ON_HEAD = "需要先撤回删除：";
export const restoreWithDependencies = (count: number): string => `撤回删除所选的 ${count} 项和这一条`;
/** 依赖自己也撤回不了时，勾选框后面那一句。 */
export const DEPENDENCY_UNRESTORABLE = "（无法撤回删除）";
/** 拿不回、后端又没说为什么时那一句。 */
export const CANNOT_RESTORE_NOW = "现在无法撤回删除。";
/** 拿不回、后端说了为什么时那一句的前缀：「无法撤回删除：{原因}」（后端 `why` 只放原因句，CONTROL 11-12）。 */
export const CANNOT_RESTORE_PREFIX = "无法撤回删除：";
