import { adoptsOnBackend } from "../adoptRemote";
import type { AdoptEnd, LiveDeckHandle } from "./cardDecisions";

/**
 * AI 照作者的话采纳之前的提议（作者 2026-10-11：「ai交互应该可以调用工具放弃或采纳之前的proposal，比如用户如果说，可以，接着这个xx，那就
 * 可以接受。如果说你这个都太差了，你改成xxx，那就应该拒绝。」；设计 `docs/ai-decide/design-be-ai-decide.md`，CONTROL 10-11 定）。
 *
 * **拒绝**后端在工具里自己记（同作者点「放弃」那一路），前端什么都不做，工具回来之后清单照常重读。**采纳**后端不落作品：它那一次
 * `decide_proposals` 调用等着，前端照作者点「应用」那条路写进作品、记成已采纳；成了库里就是 `adopted`，不用报；没成把卡上那一句报回去
 * （`reportAiDecisionMiss`），后端回给模型「没采纳成：<为什么>」。
 *
 * 这一份管两件事：从对话的消息里认出「AI 要采纳、后端正在等」的那几条（`waitingAdoptions`），和替 AI 按下那一条的「应用」
 * （`adoptForAi`）。按的是**登记表里没包的那只手**（会话里 `liveDeckOf(id).handle`，同侧栏卡上那两颗）：不走胶囊 ✓ 那一层，所以落定之后
 * live 光标不跳——作者没按，不拽他（CONTROL 10-11）。
 */

/** 后端那个工具的名字（`backend/agent.py` 的 `decide_proposals`）。 */
export const DECIDE_TOOL = "decide_proposals";

/**
 * 替 AI 按「应用」最多等多久：登记表里等它出现、面板忙着别的一条等它空出来，都算在里面。和后端那一头一样长（`ADOPT_WAIT_SECONDS`）：
 * 后端已经回了「没执行」，这里再按下去，作者看到一条模型说没采纳的却采纳了。
 */
export const AI_ADOPT_WAIT_MS = 30_000;

/** 等登记表 / 面板空出来时，多久再看一眼。 */
const AI_ADOPT_POLL_MS = 100;

/**
 * 报回去那一笔后端没收下（`accepted: false`、没送到）时，第几次之后隔多久再报（`reportUntilHeard`，从 0 数）：100、200、400、800 毫秒，之后每秒一次。
 * 窗口通常是几毫秒到几百毫秒（后端开跑工具、排线程 `refresh_work`），头几下密；窗口长的时候不密集地敲。从看见那一次调用起 30 秒里最多报
 * `AI_REPORT_MAX_SENDS` 次。
 */
export function reportRetryDelay(attempt: number): number {
  return Math.min(100 * 2 ** attempt, 1_000);
}

/** 从看见那一次调用起、在 `AI_ADOPT_WAIT_MS` 里最多报几次（第一下就报、一直不收、一直在等的那一种；`reportRetryDelay` 那张表算出来的）。 */
export const AI_REPORT_MAX_SENDS = 33;

/**
 * 把「这一条没采纳成」报给后端那一次 `decide_proposals`，**报到它收下为止**（HAND30，CONTROL 11-10 查因单）。
 *
 * 后端只收**正在等**的那一次调用的报告（`backend/ai_decisions.py` 的 `report_miss`：没登记在等就回 `accepted: false`、不记）。可这一头看见那一次
 * 调用是在参数到齐（`TOOL_CALL_END`，`waitingAdoptions`）——**工具还没开跑**；后端要等工具真开跑、`_decide_all` 头上 `open_wait` 才登记，中间还隔着
 * 每次调工具前那一下 `refresh_work`（排线程）。卡上是「覆盖应用」（`needs_author`）那一种当场就报，满负载时报在登记之前：回 `false`、被丢，后端照样
 * 等满 30 秒，回给模型「作者那边 30 秒内没有执行」（be-cardtime gate-1 的 trace：发出 0.3 秒后报、14 毫秒回 `{"accepted":false}`，后端又等了 30.3 秒）。
 * ~~报一次、回包不看~~。
 *
 * 所以：`send` 交回 `false`（没在等）或 `null`（没送到）时隔一拍（`reportRetryDelay`）再报。**三样任一就停**（CONTROL 11-10）：
 * - 收下了（`true`）；
 * - 这一次调用的结果到了（`stillWaiting` 交回 `false`：流里来了 `TOOL_CALL_RESULT`，后端已经回了，再报也是 `false`）——报完、睡醒各问一次，睡的那一拍里
 *   结果到了就不再发；
 * - 到了 `until`（调用方给：看见那一次调用那一刻 + `AI_ADOPT_WAIT_MS`。后端的 30 秒从登记在等起算，登记比看见晚，所以这里不会比后端等得久）：下一拍
 *   会落在它后面就不睡了。
 *
 * 交回最后收没收下。
 */
export async function reportUntilHeard(
  send: () => Promise<boolean | null>,
  stillWaiting: () => boolean,
  clock: { sleep: (ms: number) => Promise<void>; now: () => number },
  until: number,
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    if ((await send()) === true) return true;
    const delay = reportRetryDelay(attempt);
    if (!stillWaiting() || clock.now() + delay > until) return false;
    await clock.sleep(delay);
    if (!stillWaiting()) return false;
  }
}

/** 一次 `decide_proposals` 里要前端去采纳的那几条（按给的先后，去重）。 */
export type WaitingAdoption = { callId: string; itemIds: readonly string[] };

type Part = { type?: unknown; toolName?: unknown; toolCallId?: unknown; args?: unknown; result?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 对话里**后端正在等的**那几次 `decide_proposals`：参数到齐了、还没有结果。
 *
 * - 参数到齐：assistant-ui 只在参数整串是合法 JSON 时才解析出 `args`，流到一半时是 `{}`（`run-aggregator.js` 的 `appendToolArgs`），所以
 *   `args.decisions` 是数组就是到齐了。AG-UI 先流完 `TOOL_CALL_END` 才执行工具（第一步录到的事件顺序，`docs/ai-decide/event-order-*.txt`）。
 * - 还没有结果：有了结果的是历史，再按就是替作者重做一遍。
 * - 只要 `decision` 是 `adopt` 的那几条；`reject` 后端自己做。
 */
export function waitingAdoptions(messages: readonly { role?: unknown; content?: unknown }[]): WaitingAdoption[] {
  const found: WaitingAdoption[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content as Part[]) {
      if (part.type !== "tool-call" || part.toolName !== DECIDE_TOOL || part.result !== undefined) continue;
      if (typeof part.toolCallId !== "string" || part.toolCallId === "") continue;
      const decisions = isRecord(part.args) ? part.args.decisions : undefined;
      if (!Array.isArray(decisions)) continue;
      const itemIds: string[] = [];
      for (const one of decisions) {
        if (!isRecord(one) || one.decision !== "adopt" || typeof one.item_id !== "string") continue;
        const itemId = one.item_id.trim();
        if (itemId !== "" && !itemIds.includes(itemId)) itemIds.push(itemId);
      }
      if (itemIds.length > 0) found.push({ callId: part.toolCallId, itemIds });
    }
  }
  return found;
}

/** 一次 `decide_proposals` 的结果里采纳成了的那几条（`{results: [{item_id, outcome, …}]}`，后端 `_decided`）。 */
export type AdoptedByAi = { callId: string; itemIds: readonly string[] };

/**
 * 对话里**有了结果**、结果里有 `outcome: "adopted"` 的那几次 `decide_proposals`（采纳搬到后端，设计 4.2 第 3 步）：名单里的类后端在工具里就把书写了，
 * 页面拿它认「书变了」，把新的那一份接进来（会话的 `landAiAdoptions`）。不用新的事件类型：结果里本来就有每一条的 `item_id` 和 `outcome`。
 *
 * 前端老路替 AI 按下的那几条（名单外的类）也在这里——那几条书是这一头写的、已经在屏幕上，接一次书是空跑（三方合并认得出后端没动过）。哪几次
 * 已经接过由调用的那一头记。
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

/** `adoptForAi` 要的几样，从外面给（会话里是登记表、报失败那一趟请求、真时钟；测试里是桩）。 */
export type AiAdoptHands = {
  /** 这一条此刻登记着的入口——**没包的那只手**（`liveDeckOf(id).handle`）。没人登记是 `null`。 */
  deckOf: (itemId: string) => LiveDeckHandle | null;
  /**
   * 这一条没采纳成：把为什么报给后端那一次工具调用。`code` 只有一种（`NEEDS_AUTHOR`）：卡上判成原文已变、要作者自己点「覆盖应用」的那一种，
   * 后端认它回给模型合同里那一句（`contracts/no-overwrite.json` 的 `miss`）。
   */
  report: (itemId: string, why: string, code?: typeof NEEDS_AUTHOR) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

/**
 * 替 AI 按的那只手不按「覆盖应用」时报回去的那个 code（合同 `contracts/no-overwrite.json` 的 `needsAuthor.code` / `miss.code`，EXP-BATCH2 单 2 · H1）。
 * ~~判成原文已变照样按「仍然应用」~~：作者在提议之后改过的字，AI 一句「可以」就换掉了，谁都没看见（exp 11-03 审 b0f3444 第 6 节）。
 */
export const NEEDS_AUTHOR = "needs_author";

/** 卡上没有「应用」那一颗时报回去的那一句（找不到原文、同一处有好几版之类，卡上自己写着为什么）。 */
export const CANNOT_ADOPT = "这一条现在应用不了（卡上没有「应用」，卡上写着为什么）";

/**
 * 按次序替 AI 按下这几条的「应用」，一条走完再下一条（同一个面板同一时刻只做一件）。
 *
 * 每一条：
 * 1. 等登记表里有它（卡画着就是卡那一份；没画着由兜底面板 `LiveDeckHost` 登记，它在等的时候挂着）。
 * 2. 作者正对这一条落定（`working`）：不按第二下——作者那一下的结局就是答案，后端看库。
 * 3. 那个面板正忙着别的一条（`busy`）：等它空出来。
 * 4. 卡上没有「应用」（`adopt === null`）：报回去 `CANNOT_ADOPT`。已经有结论的也是这样——后端先看库，库里有结论就照库说，这一句不用。
 *    卡上那一颗是「覆盖应用」（`needsAuthor`，判成原文已变）：不按，报回去带 `NEEDS_AUTHOR`。
 * 5. 按下去，带 `onEnd`：没成把停下那一句报回去，成了不用报。
 *
 * 1、3 都算在 `AI_ADOPT_WAIT_MS` 里：到时了就不按了，后端那一头同一刻回「作者那边没有执行」。按下去之后面板卸掉、`onEnd` 永远不来的，
 * 同样到时就不等了。
 */
export async function adoptForAi(itemIds: readonly string[], hands: AiAdoptHands): Promise<void> {
  for (const itemId of itemIds) await adoptOne(itemId, hands);
}

/** 卡上没有「放弃」那一颗时报回去的那一句（已经有结论、失败的那一条）。 */
export const CANNOT_REJECT = "这一条现在放弃不了（卡上没有「放弃」）";

/**
 * 按次序替 AI 按下这几条的「放弃」（自动模式的替身，`autoMode.ts`），一条走完再下一条。同 `adoptForAi` 那一套等法：等登记表里有它、作者正对
 * 它落定就不按、面板忙着就等、到时就不按；卡上没有「放弃」报 `CANNOT_REJECT`；按下去带 `onEnd`，没成把那一句报回去。
 *
 * ~~拒绝后端在工具里自己记、前端什么都不做~~ 是 `decide_proposals` 那一路；替身只拍板、不落库，放弃也由这一头照作者点「放弃」那条路去做。
 */
export async function rejectForAi(itemIds: readonly string[], hands: AiAdoptHands): Promise<void> {
  for (const itemId of itemIds) await decideOne(itemId, hands, "reject");
}

async function adoptOne(itemId: string, hands: AiAdoptHands): Promise<void> {
  return decideOne(itemId, hands, "adopt");
}

async function decideOne(itemId: string, hands: AiAdoptHands, decision: "adopt" | "reject"): Promise<void> {
  const deadline = hands.now() + AI_ADOPT_WAIT_MS;
  for (;;) {
    const handle = hands.deckOf(itemId);
    /*
      名单里的类（采纳搬到后端）：`decide_proposals` / 替身那一步在后端就采纳了（工具里直接调 `adopt_items`，不再等这一头），这里不替它按、也不报
      ——按下去就是同一条再采纳一次，后端回「已经有结论了」挂在卡上。书由工具结果那一头接（`landAiAdoptions`）。放弃不在名单里，照旧。
    */
    if (decision === "adopt" && handle !== null && adoptsOnBackend(handle.kind)) return;
    if (handle !== null && handle.working !== null) return;
    if (handle !== null && !handle.busy) {
      /*
        卡上那一颗是「覆盖应用」（判成原文已变，`needsAuthor`）：不替 AI 按，所有类都一样（名单里的类上面已经交给后端，那一道 be 做了）。报回去带
        `needs_author`，模型拿到的是合同里那一句「作者在提议之后改过这一处，要作者自己看过点「覆盖应用」」；作者自己按那一路照旧。
      */
      if (decision === "adopt" && typeof handle.needsAuthor === "string") {
        hands.report(itemId, handle.needsAuthor, NEEDS_AUTHOR);
        return;
      }
      const act = decision === "adopt" ? handle.adopt : handle.reject;
      if (act === null) {
        hands.report(itemId, decision === "adopt" ? CANNOT_ADOPT : CANNOT_REJECT);
        return;
      }
      const end = await Promise.race([
        new Promise<AdoptEnd>((resolve) => act(resolve)),
        hands.sleep(Math.max(0, deadline - hands.now())).then(() => null),
      ]);
      // 停在要作者自己来的那一种上（挪时间点会颠倒、那只手不替作者确认，合同 `structure-ops.json` 的 `timeMove.aiHand`）：照 H1 带 `needs_author` 报。
      if (end !== null && !end.ok) hands.report(itemId, end.why, end.code);
      return;
    }
    if (hands.now() >= deadline) return;
    await hands.sleep(AI_ADOPT_POLL_MS);
  }
}
