import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import type { WorkText } from "./changeList";
import { liveThenTargetOf, type LiveThen } from "./liveThen";

/**
 * 已处理的卡 ↗「看当时的改动」（作者 10-29：「之前不是说，已经放弃的卡片也应该能显示当时的diff么」「所以点击↗ 的时候应该跳转到当时的diff」；单子
 * order-fe-card-jump-diff）在主界面上画哪一份、落在哪儿。判据都落在**画出来的那两份**上：底（`chapterText`）和底里那一截换成 `paint.text` 之后的
 * 「后」——正文预览就是拿这两份比出红绿的（`session.tsx` 的 `changePreview`）。
 */

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "adopted",
    ...overrides,
  };
}

function work(overrides: Partial<WorkText> = {}): WorkText {
  return {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    ...overrides,
  };
}

/** 第 3 章三段；第 2 段里那半句是 A，提议改成 B。 */
const A = "浆色也对不上";
const B = "浆色怎么也仿不出来";
const C = "浆色到底差在哪里";
const P1 = "雨停的时候，沈砚还在门洞下。";
const P2 = (mid: string) => `这种纸只在北衙内库里有，外面仿得再像，${mid}。`;
const P3 = "他把信收进袖里。";
const chapter = (mid: string, ...rest: string[]) => [P1, P2(mid), P3, ...rest].join("\n");
const THEN = chapter(A);

/** 采纳记录：前后文各 8 个字（`UNDO_CONTEXT`），同真记录那一把尺。 */
function adopted(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  const at = THEN.indexOf(A);
  return item({
    id: "a",
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: A },
    payload: { text: B },
    base: { exists: true, chapter_id: "c3", text: THEN },
    status: "adopted",
    application: {
      kind: "chapter",
      chapterId: "c3",
      before: A,
      after: B,
      contextBefore: THEN.slice(at - 8, at),
      contextAfter: THEN.slice(at + A.length, at + A.length + 8),
    },
    ...overrides,
  });
}

/** 画出来的两份：底、「后」，和底里被换掉的那一截。 */
function drawn(then: LiveThen | null) {
  if (then === null) throw new Error("该画得出来");
  const paint = then.target.paint;
  if (paint.of !== "manuscript" || then.chapterText === null) throw new Error("该是正文那一族");
  const base = then.chapterText;
  return {
    base,
    after: base.slice(0, paint.span.start) + paint.text + base.slice(paint.span.end),
    cut: base.slice(paint.span.start, paint.span.end),
    moved: then.moved,
    place: then.target.place,
  };
}

describe("正文：画在今天那一章里它那一处", () => {
  it("采纳以后没人再动过：底是改之前（A），后是今天这一章（B），位置不用另说", () => {
    const shown = drawn(liveThenTargetOf(adopted(), work({ chapters: { c3: chapter(B) } })));
    expect(shown.base).toBe(THEN);
    expect(shown.after).toBe(chapter(B));
    expect(shown.cut).toBe(A);
    expect(shown.moved).toBe(false);
    expect(shown.place).toEqual({ page: "write", chapterId: "c3", beatId: null });
  });

  it("A → B 采纳了、书后来又改成 C：画的是 A → B，不是 C；落在那一截上、说「后来改过」", () => {
    const shown = drawn(liveThenTargetOf(adopted(), work({ chapters: { c3: chapter(C) } })));
    expect(shown.cut).toBe(A);
    expect(shown.after).toBe(chapter(B));
    expect(shown.base).not.toContain(C);
    expect(shown.after).not.toContain(C);
    expect(shown.moved).toBe(true);
  });

  it("那一段后来整段删了：当时那一段摆在当时的段号上（第 2 段），今天的字一个不少，说「后来改过」", () => {
    const today = [P1, P3, "又添了一段。"].join("\n");
    const shown = drawn(liveThenTargetOf(adopted(), work({ chapters: { c3: today } })));
    expect(shown.base).toBe([P1, P2(A), P3, "又添了一段。"].join("\n"));
    expect(shown.after).toBe([P1, P2(B), P3, "又添了一段。"].join("\n"));
    expect(shown.moved).toBe(true);
  });

  it("今天这一章段数不够：落章末", () => {
    const shown = drawn(liveThenTargetOf(adopted(), work({ chapters: { c3: P1 } })));
    expect(shown.base).toBe([P1, P2(A)].join("\n"));
    expect(shown.after).toBe([P1, P2(B)].join("\n"));
    expect(shown.moved).toBe(true);
  });

  it("已放弃的：书没被它动过，照它当初提的画（底是今天这一章，A → B）", () => {
    const rejected = item({
      id: "r",
      kind: "text.replace",
      target: { chapter_id: "c3", anchor: A },
      payload: { text: B },
      base: { exists: true, chapter_id: "c3", text: THEN },
      status: "rejected",
    });
    const shown = drawn(liveThenTargetOf(rejected, work({ chapters: { c3: THEN } })));
    expect(shown.base).toBe(THEN);
    expect(shown.after).toBe(chapter(B));
    expect(shown.moved).toBe(false);
  });

  it("那一章整个没了：画不出来（↗ 不画）", () => {
    expect(liveThenTargetOf(adopted(), work({ chapters: {} }))).toBeNull();
  });
});

describe("整格字换一份（卡面描述）", () => {
  const description = (status: ChangeItemView["status"], application?: ChangeItemView["application"]) =>
    item({
      id: "d",
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description: "管名册的人。" },
      base: { exists: true, kind: "concept", id: "k1", description: "守门的人。" },
      status,
      ...(application === undefined ? {} : { application }),
    });
  const record = { kind: "card", cardKind: "concept", cardId: "k1", at: null, hadOwnVersion: false, before: "守门的人。", after: "管名册的人。" };

  it("已采纳、那张卡后来又改过：照记录画当时的前 → 后，落在那张卡上", () => {
    const then = liveThenTargetOf(
      description("adopted", record),
      work({ cardExistence: () => ({}) as never, cardTextAt: () => "后来又改成这样。" }),
    );
    expect(then?.target.paint).toEqual({ of: "value", subject: "k1", before: "守门的人。", after: "管名册的人。" });
    expect(then?.target.place).toMatchObject({ page: "world", worldPane: "setting", settingView: "concept", conceptId: "k1" });
    expect(then?.chapterText).toBeNull();
  });

  it("那张卡没了：画不出来", () => {
    expect(liveThenTargetOf(description("adopted", record), work())).toBeNull();
  });
});

describe("章纲（已采纳，照记录）", () => {
  const outline = item({
    id: "o",
    kind: "chapter.outline",
    target: { chapter_id: "c1" },
    payload: { outline: "沈砚第一次值夜。" },
    base: { exists: true, chapter_id: "c1", outline: "" },
    status: "adopted",
    application: { kind: "chapterOutline", chapterId: "c1", before: "", after: "沈砚第一次值夜。" },
  });

  it("那一章后来又改过章纲：照记录画当时的前 → 后，落在大纲那一格、开那一篇", () => {
    const then = liveThenTargetOf(outline, work({ chapter: () => ({}) as never }));
    expect(then?.target.paint).toEqual({ of: "value", subject: "c1", before: "", after: "沈砚第一次值夜。" });
    expect(then?.target.place).toEqual({ page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c1" } });
  });

  it("那一章没了：画不出来", () => {
    expect(liveThenTargetOf(outline, work())).toBeNull();
  });
});

describe("别的类", () => {
  const title = (status: ChangeItemView["status"]) =>
    item({ id: "t", kind: "work.title", target: {}, payload: { title: "青绫夜巡" }, base: { exists: true, title: "青绫记" }, status });

  it("没采纳的：作品没被它动过，照今天的书判就是它当初那一版，落点同待处理", () => {
    const then = liveThenTargetOf(title("rejected"), work({ workTitle: "青绫记" }));
    expect(then?.target.place).toEqual({ page: "title" });
    expect(then?.moved).toBe(false);
  });

  it("已采纳的结构那几族画不出当时的样子：`null`", () => {
    expect(liveThenTargetOf(title("adopted"), work({ workTitle: "青绫夜巡" }))).toBeNull();
  });

  it("待处理的不走这里", () => {
    expect(liveThenTargetOf(title("pending"), work({ workTitle: "青绫记" }))).toBeNull();
  });
});
