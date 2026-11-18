import { describe, expect, it } from "vitest";
import { beginTitleAsk, endTitleAsk, noteThreadTitle, noteThreadTitles, pickTitle, threadTitleNow } from "./threadTitles";

/*
  这一页那一份 AI 标题（作者 11-18，单子 order-ai-thread-title；`threadTitles.ts` 头上）：读到的不算换、比手上的新才换；问着的时候列表读到的不算数；问回来 `changed`
  才算换、同一个 `titleAt` 只算一次。`test-setup.ts` 每条之前清空。
*/

const T1 = "2026-11-18T10:00:00+00:00";
const T2 = "2026-11-18T10:05:00+00:00";

describe("协作对话的 AI 标题（这一页一份）", () => {
  it("读到的：记下、不算换；比手上的新才换，旧的、一样新的不换；老后端没有这一格（undefined）不记", () => {
    noteThreadTitle("a", undefined, undefined);
    expect(threadTitleNow("a")).toBeNull();
    noteThreadTitle("a", "雨夜来信", T1);
    expect(threadTitleNow("a")).toMatchObject({ title: "雨夜来信", titleAt: T1, changes: 0, known: true });
    noteThreadTitle("a", "更早的", "2026-11-18T09:00:00+00:00");
    expect(threadTitleNow("a")?.title).toBe("雨夜来信");
    noteThreadTitles([{ threadId: "a", title: "拆信的时机", titleAt: T2 }]);
    expect(threadTitleNow("a")).toMatchObject({ title: "拆信的时机", titleAt: T2, changes: 0 });
  });

  it("问着的时候列表读到的新标题不算数（停在问之前那个），问回来 changed：换上、算一次换", () => {
    noteThreadTitle("a", "雨夜来信", T1);
    beginTitleAsk("a");
    // 一轮结束那一下主页列表也在重读，后端已经换了：列表先到。
    noteThreadTitle("a", "拆信的时机", T2);
    expect(pickTitle(threadTitleNow("a"), { title: "拆信的时机", titleAt: T2 })).toBe("雨夜来信");
    endTitleAsk("a", { title: "拆信的时机", titleAt: T2, changed: true });
    expect(threadTitleNow("a")).toMatchObject({ title: "拆信的时机", changes: 1, asking: 0 });
    expect(pickTitle(threadTitleNow("a"), { title: "拆信的时机", titleAt: T2 })).toBe("拆信的时机");
  });

  it("同一次换（同一个 titleAt）两轮都等到：只算一次；回「没换」：对一下现在的标题、不算换", () => {
    noteThreadTitle("a", null, null);
    beginTitleAsk("a");
    beginTitleAsk("a");
    endTitleAsk("a", { title: "雨夜来信", titleAt: T1, changed: true });
    endTitleAsk("a", { title: "雨夜来信", titleAt: T1, changed: true });
    expect(threadTitleNow("a")).toMatchObject({ title: "雨夜来信", changes: 1, asking: 0 });
    beginTitleAsk("a");
    endTitleAsk("a", { title: "雨夜来信", titleAt: T1, changed: false });
    expect(threadTitleNow("a")?.changes).toBe(1);
  });

  it("问不成（null）：标题不动、不算换，不再挡着列表", () => {
    noteThreadTitle("a", "雨夜来信", T1);
    beginTitleAsk("a");
    endTitleAsk("a", null);
    expect(threadTitleNow("a")).toMatchObject({ title: "雨夜来信", changes: 0, asking: 0 });
    noteThreadTitle("a", "拆信的时机", T2);
    expect(threadTitleNow("a")?.title).toBe("拆信的时机");
  });

  it("问之前什么都没读到过（占的那一格）：照列表那一份写；问着时读到的记下、停在它上面", () => {
    beginTitleAsk("b");
    expect(pickTitle(threadTitleNow("b"), { title: "列表里的", titleAt: T1 })).toBe("列表里的");
    noteThreadTitle("b", "读到的", T1);
    expect(pickTitle(threadTitleNow("b"), { title: "更新的", titleAt: T2 })).toBe("读到的");
    endTitleAsk("b", { title: "更新的", titleAt: T2, changed: true });
    expect(threadTitleNow("b")).toMatchObject({ title: "更新的", changes: 1 });
  });

  it("没有手上那一份：照列表那一份；列表那一份比手上新（别的窗口换的）：照列表写", () => {
    expect(pickTitle(null, { title: "列表里的", titleAt: T1 })).toBe("列表里的");
    expect(pickTitle(null)).toBeNull();
    noteThreadTitle("a", "雨夜来信", T1);
    expect(pickTitle(threadTitleNow("a"), { title: "别的窗口换的", titleAt: T2 })).toBe("别的窗口换的");
    expect(pickTitle(threadTitleNow("a"), { title: "旧的", titleAt: "2026-11-18T09:00:00+00:00" })).toBe("雨夜来信");
  });
});
