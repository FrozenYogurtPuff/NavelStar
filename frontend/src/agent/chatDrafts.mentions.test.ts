import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftMention } from "../mentionLinks";

/**
 * 协作栏没发出去的字连同框里的 @ 链接一起记（作者 11-21，单子 order-mention-link；`chatDrafts.ts`）：刷新以后链接还在；没有链接的那一格照旧存一串字
 * （老的读得懂、老版本程序也读得懂）；对不上那串字的链接读回来丢掉；「＋ 新对话」挪过去、接在后面时链接跟着错开。
 *
 * 「刷新」= 模块重新载一遍（`vi.resetModules`，内存那一份没了、只剩 localStorage）。
 */
const BOOK = "巡夜录";
const KEY = `navelstar:chatDrafts:${BOOK}`;

const beiya = (start: number, key = `k${start}`): DraftMention => ({
  key,
  kind: "concept",
  targetId: "k4",
  label: "北衙",
  start,
  end: start + 3,
  entry: { id: "card:k4", section: "setting" },
  seed: { moments: ["t3"] },
  added: true,
});

async function fresh() {
  vi.resetModules();
  return import("./chatDrafts");
}

beforeEach(() => {
  localStorage.clear();
});

describe("chatDrafts：字 + 链接", () => {
  it("有链接的那一格存成 {text, mentions}，刷新以后原样读回来；没有链接的照旧是一串字", async () => {
    const first = await fresh();
    first.setChatDraftEntry(BOOK, "t1", { text: "看看@北衙", mentions: [beiya(2)] });
    first.setChatDraftEntry(BOOK, "t2", { text: "只有字", mentions: [] });
    const stored = JSON.parse(localStorage.getItem(KEY)!);
    expect(stored.t2).toBe("只有字");
    expect(stored.t1).toEqual({ text: "看看@北衙", mentions: [beiya(2)] });

    const again = await fresh();
    expect(again.chatDraftEntryOf(BOOK, "t1")).toEqual({ text: "看看@北衙", mentions: [beiya(2)] });
    expect(again.chatDraftEntryOf(BOOK, "t2")).toEqual({ text: "只有字", mentions: [] });
    expect(again.chatDraftOf(BOOK, "t1")).toBe("看看@北衙");
  });

  it("老的（加链接之前存的一串字）照读；读回来对不上那串字、形状不对的链接丢掉（那几个字当普通字）", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        old: "老的那句",
        bad: { text: "看看@北门", mentions: [beiya(2), { ...beiya(2), kind: "timeNode" }, "x"] },
        good: { text: "@北衙", mentions: [beiya(0), { ...beiya(0), entry: null }] },
      }),
    );
    const drafts = await fresh();
    expect(drafts.chatDraftEntryOf(BOOK, "old")).toEqual({ text: "老的那句", mentions: [] });
    expect(drafts.chatDraftEntryOf(BOOK, "bad")).toEqual({ text: "看看@北门", mentions: [] });
    expect(drafts.chatDraftEntryOf(BOOK, "good")).toEqual({ text: "@北衙", mentions: [beiya(0)] });
  });

  it("只改字（`setChatDraft`，没发出去的话接在末尾那一路）：前面那几个链接照原下标还对得上就留着；清空就一起没", async () => {
    const drafts = await fresh();
    drafts.setChatDraftEntry(BOOK, "t1", { text: "看看@北衙", mentions: [beiya(2)] });
    drafts.setChatDraft(BOOK, "t1", "看看@北衙\n拟好的那句");
    expect(drafts.chatDraftEntryOf(BOOK, "t1").mentions).toEqual([beiya(2)]);
    drafts.setChatDraft(BOOK, "t1", "@北衙看看");
    expect(drafts.chatDraftEntryOf(BOOK, "t1").mentions).toEqual([]);
    drafts.setChatDraftEntry(BOOK, "t1", { text: "看看@北衙", mentions: [beiya(2)] });
    drafts.setChatDraft(BOOK, "t1", "");
    expect(drafts.chatDraftEntryOf(BOOK, "t1")).toEqual({ text: "", mentions: [] });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("「＋ 新对话」挪过去：那一格本来空着就原样挪；本来有字就接在后面，挪过来的链接往后错开「原来那串字 + 换行」", async () => {
    const drafts = await fresh();
    drafts.setChatDraftEntry(BOOK, "from", { text: "@北衙", mentions: [beiya(0, "a")] });
    drafts.moveChatDraft(BOOK, "from", "empty");
    expect(drafts.chatDraftEntryOf(BOOK, "empty")).toEqual({ text: "@北衙", mentions: [beiya(0, "a")] });
    drafts.setChatDraftEntry(BOOK, "from", { text: "@北衙", mentions: [beiya(0, "b")] });
    drafts.moveChatDraft(BOOK, "from", "empty");
    const merged = drafts.chatDraftEntryOf(BOOK, "empty");
    expect(merged.text).toBe("@北衙\n@北衙");
    expect(merged.mentions.map((one) => [one.key, one.start, one.end])).toEqual([["a", 0, 3], ["b", 4, 7]]);
    expect(drafts.chatDraftEntryOf(BOOK, "from")).toEqual({ text: "", mentions: [] });
  });
});
