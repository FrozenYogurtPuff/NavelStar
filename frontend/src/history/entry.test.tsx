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
 * 从点下「还原」到作者眼前的整条路。
 *
 * 上面那组是从回执**已经存好**开始的，它证明不了「存下来」这一步真的发生过——把
 * 兜底路里的 `stashRestoreNotice` 删掉，上面那几条照样全绿（试过）。这一组把两半
 * 接起来。
 *
 * **2026-09-04 之后接的是新的那一半**：还原成功不再整页重载，调用点走
 * `session.reloadWork()` 把包和写入链手里的已确认状态一起换掉，当场把横幅显示出来、
 * 把面板关掉。所以这里 `location.reload` 那一路断的是**没有**被调用——不断它，
 * 「换成 `reloadWork()` 了」和「照旧整页重载」在这条测试眼里长得一模一样。
 *
 * 读不回来那条兜底路仍然是整页重载，它自己一条。
 */
describe("还原之后：包换掉、回执到作者眼前（端到端）", () => {
  /** 还原出来的那个包。名字换掉，好让「真的重读了一次」有一处看得见的落点。 */
  const RESTORED = { ...work, revision: work.revision + 50, title: "还原出来的巡夜录" };

  /**
   * `onWork` 决定 `GET /api/work`（也就是 `reloadWork()` 那一次读）回什么：成功那条
   * 给新包，兜底那条给一个读不回来的响应。
   */
  function stubRestoreFlow(onWork: () => Response) {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET" && url === "/api/work") return onWork();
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
        // `/restore-impact` 要排在 `/restore` 前面：后者是前者的子串。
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
    return reload;
  }

  /** 从作品菜单一路点到「还原」按下去为止。两条测试走的是同一串动作。 */
  async function restoreTheOnlyVersion() {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
    fireEvent.click(screen.getByRole("button", { name: /历史版本/ }));
    fireEvent.click(await screen.findByRole("button", { name: "还原到这一份" }));

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const go = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(go).toBeEnabled());
    fireEvent.click(go);
  }

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("包换掉、横幅当场出现、面板关掉，整页一次都不重载", async () => {
    const reload = stubRestoreFlow(() => json(200, RESTORED));
    await restoreTheOnlyVersion();

    // ① 包真的换掉了。顶栏那个名字来自新读回来的那一份——不调 `reloadWork()` 而只
    //    把横幅摆出来的话，屏幕上仍然是还原前那个世界，这一句就等不到。
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
        "还原出来的巡夜录",
      ),
    );

    // ② 回执当场就在作者眼前，而且**只有一处**：`getByRole` 找到两个就抛。面板自己
    //    也在显示同一句话，所以这一句同时守着下面那半——同一句话一个显示点。
    expect(screen.getByRole("status")).toHaveTextContent("可以再撤销回去");

    // ③ 面板关掉了。横幅上那颗「打开历史版本」存在的唯一理由就是它已经不在了。
    expect(screen.queryByRole("dialog", { name: "历史版本" })).not.toBeInTheDocument();

    // ④ 上面三条成立的前提：**没有重载**。真重载了，jsdom 里什么都不会发生，这一屏
    //    照样绿——而在真浏览器里作者失去的是整棵树和他没进包的一切。
    expect(reload).not.toHaveBeenCalled();
    // 没走 sessionStorage 那条中转：话是直接说的。
    expect(window.sessionStorage.getItem(RESTORE_NOTICE_KEY)).toBeNull();
  });

  /**
   * **当场那一屏上，还原的回执带着那颗「打开历史版本」。**
   *
   * 上面那条的 ③ 写的是「面板关掉了，横幅上那颗按钮存在的唯一理由就是它已经不在了」
   * ——理由在注释里，断言里没有那颗按钮：它数的是面板**不在**，不是按钮在。
   *
   * 2026-09-08 之后这里变成了一处能悄悄坏掉的地方。作品包导入那一路换成了一条不带按
   * 钮的横幅（`PackageImportNotice`），两条横幅的 `role="status"` 和那句话长得一模一
   * 样；还原这一路要是被接到不带按钮的那条上去，上面每一条、连同重载那一屏的那条，全
   * 都照样绿——那条走的是 `sessionStorage` 里一句裸字符串，压根不经过 `afterRestore`。
   */
  it("当场那条回执上那颗「打开历史版本」还在，点了就开面板", async () => {
    stubRestoreFlow(() => json(200, RESTORED));
    await restoreTheOnlyVersion();

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("可以再撤销回去");
    fireEvent.click(within(notice).getByRole("button", { name: "打开历史版本" }));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "历史版本" })).toBeInTheDocument();
    });
  });

  it("读不回来就走兜底：回执先存下，然后整页重载", async () => {
    // 磁盘已经还原完了，但这一次 `GET /work` 没读回来——`reloadWork()` 回 `false`，
    // 包没换、`resetConfirmed()` 没跑，屏幕和链手里都还停在还原前那个世界。此刻进程
    // 重来一次是唯一确定正确的路。
    const reload = stubRestoreFlow(() => json(503, { detail: "后端没应答" }));
    await restoreTheOnlyVersion();

    await waitFor(() => expect(reload).toHaveBeenCalled());
    // 重载会把面板连同它自己那句提示一起带走，所以回执必须在重载之前已经在这里了。
    const stashed = window.sessionStorage.getItem(RESTORE_NOTICE_KEY);
    expect(stashed).not.toBeNull();
    expect(stashed ?? "").toContain("可以再撤销回去");
  });
});
