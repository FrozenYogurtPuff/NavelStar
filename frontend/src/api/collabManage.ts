import type { components } from "./schema";
import { request, type Fetched, type WriteFailure } from "./writes";

/**
 * 「协作对话管理」（EXP-BATCH15 单 35，作者 11-10 批；盖住 R13）后端那一半的路（be-collabmanage 0bd2506，合同 `contracts/collab-manage.json`）。
 *
 * 删对话不再真删：协作栏上那颗「删除」把一轮 / 一整条挪进「已删除」（`DELETE` 那两条路由，回包不变）；这里能看全部对话（显示中 / 已归档 / 已删除）、
 * 撤回删除、归档 / 取消归档。**没有「彻底删除」**（作者 11-10 去掉的），也不过期。
 */

export type ThreadStatus = ManagedThreadSummary["status"];
export type ManagedThreadSummary = Readonly<components["schemas"]["ManagedThreadSummary"]>;
export type ManagedThread = Readonly<components["schemas"]["ManagedThread"]>;
export type ManagedRound = Readonly<components["schemas"]["ManagedRound"]>;
export type UndoCheck = Readonly<components["schemas"]["UndoCheck"]>;

const STATUSES: readonly ThreadStatus[] = ["shown", "archived", "deleted"];
const id = encodeURIComponent;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isSummary(value: unknown): value is ManagedThreadSummary {
  return (
    isObject(value) &&
    typeof value.threadId === "string" &&
    STATUSES.includes(value.status as ThreadStatus) &&
    typeof value.updatedAt === "string" &&
    typeof value.roundCount === "number" &&
    typeof value.deletedRoundCount === "number" &&
    (value.firstMessage === null || typeof value.firstMessage === "string") &&
    // 单 37（be-lastmsg 0abac3e）：最新一轮没单删的作者原话，截 200 字；一轮都没有是 null。必有（合同 `contracts/collab-manage.json`）。
    (value.lastMessage === null || typeof value.lastMessage === "string")
  );
}

function isRound(value: unknown): value is ManagedRound {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.userMessage === "string" &&
    typeof value.assistantText === "string" &&
    typeof value.deleted === "boolean"
  );
}

function isThread(value: unknown): value is ManagedThread {
  return (
    isObject(value) &&
    typeof value.threadId === "string" &&
    STATUSES.includes(value.status as ThreadStatus) &&
    Array.isArray(value.rounds) &&
    value.rounds.every(isRound)
  );
}

function isUndoCheck(value: unknown): value is UndoCheck {
  return (
    isObject(value) &&
    (value.canUndo === null || typeof value.canUndo === "boolean") &&
    (value.plain === null || typeof value.plain === "string") &&
    (value.why === null || typeof value.why === "string")
  );
}

function shaped<T>(answered: Awaited<ReturnType<typeof request>>, guard: (value: unknown) => value is T, what: string): Fetched<T> {
  if (!answered.ok) return answered;
  if (!guard(answered.payload)) return { ok: false, failure: { kind: "invalid_response", detail: `${what}的响应形状不对。` } };
  return { ok: true, value: answered.payload };
}

/** 这本书的全部协作对话（最近说过的在前）。`status` 不给是全部；`q` 按第一句搜（含已删除那一轮），不分大小写。 */
export async function fetchManagedThreads(filter: { status?: ThreadStatus | null; q?: string } = {}): Promise<Fetched<ManagedThreadSummary[]>> {
  const query = new URLSearchParams();
  if (filter.status !== undefined && filter.status !== null) query.set("status", filter.status);
  if (filter.q !== undefined && filter.q.trim() !== "") query.set("q", filter.q.trim());
  const suffix = query.toString() === "" ? "" : `?${query.toString()}`;
  return shaped(
    await request(`/agent/manage/threads${suffix}`, "GET"),
    (value): value is ManagedThreadSummary[] => Array.isArray(value) && value.every(isSummary),
    "协作对话列表",
  );
}

/** 一条对话的全部轮次（删掉的那几轮也在，`deleted` 标着）。什么状态都能读。 */
export async function fetchManagedThread(threadId: string): Promise<Fetched<ManagedThread>> {
  return shaped(await request(`/agent/manage/threads/${id(threadId)}`, "GET"), isThread, "协作对话");
}

/** 换一条对话的状态 / 撤回删除一轮，回的结局。`refused`：后端说现在不是要求的那一种（409 `wrong_status`），什么都没改，`detail` 是给作者的那一句。 */
export type ManageMove = { ok: true; thread: ManagedThreadSummary } | { ok: false; failure: WriteFailure };

async function move(path: string): Promise<ManageMove> {
  const answered = await request(path, "POST");
  if (!answered.ok) return answered;
  return isSummary(answered.payload)
    ? { ok: true, thread: answered.payload }
    : { ok: false, failure: { kind: "invalid_response", detail: "换完的那一条对话形状不对。" } };
}

/** 归档（显示中 → 已归档）、取消归档、恢复（已删除 → 显示中；单删过的那几轮照旧是已删除）。 */
export function moveThread(threadId: string, to: "archive" | "unarchive" | "restore"): Promise<ManageMove> {
  return move(`/agent/manage/threads/${id(threadId)}/${to}`);
}

/** 撤回删除一轮：回到原来的位置，下一轮又发给模型；这条对话整条已删除的话一起回到显示中。 */
export function restoreRound(threadId: string, roundId: string): Promise<ManageMove> {
  return move(`/agent/manage/threads/${id(threadId)}/rounds/${id(roundId)}/restore`);
}

/**
 * 这一条已采纳的提议现在撤不撤得回（`GET /change-items/{id}/undo-check`，只问不写，同真点「撤回」那一份判法）。读不回来是 `null`——调用方照卡上原来那一路。
 * `canUndo: null` 是这一类不归后端撤（`not_on_backend`），也照卡上原来那一路。
 */
export async function fetchUndoCheck(itemId: string): Promise<UndoCheck | null> {
  const answered = await request(`/change-items/${id(itemId)}/undo-check`, "GET");
  return answered.ok && isUndoCheck(answered.payload) ? answered.payload : null;
}

export type McpRefusedCall = Readonly<components["schemas"]["McpRefusedCall"]>;

function isRefusedCall(value: unknown): value is McpRefusedCall {
  return (
    isObject(value) &&
    typeof value.at === "string" &&
    typeof value.toolName === "string" &&
    typeof value.why === "string" &&
    isObject(value.arguments) &&
    (value.clientName === undefined || value.clientName === null || typeof value.clientName === "string")
  );
}

/**
 * 外面的 AI 工具没先开一轮就调别的工具、或者带了认不得的轮次的那本账（`GET /agent/mcp-refused`，MCP 第一步 1b）：没有对话可挂，「协作对话管理」里单列
 * 给作者看它试过什么、被退回的那一句。新的在前，最多 50 条；书里还没有协作库是空的。
 */
export async function fetchRefusedCalls(): Promise<Fetched<McpRefusedCall[]>> {
  return shaped(
    await request("/agent/mcp-refused", "GET"),
    (value): value is McpRefusedCall[] => Array.isArray(value) && value.every(isRefusedCall),
    "外部 AI 工具被退回的调用",
  );
}
