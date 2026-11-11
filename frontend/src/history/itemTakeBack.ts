import type { components } from "../api/schema";
import { request, type Fetched, type WriteFailure } from "../api/writes";

/**
 * 历史记录第二步（EXP-BATCH12 单 31 ② 每样单独拿回、③ 按样东西查；单子 `orders/order-fe-history-tm.md` 第二步，合同 `contracts/history-item.json`，
 * 规矩全文在 `backend/history_item.py` 文件头）这一侧：几条路、回包认形状、给作者看的那几句。
 * - 「只拿回这一样」：先预览（`GET /history/{v}/take-back?kind=&id=`：会变什么、牵连的那几样），作者勾好牵连再拿回（`POST` 同路径，`also`）。
 *   拿回先存「还原前」、一个事务（拿回本身也能从历史退回去）。
 * - 「这一样的历史」：`GET /history/item?kind=&id=`，各份里的样子，新的在前；从某一份「只拿回这一版」走同一个预览 / 拿回。
 * 文案照 preamble「界面文案用常见软件的说法」。
 */

export type HistoryKind = components["schemas"]["HistoryTakeBackPreview"]["kind"];
export type TakeBackPreview = components["schemas"]["HistoryTakeBackPreview"];
export type TakeBackNeed = components["schemas"]["HistoryTakeBackNeed"];
export type TakeBackDone = components["schemas"]["HistoryTakeBackResponse"];
export type ItemHistory = components["schemas"]["HistoryItemHistory"];
export type ItemVersion = components["schemas"]["HistoryItemVersion"];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const misshapen = (what: string): WriteFailure => ({ kind: "invalid_response", detail: `${what}的响应形状不对。` });
const id = encodeURIComponent;

function isPreview(value: unknown): value is TakeBackPreview {
  return (
    isObject(value) &&
    typeof value.versionId === "string" &&
    typeof value.kind === "string" &&
    typeof value.id === "string" &&
    (value.action === "replace" || value.action === "putBack" || value.action === "none") &&
    isObject(value.detail) &&
    Array.isArray(value.needs) &&
    typeof value.canTakeBack === "boolean"
  );
}

/** 预览：拿回这一样会变什么、要连带拿回哪几样。 */
export async function previewTakeBack(versionId: string, kind: HistoryKind, itemId: string): Promise<Fetched<TakeBackPreview>> {
  const query = new URLSearchParams({ kind, id: itemId });
  const answered = await request(`/history/${id(versionId)}/take-back?${query.toString()}`, "GET");
  if (!answered.ok) return answered;
  return isPreview(answered.payload) ? { ok: true, value: answered.payload } : { ok: false, failure: misshapen("拿回预览") };
}

/**
 * 拿回的结局：成了；牵连没勾全（409 `needs_more`——回包里另带的 `needs` 这一层读不到（`WriteFailure` 只留 slug 和那一句），调用方重新预览拿新的那一份）；
 * 拿不回（409 `cannot_take_back`）；别的失败。
 */
export type TakeBackOutcome =
  | { kind: "done"; done: TakeBackDone }
  | { kind: "needsMore"; detail: string }
  | { kind: "cannot"; detail: string }
  | { kind: "failed"; failure: WriteFailure };

export async function takeBack(
  versionId: string,
  kind: HistoryKind,
  itemId: string,
  also: readonly { kind: HistoryKind; id: string }[],
): Promise<TakeBackOutcome> {
  const answered = await request(`/history/${id(versionId)}/take-back`, "POST", { kind, id: itemId, also: also.map((one) => ({ kind: one.kind, id: one.id })) });
  if (answered.ok) {
    const payload = answered.payload;
    return isObject(payload) && typeof payload.revision === "number" && typeof payload.beforeRestoreId === "string" && Array.isArray(payload.restored)
      ? { kind: "done", done: payload as TakeBackDone }
      : { kind: "failed", failure: misshapen("拿回") };
  }
  if (answered.failure.kind === "needs_more") return { kind: "needsMore", detail: answered.failure.detail };
  if (answered.failure.kind === "cannot_take_back") return { kind: "cannot", detail: answered.failure.detail };
  return { kind: "failed", failure: answered.failure };
}

/** 这一样在各份存档里的样子（`GET /history/item`）。哪一份里都没有、现在也没有：404。 */
export async function fetchItemHistory(kind: HistoryKind, itemId: string): Promise<Fetched<ItemHistory>> {
  const query = new URLSearchParams({ kind, id: itemId });
  const answered = await request(`/history/item?${query.toString()}`, "GET");
  if (!answered.ok) return answered;
  const payload = answered.payload;
  return isObject(payload) && typeof payload.name === "string" && isObject(payload.current) && Array.isArray(payload.versions)
    ? { ok: true, value: payload as ItemHistory }
    : { ok: false, failure: misshapen("这一样的历史") };
}

/** 比对清单的筛选（`GET /history/compare` 的 `q` / `change` / `kind`，后端筛；counts 照旧整份）。 */
export type CompareFilter = { readonly q: string; readonly change: readonly ("added" | "deleted" | "changed")[]; readonly kinds: readonly HistoryKind[] };
export const NO_COMPARE_FILTER: CompareFilter = { q: "", change: [], kinds: [] };
export const filtering = (filter: CompareFilter): boolean => filter.q.trim() !== "" || filter.change.length > 0 || filter.kinds.length > 0;

export function compareQuery(from: string, to: string, filter: CompareFilter): string {
  const query = new URLSearchParams({ from, to });
  if (filter.q.trim() !== "") query.set("q", filter.q.trim());
  for (const one of filter.change) query.append("change", one);
  for (const one of filter.kinds) query.append("kind", one);
  return query.toString();
}

// ---------------------------------------------------------------------------
// 话
// ---------------------------------------------------------------------------

export const TAKE_BACK_ITEM = "只拿回这一样";
export const TAKE_BACK_VERSION = "只拿回这一版";
export const TAKING_BACK = "正在拿回…";
export const ITEM_HISTORY = "这一样的历史";
/** 比对清单筛过以后一条都没剩。 */
export const COMPARE_FILTERED_EMPTY = "没有符合筛选条件的改动。";

/** 预览抬头那一句：会怎么拿回。 */
export function takeBackActionLine(preview: Pick<TakeBackPreview, "action" | "name">): string {
  switch (preview.action) {
    case "replace":
      return `「${preview.name}」会换回这一份里的样子。`;
    case "putBack":
      return `「${preview.name}」现在已经不在了，会照这一份里的样子放回原来的位置。`;
    case "none":
      return `「${preview.name}」和现在一样，没有可拿回的。`;
  }
}

export const NEEDS_HEAD = "拿回它还要一起拿回：";
export const needUnavailable = (need: Pick<TakeBackNeed, "why">): string => `这一份里也没有（${need.why}）`;
/** 拿回成了：「已拿回「X」（连同 2 样）。拿回之前的样子存在历史里「还原前」那一份。」 */
export function takenBackLine(name: string, also: number): string {
  return `已拿回「${name}」${also > 0 ? `（连同 ${also} 样）` : ""}。拿回之前的样子存在历史里「还原前」那一份。`;
}
export const takeBackFailedLine = (detail: string): string => `没能拿回：${detail}`;

/** 「这一样的历史」里每一份那一行的状态。 */
export function itemVersionLine(version: Pick<ItemVersion, "readable" | "presence" | "change">): string {
  if (!version.readable) return "这一份读不出来";
  if (version.presence === "absent") return "这一份里没有它";
  switch (version.change) {
    case "added":
      return "这一份里新加的";
    case "deleted":
      return "这一份里删掉了";
    case "changed":
      return "这一份里改过";
    case "unchanged":
      return "和更早那一份一样";
    default:
      return "最早的一份";
  }
}

/** 比对筛选那几颗：全部 / 新增 / 改过 / 删掉。 */
export const CHANGE_FILTERS: readonly { readonly key: "all" | "added" | "changed" | "deleted"; readonly label: string }[] = [
  { key: "all", label: "全部" },
  { key: "added", label: "新增" },
  { key: "changed", label: "改过" },
  { key: "deleted", label: "删掉" },
];
