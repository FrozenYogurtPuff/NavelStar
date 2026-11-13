import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { StaleVersionNotice } from "./StaleVersionNotice";
import { checkPageVersion, judgeVersion, pageActions, RELOADED_FOR_KEY, stripVersionParam } from "./staleVersion";

/**
 * 升级后浏览器还在用旧页面（作者 11-13，单子 order-stale-page-cache fe 段第 3 条判据）：去 `?v=`、一样不刷、不一样刷一次、刷过还不一样出那一条、
 * `dev` 不比、切回前台再比一次。刀：不比版本 → 「不一样刷一次」红；不记刷过 → 「刷过还不一样」（防死循环）红。
 *
 * 页面的版本用 `vi.stubEnv("VITE_APP_VERSION", …)` 换；服务的版本是假的 `fetch`（`GET /api/app/version`）；刷新是 `pageActions.reload` 的探针
 * （jsdom 不会真的刷新）。「刷新以后」= 记下的那一格还在、页面重新挂一次。
 */

const STALE_TEXT = "页面不是最新版本，请刷新页面。";

let serverVersion: string | null = "local-42";
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  void init;
  const url = String(input);
  if (!url.endsWith("/app/version")) return new Response("{}", { status: 404 });
  if (serverVersion === null) return new Response("{}", { status: 404 });
  return new Response(JSON.stringify({ version: serverVersion }), { status: 200, headers: { "content-type": "application/json" } });
});
const versionAsks = () => fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/app/version")).length;

let visibility: DocumentVisibilityState = "visible";
const setVisibility = (next: DocumentVisibilityState) => {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

let reload: MockInstance<() => void>;

beforeEach(() => {
  serverVersion = "local-42";
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("VITE_APP_VERSION", "local-42");
  window.sessionStorage.clear();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  reload = vi.spyOn(pageActions, "reload").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  reload.mockRestore();
  window.sessionStorage.clear();
});

/** 等这一轮比完（请求回来、判完、该画的画了）。 */
const settle = async (asks: number) => {
  await waitFor(() => expect(versionAsks()).toBe(asks));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe("地址里的 ?v=（启动器开浏览器时加的）", () => {
  it("有就去掉，别的参数和 # 后面照留，不加一条历史", () => {
    const replaceState = vi.fn();
    const target = (href: string) => ({ location: { href }, history: { state: { keep: 1 }, replaceState } });
    expect(stripVersionParam(target("http://127.0.0.1:8765/?v=local-42"))).toBe(true);
    expect(replaceState).toHaveBeenLastCalledWith({ keep: 1 }, "", "/");
    expect(stripVersionParam(target("http://127.0.0.1:8765/books?a=1&v=local-42#top"))).toBe(true);
    expect(replaceState).toHaveBeenLastCalledWith({ keep: 1 }, "", "/books?a=1#top");
    replaceState.mockClear();
    expect(stripVersionParam(target("http://127.0.0.1:8765/?a=1"))).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("真的 window 上：地址栏里不再有 v=", () => {
    window.history.replaceState(null, "", "/?v=local-42#top");
    const before = window.history.length;
    expect(stripVersionParam()).toBe(true);
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#top");
    expect(window.history.length).toBe(before);
  });
});

describe("比版本：GET /app/version 和页面打包时记下的 VITE_APP_VERSION", () => {
  it("判法：dev / 没有不比；一样不动；不一样且没为它刷过 → 刷；为它刷过 → 出那一条", () => {
    expect(judgeVersion("local-42", "local-42", null)).toBe("same");
    expect(judgeVersion("local-41", "local-42", null)).toBe("reload");
    expect(judgeVersion("local-41", "local-42", "local-42")).toBe("stale");
    expect(judgeVersion("local-41", "local-43", "local-42")).toBe("reload");
    expect(judgeVersion("dev", "local-42", null)).toBe("skip");
    expect(judgeVersion("local-42", "dev", null)).toBe("skip");
    expect(judgeVersion(null, "local-42", null)).toBe("skip");
    expect(judgeVersion("local-42", null, null)).toBe("skip");
  });

  it("一样：不刷、不出那一条", async () => {
    render(<StaleVersionNotice />);
    await settle(1);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(window.sessionStorage.getItem(RELOADED_FOR_KEY)).toBeNull();
  });

  it("不一样：刷新一次，刷之前记下「为 local-43 刷过」；这一次不出那一条", async () => {
    serverVersion = "local-43";
    render(<StaleVersionNotice />);
    await settle(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(RELOADED_FOR_KEY)).toBe("local-43");
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    // 请求本身不走缓存。
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
  });

  it("刷过还是不一样：不再刷（不死循环），顶上出「页面不是最新版本，请刷新页面。」+「刷新」；点「刷新」才刷", async () => {
    serverVersion = "local-43";
    // 第一次打开：刷一次。
    const first = render(<StaleVersionNotice />);
    await settle(1);
    expect(reload).toHaveBeenCalledTimes(1);
    first.unmount();
    // 刷新以后（同一个标签页，sessionStorage 还在）页面还是旧的：重新挂一次。
    render(<StaleVersionNotice />);
    await settle(2);
    expect(reload).toHaveBeenCalledTimes(1);
    const bar = await screen.findByRole("alert");
    expect(bar).toHaveTextContent(STALE_TEXT);
    const button = screen.getByRole("button", { name: "刷新" });
    expect(bar).toContainElement(button);
    act(() => button.click());
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("后来又出了一版（为 local-43 刷过，服务换成 local-44）：照样再刷一次", async () => {
    window.sessionStorage.setItem(RELOADED_FOR_KEY, "local-43");
    serverVersion = "local-44";
    render(<StaleVersionNotice />);
    await settle(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(RELOADED_FOR_KEY)).toBe("local-44");
  });

  it("记不上「刷过」（sessionStorage 被禁）：不刷，直接出那一条——刷了记不住就会一直刷", async () => {
    serverVersion = "local-43";
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      render(<StaleVersionNotice />);
      await settle(1);
      expect(reload).not.toHaveBeenCalled();
      expect(await screen.findByRole("alert")).toHaveTextContent(STALE_TEXT);
    } finally {
      setItem.mockRestore();
    }
  });

  it("dev 不比：页面是 dev / 没有版本 → 连问都不问；服务是 dev / 读不到 → 不刷不出", async () => {
    vi.stubEnv("VITE_APP_VERSION", "dev");
    expect(await checkPageVersion()).toBe("skip");
    vi.stubEnv("VITE_APP_VERSION", "");
    expect(await checkPageVersion()).toBe("skip");
    expect(versionAsks()).toBe(0);

    vi.stubEnv("VITE_APP_VERSION", "local-42");
    serverVersion = "dev";
    expect(await checkPageVersion()).toBe("skip");
    serverVersion = null;
    expect(await checkPageVersion()).toBe("skip");
    expect(versionAsks()).toBe(2);
    expect(reload).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(RELOADED_FOR_KEY)).toBeNull();
  });

  it("切回前台再比一次：藏到后台不问；切回来问一次，这时服务已经换成新版 → 刷新", async () => {
    render(<StaleVersionNotice />);
    await settle(1);
    expect(reload).not.toHaveBeenCalled();
    // 升级重启了：服务换成 local-43，旧标签页还开着。
    serverVersion = "local-43";
    setVisibility("hidden");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(versionAsks()).toBe(1);
    setVisibility("visible");
    await settle(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(RELOADED_FOR_KEY)).toBe("local-43");
  });

  it("出了那一条以后再比一次一样了（别处刷过 / 服务换回来）：那一条收起来", async () => {
    serverVersion = "local-43";
    window.sessionStorage.setItem(RELOADED_FOR_KEY, "local-43");
    render(<StaleVersionNotice />);
    await settle(1);
    expect(await screen.findByRole("alert")).toHaveTextContent(STALE_TEXT);
    serverVersion = "local-42";
    setVisibility("visible");
    await settle(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
