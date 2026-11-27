import type { AdoptEnd, LiveDeckHandle } from "./cardDecisions";

/**
 * AI 照作者的话采纳 / 放弃之前的提议（作者 2026-10-11；设计 `docs/ai-decide/design-adopt-on-backend.md`）。
 *
 * 第 6 批收官（order-adopt-b6）后，全部 69 类提议的「采纳」均在后端 `decide_proposals` / `auto-step` 直接落盘，前端过渡等待桥
 * （~~`waitingAdoptions` / `adoptForAi` / `reportUntilHeard` / `reportAiDecisionMiss`~~）已删净。这里保留：
 * - 认出后端已经采纳成了的条目，供会话接书（`adoptedByAi` / `adoptedOfDecideResult` / `adoptedInStoppedRounds`）；
 * - 全自动替身拍板「放弃」时替作者按卡上「放弃」（`rejectForAi`）。
 */

/** 后端那个工具的名字（`backend/agent.py` 的 `decide_proposals`）。 */
export const DECIDE_TOOL = "decide_proposals";

/** 替身按「放弃」最多等多久（等登记表出现、面板空出来）。 */
export const AI_ADOPT_WAIT_MS = 30_000;

/** 等登记表 / 面板空出来时，多久再看一眼。 */
const AI_ADOPT_POLL_MS = 100;

type Part = { type?: unknown; toolName?: unknown; toolCallId?: unknown; args?: unknown; result?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 一次 `decide_proposals` 的结果里采纳成了的那几条（`{results: [{item_id, outcome, …}]}`，后端 `_decided`）。 */
export type AdoptedByAi = { callId: string; itemIds: readonly string[] };

/**
 * 对话里**有了结果**、结果里有 `outcome: "adopted"` 的那几次 `decide_proposals`（采纳搬到后端，设计 4.2 第 3 步）：后端在工具里就把书写了，
 * 页面拿它认「书变了」，把新的那一份接进来（会话的 `landAiAdoptions`）。不用新的事件类型：结果里本来就有每一条的 `item_id` 和 `outcome`。
 * 哪几次已经接过由调用的那一头记。
 */
export function adoptedByAi(messages: readonly { role?: unknown; content?: unknown }[]): AdoptedByAi[] {
  const found: AdoptedByAi[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content as Part[]) {
      if (part.type !== "tool-call" || part.toolName !== DECIDE_TOOL || part.result === undefined) continue;
      if (typeof part.toolCallId !== "string" || part.toolCallId === "") continue;
      const itemIds = adoptedOfDecideResult(part.result);
      if (itemIds.length > 0) found.push({ callId: part.toolCallId, itemIds });
    }
  }
  return found;
}

/** 一次 `decide_proposals` 的结果（`{results: [{item_id, outcome, …}]}`，后端 `_decided`）里采纳成了的那几条，按先后。认不出是 `[]`。 */
export function adoptedOfDecideResult(result: unknown): string[] {
  const results = isRecord(result) ? result.results : undefined;
  if (!Array.isArray(results)) return [];
  return results.flatMap((one) => (isRecord(one) && one.outcome === "adopted" && typeof one.item_id === "string" ? [one.item_id] : []));
}

/**
 * 读回来的那几轮里，**停下了的那几轮**（`ended: "stopped"`）AI 采纳成了的条目（单子 order-fe-auto-stop 第 2 条「重新挂上」）。
 *
 * 作者点「停止回复」恰好落在 `decide_proposals` 写书那一下：书照样写完，那一次的结果是这一轮停下以后才补记进来的（后端 `record_late`），流里没到前端。
 * 这一格要是那时候已经卸了（换了一条对话），等这一轮收完的那一下（`settled`）在这一格里没人接；重新挂上时读回来的那几轮里有它，**不能当历史**。
 * 后端说这一轮是停下的、结果里有采纳成了的，就交出去再接一次书——接过的再接一次是空跑（三方合并认得出后端没动过），漏接的那一章这一下就没了。
 * 没停下的那几轮照旧是历史：结果当时就流到了前端，那时候接过了。
 */
export function adoptedInStoppedRounds(
  rounds: readonly { readonly stopped?: boolean; readonly tools: readonly { readonly name: string; readonly result: string | null }[] }[],
): string[] {
  const found: string[] = [];
  for (const round of rounds) {
    if (round.stopped !== true) continue;
    for (const tool of round.tools) {
      if (tool.name !== DECIDE_TOOL || tool.result === null) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(tool.result);
      } catch {
        continue;
      }
      for (const itemId of adoptedOfDecideResult(parsed)) if (!found.includes(itemId)) found.push(itemId);
    }
  }
  return found;
}

/** `rejectForAi` 要的几样，从外面给（会话里是登记表、报失败回调、真时钟；测试里是桩）。 */
export type AiAdoptHands = {
  /** 这一条此刻登记着的入口——**没包的那只手**（`liveDeckOf(id).handle`）。没人登记是 `null`。 */
  deckOf: (itemId: string) => LiveDeckHandle | null;
  /** 这一条没放弃成：把为什么报给调用方。 */
  report: (itemId: string, why: string, code?: typeof NEEDS_AUTHOR) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

/** 合同 `contracts/no-overwrite.json` 的 `needsAuthor.code`（EXP-BATCH2 单 2 · H1）。 */
export const NEEDS_AUTHOR = "needs_author";

/** 卡上没有「放弃」那一颗时报回去的那一句（已经有结论、失败的那一条）。 */
export const CANNOT_REJECT = "这一条现在放弃不了（卡上没有「放弃」）";

/**
 * 按次序替 AI 按下这几条的「放弃」（自动模式的替身，`autoMode.ts`），一条走完再下一条。等登记表里有它、作者正对
 * 它落定就不按、面板忙着就等、到时就不按；卡上没有「放弃」报 `CANNOT_REJECT`；按下去带 `onEnd`，没成把那一句报回去。
 *
 * ~~拒绝后端在工具里自己记、前端什么都不做~~ 是 `decide_proposals` 那一路；替身只拍板、不落库，放弃仍由这一头照作者点「放弃」那条路去做。
 */
export async function rejectForAi(itemIds: readonly string[], hands: AiAdoptHands): Promise<void> {
  for (const itemId of itemIds) await rejectOne(itemId, hands);
}

async function rejectOne(itemId: string, hands: AiAdoptHands): Promise<void> {
  const deadline = hands.now() + AI_ADOPT_WAIT_MS;
  for (;;) {
    const handle = hands.deckOf(itemId);
    if (handle !== null && handle.working !== null) return;
    if (handle !== null && !handle.busy) {
      const act = handle.reject;
      if (act === null) {
        hands.report(itemId, CANNOT_REJECT);
        return;
      }
      const end = await Promise.race([
        new Promise<AdoptEnd>((resolve) => act(resolve)),
        hands.sleep(Math.max(0, deadline - hands.now())).then(() => null),
      ]);
      if (end !== null && !end.ok) hands.report(itemId, end.why, end.code);
      return;
    }
    if (hands.now() >= deadline) return;
    await hands.sleep(AI_ADOPT_POLL_MS);
  }
}
