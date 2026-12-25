import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bookTotalNow, FIRST_CHANGE_RECHECK_MS, localDayKey, msUntilNextLocalDay, todayWordsLabel, useTodayWords } from "./todayWords";

/**
 * 今天写了多少字（CHAPTERSTATE 第 2 节）：前端这一半——拿后端的起点和屏幕上的全书字数现减；没动过不显示；过零点重新问；整本读回来重新问。
 */

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("说法", () => {
  it("正数带 +、负数带 -、千分位；0 不显示", () => {
    expect(todayWordsLabel(1234)).toBe("今日 +1,234");
    expect(todayWordsLabel(-56)).toBe("今日 -56");
    // ~~「今日 0」~~：净增是 0 那一格不画（NOWRITE 12-25）。
    expect(todayWordsLabel(0)).toBeNull();
  });

  it("本地日历的今天、离下一个零点", () => {
    expect(localDayKey(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(msUntilNextLocalDay(new Date(2026, 0, 5, 23, 59, 0))).toBe(61_000);
  });

  it("全书字数取草稿优先、不数空白", () => {
    const chapters = [
      { id: "tw-a", text: "一二 三" },
      { id: "tw-b", text: "四五" },
    ];
    expect(bookTotalNow(chapters, {})).toBe(5);
    expect(bookTotalNow(chapters, { "tw-b": "四五六\n七" })).toBe(7);
  });
});

type Answer = { day: string; baseline: number | null; total: number };
function backend(answers: Answer[]) {
  const spy = vi.fn(async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function Probe({ total, epoch }: { total: number; epoch: number }) {
  const net = useTodayWords(total, epoch);
  return <span data-testid="net">{net === null ? "无" : String(net)}</span>;
}
const shown = () => screen.getByTestId("net").textContent;
async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
}

describe("useTodayWords", () => {
  it("今天有起点：屏幕上的全书字数减起点，跟着打字现算（不再问后端）", async () => {
    const today = localDayKey();
    const spy = backend([{ day: today, baseline: 1000, total: 1010 }]);
    const view = render(<Probe total={1010} epoch={0} />);
    await settle();
    expect(shown()).toBe("10");
    view.rerender(<Probe total={990} epoch={0} />);
    expect(shown()).toBe("-10");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("今天没动过：不显示；头一次动笔先照问的那一刻算，过一会儿换成后端记下的起点", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const today = localDayKey();
    const spy = backend([
      { day: today, baseline: null, total: 500 },
      { day: today, baseline: 498, total: 506 },
    ]);
    const view = render(<Probe total={500} epoch={0} />);
    await settle();
    expect(shown()).toBe("无");
    view.rerender(<Probe total={506} epoch={0} />);
    expect(shown()).toBe("6");
    await act(async () => {
      vi.advanceTimersByTime(FIRST_CHANGE_RECHECK_MS);
    });
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("8");
  });

  it("后端回的是别的日子（过了零点还没重新问）：不显示", async () => {
    backend([{ day: "1999-01-01", baseline: 10, total: 20 }]);
    render(<Probe total={20} epoch={0} />);
    await settle();
    expect(shown()).toBe("无");
  });

  it("过了本地零点重新问：新的一天还没动笔就不显示", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const today = localDayKey();
    const spy = backend([
      { day: today, baseline: 100, total: 150 },
      { day: today, baseline: null, total: 150 },
    ]);
    render(<Probe total={150} epoch={0} />);
    await settle();
    expect(shown()).toBe("50");
    await act(async () => {
      vi.advanceTimersByTime(msUntilNextLocalDay() + 5000);
    });
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("无");
  });

  it("整本读回来（还原、全书替换……）重新问：起点照后端挪过的那个", async () => {
    const today = localDayKey();
    const spy = backend([
      { day: today, baseline: 100, total: 130 },
      { day: today, baseline: 60, total: 90 },
    ]);
    const view = render(<Probe total={130} epoch={0} />);
    await settle();
    expect(shown()).toBe("30");
    view.rerender(<Probe total={90} epoch={1} />);
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("30");
  });
});
