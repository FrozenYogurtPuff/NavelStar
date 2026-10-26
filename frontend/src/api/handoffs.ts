import { API_BASE } from "./client";

/** 这条对话的交接单那几条接口的前缀（同 `agent/transport.ts` 的 `agentThreadUrl`，不为一个前缀把对话那一层整个拉进来）。 */
const threadBase = (threadId: string) => `${API_BASE}/agent/threads/${encodeURIComponent(threadId)}`;

/**
 * 交接单（作者 10-26 再改：「交接过程可以分成两阶段：首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写。这个过程
 * 可以由用户审阅并批准。」；调研 `docs/调研-正文模型与交接-20261026.md` 第十节）。形状照 be 单子「10-26 再改」第 5 条：
 *
 * - `GET /agent/threads/{threadId}/handoffs`：这条对话的全部交接单；
 * - `PATCH …/handoffs/{id}`：作者改，body `{version, handoff: {…全部几格…}}` 整份替换；版本对不上 409，带上现在那一份；
 * - `POST …/handoffs/{id}/discard`：「不要了」。
 *
 * **形状不对就具名拒绝**（同 `api/organizer.ts`）：一份认不出的交接单画成一张空卡，作者会以为 AI 什么都没写，照着空的去批准。
 */

export type HandoffStatus = "pending" | "writing" | "written" | "discarded";
export type HandoffEditor = "ai" | "author";

/** 交接单那几格（`draft_handoff` / `write_prose` 的参数，原样）。`raw` 留着整份：作者改了几格以后整份替换回去，认不出的格子也原样带上。 */
export type HandoffSheet = {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly goal: string;
  readonly viewpoint: string | null;
  readonly characters: readonly string[];
  readonly length: number | null;
  readonly avoid: readonly string[];
  readonly notes: { readonly approach: string; readonly details: readonly string[]; readonly open_questions: readonly string[] };
};

export type Handoff = {
  readonly id: string;
  readonly version: number;
  /** 最后是谁改的：AI（写交接单那一次）还是作者（卡上改的）。 */
  readonly editedBy: HandoffEditor;
  readonly status: HandoffStatus;
  readonly createdRoundId: string | null;
  readonly updatedRoundId: string | null;
  readonly handoff: HandoffSheet;
  /** 写成以后那一条提议（变更清单里那一条的 id）；还没写成是 `null`。 */
  readonly proposalItemId: string | null;
  /** 上一次批准了却没写成（停了、正文模型用不了、位置变了……）那句人话；没有是 `null`。 */
  readonly lastError: { readonly message: string } | null;
};

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const STATUSES: readonly HandoffStatus[] = ["pending", "writing", "written", "discarded"];
const EDITORS: readonly HandoffEditor[] = ["ai", "author"];
const nullableString = (value: unknown): value is string | null => value === null || typeof value === "string";
const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

function parseSheet(value: unknown): HandoffSheet | null {
  if (!isObject(value)) return null;
  const notes = value.notes;
  if (!isObject(notes) || typeof notes.approach !== "string" || !stringList(notes.details) || !stringList(notes.open_questions)) return null;
  if (typeof value.goal !== "string" || typeof value.action !== "string") return null;
  if (value.viewpoint !== undefined && !nullableString(value.viewpoint)) return null;
  const characters = value.characters ?? null;
  const avoid = value.avoid ?? null;
  if (characters !== null && !stringList(characters)) return null;
  if (avoid !== null && !stringList(avoid)) return null;
  const length = value.length ?? null;
  if (length !== null && typeof length !== "number") return null;
  return {
    raw: value,
    goal: value.goal,
    viewpoint: typeof value.viewpoint === "string" ? value.viewpoint : null,
    characters: characters ?? [],
    length,
    avoid: avoid ?? [],
    notes: { approach: notes.approach, details: notes.details, open_questions: notes.open_questions },
  };
}

/** 一张交接单。缺格、格子类型不对、状态 / 谁改的认不出：`null`。 */
export function parseHandoff(value: unknown): Handoff | null {
  if (!isObject(value)) return null;
  if (typeof value.id !== "string" || value.id === "") return null;
  if (typeof value.version !== "number" || !Number.isInteger(value.version)) return null;
  if (!EDITORS.includes(value.editedBy as HandoffEditor) || !STATUSES.includes(value.status as HandoffStatus)) return null;
  if (!nullableString(value.createdRoundId) || !nullableString(value.updatedRoundId) || !nullableString(value.proposalItemId)) return null;
  const lastError = value.lastError;
  if (lastError !== null && !(isObject(lastError) && typeof lastError.message === "string")) return null;
  const handoff = parseSheet(value.handoff);
  if (handoff === null) return null;
  return {
    id: value.id,
    version: value.version,
    editedBy: value.editedBy as HandoffEditor,
    status: value.status as HandoffStatus,
    createdRoundId: value.createdRoundId,
    updatedRoundId: value.updatedRoundId,
    handoff,
    proposalItemId: value.proposalItemId,
    lastError: lastError === null ? null : { message: (lastError as { message: string }).message },
  };
}

/** 一串交接单（`{handoffs: [...]}`）：有一张认不出就整份不认（`null`），不画一份少了几张的。 */
export function parseHandoffList(value: unknown): Handoff[] | null {
  const list = isObject(value) ? value.handoffs : null;
  if (!Array.isArray(list)) return null;
  const parsed = list.map(parseHandoff);
  return parsed.every((one): one is Handoff => one !== null) ? parsed : null;
}

export type HandoffsLoad = { readonly kind: "ok"; readonly handoffs: Handoff[] } | { readonly kind: "failed"; readonly message: string };

/** 读不到时那一句（卡那一处印它）：读回来的形状认不出、连不上、后端出错。 */
export const HANDOFFS_UNREADABLE = "读不到这条对话的交接单。";

/** 后端那一句人话：`message` / `detail`（字符串）；都没有用 `fallback`。 */
function sentenceOf(body: unknown, fallback: string): string {
  if (isObject(body)) {
    if (typeof body.message === "string" && body.message.trim() !== "") return body.message;
    if (typeof body.detail === "string" && body.detail.trim() !== "") return body.detail;
    if (isObject(body.detail) && typeof body.detail.message === "string") return body.detail.message;
  }
  return fallback;
}

/** 这条对话的全部交接单。404（这条对话还一轮都没存下）是一张都没有，不是读不到。 */
export async function fetchHandoffs(threadId: string, baseFetch: typeof fetch = fetch): Promise<HandoffsLoad> {
  try {
    const response = await baseFetch(`${threadBase(threadId)}/handoffs`, { headers: { Accept: "application/json" } });
    if (response.status === 404) return { kind: "ok", handoffs: [] };
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { kind: "failed", message: sentenceOf(body, HANDOFFS_UNREADABLE) };
    const handoffs = parseHandoffList(body);
    return handoffs === null ? { kind: "failed", message: HANDOFFS_UNREADABLE } : { kind: "ok", handoffs };
  } catch {
    return { kind: "failed", message: HANDOFFS_UNREADABLE };
  }
}

export type HandoffSave =
  | { readonly kind: "saved"; readonly handoff: Handoff }
  /** 409：作者照着改的那一版已经不是现在的了（AI 刚改过、或者别处改过）。`current` 是现在那一份（认不出是 `null`）。 */
  | { readonly kind: "conflict"; readonly current: Handoff | null; readonly message: string }
  /** 后端不收（笔记空了、只许改待批准的……），那一句人话原样。 */
  | { readonly kind: "refused"; readonly message: string };

/** 409 回包里现在那一份：`handoff`，或者 FastAPI 把它包在 `detail` 里。 */
function currentOf(body: unknown): Handoff | null {
  if (!isObject(body)) return null;
  return parseHandoff(body.handoff) ?? parseHandoff(body.current) ?? (isObject(body.detail) ? parseHandoff(body.detail.handoff) : null) ?? parseHandoff(body);
}

/**
 * 作者在卡上改了几格（`PATCH`）：照着改的那一版的版本号 + **整份**交接单（认不出的格子原样带回去）。成了回新的那一份（版本加一、`editedBy: "author"`）。
 */
export async function saveHandoff(
  threadId: string,
  handoffId: string,
  version: number,
  handoff: Readonly<Record<string, unknown>>,
  baseFetch: typeof fetch = fetch,
): Promise<HandoffSave> {
  let response: Response;
  try {
    response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ version, handoff }),
    });
  } catch {
    return { kind: "refused", message: "连不上后端，交接单没存上。" };
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 409) return { kind: "conflict", current: currentOf(body), message: sentenceOf(body, "这张交接单刚被改过。") };
  if (!response.ok) return { kind: "refused", message: sentenceOf(body, "交接单没存上。") };
  // 回的是新的那一份本身，或者包在 `{handoff: …}` 里：交接单本身也有一格 `handoff`（那几格），认法是里面那一层有没有 `id`。
  const saved = parseHandoff(isObject(body) && isObject(body.handoff) && "id" in body.handoff ? body.handoff : body);
  return saved === null ? { kind: "refused", message: "存上了，可读回来的那一份认不出。" } : { kind: "saved", handoff: saved };
}

export type HandoffDiscard = { readonly kind: "ok" } | { readonly kind: "failed"; readonly message: string };

/** 「不要了」（`POST …/discard`）：待批准 → 不要了。 */
export async function discardHandoff(threadId: string, handoffId: string, baseFetch: typeof fetch = fetch): Promise<HandoffDiscard> {
  try {
    const response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}/discard`, {
      method: "POST",
      headers: { Accept: "application/json" },
    });
    if (response.ok) return { kind: "ok" };
    return { kind: "failed", message: sentenceOf(await response.json().catch(() => null), "没能把这张交接单收起来。") };
  } catch {
    return { kind: "failed", message: "连不上后端，没能把这张交接单收起来。" };
  }
}

/** 卡上的状态那几个字（单子：待批准 / 在写 / 写好了 / 不要了）。 */
export const HANDOFF_STATUS_LABELS: Readonly<Record<HandoffStatus, string>> = {
  pending: "待批准",
  writing: "在写",
  written: "写好了",
  discarded: "不要了",
};

/** 「第 3 版 · 最后是你改的」。 */
export function handoffVersionLine(handoff: Pick<Handoff, "version" | "editedBy">): string {
  return `第 ${handoff.version} 版 · 最后是${handoff.editedBy === "author" ? "你" : " AI "}改的`;
}

/** 批准那一轮作者气泡里那一句（单子：比如「批准交接单（第 3 版），开始写」）。 */
export function approveHandoffText(version: number): string {
  return `批准交接单（第 ${version} 版），开始写`;
}

/** 全局锁定开着时「批准」点不了，写明为什么（单子 3）。 */
export const APPROVE_BLOCKED_BY_GLOBAL_LOCK = "全局锁定开着，AI 现在只读，不能写正文。关掉全局锁定再批准。";

/** 这一轮还在跑时「批准」点不了：批准是另发一轮，等这一轮说完。 */
export const APPROVE_BLOCKED_BY_RUNNING = "这一轮还没说完，等它说完再批准。";

/** 409 时那一句：作者照着改的那一版已经不是现在的了；作者改的没丢。 */
export function handoffConflictLine(mine: number, current: number | null): string {
  return current === null
    ? `你是照第 ${mine} 版改的，这张交接单刚被改过。你改的还在框里，没丢。`
    : `你是照第 ${mine} 版改的，可它刚被改成了第 ${current} 版（下面是现在那一版）。你改的还在框里，没丢：看一眼，再决定要不要照你的存。`;
}
