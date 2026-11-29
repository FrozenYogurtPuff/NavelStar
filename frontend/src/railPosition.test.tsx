import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  ICON_RAIL_HEIGHT,
  ICON_RAIL_WIDTH,
  RAIL_POSITIONS,
  fitWidths,
  getAppearance,
  groupWidth,
  railInRow,
  railInset,
  reloadAppearanceStore,
  rightMaxWidth,
  setAppearance,
  type RailPosition,
} from "./appearance";
import { work } from "./fixture";
import { SessionProvider } from "./session";
import { AppearancePanel } from "./settings/AppearancePanel";
import { storageWrittenElsewhere } from "./test-setup";
import { VariantA } from "./variants/VariantA";

/**
 * 图标栏位置（作者 11-19：「最左侧边栏可以指定位置，默认在最上（以后就是最上边栏），也可以改为最左、最下、最右，在设置中进行调整」，单子 order-1119-layout-text A）。
 * 存法在 `appearance.ts` 的 `railPosition`，排法在 `variants/IconRail.tsx` 和 `VariantA.tsx` 的 `Workbench`，设置在 `settings/AppearancePanel.tsx`。
 * 真浏览器里量的（四个位置点得到、不相交、「更多」在窗口里、横着时挪进「更多」的先后）在 e2e `rail-position.spec.ts`。
 */
const KEY = "navelstar.appearance.v1";

describe("图标栏位置 · 存法", () => {
  it("缺省「上」；设置里那四格的先后是 上 / 左 / 下 / 右，名字照常见软件（顶部 / 左侧 / 底部 / 右侧）", () => {
    expect(DEFAULT_APPEARANCE.railPosition).toBe("top");
    expect(getAppearance().railPosition).toBe("top");
    expect(RAIL_POSITIONS).toEqual([
      { id: "top", label: "顶部" },
      { id: "left", label: "左侧" },
      { id: "bottom", label: "底部" },
      { id: "right", label: "右侧" },
    ]);
  });

  it("升级上来的人也落到「上」：老版本存的那一份没有这一格（图标栏那时一直在左），读出来是「上」，别的格照旧", () => {
    // 11-18 那一版存下的样子：整份存，没有 `railPosition`。
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ ...DEFAULT_APPEARANCE, railPosition: undefined, fontSize: 24, leftWidth: 300, rightWidth: 520 }),
    );
    reloadAppearanceStore();
    expect(getAppearance()).toMatchObject({ railPosition: "top", fontSize: 24, leftWidth: 300, rightWidth: 520 });
  });

  it("认得的四种原样读回；写坏了的（大小写、旧叫法、数字）当缺省「上」", () => {
    for (const position of ["left", "bottom", "right", "top"] satisfies RailPosition[]) {
      window.localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_APPEARANCE, railPosition: position }));
      reloadAppearanceStore();
      expect(getAppearance().railPosition).toBe(position);
    }
    for (const bad of ["Left", "leftRail", 1, null, true]) {
      window.localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_APPEARANCE, railPosition: bad }));
      reloadAppearanceStore();
      expect(getAppearance().railPosition).toBe("top");
    }
  });

  it("改了存下去、刷新还在；别的窗口改了这一页跟上", () => {
    setAppearance({ railPosition: "right" });
    expect(JSON.parse(window.localStorage.getItem(KEY) as string).railPosition).toBe("right");
    reloadAppearanceStore();
    expect(getAppearance().railPosition).toBe("right");
    storageWrittenElsewhere(KEY, JSON.stringify({ ...getAppearance(), railPosition: "bottom" }));
    expect(getAppearance().railPosition).toBe("bottom");
  });

  it("宽度账：竖着（左 / 右）从窗口宽里减图标栏那 68，横着（上 / 下）不减", () => {
    expect(railInRow("left")).toBe(ICON_RAIL_WIDTH);
    expect(railInRow("right")).toBe(ICON_RAIL_WIDTH);
    expect(railInRow("top")).toBe(0);
    expect(railInRow("bottom")).toBe(0);
    // 1200 的 70% 是 840；左栏 420：竖着只剩 1200 − 68 − 420 = 712，横着 1200 − 420 = 780。
    expect(rightMaxWidth(1200, 420, railInRow("left"))).toBe(712);
    expect(rightMaxWidth(1200, 420, railInRow("top"))).toBe(780);
    expect(fitWidths(420, 9999, 1200, railInRow("bottom"))).toEqual({ left: 420, right: 780 });
    // 两组都是页面、没拖过：两组平分「窗口 − 图标栏（竖着时）− 列表栏」。
    expect(groupWidth({ ...DEFAULT_APPEARANCE, railPosition: "top" }, "page", 1440)).toBe(600);
    expect(groupWidth({ ...DEFAULT_APPEARANCE, railPosition: "left" }, "page", 1440)).toBe(566);
  });

  it("贴着窗口边的常驻提示从图标栏那一边让开它那么宽 / 高（升级提示在左下、页面不是最新在顶上）", () => {
    expect(ICON_RAIL_HEIGHT).toBe(58);
    expect(railInset("top")).toEqual({ top: 58, left: 0, bottom: 0, right: 0 });
    expect(railInset("left")).toEqual({ top: 0, left: ICON_RAIL_WIDTH, bottom: 0, right: 0 });
    expect(railInset("bottom")).toEqual({ top: 0, left: 0, bottom: 58, right: 0 });
    expect(railInset("right")).toEqual({ top: 0, left: 0, bottom: 0, right: ICON_RAIL_WIDTH });
  });
});

function mount() {
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

const rail = () => screen.getByRole("navigation", { name: "页面" });
const workbench = () => document.querySelector<HTMLElement>("[data-workbench]")!;
const editor = () => screen.getByRole("textbox", { name: "章节正文" });
const more = () => within(rail()).getByRole("button", { name: "更多" });
const launcher = () => within(rail()).getByRole("button", { name: "浮窗" });

describe("图标栏位置 · 排法", () => {
  it("缺省在上：整页竖排（图标栏一条横栏在最上面），中间那几组横着排、横着滚，左下那一组到了右头、边线在左边", () => {
    mount();
    expect(rail().dataset.railPosition).toBe("top");
    expect(workbench().className).toContain("flex-col");
    // 横着不写死宽（占满那一行）、写死高 58；底边一道线。
    expect(rail().style.width).toBe("");
    expect(rail().style.height).toBe(`${ICON_RAIL_HEIGHT}px`);
    expect(rail().className).toContain("border-b");
    expect(rail().className).not.toContain("order-last");
    const pages = rail().querySelector<HTMLElement>("[data-rail-pages]")!;
    expect(pages.className).toContain("overflow-x-auto");
    expect(pages.className).not.toContain("overflow-y-auto");
    const bottom = rail().querySelector<HTMLElement>("[data-rail-bottom]")!;
    expect(bottom.className).toContain("flex-row");
    expect(bottom.className).toContain("border-l");
    // 先后同竖着：（书架，单挂时没有）| 正文 | 故事计划那四项 | 世界观两项 | 协作 …… 历史、浮窗、设置、更多。~~书架后面「侧栏」~~：作者 11-20 挪到列表栏书名左边
    // （单子 order-1119-layout-text F 第 2 条，`tabs/SidebarToggle.tsx`），图标栏里没有它了。
    const order = [...rail().querySelectorAll<HTMLElement>("[data-rail-item]")].map((item) => item.dataset.railItem);
    expect(order).toEqual(["write", "tree", "volumes", "timeline", "chronology", "setting", "material", "collab", "history", "settings", "more"]);
    expect(rail().querySelector("[data-sidebar-toggle]")).toBeNull();
    expect(launcher().closest("[data-rail-bottom]")).toBe(bottom);
  });

  it("分隔线：横着（上 / 下）头一组「创作」前面那道竖线不画、那一行小字照留，后三组前面各一道；竖着（左 / 右）四组照旧「─字─」两边各一道（作者 11-20「创作按钮前面不需要有分割线」，单子 order-rail-noline）", () => {
    mount();
    for (const { id: position } of RAIL_POSITIONS) {
      act(() => setAppearance({ railPosition: position }));
      const dividers = [...rail().querySelectorAll<HTMLElement>("[data-rail-divider]")];
      expect(dividers.map((divider) => divider.textContent), position).toEqual(["创作", "故事计划", "世界观", "智能体"]);
      const vertical = position === "left" || position === "right";
      expect(
        dividers.map((divider) => divider.querySelectorAll("i").length),
        `${position}：每一组前面几道线`,
      ).toEqual(vertical ? [2, 2, 2, 2] : [0, 1, 1, 1]);
    }
  });

  it("换位置当场生效，图标栏、正文都是原来那个节点（只换排法，不重挂）；在右、在下画到最后（order-last），边线跟着朝里", () => {
    mount();
    const nav = rail();
    const text = editor();
    const expectations: Record<RailPosition, { dir: string; border: string; last: boolean; width: string }> = {
      left: { dir: "flex-row", border: "border-r", last: false, width: `${ICON_RAIL_WIDTH}px` },
      right: { dir: "flex-row", border: "border-l", last: true, width: `${ICON_RAIL_WIDTH}px` },
      bottom: { dir: "flex-col", border: "border-t", last: true, width: "" },
      top: { dir: "flex-col", border: "border-b", last: false, width: "" },
    };
    for (const [position, want] of Object.entries(expectations) as [RailPosition, (typeof expectations)[RailPosition]][]) {
      act(() => setAppearance({ railPosition: position }));
      expect(rail()).toBe(nav);
      expect(editor()).toBe(text);
      expect(nav.dataset.railPosition).toBe(position);
      expect(workbench().className).toContain(want.dir);
      expect(nav.className).toContain(want.border);
      expect(nav.className.includes("order-last")).toBe(want.last);
      expect(nav.style.width).toBe(want.width);
    }
  });

  it("「更多」菜单、浮窗列表往窗口里面弹：在左往右、在右往左（底边对齐），在上往下、在下往上（右边对齐）", () => {
    mount();
    const placements: Record<RailPosition, string[]> = {
      left: ["left-full", "bottom-0"],
      right: ["right-full", "bottom-0"],
      top: ["top-full", "right-0"],
      bottom: ["bottom-full", "right-0"],
    };
    for (const [position, classes] of Object.entries(placements) as [RailPosition, string[]][]) {
      act(() => setAppearance({ railPosition: position }));
      fireEvent.click(more());
      const menu = document.querySelector<HTMLElement>("[data-rail-more-menu-place]")!;
      expect(menu.dataset.railMoreMenuPlace).toBe(position);
      for (const one of classes) expect(menu.className.split(" ")).toContain(one);
      fireEvent.click(more());
      expect(document.querySelector("[data-rail-more-menu]")).toBeNull();

      fireEvent.click(launcher());
      const list = document.querySelector<HTMLElement>("[data-float-list-placement]")!;
      for (const one of classes) expect(list.className.split(" ")).toContain(one);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(document.querySelector("[data-float-list]")).toBeNull();
    }
  });
});

describe("图标栏位置 · 横着时放不下挪进「更多」", () => {
  const proto = HTMLElement.prototype;
  const held = {
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth")!,
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight")!,
    clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!,
  };
  /** 量出来的样子：每一项 56 宽（「更多」那一颗），中间那几组自然宽 `natural`，那一格给得出 `room`。竖着量的高一律 0（不挪）。 */
  function measure(natural: number, room: number) {
    Object.defineProperty(proto, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.railItem === "more") return 56;
        if (this.hasAttribute("data-rail-pages-list")) return natural;
        return 0;
      },
    });
    Object.defineProperty(proto, "offsetHeight", { configurable: true, get: () => 0 });
    Object.defineProperty(Element.prototype, "clientWidth", {
      configurable: true,
      get(this: Element) {
        return this.hasAttribute("data-rail-pages") ? room : 0;
      },
    });
  }
  afterEach(() => {
    Object.defineProperty(proto, "offsetWidth", held.offsetWidth);
    Object.defineProperty(proto, "offsetHeight", held.offsetHeight);
    Object.defineProperty(Element.prototype, "clientWidth", held.clientWidth);
  });
  const moved = () => [...document.querySelectorAll<HTMLElement>("[data-rail-more-moved]")].map((row) => row.dataset.railMoreMoved);

  it("按宽量：差一项挪历史、差两项再挪设置、差三项再挪浮窗（同竖着的先后，开发者模式关着没有调试）", () => {
    measure(700, 700 - 58);
    mount();
    fireEvent.click(more());
    // 差 58，每挪一项省 56 + 2：挪一项。
    expect(moved()).toEqual(["history"]);
    expect(rail().querySelector('[data-rail-item="history"]')).toBeNull();
    expect(rail().querySelector('[data-rail-item="settings"]')).not.toBeNull();
  });

  it("差三项：历史、设置、浮窗都进「更多」（菜单里照图标栏里从左到右的先后：历史、浮窗、设置）", () => {
    measure(700, 700 - 3 * 58);
    mount();
    fireEvent.click(more());
    expect(moved()).toEqual(["history", "float", "settings"]);
  });

  it("竖着时不看宽：同样的宽度量法、换到左边一项都不挪", () => {
    measure(700, 700 - 3 * 58);
    setAppearance({ railPosition: "left" });
    mount();
    fireEvent.click(more());
    expect(moved()).toEqual([]);
  });
});

describe("图标栏位置 · 设置里那一格", () => {
  beforeEach(() => {
    reloadAppearanceStore();
  });

  it("设置 → 外观「图标栏位置」：四格、缺省「顶部」选中；点哪一格立刻改那一份设置、选中跟着走", () => {
    render(<AppearancePanel />);
    const group = screen.getByRole("radiogroup", { name: "图标栏位置" });
    const options = within(group).getAllByRole("radio");
    // 选中那一格名字后面多一个勾（同主题卡片）。
    expect(options.map((one) => one.textContent)).toEqual(["顶部✓", "左侧", "底部", "右侧"]);
    expect(within(group).getByRole("radio", { name: "顶部" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(group).getByRole("radio", { name: "右侧" }));
    expect(getAppearance().railPosition).toBe("right");
    expect(within(group).getByRole("radio", { name: "右侧" })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: "顶部" })).toHaveAttribute("aria-checked", "false");
  });

  it("别处改了（另一处设置、另一个窗口）这一格当场跟着变", () => {
    render(<AppearancePanel />);
    act(() => setAppearance({ railPosition: "bottom" }));
    expect(screen.getByRole("radio", { name: "底部" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("交换区域时不修改布局宽度 · 设置 → 外观那一格", () => {
  beforeEach(() => {
    reloadAppearanceStore();
  });

  it("位于「图标栏位置」下方、默认不勾选；勾选/取消立刻写入 appearance，重开保留", () => {
    const first = render(<AppearancePanel />);
    const railSection = document.querySelector("[data-rail-position-setting]")!;
    const swapSection = document.querySelector("[data-swap-keep-width-setting]")!;
    // 顺序确认：在「图标栏位置」之后。
    expect(Boolean(railSection.compareDocumentPosition(swapSection) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    const checkbox = screen.getByRole("checkbox", { name: "交换区域时不修改布局宽度" });
    expect(checkbox).not.toBeChecked();
    expect(getAppearance().swapKeepLayoutWidth).toBe(false);

    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(getAppearance().swapKeepLayoutWidth).toBe(true);

    // 模拟刷新重开（内存重载 + 重新渲染），勾选状态保留。
    first.unmount();
    reloadAppearanceStore();
    render(<AppearancePanel />);
    const reopened = screen.getByRole("checkbox", { name: "交换区域时不修改布局宽度" });
    expect(reopened).toBeChecked();

    fireEvent.click(reopened);
    expect(reopened).not.toBeChecked();
    expect(getAppearance().swapKeepLayoutWidth).toBe(false);
  });

  it("别处改了 swapKeepLayoutWidth 时复选框当场同步", () => {
    render(<AppearancePanel />);
    const checkbox = screen.getByRole("checkbox", { name: "交换区域时不修改布局宽度" });
    expect(checkbox).not.toBeChecked();
    act(() => setAppearance({ swapKeepLayoutWidth: true }));
    expect(checkbox).toBeChecked();
  });
});
