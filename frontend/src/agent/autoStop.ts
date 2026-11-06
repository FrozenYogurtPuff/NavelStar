import type { StoppedLanding } from "../session";
import { requestAutoStop, waitRunSettled } from "./transport";

/**
 * 作者点了停止以后，让后端收手、把后端已经写进书的那一份接进来（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop；合同 `contracts/auto-stop.json`）。
 *
 * 为什么要另发：前端掐断请求，后端不会因为断开停下——替身那一次照跑完、照把名单里的删除写进书；聊天停在 `decide_proposals` 写书那一下，那一笔在线程里
 * 照样写完。书改了、屏幕上那一章还在：接着写保存回 404，等满宽限期挂失败横条，那一笔一直在合并器里重发；刷新以后那一章没了。
 *
 * 两条路（`CollabThread` 调）：
 * - **全自动**（`stopAutoRun`）：发 stop（带这一次的 `runId`），等它回包，**一律接一次书**。`adopted` 只用来先记成已采纳——~~只在 `adopted` 不空时
 *   接~~：回包已经发出去、前端掐断时还没收到的那一步不在 `adopted` 里（合同 `stop.adopted`、be 报告「留下的」第 1 条），只有停下以后照样接书才堵得住。
 * - **聊天**（`landStoppedRound`）：等这一轮在后端收完（`settled`），这一轮 AI 采纳了、这一格还没接的那几条照 `landAiAdoptions` 那一套接。
 *
 * 后端没答话（换网、出错、等过了头）：隔 `STOP_RETRY_MS` 再问一次，还是不答就照样接一次书兜底——~~什么都不做~~。
 */

/** 后端没答话时隔多久再问一次（换网那一下通常一两秒就好了）。 */
export const STOP_RETRY_MS = 2_000;

/** 接书那只手（`session.landAfterStop`）。 */
export type LandAfterStop = (adopted: readonly string[], how: StoppedLanding) => unknown;

export type StopHands = {
  readonly request: typeof requestAutoStop;
  readonly wait: typeof waitRunSettled;
  readonly sleep: (ms: number) => Promise<void>;
};

const realHands: StopHands = {
  request: requestAutoStop,
  wait: waitRunSettled,
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/** 接书那一下出了错也不往外抛：停下这件事在后台走完，没有人等它。 */
async function landQuietly(land: LandAfterStop, adopted: readonly string[], how: StoppedLanding): Promise<void> {
  try {
    await land(adopted, how);
  } catch (error) {
    console.warn("停下以后接书没成", error);
  }
}

/** 全自动停下（作者关掉 / 点停止、这一格卸了）：发 stop，等回包，一律接一次书。没答话就再问一次，还不答照样接。 */
export async function stopAutoRun(threadId: string, runId: string, land: LandAfterStop, hands: StopHands = realHands): Promise<void> {
  let answered = await hands.request(threadId, runId);
  if (answered.kind === "failed") {
    console.warn("全自动停下：stop 没回来，过一会儿再问一次", answered.detail);
    await hands.sleep(STOP_RETRY_MS);
    answered = await hands.request(threadId, runId);
  }
  if (answered.kind === "ok") {
    await landQuietly(land, answered.value.adopted, { always: true, ahead: true });
    return;
  }
  console.warn("全自动停下：stop 还是没回来，照样接一次书", answered.detail);
  await landQuietly(land, [], { always: true, ahead: false });
}

/**
 * 聊天里点了「停止回复」：等这一轮在后端收完（连同作者停下时还在线程里写书的那一笔），这一轮 AI 采纳成了、这一格还没接的（`landed` 里没有的）接一次书。
 * 没答话就再问一次，还不答照样接一次书兜底。
 */
export async function landStoppedRound(
  threadId: string,
  runId: string,
  landed: () => ReadonlySet<string>,
  land: LandAfterStop,
  hands: StopHands = realHands,
): Promise<void> {
  let answered = await hands.wait(threadId, runId);
  if (answered.kind === "failed") {
    console.warn("停止回复：等这一轮收完没回来，过一会儿再问一次", answered.detail);
    await hands.sleep(STOP_RETRY_MS);
    answered = await hands.wait(threadId, runId);
  }
  if (answered.kind === "failed") {
    console.warn("停止回复：等这一轮收完还是没回来，照样接一次书", answered.detail);
    await landQuietly(land, [], { always: true, ahead: false });
    return;
  }
  const seen = landed();
  const fresh = answered.value.adopted.filter((itemId) => !seen.has(itemId));
  if (fresh.length > 0) await landQuietly(land, fresh, { always: false, ahead: true });
}
