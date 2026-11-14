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
  return isPreview(answered.payload) ? { ok: true, value: answered.payload } : { ok: false, failure: misshapen("恢复预览") };
}

/**
 * 拿回的结局：成了；牵连没勾全（409 `needs_more`——回包里另带的 `needs` 这一层读不到（`WriteFailure` 只留 slug 和那一句），调用方重新预览拿新的那一份）；
 * 拿不回（409 `cannot_take_back`）；别的失败。
 */
export type TakeBackOutcome =
  | { kind: "done"; done: TakeBackDone }
  | { kind: "needsMore"; detail: string }
  | { kind: "cannot"; failure: WriteFailure }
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
      : { kind: "failed", failure: misshapen("恢复") };
  }
  if (answered.failure.kind === "needs_more") return { kind: "needsMore", detail: answered.failure.detail };
  if (answered.failure.kind === "cannot_take_back") return { kind: "cannot", failure: answered.failure };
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
    : { ok: false, failure: misshapen("此项历史") };
}

/** 比对清单的筛选（`GET /history/compare` 的 `q` / `change` / `kind`，后端筛；counts 照旧整份）。拼查询串在 `api/writes.ts` 的 `compareHistory`。 */
export type CompareFilter = { readonly q: string; readonly change: readonly ("added" | "deleted" | "changed")[]; readonly kinds: readonly HistoryKind[] };
export const NO_COMPARE_FILTER: CompareFilter = { q: "", change: [], kinds: [] };
export const filtering = (filter: CompareFilter): boolean => filter.q.trim() !== "" || filter.change.length > 0 || filter.kinds.length > 0;

// ---------------------------------------------------------------------------
// 话
// ---------------------------------------------------------------------------

/*
  单 copy-pass B 段（作者 11-12「只恢复这一x -> 只恢复当前x」）：从某个版本里只拿回一样叫**只恢复当前项**；~~「这一样的历史」里那颗叫**恢复到此版本**
  （`TAKE_BACK_VERSION`）~~——作者 11-15 批的单子 order-history-settings-pages：历史页单项那一半每张卡片上是「只恢复当前项」，同一个说法一颗按钮；原来那一栏
  （`ItemHistoryView`）删了。~~只拿回这一样 / 只拿回这一版 / 这一样的历史 / 正在拿回…~~。
*/
export const TAKE_BACK_ITEM = "只恢复当前项";
export const TAKING_BACK = "正在恢复…";
export const ITEM_HISTORY = "此项历史";
/** 比对清单筛过以后一条都没剩。 */
export const COMPARE_FILTERED_EMPTY = "没有符合筛选条件的修改。";

/** 预览抬头那一句：会怎么恢复。 */
export function takeBackActionLine(preview: Pick<TakeBackPreview, "action" | "name">): string {
  switch (preview.action) {
    case "replace":
      return `「${preview.name}」将恢复为此版本中的内容。`;
    case "putBack":
      return `「${preview.name}」已删除，将按此版本中的内容放回原位置。`;
    case "none":
      return `「${preview.name}」与当前内容相同，无需恢复。`;
  }
}

export const NEEDS_HEAD = "恢复它需要一起恢复：";
export const needUnavailable = (need: Pick<TakeBackNeed, "why">): string => `此版本中也没有（${need.why}）`;
/** 恢复成了：「已恢复「X」（连同 2 项）。恢复前的内容已保存为版本「还原前」。」 */
export function takenBackLine(name: string, also: number): string {
  return `已恢复「${name}」${also > 0 ? `（连同 ${also} 项）` : ""}。恢复前的内容已保存为版本「还原前」。`;
}
/** 恢复失败那一句的前缀（后面接 `actionFailedLine` 那一句原因）。后端那几句只放原因（be 1b266ff），前缀一律这里加。 */
export const TAKE_BACK_FAILED = "恢复失败：";
/** 预览就看得出拿不回时那一句的前缀：「无法恢复：{原因}」（同时间线「无法撤回删除：{原因}」）。 */
export const CANNOT_TAKE_BACK_PREFIX = "无法恢复：";

type VersionState = Pick<ItemVersion, "readable" | "presence" | "change">;

/**
 * 「此项历史」只列这一项**有变化**的版本（作者 11-14：「「此项历史」中应该只显示当前条目发生变化的版本，不发生变化的条目直接过滤掉不显示」，单子
 * order-history-tabs-item-filter）。后端（`backend/history_item.py` `item_history`）照旧一次回全部版本、新的在前，筛在这一侧：
 * - **不列**：和上一版本一样（`unchanged`，两边都没有也算）；最早那一份里本来就没有这一项（最后一份、`absent`）。
 * - **照列**：新增 / 修改 / 删除；最早那一份里有它（「最早的版本」，这一项最初的样子）；读不了的那一份，和它上下因此比不了（`change` 为空）的那几行
 *   ——不知道变没变，宁可列。
 * 一行都不剩只有一种情形：这一项不在任何一个历史版本里（刚建、还没保存过版本），那时说 `ITEM_HISTORY_EMPTY`。
 */
export function changedItemVersions<V extends VersionState>(versions: readonly V[]): V[] {
  const earliest = versions.length - 1;
  return versions.filter((version, index) => {
    if (!version.readable) return true;
    if (version.change === "unchanged") return false;
    return !(index === earliest && version.presence === "absent");
  });
}

/** 「此项历史」过滤完一行都不剩（`changedItemVersions`）：这一项不在任何一个历史版本里。 */
export const ITEM_HISTORY_EMPTY = "历史版本中还没有这一项。";

/**
 * 「此项历史」里每一个版本那一行的状态。`earliest`：这是不是最早的那一份（后端新的在前，最后一份）。
 * - ~~先看 `presence === "absent"`~~：删掉这一项的那一份里它自然不在，「此版本删除」那一支永远走不到，删除那一行写成「此版本中没有」（过滤以后
 *   删除那一行要照列、要认得出，单子 order-history-tabs-item-filter）。现在先看 `change`。
 * - ~~`change` 为空一律「最早的版本」~~：读不了的那一份上下两行 `change` 也为空，那两行不是最早的版本。现在只有最早那一份说「最早的版本」，
 *   别的说「无法与上一版本比较」。
 */
export function itemVersionLine(version: VersionState, earliest: boolean): string {
  if (!version.readable) return "此版本无法读取";
  switch (version.change) {
    case "added":
      return "此版本新增";
    case "deleted":
      return "此版本删除";
    case "changed":
      return "此版本修改";
    case "unchanged":
      return "与上一版本相同";
    default:
      if (version.presence === "absent") return "此版本中没有";
      return earliest ? "最早的版本" : "无法与上一版本比较";
  }
}

/** 比对筛选那几颗：全部 / 新增 / 修改 / 删除（单 copy-pass B 段；~~改过 / 删掉~~）。 */
export const CHANGE_FILTERS: readonly { readonly key: "all" | "added" | "changed" | "deleted"; readonly label: string }[] = [
  { key: "all", label: "全部" },
  { key: "added", label: "新增" },
  { key: "changed", label: "修改" },
  { key: "deleted", label: "删除" },
];
