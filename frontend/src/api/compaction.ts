import type { components } from "./schema";
import { request, type Fetched, type WriteFailure } from "./writes";

/**
 * 长对话第二步（EXP-BATCH13 单 33 ④ 提示、⑤ 压缩；合同 `contracts/long-chat-2.json`）后端那一半的路：这条对话多长、三条线、压缩的状态；
 * 开压、撤回压缩、看摘要。后端压、存、换上摘要（`messages_json` 一个字不动，屏幕上照旧显示全部轮次）；这一侧只画提示条、分隔线、摘要，按两颗按钮。
 */

export type ThreadLength = Readonly<components["schemas"]["ThreadLength"]>;
export type CompactionState = ThreadLength["compaction"];
export type ActiveSummary = NonNullable<CompactionState["active"]>;
export type CompactionAttempt = NonNullable<CompactionState["last"]>;
export type ThreadSummaryView = Readonly<components["schemas"]["ThreadSummaryView"]>;

const id = encodeURIComponent;
const base = (threadId: string) => `/agent/threads/${id(threadId)}`;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isNullableNumber = (value: unknown): boolean => value === null || isNumber(value);

const REASONS: readonly string[] = ["auto", "manual", "too_long"];
const OUTCOMES: readonly string[] = ["replaced", "nothing", "not_shorter", "mismatch", "failed", "interrupted"];

function isActive(value: unknown): value is ActiveSummary {
  return (
    isObject(value) &&
    typeof value.summaryId === "string" &&
    isNumber(value.firstRound) &&
    isNumber(value.lastRound) &&
    typeof value.lastRoundId === "string" &&
    REASONS.includes(value.reason as string) &&
    (value.model === null || typeof value.model === "string") &&
    isNullableNumber(value.inputTokens) &&
    isNullableNumber(value.outputTokens) &&
    isNullableNumber(value.cacheReadTokens)
  );
}

function isAttempt(value: unknown): value is CompactionAttempt {
  return (
    isObject(value) &&
    OUTCOMES.includes(value.outcome as string) &&
    REASONS.includes(value.reason as string) &&
    (value.detail === null || typeof value.detail === "string") &&
    typeof value.at === "string"
  );
}

function isLength(value: unknown): value is ThreadLength {
  if (!isObject(value) || !isNumber(value.tokens) || !isNumber(value.limit)) return false;
  // COMPACTFIX 那几格（be 8796875）：少一格就是「响应形状不对」，不拿缺省值补——补出来的 `suggestCompress: false` 会悄悄把提示条关掉。
  if (![value.requestTokens, value.fixedTokens, value.historySpace, value.compressibleRounds].every(isNumber)) return false;
  if (typeof value.suggestCompress !== "boolean" || !(value.tightWindow === null || isTightWindow(value.tightWindow))) return false;
  const lines = value.lines;
  const compaction = value.compaction;
  return (
    isObject(lines) &&
    isNumber(lines.prompt) &&
    isNumber(lines.auto) &&
    isNumber(lines.control) &&
    isObject(compaction) &&
    typeof compaction.running === "boolean" &&
    (compaction.active === null || isActive(compaction.active)) &&
    (compaction.last === null || isAttempt(compaction.last))
  );
}

function isSummary(value: unknown): value is ThreadSummaryView {
  return isActive(value) && typeof (value as Record<string, unknown>).programBlock === "string" && typeof (value as Record<string, unknown>).aiBlock === "string";
}

function shaped<T>(answered: Awaited<ReturnType<typeof request>>, guard: (value: unknown) => value is T, what: string): Fetched<T> {
  if (!answered.ok) return answered;
  if (!guard(answered.payload)) return { ok: false, failure: { kind: "invalid_response", detail: `${what}的响应形状不对。` } };
  return { ok: true, value: answered.payload };
}

/**
 * 压缩只按「能压的那几轮」判断（作者 11-14「只计算可压缩的轮次内容，固定使用的token不要算在压缩的判断里」，单子 order-compaction-fix；be 8796875，合同
 * `contracts/long-chat-2.json` 的 `length.compactionFix`）：`tokens` 现在只量能压的那几轮（上次摘要之后重发的历史），整份请求挪到 `requestTokens`（只给看）；
 * 多回 `fixedTokens`、`historySpace`、`compressibleRounds`、`suggestCompress`、`tightWindow`。
 * - 「这条对话已经很长了」那一条**照 `suggestCompress`**（后端一处判，`compactionStore.ts` 的 `shouldHintCompaction`），这一侧不再拼条件。
 * - `tightWindow`：固定那一截快把窗口占满了（留给对话的空间不到窗口的两成）——不提示压缩，改说一句窗口太小（`CompactionBits.tsx`）。
 */
export type TightWindow = NonNullable<ThreadLength["tightWindow"]>;

const LIMIT_SOURCES: readonly string[] = ["setting", "table", "default", "learned"];

function isTightWindow(value: unknown): value is TightWindow {
  return isObject(value) && isNumber(value.limit) && isNumber(value.fixed) && LIMIT_SOURCES.includes(value.limitSource as string);
}

/** 这条对话现在多长、三条线、压缩的状态（`GET …/length`）。还没说过话的新对话后端回 404，调用方当「不知道」。 */
export async function fetchThreadLength(threadId: string): Promise<Fetched<ThreadLength>> {
  return shaped(await request(`${base(threadId)}/length`, "GET"), isLength, "对话长度");
}

/** 开压（后台，`POST …/compress`）：回包不等它压完，压完没压完看 `fetchThreadLength` 的 `compaction`。正在回答 409 `round_running`。 */
export async function startCompress(threadId: string): Promise<{ ok: true } | { ok: false; failure: WriteFailure }> {
  const answered = await request(`${base(threadId)}/compress`, "POST");
  if (!answered.ok) return answered;
  const status = isObject(answered.payload) ? answered.payload.status : null;
  return status === "started" || status === "running"
    ? { ok: true }
    : { ok: false, failure: { kind: "invalid_response", detail: "压缩的响应形状不对。" } };
}

/** 撤回压缩（`POST …/compress/undo`）：下一轮又整段发。现在没有压缩 409 `not_compressed`。 */
export async function undoCompress(threadId: string): Promise<{ ok: true } | { ok: false; failure: WriteFailure }> {
  const answered = await request(`${base(threadId)}/compress/undo`, "POST");
  if (!answered.ok) return answered;
  return isObject(answered.payload) && answered.payload.undone === true
    ? { ok: true }
    : { ok: false, failure: { kind: "invalid_response", detail: "撤回压缩的响应形状不对。" } };
}

/** 查看摘要（只读，`GET …/summary`）：程序写的一块、AI 归纳的一块。现在没有压缩 404。 */
export async function fetchThreadSummary(threadId: string): Promise<Fetched<ThreadSummaryView>> {
  return shaped(await request(`${base(threadId)}/summary`, "GET"), isSummary, "压缩摘要");
}
