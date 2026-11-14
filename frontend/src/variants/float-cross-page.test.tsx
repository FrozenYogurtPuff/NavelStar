import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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

  /*
    ~~「按钮拖到的位置换页也不变」~~——作者 11-14 批的左侧导航：浮窗那一项进了图标栏、不能拖了（单子「不再能拖」）。守的换成：换页它还是图标栏里同一个
    节点（图标栏常驻，不重挂）。
  */
  it("浮窗那一项换页还是图标栏里同一个节点", () => {
    open("write");
    const before = launcherRoot();
    expect(before.closest("[data-icon-rail]")).not.toBeNull();
    go("故事计划");
    expect(launcherRoot()).toBe(before);
    go("世界观");
    expect(launcherRoot()).toBe(before);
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
  ~~「按钮没拖过时的默认位置：离这一页的左栏 24px」~~（作者 10-11 改成窗口左下角 24 / 24；左下角那一竖条里有时间轴清单底下那一排、横着铺过来的
  协作栏就往上让，`launcherLift`）——作者 11-14 批的左侧导航：「浮窗不再使用圆钮，而是改动到最左侧边栏，放到最左下角」。它是图标栏底下那一组的一项，
  不浮、不带行内位置，也就没有「让」这件事。真浏览器里那一遍在 `e2e/float-fab-corner.spec.ts`（`sitsInRail`）。
*/
describe("浮窗那一项在图标栏左下角那一组里：每一页都在、不浮、不带行内位置；左栏拖宽了也不动", () => {
  it("创作页、故事计划各视图、世界观页：都在图标栏底下那一组里（浮窗 / 设置 / 更多），没有行内位置", () => {
    const check = (where: string) => {
      const root = launcherRoot();
      expect(root.closest("[data-icon-rail]"), `${where}：不在图标栏里`).not.toBeNull();
      expect(root.style.left + root.style.bottom + root.style.top, `${where}：又带上了行内位置`).toBe("");
      expect(root.className, `${where}：又浮起来了`).not.toContain("fixed");
    };
    open("write");
    check("创作");
    act(() => setAppearance({ leftWidth: 300 }));
    check("创作（左栏 300）");
    go("故事计划");
    for (const pane of ["故事线", "大纲", "时间轴", "时序图"]) {
      fireEvent.click(screen.getByRole("button", { name: pane }));
      check(pane);
    }
    go("世界观");
    check("世界观");
  });
});
