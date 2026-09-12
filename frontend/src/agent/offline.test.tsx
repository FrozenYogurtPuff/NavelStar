import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { API_BASE } from "../api/client";
import { CollabThread } from "./CollabThread";

/**
 * 硬验收一：**除本机后端外零外发请求。**
 *
 * `@assistant-ui/react` 的依赖树里有 `assistant-cloud`（`npm ls assistant-cloud`
 * 看得到，0.1.42），而 `08-14` PRD 写明「应用不建设使用遥测或自动崩溃上报」。
 * 一个库带着云端 SDK 进来，最坏的情况不是它报错，而是它**安安静静地**发一条
 * 出去——断网时那条请求失败得无声无息，联网时它成功得同样无声无息。
 *
 * 所以这里不看「有没有报错」，而是把浏览器能往外发东西的**每一条路**都换成
 * 记录器：`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、
 * `navigator.sendBeacon`、以及拿 `new Image().src` 当信标的那种老办法。
 *
 * 这条检查怎么才会红：
 *
 * - 有任何一条请求的地址不是以 `/api` 开头 → 红（并且报出那条地址）。
 * - 除 `fetch` 之外的任何一条通道被碰过 → 红。
 * - **一条请求都没发生 → 也红**。没有下界的话，把探测和读历史都删掉，这个测试
 *   会变成「什么都没发生，所以什么都没外发」——一个永远说是的步骤。
 */

type Outbound = { channel: string; url: string };

function trapOutbound(): Outbound[] {
  const seen: Outbound[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push({ channel: "fetch", url });
      if (url.includes("/agent/threads/")) {
        return new Response(JSON.stringify({ rounds: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (init?.body === undefined || init.body === null) {
        // 空请求体 —— 探测。配了模型时服务端在这里答 400。
        return new Response(
          JSON.stringify({ detail: "request body must be non-empty JSON" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      // 让这一轮**跑完**。跑一半失败的话，失败路径上有没有外发请求就没被测到。
      const events = [
        { type: "RUN_STARTED", threadId: "chapter:c1", runId: "r1" },
        { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "好。" },
        { type: "TEXT_MESSAGE_END", messageId: "am1" },
        { type: "RUN_FINISHED", threadId: "chapter:c1", runId: "r1" },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }),
  );

  class TrappedXhr {
    open(_method: string, url: string) {
      seen.push({ channel: "XMLHttpRequest", url: String(url) });
    }
    send() {}
    setRequestHeader() {}
    addEventListener() {}
    abort() {}
  }
  vi.stubGlobal("XMLHttpRequest", TrappedXhr);

  class TrappedSocket {
    constructor(url: string) {
      seen.push({ channel: "WebSocket", url: String(url) });
    }
    close() {}
    addEventListener() {}
    send() {}
  }
  vi.stubGlobal("WebSocket", TrappedSocket);

  class TrappedEventSource {
    constructor(url: string) {
      seen.push({ channel: "EventSource", url: String(url) });
    }
    close() {}
    addEventListener() {}
  }
  vi.stubGlobal("EventSource", TrappedEventSource);

  vi.stubGlobal("navigator", {
    ...globalThis.navigator,
    sendBeacon: (url: string) => {
      seen.push({ channel: "sendBeacon", url: String(url) });
      return true;
    },
  });

  // `new Image().src = "https://…/pixel.gif"` 是最老的一条遥测路子，也是唯一
  // 一条不经过上面任何一个全局对象的。
  class TrappedImage {
    set src(url: string) {
      seen.push({ channel: "Image", url: String(url) });
    }
  }
  vi.stubGlobal("Image", TrappedImage);

  return seen;
}

function isLocalBackend(url: string): boolean {
  return url.startsWith(API_BASE);
}

describe("断网启动：除本机后端外零外发请求", () => {
  it("打开对话面，发一轮，全程只碰本机后端", async () => {
    const seen = trapOutbound();

    render(
      <CollabThread
        focus={{ kind: "chapter", id: "c1" }}
        threadId="chapter:c1"
        focusLabel="第三章"
        contextText="【正在参考】"
        nowTimeId={null}
        lookupChapterName={() => null}
        lookupTimePointTitle={() => null}
        lookupCardLabel={() => null}
        lookupBeatTitle={() => null}
        lookupPlanNodeDescendantCount={() => null}
        onFlushWrites={() => {}}
      />,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByLabelText("对这一章说点什么"), {
      target: { value: "说点什么" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 挂载时那两条之外，assistant-cloud 常见的是延迟一拍才发的那种。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // 下界：一条都没发生的话，下面那条断言是对空集合成立的。
    expect(seen.length).toBeGreaterThanOrEqual(2);

    const foreign = seen.filter((call) => call.channel !== "fetch" || !isLocalBackend(call.url));
    expect(foreign).toEqual([]);
  });

  it("这条检查认得出一条外发请求", () => {
    // 反过来验一次：同一套判据放一条云端地址进去，必须挑出来。不然上面那条
    // 「foreign 为空」只是在说「我根本没去找」。
    const seen: Outbound[] = [
      { channel: "fetch", url: `${API_BASE}/agent/chat` },
      { channel: "fetch", url: "https://api.assistant-ui.com/v1/threads" },
      { channel: "sendBeacon", url: `${API_BASE}/telemetry` },
    ];
    const foreign = seen.filter((call) => call.channel !== "fetch" || !isLocalBackend(call.url));
    expect(foreign.map((call) => call.url)).toEqual([
      "https://api.assistant-ui.com/v1/threads",
      `${API_BASE}/telemetry`,
    ]);
  });
});
