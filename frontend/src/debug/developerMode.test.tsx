import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEVELOPER_MODE_KEY, getDeveloperMode, reloadDeveloperModeStore, setDeveloperMode } from "../developerMode";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { SettingsModal } from "../settings/SettingsModal";
import { renderSettingsPage } from "../settings/settingsPageKit";
import { VariantA } from "../variants/VariantA";
import { debugFixture } from "./debugFixtures.testkit";

/**
 * 开发者模式（单子 order-debug-mode 第 1 节）：设置 →「通用 · 所有书都用这一份」最后一类「开发者」，一个开关；跟着这台电脑（同 `appearance.ts` 那种存法），书架上的设置框里也有。
 * 开着：图标栏左下那一组「历史」上面多一颗「调试」，点了开调试标签（只有一份）。关掉：那一颗没了，开着的调试标签跟着关。真浏览器刷新那一条在 e2e `debug-page.spec.ts`。
 */

beforeEach(() => {
  const fallback = globalThis.fetch;
  // 调试页一挂上就读三条接口：照后端样例回，别的请求照 test-setup 那一份默认桩。
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const body = path === "/api/agent/debug/threads" ? debugFixture("threads.json") : path === "/api/agent/debug/rounds" ? debugFixture("rounds.json") : path === "/api/agent/debug/round" ? debugFixture("round-compressed.json") : null;
      if (body !== null) return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      return fallback(input, init);
    }),
  );
});

describe("开发者模式那一格（developerMode.ts）", () => {
  it("缺省没开；开了存进这台电脑（localStorage），「刷新」以后照旧；别的窗口关掉了这边跟着关；存坏了当没开", () => {
    expect(getDeveloperMode()).toBe(false);
    setDeveloperMode(true);
    expect(window.localStorage.getItem(DEVELOPER_MODE_KEY)).toBe('{"on":true}');
    reloadDeveloperModeStore();
    expect(getDeveloperMode()).toBe(true);
    window.dispatchEvent(new StorageEvent("storage", { key: DEVELOPER_MODE_KEY, newValue: '{"on":false}' }));
    expect(getDeveloperMode()).toBe(false);
    window.localStorage.setItem(DEVELOPER_MODE_KEY, "{坏");
    reloadDeveloperModeStore();
    expect(getDeveloperMode()).toBe(false);
  });
});

describe("设置里的「开发者」", () => {
  it("设置页：排在「通用 · 所有书都用这一份」那一组倒数第二（最后是「关于」）；一个开关「开发者模式」+ 一句说明，点了当场生效", () => {
    const page = renderSettingsPage({ category: "developer" });
    const general = page.nav().querySelector('[data-settings-group="general"]')!;
    // ~~那一组最后~~：12-09 「关于」照常见软件排到了最后（EXP-BATCH46 第 2 条）。
    expect([...general.querySelectorAll("[data-settings-category]")].map((one) => one.getAttribute("data-settings-category")).slice(-2)).toEqual(["developer", "about"]);
    expect(within(page.main()).getByRole("heading", { level: 1 })).toHaveTextContent("开发者");
    expect(page.main().querySelector("[data-settings-scope]")).toHaveTextContent("通用 · 所有书都用这一份");
    const toggle = within(page.main()).getByRole("switch", { name: "开发者模式" });
    expect(toggle).not.toBeChecked();
    expect(page.main()).toHaveTextContent("打开后，左侧图标栏多一个「调试」，可以查看每一轮发给 AI 的全部内容。只对这台电脑生效。");
    fireEvent.click(toggle);
    expect(getDeveloperMode()).toBe(true);
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(getDeveloperMode()).toBe(false);
  });

  it("设置页搜「开发者模式」「调试」都剩「开发者」那一类", () => {
    const page = renderSettingsPage();
    const search = screen.getByRole("textbox", { name: "搜索设置" });
    for (const word of ["开发者模式", "调试"]) {
      fireEvent.change(search, { target: { value: word } });
      expect([...page.nav().querySelectorAll("[data-settings-category]")].map((one) => one.getAttribute("data-settings-category"))).toEqual(["developer"]);
    }
  });

  it("书架上的设置框里也有「开发者」那一类，同一个开关", () => {
    render(<SettingsModal onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    fireEvent.click(within(within(dialog).getByRole("navigation", { name: "设置分类" })).getByRole("button", { name: "开发者" }));
    fireEvent.click(within(dialog).getByRole("switch", { name: "开发者模式" }));
    expect(getDeveloperMode()).toBe(true);
  });
});

describe("图标栏「调试」和调试标签", () => {
  const rail = () => screen.getByRole("navigation", { name: "页面" });
  const debugButton = () => within(rail()).queryByRole("button", { name: "调试" });
  const tabNames = (side: "left" | "right") => [...document.querySelectorAll(`[data-tab-group="${side}"] [role="tab"][data-tab-id]`)].map((one) => one.getAttribute("aria-label"));
  const selected = (side: "left" | "right") => document.querySelector(`[data-tab-group="${side}"] [role="tab"][aria-selected="true"]`)?.getAttribute("aria-label");
  const open = () =>
    render(
      <SessionProvider work={work}>
        <VariantA />
      </SessionProvider>,
    );

  /*
    再点不开第二份：作者 11-21「如果之前已打开的页面中有，就切换到对应页面最前；否则再新建页面吧」（单子 order-copies-active「补」）——开着就切到那一个。
    ~~再点再开一份~~（作者 11-20「点了直接在当前栏目新建标签页开新标签」，单子 order-rail-hover 第 4 条）。
  */
  it("没开：没有那一颗；开了：出现在左下那一组「历史」上面（紧挨着）；点了开调试标签、那一颗亮着；再点不开第二份（作者 11-21 开着就切过去）", async () => {
    open();
    expect(debugButton()).toBeNull();
    act(() => setDeveloperMode(true));
    const button = debugButton()!;
    // 紧挨着：左下那一组里按钮的先后（每一颗外面包着一层不占地方的 `data-rail-hover`，量按钮之间的先后）。
    const bottomItems = [...rail().querySelectorAll<HTMLElement>("[data-rail-bottom] [data-rail-item]")];
    expect(bottomItems.indexOf(within(rail()).getByRole("button", { name: "历史" })) - bottomItems.indexOf(button)).toBe(1);
    fireEvent.click(button);
    expect(selected("left")).toBe("调试");
    expect(document.querySelector('[data-page="debug"]')).not.toBeNull();
    expect(debugButton()).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(screen.getByRole("navigation", { name: "轮次" }).querySelectorAll("[data-debug-round]")).toHaveLength(5));
    fireEvent.click(debugButton()!);
    expect([...tabNames("left"), ...tabNames("right")].filter((name) => name === "调试")).toHaveLength(1);
  });

  it("关掉开发者模式：那一颗没了，开着的调试标签跟着关、那一组回到旁边那个标签", () => {
    act(() => setDeveloperMode(true));
    open();
    fireEvent.click(debugButton()!);
    expect(tabNames("left")).toEqual(["1 入司", "调试"]);
    act(() => setDeveloperMode(false));
    expect(debugButton()).toBeNull();
    expect(tabNames("left")).toEqual(["1 入司"]);
    expect(selected("left")).toBe("1 入司");
    expect(document.querySelector('[data-page="debug"]')).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("入司");
  });

  it("存着的标签里有调试标签、重开书时开发者模式没开：读回来那一下就跳过", async () => {
    act(() => setDeveloperMode(true));
    const first = open();
    fireEvent.click(debugButton()!);
    expect(tabNames("left")).toEqual(["1 入司", "调试"]);
    // 等标签那一份写进这台电脑（`TabsProvider` 400ms 后存）。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    first.unmount();
    window.localStorage.setItem(DEVELOPER_MODE_KEY, '{"on":false}');
    reloadDeveloperModeStore();
    open();
    expect(tabNames("left")).toEqual(["1 入司"]);
    expect(debugButton()).toBeNull();
  });
});
