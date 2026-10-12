import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, getAppearance, reloadAppearanceStore, setAppearance } from "../appearance";
import { cardsBook } from "../cardTemplates.testkit";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

/**
 * 创作页章树、故事计划几页（故事线、卷与章、时间轴）、世界观（总览、单编参考资料）的左栏共用一个宽度（作者 10-12：「故事计划的系列页面中，
 * 左侧栏不像创作页中的左侧栏那样能够调整宽度，也不能在不同页面切换时继承现在的宽度」；同一天又说「故事计划几页的左栏能拖宽，并且和创作页
 * 共用同一个宽度：世界观的页面也这样改下啊」，`LeftRail.tsx`）：
 *
 * - 每一页的左栏都读 `appearance.leftWidth`、都挂着同一条拖动边；在哪一页拖，换到另一页都是那个宽，刷新后还是。~~世界观清单定宽 340~~。
 * - 时间轴清单放不下 300 以下（`TimelineWorkbench` 的 `TIMELINE_RAIL_FLOOR`）、世界观清单放不下 224 以下（`VariantA` 的
 *   `WORLD_RAIL_FLOOR`，关系那一行两头的名字）：画的时候夹到各自的最窄，存的数不改；在那一页拖不到比它窄，夹住没动的那一下不写。
 *
 * jsdom 不排版，问的是每一栏 `style.width` 写的是不是共用的那个数；真浏览器里量 `aside` 的矩形在 `e2e/float-fab-corner.spec.ts`。
 */

const TIMELINE_FLOOR = 300;
const WORLD_FLOOR = 224;

function open(surface: "write" | "plan" = "write") {
  render(
    <SessionProvider work={cardsBook} initialSurface={surface}>
      <VariantA />
    </SessionProvider>,
  );
}

const go = (page: "创作" | "故事计划" | "世界观") => fireEvent.click(screen.getByRole("button", { name: page }));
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
  fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
  expect(screen.getByRole("region", { name: "参考资料正文文档" })).toBeInTheDocument();
}
const rail = () => {
  const found = document.querySelectorAll<HTMLElement>("aside[data-float-rail]");
  expect(found).toHaveLength(1);
  return found[0];
};
const handle = () => screen.getByRole("separator", { name: "调整左侧栏宽度" });
/** 六处各自画多宽：创作页章树、故事线、卷与章、时间轴、世界观总览、世界观单编。 */
function widths(): Record<string, string> {
  const seen: Record<string, string> = {};
  go("创作");
  seen["章树"] = rail().style.width;
  go("故事计划");
  for (const name of ["故事线", "大纲", "时间轴"] as const) {
    pane(name);
    seen[name] = rail().style.width;
  }
  world("单编");
  seen["世界观单编"] = rail().style.width;
  world("总览");
  seen["世界观总览"] = rail().style.width;
  return seen;
}
/** 共用的宽是 `px` 时六处各画多宽：时间轴、世界观各自夹到自己的最窄。 */
const all = (px: number) => ({
  章树: `${px}px`,
  故事线: `${px}px`,
  大纲: `${px}px`,
  时间轴: `${Math.max(px, TIMELINE_FLOOR)}px`,
  世界观单编: `${Math.max(px, WORLD_FLOOR)}px`,
  世界观总览: `${Math.max(px, WORLD_FLOOR)}px`,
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
  it("缺省：章树、故事线、卷与章、世界观总览和单编都是 232（世界观 ~~340~~）；时间轴夹到 300", () => {
    open();
    expect(widths()).toEqual({ 章树: "232px", 故事线: "232px", 大纲: "232px", 时间轴: `${TIMELINE_FLOOR}px`, 世界观单编: "232px", 世界观总览: "232px" });
    expect(DEFAULT_APPEARANCE.leftWidth).toBe(232);
  });

  it("每一页的左栏都有同一条拖动边", () => {
    open();
    go("创作");
    expect(rail().contains(handle())).toBe(true);
    go("故事计划");
    for (const name of ["故事线", "大纲", "时间轴"] as const) {
      pane(name);
      expect(rail().contains(handle()), name).toBe(true);
    }
    for (const mode of ["总览", "单编"] as const) {
      world(mode);
      expect(rail().contains(handle()), `世界观${mode}`).toBe(true);
    }
  });

  it("创作页拖到 300 → 故事线、卷与章、时间轴都是 300；在卷与章拖到 260 → 回创作页是 260；刷新后还是 260", () => {
    open();
    go("创作");
    drag(handle(), 300 - 232);
    expect(getAppearance().leftWidth).toBe(300);
    expect(widths()).toEqual(all(300));

    go("故事计划");
    pane("大纲");
    drag(handle(), 260 - 300);
    expect(rail().style.width).toBe("260px");
    go("创作");
    expect(rail().style.width).toBe("260px");

    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(260);
  });

  it("在世界观总览拖到 260 → 创作页、故事线是 260；在单编再拖到 280 → 总览、创作页跟着；刷新后还是", () => {
    open();
    world("总览");
    drag(handle(), 260 - 232);
    expect(rail().style.width).toBe("260px");
    expect(widths()).toEqual(all(260));

    world("单编");
    drag(handle(), 280 - 260);
    expect(rail().style.width).toBe("280px");
    world("总览");
    expect(rail().style.width).toBe("280px");
    go("创作");
    expect(rail().style.width).toBe("280px");

    reloadAppearanceStore();
    expect(getAppearance().leftWidth).toBe(280);
  });

  it("换过位置：照样在拖、照样共用", () => {
    act(() => setAppearance({ panesSwapped: true }));
    open("plan");
    pane("故事线");
    drag(handle(), 340 - 232);
    expect(rail().style.width).toBe("340px");
    expect(widths()).toEqual(all(340));

    // 换过位置在世界观总览、单编各拖一次，照样共用。
    world("总览");
    drag(handle(), 300 - 340);
    expect(rail().style.width).toBe("300px");
    expect(widths()).toEqual(all(300));
    world("单编");
    drag(handle(), 360 - 300);
    expect(widths()).toEqual(all(360));
  });
});

describe("时间轴清单最窄画 300、世界观清单最窄画 224：只在画的时候夹，存的数不改", () => {
  it("共用的宽是 180：时间轴画 300、世界观总览和单编画 224，别的页照旧 180", () => {
    act(() => setAppearance({ leftWidth: 180 }));
    open();
    expect(widths()).toEqual({ 章树: "180px", 故事线: "180px", 大纲: "180px", 时间轴: `${TIMELINE_FLOOR}px`, 世界观单编: `${WORLD_FLOOR}px`, 世界观总览: `${WORLD_FLOOR}px` });
    expect(getAppearance().leftWidth).toBe(180);
  });

  it("在时间轴上往窄里拖、按 ←：夹在 300 上没动，不写（存的 180 留着）；往宽里拖从画出来的 300 起算", () => {
    act(() => setAppearance({ leftWidth: 180 }));
    open("plan");
    pane("时间轴");
    expect(handle()).toHaveAttribute("aria-valuemin", `${TIMELINE_FLOOR}`);
    expect(handle()).toHaveAttribute("aria-valuenow", `${TIMELINE_FLOOR}`);
    drag(handle(), -60);
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(getAppearance().leftWidth).toBe(180);
    expect(rail().style.width).toBe(`${TIMELINE_FLOOR}px`);

    drag(handle(), 20);
    expect(getAppearance().leftWidth).toBe(TIMELINE_FLOOR + 20);
    // 再往回拖过头：停在 300，不回到 180。
    drag(handle(), -100);
    expect(getAppearance().leftWidth).toBe(TIMELINE_FLOOR);
  });

  it("世界观总览、单编上往窄里拖：夹在 224 上没动，不写；往宽里拖从 224 起算", () => {
    act(() => setAppearance({ leftWidth: 180 }));
    open();
    for (const mode of ["总览", "单编"] as const) {
      world(mode);
      expect(handle(), mode).toHaveAttribute("aria-valuemin", `${WORLD_FLOOR}`);
      expect(handle(), mode).toHaveAttribute("aria-valuenow", `${WORLD_FLOOR}`);
      drag(handle(), -60);
      fireEvent.keyDown(handle(), { key: "ArrowLeft" });
      expect(getAppearance().leftWidth, mode).toBe(180);
      expect(rail().style.width, mode).toBe(`${WORLD_FLOOR}px`);
    }
    drag(handle(), 16);
    expect(getAppearance().leftWidth).toBe(WORLD_FLOOR + 16);
    drag(handle(), -100);
    expect(getAppearance().leftWidth).toBe(WORLD_FLOOR);
  });

  it("别的页拖到 180 不受时间轴的最窄管", () => {
    open("plan");
    pane("故事线");
    drag(handle(), -200);
    expect(getAppearance().leftWidth).toBe(180);
    expect(rail().style.width).toBe("180px");
  });
});
