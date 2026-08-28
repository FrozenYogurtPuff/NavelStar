import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 入口那一格的验收：**防混第 1 条与第 3 条**（`08-25-the-agent-proposes/design.md` 第 6 节）。
 *
 *  - 历史版本只有一个入口，在作品级（顶栏的作品菜单）；**不出现在世界观页面内**，
 *    那里是设定卡与关系卡的版本轴。
 *  - 「还原」这个动词只属于历史版本。版本轴那边的动作是「选取时间节点」。
 *
 * 这两条在别处只能靠人看一眼，所以钉在这里。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function stubHistory() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.endsWith("/history")) return json(200, []);
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
}

function openWorld() {
  render(
    <SessionProvider work={work} initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
}

describe("作品级入口", () => {
  it("世界观页面上看不到「历史版本」，也看不到「还原」", () => {
    stubHistory();
    openWorld();

    // 世界观页是版本轴的地盘。历史版本在这里出现一次，防混五条就白做了。
    expect(screen.queryByText(/历史版本/)).not.toBeInTheDocument();
    expect(screen.queryByText(/还原/)).not.toBeInTheDocument();
    // 而版本轴自己的词汇在场——集合非空，这一屏确实画出来了。
    expect(screen.getAllByRole("button", { name: /世界观/ }).length).toBeGreaterThan(0);
  });

  it("入口在顶栏的作品菜单里，点开才有", () => {
    stubHistory();
    openWorld();

    fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
    expect(screen.getByRole("button", { name: /历史版本/ })).toBeInTheDocument();
  });

  it("从作品菜单进去开的是历史版本面板", async () => {
    stubHistory();
    openWorld();

    fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
    fireEvent.click(screen.getByRole("button", { name: /历史版本/ }));

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "历史版本" })).toBeInTheDocument();
    });
    // 打开之后菜单收起来了：入口是一次性的，不留一个悬着的浮层。
    expect(screen.queryByText("导出整书")).not.toBeInTheDocument();
  });
});
