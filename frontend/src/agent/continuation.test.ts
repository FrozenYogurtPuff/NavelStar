import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTINUATION_SETTINGS,
  continuationFor,
  normalizeTimeoutMinutes,
  type AskSituation,
  type ContinuationSettings,
} from "./continuation";

/**
 * ⑤ 的接续规则（`continuation.ts`）。判定层一条 React 都不含，所以这些用例一个都不用渲染。
 *
 * 「整条路真的按它走了没有」是另一族，在 `continuation-flow.test.tsx`，判据落在真的出到线上的
 * `x-agent-thread-id` 上——界面上「换了条对话」和「发给了别处」长得一模一样。
 */

const NOW = new Date("2026-09-17T12:00:00.000Z");

/** 分钟前的那一刻。 */
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

const SETTINGS: ContinuationSettings = { timeoutMinutes: 30, newThreadOnCrossChapterTimeout: true };

function situation(patch: Partial<AskSituation> = {}): AskSituation {
  return {
    inThread: true,
    lastChapterId: "c1",
    lastAskedAt: minutesAgo(1),
    chapterId: "c1",
    now: NOW,
    settings: SETTINGS,
    ...patch,
  };
}

describe("接着哪条对话", () => {
  it("规则一：不在任何一条对话里，这一句另起一条", () => {
    // 跨章与否、隔多久都不看——这一条在最前面，后面几条都够不着。
    expect(continuationFor(situation({ inThread: false }))).toBe("new");
    expect(
      continuationFor(situation({ inThread: false, lastChapterId: "c9", lastAskedAt: minutesAgo(999) })),
    ).toBe("new");
  });

  it("规则二：上一轮就在本章，接着这条说——哪怕隔了一年", () => {
    // 钉住「同章不看时间」：把这一条写成也要比超时，这一句就会红。
    expect(continuationFor(situation({ lastAskedAt: minutesAgo(60 * 24 * 365) }))).toBe("continue");
  });

  it("规则三：换了章，但刚说过没多久，还是这一条", () => {
    expect(continuationFor(situation({ lastChapterId: "c2", lastAskedAt: minutesAgo(29) }))).toBe(
      "continue",
    );
  });

  it("规则四：换了章又隔得久，开关开着就直接开新的", () => {
    expect(continuationFor(situation({ lastChapterId: "c2", lastAskedAt: minutesAgo(31) }))).toBe("new");
  });

  it("规则四的另一半：开关关着就问一下", () => {
    expect(
      continuationFor(
        situation({
          lastChapterId: "c2",
          lastAskedAt: minutesAgo(31),
          settings: { timeoutMinutes: 30, newThreadOnCrossChapterTimeout: false },
        }),
      ),
    ).toBe("ask");
  });

  it("恰好等于超时，算超时——不是「继续」", () => {
    // 作者的话是「小于超时时间……则继续使用本对话」。写成 `<=` 这一条就红。
    expect(continuationFor(situation({ lastChapterId: "c2", lastAskedAt: minutesAgo(30) }))).toBe("new");
    expect(
      continuationFor(
        situation({
          lastChapterId: "c2",
          lastAskedAt: minutesAgo(30),
          settings: { timeoutMinutes: 30, newThreadOnCrossChapterTimeout: false },
        }),
      ),
    ).toBe("ask");
  });

  it("超时填 0：换了章就一定换对话", () => {
    // `elapsed >= 0` 恒真。这是个有意义的设置，也是后端下限取 ge=0 而不是 ge=1 的理由。
    expect(
      continuationFor(
        situation({
          lastChapterId: "c2",
          lastAskedAt: NOW.toISOString(),
          settings: { timeoutMinutes: 0, newThreadOnCrossChapterTimeout: true },
        }),
      ),
    ).toBe("new");
  });

  it("上一轮不知道是哪一章：当同章，不打断", () => {
    expect(
      continuationFor(situation({ lastChapterId: null, lastAskedAt: minutesAgo(999) })),
    ).toBe("continue");
  });

  it("这一问没有焦点章：当同章，不打断", () => {
    expect(
      continuationFor(situation({ chapterId: null, lastChapterId: "c2", lastAskedAt: minutesAgo(999) })),
    ).toBe("continue");
  });

  it("上一轮的时刻在未来：当成刚刚，不是很久以前", () => {
    // 钉住「不取绝对值」：取了绝对值，一次时钟回拨就会凭空开一条新对话。
    const future = new Date(NOW.getTime() + 60 * 60_000).toISOString();
    expect(continuationFor(situation({ lastChapterId: "c2", lastAskedAt: future }))).toBe("continue");
  });

  it("上一轮的时刻读不出来：当没超时", () => {
    expect(continuationFor(situation({ lastChapterId: "c2", lastAskedAt: null }))).toBe("continue");
    expect(continuationFor(situation({ lastChapterId: "c2", lastAskedAt: "昨天" }))).toBe("continue");
  });
});

describe("从设置里读回来的那个分钟数", () => {
  it("整数且 ≥ 0 原样用——0 也是", () => {
    expect(normalizeTimeoutMinutes(0)).toBe(0);
    expect(normalizeTimeoutMinutes(75)).toBe(75);
  });

  it("负数、小数、非数一律退回默认——**不是**夹到 0", () => {
    // 夹到 0 等于替作者选了「跨章就一定换对话」，那是个他没选过的行为。
    for (const bad of [-5, 1.5, NaN, "30", null, undefined, true]) {
      expect(normalizeTimeoutMinutes(bad)).toBe(30);
    }
  });

  it("默认那两个数和后端写死的是同两个", () => {
    // 后端 `backend/settings.py` 的 DEFAULT_COLLAB_NEW_THREAD_TIMEOUT_MINUTES / …ON_CROSS_CHAPTER_TIMEOUT。
    // 前端读不到 Python，所以两侧各钉一条；真正问「读不回来时整条路照哪个数走」的是
    // `continuation-flow.test.tsx` 那条行为用例。
    expect(DEFAULT_CONTINUATION_SETTINGS).toEqual({
      timeoutMinutes: 30,
      newThreadOnCrossChapterTimeout: true,
    });
  });
});
