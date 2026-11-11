import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { assess, PARAGRAPH_TEXTS_KEY, type WorkText } from "../changeList";
import { work } from "../fixture";
import { planChains } from "../planChain";
import type { Work } from "../types";
import { workTextOf } from "../variants/VariantAWrite";
import { deckFacts } from "./ChangeListPanel";
import { needsAuthorMarks, needsAuthorOf } from "./needsAuthor";

/**
 * 替作者按的那只手会挡下、报 `needs_author` 的那几种，一处判（H1 跟进单 order-fe-standin-needs-author，`needsAuthor.ts`）：原文已变、挪时间点会颠倒、
 * 会清掉作者填的值三种各自说卡上那一句；面板的 `deckFacts`（登记给那只手的那一格）读的是同一个函数、只取原文已变那一种（CONTROL 11-07：另两种那只手照旧
 * 按下去、由写的那一步挡，卡上照旧挂那一句——那一路在 `time-move-ai-hand.test.tsx`、e2e `structure-ops` / `field-drop`）；超过合同上限照合同截。
 *
 * `WorkText` 是接线层真搭的那一份（`workTextOf`），书照 fixture 改几处；会清掉值那一种的后端回包由 `settingsDropImpact` 那一格给（同接线层问回来的形状）。
 * 请求体里带没带这一格、带的是什么，在 `variants/standin-needs-author.test.tsx`（真组合、网络桩）。
 */

const chapterText = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();
const P = chapterText.split("\n");

function item(over: Partial<ChangeItemView> & Pick<ChangeItemView, "id" | "kind" | "target" | "payload" | "base">): ChangeItemView {
  return {
    versionRootId: over.id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    rationale: "",
    variantGroup: `g-${over.id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...over,
  };
}

/** 说段号、记了原文的改写：第 2 段在提议之后被作者改过（提议那一刻是「作者改之前的第二段。」）→ 原文已变，卡上那一句是 `paragraphDriftNote`。 */
const drifted = (id = "h1"): ChangeItemView =>
  item({
    id,
    kind: "text.replace",
    target: { chapter_id: "c3", replace_from: 1, replace_to: 2, head: P[0], [PARAGRAPH_TEXTS_KEY]: [P[0], "作者改之前的第二段。"] },
    payload: { text: "改写。" },
    base: { exists: true, chapter_id: "c3", text: chapterText },
  });
/** 照原样能替换的那一条（锚点在第 3 章里恰好一处）。 */
const ready = (): ChangeItemView =>
  item({
    id: "r1",
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: P[0] },
    payload: { text: "改写。" },
    base: { exists: true, chapter_id: "c3", text: chapterText },
  });
/** 把「南市火后」（t4）挪到「青绫案发」最前面：排到「青绫抵司」（t3）前面。 */
const move = (): ChangeItemView =>
  item({
    id: "m1",
    kind: "time.point.move",
    target: { id: "t4" },
    payload: { parent_id: "sf3", after_id: null },
    base: { exists: true, parent_id: "sf3", after_id: "t3" },
  });
/** 把「人物」的字段表换成空的：「境界」那一格的值清掉。 */
const dropFields = (id = "f1"): ChangeItemView =>
  item({
    id,
    kind: "card_category.settings",
    target: { id: "cat-person" },
    payload: { fields: [] },
    base: { exists: true, fields: [REALM] },
  });

const REALM = { id: "fld-realm", name: "境界", type: "text" as const, options: [] };

/** 程录事（k5）在场「青绫抵司」→「南市火后」：t4 挪到 t3 前面，登场排到退场后面。 */
const ranged: Work = { ...work, concepts: work.concepts.map((card) => (card.id === "k5" ? { ...card, existsUntil: "t4" } : card)) };
/** 「人物」有一格「境界」。 */
const realm: Work = {
  ...work,
  cardCategories: work.cardCategories.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM] } : one)),
};
const DROPS = { cards: 1, fields: [{ id: "fld-realm", name: "境界", cards: 1 }], options: [] };
const NO_DROP = { cards: 0, fields: [], options: [] };

function text(book: Work, impact?: unknown): WorkText {
  return workTextOf(book, {}, false, () => impact);
}

const of = (one: ChangeItemView, wt: WorkText) => needsAuthorOf(one, wt, planChains([one], wt).get(one.id));

describe("needsAuthorOf：三种各说卡上那一句", () => {
  it("原文已变（H1）：段号那一句（`paragraphDriftNote`）；照原样能替换的不算", () => {
    const wt = text(work);
    const verdict = assess(drifted(), wt);
    if (verdict.outcome !== "drifted" || verdict.note === undefined) throw new Error(`本该判成原文已变、带段号那一句：${verdict.outcome}`);
    expect(of(drifted(), wt)).toBe(verdict.note);
    expect(of(ready(), wt)).toBeNull();
  });

  it("挪时间点会颠倒（单 10）：「挪了以后「程录事」的在场区间会颠倒，要作者自己确认」；不颠倒的（程录事没有退场时间）不算", () => {
    expect(of(move(), text(ranged))).toBe("挪了以后「程录事」的在场区间会颠倒，要作者自己确认");
    expect(of(move(), text(work))).toBeNull();
  });

  it("会清掉作者填的值（单 11）：`aiDropWhy` 那一句；不清值的、还没问回来的、问不到的不算", () => {
    expect(of(dropFields(), text(realm, DROPS))).toBe(
      "采纳这一条会清掉作者在 1 张卡上填过的值（「境界」1 张），要作者自己确认；这一条没有写进作品，留给作者",
    );
    expect(of(dropFields(), text(realm, NO_DROP))).toBeNull();
    expect(of(dropFields(), text(realm, undefined))).toBeNull();
    expect(of(dropFields(), text(realm, null))).toBeNull();
  });

  it("锁着的、已经有结论的不算（那只手报的是另一句 / 不按）", () => {
    const locked: Work = { ...work, locks: [{ kind: "chapter", id: "c3", versionKey: null }] };
    expect(of(drifted(), text(locked))).toBeNull();
    expect(of({ ...drifted(), status: "adopted" }, text(work))).toBeNull();
    expect(needsAuthorOf(drifted(), { ...text(work), globalLock: true }, undefined)).toBeNull();
  });
});

describe("面板的 deckFacts（登记给那只手的那一格）：同一个函数，只取原文已变那一种", () => {
  const actions = (chains: ReturnType<typeof planChains>, unsaved: readonly string[] = []) =>
    ({
      chains,
      unsavedEdits: new Set(unsaved),
      undo: { note: () => null, look: () => null },
      supersededBy: () => null,
      // 协作栏那一侧：不是已删除那几轮里的（DELETEDRO，`inDeletedRound` 只在「协作对话管理」里为真）。
      inDeletedRound: () => false,
    }) as unknown as Parameters<typeof deckFacts>[2];

  /** `request`：请求那一格带不带（`needsAuthorOf`）；`hand`：那只手按之前就报（`deckFacts`）。 */
  const cases: { name: string; one: ChangeItemView; wt: WorkText; request: boolean; hand: boolean }[] = [
    { name: "原文已变：两处都说，说的是同一句", one: drifted(), wt: text(work), request: true, hand: true },
    { name: "照原样能替换：两处都不说", one: ready(), wt: text(work), request: false, hand: false },
    { name: "挪了会颠倒：请求带，那只手不提前报（按下去由 TimeMoveHost 挡、卡上挂那一句）", one: move(), wt: text(ranged), request: true, hand: false },
    { name: "挪了不颠倒：两处都不说", one: move(), wt: text(work), request: false, hand: false },
    { name: "会清值：请求带，那只手不提前报（按下去由 aiDropRefusal 挡、卡上挂那一句）", one: dropFields(), wt: text(realm, DROPS), request: true, hand: false },
    { name: "不清值：两处都不说", one: dropFields(), wt: text(realm, NO_DROP), request: false, hand: false },
    { name: "清值还没问回来：两处都不说", one: dropFields(), wt: text(realm, undefined), request: false, hand: false },
    { name: "原文已变但章锁着：两处都不说", one: drifted(), wt: text({ ...work, locks: [{ kind: "chapter", id: "c3", versionKey: null }] }), request: false, hand: false },
    { name: "已采纳：两处都不说", one: { ...drifted(), status: "adopted" }, wt: text(work), request: false, hand: false },
  ];
  for (const { name, one, wt, request, hand } of cases) {
    it(name, () => {
      const chains = planChains([one], wt);
      const asked = needsAuthorOf(one, wt, chains.get(one.id));
      const panel = deckFacts(one, wt, actions(chains), undefined).needsAuthor;
      expect(asked !== null).toBe(request);
      expect(panel).toBe(hand ? asked : null);
    });
  }

  it("作者改的字还没存上（只有面板知道）：面板那一格不说（此刻没有「应用」），函数照书判——请求那一路手上没有这一格，照书说", () => {
    const wt = text(work);
    const chains = planChains([drifted()], wt);
    expect(deckFacts(drifted(), wt, actions(chains, ["h1"]), undefined).needsAuthor).toBeNull();
    expect(needsAuthorOf(drifted(), wt, chains.get("h1"))).not.toBeNull();
  });
});

describe("needsAuthorMarks：按卡的先后、照合同截", () => {
  it("只收要作者定的那几条，按给的先后；一条都没有是空数组", () => {
    const wt = text(realm, DROPS);
    expect(needsAuthorMarks([ready(), dropFields("f2"), drifted("h2")], wt).map((one) => one.itemId)).toEqual(["f2", "h2"]);
    expect(needsAuthorMarks([ready()], wt)).toEqual([]);
  });

  it("超过 200 条只带前 200 条；每句只带前 500 个字（按字数，辅助平面的字算一个）", () => {
    // 字段名够长、带一个辅助平面的字：那一句超过 500 个字，按 UTF-16 量会多算。
    const long = { cards: 1, fields: [{ id: "fld-realm", name: `𠮷${"境".repeat(600)}`, cards: 1 }], options: [] };
    const wt = text(realm, long);
    const items = Array.from({ length: 201 }, (_, index) => dropFields(`f${index}`));
    const marks = needsAuthorMarks(items, wt);
    expect(marks).toHaveLength(200);
    expect(marks.at(-1)?.itemId).toBe("f199");
    const full = needsAuthorOf(items[0], wt, undefined) ?? "";
    expect(Array.from(full).length).toBeGreaterThan(500);
    expect(Array.from(marks[0].why)).toHaveLength(500);
    expect(full.startsWith(marks[0].why)).toBe(true);
  });
});
