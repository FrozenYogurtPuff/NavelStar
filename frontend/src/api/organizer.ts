import type { components } from "./schema";
import { request, type WriteFailure } from "./writes";

/**
 * 索引（后端代码里叫 organizer）的进度、暂停 / 继续 / 全部重建，和索引层的只读翻看（作者 10-26：「整理出来的内容用户能翻看，但是目前仅只读即可，
 * 也要显示进度」「整理模型改名叫索引模型」「整理层改名叫索引层」）。接口是 be 1a 的五条 `/organizer/*`；选索引模型那一条是设置，在 `settings.ts`。
 *
 * ~~和 `searchIndex.ts`（向量索引）分开~~：向量索引第 2f 步删了（作者 10-26 定删掉嵌入模型）。
 *
 * 这一层的规矩：**数和状态是后端的结论，照抄**——「已索引 N / M 章」那一句（`progress`）原样上屏，各状态的章数不在这一侧
 * 从章列表里再数一遍；形状不对就具名拒绝，不凑一份出来（凑出来的「0 章待索引」在屏幕上就是「全做完了」）。
 *
 * 类型直接用生成的 `schema.ts`：后端改一个格子的名字，读它的那几处当场 typecheck 红。生成的类型只管编译期，回包真长什么样还是下面的解析器说了算。
 */

export type OrganizerStatus = components["schemas"]["OrganizerStatus"];
export type OrganizerChapter = components["schemas"]["OrganizerChapter"];
export type OrganizerChapters = components["schemas"]["OrganizerChapters"];
/** 每章的状态：`done` 已索引 / `stale` 过期（改过了，给的是改之前那一版）/ `pending` 待索引 / `failed` 失败（同一份正文错满三次）/ `empty` 空章（没有正文，不算进 M）。 */
export type OrganizerChapterState = OrganizerChapter["state"];
export type OrganizerNameKind = components["schemas"]["OrganizerName"]["kind"];

export const ORGANIZER_STATES: readonly OrganizerChapterState[] = ["done", "stale", "pending", "failed", "empty"];
/** 出场名字的四组，按这个先后画（后端 `NAME_KINDS`；认不出的种类后端存之前已经算成「其他」）。 */
export const ORGANIZER_NAME_KINDS: readonly OrganizerNameKind[] = ["人物", "地点", "物品", "其他"];

export type OrganizerStatusLoad = { ok: true; status: OrganizerStatus } | { ok: false; failure: WriteFailure };
export type OrganizerChaptersLoad = { ok: true; page: OrganizerChapters } | { ok: false; failure: WriteFailure };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 章数、字数、段号：非负整数。 */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** 段号、章号：从 1 起。 */
function isOrdinal(value: unknown): value is number {
  return isCount(value) && value >= 1;
}

/**
 * 「可以是 `null`」的格子：**键必须在**。缺了不猜成 `null`——`current` 缺了猜成 `null` 是替后端说「现在没在索引」，`lastError` 缺了猜成 `null` 是
 * 替后端说「没出过错」。后端每一格都回（`organizer_status` / `_chapter_view` 是一个字面量），缺一个就是回包坏了。
 */
function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseModelStatus(value: unknown): OrganizerStatus["modelStatus"] | null {
  const held = record(value);
  if (held === null || typeof held.usable !== "boolean" || !nullableString(held.reason)) return null;
  return { usable: held.usable, reason: held.reason };
}

function parseBlocked(value: unknown): OrganizerStatus["blocked"] | undefined {
  if (value === null) return null;
  const held = record(value);
  if (held === null || typeof held.code !== "string" || typeof held.message !== "string") return undefined;
  return { code: held.code, message: held.message };
}

function parseCurrent(value: unknown): OrganizerStatus["current"] | undefined {
  if (value === null) return null;
  const held = record(value);
  if (held === null || typeof held.chapterId !== "string" || typeof held.title !== "string" || !isOrdinal(held.index)) return undefined;
  return { chapterId: held.chapterId, title: held.title, index: held.index };
}

function parseLastError(value: unknown): OrganizerStatus["lastError"] | undefined {
  if (value === null) return null;
  const held = record(value);
  if (held === null) return undefined;
  if (typeof held.chapterId !== "string" || typeof held.title !== "string") return undefined;
  if (typeof held.code !== "string" || typeof held.message !== "string" || typeof held.detail !== "string") return undefined;
  if (!nullableString(held.at)) return undefined;
  return { chapterId: held.chapterId, title: held.title, code: held.code, message: held.message, detail: held.detail, at: held.at };
}

/** 账说到的一章（第 2b 步）：书序第几章、章 id、章名。`null` 的那几格由调用方先放行。 */
function parseLedgerChapter(value: unknown): { chapterNumber: number; chapterId: string; title: string } | null {
  const held = record(value);
  if (held === null || !isOrdinal(held.chapterNumber) || typeof held.chapterId !== "string" || typeof held.title !== "string") return null;
  return { chapterNumber: held.chapterNumber, chapterId: held.chapterId, title: held.title };
}

const LEDGER_STOP_REASONS = ["index_not_ready", "not_recorded", "changed", "failed"] as const;

/**
 * `threads` 那一格（第 2b 步，be：`backend/open_threads.py` 的 `status_block`）：账记到第几章、停在哪一章和为什么、开着 / 回收了几件、
 * 上一回记账出的错。「账记到第 N 章」那一句（`progress`）是后端拼的，原样上屏。畸形 → `undefined`。
 */
function parseThreadsStatus(value: unknown): OrganizerStatus["threads"] | undefined {
  const held = record(value);
  if (held === null || !isCount(held.open) || !isCount(held.resolved)) return undefined;
  if (typeof held.progress !== "string" || held.progress === "") return undefined;
  const through = held.through === null ? null : parseLedgerChapter(held.through);
  if (through === null && held.through !== null) return undefined;
  let stoppedAt: OrganizerStatus["threads"]["stoppedAt"] = null;
  if (held.stoppedAt !== null) {
    const chapter = parseLedgerChapter(held.stoppedAt);
    const reason = LEDGER_STOP_REASONS.find((one) => one === record(held.stoppedAt)?.reason);
    if (chapter === null || reason === undefined) return undefined;
    stoppedAt = { ...chapter, reason };
  }
  let lastError: OrganizerStatus["threads"]["lastError"] = null;
  if (held.lastError !== null) {
    const error = record(held.lastError);
    if (
      error === null ||
      typeof error.code !== "string" ||
      typeof error.message !== "string" ||
      typeof error.detail !== "string" ||
      !nullableString(error.at) ||
      !isCount(error.attempts)
    ) {
      return undefined;
    }
    lastError = { code: error.code, message: error.message, detail: error.detail, at: error.at, attempts: error.attempts };
  }
  return { through, stoppedAt, open: held.open, resolved: held.resolved, progress: held.progress, lastError };
}

/** `map` 那一格（第 2b 步，be：`backend/book_map.py` 的 `status_block`）：段数按已做 / 过期 / 还没做、共几段，「地图做了 d / t 段」原样上屏。 */
function parseMapStatus(value: unknown): OrganizerStatus["map"] | undefined {
  const held = record(value);
  if (held === null || !isCount(held.done) || !isCount(held.stale) || !isCount(held.pending) || !isCount(held.total)) return undefined;
  if (typeof held.progress !== "string" || held.progress === "") return undefined;
  return { done: held.done, stale: held.stale, pending: held.pending, total: held.total, progress: held.progress };
}

/**
 * `GET /organizer/status`（和三条动作的回包）。**十八个键一个都不许缺**，畸形就整份拒绝。第 2b 步（be）又加了 `threads`、`map` 两格，同样不许缺。
 *
 * 最要紧的是那几个数：凑成 0 的话，「待索引 0 章、失败 0 章」在屏幕上就是「全做完了」，而后端其实没说；`progress` 那一句是后端拼的
 * （「已索引 N / M 章」，M 不算空章），这一侧不拿 `done` 和 `chapters` 自己再拼一句——两种拼法一旦各自漂，同一屏上就是两个数。
 */
export function parseOrganizerStatus(payload: unknown): OrganizerStatus | null {
  const held = record(payload);
  if (held === null) return null;
  if (typeof held.modelConfigured !== "boolean" || typeof held.paused !== "boolean" || typeof held.running !== "boolean") return null;
  const modelStatus = parseModelStatus(held.modelStatus);
  if (modelStatus === null) return null;
  const blocked = parseBlocked(held.blocked);
  if (blocked === undefined) return null;
  if (held.retryInSeconds !== null && !isCount(held.retryInSeconds)) return null;
  if (!nullableString(held.reason)) return null;
  const counts = [held.chapters, held.done, held.stale, held.pending, held.failed, held.empty, held.pendingChars];
  if (!counts.every(isCount)) return null;
  if (typeof held.progress !== "string" || held.progress === "") return null;
  const current = parseCurrent(held.current);
  if (current === undefined) return null;
  const lastError = parseLastError(held.lastError);
  if (lastError === undefined) return null;
  const threads = parseThreadsStatus(held.threads);
  if (threads === undefined) return null;
  const map = parseMapStatus(held.map);
  if (map === undefined) return null;
  return {
    modelConfigured: held.modelConfigured,
    modelStatus,
    paused: held.paused,
    running: held.running,
    blocked,
    retryInSeconds: held.retryInSeconds as number | null,
    reason: held.reason,
    chapters: held.chapters as number,
    done: held.done as number,
    stale: held.stale as number,
    pending: held.pending as number,
    failed: held.failed as number,
    empty: held.empty as number,
    progress: held.progress,
    current,
    pendingChars: held.pendingChars as number,
    lastError,
    threads,
    map,
  };
}

function parseKeyEvent(value: unknown): OrganizerChapter["keyEvents"][number] | null {
  const held = record(value);
  if (held === null || !isOrdinal(held.fromParagraph) || !isOrdinal(held.toParagraph) || typeof held.text !== "string") return null;
  return { fromParagraph: held.fromParagraph, toParagraph: held.toParagraph, text: held.text };
}

function parseName(value: unknown): OrganizerChapter["names"][number] | null {
  const held = record(value);
  if (held === null || typeof held.name !== "string") return null;
  const kind = ORGANIZER_NAME_KINDS.find((one) => one === held.kind);
  return kind === undefined ? null : { name: held.name, kind };
}

function parseThread(value: unknown): OrganizerChapter["opened"][number] | null {
  const held = record(value);
  if (held === null || typeof held.text !== "string" || !isOrdinal(held.paragraph)) return null;
  return { text: held.text, paragraph: held.paragraph };
}

/** 一个数组里每一项都得认得出：挑认得的、扔掉别的，屏幕上就是「这一章少了一条关键事件」，而没有任何地方说过它少了。 */
function every<T>(value: unknown, parse: (one: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const one of value) {
    const parsed = parse(one);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseChapterError(value: unknown): OrganizerChapter["error"] | undefined {
  if (value === null) return null;
  const held = record(value);
  if (held === null) return undefined;
  if (typeof held.code !== "string" || typeof held.message !== "string" || typeof held.detail !== "string") return undefined;
  if (!nullableString(held.at) || !isCount(held.attempts)) return undefined;
  return { code: held.code, message: held.message, detail: held.detail, at: held.at, attempts: held.attempts };
}

function parseChapter(value: unknown): OrganizerChapter | null {
  const held = record(value);
  if (held === null) return null;
  if (!isOrdinal(held.index) || typeof held.chapterId !== "string" || held.chapterId === "" || typeof held.title !== "string") return null;
  const state = ORGANIZER_STATES.find((one) => one === held.state);
  if (state === undefined || typeof held.working !== "boolean") return null;
  if (held.paragraphCount !== null && !isCount(held.paragraphCount)) return null;
  if (!nullableString(held.summary) || !nullableString(held.model) || !nullableString(held.builtAt)) return null;
  const keyEvents = every(held.keyEvents, parseKeyEvent);
  const names = every(held.names, parseName);
  const opened = every(held.opened, parseThread);
  const resolved = every(held.resolved, parseThread);
  if (keyEvents === null || names === null || opened === null || resolved === null) return null;
  const error = parseChapterError(held.error);
  if (error === undefined) return null;
  return {
    index: held.index,
    chapterId: held.chapterId,
    title: held.title,
    state,
    working: held.working,
    paragraphCount: held.paragraphCount as number | null,
    summary: held.summary,
    keyEvents,
    names,
    opened,
    resolved,
    model: held.model,
    builtAt: held.builtAt,
    error,
  };
}

/** `GET /organizer/chapters?from=&to=`：第 `first` 到第 `last` 章（1 起、含两头），`total` 是全书章数（含空章）。 */
export function parseOrganizerChapters(payload: unknown): OrganizerChapters | null {
  const held = record(payload);
  if (held === null || !isCount(held.total) || !isOrdinal(held.first) || !isCount(held.last)) return null;
  const chapters = every(held.chapters, parseChapter);
  return chapters === null ? null : { total: held.total, first: held.first, last: held.last, chapters };
}

function statusOf(answered: Awaited<ReturnType<typeof request>>, route: string): OrganizerStatusLoad {
  if (!answered.ok) return answered;
  const status = parseOrganizerStatus(answered.payload);
  return status === null
    ? { ok: false, failure: { kind: "invalid_response", detail: `${route} 的响应不是索引进度的形状。` } }
    : { ok: true, status };
}

/**
 * 读进度。`?package=` 不传，同 `/search/index`、`/settings/model`：开着的是哪本书由切包那一条请求说了算，另一头由代次兜着
 * （`client.ts` 的 `PACKAGE_GENERATION_HEADER`）。
 */
export async function fetchOrganizerStatus(): Promise<OrganizerStatusLoad> {
  return statusOf(await request("/organizer/status", "GET"), "GET /organizer/status");
}

/** 暂停这本书的索引（按书记在 `derived/organizer.sqlite3`，换一个索引器、重开程序都还是暂停着）。回的是暂停之后的进度。 */
export async function pauseOrganizer(): Promise<OrganizerStatusLoad> {
  return statusOf(await request("/organizer/pause", "POST"), "POST /organizer/pause");
}

/** 继续：暂停那一格关掉，出错停下的（密钥被拒、连着两章错满）也接着来。 */
export async function resumeOrganizer(): Promise<OrganizerStatusLoad> {
  return statusOf(await request("/organizer/resume", "POST"), "POST /organizer/resume");
}

/** 全部重建：清掉这本书已有的索引（连同出过的错），从头整本再索引一遍——**会重新花一遍额度**，界面上先确认（`IndexSection`）。 */
export async function rebuildOrganizer(): Promise<OrganizerStatusLoad> {
  return statusOf(await request("/organizer/rebuild", "POST"), "POST /organizer/rebuild");
}

/** 后端一次最多给这么多章（`organizer.CHAPTER_PAGE_LIMIT`）；翻看那一页一次要的不超过它。 */
export const ORGANIZER_CHAPTER_PAGE_LIMIT = 100;

/** 第 `from` 到第 `to` 章（1 起、含两头）的索引结果和状态。只读。 */
export async function fetchOrganizerChapters(from: number, to: number): Promise<OrganizerChaptersLoad> {
  const answered = await request(`/organizer/chapters?from=${from}&to=${to}`, "GET");
  if (!answered.ok) return answered;
  const page = parseOrganizerChapters(answered.payload);
  return page === null
    ? { ok: false, failure: { kind: "invalid_response", detail: "GET /organizer/chapters 的响应不是索引层的形状。" } }
    : { ok: true, page };
}
