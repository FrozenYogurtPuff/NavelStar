import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { RESTORE_NOTICE_KEY } from "./restoreNotice";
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

    /*
     * 阳性对照取的是**只有世界观页才有**的那条版本轴（`VersionRail.tsx:240`
     * 的 `role="group" aria-label="版本轴"`，`WorldWorkbench.test.tsx:34` 也这么取）。
     *
     * 原先这里取的是 `getAllByRole("button", {name: /世界观/})`——那是顶栏的导航
     * 按钮，**三个页面上都在**。把 `initialSurface` 换成 `"write"`，三条断言原样
     * 全绿，也就是说它分辨不出当下渲染的是哪一屏，等于什么都没对照。
     */
    expect(screen.getByRole("group", { name: "版本轴" })).toBeInTheDocument();

    // 这一屏确实是世界观页，所以下面两条才有意义：历史版本在这里出现一次，
    // 防混五条就白做了。
    expect(screen.queryByText(/历史版本/)).not.toBeInTheDocument();
    expect(screen.queryByText(/还原/)).not.toBeInTheDocument();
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

/**
 * 还原成功那句回执**穿过整页重载**之后，作者到底看不看得见。
 *
 * 这一组存在的理由：面板里那句 `setNotice` 在 `reload()` 那一刻还没进 DOM，重载又把
 * 面板一起带走。只断言面板里画出了那句话的检查是绿的，但和作者看到的东西无关——
 * 这里模拟的是重载**之后**那一次挂载，也就是作者真正会看到的那一屏。
 */
describe("还原之后的回执", () => {
  const RECEIPT = "已经换回今天 14:02 存下的那一份。还原前的样子也存下来了，可以再撤销回去。";

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("重载之后顶栏把它显示出来，并且能一步打开历史版本", async () => {
    window.sessionStorage.setItem(RESTORE_NOTICE_KEY, RECEIPT);
    stubHistory();
    openWorld();

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("可以再撤销回去");

    // 这条横幅的文案在 `VariantA` 里，面板那条扫描盖不到它。防混第 4 条同样适用。
    const words = `${notice.textContent ?? ""} ${[...notice.querySelectorAll("[aria-label]")]
      .map((node) => node.getAttribute("aria-label") ?? "")
      .join(" ")}`;
    expect(words).toContain("历史版本");
    expect(words.split("历史版本").join("").includes("版本")).toBe(false);

    // 撤销就在那个面板里，别让作者自己想起来去哪儿找。
    fireEvent.click(within(notice).getByRole("button", { name: "打开历史版本" }));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "历史版本" })).toBeInTheDocument();
    });
  });

  it("只显示一次：读完就清掉，下一次挂载不再出现", () => {
    window.sessionStorage.setItem(RESTORE_NOTICE_KEY, RECEIPT);
    stubHistory();
    openWorld();
    expect(screen.getByRole("status")).toHaveTextContent("可以再撤销回去");
    // 读是纯的、清在 effect 里，所以 StrictMode 下跑两次也还是这个结果。
    expect(window.sessionStorage.getItem(RESTORE_NOTICE_KEY)).toBeNull();

    cleanup();
    openWorld();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("没有回执时顶栏不多出一条空横幅", () => {
    stubHistory();
    openWorld();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

/**
 * 从点下「还原」到回执落进 `sessionStorage` 的整条路。
 *
 * 上面那组是从回执**已经存好**开始的，它证明不了存这一步真的发生了——把
 * `reloadAfterRestore` 里的 `stashRestoreNotice` 删掉，上面那几条照样全绿（试过）。
 * 这一条把两半接起来：面板把回执交给调用点、调用点在重载之前把它存下。
 */
describe("还原之后回执确实被存下（端到端）", () => {
  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("点完还原，重载之前回执已经在 sessionStorage 里", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET" && url.endsWith("/history")) {
          return json(200, [
            {
              id: "m1",
              createdAt: new Date().toISOString(),
              label: "改结局之前",
              packageTitle: "青绫抵司",
              source: "manual",
            },
          ]);
        }
        if (url.includes("/restore-impact")) {
          return json(200, {
            packageTitle: "巡夜司",
            createdAt: new Date().toISOString(),
            integrityOk: true,
          });
        }
        if (method === "POST" && url.includes("/restore")) {
          return json(200, { revision: 3, beforeRestoreId: "b1", packageTitle: "巡夜司" });
        }
        throw new Error(`没有预料到的请求 ${method} ${url}`);
      }),
    );

    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
    fireEvent.click(screen.getByRole("button", { name: /历史版本/ }));
    fireEvent.click(await screen.findByRole("button", { name: "还原到这一份" }));

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const go = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(go).toBeEnabled());
    fireEvent.click(go);

    await waitFor(() => expect(reload).toHaveBeenCalled());
    // 重载会把面板连同它自己的提示带走，所以回执必须已经在这里了。
    const stashed = window.sessionStorage.getItem(RESTORE_NOTICE_KEY);
    expect(stashed).not.toBeNull();
    expect(stashed ?? "").toContain("可以再撤销回去");
  });
});
