import { parseAutoRetryNote, type AutoRetryNote } from "./autoRetry";
import { useCallback, useSyncExternalStore } from "react";
import { GLOBAL_LOCK_PROPOSAL_TITLE } from "../lockView";
import { adoptForAi, rejectForAi, type AiAdoptHands } from "./aiDecisions";
import { useThreadScope } from "./threadScope";

/**
 * 自动模式（作者 10-21：开着开关写下要做成的事，AI 替作者一步步推进；「运行期间用户不能干预」；单子 order-fe-auto-mode，后端 be 那一单）。
 * 10-26 起是三个模式里的「全自动模式」：~~左下角那颗开关~~换成三个模式那个下拉（`ModeMenu.tsx`），选它就是原来的「开着」；它不存进书里，跑完回到
 * 开跑前那一档（单子 order-fe-ai-modes 第 2 条）。跑的那几轮后端照「连贯修改」放行，书里存的档不改。
 *
 * 一次开跑这样走（圈子本身在 `CollabThread` 里，它手上有发送、停止和「这一轮结束了」）：
 * 1. 先存一份「全自动模式开始前」的历史版本（`POST /history {source: "before-auto"}`），存不上不开跑。
 * 2. 作者写的那句当作者自己的话发出去：第 0 步，作者的气泡，不带 `forwardedProps.auto`。
 * 3. 每一轮正常收尾后问一次替身（`POST /agent/threads/{id}/auto-step`，`step` 从 1 起）：先照它拍板（采纳走 `adoptForAi` 那只手、放弃走
 *    `rejectForAi`——同侧栏卡上那两颗一样的入口，锁、字还没存上那几道闸照样在），再照它说话（`say` 当一轮发出去，带
 *    `forwardedProps.auto = {runId, step}`；`stop` 就停）。
 * 4. 到了最大步数、作者点停止、出错，都停；停下的那一句摆在对话底下，下拉回到开跑前那一档（~~开关回到关着~~）。页面关了 / 刷新了就停，不自己接着跑。
 */

/** 开关旁边那个小框（可访问名）。 */
export const MAX_STEPS_LABEL = "最大步数";
/** 小框空着时的占位：空着就是不限。 */
export const MAX_STEPS_PLACEHOLDER = "不限";
/** 开着开关时输入框的占位。 */
export const AUTO_PLACEHOLDER = "写下要做成的事，AI 会替你一步步推进";
/**
 * 跑着的时候，作者点不了的那几颗上悬停的那一句。~~「关掉『自动模式』就停」~~：10-26 起没有那颗开关了（左下角是三个模式那个下拉，跑着时灰着），
 * 停在发送键那个位置（跑着时它是停止）。
 */
export const AUTO_RUNNING_TITLE = "全自动模式进行中，可点击右下角的停止按钮停止。";
/** 开跑前那一份快照没存上（同卡上「打不成点」那一句的说法，`ChangeListPanel` 的 `NO_POINT`）。 */
export const AUTO_SNAPSHOT_FAILED =
  "开跑前要先存一份「全自动模式开始前」的历史版本，这一步没成功，所以全自动模式没有开始。可以再按一次发送。";
/** 替身那一次出错、后端认不出是哪一类（`code` / `message` 都是 `null`）：说这一句，原文进「详情」。 */
export const AUTO_STEP_UNKNOWN = "替身这一步没走成";
/** 自动发的那一句没发出去（写入没存上）：圈子停在这里。 */
export const AUTO_SEND_BLOCKED = "刚才的改动还没存进包里，下一步没有发出去";

/** 气泡抬头：`AI 自动 · 第 2 步`。 */
export function autoBubbleHead(step: number): string {
  return `AI 自动 · 第 ${step} 步`;
}

/**
 * 「最大步数」那个框里的字：只留数字、去掉打头的 0（「0」「007」都不是作者想要的步数）。空着 = 不限。
 * 框是文本框（`inputMode="numeric"`），不用 `type="number"`：那一种认 `e`、`-`、小数点，读出来还可能是空串。
 */
export function cleanMaxSteps(text: string): string {
  return text.replace(/[^0-9]/g, "").replace(/^0+/, "").slice(0, 4);
}

/** 框里的字 → 最多几步：空着是 `null`（不限），其余是正整数。 */
export function maxStepsOf(text: string): number | null {
  const clean = cleanMaxSteps(text);
  return clean === "" ? null : Number(clean);
}

/** 一次开跑的身份（前端起，一次一个）。 */
export function newAutoRunId(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `auto-${random}`;
}

/** 自动发的那一轮带的那一格（`forwardedProps.auto`），读对话时每一轮的 `auto`。作者自己发的是 `null`。 */
export type RoundAuto = { readonly runId: string; readonly step: number };

/**
 * 替身拍的一条。`result`：名单里的类（采纳搬到后端）后端在回包之前就采纳了，这是那一条的结局（`AutoStepDecision.result`，同 `POST /change-items/adopt`
 * 的一条）——这一头不再替它按，照它记账、接书；`null` / 不在 = 这一头照旧去做（放弃、名单外的类）。
 */
export type AutoDecision = {
  readonly itemId: string;
  readonly decision: "adopt" | "reject";
  /** `code`：后端那一条的 code（`locked` / `readonly` 记成「锁着」「只读锁定中」，同这一头那只手挡下来的那两种）。 */
  readonly result?: { readonly adopted: boolean; readonly why: string | null; readonly code?: string | null } | null;
};
/** 后端滤掉的那几条（不在清单里、锁着、全局锁定中、重复……），各带一句为什么。 */
export type AutoDropped = { readonly itemId: string; readonly why: string };
/**
 * 作者点了停止的那一步（合同 `contracts/auto-stop.json` 的 `stoppedStep.nextKind`，单子 order-fe-auto-stop）：后端停下以后照这一种记一行、回包。
 * 替身自己说停是 `stop`，不是这一种。
 */
export const AUTHOR_STOPPED = "author_stopped";
export type AutoNext =
  | { readonly kind: "say"; readonly text: string; readonly chosenDirectionId: string | null }
  | { readonly kind: "stop"; readonly reason: string }
  | { readonly kind: typeof AUTHOR_STOPPED; readonly reason: string };
/** 替身出错时后端记下的那一格（同 502 回包的三格）。 */
export type AutoStepError = { readonly code: string | null; readonly message: string | null; readonly detail: string | null };

/** `auto-step` 回包 200 那一份。 */
export type AutoStepReply = {
  readonly runId: string;
  readonly step: number;
  readonly decisions: readonly AutoDecision[];
  readonly dropped: readonly AutoDropped[];
  readonly next: AutoNext;
  /** 替身那一次自动重试过（合同 `contracts/auto-retry.json` 的 `autoStep.autoRetry`）：第一次失败那一类、那一句、等了几秒；没重试过（或老后端）是 `null`。 */
  readonly autoRetry: AutoRetryNote | null;
};

/** 读对话时挂在一轮后面的替身那几步（`autoSteps`）。 */
export type AutoStepRecord = {
  readonly runId: string;
  readonly step: number;
  readonly decisions: readonly AutoDecision[];
  readonly dropped: readonly AutoDropped[];
  readonly next: AutoNext | null;
  readonly error: AutoStepError | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stepOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** 读回来那一格 `auto`：认不出（旧后端没这一格、形状不对）就是 `null`，当作者自己发的。 */
export function parseRoundAuto(value: unknown): RoundAuto | null {
  if (!isRecord(value)) return null;
  const runId = stringOrNull(value.runId);
  const step = stepOf(value.step);
  return runId === null || step === null ? null : { runId, step };
}

function parseDecisions(value: unknown): AutoDecision[] {
  if (!Array.isArray(value)) return [];
  const out: AutoDecision[] = [];
  for (const one of value) {
    if (!isRecord(one)) continue;
    const itemId = stringOrNull(one.itemId);
    if (itemId === null || (one.decision !== "adopt" && one.decision !== "reject")) continue;
    const done = isRecord(one.result) && (one.result.outcome === "adopted" || one.result.outcome === "refused") ? one.result : null;
    // 没有这一格（后端照旧要这一头去做）就不带它：早先那几份回包解出来的样子一格不变。
    out.push({
      itemId,
      decision: one.decision,
      ...(done === null ? {} : { result: { adopted: done.outcome === "adopted", why: stringOrNull(done.why), code: stringOrNull(done.code) } }),
    });
  }
  return out;
}

function parseDropped(value: unknown): AutoDropped[] {
  if (!Array.isArray(value)) return [];
  const out: AutoDropped[] = [];
  for (const one of value) {
    if (!isRecord(one)) continue;
    const itemId = stringOrNull(one.itemId);
    if (itemId === null) continue;
    out.push({ itemId, why: typeof one.why === "string" ? one.why : "" });
  }
  return out;
}

function parseNext(value: unknown): AutoNext | null {
  if (!isRecord(value)) return null;
  if (value.kind === "stop") return { kind: "stop", reason: typeof value.reason === "string" ? value.reason : "" };
  if (value.kind === AUTHOR_STOPPED) return { kind: AUTHOR_STOPPED, reason: typeof value.reason === "string" ? value.reason : "" };
  if (value.kind === "say" && typeof value.text === "string" && value.text.trim() !== "") {
    return { kind: "say", text: value.text, chosenDirectionId: stringOrNull(value.chosenDirectionId) };
  }
  return null;
}

function parseError(value: unknown): AutoStepError | null {
  if (!isRecord(value)) return null;
  return { code: stringOrNull(value.code), message: stringOrNull(value.message), detail: stringOrNull(value.detail) };
}

/** `auto-step` 回包 200：认不出（缺格子、`next` 不认识）是 `null`，当出错停下。 */
export function parseAutoStepReply(body: unknown): AutoStepReply | null {
  if (!isRecord(body)) return null;
  const runId = stringOrNull(body.runId);
  const step = stepOf(body.step);
  const next = parseNext(body.next);
  if (runId === null || step === null || next === null) return null;
  return { runId, step, decisions: parseDecisions(body.decisions), dropped: parseDropped(body.dropped), next, autoRetry: parseAutoRetryNote(body.autoRetry) };
}

/** 读回来那一格 `autoSteps`：认不出的那几步跳过，不编。 */
export function parseAutoSteps(value: unknown): AutoStepRecord[] {
  if (!Array.isArray(value)) return [];
  const out: AutoStepRecord[] = [];
  for (const one of value) {
    if (!isRecord(one)) continue;
    const runId = stringOrNull(one.runId);
    const step = stepOf(one.step);
    if (runId === null || step === null) continue;
    out.push({
      runId,
      step,
      decisions: parseDecisions(one.decisions),
      dropped: parseDropped(one.dropped),
      next: parseNext(one.next),
      error: parseError(one.error),
    });
  }
  return out;
}

/**
 * 一步替身拍板的结局，按「气泡上那一行怎么说」分好：采纳成了几条、放弃成了几条，没动的那几条按为什么分——锁着、全局锁定中、别的
 * （不在清单里、字还没存上、没采纳成……）。
 */
export type AutoTally = {
  readonly adopted: number;
  readonly rejected: number;
  readonly locked: number;
  readonly globalLocked: number;
  readonly other: number;
};

export const NO_TALLY: AutoTally = { adopted: 0, rejected: 0, locked: 0, globalLocked: 0, other: 0 };

type MissKind = "locked" | "globalLocked" | "other";

/**
 * 后端滤掉的那一句是哪一类：只读锁定那一句排在前面（它里面也有「已经由作者锁定」）。作者 10-25 把「全局锁定」改名「只读锁定」：
 * 改名以前存进书里的自动步记录写的是旧名（「全局锁定中」），刷新以后照样认成这一类，新旧两个开头都认。
 */
export function droppedKind(why: string): MissKind {
  if (why.startsWith("只读锁定") || why.startsWith("全局锁定")) return "globalLocked";
  if (why.includes("已经由作者锁定")) return "locked";
  return "other";
}

function add(tally: AutoTally, kind: keyof AutoTally, count = 1): AutoTally {
  return { ...tally, [kind]: tally[kind] + count };
}

/** 后端滤掉的那几条记进结局。 */
export function tallyDropped(tally: AutoTally, dropped: readonly AutoDropped[]): AutoTally {
  return dropped.reduce((sum, one) => add(sum, droppedKind(one.why)), tally);
}

/**
 * 气泡上那一行：「采纳了 2 条、放弃了 1 条」；没动的另起半句：「1 条锁着，没动」「全局锁定中，2 条没动」「1 条没动」。一条都没拍是 `null`（不画）。
 */
export function tallyLine(tally: AutoTally): string | null {
  const done: string[] = [];
  if (tally.adopted > 0) done.push(`采纳了 ${tally.adopted} 条`);
  if (tally.rejected > 0) done.push(`放弃了 ${tally.rejected} 条`);
  const left: string[] = [];
  if (tally.locked > 0) left.push(`${tally.locked} 条锁着，没动`);
  if (tally.globalLocked > 0) left.push(`只读锁定中，${tally.globalLocked} 条没动`);
  if (tally.other > 0) left.push(`${tally.other} 条没动`);
  const parts = [...(done.length > 0 ? [done.join("、")] : []), ...left];
  return parts.length === 0 ? null : parts.join("；");
}

/**
 * 刷新以后从读回来的那一步算这一行：照后端记下的拍板和滤掉的那几条，**再照这几条此刻的状态核一遍**——后端只记「替身说采纳」，前端那道闸
 * （锁是替身想着的那一拍刚点上的、字还没存上）挡下来的它不知道；此刻还待处理的就是没动，不说成「采纳了」。状态还没读回来（`statusOf` 回
 * `undefined`）就照记下的说。
 */
export function tallyOfRecord(record: AutoStepRecord, statusOf: (itemId: string) => string | undefined): AutoTally {
  let tally = tallyDropped(NO_TALLY, record.dropped);
  for (const one of record.decisions) {
    const status = statusOf(one.itemId);
    const landed = status === undefined || status === (one.decision === "adopt" ? "adopted" : "rejected");
    tally = add(tally, landed ? (one.decision === "adopt" ? "adopted" : "rejected") : "other");
  }
  return tally;
}

/** 停下的几种（对话底下那一句）。 */
export type AutoEnd =
  | { readonly kind: "done"; readonly reason: string; readonly step: number; readonly tally: AutoTally }
  | { readonly kind: "max"; readonly steps: number }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly message: string; readonly detail: string | null };

/**
 * 对话底下那一句。10-26 起叫「全自动模式」（下拉上那一项的名字，同一件事一个名字）：~~「你停下了自动模式」「自动模式完成：…」~~。气泡抬头「AI 自动 · 第 N 步」
 * 照旧（单子 order-fe-ai-modes 第 4 条点名留着）；快照的标签「全自动模式开始前」是后端写的，不在这里改。
 */
export function autoEndLine(end: AutoEnd): string {
  switch (end.kind) {
    case "done":
      return `全自动模式完成：${end.reason}`;
    case "max":
      return `到了最大步数（${end.steps} 步）`;
    case "stopped":
      return "你停下了全自动模式";
    case "failed":
      return `全自动模式出错停下：${end.message}`;
  }
}

/**
 * 替身这一步的拍板，**按给的先后一条一条做**：采纳走 `adoptForAi`（替 AI 按「应用」的那只手，同 `decide_proposals`），放弃走 `rejectForAi`
 * （同一处的「放弃」）。两只手都是登记表里没包的那只（会话里 `liveDeckOf(id).handle`）：锁着、字还没存上时它们本来就没有入口（`adopt` 是
 * `null`），这一层不另写一条写作品的路，也不另判一道锁。
 *
 * 每做一条之前问一次 `cancelled`：作者半路关了开关，剩下的不再替他按。
 *
 * 没做成的那几条照为什么分（`hands.report` 交回来的那一刻看那一条的入口：锁着 / 全局锁定开着）。
 */
export async function settleAutoDecisions(
  decisions: readonly AutoDecision[],
  hands: Omit<AiAdoptHands, "report">,
  cancelled: () => boolean,
): Promise<AutoTally> {
  let tally = NO_TALLY;
  for (const one of decisions) {
    if (cancelled()) break;
    /*
      后端已经做了的那一条（名单里的类）：不替它按，照它的结局记（书由会话那一头接，`decideForAuto`）。没成的按后端那一条的 code 分：锁着（`locked`）、只读锁定中
      （`readonly`）同这一头那只手挡下来的那两种说法，别的算没动。~~一律算「没动」~~——替身想着的那一拍作者锁上了那一章，后端采纳时撞上锁，气泡上成了「1 条没动」
      （第 4 批正文搬到后端以后 e2e `auto-mode.spec.ts`「替身还在想的时候作者锁上了这一章」现形；那一类以前走这一头的手，说「1 条锁着，没动」）。
    */
    if (one.result !== undefined && one.result !== null) {
      const { code } = one.result;
      tally = add(tally, one.result.adopted ? "adopted" : code === "locked" ? "locked" : code === "readonly" ? "globalLocked" : "other");
      continue;
    }
    /*
      这一条的结局：`missed` 是手交回来「没做成」时那一条为什么（锁着 / 全局锁定 / 别的），`landed` 是按下去之后落定那一下成没成。没登记、
      等到时、作者正对它落定，手都不按、也不报——`landed` 一直是 `null`，那几种也算没动。
    */
    const seen: { missed: MissKind | null; landed: boolean | null } = { missed: null, landed: null };
    const watched: AiAdoptHands = {
      ...hands,
      report: (itemId) => {
        const handle = hands.deckOf(itemId);
        seen.missed =
          handle?.lockedTitle === GLOBAL_LOCK_PROPOSAL_TITLE ? "globalLocked" : handle?.targetLocked === true ? "locked" : "other";
      },
      deckOf: (itemId) => {
        const handle = hands.deckOf(itemId);
        if (handle === null) return null;
        const { adopt, reject } = handle;
        return {
          ...handle,
          adopt: adopt === null ? null : (onEnd) => adopt((end) => {
            seen.landed = end.ok;
            onEnd?.(end);
          }),
          reject: reject === null ? null : (onEnd) => reject((end) => {
            seen.landed = end.ok;
            onEnd?.(end);
          }),
        };
      },
    };
    if (one.decision === "adopt") await adoptForAi([one.itemId], watched);
    else await rejectForAi([one.itemId], watched);
    const kind: keyof AutoTally = seen.missed ?? (seen.landed === true ? (one.decision === "adopt" ? "adopted" : "rejected") : "other");
    tally = add(tally, kind);
  }
  return tally;
}

/*
  跑着没有（作者点不了的那几颗读它）。圈子在协作栏那一格里，点不了的按钮散在侧栏的卡上、顶上的胶囊里、方向块上，中间隔着好几层不相干的组件，
  所以放一份模块里的小仓（同 `settings/store.ts` 那一种订阅）。页面刷新就是新的一份，从「没在跑」起。
  **按对话记**（不同对话同时回答，作者 11-16，单子 order-dual-run）：~~一次只有一处在跑（协作栏只挂一份）~~——每个协作标签一份协作格，A 跑着全自动时 B 的卡、胶囊照常按得下去
  （读的那一头按 `ThreadScope` 认，见 `threadScope.ts`）。开跑时没说是哪一条（`null`，测试里直接拨的那一种）算每一条都在跑。
*/
const autoThreads = new Set<string>();
const listeners = new Set<() => void>();
/** 开跑时没说是哪一条的那一格（算每一条都在跑）。 */
const ANY_THREAD = "";

/** 协作栏那一格开跑 / 停下时说一声：`threadId` 是它手上那一条。 */
export function setAutoRunning(next: boolean, threadId: string | null = null): void {
  const key = threadId ?? ANY_THREAD;
  if (autoThreads.has(key) === next) return;
  if (next) autoThreads.add(key);
  else autoThreads.delete(key);
  for (const listener of listeners) listener();
}

/** `threadId` 那一条在跑全自动；`null`：有没有任何一条在跑。 */
export function isAutoRunning(threadId: string | null = null): boolean {
  if (threadId === null) return autoThreads.size > 0;
  return autoThreads.has(threadId) || autoThreads.has(ANY_THREAD);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 自动模式正在跑：卡上、胶囊上的「应用」「放弃」，方向那几颗都照它灰掉。认这一片是哪条对话（`ThreadScope`）；外面没递就是「有没有任何一条在跑」。 */
export function useAutoRunning(): boolean {
  const scope = useThreadScope();
  const read = useCallback(() => isAutoRunning(scope), [scope]);
  return useSyncExternalStore(subscribe, read, read);
}
