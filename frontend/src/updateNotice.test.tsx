import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAppChangelog } from "./api/appVersion";
import { parseUpdateStatus } from "./api/update";
import { UpdateNotice, WHATS_NEW_LABEL } from "./UpdateNotice";

/*
  升级之后页面上提示一次（本地更新包自动升级，作者 10-27；单子 order-fe-auto-update 第 3 条）。回包形状照生成的 `UpdateStatus`（`GET /update/status`）；
  真后端那一头由 `backend/tests/test_updater.py` 的接口那一条、e2e `update-notice.spec.ts` 问。
*/

type Call = { method: string; url: string };

/** `GET /app/changelog` 缺省回什么：开发时那样，没有说明（升级提示不出「看看改了什么」）。 */
const NO_NOTES = { version: "20261101-abcdef1", changelog: "" };

function stub(result: unknown, status = 200, changelog: unknown = NO_NOTES): Call[] {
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
      if (url.endsWith("/app/changelog")) {
        return new Response(JSON.stringify(changelog), { status: 200, headers: { "Content-Type": "application/json" } });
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
    const gotIt = await screen.findByRole("button", { name: "知道了" });
    // 先等读说明那一条发出去再点（合并门槛 @99d87f1 查出）：那一条 GET 在卡画出来以后的 effect 里发，「知道了」的 POST 在点击处理里当场发，
    // 两条互不等待；门槛机器负载高时 effect 晚一拍，点得早就是 POST 在前。作者看到卡再点，说明早就读过了，这里照那个时机。
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/app/changelog"))).toBe(true));
    fireEvent.click(gotIt);
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    // 再放一拍才比整张单子：晚到的第二笔 POST 也要算进来（「只发一次」），waitFor 在第一笔到时就过了。
    await settle();
    // 升级成功那一种还读一次这一版的说明（EXP-BATCH46 第 2 条，看要不要出「看看改了什么」）；~~只有 status、seen 两笔~~。
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", "/api/update/status"],
      ["GET", "/api/app/changelog"],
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

/*
  「看看改了什么」（EXP-BATCH46 第 2 条，作者 12-08 批）：升级成功、这一版带着更新说明（`GET /app/changelog`）才出；点开是那份说明，用协作栏那套 Markdown 画
  （`agent/markdown.tsx`）。真后端那一头（包里那份怎么来、开发时为空）在 pytest `test_sample_book_and_changelog.py`、e2e `sample-changelog.spec.ts`。
*/
describe("看看改了什么", () => {
  const NOTES = {
    version: "20261101-abcdef1",
    changelog: "## 这一版\n\n- 书架上可以**打开示例书**了\n- 设置里多了「关于」\n",
  };

  it("升级成功、带着说明：「看看改了什么」在「知道了」左边；点开是那份说明（Markdown 画出来）；Esc 关上，提示卡还在、焦点回到那一颗", async () => {
    const calls = stub({ ...RESULT, kind: "upgraded" }, 200, NOTES);
    render(<UpdateNotice />);
    const link = await screen.findByRole("button", { name: WHATS_NEW_LABEL });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toBe(`已经升级到 20261101-abcdef1（原来是 20261026-9102391）${WHATS_NEW_LABEL}知道了`);

    fireEvent.click(link);
    const dialog = screen.getByRole("dialog", { name: "更新说明" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.textContent).toContain("版本 20261101-abcdef1");
    // Markdown 画出来了：标题是标题、粗体是粗体、列表是列表，井号、星号、减号不露在字里。
    expect(dialog.querySelector("h4, h5, h6")?.textContent).toBe("这一版");
    expect(dialog.querySelector("strong")?.textContent).toBe("打开示例书");
    expect(Array.from(dialog.querySelectorAll("li")).map((item) => item.textContent)).toEqual(["书架上可以打开示例书了", "设置里多了「关于」"]);
    expect(dialog.textContent).not.toMatch(/##|\*\*/);
    expect(document.activeElement).not.toBe(document.body);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "更新说明" })).toBeNull();
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(document.activeElement).toBe(link);
    // 开、关说明都不算「看过了」：作者照旧点「知道了」才记。
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("这一版没带说明（开发时，changelog 是空串）：不出那一颗", async () => {
    const calls = stub({ ...RESULT, kind: "upgraded" }, 200, NO_NOTES);
    render(<UpdateNotice />);
    await screen.findByRole("status");
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/app/changelog"))).toBe(true));
    await settle();
    expect(screen.queryByRole("button", { name: WHATS_NEW_LABEL })).toBeNull();
  });

  it.each(["rolled_back", "unused"])("%s（回到旧版本 / 包没用上）：不出那一颗，连说明都不去读", async (kind) => {
    const calls = stub({ ...RESULT, kind, reason: "原因" }, 200, NOTES);
    render(<UpdateNotice />);
    await screen.findByRole("status");
    await settle();
    expect(screen.queryByRole("button", { name: WHATS_NEW_LABEL })).toBeNull();
    expect(calls.filter((call) => call.url.endsWith("/app/changelog"))).toEqual([]);
  });

  it("解析：版本空的、说明不是字符串都不认", () => {
    expect(parseAppChangelog(NOTES)).toEqual(NOTES);
    expect(parseAppChangelog({ version: "dev", changelog: "" })).toEqual({ version: "dev", changelog: "" });
    expect(parseAppChangelog({ version: " ", changelog: "x" })).toBeNull();
    expect(parseAppChangelog({ version: "dev", changelog: null })).toBeNull();
    expect(parseAppChangelog(null)).toBeNull();
  });
});
