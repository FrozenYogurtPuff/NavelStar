import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_CHAT_URL, deleteRound, deleteThread, NavelStarAgent, probeModel, requestAutoStep, requestAutoStop } from "../agent/transport";
import { approveExternalHandoff, discardHandoff, recordHandoff, restoreHandoff, saveHandoff } from "./handoffs";
import { markUpdateSeen } from "./update";
import { WRITE_HEADER } from "./writeHeader";
import { request } from "./writes";

/*
  写请求都要带的那个头（单子 WRITEHEADER，后端 `backend/page_key.py` 的 `WRITE_HEADER`：不带就 403 `write_header`）。
  `attempt` 一处，加上不经 `attempt`、自己发写请求的每一处（报告里那张清单），各一条：拿掉哪一处的头，就是哪一条红。
  e2e 的浏览器不替页面带这个头（`playwright.config.ts` 的 `extraHTTPHeaders` 里没有它），漏了的那一处在 e2e 里是一笔 403。
*/

type Sent = { url: string; method: string; header: string | null; keepalive: boolean };

/** 记下每一笔请求的地址、方法、这个头的值。回包一律 200 `{}`：这里只看发出去的样子，回包认不认得出无所谓。 */
function recorder(): { sent: Sent[]; fetch: typeof fetch } {
  const sent: Sent[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      header: new Headers(init?.headers).get(WRITE_HEADER),
      keepalive: init?.keepalive === true,
    });
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { sent, fetch: fetchFn };
}

/** 只留写请求（有的函数前后还会读一下）。 */
const writes = (sent: Sent[]) => sent.filter((one) => one.method !== "GET" && one.method !== "HEAD");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api/writes.ts 的 attempt", () => {
  it("每一笔都带：普通写、关页那一下补发的 keepalive（`proposalEdits.ts` 的 `flushOnLeave` 走它）", async () => {
    const { sent, fetch } = recorder();
    vi.stubGlobal("fetch", fetch);
    await request("/work", "PATCH", { title: "改过" });
    await request("/change-items/i1/payload", "PUT", { payload: {} }, { keepalive: true });
    await request("/chapters/c1", "DELETE");
    expect(sent.map(({ method, header, keepalive }) => [method, header, keepalive])).toEqual([
      ["PATCH", "1", false],
      ["PUT", "1", true],
      ["DELETE", "1", false],
    ]);
  });
});

describe("不经 attempt 的写请求，各自带", () => {
  it("agent/transport.ts：协作栏这一轮（HttpAgent 的 requestInit）", async () => {
    const sent: Sent[] = [];
    const agent = new NavelStarAgent({
      url: AGENT_CHAT_URL,
      threadId: "chapter:c1",
      params: {
        threadId: "chapter:c1",
        focus: { kind: "chapter", id: "c1" },
        nowTimeId: null,
        contextText: "",
        includeRecap: false,
        once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null, auto: null },
      },
      fetch: async (url, init) => {
        sent.push({ url: String(url), method: String(init.method), header: new Headers(init.headers).get(WRITE_HEADER), keepalive: false });
        const events = [
          { type: "RUN_STARTED", threadId: "chapter:c1", runId: "r1" },
          { type: "RUN_FINISHED", threadId: "chapter:c1", runId: "r1" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });
    agent.addMessage({ id: "m1", role: "user", content: "沈砚是谁？" });
    await agent.runAgent();
    expect(sent.map(({ method, header }) => [method, header])).toEqual([["POST", "1"]]);
  });

  it("agent/transport.ts：探模型配没配（probeModel）不再是写请求（BACKUP2：只读的 GET /agent/model-status）", async () => {
    const { sent, fetch } = recorder();
    await probeModel(fetch);
    expect(sent).toHaveLength(1);
    expect(writes(sent)).toEqual([]);
  });

  it("agent/transport.ts：全自动模式走一步（requestAutoStep）", async () => {
    const { sent, fetch } = recorder();
    await requestAutoStep("t1", { goal: "写完这一章", runId: "auto-1", step: 1, maxSteps: null }, new AbortController().signal, fetch);
    expect(writes(sent).map(({ url, header }) => [url.endsWith("/auto-step"), header])).toEqual([[true, "1"]]);
  });

  it("agent/transport.ts：全自动模式停下（requestAutoStop，关页那一下也发的 keepalive）", async () => {
    const { sent, fetch } = recorder();
    await requestAutoStop("t1", "auto-1", fetch);
    expect(writes(sent).map(({ header, keepalive }) => [header, keepalive])).toEqual([["1", true]]);
  });

  it("agent/transport.ts：删整条对话、删一轮（collabDelete）", async () => {
    const { sent, fetch } = recorder();
    await deleteThread("t1", fetch);
    await deleteRound("t1", "r1", fetch);
    expect(writes(sent).map(({ method, header }) => [method, header])).toEqual([
      ["DELETE", "1"],
      ["DELETE", "1"],
    ]);
  });

  it("api/handoffs.ts：改交接单（saveHandoff）", async () => {
    const { sent, fetch } = recorder();
    await saveHandoff("t1", "h1", 2, {} as Parameters<typeof saveHandoff>[3], fetch);
    expect(writes(sent).map(({ method, header }) => [method, header])).toEqual([["PATCH", "1"]]);
  });

  it("api/handoffs.ts：放弃交接单（discardHandoff）", async () => {
    const { sent, fetch } = recorder();
    await discardHandoff("t1", "h1", fetch);
    expect(writes(sent).map(({ url, header }) => [url.endsWith("/discard"), header])).toEqual([[true, "1"]]);
  });

  it("api/handoffs.ts：恢复交接单（restoreHandoff）", async () => {
    const { sent, fetch } = recorder();
    await restoreHandoff("t1", "h1", fetch);
    expect(writes(sent).map(({ url, header }) => [url.endsWith("/restore"), header])).toEqual([[true, "1"]]);
  });

  it("api/handoffs.ts：批准外部的交接单（approveExternalHandoff）", async () => {
    const { sent, fetch } = recorder();
    await approveExternalHandoff("t1", "h1", 2, fetch);
    expect(writes(sent).map(({ url, header }) => [url.endsWith("/approve"), header])).toEqual([[true, "1"]]);
  });

  it("api/handoffs.ts：记一笔没进书的正文（recordHandoff）", async () => {
    const { sent, fetch } = recorder();
    await recordHandoff("t1", "h1", fetch);
    expect(writes(sent).map(({ url, header }) => [url.endsWith("/record"), header])).toEqual([[true, "1"]]);
  });

  it("api/update.ts：更新提示看过了（markUpdateSeen）", async () => {
    const { sent, fetch } = recorder();
    vi.stubGlobal("fetch", fetch);
    await markUpdateSeen();
    expect(sent.map(({ method, url, header }) => [method, url.endsWith("/update/seen"), header])).toEqual([["POST", true, "1"]]);
  });
});
