import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROTO_LONG_THREAD_ID, threadById } from "../fixture";
import { RoundReply, type Decisions } from "./round";

/*
 * 改动卡上「长改动」那一半（判据本身在 `longChange.test.ts`）：不是长改动就整张显示、什么都不加；
 * 是长改动才限高、加摘要和两个按钮。
 *
 * jsdom 不排版，所有元素的高都是 0。这里让每个段落「排出来」`lines` 行（卡片取不到行高时按 24px 算），
 * 卡片量的就是这个数。拿长脉络第 11 轮那张卡：只改十几个字、逐字显示，只有排出来的行数能让它变长。
 * 两条一正一反——光有「11 行时没有按钮」那一条，量行数那条路要是断了（永远量出 0 行），它照样绿。
 */

const decisions: Decisions = { stateOf: () => "pending", setState: () => {} };

// jsdom 没有 `ResizeObserver`；卡片装它只为宽度变了重量，挂上时那一次是直接量的，空壳就够。每条测试前
// 都装：`test-setup.ts` 每条测试后 `vi.unstubAllGlobals()`，装一次的话第二条就没了。
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderRound11WithParagraphsOf(lines: number) {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "P" ? lines * 24 : 0;
  });
  const entry = threadById(PROTO_LONG_THREAD_ID)?.rounds[10];
  if (entry === undefined) throw new Error("fixture 里没有长脉络第 11 轮");
  return render(<RoundReply entry={entry} decisions={decisions} readOnly={false} />);
}

describe("改动卡：长改动才收起来", () => {
  it("排出来 11 行 → 不是长改动：整张显示，没有摘要，没有「在正文里看」「展开全文」", () => {
    const { container, queryByRole, queryByText } = renderRound11WithParagraphsOf(11);
    expect(queryByRole("button", { name: "在正文里看" })).toBeNull();
    expect(queryByRole("button", { name: "展开全文" })).toBeNull();
    expect(queryByText(/^改动 \d+ 字 ·/)).toBeNull();
    expect(container.querySelectorAll('div[style*="max-height"]')).toHaveLength(0);
  });

  it("排出来 13 行 → 长改动：限高，有摘要和两个按钮", () => {
    const { container, getByRole, getByText } = renderRound11WithParagraphsOf(13);
    expect(getByRole("button", { name: "在正文里看" })).toBeTruthy();
    expect(getByRole("button", { name: "展开全文" })).toBeTruthy();
    expect(getByText(/^改动 \d+ 字 ·/)).toBeTruthy();
    expect(container.querySelectorAll('div[style*="max-height"]').length).toBeGreaterThan(0);
  });
});
