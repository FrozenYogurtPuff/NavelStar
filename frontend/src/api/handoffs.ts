import { API_BASE } from "./client";
import type { components } from "./schema";
// 这几笔写请求不经 `api/writes.ts` 的 `attempt`：写请求要的那个头各自带（`writeHeader.ts`，单子 WRITEHEADER）。
import { WRITE_HEADERS } from "./writeHeader";

/** 这条对话的交接单那几条接口的前缀（同 `agent/transport.ts` 的 `agentThreadUrl`，不为一个前缀把对话那一层整个拉进来）。 */
const threadBase = (threadId: string) => `${API_BASE}/agent/threads/${encodeURIComponent(threadId)}`;

/**
 * 交接单（作者 10-26 再改：「交接过程可以分成两阶段：首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写。这个过程
 * 可以由用户审阅并批准。」；调研 `docs/调研-正文模型与交接-20261026.md` 第十节）。形状照 be 单子「10-26 再改」第 5 条：
 *
 * - `GET /agent/threads/{threadId}/handoffs`：这条对话的全部交接单（一个数组；`GET /agent/threads/{threadId}` 顶层也带一份同样的，这一侧只读这一条）；
 * - `PATCH …/handoffs/{id}`：作者改，body `{version, handoff: {…全部几格…}}` 整份替换；版本对不上 409，带上现在那一份；
 * - `POST …/handoffs/{id}/discard`：「舍弃」（~~不要了~~）；
 * - `POST …/handoffs/{id}/restore`：「撤回」，已舍弃 → 待批准（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）；
 * - `POST …/handoffs/{id}/record`：正文模型写好了、还没放进提议列表的那一份照交接单现在的位置「加入提议列表」（~~再记一次~~，作者 10-28 改名；单子
 *   order-be-keep-unrecorded-prose）。
 *
 * **形状不对就具名拒绝**（同 `api/organizer.ts`）：一份认不出的交接单画成一张空卡，作者会以为 AI 什么都没写，照着空的去批准。
 */

/**
 * 一张交接单、交接单那几格：**生成的类型**（`schema.ts` 的 `AgentHandoff` / `HandoffShape`，be 6551b39 按 0d16a07 的后端生成）。~~这一侧照单子里的形状手写一份~~：
 * 后端那一边落地以后换成生成的，键名对不对由编译器管。下面的解析器照它一格一格核过才交出去。
 */
export type Handoff = components["schemas"]["AgentHandoff"];
export type HandoffShape = components["schemas"]["HandoffShape"];
export type HandoffStatus = Handoff["status"];
export type HandoffEditor = Handoff["editedBy"];
/**
 * 谁批的（三个模式，作者 10-26；be 单子「接口形状」：交接单加 `approvedBy: "author" | "continuous" | "auto" | null`，还没写的是 `null`）：作者点的「批准」、
 * 连贯修改起草了就写、全自动模式替作者批。生成的那一格（be `478ca40`）。
 */
export type HandoffApprover = NonNullable<Handoff["approvedBy"]>;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const STATUSES: readonly HandoffStatus[] = ["pending", "writing", "written", "discarded"];
const EDITORS: readonly HandoffEditor[] = ["ai", "author"];
const APPROVERS: readonly HandoffApprover[] = ["author", "continuous", "auto"];
const nullableString = (value: unknown): value is string | null => value === null || typeof value === "string";
const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

const nullableNumber = (value: unknown): value is number | null => value === null || typeof value === "number";

/** 交接单那几格（`HandoffShape`）：一格都不许缺，类型照生成的那一份。 */
function parseSheet(value: unknown): HandoffShape | null {
  if (!isObject(value)) return null;
  const notes = value.notes;
  if (!isObject(notes) || typeof notes.approach !== "string" || !stringList(notes.details) || !stringList(notes.open_questions)) return null;
  if (typeof value.action !== "string" || typeof value.goal !== "string" || typeof value.rationale !== "string") return null;
  for (const key of ["chapter_id", "head", "volume_id", "after_id", "title", "viewpoint"] as const) if (!nullableString(value[key])) return null;
  for (const key of ["after_paragraph", "from_paragraph", "to_paragraph", "length"] as const) if (!nullableNumber(value[key])) return null;
  if (!stringList(value.characters) || !stringList(value.avoid) || !Array.isArray(value.refs)) return null;
  const refsOk = value.refs.every(
    (ref) => isObject(ref) && typeof ref.chapter_id === "string" && typeof ref.paragraph_start === "number" && typeof ref.paragraph_end === "number",
  );
  return refsOk ? (value as unknown as HandoffShape) : null;
}

/** 一张交接单。缺格、格子类型不对、状态 / 谁改的认不出：`null`。 */
export function parseHandoff(value: unknown): Handoff | null {
  if (!isObject(value)) return null;
  if (typeof value.id !== "string" || value.id === "") return null;
  // 哪条对话的（卡自己点「加入提议列表」时照它拼地址）、写好了还没放进提议列表的那一份正文（没有是 `null`）：同别的几格，缺了、类型不对整张不认。
  if (typeof value.threadId !== "string" || value.threadId === "" || !nullableString(value.unrecordedProse)) return null;
  if (typeof value.version !== "number" || !Number.isInteger(value.version)) return null;
  if (!EDITORS.includes(value.editedBy as HandoffEditor) || !STATUSES.includes(value.status as HandoffStatus)) return null;
  if (typeof value.createdRoundId !== "string" || !nullableString(value.updatedRoundId) || !nullableString(value.proposalItemId)) return null;
  const lastError = value.lastError;
  if (lastError !== null && !(isObject(lastError) && typeof lastError.message === "string")) return null;
  if (parseSheet(value.handoff) === null) return null;
  // 谁批的：同上面几格，缺了、认不出都整张不认（画一张说错了谁批的卡，比不画更糟）。还没批是 `null`。
  if (value.approvedBy !== null && !APPROVERS.includes(value.approvedBy as HandoffApprover)) return null;
  return value as unknown as Handoff;
}

/** 这一张谁批的（见 `HandoffApprover`）。还没批：`null`。 */
export function approvedByOf(handoff: Handoff): HandoffApprover | null {
  return handoff.approvedBy;
}

/**
 * 卡上那一句「谁批的」（单子 order-fe-ai-modes 第 6 条）。连贯修改、全自动模式只写模式名（作者 10-27：「不需要解释，直接写模式名即可」）：
 * ~~「连贯修改：没等你批，直接写了」「全自动模式替你批了」~~。作者自己批的照旧一句。
 */
export const APPROVED_BY_LINE: Readonly<Record<HandoffApprover, string>> = {
  author: "你批准的",
  continuous: "连贯修改",
  auto: "全自动模式",
};

/** 一串交接单（`GET …/handoffs` 回的数组）：有一张认不出就整份不认（`null`），不画一份少了几张的。 */
export function parseHandoffList(value: unknown): Handoff[] | null {
  if (!Array.isArray(value)) return null;
  const parsed = value.map(parseHandoff);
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

/** 409 回包里现在那一份（`current`）。 */
function currentOf(body: unknown): Handoff | null {
  return isObject(body) ? parseHandoff(body.current) : null;
}

/**
 * 作者在卡上改了几格（`PATCH`）：照着改的那一版的版本号 + **整份**交接单（`HandoffShape`，没改的格子原样）。成了回新的那一份（版本加一、`editedBy: "author"`）。
 * 409 回 `{error: "handoff_conflict", detail, current}`：`current` 是现在那一份；422（笔记空了、段号对不上……）回 `{error, detail}`，那一句原样。
 */
export async function saveHandoff(
  threadId: string,
  handoffId: string,
  version: number,
  handoff: HandoffShape,
  baseFetch: typeof fetch = fetch,
): Promise<HandoffSave> {
  let response: Response;
  try {
    response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}`, {
      method: "PATCH",
      headers: { ...WRITE_HEADERS, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ version, handoff }),
    });
  } catch {
    return { kind: "refused", message: "连不上后端，交接单没存上。" };
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 409) return { kind: "conflict", current: currentOf(body), message: sentenceOf(body, "这张交接单刚被改过。") };
  if (!response.ok) return { kind: "refused", message: sentenceOf(body, "交接单没存上。") };
  const saved = parseHandoff(body);
  return saved === null ? { kind: "refused", message: "存上了，可读回来的那一份认不出。" } : { kind: "saved", handoff: saved };
}

export type HandoffDiscard = { readonly kind: "ok" } | { readonly kind: "failed"; readonly message: string };

/** 「舍弃」（`POST …/discard`；~~不要了~~，作者 10-28 返修 fix2 改字）：待批准 → 已舍弃。 */
export async function discardHandoff(threadId: string, handoffId: string, baseFetch: typeof fetch = fetch): Promise<HandoffDiscard> {
  try {
    const response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}/discard`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, Accept: "application/json" },
    });
    if (response.ok) return { kind: "ok" };
    return { kind: "failed", message: sentenceOf(await response.json().catch(() => null), "没能把这张交接单收起来。") };
  } catch {
    return { kind: "failed", message: "连不上后端，没能把这张交接单收起来。" };
  }
}

export type HandoffRestore =
  | { readonly kind: "restored"; readonly handoff: Handoff }
  /** 撤不回：它已经不是放弃了的（别处撤回过、本来就是待批准……）那一句原样；`current` 是现在那一份（认不出、连不上是 `null`）。 */
  | { readonly kind: "refused"; readonly message: string; readonly current: Handoff | null };

/**
 * 撤回放弃（`POST …/restore`，作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：已舍弃 → 待批准，版本号不变，写好了没加入提议列表的内容（有的话）
 * 还在。成了回那一份；不是放弃了的 409 `{error: "handoff_conflict", detail, current}`。回包认不出也算没成（同 `recordHandoff`，不画一张认不出的卡）。
 */
export async function restoreHandoff(threadId: string, handoffId: string, baseFetch: typeof fetch = fetch): Promise<HandoffRestore> {
  let response: Response;
  try {
    response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}/restore`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, Accept: "application/json" },
    });
  } catch {
    return { kind: "refused", message: "连不上后端，没撤回。", current: null };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) return { kind: "refused", message: sentenceOf(body, "没撤回。"), current: currentOf(body) };
  const restored = parseHandoff(body);
  return restored === null
    ? { kind: "refused", message: "撤回了，可读回来的那一份认不出。", current: null }
    : { kind: "restored", handoff: restored };
}

export type HandoffApprove =
  | { readonly kind: "approved"; readonly handoff: Handoff }
  /** 没批准：不是待批准了 / 版本对不上（`handoff_conflict`，带现在那一份）、只读锁定 / 写在哪对不上 / 锁着（`handoff_refused`）……那一句原样。 */
  | { readonly kind: "refused"; readonly message: string; readonly current: Handoff | null };

/**
 * 网页上批准**外部对话**里的交接单（MCP 第一步 1b；后台 `POST …/handoffs/{id}/approve`，1a-2 加的）：外面的 AI 工具经 MCP 开的对话，网页这边不能发一轮
 * （只读，作者 11-26 定第 9 条），所以批准不像网页里的对话那样另发一轮（`forwardedProps.approveHandoff`），走这一条。批准了交接单改成在写、后台占着，等外面的
 * 工具来拿写作要求（不再弹框）；30 分钟没来拿回到待批准。不是外部对话、没有这一张 404；冲突 409 带现在那一份。
 */
export async function approveExternalHandoff(threadId: string, handoffId: string, version: number, baseFetch: typeof fetch = fetch): Promise<HandoffApprove> {
  let response: Response;
  try {
    response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}/approve`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ version }),
    });
  } catch {
    return { kind: "refused", message: "连不上后端，没批准。", current: null };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) return { kind: "refused", message: sentenceOf(body, "没批准。"), current: currentOf(body) };
  const approved = parseHandoff(body);
  return approved === null ? { kind: "refused", message: "批准了，可读回来的那一份认不出。", current: null } : { kind: "approved", handoff: approved };
}

export type HandoffRecord =
  | { readonly kind: "recorded"; readonly handoff: Handoff }
  /** 没加进提议列表：位置还不对、只读锁定、它已经不是待批准的了……那一句原样；`current` 是现在那一份（认不出、连不上是 `null`）。 */
  | { readonly kind: "refused"; readonly message: string; readonly current: Handoff | null };

/**
 * 「加入提议列表」（~~再记一次~~，作者 10-28 改名；`POST …/record`，单子 order-be-keep-unrecorded-prose）：正文模型写好了、还没放进提议列表的那一份照交接单
 * **现在**的位置记，不调正文模型。成了回写好了的那一份（挂上那条提议、`unrecordedProse` 清空）；加不进去 422、只读锁定 / 不是待批准 409，都回
 * `{error, detail, current}`。没成时那几句照屏幕上的按钮说（~~没记进去~~，单子 order-handoff-undo-discard B 段第 5 条）。
 */
export async function recordHandoff(threadId: string, handoffId: string, baseFetch: typeof fetch = fetch): Promise<HandoffRecord> {
  let response: Response;
  try {
    response = await baseFetch(`${threadBase(threadId)}/handoffs/${encodeURIComponent(handoffId)}/record`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, Accept: "application/json" },
    });
  } catch {
    return { kind: "refused", message: "连不上后端，没加进提议列表。", current: null };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) return { kind: "refused", message: sentenceOf(body, "没加进提议列表。"), current: currentOf(body) };
  const recorded = parseHandoff(body);
  return recorded === null
    ? { kind: "refused", message: "加进提议列表了，可读回来的那一份认不出。", current: null }
    : { kind: "recorded", handoff: recorded };
}

/**
 * 正文模型写好了、还没放进提议列表（`unrecordedProse` 有）那一块的标题（作者 10-28 返修 fix2：贴了那一块说「这个我没懂」）。为什么没放进去另起一行，那一句是
 * 后端给的（`lastError`，改过交接单以后清掉了就不写）。~~「写好了，但没能加入提议列表：原因」拼成一行~~（`unrecordedLine`）；更早 ~~「正文写好了，没记进清单」~~。
 */
export const UNRECORDED_TITLE = "写好了，还没放进提议列表";

/**
 * 标题、原因下面那一句小字：作者接下来怎么办（单子 order-be-keep-unrecorded-prose-fix1；返修 fix2 改字）。正文里有一行开头带着段号标记（`[N] `，同后端
 * `agent_tools.marked_lines` 那一条规矩）的，照原样再记也是同一道挡，只能复制下来删掉标记。~~别的多半是位置对不上~~：be 合了
 * order-be-writer-auto-resolve（5c53c80）以后，写在哪和书对不上的那一段后端对着现在的书放、照样记成提议，留在卡上的只剩锁着、章没了、只读这几种——
 * 多半是锁着，所以先说解锁（CONTROL 10-28 定的字；~~「可以跟 AI 说放在哪，它改好位置后点「加入提议列表」」~~）。只读时「加入提议列表」本来就灰、
 * 悬停有说明（`RECORD_BLOCKED_BY_GLOBAL_LOCK`），这里不另写。
 */
export function unrecordedHint(prose: string): string {
  return /^\s*\[\d+\] /m.test(prose)
    ? "复制下来删掉开头的标记再用。"
    : "先解开锁，或者跟 AI 说换个地方，再点「加入提议列表」；也可以复制下来自己贴。";
}

/**
 * 有还没放进提议列表的正文时「开始撰写」那一颗（单子 order-be-keep-unrecorded-prose-fix1）：再写一次是让正文模型重写、要花钱，退成浅色（同「修改」），字和悬停说清。
 * ~~批准，重新写~~（作者 10-28 返修 fix2：「批准，开始写 -> 开始撰写」，这一颗跟着改）。
 */
export const APPROVE_REWRITE_LABEL = "重新撰写";
export const APPROVE_REWRITE_TITLE = "交给正文模型重写一遍";

/** 只读锁定时「加入提议列表」（~~再记一次~~，返修 fix1 改字）点不了，悬停那一句（同后端 `RECORD_READONLY` 的意思）。 */
export const RECORD_BLOCKED_BY_GLOBAL_LOCK = "只读锁定中，换到「允许修改」才能加入提议列表";

/**
 * 已舍弃的那一张上「撤回」的悬停（单子 order-handoff-undo-discard B 段）。只读锁定时照样点得了：后端撤回不拦只读（只改这张交接单的状态，不碰作品、不调模型，
 * 同舍弃）。
 */
export const RESTORE_TITLE = "撤回放弃，回到待批准";

/** 卡上的状态那几个字（单子：待批准 / 在写 / 写好了 / 已舍弃；~~不要了~~，作者 10-28 返修 fix2：「·不要了 -> ·已舍弃」）。 */
export const HANDOFF_STATUS_LABELS: Readonly<Record<HandoffStatus, string>> = {
  pending: "待批准",
  writing: "在写",
  written: "写好了",
  discarded: "已舍弃",
};

/**
 * 「第 3 版」。~~「第 3 版 · 最后是你改的」~~：作者 10-27「「最后是 AI 改的」 有什么意义吗？」——拿掉。`editedBy` 后端照旧给，卡上不画。
 */
export function handoffVersionLine(handoff: Pick<Handoff, "version">): string {
  return `第 ${handoff.version} 版`;
}

/** 批准那一轮作者气泡里那一句（单子：比如「批准交接单（第 3 版），开始写」）。 */
export function approveHandoffText(version: number): string {
  return `批准交接单（第 ${version} 版），开始写`;
}

/**
 * 只读锁定时「开始撰写」点不了，写明为什么（单子 order-fe-ai-modes 第 3 条）。~~「全局锁定开着……关掉全局锁定再批准」~~：10-26 起是三个模式里的那一档，
 * 换档在协作栏左下角那个下拉里。~~「……再批准」~~：按钮返修 fix2 改叫「开始撰写」，这一句跟着说按钮上的字。
 */
export const APPROVE_BLOCKED_BY_GLOBAL_LOCK = "只读锁定中，AI 不能写正文。换到「允许修改」再开始撰写。";

/** 这一轮还在跑时「开始撰写」点不了：那是另发一轮，等这一轮说完。 */
export const APPROVE_BLOCKED_BY_RUNNING = "AI 正在回复，回复完成后才能开始撰写。";

/** 409 时那一句：作者照着改的那一版已经不是现在的了；作者改的没丢。 */
export function handoffConflictLine(mine: number, current: number | null): string {
  return current === null
    ? `你是照第 ${mine} 版改的，这张交接单刚被改过。你改的还在框里，没丢。`
    : `你是照第 ${mine} 版改的，可它刚被改成了第 ${current} 版（下面是现在那一版）。你改的还在框里，没丢：看一眼，再决定要不要照你的存。`;
}
