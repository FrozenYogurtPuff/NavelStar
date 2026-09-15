import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Shell } from "./App";
import { work } from "./fixture";
import { SessionProvider } from "./session";

/**
 * 应用外壳（B6）。
 *
 * 最外面那一层必须是 `overflow-clip`：`overflow-hidden` 的盒子是一个滚动容器，没有滚动条、作者推不回去，
 * 却会被 `scrollIntoView` 和键盘聚焦滚走——BU-F 自查时对页边按钮 `scrollIntoView` 一次，这一层被滚了 57px，
 * 顶栏整条出了视口。道理同 D37（卡片裁切一律 `overflow: clip`）。
 *
 * jsdom 没有排版，滚不滚在这里量不到；这里钉的是那一层用的是哪一种裁法。真滚动在浏览器里核（B6 验收）。
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("应用外壳", () => {
  it("最外面那一层用 overflow-clip，不是 overflow-hidden", () => {
    // 这一条只看外壳的类名，不接后端：挂载时要是有请求出去，一律 404。
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "not_found", detail: "测试不接后端" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const { container } = render(
      <SessionProvider work={work} initialSurface="write">
        <Shell />
      </SessionProvider>,
    );

    const shell = container.firstElementChild as HTMLElement;
    expect(shell.classList.contains("relative")).toBe(true);
    expect(shell.classList.contains("h-full")).toBe(true);
    expect(shell.classList.contains("overflow-clip")).toBe(true);
    expect(shell.classList.contains("overflow-hidden")).toBe(false);
  });
});
