import type { components } from "./schema";
import { request, type Fetched } from "./writes";

/**
 * 调试页（单子 order-debug-mode 第 2 节，作者 11-15）后端那一半的三条读路（be-debug 8b01c97，`backend/debug_view.py`）：这本书的全部对话 + 技术信息、一条对话的全部轮次、
 * 一轮发给 AI 的全部内容（七块，**分段在后端做好，前端只画**）。回包里不带任何密钥：后端存之前换一次、回之前整份再换一次（「〔密钥已隐去〕」）。
 *
 * 形状只核前端要靠它画的那几格（同 `collabManage.ts`）：七块里面的细节照生成的类型画，缺了的格子画成「—」，不整页报错。
 */

export type DebugThreads = Readonly<components["schemas"]["DebugThreads"]>;
export type DebugInfo = Readonly<components["schemas"]["DebugInfo"]>;
export type DebugThreadSummary = Readonly<components["schemas"]["ManagedThreadSummary"]>;
export type DebugRounds = Readonly<components["schemas"]["DebugRounds"]>;
export type DebugRoundRow = Readonly<components["schemas"]["DebugRoundRow"]>;
export type DebugRound = Readonly<components["schemas"]["DebugRound"]>;
export type DebugOverview = DebugRound["overview"];
export type DebugSystemPrompt = NonNullable<DebugRound["systemPrompt"]>;
export type DebugTool = Readonly<components["schemas"]["DebugTool"]>;
export type DebugContext = DebugRound["context"];
export type DebugNamedBlock = Readonly<components["schemas"]["DebugNamedBlock"]>;
export type DebugHistory = NonNullable<DebugRound["history"]>;
export type DebugHistoryRound = Readonly<components["schemas"]["DebugHistoryRound"]>;
export type DebugMessage = Readonly<components["schemas"]["DebugMessage"]>;
export type DebugPart = Readonly<components["schemas"]["DebugPart"]>;
export type DebugSized = Readonly<components["schemas"]["DebugSized"]>;
export type DebugSummary = Readonly<components["schemas"]["DebugSummary"]>;
export type DebugThisRound = DebugRound["thisRound"];
export type DebugSegment = Readonly<components["schemas"]["AgentSegment"]>;
export type DebugProposal = Readonly<components["schemas"]["DebugProposal"]>;
export type DebugRecorded = DebugRound["recorded"];

const RECORDED: readonly DebugRecorded[] = ["recorded", "before", "not_sent", "unrecorded"];
const id = encodeURIComponent;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function isInfo(value: unknown): value is DebugInfo {
  return (
    isObject(value) &&
    typeof value.version === "string" &&
    typeof value.book === "string" &&
    isCount(value.threadCount) &&
    isCount(value.roundCount) &&
    isCount(value.recordedRoundCount)
  );
}

function isThreadSummary(value: unknown): value is DebugThreadSummary {
  return (
    isObject(value) &&
    typeof value.threadId === "string" &&
    typeof value.status === "string" &&
    isCount(value.roundCount) &&
    (value.firstMessage === null || typeof value.firstMessage === "string")
  );
}

function isThreads(value: unknown): value is DebugThreads {
  return isObject(value) && isInfo(value.info) && Array.isArray(value.threads) && value.threads.every(isThreadSummary);
}

function isRoundRow(value: unknown): value is DebugRoundRow {
  return (
    isObject(value) &&
    typeof value.roundId === "string" &&
    (value.number === null || isCount(value.number)) &&
    typeof value.createdAt === "string" &&
    typeof value.userMessage === "string" &&
    (value.ended === null || value.ended === "stopped" || value.ended === "failed") &&
    typeof value.deleted === "boolean" &&
    typeof value.compressed === "boolean" &&
    RECORDED.includes(value.recorded as DebugRecorded)
  );
}

function isRounds(value: unknown): value is DebugRounds {
  return isObject(value) && typeof value.threadId === "string" && Array.isArray(value.rounds) && value.rounds.every(isRoundRow);
}

function isRound(value: unknown): value is DebugRound {
  return (
    isObject(value) &&
    typeof value.roundId === "string" &&
    typeof value.threadId === "string" &&
    RECORDED.includes(value.recorded as DebugRecorded) &&
    isObject(value.overview) &&
    isObject(value.context) &&
    typeof value.context.text === "string" &&
    Array.isArray(value.context.sections) &&
    Array.isArray(value.context.roundParts) &&
    isObject(value.thisRound) &&
    Array.isArray(value.thisRound.segments) &&
    (value.systemPrompt === null || isObject(value.systemPrompt)) &&
    (value.tools === null || Array.isArray(value.tools)) &&
    (value.history === null || isObject(value.history)) &&
    isObject(value.raw)
  );
}

function shaped<T>(answered: Awaited<ReturnType<typeof request>>, guard: (value: unknown) => value is T, what: string): Fetched<T> {
  if (!answered.ok) return answered;
  if (!guard(answered.payload)) return { ok: false, failure: { kind: "invalid_response", detail: `${what}的响应形状不对。` } };
  return { ok: true, value: answered.payload };
}

/** 这本书的全部对话（显示中、已归档、已删除，最近说过的在前）+ 页面最上面那一行的技术信息。没聊过的书是空的（后端不为它建库）。 */
export async function fetchDebugThreads(): Promise<Fetched<DebugThreads>> {
  return shaped(await request("/agent/debug/threads", "GET"), isThreads, "调试页的对话列表");
}

/** 一条对话的全部轮次（含已删除的），按先后。 */
export async function fetchDebugRounds(threadId: string): Promise<Fetched<DebugRounds>> {
  return shaped(await request(`/agent/debug/rounds?thread=${id(threadId)}`, "GET"), isRounds, "调试页的轮次列表");
}

/** 一轮发给 AI 的全部内容（七块）。 */
export async function fetchDebugRound(roundId: string): Promise<Fetched<DebugRound>> {
  return shaped(await request(`/agent/debug/round?id=${id(roundId)}`, "GET"), isRound, "这一轮的调试内容");
}
