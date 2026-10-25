import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { API_BASE } from "../api/client";
import { indexStatus } from "./indexStatus.fixture";
import { organizerStatus } from "./organizerStatus.fixture";
import { SettingsModal } from "./SettingsModal";

/**
 * 硬验收一，落在设置面板这一格上：**除本机后端外零外发请求。**
 *
 * `agent/offline.test.tsx` 管的是对话面。设置面板要单独再验一遍，因为它是整个
 * 应用里唯一一处**手里有服务商地址、也有 API key** 的界面——「既然 Base URL 和
 * key 都在手上，直接 `fetch(baseUrl + "/models")` 岂不是少一跳」是一个每次读到
 * 这段代码都会重新冒出来的念头。它错在两件事上：
 *
 * 1. 那一跳会把作者的明文 key 从**浏览器**发给第三方，而 §5 说明文只活在发给
 *    本机后端的那一次请求体里；
 * 2. 拉取失败的四句人话是后端分的，绕过后端就等于前端自己再编一套。
 *
 * 和对话面那条一样，这里把浏览器能往外发东西的每一条路都换成记录器，而不是只看
 * `fetch`：一条静悄悄发出去的信标不会报错，联网时它成功得同样无声无息。
 */

type Outbound = { channel: string; url: string };

const PROVIDER_BASE = "https://api.example.com/v1";
const PLAINTEXT = "sk-live-0123456789abcdef";

/**
 * 一档，还没配 key——这正是作者第一次打开设置时的样子，也是这条测试要走的那一遍：
 * 填地址、填 key、拉模型、保存。
 */
const STORED = {
  models: [],
  model: null,
  modelStatus: { usable: false, reason: "这本书还没有选择模型" },
  embeddingModel: null,
  embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  reasoningEffort: null,
  configPath: "/Users/an/.config/navelstar/settings.json",
  profiles: [
    {
      id: "profile-1",
      name: "默认档案",
      baseUrl: PROVIDER_BASE,
      apiKey: { configured: false, hint: null },
      enabledModels: [],
      availableModels: [],
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function trapOutbound(): Outbound[] {
  const seen: Outbound[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push({ channel: "fetch", url });
      if (url.endsWith("/settings/provider/models")) return json(200, { models: ["gpt-4o-mini"] });
      if (url.endsWith("/settings/provider")) return json(200, { saved: true });
      if (url.endsWith("/settings/model")) return json(200, STORED);
      // 面板最下面那一段挂上去就读一次索引状态——它也走本机后端，和上面几条一样。
      if (url.endsWith("/search/index")) return json(200, indexStatus());
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      // 打到这儿说明有人绕过了本机后端。**不抛**：抛出去会被当成一次普通的
      // 失败吞掉，而下面那条断言要的是把地址原样报出来。
      return json(200, { models: [] });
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

describe("设置面板：填了服务商地址和 key，也只跟本机后端说话", () => {
  it("拉模型、保存，全程一条都没出本机", async () => {
    const seen = trapOutbound();
    render(<SettingsModal onClose={() => {}} />);

    // 点开那一档、按「编辑档案」：地址和 key 只在「编辑」里填得进（2026-10-04）。
    fireEvent.click(await screen.findByRole("radio", { name: "默认档案" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    const baseUrl = await screen.findByLabelText("Base URL");
    fireEvent.change(baseUrl, { target: { value: PROVIDER_BASE } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: PLAINTEXT } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByLabelText("启用哪些模型")).toBeInTheDocument());

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 延迟一拍才发的那种。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // 下界：一条都没发生的话，下面那条断言对空集合成立，这个测试就变成了
    // 「什么都没做，所以什么都没外发」。读一次 + 拉一次 + 存一次 + 再读一次。
    expect(seen.length).toBeGreaterThanOrEqual(4);

    const foreign = seen.filter((call) => call.channel !== "fetch" || !isLocalBackend(call.url));
    expect(foreign).toEqual([]);
    // 说得更死一点：服务商那个地址，浏览器一次都没直接碰过。
    expect(seen.filter((call) => call.url.startsWith(PROVIDER_BASE))).toEqual([]);
  });
});
