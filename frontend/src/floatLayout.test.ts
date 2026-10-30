import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_FLOAT_LAYOUT,
  FLOAT_BACK_LIMIT,
  FLOAT_EDGE,
  FLOAT_LAYOUT_V1_KEY,
  FLOAT_MIN_HEIGHT,
  FLOAT_MIN_OPACITY,
  FLOAT_MIN_WIDTH,
  NEW_TAB_TITLE,
  addTab,
  bindFloatLayoutBook,
  clampOpacity,
  floatOpacities,
  closeTab,
  createWindow,
  defaultFloatSize,
  detachTab,
  fitRect,
  floatLayoutKey,
  forgetFloatBack,
  focusWindow,
  getFloatLayout,
  isOutsideTabStrip,
  minimizeWindow,
  moveRect,
  moveTab,
  openCardInTab,
  parseStoredLayout,
  popFloatBack,
  pushFloatBack,
  reloadFloatLayoutStore,
  resizeRect,
  revealInFloat,
  setSidebarOpen,
  setWindowOpacity,
  setWindowRect,
  syncTabTitles,
  updateFloatLayout,
  useFloatLayout,
  type FloatLayout,
} from "./floatLayout";
import { storageWrittenElsewhere } from "./test-setup";

/**
 * 浮窗那一半不碰 DOM 的规则（`floatLayout.ts`）：几何、改法、localStorage。界面那一半在 `variants/float-windows.test.tsx`，
 * 那边从按钮点进来问同样几件事——这边把边界上的数一格一格钉住。
 */

const WIDE = { width: 1440, height: 900 };
const BOOK = "巡夜录.navelstar";

function counter(prefix = "id"): () => string {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(3, "0")}`;
}

function oneWindow(ids = counter()): FloatLayout {
  return createWindow(EMPTY_FLOAT_LAYOUT, WIDE, ids).layout;
}

describe("大小：默认 1/5 × 1/5，最大留边距，最小放得下按钮", () => {
  it("默认是可视区域宽、高各 1/5（两种可视区域各问一次）", () => {
    expect(defaultFloatSize({ width: 1440, height: 900 })).toEqual({ width: 288, height: 180 });
    expect(defaultFloatSize({ width: 1920, height: 1080 })).toEqual({ width: 384, height: 216 });
  });

  it("1/5 比最小值还小就按最小值", () => {
    expect(defaultFloatSize({ width: 800, height: 500 })).toEqual({
      width: FLOAT_MIN_WIDTH,
      height: FLOAT_MIN_HEIGHT,
    });
  });

  it("最大 = 可视区域减去四周各一圈边距，不等于可视区域", () => {
    const huge = fitRect({ left: 0, top: 0, width: 99999, height: 99999 }, WIDE);
    expect(huge).toEqual({
      left: FLOAT_EDGE,
      top: FLOAT_EDGE,
      width: WIDE.width - 2 * FLOAT_EDGE,
      height: WIDE.height - 2 * FLOAT_EDGE,
    });
    expect(FLOAT_EDGE).toBeGreaterThanOrEqual(16);
    expect(FLOAT_EDGE).toBeLessThanOrEqual(24);
  });

  it("可视区域变小：先夹大小、再夹位置，整个窗口还在可视区域里", () => {
    const rect = { left: 1000, top: 600, width: 400, height: 250 };
    const small = { width: 600, height: 400 };
    const fitted = fitRect(rect, small);
    expect(fitted.width).toBe(400);
    expect(fitted.height).toBe(250);
    expect(fitted.left + fitted.width).toBeLessThanOrEqual(small.width - FLOAT_EDGE);
    expect(fitted.top + fitted.height).toBeLessThanOrEqual(small.height - FLOAT_EDGE);
    const tiny = fitRect(rect, { width: 300, height: 200 });
    expect(tiny).toEqual({ left: FLOAT_EDGE, top: FLOAT_EDGE, width: 300 - 2 * FLOAT_EDGE, height: 200 - 2 * FLOAT_EDGE });
  });
});

describe("拖和缩放", () => {
  const start = { left: 400, top: 300, width: 288, height: 180 };

  it("拖出可视区域夹回来（四个方向）", () => {
    expect(moveRect(start, 99999, 99999, WIDE)).toMatchObject({
      left: WIDE.width - FLOAT_EDGE - 288,
      top: WIDE.height - FLOAT_EDGE - 180,
    });
    expect(moveRect(start, -99999, -99999, WIDE)).toMatchObject({ left: FLOAT_EDGE, top: FLOAT_EDGE });
    expect(moveRect(start, 30, -20, WIDE)).toEqual({ ...start, left: 430, top: 280 });
  });

  it("拖右下角 / 左边 / 上边改大小；拖哪一边对面那一边不动", () => {
    expect(resizeRect(start, { right: true, bottom: true }, 50, 40, WIDE)).toEqual({ ...start, width: 338, height: 220 });
    const left = resizeRect(start, { left: true }, -60, 0, WIDE);
    expect(left).toEqual({ ...start, left: 340, width: 348 });
    expect(left.left + left.width).toBe(start.left + start.width);
    const top = resizeRect(start, { top: true }, 0, -50, WIDE);
    expect(top).toEqual({ ...start, top: 250, height: 230 });
    expect(top.top + top.height).toBe(start.top + start.height);
  });

  it("太大停在「可视区域减边距」，太小停在最小值", () => {
    const grown = resizeRect(start, { right: true, bottom: true }, 99999, 99999, WIDE);
    expect(grown.left + grown.width).toBe(WIDE.width - FLOAT_EDGE);
    expect(grown.top + grown.height).toBe(WIDE.height - FLOAT_EDGE);
    const leftmost = resizeRect(start, { left: true, top: true }, -99999, -99999, WIDE);
    expect(leftmost.left).toBe(FLOAT_EDGE);
    expect(leftmost.top).toBe(FLOAT_EDGE);
    const shrunk = resizeRect(start, { left: true, top: true }, 99999, 99999, WIDE);
    expect(shrunk.width).toBe(FLOAT_MIN_WIDTH);
    expect(shrunk.height).toBe(FLOAT_MIN_HEIGHT);
    // 缩的是左边、上边：右下角钉住。
    expect(shrunk.left + shrunk.width).toBe(start.left + start.width);
    expect(shrunk.top + shrunk.height).toBe(start.top + start.height);
  });

  it("拖标签出条：离标签条超过一段距离才算拆，擦着条边不算", () => {
    expect(isOutsideTabStrip(start, 450, 310)).toBe(false);
    expect(isOutsideTabStrip(start, 450, 300 + 34 + 10)).toBe(false);
    expect(isOutsideTabStrip(start, 450, 300 + 34 + 60)).toBe(true);
    expect(isOutsideTabStrip(start, 450, 300 - 60)).toBe(true);
    expect(isOutsideTabStrip(start, 400 + 288 + 60, 310)).toBe(true);
  });
});

describe("透明度", () => {
  it("最左 10%，不是 0；最右 100%", () => {
    expect(FLOAT_MIN_OPACITY).toBe(0.1);
    expect(clampOpacity(0)).toBe(0.1);
    expect(clampOpacity(-5)).toBe(0.1);
    expect(clampOpacity(7)).toBe(1);
    expect(clampOpacity(Number.NaN)).toBe(1);
  });

  it("滑条 s 落成两层：外壳 s、文字 (1+s)/2（衰减一半）；文字层里的底色补成 s / 文字，看起来是 s", () => {
    expect(floatOpacities(1)).toEqual({ shell: 1, text: 1, backgroundInText: 1 });
    // 作者举的那个例子：80% → 背景 80%、正文 90%。
    const eighty = floatOpacities(0.8);
    expect(eighty.shell).toBe(0.8);
    expect(eighty.text).toBeCloseTo(0.9, 10);
    expect(eighty.backgroundInText * eighty.text).toBeCloseTo(0.8, 10);
    // 最左：外壳 10%，文字 55%。
    expect(floatOpacities(0.1)).toMatchObject({ shell: 0.1, text: 0.55 });
    // 夹在 [10%, 100%] 里，同 `clampOpacity`。
    expect(floatOpacities(0).shell).toBe(0.1);
    expect(floatOpacities(Number.NaN)).toEqual({ shell: 1, text: 1, backgroundInText: 1 });
  });
});

describe("窗口与标签页的改法", () => {
  it("新建：一个「新标签页」、默认大小、开着、在最上面；再建一个不和上一个完全重叠", () => {
    const ids = counter();
    const first = createWindow(EMPTY_FLOAT_LAYOUT, WIDE, ids);
    const second = createWindow(first.layout, WIDE, ids);
    const [a, b] = second.layout.windows;
    expect(a.tabs.map((tab) => tab.title)).toEqual([NEW_TAB_TITLE]);
    expect([a.width, a.height]).toEqual([288, 180]);
    expect(a.minimized).toBe(false);
    expect(a.opacity).toBe(1);
    expect(second.layout.windows.at(-1)?.id).toBe(second.windowId);
    expect(a.left === b.left && a.top === b.top).toBe(false);
  });

  it("关掉中间那个之后再建，也不和剩下的任何一个完全重叠", () => {
    const ids = counter();
    let layout = EMPTY_FLOAT_LAYOUT;
    for (let n = 0; n < 3; n += 1) layout = createWindow(layout, WIDE, ids).layout;
    layout = { windows: layout.windows.filter((_, index) => index !== 1) };
    const next = createWindow(layout, WIDE, ids).layout.windows.at(-1)!;
    for (const win of layout.windows) expect(win.left === next.left && win.top === next.top).toBe(false);
  });

  it("最小化再聚焦：回到原来的位置大小，并放到最上面", () => {
    const ids = counter();
    let layout = oneWindow(ids);
    layout = createWindow(layout, WIDE, ids).layout;
    const first = layout.windows[0];
    layout = setWindowRect(layout, first.id, { left: 111, top: 222, width: 333, height: 144 });
    layout = minimizeWindow(layout, first.id);
    expect(layout.windows.find((win) => win.id === first.id)?.minimized).toBe(true);
    layout = focusWindow(layout, first.id);
    const back = layout.windows.at(-1)!;
    expect(back.id).toBe(first.id);
    expect(back).toMatchObject({ left: 111, top: 222, width: 333, height: 144, minimized: false });
  });

  it("关标签：关当前那个切到右边那个；关掉最后一个 = 关掉窗口", () => {
    const ids = counter();
    let layout = oneWindow(ids);
    const winId = layout.windows[0].id;
    layout = addTab(layout, winId, ids);
    layout = addTab(layout, winId, ids);
    const [t1, t2, t3] = layout.windows[0].tabs;
    expect(layout.windows[0].activeTabId).toBe(t3.id);
    layout = focusWindow(layout, winId);
    layout = closeTab(layout, winId, t3.id);
    expect(layout.windows[0].activeTabId).toBe(t2.id);
    layout = moveTab(layout, winId, t2.id, 0);
    expect(layout.windows[0].tabs.map((tab) => tab.id)).toEqual([t2.id, t1.id]);
    layout = closeTab(layout, winId, t2.id);
    layout = closeTab(layout, winId, t1.id);
    expect(layout.windows).toEqual([]);
  });

  it("拆标签：多一个窗口、里面是那个标签、大小和透明度同原窗口、原窗口少一个标签", () => {
    const ids = counter();
    let layout = oneWindow(ids);
    const source = layout.windows[0];
    layout = setWindowRect(layout, source.id, { left: 200, top: 150, width: 360, height: 240 });
    // 先把原窗口调淡：新窗口要「同原来那个」，不是默认的 100% 碰巧一样。
    layout = setWindowOpacity(layout, source.id, 0.4);
    layout = addTab(layout, source.id, ids);
    const moved = layout.windows[0].tabs[1];
    const result = detachTab(layout, source.id, moved.id, { left: 700, top: 500 }, WIDE, ids);
    expect(result.layout.windows).toHaveLength(2);
    const [left, right] = result.layout.windows;
    expect(left.tabs.map((tab) => tab.id)).not.toContain(moved.id);
    expect(left.tabs).toHaveLength(1);
    expect(right.id).toBe(result.windowId);
    expect(right.tabs).toEqual([moved]);
    expect([right.width, right.height]).toEqual([360, 240]);
    expect(right.opacity).toBe(0.4);
    expect(left.opacity).toBe(0.4);
    expect([right.left, right.top]).toEqual([700, 500]);
  });

  it("只剩一个标签页时不拆", () => {
    const layout = oneWindow();
    const win = layout.windows[0];
    const result = detachTab(layout, win.id, win.tabs[0].id, { left: 700, top: 500 }, WIDE);
    expect(result.windowId).toBeNull();
    expect(result.layout).toBe(layout);
  });
});

describe("记忆：读回来一律最小化、夹进当前可视区域、坏了当没记过", () => {
  const stored = {
    v: 1,
    windows: [
      {
        id: "w1",
        left: 100,
        top: 120,
        width: 400,
        height: 260,
        opacity: 0.45,
        minimized: false,
        activeTabId: "t2",
        tabs: [
          { id: "t1", title: NEW_TAB_TITLE },
          { id: "t2", title: NEW_TAB_TITLE },
        ],
      },
      {
        id: "w2",
        left: 1300,
        top: 800,
        width: 5000,
        height: 260,
        opacity: 0,
        minimized: false,
        activeTabId: "nope",
        tabs: [{ id: "t3", title: NEW_TAB_TITLE }],
      },
    ],
  };

  it("照记下的恢复：标签页、当前那个、透明度、上下层顺序；但一律先最小化", () => {
    const layout = parseStoredLayout(stored, WIDE);
    expect(layout.windows.map((win) => win.id)).toEqual(["w1", "w2"]);
    expect(layout.windows.every((win) => win.minimized)).toBe(true);
    expect(layout.windows[0]).toMatchObject({ left: 100, top: 120, width: 400, height: 260, opacity: 0.45, activeTabId: "t2" });
    // 记下的比这一刻的可视区域大：夹回来；透明度 0 夹到 10%；认不出的当前标签落到第一个。
    expect(layout.windows[1]).toMatchObject({ width: WIDE.width - 2 * FLOAT_EDGE, opacity: 0.1, activeTabId: "t3" });
    expect(layout.windows[1].left + layout.windows[1].width).toBeLessThanOrEqual(WIDE.width - FLOAT_EDGE);
  });

  it("坏的、形状不对的：当什么都没记（认得出的窗口照留）", () => {
    expect(parseStoredLayout(null, WIDE)).toEqual(EMPTY_FLOAT_LAYOUT);
    expect(parseStoredLayout("hello", WIDE)).toEqual(EMPTY_FLOAT_LAYOUT);
    expect(parseStoredLayout({ windows: 5 }, WIDE)).toEqual(EMPTY_FLOAT_LAYOUT);
    expect(
      parseStoredLayout(
        { windows: [{ id: "x", tabs: [], left: 0, top: 0, width: 1, height: 1 }, { id: "y" }, 7, ...stored.windows] },
        WIDE,
      ).windows.map((win) => win.id),
    ).toEqual(["w1", "w2"]);
  });

  it("store：localStorage 里是坏的、取用就抛、写不进去——读回来是空的，一次都不抛", () => {
    bindFloatLayoutBook(BOOK);
    window.localStorage.setItem(floatLayoutKey(BOOK), "{坏了");
    reloadFloatLayoutStore();
    expect(() => getFloatLayout()).not.toThrow();
    expect(getFloatLayout()).toEqual(EMPTY_FLOAT_LAYOUT);

    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      reloadFloatLayoutStore();
      expect(() => getFloatLayout()).not.toThrow();
      expect(getFloatLayout()).toEqual(EMPTY_FLOAT_LAYOUT);
      expect(() => updateFloatLayout((layout) => createWindow(layout, WIDE).layout)).not.toThrow();
      expect(getFloatLayout().windows).toHaveLength(1);
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("store：改一次就写进 localStorage；「刷新」之后读回来，全是最小化；键名带前缀、版本号和包名", () => {
    expect(floatLayoutKey(BOOK)).toMatch(/^navelstar\..+\.v\d+:巡夜录\.navelstar$/);
    bindFloatLayoutBook(BOOK);
    updateFloatLayout((layout) => createWindow(layout, WIDE).layout);
    const saved = JSON.parse(window.localStorage.getItem(floatLayoutKey(BOOK)) ?? "null");
    expect(saved.windows).toHaveLength(1);
    expect(getFloatLayout().windows[0].minimized).toBe(false);
    reloadFloatLayoutStore();
    expect(getFloatLayout().windows).toHaveLength(1);
    expect(getFloatLayout().windows[0].minimized).toBe(true);
  });
});

describe("布局 v2：按书分开记、标签页里记着哪张卡、v1 迁给当时那本书", () => {
  const OTHER = "另一本.navelstar";

  function openOne(packageName: string, left: number): string {
    bindFloatLayoutBook(packageName);
    let windowId = "";
    updateFloatLayout((layout) => {
      const next = createWindow(layout, WIDE);
      windowId = next.windowId;
      return setWindowRect(next.layout, next.windowId, { left, top: 200, width: 400, height: 300 });
    });
    return windowId;
  }

  it("换书各是各的：两本书各写各的那一格（键里带包名），换过去看到的是那本书自己的窗口", () => {
    const a = openOne(BOOK, 100);
    bindFloatLayoutBook(OTHER);
    expect(getFloatLayout()).toEqual(EMPTY_FLOAT_LAYOUT);
    const b = openOne(OTHER, 600);

    expect(JSON.parse(window.localStorage.getItem(floatLayoutKey(BOOK))!).windows.map((win: { id: string }) => win.id)).toEqual([a]);
    expect(JSON.parse(window.localStorage.getItem(floatLayoutKey(OTHER))!).windows.map((win: { id: string }) => win.id)).toEqual([b]);

    bindFloatLayoutBook(BOOK);
    expect(getFloatLayout().windows.map((win) => [win.id, win.left])).toEqual([[a, 100]]);
    bindFloatLayoutBook(OTHER);
    expect(getFloatLayout().windows.map((win) => [win.id, win.left])).toEqual([[b, 600]]);
  });

  it("没报过是哪本书：只在内存里改，不写任何一格", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    try {
      updateFloatLayout((layout) => createWindow(layout, WIDE).layout);
      expect(getFloatLayout().windows).toHaveLength(1);
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      setItem.mockRestore();
    }
  });

  const v1 = {
    v: 1,
    windows: [
      {
        id: "w1",
        left: 300,
        top: 180,
        width: 420,
        height: 280,
        opacity: 0.35,
        minimized: false,
        activeTabId: "t2",
        tabs: [
          { id: "t3", title: NEW_TAB_TITLE },
          { id: "t1", title: NEW_TAB_TITLE },
          { id: "t2", title: NEW_TAB_TITLE },
        ],
      },
      // 上一次是在大屏上开的：这一刻（jsdom 1024 × 768）放不下，显示时夹回来，**存下去的仍是原样**。
      { id: "w2", left: 1900, top: 1000, width: 500, height: 300, opacity: 1, minimized: true, activeTabId: "t4", tabs: [{ id: "t4", title: NEW_TAB_TITLE }] },
    ],
  };

  it("v1 迁给第一次读的那本书：位置、大小、透明度、标签页顺序、当前标签页都留着；标签页是空白的；v1 删掉", () => {
    window.localStorage.setItem(FLOAT_LAYOUT_V1_KEY, JSON.stringify(v1));
    bindFloatLayoutBook(BOOK);
    const [win, far] = getFloatLayout().windows;
    expect(win).toMatchObject({ id: "w1", left: 300, top: 180, width: 420, height: 280, opacity: 0.35, activeTabId: "t2" });
    expect(far.id).toBe("w2");
    expect(win.tabs).toEqual([
      { id: "t3", card: null, title: NEW_TAB_TITLE },
      { id: "t1", card: null, title: NEW_TAB_TITLE },
      { id: "t2", card: null, title: NEW_TAB_TITLE },
    ]);
    expect(window.localStorage.getItem(FLOAT_LAYOUT_V1_KEY)).toBeNull();
    // 存下去的是原样那一份（不是夹进这一刻可视区域之后的）：下次在大屏上开，还在原来那一处。
    const saved = JSON.parse(window.localStorage.getItem(floatLayoutKey(BOOK))!);
    expect(saved.windows[0]).toMatchObject({ left: 300, top: 180, width: 420, height: 280, opacity: 0.35 });
    expect(saved.windows[1]).toMatchObject({ left: 1900, top: 1000, width: 500, height: 300 });
  });

  it("v1 只迁一次：迁过之后开第二本书，那本书是空的", () => {
    window.localStorage.setItem(FLOAT_LAYOUT_V1_KEY, JSON.stringify(v1));
    bindFloatLayoutBook(BOOK);
    expect(getFloatLayout().windows.map((win) => win.id)).toEqual(["w1", "w2"]);
    bindFloatLayoutBook(OTHER);
    expect(getFloatLayout()).toEqual(EMPTY_FLOAT_LAYOUT);
  });

  it("这本书已经有自己的一份：不拿 v1 盖掉它，v1 照样删", () => {
    openOne(BOOK, 300);
    window.localStorage.setItem(FLOAT_LAYOUT_V1_KEY, JSON.stringify(v1));
    reloadFloatLayoutStore();
    expect(getFloatLayout().windows.map((win) => win.left)).toEqual([300]);
    expect(window.localStorage.getItem(FLOAT_LAYOUT_V1_KEY)).toBeNull();
  });

  it("标签页记着哪张卡，刷新读回来还在；认不出的卡（类名不在十一类里）当空白标签页，标签页留着", () => {
    bindFloatLayoutBook(BOOK);
    let windowId = "";
    let tabId = "";
    updateFloatLayout((layout) => {
      const next = createWindow(layout, WIDE);
      windowId = next.windowId;
      tabId = next.layout.windows[0].tabs[0].id;
      return openCardInTab(next.layout, windowId, tabId, { kind: "concept", id: "k1" }, "沈砚");
    });
    reloadFloatLayoutStore();
    expect(getFloatLayout().windows[0].tabs[0]).toEqual({ id: tabId, card: { kind: "concept", id: "k1" }, title: "沈砚" });

    const stored = JSON.parse(window.localStorage.getItem(floatLayoutKey(BOOK))!);
    stored.windows[0].tabs[0].card = { kind: "人物", id: "k1" };
    window.localStorage.setItem(floatLayoutKey(BOOK), JSON.stringify(stored));
    reloadFloatLayoutStore();
    expect(getFloatLayout().windows[0].tabs[0]).toEqual({ id: tabId, card: null, title: "沈砚" });
  });

  it("openCardInTab 换掉这一页（不多开一个）；同一张卡同一个名字原样返回", () => {
    const layout = oneWindow();
    const win = layout.windows[0];
    const tab = win.tabs[0];
    const opened = openCardInTab(layout, win.id, tab.id, { kind: "chapter", id: "c3" }, "第3章 青绫纸");
    expect(opened.windows[0].tabs).toEqual([{ id: tab.id, card: { kind: "chapter", id: "c3" }, title: "第3章 青绫纸" }]);
    expect(openCardInTab(opened, win.id, tab.id, { kind: "chapter", id: "c3" }, "第3章 青绫纸")).toBe(opened);
  });

  it("syncTabTitles：卡还在就跟上它此刻的名字；卡不在了名字不动（那是「原来是哪一张」）；都对得上原样返回", () => {
    const layout = oneWindow();
    const win = layout.windows[0];
    const opened = openCardInTab(layout, win.id, win.tabs[0].id, { kind: "material", id: "m1" }, "旧名");
    const renamed = syncTabTitles(opened, () => "新名");
    expect(renamed.windows[0].tabs[0].title).toBe("新名");
    expect(syncTabTitles(renamed, () => "新名")).toBe(renamed);
    expect(syncTabTitles(renamed, () => undefined)).toBe(renamed);
  });

  it("「←」一个标签页一摞，最多记 20 步，退的时候从最近那一步起；关了标签页那一摞也不要了", () => {
    for (let step = 0; step < FLOAT_BACK_LIMIT + 5; step += 1) pushFloatBack("tab-a", { kind: "chapter", id: `c${step}` });
    pushFloatBack("tab-b", null);
    const popped: (string | null)[] = [];
    for (;;) {
      const one = popFloatBack("tab-a");
      if (one === undefined) break;
      popped.push(one === null ? null : one.id);
    }
    expect(popped).toHaveLength(FLOAT_BACK_LIMIT);
    expect(popped[0]).toBe(`c${FLOAT_BACK_LIMIT + 4}`);
    expect(popped.at(-1)).toBe("c5");
    expect(popFloatBack("tab-b")).toBeNull();
    pushFloatBack("tab-c", null);
    forgetFloatBack(["tab-c"]);
    expect(popFloatBack("tab-c")).toBeUndefined();
  });

  it("「←」不存盘：刷新就没了", () => {
    pushFloatBack("tab-a", { kind: "chapter", id: "c1" });
    reloadFloatLayoutStore();
    expect(popFloatBack("tab-a")).toBeUndefined();
  });
});

describe("开着两个窗口：别的窗口改了这本书的布局，这一页跟上，不拿开页时那一份盖回去", () => {
  /*
   * 同 `appearance.test.tsx`「开着两个窗口」（order-fe-appearance-cross-tab）：这一份也是开页时读一次、之后每改一处整份写回。每一条都先让
   * 这一页读过、开过窗口，再让别的窗口写。
   */
  const KEY = floatLayoutKey(BOOK);

  /** 这一页开一个窗口（开着、不是最小化），摆在 (100, 200)，第一个标签页开着一张卡。交回窗口和标签页的 id。 */
  function openHere(title = "巡夜司"): { windowId: string; tabId: string } {
    bindFloatLayoutBook(BOOK);
    let windowId = "";
    let tabId = "";
    updateFloatLayout((layout) => {
      const next = createWindow(layout, WIDE);
      windowId = next.windowId;
      tabId = next.layout.windows.find((win) => win.id === windowId)!.tabs[0].id;
      const placed = setWindowRect(next.layout, windowId, { left: 100, top: 200, width: 400, height: 300 });
      return openCardInTab(placed, windowId, tabId, { kind: "concept", id: "k2" }, title);
    });
    return { windowId, tabId };
  }

  /** 那边手里的那一份：这一页刚存下的那一串，照 `change` 改过。 */
  function there(change: (stored: { windows: Record<string, unknown>[] }) => void): string {
    const stored = JSON.parse(window.localStorage.getItem(KEY) as string);
    change(stored);
    return JSON.stringify(stored);
  }

  it("别的窗口挪了窗口、调了透明度：这一页不刷新就读到新的，订阅的跟着重画；收到了不往回写", () => {
    openHere();
    const { result } = renderHook(() => useFloatLayout(BOOK));
    expect(result.current.windows[0].left).toBe(100);

    const writes = storageWrittenElsewhere(
      KEY,
      there((stored) => Object.assign(stored.windows[0], { left: 300, opacity: 0.4 })),
    );

    expect(result.current.windows[0]).toMatchObject({ left: 300, opacity: 0.4 });
    expect(getFloatLayout().windows[0]).toMatchObject({ left: 300, opacity: 0.4 });
    expect(writes).toBe(0);
  });

  it("收到之后这一页再开一个窗口：存下去的那一份里那边挪过的位置还在，不是这一页开页时那一份", () => {
    openHere();
    storageWrittenElsewhere(KEY, there((stored) => Object.assign(stored.windows[0], { left: 300 })));

    updateFloatLayout((layout) => createWindow(layout, WIDE).layout);

    const saved = JSON.parse(window.localStorage.getItem(KEY) as string);
    expect(saved.windows).toHaveLength(2);
    expect(saved.windows[0].left).toBe(300);
  });

  it("开没开、标签页记下的名字留这一页的：那边一动，这一页开着的窗口不收起来；那边新开的窗口在这一页是最小化的；两页卡名不一样也不来回写", () => {
    const { windowId, tabId } = openHere("巡夜司");
    const created = createWindow(EMPTY_FLOAT_LAYOUT, WIDE, counter("那边"));
    const theirs = created.layout.windows[0];
    const incoming = there((stored) => {
      // 那边把这个窗口最小化了、那张卡在那边已经改了名；另开了一个窗口（开着）。
      Object.assign(stored.windows[0], { minimized: true });
      (stored.windows[0].tabs as { title: string }[])[0].title = "巡夜司（改名）";
      stored.windows.push({ ...theirs, minimized: false });
    });

    storageWrittenElsewhere(KEY, incoming);

    const [mine, other] = getFloatLayout().windows;
    expect(mine).toMatchObject({ id: windowId, minimized: false });
    expect(mine.tabs[0]).toMatchObject({ id: tabId, title: "巡夜司" });
    expect(other).toMatchObject({ id: theirs.id, minimized: true });
    // 这一页按自己手里的书同步名字（`FloatWindows` 画完那一下）：都对得上，原样返回、不写——不然那边收到又同步回「改名」，两页来回写个没完。
    const layout = getFloatLayout();
    expect(syncTabTitles(layout, () => "巡夜司")).toBe(layout);
  });

  it("同一个标签页在那边换了一张卡：名字照那边的（那是另一张卡的名字，不是这一页同一张卡的旧名）", () => {
    const { tabId } = openHere("巡夜司");
    const incoming = there((stored) => {
      Object.assign((stored.windows[0].tabs as Record<string, unknown>[])[0], { card: { kind: "material", id: "m1" }, title: "北衙旧档" });
    });

    storageWrittenElsewhere(KEY, incoming);

    expect(getFloatLayout().windows[0].tabs[0]).toEqual({ id: tabId, card: { kind: "material", id: "m1" }, title: "北衙旧档" });
  });

  it("别的书那一格、别的钥匙不重读；这本书那一格被删了（newValue 为 null）回空的", () => {
    openHere();
    const before = getFloatLayout();

    storageWrittenElsewhere(floatLayoutKey("另一本.navelstar"), JSON.stringify({ v: 2, windows: [] }));
    storageWrittenElsewhere("navelstar.appearance.v1", JSON.stringify({ font: "kai" }));
    expect(getFloatLayout()).toBe(before);

    storageWrittenElsewhere(KEY, null);
    expect(getFloatLayout()).toEqual(EMPTY_FLOAT_LAYOUT);
  });
});

describe("live 带作者去看一条笔记提议（G 单，`revealInFloat`）", () => {
  const NOTE = { kind: "note", id: "n1" } as const;

  it("一个窗口都没有：新建一个、目录打开；给了笔记就另开一页并切过去", () => {
    const ids = counter();
    const opened = revealInFloat(EMPTY_FLOAT_LAYOUT, WIDE, null, "", ids);
    expect(opened.windows).toHaveLength(1);
    expect(opened.windows[0].sidebarOpen).toBe(true);
    expect(opened.windows[0].tabs.map((tab) => tab.card)).toEqual([null]);

    const withNote = revealInFloat(EMPTY_FLOAT_LAYOUT, WIDE, NOTE, "青绫纸的来路", counter());
    const win = withNote.windows[0];
    expect(win.tabs.map((tab) => tab.card)).toEqual([null, NOTE]);
    expect(win.activeTabId).toBe(win.tabs[1].id);
    expect(win.tabs[1].title).toBe("青绫纸的来路");
  });

  it("最上面那个窗口最小化了、目录收着：打开它、目录打开；作者当前那一页不换掉", () => {
    const ids = counter();
    const one = oneWindow(ids);
    const id = one.windows[0].id;
    const shut = setSidebarOpen(minimizeWindow(openCardInTab(one, id, one.windows[0].tabs[0].id, { kind: "material", id: "m1" }, "旧例"), id), id, false);
    const next = revealInFloat(shut, WIDE, NOTE, "青绫纸的来路", ids);
    const win = next.windows[0];
    expect(win.minimized).toBe(false);
    expect(win.sidebarOpen).toBe(true);
    expect(win.tabs.map((tab) => tab.card)).toEqual([{ kind: "material", id: "m1" }, NOTE]);
  });

  it("那张笔记已经开在哪个窗口的哪一页：切过去、摆到最上面，不多开一页；一样都不用动就原样返回", () => {
    const ids = counter();
    const first = createWindow(EMPTY_FLOAT_LAYOUT, WIDE, ids);
    const holder = first.windowId;
    const withNote = openCardInTab(first.layout, holder, first.layout.windows[0].tabs[0].id, NOTE, "青绫纸的来路");
    const two = createWindow(addTab(withNote, holder, ids), WIDE, ids).layout;
    const next = revealInFloat(two, WIDE, NOTE, "青绫纸的来路", ids);
    expect(next.windows.at(-1)?.id).toBe(holder);
    const win = next.windows.at(-1)!;
    expect(win.tabs).toHaveLength(2);
    expect(win.tabs.find((tab) => tab.id === win.activeTabId)?.card).toEqual(NOTE);
    expect(revealInFloat(next, WIDE, NOTE, "青绫纸的来路", ids)).toBe(next);
  });
});
