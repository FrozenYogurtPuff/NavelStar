import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { JumpRail, useRoundJumps, type RailRound } from "./JumpRail";

/*
 * 快速跳转导航条（B4，design §5；BRIEF「D · 快速跳转导航条」）：只深一根、琥珀点 / 偏红、小卡、键盘、跳转；以及挂在
 * DOM 上那一半（`useRoundJumps`）按意图钉住「当前」、程序滚动不解钉、作者动手才解钉、停下时校正。
 */

const round = (ordinal: number, extra: Partial<RailRound> = {}): RailRound => ({
  ordinal,
  createdAt: null,
  question: `第 ${ordinal} 轮问的`,
  result: "只讨论",
  steps: 0,
  pending: false,
  failed: false,
  ...extra,
});

const ROUNDS: RailRound[] = [
  round(1),
  round(2, { result: "提议 2 处 · 1 待处理", pending: true, steps: 3 }),
  round(3, { result: "无响应", failed: true }),
];

function renderRail(current = 0) {
  const onJump = vi.fn();
  render(<JumpRail rounds={ROUNDS} current={current} onJump={onJump} />);
  return { onJump, rail: screen.getByRole("listbox", { name: "快速跳转" }) };
}

const ticks = () => screen.getAllByRole("option");
const strongIndexes = () =>
  ticks()
    .map((tick, index) => (tick.dataset.strong === "true" ? index : -1))
    .filter((index) => index >= 0);

describe("导航条 · 静止", () => {
  it("一轮一根；只深「当前」那一根", () => {
    renderRail(1);
    expect(ticks()).toHaveLength(3);
    expect(strongIndexes()).toEqual([1]);
    expect(ticks()[1]).toHaveAttribute("aria-current", "location");
    expect(ticks()[1]).toHaveAccessibleName("第 2 轮：第 2 轮问的");
  });

  it("有待你处理提议的那一轮有琥珀点；失败的那一轮偏红；别的不编码", () => {
    renderRail(0);
    expect(ticks()[1].querySelector("[data-pending-dot]")).not.toBeNull();
    expect(ticks()[0].querySelector("[data-pending-dot]")).toBeNull();
    expect(ticks()[2]).toHaveAttribute("data-failed", "true");
    expect(ticks()[0]).not.toHaveAttribute("data-failed");
  });
});

describe("导航条 · 小卡与键盘", () => {
  it("↓ 打开小卡：第几轮、那一轮的话、结果行、过程几步；深色让给小卡说的那一根", () => {
    const { rail } = renderRail(0);
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.keyDown(rail, { key: "ArrowDown" });

    const card = screen.getByRole("group", { name: "第 2 轮" });
    expect(within(card).getByText("第 2 轮")).toBeInTheDocument();
    expect(within(card).getByText("第 2 轮问的")).toBeInTheDocument();
    expect(within(card).getByText("提议 2 处 · 1 待处理")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "过程 · 3 步" })).toBeInTheDocument();
    // 任何时候只深一根：此刻是小卡说的那一根，「当前」（第 1 轮）暂时浅灰。
    expect(strongIndexes()).toEqual([1]);
  });

  it("Enter 跳过去；Esc 收起、深色还给「当前」", () => {
    const { rail, onJump } = renderRail(0);
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.keyDown(rail, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "第 2 轮" })).toBeNull();
    expect(strongIndexes()).toEqual([0]);

    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.keyDown(rail, { key: "Enter" });
    expect(onJump).toHaveBeenCalledWith(1, { process: false });
  });

  it("小卡里「过程 · N 步」：跳过去并要「过程」；点小卡主体只跳过去", () => {
    const { rail, onJump } = renderRail(0);
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("button", { name: "过程 · 3 步" }));
    expect(onJump).toHaveBeenLastCalledWith(1, { process: true });
    expect(onJump).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(rail, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("group", { name: "第 1 轮" }));
    expect(onJump).toHaveBeenLastCalledWith(0, { process: false });
  });

  it("点横线跳过去", () => {
    const { onJump } = renderRail(0);
    fireEvent.click(ticks()[2]);
    expect(onJump).toHaveBeenCalledWith(2, { process: false });
  });

  it("那一轮没有过程就不给「过程 · N 步」；时间不在手上只写第几轮", () => {
    const { rail } = renderRail(0);
    fireEvent.keyDown(rail, { key: "ArrowDown" });
    const card = screen.getByRole("group", { name: "第 1 轮" });
    expect(within(card).queryByRole("button", { name: /过程/ })).toBeNull();
    expect(within(card).getByText("第 1 轮")).toBeInTheDocument();
  });

  it("指针离开轨道（连同小卡）小卡就收回，深色还给「当前」", () => {
    const { rail } = renderRail(0);
    fireEvent.pointerMove(rail, { clientY: 0 });
    expect(screen.getByRole("group", { name: /第 \d 轮/ })).toBeInTheDocument();
    fireEvent.pointerLeave(rail);
    expect(screen.queryByRole("group", { name: /第 \d 轮/ })).toBeNull();
    expect(strongIndexes()).toEqual([0]);
  });
});

/**
 * 挂在 DOM 上那一半。jsdom 不排版：每张卡的上下边、滚动容器的顶和高都手工给。三张卡底边在 100 / 200 / 300，
 * 可视区顶端在 0，所以按可视区量「当前」是第 1 轮（下标 0）。
 */
describe("落点：useRoundJumps", () => {
  type Api = ReturnType<typeof useRoundJumps>;

  function setup() {
    let api: Api | null = null;
    function Harness() {
      const listRef = useRef<HTMLDivElement>(null);
      api = useRoundJumps(listRef, true);
      return (
        <div data-testid="pane" style={{ overflowY: "auto" }}>
          <div ref={listRef}>
            {[0, 1, 2].map((index) => (
              <article key={index} data-round-index={index} />
            ))}
          </div>
          <div data-jump-rail data-testid="rail" />
        </div>
      );
    }
    render(<Harness />);
    const pane = screen.getByTestId("pane");
    const rect = (top: number, bottom: number) =>
      ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    pane.getBoundingClientRect = () => rect(0, 300);
    Object.defineProperty(pane, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(pane, "clientHeight", { configurable: true, value: 300 });
    for (const card of pane.querySelectorAll<HTMLElement>("[data-round-index]")) {
      const index = Number(card.dataset.roundIndex);
      card.getBoundingClientRect = () => rect(index * 100, (index + 1) * 100);
    }
    fireEvent.scroll(pane);
    return { pane, api: () => api as unknown as Api };
  }

  it("按可视区量「当前」", () => {
    const { api } = setup();
    expect(api().current).toBe(0);
  });

  it("跳过去就钉在那一轮；程序在滚的那一路 scroll 事件不解钉", () => {
    const { pane, api } = setup();
    act(() => api().jump(2));
    expect(api().current).toBe(2);
    // 卡片顶端 200，可视区顶端 0，留 10px。
    expect(pane.scrollTop).toBe(190);

    fireEvent.scroll(pane);
    expect(api().current).toBe(2);
  });

  it("作者自己滚了（滚轮）才解钉，回到按可视区量；在导航条上按下指针不算", () => {
    const { pane, api } = setup();
    act(() => api().jump(2));
    fireEvent.pointerDown(screen.getByTestId("rail"));
    expect(api().current).toBe(2);

    fireEvent.wheel(pane);
    expect(api().current).toBe(0);
  });

  it("滚动停下时没落到位就直接写到位；页面回到前台时也看一眼", () => {
    const { pane, api } = setup();
    act(() => api().jump(2));

    pane.scrollTop = 120;
    fireEvent(pane, new Event("scrollend"));
    expect(pane.scrollTop).toBe(190);

    pane.scrollTop = 50;
    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    try {
      fireEvent(document, new Event("visibilitychange"));
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
      if (visibility === undefined) Reflect.deleteProperty(document, "visibilityState");
    }
    expect(pane.scrollTop).toBe(190);
    expect(api().current).toBe(2);
  });
});
