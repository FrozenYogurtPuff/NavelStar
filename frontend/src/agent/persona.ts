/**
 * 协作栏里一轮的人设回复（单子 `orders/order-fe-persona.md`「协作栏里」；合同 `contracts/persona.json` 的 `round` / `event` / `stored`）。
 *
 * 人设只在「回复改写」那一步：这一轮主请求照旧（提议、写正文、存进历史的都是原回复），主请求跑完另发一次改写，屏幕上「回复」那一栏
 * 显示改写后的字；作者能切回原回复看。改写没生成出来、或者改动了原回复里引用的原文，这一轮显示原回复并说一句（后端给的 `message`）。
 *
 * `Round.persona` 没有这一格 / `null` = 这一轮没用人设（关着、开着没选、没有回复文字、主请求出错、旧轮）：画法和现在一模一样，一个字都不多。
 *
 * 两条来路，填同一个形状：
 * - 本次会话里的轮次：流里的 CUSTOM `navelstar.persona`（落进这一轮 assistant 消息里是一块块 `data`，`scanPersona`）：waiting → writing → delta… → done。
 *   开着人设时主请求的回复字照常以 TEXT_MESSAGE 推过来（单子 order-persona-3，be PERSONA3），这一轮的 `segments` 里就是原回复，流到哪画到哪；
 *   ~~开着人设时主请求的回复字不以 TEXT_MESSAGE 推过来~~（旧后端那样，`segments` 里没有原回复时照旧从 done 的 `originalText` 拿）。
 * - 读回来的轮次：一轮多一格 `persona`（`parseStoredPersona`），`segments` 照旧是原回复。
 *
 * 「设定 / 原始」（作者 11-12 加、11-13 改名，单子 order-persona-3 / order-persona-3b；~~「原 / 设」~~）：气泡右下角一颗两字按钮在人设回复和原始回复之间切，
 * 按钮上的字是现在显示的那一版，只管这一个气泡（`personaView`）。
 */

export const PERSONA_EVENT = "navelstar.persona";

/**
 * - `pending`：这一轮按人设生成回复（主请求还在跑，或者改写在流）；「回复」那一栏先说「正在生成回复…」，改写的字流到哪画到哪。
 * - `ok`：改写成了，「回复」那一栏是改写后的字。
 * - `quote_changed`：改写改动了原回复里引用的原文，显示原回复。
 * - `failed`：改写没生成出来（自动重试后还失败、超时、交回来是空的），显示原回复。
 */
export type RoundPersonaStatus = "pending" | "ok" | "quote_changed" | "failed";

/** 人设改写那一次单记的用量（合同 `stored.usage`）；token 是 `null` = 不知道。和这一轮的用量（只算主请求）分开。 */
export type PersonaUsage = {
  readonly profileName: string | null;
  readonly model: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly elapsedMs: number | null;
};

export type RoundPersona = {
  /** 开跑那一刻用的人设的名字（以后改名、删掉照旧是当时的）。 */
  readonly name: string;
  readonly status: RoundPersonaStatus;
  /** 改写开始了没有（流里到了 writing / delta）。`pending` 时才有意义：没开始是主请求还在跑，开始了是改写在流。读回来的轮次一律 `true`。 */
  readonly writing: boolean;
  /**
   * 这一轮开跑那一刻「未改写完成前显示原文」勾没勾（waiting 那一块带的 `showOriginalWhileRewriting`，缺省勾上）。作者中途改设置不影响已经在跑的这一轮。
   * 读回来的轮次用不上（早就不在跑了），记 `true`。
   */
  readonly showOriginalFirst: boolean;
  /** 「回复」那一栏的字：`ok` 是改写的，退回的两种是原回复，`pending` 是改写流到这会儿的那一截（还没流就是空的）。 */
  readonly text: string;
  /** 原回复（「查看原回复」画它）；还没到（流里还没收尾）是空的。 */
  readonly original: string;
  /** 退回原回复时后端那一句（合同 `round.statuses`）；没有是 `null`。 */
  readonly message: string | null;
  readonly usage: PersonaUsage | null;
};

export const personaHead = (name: string): string => `人设：${name}`;
export const PERSONA_PENDING = "正在生成回复…";
/**
 * 「设定 / 原始」那一颗（作者 11-12 在右下角「复制」旁边加的字按钮；11-13 改名、改意思，单子 order-persona-3b）：**按钮上的字 = 现在显示的是哪一版**——
 * 显示人设回复时写「设定」、显示原始回复时写「原始」。提示文字（`aria-label` / `title`）说点了会怎样。
 * ~~「查看原回复 / 查看人设回复」文字按钮~~、~~「原 / 设」~~：换成这一颗。
 */
export const VIEW_GLYPH = { persona: "设定", original: "原始" } as const;
export const VIEW_TITLE = {
  persona: "正在显示人设回复，点击切换为原始回复",
  original: "正在显示原始回复，点击切换为人设回复",
} as const;
/** 后端没带 `message` 时顶上的那两句（同合同 `round.statuses` 里的原话）。 */
export const PERSONA_FAILED_NOTE = "人设回复生成失败，已显示原回复。";
export const PERSONA_QUOTE_NOTE = "人设回复改动了引用的原文，已显示原回复。";
/** 用量那一行打头那几个字：人设改写那一次。 */
export const PERSONA_USAGE_LABEL = "人设回复";

/** 这一轮「回复」那一栏画不画改写的字：改写成了（作者没切到原回复）、进行中。退回的两种画原回复。 */
export const showsPersonaText = (persona: RoundPersona | null | undefined): persona is RoundPersona =>
  persona != null && (persona.status === "ok" || persona.status === "pending");

/** 现在显示哪一版：人设回复（按钮「设定」）/ 原始回复（按钮「原始」）。 */
export type PersonaView = "persona" | "original";

/**
 * 这一轮此刻画哪一版（作者 11-12，单子 order-persona-3）；`null` = 没有可切的（没用人设、改写没成——原回复就是正式答案，照正常颜色画、不摆「设定 / 原始」那一颗）。
 *
 * - 作者在这个气泡上点过（`manual`）：照他点的，不再自动切。
 * - 主请求还在跑、改写还没开始：开跑那一刻勾了「未改写完成前显示原文」（`showOriginalFirst`）就是原文（流式、次一级颜色），没勾就是人设那一版
 *   （「正在生成回复…」、按钮「设定」；作者点一下才看得到正在流的原文，按钮变「原始」）。
 * - 改写开始了 / 改写成了：人设那一版。
 *
 * 只管这一个气泡：`manual` 是这一轮自己的状态，不跨轮、不存（刷新后一律回到人设那一版）。
 */
export function personaView(persona: RoundPersona | null | undefined, manual: PersonaView | null): PersonaView | null {
  if (!showsPersonaText(persona)) return null;
  if (manual !== null) return manual;
  if (persona.status === "pending" && !persona.writing) return persona.showOriginalFirst ? "original" : "persona";
  return "persona";
}

/** 退回原回复时那一句；不退回是 `null`。后端带了就用后端的。 */
export function personaFallbackNote(persona: RoundPersona | null | undefined): string | null {
  if (persona == null) return null;
  if (persona.status === "quote_changed") return persona.message ?? PERSONA_QUOTE_NOTE;
  if (persona.status === "failed") return persona.message ?? PERSONA_FAILED_NOTE;
  return null;
}

// ---------------------------------------------------------------------------
// 认回包
// ---------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export function parsePersonaUsage(value: unknown): PersonaUsage | null {
  if (!isObject(value)) return null;
  return {
    profileName: str(value.profileName),
    model: str(value.model),
    inputTokens: num(value.inputTokens),
    outputTokens: num(value.outputTokens),
    cacheReadTokens: num(value.cacheReadTokens),
    cacheWriteTokens: num(value.cacheWriteTokens),
    elapsedMs: num(value.elapsedMs),
  };
}

const STORED_STATUSES: ReadonlySet<string> = new Set(["ok", "quote_changed", "failed"]);

/** 读回来的一轮那一格 `persona`（合同 `stored.view`）。`null`、形状不对、状态认不出都当这一轮没用人设。 */
export function parseStoredPersona(value: unknown): RoundPersona | null {
  if (!isObject(value)) return null;
  const name = str(value.name);
  const status = str(value.status);
  const text = str(value.text);
  if (name === null || status === null || !STORED_STATUSES.has(status) || text === null) return null;
  return {
    name,
    status: status as RoundPersonaStatus,
    writing: true,
    showOriginalFirst: true,
    text,
    original: str(value.originalText) ?? "",
    message: str(value.message),
    usage: parsePersonaUsage(value.usage),
  };
}

/**
 * 流里那几块 `navelstar.persona`（按到达先后）拼出这一轮的样子；一块都没有是 `null`。
 * - waiting：这一轮按人设生成（名字从这里来），回复字不会以 TEXT_MESSAGE 推过来。
 * - writing：开始改写。delta：一块字，按先后拼起来是改写到这一刻的全文。
 * - done：收尾，`text` 换掉 delta 拼的字；`skipped`（这一轮没有回复文字、主请求出错）当没用人设——不改写、不落库，刷新以后也没有这一格。
 */
export function scanPersona(values: readonly unknown[]): RoundPersona | null {
  return values.reduce<RoundPersona | null>(stepPersona, null);
}

const pendingPersona = (name: string, text: string, writing: boolean, showOriginalFirst = true): RoundPersona => ({
  name,
  status: "pending",
  writing,
  showOriginalFirst,
  text,
  original: "",
  message: null,
  usage: null,
});

/** 一块 `navelstar.persona` 落到这一刻的样子上（认不出的块原样跳过）。 */
function stepPersona(held: RoundPersona | null, value: unknown): RoundPersona | null {
  if (!isObject(value)) return held;
  const phase = str(value.phase);
  // 开跑那一刻的「未改写完成前显示原文」：后端没带（旧后端）当勾上（缺省值）。
  if (phase === "waiting") return pendingPersona(str(value.personaName) ?? "", "", false, value.showOriginalWhileRewriting !== false);
  if (phase === "writing") return held === null ? pendingPersona("", "", true) : { ...held, writing: true };
  if (phase === "delta") {
    const delta = str(value.delta) ?? "";
    return held === null ? pendingPersona("", delta, true) : { ...held, writing: true, text: held.text + delta };
  }
  if (phase !== "done") return held;
  const status = str(value.status);
  if (status === null || !STORED_STATUSES.has(status)) return null;
  return {
    name: str(value.name) ?? held?.name ?? "",
    status: status as RoundPersonaStatus,
    writing: true,
    showOriginalFirst: held?.showOriginalFirst ?? true,
    text: str(value.text) ?? held?.text ?? "",
    original: str(value.originalText) ?? "",
    message: str(value.message),
    usage: parsePersonaUsage(value.usage),
  };
}

/** 原回复那一段（`segments` 里没有原回复的字时用：旧后端开着人设不推原回复；退回的两种）：先看后端给的 `originalText`，没有时退回的那两种 `text` 就是原回复。 */
export function personaOriginalText(persona: RoundPersona): string {
  if (persona.original !== "") return persona.original;
  return persona.status === "quote_changed" || persona.status === "failed" ? persona.text : "";
}
