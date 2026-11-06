import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `tests/test_auto_stop_contract.py` 拿代码真造的回包比的是同一个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule（同 adoptCases.contract.test.ts）。
import contractRaw from "../../../contracts/auto-stop.json?raw";
import { API_BASE } from "../api/client";
import { AUTHOR_STOPPED, parseAutoStepReply } from "./autoMode";
import {
  AUTO_STOP_WAIT_SECONDS,
  autoStopUrl,
  parseAutoStopReply,
  parseRunSettled,
  requestAutoStop,
  RUN_SETTLE_WAIT_SECONDS,
  runSettledUrl,
  waitRunSettled,
} from "./transport";

/**
 * 点了「停止」那一套（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop）——前端这一侧认的几样名字等于 `contracts/auto-stop.json`：stop 的路径、方法、体、
 * 回包几格，「这一步是作者停的」怎么认，聊天那一路等这一轮收完的接口、回包几格，两边各等几秒。
 *
 * 打法照 `adoptCases.contract.test.ts`：读合同正文，拿产品代码真拼的请求、真认的回包比。只改合同（改个名）红在这里；只改代码红在这里，也红在
 * `auto-stop.test.tsx` / `auto-mode.test.tsx` 那几条行为测试（那几份写死了字、不读合同）。
 */

type Contract = {
  stop: { method: string; path: string; body: string[]; response: string[]; waitSeconds: number };
  stoppedStep: { nextKind: string; reason: string; droppedWhy: string };
  settled: { method: string; path: string; response: string[]; waitSeconds: number };
};

const contract = JSON.parse(contractRaw) as Contract;

/** 合同里路径那两格的占位。拼出来的 URL 里把这两个记号换回去，再去掉 `/api` 那一头，就是合同那种写法。 */
const THREAD_MARK = "thread-mark";
const RUN_MARK = "run-mark";
const pathOf = (url: string) =>
  url.replace(API_BASE, "").replace(`/${encodeURIComponent(THREAD_MARK)}/`, "/{thread_id}/").replace(`/${encodeURIComponent(RUN_MARK)}/`, "/{run_id}/");

/** 回包里每一格的样值（按合同那一格的名字取；合同改了名，这里取不到，认的那一头就不认）。 */
const SAMPLE: Record<string, unknown> = { stopped: true, adopted: ["item-1"], runId: RUN_MARK, settled: true };
const replyOf = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, SAMPLE[key]]));

type Seen = { url: string; method: string; body: unknown };

/** 记下产品那一头真发出去的那一次，照给的回包答。 */
function recorder(reply: unknown): { seen: Seen[]; fetch: typeof fetch } {
  const seen: Seen[] = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body)),
    });
    return new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { seen, fetch: fake };
}

describe("stop（全自动模式里点停止）", () => {
  it("路径、方法、体就是合同那几样", async () => {
    expect(pathOf(autoStopUrl(THREAD_MARK))).toBe(contract.stop.path);
    const { seen, fetch } = recorder(replyOf(contract.stop.response));
    await requestAutoStop(THREAD_MARK, RUN_MARK, fetch);
    expect(seen).toHaveLength(1);
    expect(pathOf(seen[0].url)).toBe(contract.stop.path);
    expect(seen[0].method).toBe(contract.stop.method.toUpperCase());
    expect(Object.keys(seen[0].body as Record<string, unknown>).sort()).toEqual([...contract.stop.body].sort());
    expect(seen[0].body).toEqual(Object.fromEntries(contract.stop.body.map((key) => [key, RUN_MARK])));
  });

  it("回包：合同那几格齐了才认（认出停下之前写进书的那几条），少哪一格都不认", async () => {
    expect(parseAutoStopReply(replyOf(contract.stop.response))).toEqual({ adopted: ["item-1"] });
    for (const missing of contract.stop.response) {
      expect(parseAutoStopReply(replyOf(contract.stop.response.filter((key) => key !== missing))), `少了 ${missing}`).toBeNull();
    }
    const { fetch } = recorder(replyOf(contract.stop.response));
    expect(await requestAutoStop(THREAD_MARK, RUN_MARK, fetch)).toEqual({ kind: "ok", value: { adopted: ["item-1"] } });
  });

  it("等几秒同后端那一头（waitSeconds）", () => {
    expect(AUTO_STOP_WAIT_SECONDS).toBe(contract.stop.waitSeconds);
  });
});

describe("停下的那一步（stoppedStep）", () => {
  it("作者停的那一种叫合同那个名字；auto-step 回包 / 读回来的那一步里带着它，这一头认得出（不当成认不出的回包）", () => {
    expect(AUTHOR_STOPPED).toBe(contract.stoppedStep.nextKind);
    const reply = parseAutoStepReply({
      runId: "auto-1",
      step: 2,
      decisions: [],
      dropped: [{ itemId: "item-2", why: contract.stoppedStep.droppedWhy }],
      next: { kind: contract.stoppedStep.nextKind, reason: contract.stoppedStep.reason },
    });
    expect(reply?.next).toEqual({ kind: AUTHOR_STOPPED, reason: contract.stoppedStep.reason });
    expect(reply?.dropped).toEqual([{ itemId: "item-2", why: contract.stoppedStep.droppedWhy }]);
  });
});

describe("settled（聊天停下以后等这一轮收完）", () => {
  it("路径、方法就是合同那两样；runId 照原样放进路径", async () => {
    expect(pathOf(runSettledUrl(THREAD_MARK, RUN_MARK))).toBe(contract.settled.path);
    const { seen, fetch } = recorder(replyOf(contract.settled.response));
    await waitRunSettled(THREAD_MARK, RUN_MARK, fetch);
    expect(seen).toHaveLength(1);
    expect(pathOf(seen[0].url)).toBe(contract.settled.path);
    expect(seen[0].method).toBe(contract.settled.method.toUpperCase());
    expect(seen[0].body).toBeUndefined();
  });

  it("回包：合同那几格齐了才认（认出这一轮 AI 采纳了的那几条），少哪一格都不认", async () => {
    expect(parseRunSettled(replyOf(contract.settled.response))).toEqual({ runId: RUN_MARK, settled: true, adopted: ["item-1"] });
    for (const missing of contract.settled.response) {
      expect(parseRunSettled(replyOf(contract.settled.response.filter((key) => key !== missing))), `少了 ${missing}`).toBeNull();
    }
    const { fetch } = recorder(replyOf(contract.settled.response));
    expect(await waitRunSettled(THREAD_MARK, RUN_MARK, fetch)).toEqual({ kind: "ok", value: { runId: RUN_MARK, settled: true, adopted: ["item-1"] } });
  });

  it("等几秒同后端那一头（waitSeconds）", () => {
    expect(RUN_SETTLE_WAIT_SECONDS).toBe(contract.settled.waitSeconds);
  });
});
