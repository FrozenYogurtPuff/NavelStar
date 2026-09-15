import type { ChangeStatus } from "../api/writes";
import { awaitsDecision } from "../changeList";

/**
 * 协作栏 D 的几样纯计算：一轮的提议结果、导航条小卡上的那一行字、历史的三个筛选、按章 / 按时间分组、每一轮
 * 顶上的相对时间。
 *
 * 都不碰界面、不发请求：清单状态、目录、章的先后都由调用方读好了递进来。「还等着拿主意」认的是
 * `awaitsDecision`——历史小红点、提议卡画不画按钮用的是同一句，三处对「待定」的说法永远一致。
 */

// ---------------------------------------------------------------------------
// 一轮的提议结果
// ---------------------------------------------------------------------------

/**
 * 一轮里那几条提议合起来是什么样子。
 *
 * - `none`：这一轮一条提议都没有（只讨论）。
 * - `pending`：还有等着作者拿主意的。
 * - `unknown`：有提议，但其中几条的状态还没读回来——不猜成待定，也不猜成收了口。
 * - `adopted`：全部采纳。
 * - `reverted`：全部采纳过、又全部撤回了（D46）。
 * - `partial`：采纳了一部分，其余收了口没采纳。采纳与撤回混着也是这一种（D46）。
 * - `rejected`：全部是作者放弃的。
 * - `notAdopted`：一条都没采纳，但不全是作者放弃的（有被同组顶掉的、过期的）——说「已放弃」就替作者认下了
 *   他没做过的决定，所以另说「未采纳」。撤回与放弃混着、一条采纳都没留下的也是这一种：D46 只定了「混着采纳」
 *   与「全撤回」，这一种手上一条采纳都没有，说「部分采纳」就不对了。
 */
export type RoundOutcomeState =
  | "none"
  | "pending"
  | "unknown"
  | "adopted"
  | "reverted"
  | "partial"
  | "rejected"
  | "notAdopted";

export type RoundOutcome = {
  readonly state: RoundOutcomeState;
  /** 这一轮提了几条。 */
  readonly proposals: number;
  /** 其中还等着拿主意的几条。 */
  readonly pending: number;
};

/**
 * @param itemIds  这一轮里每一次提议记下的条目 id（`ToolTrace.proposedItemId`），按提议顺序。
 * @param statusOf 条目现在的状态；清单里还没有这一条（没读回来）就是 `undefined`。
 */
export function roundOutcome(
  itemIds: readonly string[],
  statusOf: (itemId: string) => ChangeStatus | undefined,
): RoundOutcome {
  const proposals = itemIds.length;
  let pending = 0;
  let adopted = 0;
  let rejected = 0;
  let reverted = 0;
  let unknown = 0;
  for (const itemId of itemIds) {
    const status = statusOf(itemId);
    if (status === undefined) unknown += 1;
    else if (awaitsDecision(status)) pending += 1;
    else if (status === "adopted") adopted += 1;
    else if (status === "rejected") rejected += 1;
    else if (status === "reverted") reverted += 1;
  }
  const state: RoundOutcomeState =
    proposals === 0
      ? "none"
      : pending > 0
        ? "pending"
        : unknown > 0
          ? "unknown"
          : adopted === proposals
            ? "adopted"
            : reverted === proposals
              ? "reverted"
              : adopted > 0
                ? "partial"
                : rejected === proposals
                  ? "rejected"
                  : "notAdopted";
  return { state, proposals, pending };
}

/** 收了口的那几种结果，在导航条小卡上怎么说。文案沿用变更清单那一格（「已采纳」「已放弃」）。 */
export const SETTLED_OUTCOME_LABEL: Readonly<
  Record<Exclude<RoundOutcomeState, "none" | "pending" | "unknown">, string>
> = {
  adopted: "已采纳",
  reverted: "已撤回",
  partial: "部分采纳",
  rejected: "已放弃",
  notAdopted: "未采纳",
};

/**
 * 导航条小卡上那一行结果：「无响应」「只讨论」「提议 2 处 · 1 待处理」「提议 3 处 · 部分采纳」。
 *
 * 失败的那一轮先说「无响应」：它没有回答，也就谈不上提了什么。
 */
export function railResultLine(outcome: RoundOutcome, failed: boolean): string {
  if (failed) return "无响应";
  switch (outcome.state) {
    case "none":
      return "只讨论";
    case "pending":
      return `提议 ${outcome.proposals} 处 · ${outcome.pending} 待处理`;
    case "unknown":
      return `提议 ${outcome.proposals} 处`;
    default:
      return `提议 ${outcome.proposals} 处 · ${SETTLED_OUTCOME_LABEL[outcome.state]}`;
  }
}

// ---------------------------------------------------------------------------
// 历史：三个筛选
// ---------------------------------------------------------------------------

export type ThreadFilter = "pending" | "adopted" | "discuss";

/** 条目只带 `setId`，归属哪条对话、哪一轮要拿变更集对过去。 */
type SetRef = { readonly id: string; readonly threadId: string; readonly roundId: string };
type ItemRef = { readonly setId: string; readonly status: ChangeStatus };

/**
 * 每一条对话里各条提议的状态。对不上变更集的条目不算（找不到归属，就没有哪一行该替它说话，同
 * `awaiting.ts`）。一条提议都没有的对话不进这张表。
 */
export function statusesByThread(
  sets: readonly SetRef[],
  items: readonly ItemRef[],
): Map<string, ChangeStatus[]> {
  return groupStatuses(sets, items, (set) => set.threadId);
}

/** 同上，按轮（变更集的 `roundId`，就是后端那一轮的 id）。历史每一行那排「每轮一个小方块」读它。 */
export function statusesByRound(
  sets: readonly SetRef[],
  items: readonly ItemRef[],
): Map<string, ChangeStatus[]> {
  return groupStatuses(sets, items, (set) => set.roundId);
}

function groupStatuses(
  sets: readonly SetRef[],
  items: readonly ItemRef[],
  keyOf: (set: SetRef) => string,
): Map<string, ChangeStatus[]> {
  const keyOfSet = new Map(sets.map((set) => [set.id, keyOf(set)]));
  const grouped = new Map<string, ChangeStatus[]>();
  for (const item of items) {
    const key = keyOfSet.get(item.setId);
    if (key === undefined) continue;
    const list = grouped.get(key);
    if (list === undefined) grouped.set(key, [item.status]);
    else list.push(item.status);
  }
  return grouped;
}

/**
 * 一条对话算不算进这个筛选（作者选的是 C 的三个：待你处理 / 已采纳 / 只讨论，按章、按时间两种排法下都在）。
 *
 * - 待你处理：还有等着拿主意的提议——和那颗小红点是同一句 `awaitsDecision`。
 * - 已采纳：至少一条采纳了。
 * - 只讨论：一条提议都没有。
 *
 * 三个筛选不互斥：一条对话可以既有待处理、又有已采纳。
 *
 * 「已撤回」算收了口，三个都不算（D46）：不是待定，不是采纳，也不是「一条提议都没有」。只剩已撤回的那一条对话
 * 三个筛选里都不出现——下面三句的写法本来就是这样，由测试钉住。
 */
export function inThreadFilter(filter: ThreadFilter, statuses: readonly ChangeStatus[]): boolean {
  switch (filter) {
    case "pending":
      return statuses.some((status) => awaitsDecision(status));
    case "adopted":
      return statuses.includes("adopted");
    case "discuss":
      return statuses.length === 0;
  }
}

// ---------------------------------------------------------------------------
// 历史：按章 / 按时间
// ---------------------------------------------------------------------------

export type ChapterGroup<T> =
  | { readonly kind: "chapter"; readonly chapterId: string; readonly threads: readonly T[] }
  /** 钉在一章上、但那一章已经不在书里了。 */
  | { readonly kind: "deleted"; readonly threads: readonly T[] }
  /** 认不出钉在哪（`ThreadSummary.chapterId` 是 `null`）。 */
  | { readonly kind: "unknown"; readonly threads: readonly T[] };

/**
 * 按章归档：章按书里的先后排，不按最近——卷宗是翻着找的，不是刷着看的。每章里的对话保持传进来的次序（服务端
 * 按最近说话倒着排好了）。
 *
 * 钉在已删除的章上的、认不出钉在哪的，**照样列出来**，各成一组排在最后：悄悄滤掉的话，作者只会看见自己谈过的
 * 一段对话凭空少了一条（同 `CollabHistory` 那条规矩）。没有对话的章不出组。
 */
export function groupByChapter<T extends { readonly chapterId: string | null }>(
  threads: readonly T[],
  chapterOrder: readonly string[],
): ChapterGroup<T>[] {
  const inBook = new Set(chapterOrder);
  const groups: ChapterGroup<T>[] = [];
  for (const chapterId of chapterOrder) {
    const inChapter = threads.filter((thread) => thread.chapterId === chapterId);
    if (inChapter.length > 0) groups.push({ kind: "chapter", chapterId, threads: inChapter });
  }
  const deleted = threads.filter((thread) => thread.chapterId !== null && !inBook.has(thread.chapterId));
  if (deleted.length > 0) groups.push({ kind: "deleted", threads: deleted });
  const unknown = threads.filter((thread) => thread.chapterId === null);
  if (unknown.length > 0) groups.push({ kind: "unknown", threads: unknown });
  return groups;
}

export type TimeBucket = "今天" | "昨天" | "更早";

const TIME_BUCKETS: readonly TimeBucket[] = ["今天", "昨天", "更早"];

/** 按时间：今天 / 昨天 / 更早（A 的分组），组里保持传进来的次序。没有对话的那一组不出。 */
export function groupByTime<T extends { readonly updatedAt: string }>(
  threads: readonly T[],
  now: Date,
): { readonly bucket: TimeBucket; readonly threads: readonly T[] }[] {
  return TIME_BUCKETS.map((bucket) => ({
    bucket,
    threads: threads.filter((thread) => timeBucket(thread.updatedAt, now) === bucket),
  })).filter((group) => group.threads.length > 0);
}

const DAY_MS = 86_400_000;

/**
 * `at` 那一天比 `now` 那一天早几天，按**本地日历日**算：昨晚十一点到今早一点只隔两个小时，也是「昨天」。
 * 两个零点之间差出来的毫秒数除以一天再取整——夏令时那一天是 23 或 25 小时，取整把它拉回整天。
 */
function daysBefore(at: Date, now: Date): number {
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((midnight(now) - midnight(at)) / DAY_MS);
}

/** 读不出来的时刻串归「更早」：它总得落在某一组里，落进「今天」就是在说一句假话。 */
export function timeBucket(iso: string, now: Date): TimeBucket {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "更早";
  const days = daysBefore(at, now);
  return days <= 0 ? "今天" : days === 1 ? "昨天" : "更早";
}

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * 每一轮顶上、导航条小卡上的那个时间：「刚刚」「12 分钟前」「3 小时前」「昨天 21:30」「5 天前」「9月1日」。
 * 照原型 D 上作者看过的写法。读不出来的时刻串回 `null`，调用方就只写「第 N 轮」。
 */
export function relativeTime(iso: string, now: Date): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const minutes = Math.round((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const days = daysBefore(at, now);
  if (days <= 0) return `${Math.floor(minutes / 60)} 小时前`;
  if (days === 1) return `昨天 ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (days < 7) return `${days} 天前`;
  return `${at.getMonth() + 1}月${at.getDate()}日`;
}
