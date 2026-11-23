import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { tabBarHit } from "./tabDrag";

/**
 * 标签多了先变窄、再放不下挪进「⌄ N」、当前那个一直在（作者 11-22，单子 order-tab-overflow）。jsdom 不排版：这里给标签栏一个宽（`clientWidth`）、给最小化和 [+]
 * 两块一个宽（`offsetWidth`），jsdom 里没有样式表，两头的空和标签之间的缝都是 0——每个标签最窄 100、「⌄」带数时 40，画得下几个 = ⌊(栏宽 − 70 − 1 − 40) / 100⌋。
 * 真浏览器里量（不横滚、高度不变、1280 / 1920、拖）在 e2e `tabs-overflow.spec.ts`。
 */
const FIXED = { minimize: 36, add: 34 };
let barWidth = 0;
let rightWidth = 0;
const observers = new Set<() => void>();

beforeEach(() => {
  barWidth = 0;
  rightWidth = 0;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.tabBar === "left" ? barWidth : this.dataset.tabBar === "right" ? rightWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.tabBarFixed === undefined) return 0;
    return this.querySelector("[data-tab-new]") !== null ? FIXED.add : FIXED.minimize;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe() {
        observers.add(this.callback);
      }
      disconnect() {
        observers.delete(this.callback);
      }
      unobserve() {}
    },
  );
});

afterEach(() => {
  observers.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 窗口 / 分隔线拖宽拖窄：左边标签栏换一个宽，`ResizeObserver` 报一次。 */
const resize = (width: number) =>
  act(() => {
    barWidth = width;
    for (const callback of [...observers]) callback();
  });

const left = () => document.querySelector<HTMLElement>('[data-tab-group="left"]')!;
/** 左边标签栏里画着的那几个（按先后，全名）。 */
const drawn = () => [...left().querySelectorAll('[role="tablist"] [role="tab"][data-tab-id]')].map((one) => one.getAttribute("aria-label"));
const selected = () => left().querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("aria-label");
const listButton = () => left().querySelector<HTMLElement>("[data-tab-list]")!;
const hiddenCount = () => listButton().getAttribute("data-tab-hidden-count");
const KINDS = ["tree", "volumes", "timeline", "chronology", "setting", "material", "history", "settings"] as const;
/** 左组从新书的「1 入司」起，用 [+] 再开 8 种页面：一共 9 个，最后开的「设置」是当前那个。 */
const ALL = ["1 入司", "故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料", "历史", "设置"];

function openNine(width: number) {
  barWidth = width;
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
  for (const kind of KINDS) {
    fireEvent.click(left().querySelector<HTMLElement>('[data-tab-new="left"]')!);
    fireEvent.click(document.querySelector<HTMLElement>(`[data-tab-new-menu="left"] [data-tab-new-kind="${kind}"]`)!);
  }
}

const openList = () => {
  fireEvent.click(listButton());
  return screen.getByRole("menu", { name: "这一栏全部标签" });
};

describe("标签多了：先变窄，放不下的挪进「⌄ N」", () => {
  it("画得下就全画、「⌄」不带数；量不出宽（没排版）也全画", () => {
    openNine(1200);
    expect(drawn()).toEqual(ALL);
    expect(hiddenCount()).toBe("0");
    expect(listButton()).toHaveAccessibleName("列出这一栏全部标签");
    expect(listButton().textContent).toBe("");
    resize(0);
    expect(drawn()).toEqual(ALL);
  });

  it("几个宽度下画几个、藏几个、「⌄」上的数：560 画 4 个藏 5 个、700 画 5 个藏 4 个、1000（9 个正好放得下）全画", () => {
    // 560：(560 − 70 − 1 − 40) / 100 = 4.49 → 4。
    openNine(560);
    expect(drawn()).toHaveLength(4);
    expect(hiddenCount()).toBe("5");
    expect(listButton().textContent).toBe("5");
    expect(listButton()).toHaveAccessibleName("列出这一栏全部标签（5 个未显示）");
    resize(700);
    expect(drawn()).toHaveLength(5);
    expect(hiddenCount()).toBe("4");
    // 9 个最窄要 900：不带数的「⌄」28，栏宽 900 + 70 + 1 + 28 = 999 正好放得下；998 就差 1、按带数的「⌄」算画 8 个（(998 − 111) / 100 = 8.87）。
    resize(998);
    expect(drawn()).toHaveLength(8);
    expect(hiddenCount()).toBe("1");
    resize(999);
    expect(drawn()).toEqual(ALL);
    expect(hiddenCount()).toBe("0");
  });

  it("当前那个排在被藏的那一截：顶掉最后一个画得下的位置（先后照旧）；切回前面那一截，后面照旧画前几个", () => {
    openNine(560);
    // 最后开的「设置」是当前那个，排第 9：它顶掉第 4 个。
    expect(selected()).toBe("设置");
    expect(drawn()).toEqual(["1 入司", "故事线", "大纲", "设置"]);
    fireEvent.click(screen.getByRole("tab", { name: "1 入司" }));
    expect(drawn()).toEqual(["1 入司", "故事线", "大纲", "时间轴"]);
    expect(hiddenCount()).toBe("5");
  });

  it("「⌄」点开列全部：先列栏里画着的、一道线下面是没画的（各自照先后）；点一个没画的切过去，它进标签栏", () => {
    openNine(560);
    fireEvent.click(screen.getByRole("tab", { name: "1 入司" }));
    const menu = openList();
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    expect(items.map((one) => one.textContent)).toEqual(ALL);
    expect(items.map((one) => one.hasAttribute("data-tab-hidden"))).toEqual([false, false, false, false, true, true, true, true, true]);
    const line = menu.querySelector("[data-tab-hidden-line]")!;
    expect(line.nextElementSibling?.textContent).toBe("时序图");
    fireEvent.click(items[7]);
    expect(selected()).toBe("历史");
    expect(drawn()).toEqual(["1 入司", "故事线", "大纲", "历史"]);
    // 换进来以后，菜单里线下面是「时间轴」起没画的那几个（它前后各几个）。
    const again = openList();
    expect([...again.querySelectorAll('[role="menuitem"][data-tab-hidden]')].map((one) => one.textContent)).toEqual(["时间轴", "时序图", "设定卡", "参考资料", "设置"]);
  });

  it("一个都没藏时「⌄」菜单照原来：全部按先后、没有那道线", () => {
    openNine(1200);
    const menu = openList();
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((one) => one.textContent)).toEqual(ALL);
    expect(menu.querySelector("[data-tab-hidden-line]")).toBeNull();
  });

  it("变宽 / 关掉几个：藏着的挪回来", () => {
    openNine(560);
    resize(1200);
    expect(drawn()).toEqual(ALL);
    resize(560);
    expect(hiddenCount()).toBe("5");
    // 关掉 5 个（关当前那个）：剩 4 个，最窄要 400，不带数的「⌄」放得下（560 − 70 − 1 − 28 = 461）。
    for (let n = 0; n < 5; n += 1) fireEvent.click(screen.getByRole("button", { name: `关闭「${selected()}」` }));
    expect(drawn()).toHaveLength(4);
    expect(hiddenCount()).toBe("0");
  });

  it("左右两组各算各的：左边窄到只画 1 个（当前那个）、藏 8 个，右边那一个照旧、「⌄」不带数", () => {
    rightWidth = 150;
    openNine(150);
    expect(drawn()).toEqual(["设置"]);
    expect(hiddenCount()).toBe("8");
    const right = document.querySelector<HTMLElement>('[data-tab-group="right"]')!;
    expect([...right.querySelectorAll('[role="tablist"] [role="tab"]')].map((one) => one.getAttribute("aria-label"))).toEqual(["协作"]);
    expect(right.querySelector("[data-tab-list]")?.getAttribute("data-tab-hidden-count")).toBe("0");
  });
});

/*
  拖过来插在哪（`tabBarHit`）：藏了几个以后，栏里第几个 ≠ 这一组里第几个。搭一条假的标签栏（jsdom 不排版，位置写死），栏里画着 A(0) B(1) 和换进来的当前那个 F(5)，
  C D E 藏着。
*/
describe("藏了几个以后拖过来插在哪：按这一组里的先后算", () => {
  const rect = (left: number, width: number, top = 0, height = 36) =>
    ({ left, right: left + width, top, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  function fakeBar(chips: { id: string; order: number }[]) {
    const bar = document.createElement("div");
    bar.dataset.tabBar = "left";
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(rect(0, 600));
    const list = document.createElement("div");
    list.setAttribute("role", "tablist");
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(0, 400));
    chips.forEach((one, index) => {
      const chip = document.createElement("div");
      chip.setAttribute("role", "tab");
      chip.dataset.tabId = one.id;
      chip.dataset.tabOrder = String(one.order);
      vi.spyOn(chip, "getBoundingClientRect").mockReturnValue(rect(4 + index * 103, 100, 6, 30));
      list.append(chip);
    });
    bar.append(list);
    document.body.append(bar);
    return bar;
  }
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("另一组 / 浮窗拖过来：插在 F 前面是第 5 个、F 后面是第 6 个（不是栏里的第 2、3 个）", () => {
    fakeBar([
      { id: "A", order: 0 },
      { id: "B", order: 1 },
      { id: "F", order: 5 },
    ]);
    expect(tabBarHit(30, 10, "X")?.index).toBe(0);
    expect(tabBarHit(150, 10, "X")?.index).toBe(1);
    expect(tabBarHit(240, 10, "X")?.index).toBe(5);
    expect(tabBarHit(300, 10, "X")?.index).toBe(6);
  });

  it("同一组里拖 A：拿掉 A 以后后面的往前挪一格——插在 F 前面是第 4 个、F 后面是第 5 个", () => {
    fakeBar([
      { id: "A", order: 0 },
      { id: "B", order: 1 },
      { id: "F", order: 5 },
    ]);
    expect(tabBarHit(240, 10, "A")?.index).toBe(4);
    expect(tabBarHit(300, 10, "A")?.index).toBe(5);
    // 拖 F 到 A、B 中间：F 在后面，前面的不挪。
    expect(tabBarHit(100, 10, "F")?.index).toBe(1);
  });

  it("都画着（没带 data-tab-order 也一样）：栏里第几个就是第几个，同原来", () => {
    const bar = fakeBar([
      { id: "A", order: 0 },
      { id: "B", order: 1 },
      { id: "C", order: 2 },
    ]);
    expect(tabBarHit(240, 10, "A")?.index).toBe(1);
    for (const chip of bar.querySelectorAll<HTMLElement>("[data-tab-order]")) delete chip.dataset.tabOrder;
    expect(tabBarHit(240, 10, "A")?.index).toBe(1);
    expect(tabBarHit(400, 10, "X")?.index).toBe(3);
  });
});
