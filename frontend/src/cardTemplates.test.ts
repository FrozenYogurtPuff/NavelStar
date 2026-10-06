import { describe, expect, it } from "vitest";
import {
  CARD_KINDS,
  allCards,
  backlinks,
  cardExists,
  cardLinks,
  cardParent,
  cardTitle,
  cardsOfKind,
  refKey,
  resolveCard,
  type CardKind,
  type CardLink,
  type CardRef,
} from "./cardTemplates";
import { cardsBook, cardsSource } from "./cardTemplates.testkit";
import type { Work } from "./types";

/**
 * 模板表那一半（`cardTemplates.ts`）：目录、标题、推导链接、反向链接索引。每一类读哪一格、画成什么样的判据在
 * `variants/float-cards.test.tsx`（那边从渲染出来的卡上问）；这边钉住链接这张网。
 */

const at = (kind: CardKind, id: string): CardRef => ({ kind, id });

/**
 * 设计 §2.4 那张推导表，一行一种（「从哪一类 · 说法 · 到哪一类」）。**这是对照，不是从实现里抄出来的**：`links()` 少推一种，
 * 书里就少一种三元组，下面「每一种都在」那条红。
 */
const DERIVATIONS = [
  "chapter 在卷 volume",
  "chapter 章纲 chapterOutline",
  "chapter 节拍 beat",
  "chapter 故事时间 timeNode",
  "beat 在章 chapter",
  "planNode 在线 line",
  "planNode 上一层 planNode",
  "planNode 对应正文 chapter",
  "planNode 对应正文 beat",
  "planNode 时间 timeNode",
  "timeNode 在文件夹 timeNode",
  "concept 登场 timeNode",
  "concept 退场 timeNode",
  "concept 描述有更新 timeNode",
  // ~~"concept 称谓涉及 concept"~~：称谓作者 10-06 删了，这一种推导随它没了。
  "relation 连着 concept",
  "relation 登场 timeNode",
  "relation 退场 timeNode",
  "relation 描述有更新 timeNode",
];

function everyLink(work: Work): { from: CardRef; link: CardLink }[] {
  return allCards(work).flatMap((from) => cardLinks(work, from).map((link) => ({ from, link })));
}

const targets = (work: Work, from: CardRef, rel: string) =>
  cardLinks(work, from)
    .filter((link) => link.rel === rel)
    .map((link) => refKey(link.to));

describe("目录：十二类，每一类都从书里读得出来", () => {
  it("十二类各有卡（样例书，N2 起多了笔记）；每张卡都认得回来、有名字", () => {
    expect(CARD_KINDS).toHaveLength(12);
    for (const kind of CARD_KINDS) {
      const cards = cardsOfKind(cardsBook, kind);
      expect(cards.length, kind).toBeGreaterThan(0);
      for (const card of cards) {
        expect(cardExists(cardsBook, card), refKey(card)).toBe(true);
        expect(cardTitle(cardsBook, card), refKey(card)).toMatch(/\S/);
      }
    }
    // 同一章有两张卡：正文和章纲（`chapter:c1` / `chapterOutline:c1`）。
    expect(cardExists(cardsBook, at("chapter", "c1"))).toBe(true);
    expect(cardExists(cardsBook, at("chapterOutline", "c1"))).toBe(true);
  });

  it("卡不在了：认不出、没有名字、没有链接——不抛", () => {
    for (const kind of CARD_KINDS) {
      const gone = at(kind, "不存在的");
      expect(cardExists(cardsBook, gone)).toBe(false);
      expect(cardTitle(cardsBook, gone)).toBeUndefined();
      expect(cardLinks(cardsBook, gone)).toEqual([]);
      expect(resolveCard(cardsSource(), gone)).toBeNull();
    }
  });

  it("空名兜底，不留一段空白：章「未命名」、节点「未命名节点」、资料「未命名参考资料」、空守则「第 2 条写作守则」", () => {
    const blank: Work = {
      ...cardsBook,
      chapters: cardsBook.chapters.map((one) => (one.id === "c1" ? { ...one, title: "" } : one)),
      nodes: cardsBook.nodes.map((one) => (one.id === "n1" ? { ...one, title: "" } : one)),
      materials: cardsBook.materials.map((one) => (one.id === "m1" ? { ...one, title: "" } : one)),
    };
    expect(cardTitle(blank, at("chapter", "c1"))).toBe("第1章 未命名");
    expect(cardTitle(blank, at("planNode", "n1"))).toBe("未命名节点");
    expect(cardTitle(blank, at("material", "m1"))).toBe("未命名参考资料");
    expect(cardTitle(blank, at("writingRule", "r2"))).toBe("第 2 条写作守则");
    expect(cardTitle(blank, at("writingRule", "r1"))).toBe("守则 · 不写心理独白。");
    expect(cardTitle(blank, at("relation", "rel1"))).toBe("沈砚 →怀疑→ 程录事");
  });

  it("父级（F2 的侧栏挂树用）：章 → 卷、节拍 → 章、节点 → 上一层 / 线、时间点 → 文件夹、章纲 → 卷", () => {
    expect(cardParent(cardsBook, at("chapter", "c3"))).toEqual(at("volume", "v1"));
    expect(cardParent(cardsBook, at("chapterOutline", "c3"))).toEqual(at("volume", "v1"));
    expect(cardParent(cardsBook, at("beat", "b5"))).toEqual(at("chapter", "c3"));
    expect(cardParent(cardsBook, at("planNode", "n2"))).toEqual(at("planNode", "n1"));
    expect(cardParent(cardsBook, at("planNode", "n1"))).toEqual(at("line", "l1"));
    expect(cardParent(cardsBook, at("timeNode", "t3"))).toEqual(at("timeNode", "sf3"));
    expect(cardParent(cardsBook, at("concept", "k1"))).toBeNull();
  });
});

describe("推导链接", () => {
  it("设计 §2.4 那张表的每一种都推得出来，而且不多推出表外的一种", () => {
    const kinds = new Set(everyLink(cardsBook).map(({ from, link }) => `${from.kind} ${link.rel} ${link.to.kind}`));
    expect([...kinds].sort()).toEqual([...DERIVATIONS].sort());
  });

  it("一种推导有两个来源的，两个来源都在（少推一半这里红）", () => {
    // 章：卷、章纲、三拍（按正文里的先后）、故事时间。
    expect(cardLinks(cardsBook, at("chapter", "c3"))).toEqual([
      { rel: "在卷", to: at("volume", "v1") },
      { rel: "章纲", to: at("chapterOutline", "c3") },
      { rel: "节拍", to: at("beat", "b4") },
      { rel: "节拍", to: at("beat", "b5") },
      { rel: "节拍", to: at("beat", "b6") },
      { rel: "故事时间", to: at("timeNode", "t3") },
    ]);
    // 计划节点的「时间」：节点自己的（t5）+ 每一处对应正文各自的（t1 t2 t3 t4）。
    expect(targets(cardsBook, at("planNode", "n8"), "时间").sort()).toEqual(
      ["timeNode:t1", "timeNode:t2", "timeNode:t3", "timeNode:t4", "timeNode:t5"],
    );
    // 「对应正文」两端都算：第 3 章 – 第 4 章那一处，两章都在；落在节拍上的那两处落到节拍。
    expect(targets(cardsBook, at("planNode", "n8"), "对应正文").sort()).toEqual(
      ["beat:b2", "beat:b3", "chapter:c3", "chapter:c4", "chapter:c6", "chapter:c8"],
    );
    // ~~称谓：说话人是别人的、被称呼的是别人的，两种都算~~——称谓作者 10-06 删了，概念卡上一条「称谓涉及」都不推。
    expect(targets(cardsBook, at("concept", "k1"), "称谓涉及")).toEqual([]);
    // 关系卡：两端 + 登场 / 退场 + 两个有快照的时刻。
    expect(cardLinks(cardsBook, at("relation", "rel1"))).toEqual([
      { rel: "连着", to: at("concept", "k1") },
      { rel: "连着", to: at("concept", "k5") },
      { rel: "登场", to: at("timeNode", "t3") },
      { rel: "退场", to: at("timeNode", "t5") },
      { rel: "描述有更新", to: at("timeNode", "t3") },
      { rel: "描述有更新", to: at("timeNode", "t5") },
    ]);
  });

  it("指着不存在的东西不算一条链接（删掉的卷、时间点、快照键）", () => {
    const broken: Work = {
      ...cardsBook,
      chapters: cardsBook.chapters.map((one) =>
        one.id === "c3" ? { ...one, volumeId: "卷没了", timePointId: "时刻没了" } : one,
      ),
      concepts: cardsBook.concepts.map((one) =>
        one.id === "k3" ? { ...one, snapshots: { ...one.snapshots, 时刻没了: "读不到的一版" } } : one,
      ),
    };
    expect(cardLinks(broken, at("chapter", "c3")).map((link) => link.rel)).toEqual(["章纲", "节拍", "节拍", "节拍"]);
    expect(targets(broken, at("concept", "k3"), "描述有更新")).toEqual(["timeNode:t3"]);
  });
});

describe("反向链接：对称，而且只从 links() 来", () => {
  it("每一条「A 链到 B」：B 在书里，B 的「被链到」里有 A（同一个说法）", () => {
    const all = everyLink(cardsBook);
    expect(all.length).toBeGreaterThan(40);
    for (const { from, link } of all) {
      expect(cardExists(cardsBook, link.to), `${refKey(from)} → ${refKey(link.to)}`).toBe(true);
      expect(backlinks(cardsBook, link.to), `${refKey(from)} ${link.rel} ${refKey(link.to)}`).toContainEqual({
        rel: link.rel,
        from,
      });
    }
  });

  it("反过来：「被链到」里的每一条，A 那边真的链着 B（索引不凭空多出一条）", () => {
    for (const to of allCards(cardsBook)) {
      for (const back of backlinks(cardsBook, to)) {
        expect(cardLinks(cardsBook, back.from), `${refKey(back.from)} ${back.rel} ${refKey(to)}`).toContainEqual({
          rel: back.rel,
          to,
        });
      }
    }
  });

  it("时间点「青绫抵司」：哪几章、哪几个节点、谁登场、谁在这一刻有变化——全从各自那一边推回来", () => {
    const into = (rel: string) =>
      backlinks(cardsBook, at("timeNode", "t3"))
        .filter((link) => link.rel === rel)
        .map((link) => refKey(link.from))
        .sort();
    expect(into("故事时间")).toEqual(["chapter:c3"]);
    expect(into("时间")).toEqual(["planNode:n3", "planNode:n8"]);
    expect(into("登场")).toEqual(["concept:k5", "relation:rel1"]);
    expect(into("描述有更新")).toEqual(["concept:k1", "concept:k3", "relation:rel1"]);
  });

  it("按 work 的身份记一份：同一份书两次拿到同一个数组；书换了一份（改了一章的故事时间），索引跟着换", () => {
    const first = backlinks(cardsBook, at("timeNode", "t3"));
    expect(backlinks(cardsBook, at("timeNode", "t3"))).toBe(first);
    const moved: Work = {
      ...cardsBook,
      chapters: cardsBook.chapters.map((one) => (one.id === "c1" ? { ...one, timePointId: "t3" } : one)),
    };
    expect(
      backlinks(moved, at("timeNode", "t3"))
        .filter((link) => link.rel === "故事时间")
        .map((link) => refKey(link.from))
        .sort(),
    ).toEqual(["chapter:c1", "chapter:c3"]);
    expect(backlinks(cardsBook, at("timeNode", "t3"))).toBe(first);
  });
});
