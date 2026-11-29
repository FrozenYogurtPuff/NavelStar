import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isConnection } from "../api/mcpConnection";
import { ConnectPanel, LAST_URL_KEY } from "./ConnectPanel";

/*
  设置「在 AI 工具里连接」（MCP 第一步 1b，`ConnectPanel.tsx`）：地址、连接钥匙（看、复制、换一把）、采纳与交接单弹框确认开关（默认关闭）、
  三家照抄的命令和权限配置照真实路径拼、地址变了提醒。后台那三条（`GET /settings/mcp`、`POST /settings/mcp/key`、`PUT /settings/mcp/confirm`）和作品文件夹换成假的。
*/

const fetchMcpConnection = vi.fn();
const rotateMcpKey = vi.fn();
const setMcpConfirmElicit = vi.fn();
vi.mock("../api/mcpConnection", async (actual) => ({
  ...(await actual<typeof import("../api/mcpConnection")>()),
  fetchMcpConnection: () => fetchMcpConnection(),
  rotateMcpKey: () => rotateMcpKey(),
  setMcpConfirmElicit: (enabled: boolean) => setMcpConfirmElicit(enabled),
}));
const fetchWorksRoot = vi.fn();
vi.mock("../api/settings", () => ({ fetchWorksRoot: () => fetchWorksRoot() }));

const DATA = "/Users/me/NavelStar/data";
const INFO = { key: "old-key-123", path: "/mcp", url: "http://127.0.0.1:8000/mcp", dataDir: DATA, confirmElicit: false };

beforeEach(() => {
  window.localStorage.clear();
  fetchMcpConnection.mockResolvedValue({ ok: true, value: INFO });
  fetchWorksRoot.mockResolvedValue({ ok: true, worksRoot: { worksRoot: "", effective: "/Users/me/写作", source: "settings", exists: true, defaultPackageCount: 0 } });
});
afterEach(() => vi.clearAllMocks());

const snippet = (label: string) => document.querySelector(`[data-connect-snippet="${label}"] [data-connect-code]`)?.textContent ?? "";

describe("在 AI 工具里连接", () => {
  it("地址、钥匙（平时遮着，点了显示）；三家的命令和权限配置照这台电脑的地址、钥匙、路径拼好", async () => {
    render(<ConnectPanel />);
    await waitFor(() => expect(document.querySelector("[data-connect-url]")?.textContent).toBe("http://127.0.0.1:8000/mcp"));
    expect(document.querySelector("[data-connect-key]")?.textContent).not.toContain("old-key-123");
    fireEvent.click(screen.getByRole("button", { name: "显示" }));
    expect(document.querySelector("[data-connect-key]")?.textContent).toBe("old-key-123");
    expect(snippet("Claude Code 的连接命令")).toBe('claude mcp add --transport http navelstar http://127.0.0.1:8000/mcp --header "Authorization: Bearer old-key-123"');
    expect(snippet("Gemini CLI 的连接命令")).toContain("Bearer old-key-123");
    expect(snippet("Codex 的连接配置")).toContain("tool_timeout_sec = 600");
    // 书在作品文件夹、设置在 data：两个都挡。
    expect(snippet("Claude Code 的权限配置")).toContain(`"Read(//Users/me/NavelStar/data/**)"`);
    expect(snippet("Claude Code 的权限配置")).toContain(`"Read(//Users/me/写作/**)"`);
    expect(snippet("Codex 的权限配置")).toContain(`'/Users/me/写作' = "deny"`);
    expect(snippet("Gemini CLI 的拒绝规则")).toContain("argsPattern = '/Users/me/NavelStar/data|/Users/me/写作'");
    expect(document.querySelector("[data-connect-guarded]")?.textContent).toContain(DATA);
  });

  it("换一把：先问一句，确认了才换，换完显示新的那一把", async () => {
    rotateMcpKey.mockResolvedValue({ ok: true, value: { ...INFO, key: "new-key-456" } });
    render(<ConnectPanel />);
    await waitFor(() => expect(document.querySelector("[data-connect-url]")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "换一把" }));
    expect(rotateMcpKey).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog").textContent).toContain("已经连接的 AI 工具会马上断开");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "确认更换" })));
    expect(rotateMcpKey).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-connect-key]")?.textContent).toBe("new-key-456");
    expect(snippet("Claude Code 的连接命令")).toContain("Bearer new-key-456");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("地址变了（端口换了）提醒一句；点「知道了」记下新的、不再提醒。头一次来不提醒", async () => {
    window.localStorage.setItem(LAST_URL_KEY, "http://127.0.0.1:23571/mcp");
    const { unmount } = render(<ConnectPanel />);
    await waitFor(() => expect(document.querySelector("[data-connect-moved]")).not.toBeNull());
    expect(document.querySelector("[data-connect-moved]")?.textContent).toContain("http://127.0.0.1:23571/mcp");
    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    expect(document.querySelector("[data-connect-moved]")).toBeNull();
    expect(window.localStorage.getItem(LAST_URL_KEY)).toBe("http://127.0.0.1:8000/mcp");
    unmount();
    window.localStorage.clear();
    render(<ConnectPanel />);
    await waitFor(() => expect(document.querySelector("[data-connect-url]")).not.toBeNull());
    expect(document.querySelector("[data-connect-moved]")).toBeNull();
    await waitFor(() => expect(window.localStorage.getItem(LAST_URL_KEY)).toBe("http://127.0.0.1:8000/mcp"));
  });

  it("弹框确认开关默认未勾选；点击发送 PUT 切换状态，保存失败展示错误提示且不假切", async () => {
    setMcpConfirmElicit.mockResolvedValueOnce({ ok: true, value: { ...INFO, confirmElicit: true } });
    render(<ConnectPanel />);
    const checkbox = (await screen.findByLabelText("采纳和批准交接单前要求外部 AI 工具弹框确认")) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getAllByText(/Antigravity/).length).toBeGreaterThanOrEqual(2);

    await act(async () => fireEvent.click(checkbox));
    expect(setMcpConfirmElicit).toHaveBeenCalledWith(true);
    expect(checkbox.checked).toBe(true);
    expect(document.querySelector("[data-connect-confirm-error]")).toBeNull();

    // 取消勾选时请求失败：展示错误提示，且复选框保持为已勾选（不假切）。
    setMcpConfirmElicit.mockResolvedValueOnce({ ok: false, failure: { kind: "network", detail: "后台暂时不可用" } });
    await act(async () => fireEvent.click(checkbox));
    expect(setMcpConfirmElicit).toHaveBeenLastCalledWith(false);
    expect(checkbox.checked).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("保存失败：后台暂时不可用");
  });

  it("isConnection 兼容缺少或携带布尔 confirmElicit，拒绝非布尔 confirmElicit", () => {
    expect(isConnection({ key: "k", path: "/mcp" })).toBe(true);
    expect(isConnection({ key: "k", path: "/mcp", confirmElicit: false })).toBe(true);
    expect(isConnection({ key: "k", path: "/mcp", confirmElicit: true })).toBe(true);
    expect(isConnection({ key: "k", path: "/mcp", confirmElicit: "yes" })).toBe(false);
    expect(isConnection({ key: "k", path: "/mcp", confirmElicit: 1 })).toBe(false);
  });
});
