import type { ReplaceCategory, ReplacePreview } from "../bookReplace";
import type { components } from "./schema";
import { request, type Fetched, type WriteFailure } from "./writes";

/**
 * 全书替换后端那三条路（EXP-BATCH11 单 30；be REPLACE IFACE f31aba2，合同 `contracts/book-replace.json`）：
 * - `POST /book-replace/preview` {find, replace, caseSensitive, parts} → 预览（只读）。
 * - `POST /book-replace` 同上 + {revision, excluded, lockedIncluded} → 换（一个写事务，先存「替换前」）；书在预览之后变过 409 `book_changed`。
 * - `POST /book-replace/{replaceId}/undo` → 撤回一步（之后又改过的跳过、列进 `alreadyModified`）；认不得 404 `replace_not_found`、撤过 409 `already_undone`。
 */

export type ReplaceAsk = {
  readonly find: string;
  readonly replace: string;
  readonly caseSensitive: boolean;
  readonly parts: readonly ReplaceCategory[];
};

export type ReplaceDone = Readonly<components["schemas"]["BookReplaceResult"]>;
export type ReplaceUndone = Readonly<components["schemas"]["BookReplaceUndone"]>;

/** 替换的结局：换了；书在预览之后变过（409 `book_changed`，调用方重新预览）；别的失败。 */
export type ReplaceOutcome = { ok: true; done: ReplaceDone } | { ok: false; stale: true } | { ok: false; stale: false; failure: WriteFailure };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const BOOK_CHANGED = "book_changed";

function isPreview(value: unknown): value is ReplacePreview {
  return isObject(value) && typeof value.revision === "number" && Array.isArray(value.rows) && Array.isArray(value.choiceHits) && isObject(value.counts);
}

function isDone(value: unknown): value is ReplaceDone {
  return isObject(value) && typeof value.revision === "number" && typeof value.replaceId === "string" && isObject(value.counts);
}

function isUndone(value: unknown): value is ReplaceUndone {
  return isObject(value) && typeof value.revision === "number" && typeof value.restored === "number" && Array.isArray(value.alreadyModified);
}

const misshapen = (what: string): WriteFailure => ({ kind: "invalid_response", detail: `${what}的响应形状不对。` });

export async function previewReplace(ask: ReplaceAsk): Promise<Fetched<ReplacePreview>> {
  const answered = await request("/book-replace/preview", "POST", ask);
  if (!answered.ok) return answered;
  return isPreview(answered.payload) ? { ok: true, value: answered.payload } : { ok: false, failure: misshapen("替换预览") };
}

export async function runReplace(
  ask: ReplaceAsk,
  revision: number,
  selection: { readonly excluded: readonly string[]; readonly lockedIncluded: readonly string[] },
): Promise<ReplaceOutcome> {
  const answered = await request("/book-replace", "POST", { ...ask, revision, excluded: selection.excluded, lockedIncluded: selection.lockedIncluded });
  if (answered.ok) return isDone(answered.payload) ? { ok: true, done: answered.payload } : { ok: false, stale: false, failure: misshapen("替换") };
  if (answered.failure.kind === BOOK_CHANGED) return { ok: false, stale: true };
  return { ok: false, stale: false, failure: answered.failure };
}

export async function undoReplace(replaceId: string): Promise<Fetched<ReplaceUndone>> {
  const answered = await request(`/book-replace/${encodeURIComponent(replaceId)}/undo`, "POST");
  if (!answered.ok) return answered;
  return isUndone(answered.payload) ? { ok: true, value: answered.payload } : { ok: false, failure: misshapen("撤回替换") };
}
