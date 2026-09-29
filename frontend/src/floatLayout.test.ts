import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_FLOAT_LAYOUT,
  FLOAT_EDGE,
  FLOAT_LAYOUT_KEY,
  FLOAT_MIN_HEIGHT,
  FLOAT_MIN_OPACITY,
  FLOAT_MIN_WIDTH,
  NEW_TAB_TITLE,
  addTab,
  clampOpacity,
  closeTab,
  createWindow,
  defaultFloatSize,
  detachTab,
  fitRect,
  focusWindow,
  getFloatLayout,
  isOutsideTabStrip,
  minimizeWindow,
  moveRect,
  moveTab,
  parseStoredLayout,
  reloadFloatLayoutStore,
  resizeRect,
  setWindowOpacity,
  setWindowRect,
  updateFloatLayout,
  type FloatLayout,
} from "./floatLayout";

/**
 * 浮窗那一半不碰 DOM 的规则（`floatLayout.ts`）：几何、改法、localStorage。界面那一半在 `variants/float-windows.test.tsx`，
 * 那边从按钮点进来问同样几件事——这边把边界上的数一格一格钉住。
 */

const WIDE = { width: 1440, height: 900 };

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
    window.localStorage.setItem(FLOAT_LAYOUT_KEY, "{坏了");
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

  it("store：改一次就写进 localStorage；「刷新」之后读回来，全是最小化；键名带前缀和版本号", () => {
    expect(FLOAT_LAYOUT_KEY).toMatch(/^navelstar\..+\.v\d+$/);
    updateFloatLayout((layout) => createWindow(layout, WIDE).layout);
    const saved = JSON.parse(window.localStorage.getItem(FLOAT_LAYOUT_KEY) ?? "null");
    expect(saved.windows).toHaveLength(1);
    expect(getFloatLayout().windows[0].minimized).toBe(false);
    reloadFloatLayoutStore();
    expect(getFloatLayout().windows).toHaveLength(1);
    expect(getFloatLayout().windows[0].minimized).toBe(true);
  });
});
