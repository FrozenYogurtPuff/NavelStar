import { describe, expect, it } from "vitest";
import { cardMentions, chapterOverview, overviewCards } from "./chapterOverview";
import { work } from "./fixture";
import { beatCharacterCount } from "./manuscript";
import { cardChangesAt } from "./model";
import type { Work } from "./types";

/**
 * 本章总览的数（作者 11-14 批，单子 order-chapter-overview；`chapterOverview.ts`）。夹具第 3 章「青绫纸」：时间点 t3「青绫抵司」，三个节拍，
 * 主线 n2 整章、北衙旧案 n5 只到节拍「未拆的信」、n8 第 3–4 章；t3 这一刻沈砚、青绫纸写了新版本，程录事登场，沈砚 →怀疑→ 程录事这条关系登场。
 */
const c3 = work.chapters.find((one) => one.id === "c3")!;
const overview = (book: Work, chapterId: string) => {
  const chapter = book.chapters.find((one) => one.id === chapterId)!;
  return chapterOverview(book, chapterId, chapter.text)!;
};

describe("chapterOverview：本章总览那一页的数", () => {
  it("第 3 章：字数、节拍（按正文里的先后）、时间点、三个故事线节点和怎么对应的", () => {
    const shown = overview(work, "c3");
    expect(shown.beats.map((beat) => beat.title)).toEqual(["雨停", "未拆的信", "南市火光"]);
    expect(shown.time).toEqual({ id: "t3", title: "青绫抵司", others: 0 });
    expect(shown.nodes.map((one) => `${one.number} ${one.node.title}（${one.how}）`)).toEqual([
      "主线 · 2 青绫私信（整章）",
      "北衙旧案 · 1 北衙抄档旧事（节拍「未拆的信」）",
      "北衙旧案 · 2 核心诡计 · 青绫辨伪（第 3–4 章）",
    ]);
  });

  it("节拍字数用章树节拍那一行同一个函数（去掉空白数字符），不是范围长度", () => {
    const shown = overview(work, "c3");
    expect(shown.beats.map((beat) => beat.words)).toEqual(c3.beats.map((beat) => beatCharacterCount(c3.text, beat.range)));
    // 夹具分得开两条路：至少有一个节拍里带换行，范围长度比章树上的数大。
    const lengths = c3.beats.map((beat) => (beat.range === null ? 0 : beat.range.end - beat.range.start));
    expect(shown.beats.map((beat) => beat.words)).not.toEqual(lengths);
  });

  it("设定卡：同时间轴页 t3 那三组，一行一枚——更新版本 / 本章登场 / 新关系，先设定卡后关系", () => {
    const rows = overview(work, "c3").cards!;
    expect(rows.map((row) => `${row.change.label}·${row.tag}`)).toEqual([
      "沈砚·更新版本",
      "青绫纸·更新版本",
      "程录事·本章登场",
      "沈砚 →怀疑→ 程录事·新关系",
    ]);
    expect(rows.find((row) => row.change.id === "k5")?.category).toBe("人物");
    expect(rows.find((row) => row.change.id === "rel1")?.relation?.value).toBe("怀疑");
  });

  it("设定卡那一段和时间轴页那三组是同一份：登场又写了新版本的卡只出一行（登场），这一刻已经退场的卡写了快照也不出", () => {
    // 程录事在 t3 登场、同一刻又写了一版；巡夜司 t2 就退场了，t3 上却留着一版快照（读不到的那一版）。
    const edge: Work = {
      ...work,
      concepts: work.concepts.map((card) =>
        card.id === "k5"
          ? { ...card, snapshots: { ...card.snapshots, t3: "北衙录事。这一刻刚露面。" } }
          : card.id === "k2"
            ? { ...card, existsUntil: "t2", snapshots: { ...card.snapshots, t3: "已经撤了。" } }
            : card,
      ),
    };
    const groups = cardChangesAt(edge, "t3");
    const rows = overviewCards(edge, "t3");
    const keysOf = (cards: readonly { kind: string; id: string }[]) => cards.map((card) => `${card.kind}:${card.id}`).sort();
    expect(keysOf(rows.map((row) => row.change))).toEqual(keysOf([...groups.appearing, ...groups.changing, ...groups.ending]));
    expect(keysOf(rows.filter((row) => row.tag === "本章登场" || row.tag === "新关系").map((row) => row.change))).toEqual(keysOf(groups.appearing));
    expect(keysOf(rows.filter((row) => ["更新版本", "字段更新", "关系更新"].includes(row.tag)).map((row) => row.change))).toEqual(keysOf(groups.changing));
    expect(rows.filter((row) => row.change.id === "k5").map((row) => row.tag)).toEqual(["本章登场"]);
    expect(rows.some((row) => row.change.id === "k2")).toBe(false);
  });

  it("这一刻只写了字段值的卡是「字段更新」；退场的是「本章退场」/「关系结束」", () => {
    const edge: Work = {
      ...work,
      concepts: work.concepts.map((card) =>
        card.id === "k4" ? { ...card, fieldValues: { "f-place-1": { t3: "内库" } } } : card.id === "k3" ? { ...card, existsUntil: "t3" } : card,
      ),
      relations: work.relations.map((card) => (card.id === "rel2" ? { ...card, existsUntil: "t3" } : card)),
    };
    const tags = Object.fromEntries(overviewCards(edge, "t3").map((row) => [row.change.id, row.tag]));
    expect(tags).toMatchObject({ k4: "字段更新", k3: "本章退场", rel2: "关系结束" });
  });

  it("没设时间点（第 5 章）：时间点是 null、设定卡那一段整段不出（null，不是空表）", () => {
    const shown = overview(work, "c5");
    expect(shown.time).toBeNull();
    expect(shown.cards).toBeNull();
    expect(shown.nodes).toEqual([]);
  });

  it("另一章也用这个时间点：说「和另外 N 章同一刻」那个 N", () => {
    const shared: Work = { ...work, chapters: work.chapters.map((one) => (one.id === "c4" ? { ...one, timePointId: "t3" } : one)) };
    expect(overview(shared, "c3").time?.others).toBe(1);
  });

  it("本章提到的设定：卡名 + 别名逐字数，同一处叠着的几个叫法只算一次，次数多的在前、一样多的按卡名（同设定卡列表「按标题」）", () => {
    const counts = Object.fromEntries(cardMentions(work, c3.text).map((one) => [one.title, one.count]));
    expect(counts).toEqual({ 北衙: 3, 沈砚: 3, 巡夜司: 2, 青绫纸: 1 });
    expect(cardMentions(work, c3.text).map((one) => one.title)).toEqual(["北衙", "沈砚", "巡夜司", "青绫纸"]);
    // 「青绫」是青绫纸的别名：「青绫纸」那一处只算一次，单写「青绫」的那一处另算。
    const aliased: Work = { ...work, concepts: work.concepts.map((card) => (card.id === "k3" ? { ...card, aliases: ["青绫"] } : card)) };
    expect(cardMentions(aliased, "青绫纸封的信。又一张青绫。").find((one) => one.id === "k3")?.count).toBe(2);
  });
});
