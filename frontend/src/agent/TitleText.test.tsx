import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TITLE_BLUR_MS, TITLE_TYPE_MAX_MS, TitleText, typingStepMs } from "./TitleText";
import type { TitleChange } from "./threadTitles";

/*
  标题换了的那一下（作者 11-18「标题修改的时候标题栏可以加个高斯模糊，改的时候也是打字效果修改标题」，单子 order-ai-thread-title 末尾「补」②）：只有同一条对话的
  换标题次数往上走了才动——先糊（旧字）、再一个个打出新字、打完是清楚的字；读到的、换了一条对话、减少动态效果都直接换；动到一半又换了直接落到最新的。
*/

const at = (n: number, id = "t1"): TitleChange => ({ id, n });
const node = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-t]")!;
const shown = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-title-shown]");

function mount(text: string, change: TitleChange | null) {
  const view = render(<TitleText data-t="" text={text} change={change} />);
  return {
    ...view,
    to: (next: string, nextChange: TitleChange | null) => view.rerender(<TitleText data-t="" text={next} change={nextChange} />),
  };
}

describe("TitleText：换标题的那一下", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("挂上时就是那几个字，不动；换了（同一条对话次数加一）：先糊旧字、再一个个打出新字，打完是清楚的字；动的时候读屏读的是最终标题", () => {
    const view = mount("第一轮作者那句话", at(0));
    expect(node(view.container)).toHaveTextContent("第一轮作者那句话");
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");

    view.to("雨夜来信", at(1));
    expect(node(view.container)).toHaveAttribute("data-title-anim", "blur");
    expect(shown(view.container)).toHaveTextContent("第一轮作者那句话");
    expect(shown(view.container)).toHaveAttribute("aria-hidden", "true");
    expect(shown(view.container)).toHaveClass("title-blur-out");
    expect(node(view.container).querySelector(".sr-only")).toHaveTextContent("雨夜来信");

    act(() => void vi.advanceTimersByTime(TITLE_BLUR_MS));
    expect(node(view.container)).toHaveAttribute("data-title-anim", "type");
    expect(shown(view.container)).not.toHaveClass("title-blur-out");
    const typed: string[] = [];
    for (let step = 0; step < 4; step += 1) {
      typed.push(shown(view.container)!.textContent ?? "");
      act(() => void vi.advanceTimersByTime(typingStepMs(4)));
    }
    expect(typed).toEqual(["", "雨", "雨夜", "雨夜来"]);
    act(() => void vi.advanceTimersByTime(typingStepMs(4)));
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");
    expect(shown(view.container)).toBeNull();
    expect(node(view.container).textContent).toBe("雨夜来信");
  });

  it("不是「换了」：字变了但次数没变（读到的、刷新）、换了一条对话、从没有对话到有，都直接是新字，不动", () => {
    const view = mount("协作", null);
    view.to("雨夜来信", at(3));
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");
    view.to("拆信的时机", at(3));
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");
    expect(node(view.container).textContent).toBe("拆信的时机");
    view.to("另一条的标题", at(4, "t2"));
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");
    expect(node(view.container).textContent).toBe("另一条的标题");
  });

  it("次数加了但字一样（回「保持」时不会加；同一个标题又被算了一次）：不动", () => {
    const view = mount("雨夜来信", at(1));
    view.to("雨夜来信", at(2));
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");
  });

  it("动到一半又换了：直接落到最新的那个，不留半截字、不糊", () => {
    const view = mount("第一句", at(0));
    view.to("雨夜来信", at(1));
    act(() => void vi.advanceTimersByTime(TITLE_BLUR_MS + typingStepMs(4)));
    expect(node(view.container)).toHaveAttribute("data-title-anim", "type");
    view.to("拆信的时机", at(2));
    expect(node(view.container)).not.toHaveAttribute("data-title-anim");
    expect(shown(view.container)).toBeNull();
    expect(node(view.container).textContent).toBe("拆信的时机");
    act(() => void vi.advanceTimersByTime(2000));
    expect(node(view.container).textContent).toBe("拆信的时机");
  });

  it("减少动态效果：不糊、不打字，直接是新字", () => {
    const matchMedia = vi.fn((query: string) => ({ matches: query.includes("reduce"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("matchMedia", matchMedia);
    try {
      const view = mount("第一句", at(0));
      view.to("雨夜来信", at(1));
      expect(node(view.container)).not.toHaveAttribute("data-title-anim");
      expect(node(view.container).textContent).toBe("雨夜来信");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("标题长了打得快：打字那一段不过 TITLE_TYPE_MAX_MS（24 个字也是）", () => {
    expect(typingStepMs(24) * 24).toBeLessThanOrEqual(TITLE_TYPE_MAX_MS);
    expect(typingStepMs(4)).toBeGreaterThan(typingStepMs(24));
  });

  it("卸了（关掉、切走）：定时器跟着清，再挂上就是最新的字", () => {
    const view = mount("第一句", at(0));
    view.to("雨夜来信", at(1));
    view.unmount();
    act(() => void vi.advanceTimersByTime(2000));
    const again = mount("雨夜来信", at(1));
    expect(node(again.container)).not.toHaveAttribute("data-title-anim");
    expect(node(again.container).textContent).toBe("雨夜来信");
  });
});
