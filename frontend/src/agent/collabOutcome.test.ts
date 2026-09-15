import { describe, expect, it } from "vitest";
import type { ChangeStatus } from "../api/writes";
import {
  groupByChapter,
  groupByTime,
  inThreadFilter,
  railResultLine,
  relativeTime,
  roundOutcome,
  statusesByRound,
  statusesByThread,
  timeBucket,
} from "./collabOutcome";

const statuses = (table: Record<string, ChangeStatus>) => (itemId: string) => table[itemId];

describe("一轮的提议结果", () => {
  it("一条提议都没有 → 只讨论", () => {
    const outcome = roundOutcome([], statuses({}));
    expect(outcome.state).toBe("none");
    expect(railResultLine(outcome, false)).toBe("只讨论");
  });

  it("还有等着拿主意的 → 待处理，数的是待定那几条", () => {
    const outcome = roundOutcome(["a", "b", "c"], statuses({ a: "pending", b: "adopted", c: "pending" }));
    expect(outcome).toEqual({ state: "pending", proposals: 3, pending: 2 });
    expect(railResultLine(outcome, false)).toBe("提议 3 处 · 2 待处理");
  });

  it("全部采纳 → 已采纳", () => {
    const outcome = roundOutcome(["a", "b"], statuses({ a: "adopted", b: "adopted" }));
    expect(outcome.state).toBe("adopted");
    expect(railResultLine(outcome, false)).toBe("提议 2 处 · 已采纳");
  });

  it("采纳了一部分、其余收了口 → 部分采纳", () => {
    const outcome = roundOutcome(["a", "b"], statuses({ a: "adopted", b: "rejected" }));
    expect(railResultLine(outcome, false)).toBe("提议 2 处 · 部分采纳");
  });

  it("全是作者放弃的 → 已放弃", () => {
    expect(railResultLine(roundOutcome(["a"], statuses({ a: "rejected" })), false)).toBe("提议 1 处 · 已放弃");
  });

  it("一条没采纳、但有被顶掉 / 过期的 → 未采纳，不替作者说「已放弃」", () => {
    const outcome = roundOutcome(["a", "b"], statuses({ a: "rejected", b: "superseded" }));
    expect(outcome.state).toBe("notAdopted");
    expect(railResultLine(outcome, false)).toBe("提议 2 处 · 未采纳");
    expect(roundOutcome(["a"], statuses({ a: "stale" })).state).toBe("notAdopted");
  });

  it("有几条状态还没读回来 → 只说提了几处，不猜", () => {
    const outcome = roundOutcome(["a", "b"], statuses({ a: "adopted" }));
    expect(outcome.state).toBe("unknown");
    expect(railResultLine(outcome, false)).toBe("提议 2 处");
  });

  it("没读回来的不挡住「待处理」：已经知道有待定的，就说待定", () => {
    expect(roundOutcome(["a", "b"], statuses({ b: "pending" })).state).toBe("pending");
  });

  it("失败的那一轮先说「无响应」", () => {
    expect(railResultLine(roundOutcome([], statuses({})), true)).toBe("无响应");
  });

  it("全撤回 → 已撤回（D46）", () => {
    const outcome = roundOutcome(["a", "b"], statuses({ a: "reverted", b: "reverted" }));
    expect(outcome).toEqual({ state: "reverted", proposals: 2, pending: 0 });
    expect(railResultLine(outcome, false)).toBe("提议 2 处 · 已撤回");
  });

  it("采纳与撤回混着 → 部分采纳（D46）", () => {
    const outcome = roundOutcome(["a", "b"], statuses({ a: "adopted", b: "reverted" }));
    expect(outcome.state).toBe("partial");
    expect(railResultLine(outcome, false)).toBe("提议 2 处 · 部分采纳");
  });

  it("撤回的不算待定：琥珀点只数还等着拿主意的那几条", () => {
    expect(roundOutcome(["a", "b"], statuses({ a: "reverted", b: "pending" }))).toEqual({
      state: "pending",
      proposals: 2,
      pending: 1,
    });
  });

  it("撤回与放弃混着、一条采纳都没留下 → 未采纳，不说「部分采纳」", () => {
    expect(roundOutcome(["a", "b"], statuses({ a: "reverted", b: "rejected" })).state).toBe("notAdopted");
  });
});

describe("历史的三个筛选", () => {
  const sets = [
    { id: "s1", threadId: "t1", roundId: "r1" },
    { id: "s2", threadId: "t1", roundId: "r2" },
    { id: "s3", threadId: "t2", roundId: "r3" },
  ];
  const items: { setId: string; status: ChangeStatus }[] = [
    { setId: "s1", status: "pending" },
    { setId: "s2", status: "adopted" },
    { setId: "s3", status: "rejected" },
    { setId: "gone", status: "pending" },
  ];

  it("条目按变更集对到对话上；对不上变更集的不算", () => {
    const byThread = statusesByThread(sets, items);
    expect(byThread.get("t1")).toEqual(["pending", "adopted"]);
    expect(byThread.get("t2")).toEqual(["rejected"]);
    expect([...byThread.keys()]).toEqual(["t1", "t2"]);
  });

  it("也能按轮对", () => {
    const byRound = statusesByRound(sets, items);
    expect(byRound.get("r1")).toEqual(["pending"]);
    expect(byRound.get("r2")).toEqual(["adopted"]);
  });

  it("待你处理：还有待定的", () => {
    expect(inThreadFilter("pending", ["adopted", "pending"])).toBe(true);
    expect(inThreadFilter("pending", ["adopted", "rejected"])).toBe(false);
  });

  it("已采纳：至少一条采纳了", () => {
    expect(inThreadFilter("adopted", ["rejected", "adopted"])).toBe(true);
    expect(inThreadFilter("adopted", ["pending"])).toBe(false);
  });

  it("只讨论：一条提议都没有；提过又全放弃的不算只讨论", () => {
    expect(inThreadFilter("discuss", [])).toBe(true);
    expect(inThreadFilter("discuss", ["rejected"])).toBe(false);
  });

  it("三个筛选不互斥", () => {
    const mixed: ChangeStatus[] = ["pending", "adopted"];
    expect(inThreadFilter("pending", mixed) && inThreadFilter("adopted", mixed)).toBe(true);
  });

  it("只剩已撤回的对话，三个筛选都不收（D46）", () => {
    expect(inThreadFilter("pending", ["reverted"])).toBe(false);
    expect(inThreadFilter("adopted", ["reverted"])).toBe(false);
    expect(inThreadFilter("discuss", ["reverted"])).toBe(false);
    // 另一条还采纳着，那是「已采纳」那一条收的，不是撤回的那一条。
    expect(inThreadFilter("adopted", ["reverted", "adopted"])).toBe(true);
  });
});

describe("按章归档", () => {
  const thread = (id: string, chapterId: string | null) => ({ id, chapterId });

  it("章按书里的先后排，组里保持传进来的次序；没有对话的章不出组", () => {
    const groups = groupByChapter(
      [thread("a", "c3"), thread("b", "c1"), thread("c", "c3")],
      ["c1", "c2", "c3"],
    );
    expect(groups).toEqual([
      { kind: "chapter", chapterId: "c1", threads: [thread("b", "c1")] },
      { kind: "chapter", chapterId: "c3", threads: [thread("a", "c3"), thread("c", "c3")] },
    ]);
  });

  it("钉在已删除的章上的、认不出钉在哪的，照样列出来，各成一组排在最后", () => {
    const groups = groupByChapter(
      [thread("x", null), thread("d", "c9"), thread("a", "c1")],
      ["c1"],
    );
    expect(groups.map((group) => group.kind)).toEqual(["chapter", "deleted", "unknown"]);
    expect(groups[1].threads).toEqual([thread("d", "c9")]);
    expect(groups[2].threads).toEqual([thread("x", null)]);
  });
});

describe("按时间：今天 / 昨天 / 更早", () => {
  const now = new Date(2026, 8, 15, 10, 0);
  const at = (day: number, hour: number) => new Date(2026, 8, day, hour, 0).toISOString();

  it("按本地日历日分：昨晚十一点是「昨天」，今天零点过后是「今天」", () => {
    expect(timeBucket(at(15, 0), now)).toBe("今天");
    expect(timeBucket(at(14, 23), now)).toBe("昨天");
    expect(timeBucket(at(13, 23), now)).toBe("更早");
  });

  it("读不出来的时刻串归「更早」，不说成「今天」", () => {
    expect(timeBucket("不是时间", now)).toBe("更早");
  });

  it("分组保持次序，空的那一组不出", () => {
    const groups = groupByTime(
      [
        { id: "a", updatedAt: at(15, 9) },
        { id: "b", updatedAt: at(10, 9) },
        { id: "c", updatedAt: at(15, 8) },
      ],
      now,
    );
    expect(groups.map((group) => [group.bucket, group.threads.map((thread) => thread.id)])).toEqual([
      ["今天", ["a", "c"]],
      ["更早", ["b"]],
    ]);
  });
});

describe("每一轮顶上的相对时间", () => {
  const now = new Date(2026, 8, 15, 10, 0);
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

  it("一分钟以内是「刚刚」，一小时以内说分钟", () => {
    expect(relativeTime(ago(0), now)).toBe("刚刚");
    expect(relativeTime(ago(12), now)).toBe("12 分钟前");
  });

  it("同一天里说小时", () => {
    expect(relativeTime(ago(3 * 60 + 5), now)).toBe("3 小时前");
  });

  it("昨天的写钟点，一周以内说几天前，再早写日期", () => {
    expect(relativeTime(new Date(2026, 8, 14, 21, 30).toISOString(), now)).toBe("昨天 21:30");
    expect(relativeTime(new Date(2026, 8, 10, 9, 0).toISOString(), now)).toBe("5 天前");
    expect(relativeTime(new Date(2026, 8, 1, 9, 0).toISOString(), now)).toBe("9月1日");
  });

  it("读不出来就是 null，调用方只写「第 N 轮」", () => {
    expect(relativeTime("不是时间", now)).toBeNull();
  });
});
