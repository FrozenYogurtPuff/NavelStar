import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, getAppearance, reloadAppearanceStore, setAppearance } from "../appearance";
import { cardsBook } from "../cardTemplates.testkit";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";
import { railButton, railLabel } from "./railTestKit";

/**
 * 创作页章树、故事计划几页（故事线、卷与章、时间轴）、世界观（总览、单编参考资料）的左栏共用一个宽度（作者 10-12：「故事计划的系列页面中，
 * 左侧栏不像创作页中的左侧栏那样能够调整宽度，也不能在不同页面切换时继承现在的宽度」；同一天又说「故事计划几页的左栏能拖宽，并且和创作页
 * 共用同一个宽度：世界观的页面也这样改下啊」，`LeftRail.tsx`）：
 *
 * - 每一页的左栏都读 `appearance.leftWidth`、都挂着同一条拖动边；在哪一页拖，换到另一页都是那个宽，刷新后还是。~~世界观清单定宽 340~~。
 * - 时间轴清单放不下 300 以下（`TimelineWorkbench` 的 `TIMELINE_RAIL_FLOOR`）：画的时候夹到 300，存的数不改；在那一页拖不到比它窄，夹住
 *   没动的那一下不写。~~世界观清单放不下 224 以下（`WORLD_RAIL_FLOOR`）~~——10-12 返修关系那一行改成放不下就折行，世界观 180 放得下，
 *   那个夹拿掉了，跟别的页一样画到 180。
 * - 拖动边挂在三页外面那一层（`LeftRail.tsx`「拖动边不在这一栏里面」）：不在这一栏里面，糊（`inert`）连左栏一起盖时也盖不到它。
 *
 * jsdom 不排版，问的是每一栏 `style.width` 写的是不是共用的那个数；真浏览器里量 `aside` 的矩形在 `e2e/float-fab-corner.spec.ts`。
 *
 * 作者 11-14 批的左侧导航（单子 order-left-rail）：各页的左栏住进**常驻的列表栏**（`LeftRail.tsx` 的 `ListColumn`），宽度写在列表栏那一层上
 * （~~每一栏自己的 `style.width`~~），拖动边就在列表栏右沿上（~~portal 到三页外面那一层~~：列表栏本来就不在任何一页里，糊盖不到它）。缺省
 * ~~232~~ 240，时间轴最窄 ~~300~~ 220。
 */

/** 时间轴清单最窄画多宽（`TimelineWorkbench` 的 `TIMELINE_RAIL_FLOOR`，~~300~~ 作者 11-14 批的左侧导航改成 220）。 */
const TIMELINE_FLOOR = 220;
/** 列表栏（常驻，宽度写在它上面）。 */
const column = () => document.querySelector<HTMLElement>("[data-list-column]")!;

function open(surface: "write" | "plan" = "write") {
  render(
    <SessionProvider work={cardsBook} initialSurface={surface}>
      <VariantA />
    </SessionProvider>,
  );
}

const go = (page: "创作" | "故事计划" | "世界观") => fireEvent.click(railButton(railLabel(page)));
const pane = (name: "故事线" | "大纲" | "时间轴") => fireEvent.click(screen.getByRole("button", { name }));
/** 世界观：总览（设定卡那一格）或单编一份参考资料的正文。先到世界观页。 */
function world(mode: "总览" | "单编") {
  go("世界观");
  const exit = screen.queryByRole("button", { name: "退出参考资料正文全屏编辑" });
  if (exit !== null) fireEvent.click(exit);
  if (mode === "总览") {
    fireEvent.click(screen.getByRole("button", { name: "设定卡" }));
    expect(screen.getByTestId("world-list-scroll")).toBeInTheDocument();
    return;
  }
  fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
  // 参考资料那个标签记着单编开没开（作者 11-15 批的标签页「每个标签记着自己的样子：展开 / 收起」）：上一回开着，回来还开着，不用再点。
  if (screen.queryByRole("region", { name: "参考资料正文文档" }) === null) fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
  expect(screen.getByRole("region", { name: "参考资料正文文档" })).toBeInTheDocument();
}
const rail = () => {
  const found = document.querySelectorAll<HTMLElement>("aside[data-float-rail]");
  expect(found).toHaveLength(1);
  return found[0];
};
const handle = () => screen.getByRole("separator", { name: "调整左侧栏宽度" });
/**
 * 这一页的左栏挂着那条拖动边：边管的就是这一栏（`aria-controls` 指着它的 `id`）。~~`rail().contains(handle())`~~：10-12 起边 portal 到糊
 * 外面那一层（`LeftRail.tsx`「拖动边不在这一栏里面」），不是这一栏的子节点了。
 */
const railHasHandle = () => {
  const id = rail().id;
  return id !== "" && handle().getAttribute("aria-controls") === id;
};
/** 六处各自画多宽：创作页章树、故事线、卷与章、时间轴、世界观总览、世界观单编。 */
function widths(): Record<string, string> {
  const seen: Record<string, string> = {};
  go("创作");
  seen["章树"] = column().style.width;
  go("故事计划");
  for (const name of ["故事线", "大纲", "时间轴"] as const) {
    pane(name);
    seen[name] = column().style.width;
  }
  world("单编");
  seen["世界观单编"] = column().style.width;
  world("总览");
  seen["世界观总览"] = column().style.width;
  return seen;
}
/** 共用的宽是 `px` 时六处各画多宽：时间轴夹到它的最窄（世界观 ~~224~~ 不夹了）。 */
const all = (px: number) => ({
  章树: `${px}px`,
  故事线: `${px}px`,
  大纲: `${px}px`,
  时间轴: `${Math.max(px, TIMELINE_FLOOR)}px`,
  世界观单编: `${px}px`,
  世界观总览: `${px}px`,
});

let undoCapture: () => void = () => undefined;
beforeEach(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  const held = { set: proto.setPointerCapture, has: proto.hasPointerCapture, release: proto.releasePointerCapture };
  proto.setPointerCapture = () => undefined;
  proto.hasPointerCapture = () => true;
  proto.releasePointerCapture = () => undefined;
  undoCapture = () => {
    proto.setPointerCapture = held.set;
    proto.hasPointerCapture = held.has;
    proto.releasePointerCapture = held.release;
  };
});
afterEach(() => undoCapture());

function drag(node: HTMLElement, by: number) {
  fireEvent.pointerDown(node, { button: 0, clientX: 500, pointerId: 1 });
  fireEvent.pointerMove(node, { clientX: 500 + by, pointerId: 1 });
  fireEvent.pointerUp(node, { pointerId: 1 });
}

describe("几页的左栏共用一个宽度", () => {
  it("缺省：章树、故事线、卷与章、时间轴、世界观总览和单编都是 240（~~232，时间轴夹到 300~~：作者 11-14 批的左侧导航，切页不跳宽）", () => {
    open();
    expect(widths()).toEqual(all(240));
    expect(DEFAULT_APPEARANCE.leftWidth).toBe(240);
  });

  /*
    ~~「拖动边不在这一栏里面，挂在三页外面那一层（糊连左栏一起盖时盖不到它）」~~——作者 11-14 批的左侧导航：左栏住进常驻的列表栏，拖动边就在列表栏右沿上；
    列表栏不在任何一页里（不在主区那一列里），哪一页糊都盖不到它——守的还是那件事，换了个摆法。
  */
  it("拖动边在列表栏右沿上：列表栏常驻、不在任何一页里（糊盖不到它），不在这一页的左栏里面", () => {
    open();
    const outside = (name: string) => {
      expect(rail().contains(handle()), `${name}：拖动边又进了这一栏`).toBe(false);
      expect(handle().closest("[data-list-column]"), `${name}：拖动边不在列表栏上`).toBe(column());
      expect(handle().closest("[data-main-column]"), `${name}：拖动边跑进了主区`).toBeNull();
      expect(column().closest("[data-main-column]"), `${name}：列表栏跑进了主区`).toBeNull();
    };
    go("创作");
    outside("章树");
    go("故事计划");
    for (const name of ["故事线", "大纲", "时间轴"] as const) {
      pane(name);
      outside(name);
    }
    for (const mode of ["总览", "单编"] as const) {
      world(mode);
      outside(`世界观${mode}`);
    }
  });

  /*
    住进列表栏时，各页原来给自己画的底色、右边线拿掉（边和底是列表栏的，`LeftRail.tsx` 的 `inColumnClassName`）。颜色类两种写法都得认：主题第 1 段把
    `bg-[#f4f0ea]` 收成了调色板 `bg-(color:--c-f4f0ea)`，只认老写法时正文、故事线那几页的底色留在了这一栏上（逐像素那一套量出来列表栏整片深一档，单元测试没守）。
  */
  it("住进列表栏的左栏不带自己的底色、边色（两种写法：调色板 `bg-(color:--c-…)`、写死色值 `bg-[#…]`）", () => {
    open();
    const plain = (name: string) => {
      const tokens = rail().className.split(/\s+/);
      expect(tokens.filter((token) => /^(?:bg|border)-(?:\[#|\(color:)/.test(token)), `${name}：左栏还带着自己的底色 / 边色`).toEqual([]);
      expect(tokens, name).toContain("flex-1");
    };
    go("创作");
    plain("章树");
    go("故事计划");
    for (const name of ["故事线", "大纲", "时间轴"] as const) {
      pane(name);
      plain(name);
    }
    for (const mode of ["总览", "单编"] as const) {
      world(mode);
      plain(`世界观${mode}`);
    }
  });

  it("每一页的左栏都有同一条拖动边", () => {
    open();
    go("创作");
    expect(railHasHandle()).toBe(true);
    go("故事计划");
    for (const name of ["故事线", "大纲", "时间轴"] as const) {
      pane(name);
      expect(railHasHandle(), name).toBe(true);
    }
    for (const mode of ["总览", "单编"] as const) {
      world(mode);
      expect(railHasHandle(), `世界观${mode}`).toBe(true);
    }
  });

  it("创作页拖到 300 → 故事线、卷与章、时间轴都是 300；在卷与章拖到 260 → 回创作页是 260；刷新后还是 260", () => {
    open();
    go("创作");
    drag(handle(), 300 - 240);
    expect(getAppearance().leftWidth).toBe(300);
    expect(widths()).toEqual(all(300));

    go("故事计划");
    pane("大纲");
    drag(handle(), 260 - 300);
    expect(column().style.width).toBe("260px");
    go("创作");
    expect(column().style.width).toBe("260px");

    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(260);
  });

  it("在世界观总览拖到 260 → 创作页、故事线是 260；在单编再拖到 280 → 总览、创作页跟着；刷新后还是", () => {
    open();
    world("总览");
    drag(handle(), 260 - 240);
    expect(column().style.width).toBe("260px");
    expect(widths()).toEqual(all(260));

    world("单编");
    drag(handle(), 280 - 260);
    expect(column().style.width).toBe("280px");
    world("总览");
    expect(column().style.width).toBe("280px");
    go("创作");
    expect(column().style.width).toBe("280px");

    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(280);
  });

  it("换过位置：照样在拖、照样共用", () => {
    act(() => setAppearance({ panesSwapped: true }));
    open("plan");
    pane("故事线");
    drag(handle(), 340 - 240);
    expect(column().style.width).toBe("340px");
    expect(widths()).toEqual(all(340));

    // 换过位置在世界观总览、单编各拖一次，照样共用。
    world("总览");
    drag(handle(), 300 - 340);
    expect(column().style.width).toBe("300px");
    expect(widths()).toEqual(all(300));
    world("单编");
    drag(handle(), 360 - 300);
    expect(widths()).toEqual(all(360));
  });
});

describe("时间轴清单最窄画 220（~~300~~）：只在画的时候夹，存的数不改（世界观 ~~224~~ 不夹）", () => {
  it("共用的宽是 180：时间轴画 220（~~300~~），别的页（世界观总览、单编也是）照旧 180", () => {
    act(() => setAppearance({ leftWidth: 180 }));
    open();
    expect(widths()).toEqual({ 章树: "180px", 故事线: "180px", 大纲: "180px", 时间轴: `${TIMELINE_FLOOR}px`, 世界观单编: "180px", 世界观总览: "180px" });
    expect(getAppearance().leftWidth).toBe(180);
  });

  it("在时间轴上往窄里拖、按 ←：夹在 220（~~300~~）上没动，不写（存的 180 留着）；往宽里拖从画出来的 220 起算", () => {
    act(() => setAppearance({ leftWidth: 180 }));
    open("plan");
    pane("时间轴");
    expect(handle()).toHaveAttribute("aria-valuemin", `${TIMELINE_FLOOR}`);
    expect(handle()).toHaveAttribute("aria-valuenow", `${TIMELINE_FLOOR}`);
    drag(handle(), -60);
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(getAppearance().leftWidth).toBe(180);
    expect(column().style.width).toBe(`${TIMELINE_FLOOR}px`);

    drag(handle(), 20);
    expect(getAppearance().leftWidth).toBe(TIMELINE_FLOOR + 20);
    // 再往回拖过头：停在 220（~~300~~），不回到 180。
    drag(handle(), -100);
    expect(getAppearance().leftWidth).toBe(TIMELINE_FLOOR);
  });

  it("世界观总览、单编：拖到 180 就是 180（~~夹在 224~~），最窄同别的页", () => {
    open();
    for (const mode of ["总览", "单编"] as const) {
      world(mode);
      expect(handle(), mode).toHaveAttribute("aria-valuemin", "180");
      drag(handle(), -200);
      expect(getAppearance().leftWidth, mode).toBe(180);
      expect(column().style.width, mode).toBe("180px");
      drag(handle(), 52);
      expect(getAppearance().leftWidth, mode).toBe(232);
    }
  });

  it("别的页拖到 180 不受时间轴的最窄管", () => {
    open("plan");
    pane("故事线");
    drag(handle(), -200);
    expect(getAppearance().leftWidth).toBe(180);
    expect(column().style.width).toBe("180px");
  });
});
