import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { RESTORE_NOTICE_KEY } from "./restoreNotice";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { railButton } from "../variants/railTestKit";

/**
 * 入口那一格的验收：**防混第 1 条与第 3 条**（`08-25-the-agent-proposes/design.md` 第 6 节）。
 *
 *  - 历史版本只有一个入口，在作品级（顶栏的作品菜单）；**不出现在世界观页面内**，
 *    那里是设定卡与关系设定卡版本轴。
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
      if (method === "GET" && url.endsWith("/history/current")) {
        return json(200, {
          latestId: null,
          identical: false,
          summary: { status: "first", baseId: null, counts: [], plus: 0, minus: 0, chapterIds: [] },
        });
      }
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

  /*
    ~~入口在顶栏的作品菜单里（「更多」里的「历史版本…」）~~——作者 11-15：「历史也做到左侧边栏里一个按钮吧，点击直接在页中显示，和其它按钮层次一样，不要modal了」。
    入口是图标栏里的「历史」那一项，「更多」里不再有；点了换到历史页，不弹框。
  */
  it("入口是图标栏里的「历史」，「更多」里不再有「历史版本…」", () => {
    stubHistory();
    openWorld();

    expect(railButton("历史")).toBeInTheDocument();
    fireEvent.click(railButton("更多"));
    expect(screen.queryByRole("button", { name: /历史版本/ })).not.toBeInTheDocument();
  });

  it("点图标栏「历史」换到历史页（图标栏亮它），不弹框", async () => {
    stubHistory();
    openWorld();

    fireEvent.click(railButton("历史"));
    await waitFor(() => expect(document.querySelector("[data-history-page]")).not.toBeNull());
    expect(railButton("历史")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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
  const RECEIPT = "已还原到「改结局之前」。还原前的内容已保存为版本「还原前 · 14:02」。";

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("重载之后顶栏把它显示出来，并且能一步打开历史版本", async () => {
    window.sessionStorage.setItem(RESTORE_NOTICE_KEY, RECEIPT);
    stubHistory();
    openWorld();

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("还原前的内容已保存为版本「还原前 · 14:02」");

    // 这条横幅的文案在 `VariantA` 里，面板那条扫描盖不到它。防混第 4 条同样适用——作者 11-12 改（单 copy-pass B 段）：~~不许单独的「版本」~~，
    // 存下来的一份就叫「版本」，反过来守「一份 / 存档」那几种老叫法不再出现。
    const words = `${notice.textContent ?? ""} ${[...notice.querySelectorAll("[aria-label]")]
      .map((node) => node.getAttribute("aria-label") ?? "")
      .join(" ")}`;
    expect(words).toContain("历史版本");
    expect(words).not.toMatch(/一份|存档/);

    // 撤销就在历史页里，别让作者自己想起来去哪儿找（~~开那个面板~~：换到历史页「全书」，作者 11-15）。
    fireEvent.click(within(notice).getByRole("button", { name: "打开历史版本" }));
    await waitFor(() => expect(document.querySelector("[data-history-page]")).not.toBeNull());
    expect(screen.getByRole("tab", { name: "全书" })).toHaveAttribute("aria-selected", "true");
  });

  it("只显示一次：读完就清掉，下一次挂载不再出现", () => {
    window.sessionStorage.setItem(RESTORE_NOTICE_KEY, RECEIPT);
    stubHistory();
    openWorld();
    expect(screen.getByRole("status")).toHaveTextContent("还原前的内容已保存为版本");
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
 * `session.reloadWork()` 把包和写入链手里的已确认状态一起换掉。所以这里
 * `location.reload` 那一路断的是**没有**被调用——不断它，「换成 `reloadWork()` 了」和
 * 「照旧整页重载」在这条测试眼里长得一模一样。
 *
 * **2026-09-30（H2a）起面板不关**：回执就在面板里，「当前」下面多出那一份「还原前」，顶栏不另挂横幅（同一句话一个显示
 * 点）。横幅只在两种时候出来：读不回来整页重载之后（兜底那一条），和还原在路上时面板已经被关掉了（第二条）。
 */
describe("还原之后：包换掉、回执到作者眼前（端到端）", () => {
  /** 还原出来的那个包。名字换掉，好让「真的重读了一次」有一处看得见的落点。 */
  const RESTORED = { ...work, revision: work.revision + 50, title: "还原出来的巡夜录" };

  /**
   * `onWork` 决定 `GET /api/work`（也就是 `reloadWork()` 那一次读）回什么：成功那条
   * 给新包，兜底那条给一个读不回来的响应。`holdRestore` 给了的话，`POST …/restore` 等它放行才回。
   *
   * 列表是活的：还原之后再读，「还原前」那一份（`beforeRestoreId` 指着的那个）排在最前——后端真的会这么回。
   */
  function stubRestoreFlow(
    onWork: () => Response | Promise<Response>,
    holdRestore?: Promise<void>,
  ) {
    const reload = vi.fn();
    let restoredOnce = false;
    /** 列表每一行带一格摘要（后端 H1）：少了它，列表整张判成「形状不对」。 */
    const summary = (baseId: string | null) => ({
      status: baseId === null ? "first" : "ok",
      baseId,
      counts: [],
      plus: 0,
      minus: 0,
      chapterIds: [],
    });
    const manualRow = {
      id: "m1",
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      label: "改结局之前",
      packageTitle: "青绫抵司",
      source: "manual",
      summary: summary(null),
    };
    vi.stubGlobal("location", { ...window.location, reload });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET" && url === "/api/work") return onWork();
        if (method === "GET" && url.endsWith("/history")) {
          const beforeRestore = {
            id: "b1",
            createdAt: new Date().toISOString(),
            label: "还原前",
            packageTitle: "青绫抵司",
            source: "before-restore",
            summary: summary("m1"),
          };
          return json(200, restoredOnce ? [beforeRestore, manualRow] : [manualRow]);
        }
        if (method === "GET" && url.endsWith("/history/current")) {
          return json(200, { latestId: restoredOnce ? "b1" : "m1", identical: false, summary: summary("m1") });
        }
        if (method === "GET" && url.includes("/history/compare?")) {
          const query = new URL(url, "http://test").searchParams;
          return json(200, {
            from: query.get("from"),
            to: query.get("to"),
            changes: [],
            counts: [],
            plus: 0,
            minus: 0,
            chapterIds: [],
          });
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
          if (holdRestore !== undefined) await holdRestore;
          restoredOnce = true;
          return json(200, { revision: 3, beforeRestoreId: "b1", packageTitle: "巡夜司" });
        }
        throw new Error(`没有预料到的请求 ${method} ${url}`);
      }),
    );
    return reload;
  }

  /** 从图标栏「历史」一路点到「还原」按下去为止（~~从作品菜单开面板~~）：换到历史页 → 点那一行 → 详情里「还原到此版本」→ 确认。 */
  async function restoreTheOnlyVersion() {
    openWorld();
    fireEvent.click(railButton("历史"));
    fireEvent.click(await screen.findByRole("option", { name: /改结局之前/ }));
    fireEvent.click(screen.getByRole("button", { name: "还原到此版本" }));

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const go = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(go).toBeEnabled());
    fireEvent.click(go);
  }

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("包换掉、面板不关、回执就在面板里（顶栏不另挂一条），整页一次都不重载", async () => {
    const reload = stubRestoreFlow(() => json(200, RESTORED));
    await restoreTheOnlyVersion();

    // ① 包真的换掉了。顶栏那个名字来自新读回来的那一份——不调 `reloadWork()` 的话，
    //    屏幕上仍然是还原前那个世界，这一句就等不到。
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
        "还原出来的巡夜录",
      ),
    );

    // ② 还在历史页上（作者 09-30 面板不关；11-15 起历史是一页），「当前」下面多出那一份「还原前」。
    const panel = document.querySelector<HTMLElement>("[data-history-page]");
    if (panel === null) throw new Error("不在历史页上");
    // 只数列表那一截（列表栏里那条 `aside`）：详情里「只看哪一类」那个下拉框的 `<option>` 也是 option（单 31 第二步 ③）。
    const list = document.querySelector<HTMLElement>("aside[aria-label='历史']");
    if (list === null) throw new Error("列表那一截不在屏幕上");
    const rows = within(list).getAllByRole("option");
    expect(rows.map((row) => row.getAttribute("data-version-id"))).toEqual(["current", "b1", "m1"]);

    // ③ 回执**只有一处**：`getByRole` 找到两个就抛——顶栏要是也挂了一条，这一句当场红。而那一处就是面板里那一句，
    //    点名的是列表里那一行。
    const notice = screen.getByRole("status");
    expect(panel.contains(notice)).toBe(true);
    expect(notice).toHaveTextContent("已还原到「改结局之前」。还原前的内容已保存为版本「还原前 ·");

    // ④ 上面几条成立的前提：**没有重载**。真重载了，jsdom 里什么都不会发生，这一屏
    //    照样绿——而在真浏览器里作者失去的是整棵树和他没进包的一切。
    expect(reload).not.toHaveBeenCalled();
    // 没走 sessionStorage 那条中转：话是直接说的。
    expect(window.sessionStorage.getItem(RESTORE_NOTICE_KEY)).toBeNull();
  });

  /**
   * **还原在路上时作者把面板关了：回执挂到顶栏横幅上，带着那颗「打开历史版本」。**
   *
   * 这一条原来问的是「当场那条回执上那颗按钮还在」：2026-09-08 起作品包导入那一路换成了一条不带按钮的横幅
   * （`PackageImportNotice`），两条横幅的 `role="status"` 长得一模一样；还原这一路要是被接到不带按钮的那条上去，别的
   * 每一条全都照样绿。09-30 面板不关之后，还原这一路只剩这一种时候会挂横幅，那道守卫跟着搬到这里——面板不在了，回头路
   * 还在它里面，那颗按钮是作者唯一的一步路。
   */
  it("还原在路上时面板被关掉了：回执挂到顶栏横幅上，那颗「打开历史版本」在，点了就开面板", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    stubRestoreFlow(() => json(200, RESTORED), held);
    await restoreTheOnlyVersion();

    // POST 还在路上，作者换到了别的页（~~点了面板外面那一圈遮罩~~：历史是一页，离开它就是换到别的页）。
    fireEvent.click(railButton("设定卡"));
    expect(document.querySelector("[data-history-page]")).toBeNull();

    release();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
        "还原出来的巡夜录",
      ),
    );
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("已还原到「改结局之前」");
    fireEvent.click(within(notice).getByRole("button", { name: "打开历史版本" }));
    await waitFor(() => expect(document.querySelector("[data-history-page]")).not.toBeNull());
  });

  /**
   * 上一条的反面：作者**已经在面板里看到了那句话**，重读还没落地就顺手把面板关了——不该再冒出一条一模一样的横幅。
   * 「面板在不在」按交出回执那一刻判（`VariantA` 的 `afterRestore`），不按 `reloadWork()` 落地那一刻判；按后者判，这一条红。
   */
  it("看到那句话之后、重读落地之前关掉面板：顶栏不再补一条", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    stubRestoreFlow(() => held.then(() => json(200, RESTORED)));
    await restoreTheOnlyVersion();

    await screen.findByText(/还原前的内容已保存为版本/);
    // ~~关掉面板~~：换到别的页（历史是一页）。
    fireEvent.click(railButton("设定卡"));

    release();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
        "还原出来的巡夜录",
      ),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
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
    expect(stashed ?? "").toContain("已还原到「改结局之前」。还原前的内容已保存为版本「还原前 ·");
  });
});
