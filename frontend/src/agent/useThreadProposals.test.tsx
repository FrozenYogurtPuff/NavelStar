import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView, ChangeStatus } from "../api/writes";
import { useThreadProposals } from "./useThreadProposals";

/*
 * 导航条读提议状态的那一头（D25）：读的是服务端的条目状态；`version` 涨了才重读；不挂的时候一条请求都不发；
 * 读不回来留着上一份。
 */

const SET: ChangeSetView = {
  id: "s1",
  threadId: "chapter:c1",
  roundId: "r1",
  createdAt: "2026-09-15T00:00:00Z",
  status: "pending",
};

function item(id: string, status: ChangeStatus): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "锚点" },
    payload: { text: "新文" },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: "锚点" },
    variantGroup: id,
    variantIndex: 1,
    editedByAuthor: false,
    status,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 服务端那一份：`items` 由测试随时改；`failing` 为真时条目那一条回 500。 */
function stubServer(items: ChangeItemView[]) {
  const state = { items, failing: false, calls: [] as string[] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      state.calls.push(url);
      if (url.includes("/items")) return state.failing ? json(500, { detail: "boom" }) : json(200, state.items);
      if (url.includes("/change-sets")) return json(200, [SET]);
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return state;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("导航条读提议状态", () => {
  it("读的是服务端的条目状态", async () => {
    stubServer([item("i1", "pending"), item("i2", "adopted")]);
    const { result } = renderHook(() => useThreadProposals("chapter:c1", 0, true));
    await waitFor(() => expect(result.current?.get("i1")).toBe("pending"));
    expect(result.current?.get("i2")).toBe("adopted");
  });

  it("`version` 涨了才重读——作者在卡上应用了一条，琥珀点跟着灭；没涨就不读", async () => {
    const server = stubServer([item("i1", "pending")]);
    const { result, rerender } = renderHook(({ version }) => useThreadProposals("chapter:c1", version, true), {
      initialProps: { version: 0 },
    });
    await waitFor(() => expect(result.current?.get("i1")).toBe("pending"));
    const readsBefore = server.calls.length;

    rerender({ version: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(server.calls.length).toBe(readsBefore);

    server.items = [item("i1", "adopted")];
    rerender({ version: 1 });
    await waitFor(() => expect(result.current?.get("i1")).toBe("adopted"));
    expect(server.calls.length).toBeGreaterThan(readsBefore);
  });

  it("不挂的时候一条请求都不发", async () => {
    const server = stubServer([item("i1", "pending")]);
    const { result } = renderHook(() => useThreadProposals("chapter:c1", 0, false));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(server.calls).toEqual([]);
    expect(result.current).toBeNull();
  });

  it("读不回来留着上一份，不把琥珀点一起清掉", async () => {
    const server = stubServer([item("i1", "pending")]);
    const { result, rerender } = renderHook(({ version }) => useThreadProposals("chapter:c1", version, true), {
      initialProps: { version: 0 },
    });
    await waitFor(() => expect(result.current?.get("i1")).toBe("pending"));

    server.failing = true;
    const readsBefore = server.calls.length;
    rerender({ version: 1 });
    await waitFor(() => expect(server.calls.length).toBeGreaterThan(readsBefore));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current?.get("i1")).toBe("pending");
  });
});
