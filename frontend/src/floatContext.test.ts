import { describe, expect, it } from "vitest";
import type { CardRef } from "./cardRef";
import { cardsBook } from "./cardTemplates.testkit";
import { assembleContextList, buildContextList, numberedText, renderContextList, type ContextEntry, type ContextList } from "./contextList";
import { floatContextAdditions } from "./floatContext";
import {
  activateTab,
  addTab,
  createWindow,
  EMPTY_FLOAT_LAYOUT,
  focusWindow,
  minimizeWindow,
  openCardInTab,
  type FloatLayout,
} from "./floatLayout";
import { applyContextOverrides, manualChangeCount } from "./session";
import type { ContextAddition, ContextOverride, Work } from "./types";

/**
 * 浮窗里开着的卡进协作上下文（F5，设计 `docs/float-cards-design.md` §7、§12）——纯函数那一层：
 *
 * 1. **来源**（`floatContextAdditions`）：哪几个窗口、哪一页算数。
 * 2. **合进清单**（`applyContextOverrides` 的第三个来源）：一样东西一行、默认勾上、不算手动改动、不跟着「重置」走。
 * 3. **送什么**（`renderContextList`）：每张卡「最核心的正文」的**全文**（作者 09-29：「发给AI的是正文」）。
 *
 * 屏幕上那一层（小签、没有 ×、取消勾选、重置、提醒）在 `variants/float-context.test.tsx`；「屏幕上勾着的浮窗行一字不差在送出去
 * 的字里」在 `agent/margin-panel.test.tsx`；真浏览器那一遍在 `e2e/float-context.spec.ts`。
 */

const VIEW = { width: 1600, height: 1000 };

/** 窗口 / 标签页的 id 按建的先后递增（真的是 ULID，同样按时间递增）。 */
function counter(): () => string {
  let n = 0;
  return () => `id${String((n += 1)).padStart(3, "0")}`;
}

type Tab = CardRef | null;

/** 建一个窗口，依次开这几页（`null` = 空白页）；当前页是第 `active` 页（默认最后一页）。 */
function withWindow(
  layout: FloatLayout,
  ids: () => string,
  tabs: readonly Tab[],
  options: { active?: number; minimized?: boolean } = {},
): { layout: FloatLayout; windowId: string } {
  const made = createWindow(layout, VIEW, ids);
  let next = made.layout;
  const win = () => next.windows.find((one) => one.id === made.windowId)!;
  tabs.forEach((card, index) => {
    if (index > 0) next = addTab(next, made.windowId, ids);
    next = openCardInTab(next, made.windowId, win().tabs[index].id, card, card === null ? "新标签页" : `${card.kind}:${card.id}`);
  });
  next = activateTab(next, made.windowId, win().tabs[options.active ?? tabs.length - 1].id);
  if (options.minimized === true) next = minimizeWindow(next, made.windowId);
  return { layout: next, windowId: made.windowId };
}

const ref = (kind: CardRef["kind"], id: string): CardRef => ({ kind, id });

describe("来源：哪几个窗口、哪一页算数", () => {
  it("开着的窗口和最小化的窗口**都算**", () => {
    const ids = counter();
    const one = withWindow(EMPTY_FLOAT_LAYOUT, ids, [ref("concept", "k1")]);
    const two = withWindow(one.layout, ids, [ref("chapter", "c1")], { minimized: true });
    expect(two.layout.windows.find((win) => win.id === two.windowId)!.minimized).toBe(true);
    expect(floatContextAdditions(two.layout, cardsBook)).toEqual([
      { id: "card:k1", section: "setting" },
      { id: "text:c1", section: "text" },
    ]);
  });

  it("同一个窗口里只算**当前那一页**：没在显示的标签页不算", () => {
    const ids = counter();
    const { layout } = withWindow(EMPTY_FLOAT_LAYOUT, ids, [ref("material", "m1"), ref("planNode", "n3"), ref("chapter", "c2")], {
      active: 1,
    });
    expect(floatContextAdditions(layout, cardsBook)).toEqual([{ id: "plan:n3", section: "plan" }]);
  });

  it("空白页、写作守则、已经被删掉的卡都不出条目；两个窗口开着同一张卡是一条", () => {
    const ids = counter();
    let layout = withWindow(EMPTY_FLOAT_LAYOUT, ids, [null]).layout;
    layout = withWindow(layout, ids, [ref("writingRule", "r1")]).layout;
    layout = withWindow(layout, ids, [ref("material", "m-gone")]).layout;
    layout = withWindow(layout, ids, [ref("volume", "v1")]).layout;
    layout = withWindow(layout, ids, [ref("volume", "v1")], { minimized: true }).layout;
    expect(floatContextAdditions(layout, cardsBook)).toEqual([{ id: "plan:outline:volume:v1", section: "plan" }]);
  });

  it("先后按窗口**建的**先后，不按上下层：点一下前面那个窗口（提到最上面），清单不跟着跳", () => {
    const ids = counter();
    const first = withWindow(EMPTY_FLOAT_LAYOUT, ids, [ref("timeNode", "t3")]);
    const second = withWindow(first.layout, ids, [ref("line", "l1")]);
    const raised = focusWindow(second.layout, first.windowId);
    expect(raised.windows.at(-1)!.id).toBe(first.windowId);
    expect(floatContextAdditions(raised, cardsBook).map((one) => one.id)).toEqual(["time:t3", "line:l1"]);
  });

  it("十二类各进哪一条（模板的 `context`）：id 和段", () => {
    const cases: [CardRef, ContextAddition | null][] = [
      [ref("chapter", "c3"), { id: "text:c3", section: "text" }],
      [ref("chapterOutline", "c1"), { id: "plan:outline:chapter:c1", section: "plan" }],
      [ref("volume", "v1"), { id: "plan:outline:volume:v1", section: "plan" }],
      [ref("beat", "b5"), { id: "beat:c3:b5", section: "text" }],
      [ref("line", "l2"), { id: "line:l2", section: "plan" }],
      [ref("planNode", "n4"), { id: "plan:n4", section: "plan" }],
      [ref("timeNode", "t3"), { id: "time:t3", section: "plan" }],
      [ref("concept", "k3"), { id: "card:k3", section: "setting" }],
      [ref("relation", "rel1"), { id: "card:rel1", section: "setting" }],
      [ref("material", "m2"), { id: "material:m2", section: "material" }],
      [ref("writingRule", "r1"), null],
      // 笔记：落在它自己那一段「笔记」（作者 09-30；~~N2 时放在「参考资料」那一段~~）。
      [ref("note", "nt1"), { id: "note:nt1", section: "note" }],
    ];
    for (const [card, expected] of cases) {
      const { layout } = withWindow(EMPTY_FLOAT_LAYOUT, counter(), [card]);
      expect(floatContextAdditions(layout, cardsBook), `${card.kind}:${card.id}`).toEqual(expected === null ? [] : [expected]);
    }
  });
});

/*
  第 1、2 章各六段、每段一句认得出的话；第 3 章是当前章。字数预算给到 1：第 2 章是「前一章的结尾，超预算也带上」（勾着，只带结尾
  三段），第 1 章是「超出字数预算」（**没勾**，也只有结尾三段）——正好是「预算外那一章」和「只送了结尾」两种。
*/
const para = (chapter: string, index: number) => `${chapter}第${index}段，只在这一段里出现的一句话。`;
const sixParagraphs = (chapter: string) => [1, 2, 3, 4, 5, 6].map((index) => para(chapter, index)).join("\n");

const longBook: Work = {
  ...cardsBook,
  chapters: cardsBook.chapters.map((chapter) =>
    chapter.id === "c1" ? { ...chapter, text: sixParagraphs("入司"), beats: [] } : chapter.id === "c2" ? { ...chapter, text: sixParagraphs("名册"), beats: [] } : chapter,
  ),
  notes: [{ id: "note1", body: "第二卷开头\n青绫纸要早一点露面。\n程录事的口头禅：规矩就是规矩。", createdAt: "2026-09-29T00:00:00Z", updatedAt: "2026-09-29T00:00:00Z", folderId: null }],
};

const NOW = "t3";

function listFor(
  work: Work,
  floats: readonly ContextAddition[],
  more: { overrides?: Record<string, ContextOverride>; additions?: readonly ContextAddition[] } = {},
): ContextList {
  // 底子照产品那样拼（`assembleContextList`：合同外的「笔记」那一段也在），笔记才有段可落。简报那几块这里用不着，不给。
  const base = assembleContextList(
    buildContextList(work, { at: { chapterId: "c3", beatId: null } }, NOW, { tailParagraphs: 3, wordBudget: 1 }),
    [],
  );
  return applyContextOverrides(base, work, NOW, more.overrides ?? {}, more.additions ?? [], floats);
}

function rowsWithId(list: ContextList, id: string): ContextEntry[] {
  return list.sections.flatMap((section) => section.entries.filter((entry) => entry.id === id));
}

function row(list: ContextList, id: string): ContextEntry {
  const rows = rowsWithId(list, id);
  if (rows.length !== 1) throw new Error(`「${id}」在清单上有 ${rows.length} 行`);
  return rows[0];
}

const text = (id: string): ContextAddition => ({ id: `text:${id}`, section: "text" });

describe("合进清单：一样东西一行、默认勾上、不算手动改动、不跟着重置走", () => {
  it("地基：不开浮窗时，第 1 章在清单上但没勾、只有结尾三段；第 2 章勾着、也只有结尾三段", () => {
    const list = listFor(longBook, []);
    expect(row(list, "text:c1")).toMatchObject({ included: false, reason: "超出字数预算" });
    expect(row(list, "text:c2").included).toBe(true);
    for (const id of ["c1", "c2"]) {
      const detail = row(list, `text:${id}`).detail;
      if (detail.kind !== "chapter") throw new Error("不是章");
      expect(detail.text).not.toContain("第1段");
    }
    expect(renderContextList(list)).not.toContain(para("入司", 6));
  });

  it("浮窗开着预算外那一章：**不多一行**，那一行打上「浮窗」、**默认勾上**、换成**全文**", () => {
    const list = listFor(longBook, [text("c1")]);
    const entry = row(list, "text:c1");
    expect(entry).toMatchObject({ float: true, included: true, pinned: false, badge: expect.stringMatching(/^\d+ 字$/) });
    const sent = renderContextList(list);
    for (const index of [1, 2, 3, 4, 5, 6]) expect(sent).toContain(para("入司", index));
  });

  it("浮窗开着自动只带了结尾几段的那一章（勾着的）：同一行换成全文", () => {
    const sent = renderContextList(listFor(longBook, [text("c2")]));
    for (const index of [1, 2, 3, 4, 5, 6]) expect(sent).toContain(para("名册", index));
  });

  it("浮窗开着当前章：还是自动那一行（「当前章」照旧），打上「浮窗」", () => {
    const list = listFor(longBook, [text("c3")]);
    expect(row(list, "text:c3")).toMatchObject({ float: true, title: "第3章 青绫纸（当前章）", reason: "当前章" });
  });

  it("两边都没有的：浮窗自己建一行，**没有 📌**，排在手动加的后面", () => {
    // 「隶属」（rel2）是自动那一半排不进前五的那一张（地基：不开浮窗时它不在清单上）。
    expect(rowsWithId(listFor(longBook, []), "card:rel2")).toEqual([]);
    const list = listFor(longBook, [{ id: "card:rel2", section: "setting" }], {
      additions: [{ id: "card:k2", section: "setting" }],
    });
    const setting = list.sections.find((section) => section.id === "setting")!;
    expect(setting.entries.slice(-2).map((entry) => [entry.id, entry.pinned, entry.float === true])).toEqual([
      ["card:k2", true, false],
      ["card:rel2", false, true],
    ]);
    expect(row(list, "card:rel2")).toMatchObject({ included: true, reason: "浮窗里开着" });
  });

  it("手动加过的那一条，浮窗又开着：**一行**，📌 和「浮窗」都有", () => {
    const list = listFor(longBook, [{ id: "material:m2", section: "material" }], {
      additions: [{ id: "material:m2", section: "material" }],
    });
    expect(row(list, "material:m2")).toMatchObject({ pinned: true, float: true });
  });

  it("每一种都只一行：自动的、手动的、浮窗的撞在同一个 id 上", () => {
    const floats: ContextAddition[] = [
      text("c3"),
      text("c1"),
      { id: "plan:n3", section: "plan" },
      { id: "card:k1", section: "setting" },
      { id: "material:m1", section: "material" },
      { id: "plan:outline:chapter:c3", section: "plan" },
    ];
    const list = listFor(longBook, floats, { additions: [{ id: "card:k1", section: "setting" }, text("c1")] });
    for (const { id } of floats) expect(rowsWithId(list, id), id).toHaveLength(1);
  });

  it("浮窗行**不算**「已手动改动」；作者取消勾选了才算一处（同自动那几行）", () => {
    const floats: ContextAddition[] = [text("c1"), { id: "card:rel2", section: "setting" }];
    const untouched = listFor(longBook, floats);
    expect(manualChangeCount(untouched, {}, [])).toBe(0);

    const overrides = { "card:rel2": { included: false } };
    const unticked = listFor(longBook, floats, { overrides });
    expect(row(unticked, "card:rel2")).toMatchObject({ included: false, float: true });
    expect(manualChangeCount(unticked, overrides, [])).toBe(1);
    expect(renderContextList(unticked)).not.toContain("rel2 · ");
  });

  it("「重置」只清那两本账：账清空之后浮窗那几行照旧在、照旧勾着", () => {
    const floats: ContextAddition[] = [{ id: "time:t3", section: "plan" }, text("c1")];
    const before = listFor(longBook, floats, {
      overrides: { "time:t3": { included: false } },
      additions: [{ id: "material:m1", section: "material" }],
    });
    expect(row(before, "time:t3").included).toBe(false);
    const reset = listFor(longBook, floats);
    expect(row(reset, "time:t3")).toMatchObject({ included: true, float: true });
    expect(row(reset, "text:c1")).toMatchObject({ included: true, float: true });
  });

  it("「关联正文」抬头的字数把浮窗开着的节拍也算进去", () => {
    const without = listFor(longBook, []);
    const withBeat = listFor(longBook, [{ id: "beat:c3:b5", section: "text" }]);
    const words = (list: ContextList) => Number(/约 (\d+) 字/.exec(list.sections.find((one) => one.id === "text")!.hint)![1]);
    const beat = row(withBeat, "beat:c3:b5").detail;
    if (beat.kind !== "beat") throw new Error("不是节拍");
    expect(beat.words).toBeGreaterThan(0);
    expect(words(withBeat)).toBe(words(without) + beat.words);
  });
});

describe("送什么：每张卡「最核心的正文」的全文", () => {
  function sentWith(work: Work, floats: readonly ContextAddition[]): string {
    return renderContextList(listFor(work, floats));
  }

  const c3 = longBook.chapters.find((chapter) => chapter.id === "c3")!;
  const b5 = c3.beats.find((beat) => beat.id === "b5")!;

  it("章：整章正文，草稿优先（清单拿到的 `work` 已经拼进草稿——这里直接给一份拼好的）", () => {
    const drafted: Work = {
      ...longBook,
      chapters: longBook.chapters.map((chapter) =>
        chapter.id === "c1" ? { ...chapter, text: `${chapter.text}\n草稿里刚补的一段，存下的正文里没有。` } : chapter,
      ),
    };
    const sent = sentWith(drafted, [text("c1")]);
    expect(sent).toContain("草稿里刚补的一段，存下的正文里没有。");
    expect(sent).toContain(para("入司", 1));
  });

  it("自动那一半不带的一章（在当前章后面）：浮窗自己建的那一行送整章，不是开头", () => {
    const later: Work = {
      ...longBook,
      chapters: longBook.chapters.map((chapter) => (chapter.id === "c4" ? { ...chapter, text: sixParagraphs("南市") } : chapter)),
    };
    // 地基：不开浮窗时第 4 章不在清单上——这一条走的是浮窗自己建行那一支，不是「自动那一行换成全文」。
    expect(rowsWithId(listFor(later, []), "text:c4")).toEqual([]);
    const list = listFor(later, [text("c4")]);
    expect(row(list, "text:c4")).toMatchObject({ float: true, pinned: false, included: true });
    // 每段行首带它的段号（单子 order-be-paragraph-markers）：整章从 [1] 起。
    expect(renderContextList(list)).toContain(`c4 · 第4章 南市\n${numberedText(sixParagraphs("南市"), 1)}`);
  });

  it("节拍：所在章这一拍那一截的**全文**（不是开头一句），带章和拍两个 id", () => {
    const excerpt = c3.text.slice(b5.range!.start, b5.range!.end);
    const sent = sentWith(longBook, [{ id: "beat:c3:b5", section: "text" }]);
    // 连着抬头一起比：这一拍在当前章里，整章正文本来就在送出去的字里，光问「有这一截」问不出节拍那一块送了多少。
    expect(sent).toContain(`章 c3 · 节拍 b5\n第3章 青绫纸 · 未拆的信\n${excerpt}\n`);
  });

  it("章纲、卷纲、计划节点：各自整段", () => {
    const volume = longBook.volumes.find((one) => one.id === "v1")!;
    const node = longBook.nodes.find((one) => one.id === "n4")!;
    const c1 = longBook.chapters.find((one) => one.id === "c1")!;
    const sent = sentWith(longBook, [
      { id: "plan:outline:chapter:c1", section: "plan" },
      { id: "plan:outline:volume:v1", section: "plan" },
      { id: "plan:n4", section: "plan" },
    ]);
    expect(sent).toContain(c1.outline);
    expect(sent).toContain(volume.outline);
    expect(sent).toContain(`n4 · 主线 · 2.1 南市放火\n${node.body}`);
  });

  it("设定卡、关系卡：取「此刻」那一版描述（同手动加），不是初始那一版", () => {
    // 「隶属」（rel2）自动那一半排不进来，浮窗开着它走的是浮窗自己建的那一行。给它一份「此刻」（t2 起）的描述，和初始不一样。
    const book: Work = {
      ...longBook,
      relations: longBook.relations.map((relation) =>
        relation.id === "rel2"
          ? { ...relation, description: "初始：刚入司，归巡夜司管。", snapshots: { t2: "此刻：已被停职，名义上仍隶属巡夜司。" } }
          : relation,
      ),
    };
    const sent = sentWith(book, [{ id: "card:rel2", section: "setting" }]);
    expect(sent).toContain("此刻：已被停职，名义上仍隶属巡夜司。");
    expect(sent).not.toContain("初始：刚入司，归巡夜司管。");
  });

  it("参考资料、笔记：整段正文；笔记在它自己那一段【笔记】里（排在【参考资料】后面），标题不再缀「笔记 · 」", () => {
    const material = longBook.materials.find((one) => one.id === "m2")!;
    const sent = sentWith(longBook, [
      { id: "material:m2", section: "material" },
      { id: "note:note1", section: "note" },
    ]);
    expect(sent).toContain(`m2 · ${material.title} —— ${material.body}`);
    // ~~`note1 · 笔记 · 第二卷开头`~~：有了自己那一段，「笔记 · 」前缀就是重复（`buildNoteEntry`）。
    expect(sent).toContain(`note1 · 第二卷开头\n${longBook.notes[0].body}`);
    const notes = sent.slice(sent.indexOf("【笔记】"));
    expect(sent.indexOf("【笔记】")).toBeGreaterThan(sent.indexOf("【参考资料】"));
    expect(notes).toContain(longBook.notes[0].body);
    const materials = sent.slice(sent.indexOf("【参考资料】"), sent.indexOf("【笔记】"));
    expect(materials).not.toContain("第二卷开头");
  });

  it("故事线：线名 + 这条线上各节点的标题（按树的先后，各带 id），不带节点正文", () => {
    const sent = sentWith(longBook, [{ id: "line:l1", section: "plan" }]);
    expect(sent).toContain(
      [
        "l1 · 故事线 · 主线",
        "n1 · 1 沈砚入巡夜司",
        "n2 · 1.1 名册第三十七行",
        "n7 · 1.1.1 墨点是谁点的",
        "n3 · 2 青绫私信",
        "n4 · 2.1 南市放火",
        "n6 · 3 当众揭穿",
      ].join("\n"),
    );
    const n2 = longBook.nodes.find((one) => one.id === "n2")!;
    expect(sent).not.toContain(n2.body);
  });

  it("时间点：名 + 说明 + 「这一刻」有哪几章、哪几个计划节点、谁登场 / 退场 / 描述有更新", () => {
    const t3 = longBook.timeNodes.find((one) => one.id === "t3")!;
    const sent = sentWith(longBook, [{ id: "time:t3", section: "plan" }]);
    expect(sent).toContain(`t3 · 时间点 · 青绫抵司\n${t3.description}\n`);
    expect(sent).toContain("这一刻的章：第3章 青绫纸");
    expect(sent).toContain("这一刻的计划节点：主线 · 2 青绫私信");
    expect(sent).toContain("在这一刻登场：程录事、沈砚对程录事（怀疑）");
    expect(sent).toContain("描述在这一刻有更新：沈砚、青绫纸");

    const t5 = renderContextList(listFor(longBook, [{ id: "time:t5", section: "plan" }]));
    expect(t5).toContain("在这一刻退场：程录事、沈砚对程录事（怀疑）");
    // 文件夹：底下有哪几个时间点。
    const folder = renderContextList(listFor(longBook, [{ id: "time:sf3", section: "plan" }]));
    expect(folder).toContain("sf3 · 时间段 · 青绫案发");
    expect(folder).toContain("这一段里的时间点：青绫抵司、南市火后、结案前夜");
  });
});
