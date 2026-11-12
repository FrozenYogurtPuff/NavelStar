import { AGUIError } from "@ag-ui/client";
import { describe, expect, it } from "vitest";
// 合同正文：仓库根 contracts/ 下那一份，后端 `backend/tests/test_run_errors.py` 读同一个文件逐字比。
import contractRaw from "../../../contracts/run-errors.json?raw";
import { GENERIC_FAILURE_SENTENCE } from "../history/versions";
import {
  classifyChatFailure,
  classifyRunError,
  classifyRunFailure,
  notEventStream,
  RUN_ERROR_SENTENCES,
  STREAM_INTERRUPTED_SENTENCE,
  STREAM_MALFORMED_SENTENCE,
  UNKNOWN_FAILURE_PREFIX,
  UNKNOWN_FAILURE_REMEDY,
  UNREACHABLE_REMEDY,
  UNREACHABLE_SENTENCE,
  type ChatFailure,
} from "./errors";
import { AGENT_CHAT_URL, makeChatFetch } from "./transport";

/**
 * 一轮出错时说人话（作者 10-21 转来的使用意见第 5 条：「出错时把原因说成人话」）——前端这一侧：照 `RUN_ERROR` 的 code 摆那一句、校验器报的流格式错
 * 认成「格式乱了」、认不出的摆原文；原文收进 `detail`（界面上的「详情」）；「一直这样就先看看后端还在不在」只有连不上后端那一类说。
 */

const contract = JSON.parse(contractRaw) as {
  backend: Record<string, string>;
  frontend: {
    stream_malformed: { message: string; remedy: null };
    backend_unreachable: { message: string; remedy: string };
    stream_interrupted: { message: string; remedy: string };
    unknown: { prefix: string; remedy: string };
  };
};

// 单 copy-pass B 段：~~后端还在不在~~（合同 frontend 那几句同一笔改）。
const CHECK_THE_BACKEND = "本机服务是否在运行";

describe("几句话和合同逐字一样（contracts/run-errors.json）", () => {
  it("后端那几类", () => {
    expect(RUN_ERROR_SENTENCES).toEqual(contract.backend);
  });

  it("前端那几类", () => {
    expect(STREAM_MALFORMED_SENTENCE).toBe(contract.frontend.stream_malformed.message);
    expect([UNREACHABLE_SENTENCE, UNREACHABLE_REMEDY]).toEqual([
      contract.frontend.backend_unreachable.message,
      contract.frontend.backend_unreachable.remedy,
    ]);
    expect([UNKNOWN_FAILURE_PREFIX, UNKNOWN_FAILURE_REMEDY]).toEqual([contract.frontend.unknown.prefix, contract.frontend.unknown.remedy]);
    expect([STREAM_INTERRUPTED_SENTENCE, UNREACHABLE_REMEDY]).toEqual([
      contract.frontend.stream_interrupted.message,
      contract.frontend.stream_interrupted.remedy,
    ]);
  });
});

describe("流里那一条 RUN_ERROR", () => {
  it.each(Object.entries(RUN_ERROR_SENTENCES))("code %s → 那一句，原文进详情", (code, sentence) => {
    const failure = classifyRunError({ type: "RUN_ERROR", code, message: sentence, rawEvent: { detail: "error=X status=401 detail=原文" } } as never);
    expect(failure).toEqual({ kind: code, message: sentence, remedy: null, disablesChat: false, detail: "error=X status=401 detail=原文" });
  });

  it("认不出的 code、没有 code：英文原话不上屏（单 copy-pass A 段补 2）——通用一句，原话进详情；不说「看看后端还在不在」", () => {
    for (const event of [{ message: "Unsupported parameter: 'top_k'" }, { message: "Unsupported parameter: 'top_k'", code: "something_new" }]) {
      const failure = classifyRunError(event);
      expect(failure.kind).toBe("other");
      expect(failure.message).toBe(GENERIC_FAILURE_SENTENCE);
      expect(failure.remedy).toBeNull();
      expect(failure.detail).toBe("Unsupported parameter: 'top_k'");
    }
  });

  it("认不出的 code，原话是中文：照旧摆原文", () => {
    const failure = classifyRunError({ message: "参数不对：top_k", code: "something_new" });
    expect(failure.message).toBe(`${UNKNOWN_FAILURE_PREFIX}参数不对：top_k`);
    expect(failure.remedy).toBe(UNKNOWN_FAILURE_REMEDY);
  });
});

describe("onError 里认的那几种", () => {
  it("校验器的 AGUIError → 格式乱了，原话进详情", () => {
    const message = "Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID 'call_1'. Start a tool call with 'TOOL_CALL_START' first.";
    expect(classifyRunFailure(new AGUIError(message), (error) => error instanceof AGUIError)).toEqual({
      kind: "stream_malformed",
      message: STREAM_MALFORMED_SENTENCE,
      remedy: null,
      disablesChat: false,
      detail: message,
    });
    // 认不出类（同一份包装了两份）时照话认。
    expect(classifyRunFailure(new Error("First event must be 'RUN_STARTED'"), () => false).kind).toBe("stream_malformed");
  });

  it("别的认不出、原话是英文：通用一句，原话进详情（单 copy-pass A 段补 2）；不说「看看后端还在不在」", () => {
    const failure = classifyRunFailure(new Error("network error"), () => false);
    expect(failure).toEqual({
      kind: "other",
      message: GENERIC_FAILURE_SENTENCE,
      remedy: null,
      disablesChat: false,
      detail: "network error",
    });
  });

  it("别的认不出、原话是中文：照旧摆原文", () => {
    const failure = classifyRunFailure(new Error("半路断了"), () => false);
    expect(failure).toEqual({
      kind: "other",
      message: `${UNKNOWN_FAILURE_PREFIX}半路断了`,
      remedy: UNKNOWN_FAILURE_REMEDY,
      disablesChat: false,
      detail: null,
    });
  });
});

describe("连不上后端：只有这一类说「一直这样就先看看后端还在不在」", () => {
  it.each([
    ["请求没发出去", null, null],
    ["vite 反代说后端不在", 503, { error: "backend_unreachable", detail: "connect ECONNREFUSED 127.0.0.1:8000" }],
    ["网关 502", 502, null],
    ["网关 504", 504, null],
  ] as const)("%s", (_name, status, body) => {
    const failure = classifyChatFailure(status, body);
    expect([failure.kind, failure.message, failure.remedy]).toEqual(["unreachable", UNREACHABLE_SENTENCE, UNREACHABLE_REMEDY]);
  });

  it("写入排队冲突那种 503 不是连不上", () => {
    expect(classifyChatFailure(503, { error: "write_busy", detail: "另一笔写入还没完" }).kind).toBe("other");
  });

  it("2xx 却是网页、JSON：同连不上；流、没写类型的不算", () => {
    expect(notEventStream("text/html; charset=utf-8")?.kind).toBe("unreachable");
    expect(notEventStream("application/json")?.detail).toBe("返回的内容不是对话流（application/json）。");
    expect(notEventStream("text/event-stream")).toBeNull();
    expect(notEventStream("text/plain;charset=UTF-8")).toBeNull();
    expect(notEventStream(null)).toBeNull();
  });

  it("别的每一类都不说这一句", () => {
    const others: ChatFailure[] = [
      ...Object.entries(RUN_ERROR_SENTENCES).map(([code, message]) => classifyRunError({ code, message })),
      classifyRunError({ message: "boom" }),
      classifyRunFailure(new AGUIError("Cannot send event type 'CUSTOM'"), () => true),
      classifyRunFailure(new Error("boom"), () => false),
      classifyChatFailure(409, { detail: "服务端拒绝了这次协作请求" }),
      classifyChatFailure(500, null),
    ];
    // 这个词确实在连不上那一句里（不然下面那条否定式扫到什么都说合规）。
    expect(UNREACHABLE_REMEDY).toContain(CHECK_THE_BACKEND);
    for (const failure of others) {
      expect(`${failure.message}${failure.remedy ?? ""}`, failure.kind).not.toContain(CHECK_THE_BACKEND);
    }
  });
});

function sse(events: readonly object[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("makeChatFetch 在流里截到 RUN_ERROR", () => {
  it("报那一类，流原样往下交", async () => {
    const events = [
      { type: "RUN_STARTED", threadId: "t", runId: "r" },
      { type: "RUN_ERROR", code: "empty_reply", message: RUN_ERROR_SENTENCES.empty_reply, rawEvent: { detail: "Streamed response ended without content or tool calls" } },
    ];
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch((failure) => seen.push(failure), async () => sse(events));
    const response = await wrapped(AGENT_CHAT_URL, {});
    expect(await response.text()).toBe(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
    expect(seen).toEqual([
      { kind: "empty_reply", message: RUN_ERROR_SENTENCES.empty_reply, remedy: null, disablesChat: false, detail: "Streamed response ended without content or tool calls" },
    ]);
  });

  it("一块里只来了半条、下一块才来另一半，照样截得到", async () => {
    const text = `data: ${JSON.stringify({ type: "RUN_STARTED", threadId: "t", runId: "r" })}\n\ndata: ${JSON.stringify({ type: "RUN_ERROR", code: "provider_auth", message: "x" })}\n\n`;
    const cut = text.length - 20;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text.slice(0, cut)));
        controller.enqueue(new TextEncoder().encode(text.slice(cut)));
        controller.close();
      },
    });
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch((failure) => seen.push(failure), async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    expect(await (await wrapped(AGENT_CHAT_URL, {})).text()).toBe(text);
    expect(seen.map((failure) => failure.kind)).toEqual(["provider_auth"]);
  });

  it("2xx 回的是一页网页：报连不上，不往流里认", async () => {
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch(
      (failure) => seen.push(failure),
      async () => new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    );
    await wrapped(AGENT_CHAT_URL, {});
    expect(seen.map((failure) => [failure.kind, failure.remedy])).toEqual([["unreachable", UNREACHABLE_REMEDY]]);
  });
});

/** 先吐一块，再在读下一块时抛 `error`（流到一半连接断了的样子）。 */
function brokenAfterFirstChunk(error: Error): Response {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "RUN_STARTED", threadId: "t", runId: "r" })}\n\n`));
        return;
      }
      controller.error(error);
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("流到一半连接断了（CONTROL 10-21 定：算连不上后端那一类）", () => {
  it("读的那一下抛了：报「连接中途断了」，补救是「看看后端还在不在」，原话进详情；已经到的那一块照样往下交", async () => {
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch((failure) => seen.push(failure), async () => brokenAfterFirstChunk(new TypeError("network error")));
    const reader = (await wrapped(AGENT_CHAT_URL, {})).body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("RUN_STARTED");
    await expect(reader.read()).rejects.toThrow("network error");
    expect(seen).toEqual([
      { kind: "unreachable", message: STREAM_INTERRUPTED_SENTENCE, remedy: UNREACHABLE_REMEDY, disablesChat: false, detail: "TypeError: network error" },
    ]);
    expect(`${seen[0].message}${seen[0].remedy}`).toBe("连接中断。请重试；如果一直出现，请检查本机服务是否在运行。");
  });

  it("作者点了停止（请求被 abort）不算", async () => {
    const seen: ChatFailure[] = [];
    const stop = new AbortController();
    const wrapped = makeChatFetch((failure) => seen.push(failure), async () => brokenAfterFirstChunk(new DOMException("aborted", "AbortError")));
    const reader = (await wrapped(AGENT_CHAT_URL, { signal: stop.signal })).body!.getReader();
    await reader.read();
    stop.abort();
    await expect(reader.read()).rejects.toThrow();
    expect(seen).toEqual([]);
  });
});
