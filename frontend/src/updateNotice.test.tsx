import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUpdateStatus } from "./api/update";
import { UpdateNotice } from "./UpdateNotice";

/*
  升级之后页面上提示一次（本地更新包自动升级，作者 10-27；单子 order-fe-auto-update 第 3 条）。回包形状照生成的 `UpdateStatus`（`GET /update/status`）；
  真后端那一头由 `backend/tests/test_updater.py` 的接口那一条、e2e `update-notice.spec.ts` 问。
*/

type Call = { method: string; url: string };

function stub(result: unknown, status = 200): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      if (url.endsWith("/update/status")) {
        return new Response(JSON.stringify({ result }), { status, headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/update/seen") && method === "POST") {
        return new Response(JSON.stringify({ seen: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

const RESULT = { fromVersion: "20261026-9102391", toVersion: "20261101-abcdef1", reason: null, at: "2026-11-01T10:00:00+00:00", seen: false };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("升级之后提示一次", () => {
  it.each([
    [{ ...RESULT, kind: "upgraded" }, "已经升级到 20261101-abcdef1（原来是 20261026-9102391）"],
    [{ ...RESULT, kind: "rolled_back", reason: "新版本 20261101-abcdef1 起不来：RuntimeError: boom" },
      "这次升级没成功，已经回到 20261026-9102391：新版本 20261101-abcdef1 起不来：RuntimeError: boom"],
    [{ ...RESULT, kind: "unused", toVersion: null, reason: "NavelStar-windows-x64-x.zip：这是给 Windows 的包" },
      "update 文件夹里的包没用上：NavelStar-windows-x64-x.zip：这是给 Windows 的包"],
  ])("%o → 那一句", async (result, text) => {
    stub(result);
    render(<UpdateNotice />);
    const notice = await screen.findByRole("status");
    expect(notice.textContent).toBe(`${text}知道了`);
    expect(notice.getAttribute("data-update-notice")).toBe((result as { kind: string }).kind);
  });

  it("「知道了」：卡收起，记成看过了（POST /update/seen），只发一次", async () => {
    const calls = stub({ ...RESULT, kind: "upgraded" });
    render(<UpdateNotice />);
    fireEvent.click(await screen.findByRole("button", { name: "知道了" }));
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", "/api/update/status"],
      ["POST", "/api/update/seen"],
    ]);
  });

  it("看过了、没有结果、读不到、形状认不出：什么都不画，也不发「看过了」", async () => {
    for (const [result, status] of [
      [{ ...RESULT, kind: "upgraded", seen: true }, 200],
      [null, 200],
      [{ ...RESULT, kind: "upgraded" }, 500],
      [{ ...RESULT, kind: "exploded" }, 200],
    ] as const) {
      const calls = stub(result, status);
      const view = render(<UpdateNotice />);
      await settle();
      expect(screen.queryByRole("status")).toBeNull();
      expect(calls.filter((call) => call.method === "POST")).toEqual([]);
      view.unmount();
    }
  });

  it("解析：缺 seen、版本不是字符串都不认", () => {
    expect(parseUpdateStatus({ result: { ...RESULT, kind: "upgraded" } })).not.toBeNull();
    expect(parseUpdateStatus({ result: { ...RESULT, kind: "upgraded", seen: undefined } })).toBeNull();
    expect(parseUpdateStatus({ result: { ...RESULT, kind: "upgraded", toVersion: 7 } })).toBeNull();
    expect(parseUpdateStatus({ result: null })).toBeNull();
  });
});
