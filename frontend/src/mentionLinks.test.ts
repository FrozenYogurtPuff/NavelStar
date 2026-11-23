import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `tests/test_round_mention.py` 比的是同一个文件。
import contractRaw from "../../contracts/round-mentions.json?raw";
import { cardGlyph } from "./cardTemplates";
import {
  MENTION_KINDS,
  mentionFits,
  mentionSegments,
  mentionsForSend,
  parseRoundMention,
  parseRoundMentions,
  removableEntry,
  sameOverride,
  shiftMentions,
  snapSelection,
  type DraftMention,
  type RoundMention,
} from "./mentionLinks";

/**
 * 协作输入框里 @ 留下的链接（作者 11-21，单子 order-mention-link；`mentionLinks.ts`）：下标怎么跟着字挪、光标怎么推、发出去那一份怎么减、气泡怎么切、
 * 删链接时清单那一条拿不拿掉；合同 `contracts/round-mentions.json` 前端这一半（几类、图标、UTF-16 下标）。
 */
const contract = JSON.parse(contractRaw) as {
  kinds: Record<string, { glyph: string }>;
  cases: { name: string; userMessage: string; mentions: unknown[]; kept: number[] }[];
};

const link = (start: number, label: string, extra: Partial<DraftMention> = {}): DraftMention => ({
  key: `k${start}`,
  kind: "concept",
  targetId: "k4",
  label,
  start,
  end: start + 1 + label.length,
  entry: { id: "card:k4", section: "setting" },
  added: true,
  ...extra,
});

describe("合同前端这一半", () => {
  it("几类同合同、同后端；每一类的图标就是 cardGlyph 那一颗", () => {
    expect([...MENTION_KINDS].sort()).toEqual(Object.keys(contract.kinds).sort());
    for (const kind of MENTION_KINDS) expect(cardGlyph(kind)).toBe(contract.kinds[kind].glyph);
  });

  it("合同里留下的那几项：JS 原生的字符串下标（UTF-16）切出来正好是「@」+ 名字，前端认得出；emoji 那一条按 Python 下标交的切不出来", () => {
    for (const one of contract.cases) {
      for (const index of one.kept) {
        const mention = parseRoundMention(one.mentions[index]);
        expect(mention, one.name).not.toBeNull();
        expect(mentionFits(one.userMessage, mention!), one.name).toBe(true);
      }
    }
    const python = contract.cases.find((one) => one.name.startsWith("按 Python 的下标"))!;
    expect(mentionFits(python.userMessage, python.mentions[0] as RoundMention)).toBe(false);
  });

  it("读回来的：不是数组（老后端）是 []；认不出的那几项丢掉", () => {
    expect(parseRoundMentions(undefined)).toEqual([]);
    expect(parseRoundMentions(null)).toEqual([]);
    const ok = { kind: "chapter", targetId: "c3", label: "第3章 青绫纸", start: 0, end: 9 };
    expect(parseRoundMentions([ok, { ...ok, kind: "timeNode" }, { ...ok, start: 1.5 }, { ...ok, label: " " }, "c3"])).toEqual([ok]);
  });
});

describe("shiftMentions：字改了一下，链接跟着挪", () => {
  const two = [link(2, "北衙"), link(6, "沈砚", { key: "b", targetId: "k1" })];

  it("改在前面整体后挪；改在后面不动；紧贴着链接两头插字都算链接外面", () => {
    expect(shiftMentions(two, 0, 0, 1).map((one) => [one.start, one.end])).toEqual([[3, 6], [7, 10]]);
    expect(shiftMentions(two, 9, 9, 3).map((one) => [one.start, one.end])).toEqual([[2, 5], [6, 9]]);
    // 紧贴第一个链接开头 / 末尾插字。
    expect(shiftMentions(two, 2, 2, 1).map((one) => one.start)).toEqual([3, 7]);
    expect(shiftMentions(two, 5, 5, 1).map((one) => one.start)).toEqual([2, 7]);
  });

  it("碰到了链接：盖住整块是删掉、只碰到里头一部分也退回普通字；没碰到的照留", () => {
    expect(shiftMentions(two, 2, 5, 0).map((one) => one.key)).toEqual(["b"]);
    expect(shiftMentions(two, 3, 4, 1).map((one) => one.key)).toEqual(["b"]);
    expect(shiftMentions(two, 0, 9, 0)).toEqual([]);
  });
});

describe("snapSelection：光标、选区不落在链接中间", () => {
  const one = [link(2, "北衙")];

  it("点进去推到近的那一头；从左边挪进来推到末尾、从右边挪进来推到开头；不在里头不动", () => {
    expect(snapSelection(one, 3, 3)).toEqual({ start: 2, end: 2 });
    expect(snapSelection(one, 4, 4)).toEqual({ start: 5, end: 5 });
    expect(snapSelection(one, 3, 3, 2)).toEqual({ start: 5, end: 5 });
    expect(snapSelection(one, 4, 4, 5)).toEqual({ start: 2, end: 2 });
    expect(snapSelection(one, 2, 2)).toEqual({ start: 2, end: 2 });
    expect(snapSelection(one, 5, 5)).toEqual({ start: 5, end: 5 });
  });

  it("选区一头落进去扩到整块", () => {
    expect(snapSelection(one, 0, 3)).toEqual({ start: 0, end: 5 });
    expect(snapSelection(one, 4, 7)).toEqual({ start: 2, end: 7 });
  });
});

describe("mentionsForSend / mentionSegments", () => {
  it("发出去那一句 trim 过：下标减掉开头去掉的那几格；落在去掉那截里的、对不上的丢掉；只留合同那五格", () => {
    const sent = mentionsForSend("  看看@北衙 ", [link(4, "北衙"), link(0, "沈砚", { key: "x" })]);
    expect(sent.text).toBe("看看@北衙");
    expect(sent.mentions).toEqual([{ kind: "concept", targetId: "k4", label: "北衙", start: 2, end: 5 }]);
  });

  it("气泡上切成几截：链接那一截单拎出来；对不上的当普通字；没有链接就是原字一截", () => {
    const parts = mentionSegments("看看@北衙那边", [{ kind: "concept", targetId: "k4", label: "北衙", start: 2, end: 5 }]);
    expect(parts).toEqual([
      { kind: "text", text: "看看" },
      { kind: "mention", mention: { kind: "concept", targetId: "k4", label: "北衙", start: 2, end: 5 } },
      { kind: "text", text: "那边" },
    ]);
    expect(mentionSegments("看看@北门那边", [{ kind: "concept", targetId: "k4", label: "北衙", start: 2, end: 5 }])).toEqual([
      { kind: "text", text: "看看@北门那边" },
    ]);
    expect(mentionSegments("", [])).toEqual([{ kind: "text", text: "" }]);
  });
});

describe("removableEntry：删了链接，清单那一条跟着拿不拿掉（作者 11-21）", () => {
  const additions = [{ id: "card:k4", section: "setting" as const }];
  const seed = { moments: ["t3"] };
  const mine = link(0, "北衙", { seed });

  it("这个链接加进来的、框里没有别的链接指着它、清单里还在、没改过：拿掉", () => {
    expect(removableEntry(mine, [], additions, { "card:k4": { moments: ["t3"] } })).toBe(true);
  });

  it("不是它加进来的、还有别的链接指着它、作者已经点 × 拿掉了、改过时刻 / 备注 / 勾没勾：留着", () => {
    expect(removableEntry({ ...mine, added: false }, [], additions, { "card:k4": seed })).toBe(false);
    expect(removableEntry(mine, [link(9, "北衙", { key: "other" })], additions, { "card:k4": seed })).toBe(false);
    expect(removableEntry(mine, [], [], { "card:k4": seed })).toBe(false);
    expect(removableEntry(mine, [], additions, { "card:k4": { moments: [null] } })).toBe(false);
    expect(removableEntry(mine, [], additions, { "card:k4": { ...seed, note: "看这一刻" } })).toBe(false);
    expect(removableEntry(mine, [], additions, { "card:k4": { ...seed, included: false } })).toBe(false);
  });

  it("没有默认那几刻的（章、节点）：清单那一条一样都没改过就是没动过", () => {
    const chapter = link(0, "第3章", { kind: "chapter", targetId: "c3", entry: { id: "text:c3", section: "text" } });
    expect(removableEntry(chapter, [], [{ id: "text:c3", section: "text" }], {})).toBe(true);
    expect(sameOverride(undefined, undefined)).toBe(true);
    expect(sameOverride({}, undefined)).toBe(true);
    expect(sameOverride({ note: "" }, {})).toBe(true);
  });
});
