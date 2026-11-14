import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { setAppearance } from "../appearance";
import { refKey, type CardRef } from "../cardTemplates";
import { cardsBook } from "../cardTemplates.testkit";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "./VariantA";
import { railButton, railLabel } from "./railTestKit";

/**
 * 浮窗跨页（作者 09-29：「action button 跨页面，在其他页面也应该显示按钮和浮窗，就像AI协作按钮一样」）：协作按钮在哪几页，浮窗按钮和
 * 浮窗就在哪几页；换页窗口不卸、不重建（同一个 DOM 节点、同一处、同一张卡）；「在主界面打开」跳到别的页之后窗口还在。按钮没拖过时的
 * 默认位置按**这一页**的左栏量（各页宽度不同）。
 *
 * 书架上没有：没开书时 `VariantA` 整个不在（`session.tsx` 的 `LoadedSessionProvider` 换成 `WorkHome`），真浏览器里那一遍在
 * `e2e/float-cross-page.spec.ts`。
 */

let captured: Session | null = null;
function Probe() {
  captured = useSession();
  return null;
}
const session = () => captured!;

function open(surface: "write" | "plan" | "world" = "write") {
  captured = null;
  render(
    <SessionProvider work={cardsBook} initialSurface={surface}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const go = (page: "创作" | "故事计划" | "世界观") => fireEvent.click(railButton(railLabel(page)));
const launcher = () => screen.queryByRole("button", { name: "浮窗" });
const launcherRoot = () => launcher()!.closest<HTMLElement>("[data-float-launcher]")!;
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];
const cardOf = (frame: HTMLElement) => frame.querySelector<HTMLElement>("[data-float-body] [data-card]")?.dataset.card ?? null;
const rectOf = (frame: HTMLElement) => ({ left: frame.style.left, top: frame.style.top, width: frame.style.width });

function newWindow(): HTMLElement {
  if (list() === null) fireEvent.click(launcher()!);
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  return frames().at(-1)!;
}

function openFromIndex(frame: HTMLElement, ref: CardRef) {
  if (frame.querySelector("[data-float-sidebar]") === null) {
    fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
  }
  const sidebar = () => frame.querySelector<HTMLElement>("[data-float-sidebar]")!;
  const row = () => sidebar().querySelector<HTMLElement>(`button[data-row-id="${refKey(ref)}"]`);
  if (row() === null) fireEvent.click(sidebar().querySelector<HTMLElement>(`[data-row-id="group:${ref.kind}"]`)!);
  fireEvent.click(row()!);
}

describe("三页都有浮窗按钮和浮窗，换页不卸", () => {
  for (const [surface, page] of [
    ["plan", "故事计划"],
    ["world", "世界观"],
  ] as const) {
    it(`${page}页：按钮在、能开窗口、能开卡；换到创作页再换回来，窗口是同一个（同一处、同一张卡）`, () => {
      open(surface);
      expect(launcher()).toBeVisible();
      const frame = newWindow();
      openFromIndex(frame, { kind: "material", id: "m1" });
      expect(cardOf(frame)).toBe("material:m1");
      const where = rectOf(frame);

      go("创作");
      expect(frames()).toHaveLength(1);
      expect(frames()[0]).toBe(frame);
      go(page);
      expect(frames()[0]).toBe(frame);
      expect(rectOf(frame)).toEqual(where);
      expect(cardOf(frame)).toBe("material:m1");
    });
  }

  it("创作页开一张 → 世界观页窗口和卡都在 → 世界观页再开一张 → 回创作页两张都在", () => {
    open("write");
    const first = newWindow();
    openFromIndex(first, { kind: "chapter", id: "c3" });
    go("世界观");
    expect(frames()).toEqual([first]);
    expect(cardOf(first)).toBe("chapter:c3");
    const second = newWindow();
    openFromIndex(second, { kind: "concept", id: "k1" });
    go("创作");
    expect(frames()).toEqual([first, second]);
    expect(frames().map(cardOf)).toEqual(["chapter:c3", "concept:k1"]);
  });

  it("「在主界面打开 ↗」跳到世界观页：浮窗还在，还是那张卡", () => {
    open("write");
    const frame = newWindow();
    openFromIndex(frame, { kind: "concept", id: "k1" });
    fireEvent.click(within(frame).getByRole("button", { name: "在主界面打开" }));
    expect(session().surface).toBe("world");
    expect(frames()).toEqual([frame]);
    expect(cardOf(frame)).toBe("concept:k1");
  });

  it("按钮拖到的位置换页也不变", () => {
    open("write");
    const button = launcher()!;
    fireEvent.pointerDown(button, { pointerId: 3, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(button, { pointerId: 3, clientX: 400, clientY: 300 });
    fireEvent.pointerUp(button, { pointerId: 3, clientX: 400, clientY: 300 });
    fireEvent.click(button, { detail: 1 });
    const dragged = { left: launcherRoot().style.left, top: launcherRoot().style.top };
    go("故事计划");
    expect({ left: launcherRoot().style.left, top: launcherRoot().style.top }).toEqual(dragged);
  });

  it("在故事计划 / 世界观页时主界面没有在写哪一章：浮窗开主界面那一章能写；回到创作页那一章变只读镜像", () => {
    open("world");
    const frame = newWindow();
    openFromIndex(frame, { kind: "chapter", id: session().chapterId! });
    const editor = () => frame.querySelector<HTMLElement>('[data-field="text"] [role="textbox"]')!;
    expect(editor().getAttribute("contenteditable")).toBe("true");
    go("创作");
    expect(editor().getAttribute("contenteditable")).toBe("false");
  });
});

/*
  ~~「按钮没拖过时的默认位置：离这一页的左栏 24px（各页左栏宽度不同，量出来）」~~——作者 10-11：「浮窗那个action button，默认初始化位置在
  界面左下角吧，现在在正文区域左下角还是有点遮挡，应默认移动到左侧栏左下角」。现在是窗口左下角，几页都一样；只在左下角那一竖条里有要让开
  的东西时往上让（`FloatWindows.tsx` 的 `launcherLift`）。真浏览器里那一遍在 `e2e/float-fab-corner.spec.ts`。
*/
describe("按钮没拖过时的默认位置：窗口左下角 24 / 24，各页一样；左下角那一竖条里有要让开的东西就让到它上面 24px", () => {
  const corner = () => ({ left: launcherRoot().style.left, bottom: launcherRoot().style.bottom });

  it("创作页、故事计划各视图、世界观页：都是离窗口左边 24、离窗口底 24；左栏拖宽了也不动", () => {
    open("write");
    expect(corner()).toEqual({ left: "24px", bottom: "24px" });
    act(() => setAppearance({ leftWidth: 300 }));
    expect(corner()).toEqual({ left: "24px", bottom: "24px" });
    go("故事计划");
    for (const pane of ["故事线", "大纲", "时间轴", "时序图"]) {
      fireEvent.click(screen.getByRole("button", { name: pane }));
      expect(corner(), pane).toEqual({ left: "24px", bottom: "24px" });
    }
    go("世界观");
    expect(corner()).toEqual({ left: "24px", bottom: "24px" });
  });

  /** jsdom 不排版：给要让开的那几样桩一个高和矩形（`offsetHeight` 是 0 的不量，见 `launcherLift`）。 */
  let rects: MockInstance;
  let heights: MockInstance;
  let place: (node: HTMLElement) => DOMRect | null;
  beforeEach(() => {
    place = () => null;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    rects = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return place(this) ?? originalRect.call(this);
    });
    heights = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return place(this)?.height ?? 0;
    });
  });
  afterEach(() => {
    rects.mockRestore();
    heights.mockRestore();
  });
  const relayout = () => act(() => void window.dispatchEvent(new Event("resize")));

  it("时间轴清单底下那一排（新建时间点 / 新建文件夹）横着挡在那一竖条里：底边让到它上面 24px；清单居中、离窗口左边远了就不让", () => {
    const bottom = window.innerHeight;
    let footLeft = 0;
    place = (node) => (node.hasAttribute("data-float-rail-foot") ? new DOMRect(footLeft, bottom - 57, 300, 57) : null);
    open("plan");
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    expect(document.querySelector("[data-float-rail-foot]")).not.toBeNull();
    expect(corner()).toEqual({ left: "24px", bottom: `${24 + 57}px` });

    // 清单居中（窗口宽、离左边 73）：那一排不在按钮那一竖条里。
    footLeft = 73;
    relayout();
    expect(corner()).toEqual({ left: "24px", bottom: "24px" });

    // 换到别的视图：那一排不在了。
    footLeft = 0;
    fireEvent.click(screen.getByRole("button", { name: "故事线" }));
    expect(corner()).toEqual({ left: "24px", bottom: "24px" });
  });

  it("协作栏横着盖到那一竖条（年表换过位置，协作栏从窗口左边铺起）：让到协作栏上面 24px；协作栏从左栏右沿起就不让", () => {
    const bottom = window.innerHeight;
    let dockLeft = 0;
    place = (node) => (node.hasAttribute("data-collab-dock") ? new DOMRect(dockLeft, bottom - 229, 600, 229) : null);
    open("plan");
    expect(corner()).toEqual({ left: "24px", bottom: `${24 + 229}px` });
    dockLeft = 232;
    relayout();
    expect(corner()).toEqual({ left: "24px", bottom: "24px" });
  });
});
