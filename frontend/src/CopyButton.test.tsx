import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copy";
import { COPY_FEEDBACK_MS, CopyButton } from "./CopyButton";

/*
  「复制全部」那一颗（单子 order-fe-copy-everywhere）：名字是「复制」+ 复制的是什么；点了调全应用那一个复制函数（模块探针：`copyText` 换成 `vi.fn`），
  复制的是点的那一刻的字；成了 ✓「已复制」、不成 ✕「复制失败」，1.5 秒回去；点它不冒泡。
*/
vi.mock("./copy", () => ({ copyText: vi.fn(async () => true) }));

afterEach(() => {
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockImplementation(async () => true);
  vi.useRealTimers();
});

const button = () => screen.getByRole("button");
const state = () => button().getAttribute("data-copy-state");
const icon = () => button().querySelector("svg")?.getAttribute("data-icon");

describe("CopyButton", () => {
  it("平时：名字、悬停都是「复制」+ 复制的是什么；两个叠着的方块；28×28、一直看得见（不靠悬停）", () => {
    render(<CopyButton text={() => "x"} label="复制这条提议" />);
    expect(button()).toHaveAccessibleName("复制这条提议");
    expect(button()).toHaveAttribute("title", "复制这条提议");
    expect(icon()).toBe("copy");
    expect(button().querySelectorAll("svg rect, svg path")).toHaveLength(2);
    expect(button().className.split(/\s+/)).toEqual(expect.arrayContaining(["h-7", "w-7"]));
    expect(button().className).not.toMatch(/opacity-0|group-hover/);
  });

  it("点了：调那一个复制函数，交的是点的那一刻的字；✓「已复制」，1.5 秒后回去", async () => {
    vi.useFakeTimers();
    let now = "挂上时的字";
    render(<CopyButton text={() => now} label="复制本章全文" />);
    now = "点的那一刻的字（含没存下去的）";
    await act(async () => fireEvent.click(button()));
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenCalledWith("点的那一刻的字（含没存下去的）");
    expect([state(), icon()]).toEqual(["copied", "copied"]);
    expect(button()).toHaveAccessibleName("已复制");
    expect(button()).toHaveAttribute("title", "已复制");
    act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1));
    expect(state()).toBe("copied");
    act(() => vi.advanceTimersByTime(1));
    expect([state(), icon()]).toEqual(["idle", "copy"]);
    expect(button()).toHaveAccessibleName("复制本章全文");
    expect(COPY_FEEDBACK_MS).toBe(1500);
  });

  it("复制不成：✕「复制失败」，不弹框；同样 1.5 秒后回去", async () => {
    vi.useFakeTimers();
    vi.mocked(copyText).mockImplementation(async () => false);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    render(<CopyButton text={() => "x"} label="复制这句话" />);
    await act(async () => fireEvent.click(button()));
    expect([state(), icon()]).toEqual(["failed", "copy-failed"]);
    expect(button()).toHaveAccessibleName("复制失败");
    expect(alert).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS));
    expect(state()).toBe("idle");
  });

  it("点它不冒泡：长在一块点了会展开的东西上（提议卡、交接单卡），复制不是展开", async () => {
    const outer = vi.fn();
    render(
      <div onClick={outer}>
        <CopyButton text={() => "x"} label="复制这条提议" />
      </div>,
    );
    await act(async () => fireEvent.click(button()));
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
});
