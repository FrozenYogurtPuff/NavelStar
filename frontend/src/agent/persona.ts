/**
 * 协作栏里一轮的人设回复（单子 `orders/order-fe-persona.md`「协作栏里」；后端那一半 `orders/order-be-persona.md`「一轮里的流程」）。
 *
 * 人设只在「回复改写」那一步：这一轮主请求照旧（提议、写正文、存进历史的都是原回复），主请求跑完另发一次改写，屏幕上「回复」那一栏
 * 显示改写后的字；作者能切回原回复看。改写没生成出来、或者改动了原回复里引用的原文，这一轮显示原回复并说一句。
 *
 * `Round.persona` 没有这一格 / `null` = 这一轮没用人设（关着、开着没选、旧轮）：画法和现在一模一样，一个字都不多。
 *
 * IFACE 之前形状按 be 单子推的；事件名、读回来的那几格到了 PERSONA IFACE 照合同接（`rounds.ts` 里填这一格的那几处）。
 */

/**
 * - `pending`：主请求跑完、改写还在流（「回复」那一栏先说「正在生成回复…」，改写的字流到哪画到哪）。
 * - `ok`：改写成了，「回复」那一栏是改写后的字。
 * - `quote_changed`：改写改动了原回复里引用的原文（「」『』“” 里的字、以「>」开头的行），显示原回复。
 * - `failed`：改写没生成出来（自动重试后还失败、超时），显示原回复。
 */
export type RoundPersonaStatus = "pending" | "ok" | "quote_changed" | "failed";

export type RoundPersona = {
  readonly name: string;
  readonly status: RoundPersonaStatus;
  /** 改写后的字（`pending` 时是流到这会儿的那一截；退回原回复的两种可能是空的）。 */
  readonly text: string;
};

export const personaHead = (name: string): string => `人设：${name}`;
export const PERSONA_PENDING = "正在生成回复…";
export const SHOW_ORIGINAL = "查看原回复";
export const SHOW_PERSONA = "查看人设回复";
export const PERSONA_FAILED_NOTE = "人设回复未生成，已显示原回复。";
export const PERSONA_QUOTE_NOTE = "人设回复改动了引用的原文，已显示原回复。";

/** 这一轮「回复」那一栏画哪一份：改写成了画改写的（作者可以切到原回复）；进行中画改写流到哪儿；退回的两种画原回复。 */
export const showsPersonaText = (persona: RoundPersona | null | undefined): persona is RoundPersona =>
  persona != null && (persona.status === "ok" || persona.status === "pending");

/** 退回原回复时那一句；不退回是 `null`。 */
export function personaFallbackNote(persona: RoundPersona | null | undefined): string | null {
  if (persona == null) return null;
  if (persona.status === "quote_changed") return PERSONA_QUOTE_NOTE;
  if (persona.status === "failed") return PERSONA_FAILED_NOTE;
  return null;
}
