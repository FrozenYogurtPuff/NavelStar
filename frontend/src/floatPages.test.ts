import { describe, expect, it } from "vitest";
import {
  EMPTY_FLOAT_LAYOUT,
  activateTab,
  allPages,
  createWindowWith,
  dropMissingPages,
  findPageTab,
  minimizeWindow,
  openCardInNewTab,
  parseStoredLayout,
  revealPage,
  shownPages,
  syncTabTitles,
  takeTab,
  type FloatLayout,
} from "./floatLayout";

/**
 * 浮窗里装整页标签（第三期，作者 11-16「全部都做、设置不做」，`worker-out/tabs-fe/design-3.md`）——浮窗那一边不碰 DOM 的几样：拖出来建窗、找装着哪一页的标签页、
 * 摆到眼前、哪几页看得见、拖回标签栏拿走（不记「最近打开的」）、开书对账、读存、标签页记下的名字。界面那一半在 e2e `tabs-drag.spec.ts`。
 */

const WIDE = { width: 1440, height: 900 };

function counter(prefix = "id"): () => string {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(3, "0")}`;
}

function twoWindows(): FloatLayout {
  const ids = counter();
  const a = createWindowWith(EMPTY_FLOAT_LAYOUT, { left: 100, top: 100, width: 600, height: 500 }, WIDE, { card: null, title: "历史", page: "t5" }, ids);
  const b = createWindowWith(a.layout, { left: 300, top: 120, width: 400, height: 400 }, WIDE, { card: { kind: "chapter", id: "c2" }, title: "名册" }, ids);
  return b.layout;
}

describe("拖出来建窗", () => {
  it("整页：一个标签页装着那个标签（`page`，没有卡）、侧栏（那一页自己那一栏）开着；卡：开着那张卡、侧栏收着；都在最上面、开着、摆在给的地方（夹进可视区域）", () => {
    const layout = twoWindows();
    const [page, card] = layout.windows;
    expect(page.tabs).toEqual([{ id: page.activeTabId, card: null, title: "历史", page: "t5" }]);
    expect(page).toMatchObject({ left: 100, top: 100, width: 600, height: 500, minimized: false, sidebarOpen: true, opacity: 1 });
    expect(card.tabs).toEqual([{ id: card.activeTabId, card: { kind: "chapter", id: "c2" }, title: "名册" }]);
    expect(card.sidebarOpen).toBe(false);
    expect(layout.windows.at(-1)?.id).toBe(card.id);
    const off = createWindowWith(EMPTY_FLOAT_LAYOUT, { left: 1400, top: 880, width: 600, height: 500 }, WIDE, { card: null, title: "x", page: "t9" }, counter()).layout.windows[0];
    expect(off.left + off.width).toBeLessThanOrEqual(WIDE.width);
    expect(off.top + off.height).toBeLessThanOrEqual(WIDE.height);
  });
});

describe("找、摆到眼前、看得见", () => {
  it("findPageTab 找到装着它的窗口和标签页；没有是 null", () => {
    const layout = twoWindows();
    expect(findPageTab(layout, "t5")?.tab.title).toBe("历史");
    expect(findPageTab(layout, "t9")).toBeNull();
  });

  it("revealPage：最小化了的打开、放到最上面、切到那个标签页；已经是这样就原样交回", () => {
    let layout = twoWindows();
    const pageWin = layout.windows[0];
    layout = openCardInNewTab(layout, pageWin.id, { kind: "concept", id: "k1" }, "北衙", counter("x"));
    layout = activateTab(layout, pageWin.id, layout.windows[0].tabs[1].id);
    layout = minimizeWindow(layout, pageWin.id);
    const revealed = revealPage(layout, "t5");
    const win = revealed.windows.at(-1)!;
    expect(win.id).toBe(pageWin.id);
    expect(win.minimized).toBe(false);
    expect(win.activeTabId).toBe(pageWin.activeTabId);
    expect(revealPage(revealed, "t5")).toBe(revealed);
    expect(revealPage(revealed, "t9")).toBe(revealed);
  });

  it("shownPages：没最小化的窗口、当前那一页装着的整页标签；allPages：所有标签页里的", () => {
    let layout = twoWindows();
    expect([...shownPages(layout)]).toEqual(["t5"]);
    const pageWin = layout.windows[0];
    layout = openCardInNewTab(layout, pageWin.id, { kind: "concept", id: "k1" }, "北衙", counter("x"));
    expect([...shownPages(activateTab(layout, pageWin.id, layout.windows[0].tabs[1].id))]).toEqual([]);
    expect([...shownPages(minimizeWindow(layout, pageWin.id))]).toEqual([]);
    expect([...allPages(minimizeWindow(layout, pageWin.id))]).toEqual(["t5"]);
  });
});

describe("拖回标签栏拿走、开书对账", () => {
  it("takeTab：标签页拿走，「最近打开的」不记那张卡（挪去了标签栏，不是关掉）；最后一个连窗口一起没了", () => {
    let layout = twoWindows();
    const cardWin = layout.windows[1];
    layout = openCardInNewTab(layout, cardWin.id, { kind: "concept", id: "k1" }, "北衙", counter("x"));
    const taken = takeTab(layout, cardWin.id, cardWin.activeTabId);
    expect(taken.windows[1].tabs.map((tab) => tab.title)).toEqual(["北衙"]);
    expect(taken.windows[1].recent).toEqual([]);
    expect(takeTab(twoWindows(), cardWin.id, cardWin.activeTabId).windows).toHaveLength(1);
  });

  it("dropMissingPages：装着的整页标签不在 keep 里的拿掉；都在原样交回", () => {
    const layout = twoWindows();
    expect(dropMissingPages(layout, new Set(["t5"]))).toBe(layout);
    const dropped = dropMissingPages(layout, new Set());
    expect(dropped.windows).toHaveLength(1);
    expect(dropped.windows[0].tabs[0].card).toEqual({ kind: "chapter", id: "c2" });
  });
});

describe("读存、标签页记下的名字", () => {
  it("存下去再读回来：`page` 还在（读回来一律最小化）；`page` 是空串、不是串的当普通标签页", () => {
    const layout = twoWindows();
    const read = parseStoredLayout(JSON.parse(JSON.stringify({ v: 2, windows: layout.windows })), WIDE);
    expect(read.windows[0].tabs[0]).toEqual(layout.windows[0].tabs[0]);
    expect(read.windows[0].minimized).toBe(true);
    const odd = parseStoredLayout(
      { v: 2, windows: [{ ...layout.windows[0], tabs: [{ id: "a", card: null, title: "x", page: "" }, { id: "b", card: null, title: "y", page: 3 }] }] },
      WIDE,
    );
    expect(odd.windows[0].tabs).toEqual([
      { id: "a", card: null, title: "x" },
      { id: "b", card: null, title: "y" },
    ]);
  });

  it("syncTabTitles：整页标签记下标签页那一层此刻给的名字；那一页不在了（undefined）名字不动", () => {
    const layout = twoWindows();
    const synced = syncTabTitles(layout, () => "名册", (page) => (page === "t5" ? "历史 · 名册" : undefined));
    expect(synced.windows[0].tabs[0].title).toBe("历史 · 名册");
    expect(syncTabTitles(synced, () => "名册", () => undefined)).toBe(synced);
  });
});
