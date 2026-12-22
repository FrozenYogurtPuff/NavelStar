/**
 * AI 那几路遇上服务商临时出错时自动重试一次，并告诉作者上一次失败了（作者 11-11「自动重试一次即可。而且重试的话，上一次也提示」；单子
 * `orders/order-auto-retry-once.md`，合同 `contracts/auto-retry.json`）。后端在模型调用那一层判、等、重发；这一侧只把它说出来：
 *
 * - 重试那一刻流里一条 CUSTOM `navelstar.auto_retry`（落进这一轮 assistant 消息里是一块 `data`，同进行中用量那一份）：那一轮里一行
 *   「请求失败（服务商暂时不可用），正在自动重试…」；之后又流来了东西（这一次重试成了）就换成小字「第一次请求失败（…），已自动重试」，留着。
 * - 重试又失败：`RUN_ERROR` 的 `rawEvent.autoRetried` 为真，报错那一句前面加「已自动重试 1 次。」（`errors.ts`）。
 * - 全自动替身那一步不走事件流：回包 `autoRetry`（`autoMode.ts`），失败的 502 `autoRetried`（`transport.ts` 的 `autoStepFailure`）。
 *
 * 文案照 preamble「界面文案用常见软件的说法」。
 */

export const AUTO_RETRY_EVENT = "navelstar.auto_retry";

/**
 * 重试那一次是谁的请求：对话模型那一次（`chat`）、正文模型（`writer`，交接写正文那一路，也进对话那一轮的流）、AI 人设改写那一次（`persona`，
 * 合同 `contracts/persona.json` 的 `round.rewrite`）。
 */
export type AutoRetrySource = "chat" | "writer" | "persona";

/** 流里那一条的值（合同 `event.value`）。`message` 是 `contracts/run-errors.json` backend 那一句，悬停时给全句。 */
export type AutoRetry = {
  readonly code: string;
  readonly message: string;
  readonly waitSeconds: number;
  readonly source: AutoRetrySource;
};

/** 全自动替身那一步回包里那一格（合同 `autoStep.autoRetry`）：没有 `source`（替身那一次就是对话模型）。 */
export type AutoRetryNote = { readonly code: string; readonly message: string; readonly waitSeconds: number };

export function parseAutoRetry(value: unknown): AutoRetry | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.code !== "string" || typeof record.message !== "string" || typeof record.waitSeconds !== "number") return null;
  const source: AutoRetrySource = record.source === "writer" ? "writer" : record.source === "persona" ? "persona" : "chat";
  return { code: record.code, message: record.message, waitSeconds: record.waitSeconds, source };
}

export function parseAutoRetryNote(value: unknown): AutoRetryNote | null {
  const parsed = parseAutoRetry(value);
  return parsed === null ? null : { code: parsed.code, message: parsed.message, waitSeconds: parsed.waitSeconds };
}

/** 括号里那半句（为什么失败）：会重试的只有这两类（合同 `when`）；认不出的不编，退到「服务商出错」。 */
const SHORT_REASONS: Readonly<Record<string, string>> = {
  provider_unavailable: "服务商暂时不可用",
  // ~~「或额度已用完」~~：额度用完不自动重试（AITRUST 第 5 条，后端另认成 `provider_billing`）。
  provider_rate_limit: "请求太频繁",
};
export const autoRetryReason = (code: string): string => SHORT_REASONS[code] ?? "服务商出错";

const whose = (source: AutoRetrySource | null): string => (source === "writer" ? "正文模型" : source === "persona" ? "人设回复" : "");

/** 正在重试那一行：「请求失败（服务商暂时不可用），正在自动重试…」；正文模型那一次「正文模型请求失败（…），正在自动重试…」。 */
export function autoRetryingLine(retry: Pick<AutoRetry, "code"> & { readonly source?: AutoRetrySource | null }): string {
  return `${whose(retry.source ?? null)}请求失败（${autoRetryReason(retry.code)}），正在自动重试…`;
}

/** 重试成了留着的那一行小字：「第一次请求失败（服务商暂时不可用），已自动重试」。 */
export function autoRetriedLine(retry: Pick<AutoRetry, "code"> & { readonly source?: AutoRetrySource | null }): string {
  return `${whose(retry.source ?? null)}第一次请求失败（${autoRetryReason(retry.code)}），已自动重试`;
}

/** 重试又失败时，报错那一句前面那半句（合同 `runError.note`：「已自动重试 1 次」那一类话前端照 `autoRetried` 加）。 */
export const AUTO_RETRIED_PREFIX = "已自动重试 1 次。";
