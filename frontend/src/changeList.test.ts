import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { manuscriptCharacterCount } from "./manuscript";
import { beatStructureNow, chapterStructureNow, type ManuscriptNow } from "./manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  SA_TEXT,
  SB_TEXT,
  splitBook,
} from "./structureSplit.testkit";
import { FIELD_TEMPLATE_PRESETS, mintPreset } from "./fieldTemplates";
import type { CardCategory, FieldDef, FieldValue, Work } from "./types";
import { fieldLiveKey } from "./variants/CardFieldValues";
import {
  applyAtOccurrence,
  assess,
  cardFieldKey,
  CUSTOM_TEMPLATE,
  templateTitle,
  proposalsInCardOrder,
  beatAddShownAfter,
  BEAT_MOVE_PINNED,
  beatMoveNote,
  changeKinds,
  foldChanges,
  mergeChange,
  proposedText,
  cardTitle,
  BADGED_KINDS,
  failedProposals,
  kindBadges,
  NAMED_KINDS,
  settledShow,
  STRUCTURE_ROWS,
  structureWindow,
  type StructureLine,
  transform,
  withProposedText,
  withPendingNames,
  existenceEnds,
  // E 单（删概念卡、改名 / 别名 / 两端 / 方向）。
  CASCADE_MOVED,
  CASCADE_RELATIONS,
  CASCADE_WAS,
  categoryNameOf,
  conceptRemoveFace,
  kindName,
  MENTIONS_LEFT,
  shapeOf,
  FAMILY_WORD,
  LINE_HAS_NODES,
  PLAN_MOVE_INTO_OWN_SUBTREE,
  VOLUME_HAS_CHAPTERS,
  type BeatNow,
  type ChapterNow,
  type MaterialNow,
  type PlanNodeNow,
  type RelationNow,
  type StoryLineNow,
  type TimePointNow,
  type VolumeNow,
  type WorkText,
} from "./changeList";
// 合同正文，不是 fixture：仓库根的 `contracts/` 下那一份，后端读的是同一个文件。
// `?raw` 而非 JSON import——tsconfig 没开 resolveJsonModule，而 vite/client 已经把
// `*?raw` 声明成 string，不必为了读一份用例表去动编译配置（`model.test.ts` 同法）。
import transformRaw from "../../contracts/change-transform-cases.json?raw";
// 结构族那一张：`merge(kind, target, payload, before)` 的唯一规格，后端读同一份。
import structuralRaw from "../../contracts/structural-change-cases.json?raw";
// 采纳记录那一张：每个驼峰 kind 的键集合 + 它对应的点号 kind。后端一条测试钉着它
// 等于 `change_set.py` 的 `APPLICATION_FIELDS`，所以这一端一个名字都不抄。
import applicationsRaw from "../../contracts/change-applications.json?raw";
// 设定卡的分类那五类（D，作者 10-14）的夹具：判定、撤回、live 几份测试共用一份。
import {
  addCategoryItem,
  categoryWork,
  fieldsCategoryItem,
  moveCategoryItem,
  removeCategoryItem,
  renameCategoryItem,
} from "./cardCategoryChanges.testkit";

type ApplicationContract = {
  why: string;
  /** `legacyFields`：换过形状的那一类迁移之前的键集合（`planNodeMove` 的老形状，后端 `LEGACY_APPLICATION_FIELDS`）。 */
  kinds: Record<string, { fields: string[]; legacyFields?: string[]; proposalKind: string | null }>;
};

const applicationContract = JSON.parse(applicationsRaw) as ApplicationContract;

/**
 * 判定层的测试。这一层是纯函数，所以这里喂的全是字面量——不造 `Work`、不挂组件、
 * 不 mock fetch。判定错了要在这里红，不是在面板里绕一圈才红。
 */

/** 一条 `ChangeItemView`，只有被测的那几个字段值得写出来。 */
function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "锚点在这里" },
    payload: { text: "换成这一句" },
    rationale: "因为",
    base: { exists: true, chapter_id: "c1", text: "" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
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
    // 稿子那一族的四张。缺省回 `undefined`（= 查不到），理由与 `cardsAt` 一字不差：
    // 一个「安全」的兜底值会让「这一章还在不在」永远成立，`missing` 那一支就再也测不出来了。
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    // 拆 / 合那几类现算结构用的整份书稿。缺省是空的：一章都没有，现算出来就是 `null`（= 对不上）。
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    ...overrides,
  };
}

/**
 * 卡片文本按 `${kind}:${id}@${at ?? ""}` 喂：`@` 后面空着的是初始那份。
 *
 * 缺省回 `undefined`（= 这张卡查不到），**不给兜底串**：一个「安全」的默认值会让
 * 「这张卡在不在」这件事永远成立，`missing` 那一支就再也测不出来了。
 */
function cardsAt(table: Record<string, string>): WorkText["cardTextAt"] {
  return (kind, id, at) => table[`${kind}:${id}@${at ?? ""}`];
}

describe("判定 · 不许整章比对", () => {
  it("calls it 一致 when another paragraph changed but the anchor's own did not", () => {
    // 判据 1。作者在同一章**别处**改了字，锚点所在那一段一字未动。
    // 整章字符串已经不同了——拿整章相等性判断就会对着一次毫不相干的编辑喊冲突。
    const was = "第一段。\n第二段有锚点在这里，收尾。\n第三段。";
    const now = "第一段，作者又添了半句。\n第二段有锚点在这里，收尾。\n第三段。";

    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: was } }),
      work({ chapters: { c1: now } }),
    );

    expect(verdict.outcome).toBe("ready");
  });

  it("hands back the whole chapter with only that one occurrence replaced", () => {
    const was = "第一段。\n第二段有锚点在这里，收尾。";
    const now = "第一段，改过。\n第二段有锚点在这里，收尾。";

    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: was } }),
      work({ chapters: { c1: now } }),
    );

    expect(verdict).toMatchObject({
      outcome: "ready",
      apply: {
        to: "chapter",
        chapterId: "c1",
        text: "第一段，改过。\n第二段有换成这一句，收尾。",
      },
    });
  });

  it("shows only the anchor's own paragraph, never the whole chapter", () => {
    // `ready` 从来不是对整章的担保，给作者看的那一块也只到这一段为止。
    const was = "第一段。\n第二段有锚点在这里，收尾。\n第三段。";
    const now = "第一段，改过。\n第二段有锚点在这里，收尾。\n第三段。";

    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: was } }),
      work({ chapters: { c1: now } }),
    );

    expect(verdict).toMatchObject({
      outcome: "ready",
      detail: {
        of: "text",
        current: "第二段有锚点在这里，收尾。",
        proposed: "第二段有换成这一句，收尾。",
      },
    });
  });
});

describe("判定 · 段落规则真的会咬", () => {
  it("calls it 已变 when the anchor survived but its own paragraph was rewritten", () => {
    // 判据 13。守的是判据 1 的反方向：判据 1 管过度触发，这条管触发不足。
    // 锚点一字未动，所以按命中数它是「找得到、且唯一」——(A) 那种「命中 1 处即 ready」
    // 会把 new_text splice 进一个 agent 从没见过的语境里。
    const was = "第一段。\n第二段有锚点在这里，收尾。\n第三段。";
    const now = "第一段。\n第二段改写过了，锚点在这里，另换一个收尾。\n第三段。";

    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: was } }),
      work({ chapters: { c1: now } }),
    );

    expect(verdict).toMatchObject({
      outcome: "drifted",
      // 并排 diff 要有两边；`apply` 还得在，§4.3 的「覆盖应用」那条路要靠它。
      detail: {
        of: "text",
        current: "第二段改写过了，锚点在这里，另换一个收尾。",
        proposed: "第二段改写过了，换成这一句，另换一个收尾。",
      },
      apply: { to: "chapter", chapterId: "c1" },
    });
  });

  it("stays 已变 when the anchor is not unique inside base.text", () => {
    // 五行表最后半行。base 里锚点出现两次，段落信号算不出来——即使当前这一段
    // 跟 base 的某一段一模一样，也不许倒向 ready。拿「base 里第一处命中」凑一个
    // 答案出来就会在这里绿。
    const was = "第二段有锚点在这里，收尾。\n第五段也有锚点在这里。";
    const now = "第二段有锚点在这里，收尾。";

    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: was } }),
      work({ chapters: { c1: now } }),
    );

    expect(verdict.outcome).toBe("drifted");
  });
});

describe("判定 · 找不到就说找不到", () => {
  it("calls it 找不到 when the anchor is gone, and still hands back the proposed wording", () => {
    // 判据 2。锚点整段被作者删了。判定只说「找不到」，提议内容照给——
    // 作者可以自己挑地方放，判定层不替他挑。
    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: "从前有锚点在这里。" } }),
      work({ chapters: { c1: "作者把那一句整段删了。" } }),
    );

    expect(verdict).toEqual({
      outcome: "missing",
      detail: { of: "text", proposed: "换成这一句" },
    });
  });

  it("offers no landing spot even when a near-miss is sitting right there", () => {
    // 判据 9（不自动择近）。正文里留着一段**很像**的：只差一个字。
    // 「找最相近的一处」加回去，落点就成了猜出来的，new_text 会写进一个
    // 谁都没确认过的位置——那是错地方，不是多问一句。
    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: "第一段。\n第二段有锚点在这里，收尾。" } }),
      work({ chapters: { c1: "第一段。\n第二段有锚点在那里，收尾。" } }),
    );

    expect(verdict.outcome).toBe("missing");
    // 没有 apply 就没有落点。择近的实现要么把 outcome 抬成 drifted、要么在这里
    // 挂一个 apply 上来，两条路都在这一行断掉。
    expect("apply" in verdict).toBe(false);
  });

  it("calls it 找不到 when the chapter did not exist at proposal time", () => {
    // 五行表第一行。`base.exists === false` 说明提议那一刻这一章就不在，
    // 现在正文里凑巧有同名章、也凑巧有这个锚点，也不作数。
    const verdict = assess(
      item({ base: { exists: false, chapter_id: "c1" } }),
      work({ chapters: { c1: "第二段有锚点在这里，收尾。" } }),
    );

    expect(verdict.outcome).toBe("missing");
  });
});

describe("判定 · 不止一处就不猜", () => {
  const twice = "第一段有锚点在这里，收尾。\n第二段又有锚点在这里，也收尾。";

  it("calls it 不止一处 and lists every hit instead of taking the first", () => {
    // 判据 3。「取第一处」是最省事也最危险的写法：两处一模一样，
    // 判定层没有任何依据说作者指的是前一处。
    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: twice } }),
      work({ chapters: { c1: twice } }),
    );

    expect(verdict.outcome).toBe("ambiguous");
    if (verdict.outcome !== "ambiguous") return;
    expect(verdict.occurrences).toHaveLength(2);
  });

  it("gives each hit enough context to tell them apart", () => {
    // 列位置不是列两个数字——作者要能一眼看出哪一处是他要的那一处。
    const verdict = assess(
      item({ base: { exists: true, chapter_id: "c1", text: twice } }),
      work({ chapters: { c1: twice } }),
    );

    if (verdict.outcome !== "ambiguous") throw new Error("前一条已经守了这个");
    const [first, second] = verdict.occurrences;
    expect(first.start).toBe(twice.indexOf("锚点在这里"));
    expect(second.start).toBe(twice.lastIndexOf("锚点在这里"));
    expect(first.before).toContain("第一段有");
    expect(second.before).toContain("第二段又有");
    expect(first.before).not.toBe(second.before);
  });

  it("applies at the hit the author picked, not at the first one", () => {
    // 「不猜」的另一半：作者挑了第二处，就得落在第二处。
    const picked = applyAtOccurrence(
      item({ base: { exists: true, chapter_id: "c1", text: twice } }),
      work({ chapters: { c1: twice } }),
      1,
    );

    expect(picked).toEqual({
      to: "chapter",
      chapterId: "c1",
      text: "第一段有锚点在这里，收尾。\n第二段又有换成这一句，也收尾。",
      // 改在哪儿：第二处那五个字（EXP-BATCH17「单 36 补」：节拍范围照它挪）。
      edits: [{ start: 19, end: 24, text: "换成这一句" }],
    });
  });
});

describe("判定 · 另外三种 kind 的「已变」", () => {
  // 判据 4 的判定层那半。`text.replace` 那一路判据 13 已经守了；这里守其余三种。
  // 它们没有锚，比的就是 base 里那一个字段的整体——不会误伤，改过就是改过。

  const insert = {
    kind: "text.insert",
    target: { chapter_id: "c1", anchor: "" },
    payload: { text: "追加这一句。" },
  } as const;

  it("appends at the chapter's end when the chapter is untouched", () => {
    // 顺带守住分流：insert 的锚是空串，掉进计数分支会被判成「认不出」或「不止一处」。
    const verdict = assess(
      item({ ...insert, base: { exists: true, chapter_id: "c1", text: "原本的一章。" } }),
      work({ chapters: { c1: "原本的一章。" } }),
    );

    expect(verdict).toEqual({
      outcome: "ready",
      detail: {
        of: "text",
        current: "原本的一章。",
        proposed: "原本的一章。追加这一句。",
      },
      apply: { to: "chapter", chapterId: "c1", text: "原本的一章。追加这一句。", edits: [{ start: 6, end: 6, text: "追加这一句。" }] },
    });
  });

  it("calls the insert 已变 once the author has rewritten the chapter", () => {
    // 没有锚就没有「别处」，整章就是它的语境；语境变了，追加进去的东西就该让作者看一眼。
    const verdict = assess(
      item({ ...insert, base: { exists: true, chapter_id: "c1", text: "原本的一章。" } }),
      work({ chapters: { c1: "作者重写过的一章。" } }),
    );

    expect(verdict).toMatchObject({
      outcome: "drifted",
      detail: {
        of: "text",
        current: "作者重写过的一章。",
        proposed: "作者重写过的一章。追加这一句。",
      },
      apply: { to: "chapter", chapterId: "c1", text: "作者重写过的一章。追加这一句。" },
    });
  });

  it("names 正文 as the field that moved on a plan node", () => {
    // payload 的键是 `description`，base 的键是 `body`——读串了这条就红。
    const verdict = assess(
      item({
        kind: "plan.node.body",
        target: { id: "n1", type: "plan.node" },
        payload: { description: "改后的正文。" },
        base: { exists: true, id: "n1", body: "提议那一刻的正文。" },
      }),
      work({ nodeBodies: { n1: "作者后来改过的正文。" } }),
    );

    expect(verdict).toEqual({
      outcome: "drifted",
      detail: {
        of: "text",
        current: "作者后来改过的正文。",
        proposed: "改后的正文。",
      },
      changedField: "正文",
      apply: { to: "node", nodeId: "n1", body: "改后的正文。" },
    });
  });

  it("names 描述 as the field that moved on a card", () => {
    const verdict = assess(
      item({
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: "改后的描述。" },
        base: { exists: true, kind: "concept", id: "k1", description: "提议那一刻的描述。" },
      }),
      work({ cardTextAt: cardsAt({ "concept:k1@": "作者后来改过的描述。" }) }),
    );

    expect(verdict).toEqual({
      outcome: "drifted",
      detail: {
        of: "text",
        current: "作者后来改过的描述。",
        proposed: "改后的描述。",
      },
      changedField: "描述",
      apply: { to: "card", cardKind: "concept", id: "k1", at: null, description: "改后的描述。" },
    });
  });

  it("refuses to guess when base.kind is neither concept nor relation", () => {
    // 后端 `proposal_base` 只判 `== "concept"`，其余一律当 relation。前端不跟着赌：
    // 赌错了就是把改动写到另一张表上去。
    const verdict = assess(
      item({
        kind: "card.description",
        target: { kind: "setting", id: "k1" },
        payload: { description: "改后的描述。" },
        base: { exists: true, kind: "setting", id: "k1", description: "旧的。" },
      }),
      work({ cardTextAt: cardsAt({ "setting:k1@": "旧的。" }) }),
    );

    expect(verdict).toEqual({ outcome: "unrecognised", kind: "card.description" });
  });

  it("takes 哪张卡 from base, not from the kind the agent reported", () => {
    // 判据 B1。AI 把一张**关系卡**报成了 `kind: "concept"`；后端按 id 反查出真身是
    // relation，写进 `base.kind`。判定层信 `target` 的话，就拿 `concept:rel1` 去查表
    // ——查不到，于是一条**后端也认了的正常提议**在面板上成了「我暂时不认识」。
    //
    // 断的是它**被正常判定**（这里是 `ready`），不是「不等于 unrecognised」：后者
    // 在 `missing` 上也成立，而 `missing` 同样是错的。
    const verdict = assess(
      item({
        kind: "card.description",
        target: { kind: "concept", id: "rel1" },
        payload: { description: "改后的描述。" },
        base: { exists: true, kind: "relation", id: "rel1", description: "提议那一刻的描述。" },
      }),
      work({ cardTextAt: cardsAt({ "relation:rel1@": "提议那一刻的描述。" }) }),
    );

    expect(verdict).toEqual({
      outcome: "ready",
      detail: {
        of: "text",
        current: "提议那一刻的描述。",
        proposed: "改后的描述。",
      },
      apply: { to: "card", cardKind: "relation", id: "rel1", at: null, description: "改后的描述。" },
    });
  });

  it("compares against the version standing at base.at, not the 初始 one", () => {
    // 判据 B2 · 全单命门。这张卡的初始描述和 t3 那份**文字不一样**：`at` 一旦被当成
    // 恒 `null`，比的就是初始那份，`base.description` 对不上，一条原样可用的提议会
    // 被判成「原文已变」，作者要去处理一次根本没发生的冲突。
    const verdict = assess(
      item({
        kind: "card.description",
        target: { kind: "concept", id: "k1", at: "t3" },
        payload: { description: "改后的描述。" },
        base: {
          exists: true,
          kind: "concept",
          id: "k1",
          at: "t3",
          description: "t3 那一刻的描述。",
        },
      }),
      work({
        cardTextAt: cardsAt({
          "concept:k1@": "初始的描述，和 t3 那份不一样。",
          "concept:k1@t3": "t3 那一刻的描述。",
        }),
      }),
    );

    expect(verdict).toEqual({
      outcome: "ready",
      detail: {
        of: "text",
        current: "t3 那一刻的描述。",
        proposed: "改后的描述。",
      },
      // 采纳要落回**同一刻**：比的是 t3 那份，写的也必须是 t3 那份。
      apply: { to: "card", cardKind: "concept", id: "k1", at: "t3", description: "改后的描述。" },
    });
  });
});

describe("判定 · 改写读写的是判定读的那个键", () => {
  it("keeps each kind's own payload key on the way out and back", () => {
    // 四条判定各读各的键（`text` / `description`）。改写要是写去了另一个键，存回
    // 后端的就是一份判定读不到的 payload——那一条从此变成「我暂时不认识」，而且
    // 屏幕上一切照常，没有任何东西会报错。
    const node = item({ kind: "plan.node.body", payload: { description: "原话。" } });
    expect(proposedText(node.kind, node.payload as Record<string, unknown>)).toBe("原话。");
    expect(withProposedText(node.kind, node.payload as Record<string, unknown>, "改后。"))
      .toEqual({ description: "改后。" });

    const chapter = item({ payload: { text: "原话。", hint: "别删我" } });
    // payload 里这一层不认识的字段原样带走：重拼一个新对象等于替后端把它们删了。
    expect(withProposedText(chapter.kind, chapter.payload as Record<string, unknown>, "改后。"))
      .toEqual({ text: "改后。", hint: "别删我" });
  });

  it("writes nothing at all for a kind it does not know", () => {
    // 不知道该写哪个键就不写。猜一个 `text` 出来，就是往一条结构类工具的 payload
    // 里塞一个它没有的字段。
    expect(withProposedText("plan.node.move", { from: 1 }, "改后。")).toBeNull();
    expect(proposedText("plan.node.move", { from: 1 })).toBeNull();
  });
});

/* ==========================================================================
 * 单步变换：合同用例逐条跑
 * ========================================================================== */

type TransformCase = {
  id: string;
  why: string;
  kind: string;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  current: string;
  expected: string | { skip: string };
};

type TransformContract = { $comment: string[]; cases: TransformCase[] };

const contract = JSON.parse(transformRaw) as TransformContract;

/**
 * 用例表里**编码了一条决定**的那几条。少了任何一条，被放弃的都是一个具体的决定，
 * 不只是「少测一点」。写成点名而不是只数条数，是为了让「删一条再补一条无关的」
 * 也红——只数条数的守卫挡不住这种换法。
 */
const DECIDING = [
  "replace/counting-is-non-overlapping",
  "replace/two-hits-is-not-applied",
  "replace/anchor-gone",
  "replace/empty-proposed-is-a-deletion",
  "replace/empty-anchor-is-not-a-replace",
  "replace/missing-payload-key",
  "card-description/unknown-card-kind",
  "unknown-kind/is-never-guessed-as-text",
];

describe("变换 · 合同用例表", () => {
  it("still carries every case the two sides agreed on", () => {
    // 判据 8。用例表被清空之后，下面那组 it.each 会**一起消失**，而「一条测试都没有」
    // 和「测试全过」在报告里长得一模一样——这一条就是那个区别。
    // 下界钉在实际条数上，所以删掉一条也红，不是只有清空才红。
    expect(contract.cases.length).toBeGreaterThan(0);
    expect(contract.cases.length).toBeGreaterThanOrEqual(20);

    const ids = contract.cases.map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of DECIDING) expect(ids).toContain(id);

    // 四种认识的 kind 各要有人跑到；三种 skip 理由各要有人跑到。
    for (const kind of ["text.replace", "text.insert", "plan.node.body", "card.description"]) {
      expect(contract.cases.some((one) => one.kind === kind)).toBe(true);
    }
    for (const reason of ["missing", "ambiguous", "unrecognised"]) {
      expect(
        contract.cases.some(
          (one) => typeof one.expected !== "string" && one.expected.skip === reason,
        ),
      ).toBe(true);
    }
  });

  it.each(contract.cases)("transform · $id", (entry) => {
    const got = transform(entry.kind, entry.target, entry.payload, entry.current);
    if (typeof entry.expected === "string") {
      // 只比对**结果文本**，不比对任何下标（合同的 `$comment` 写死了这一条：
      // JS 按 UTF-16 码元切、Python 按码点切，星形平面字符上下标不相等）。
      expect(got).toBe(entry.expected);
    } else {
      // 理由是载荷不是装饰：合并视图要把它写进出身里。所以比的是整个对象，
      // 不是「反正没叠上」。
      expect(got).toEqual({ skip: entry.expected.skip });
    }
  });
});

/* ==========================================================================
 * 叠加视图
 * ========================================================================== */

const CHAPTER = "开头甲乙丙结尾。";

/** 一条落在 `c1` 上的 replace，`base` 默认对齐 `current`，好让 `assess` 说 `ready`。 */
function replace(
  id: string,
  position: number,
  anchor: string,
  text: string,
  base = CHAPTER,
): ChangeItemView {
  return item({
    id,
    position,
    variantGroup: `g-${id}`,
    target: { chapter_id: "c1", anchor },
    payload: { text },
    base: { exists: true, chapter_id: "c1", text: base },
  });
}

describe("叠加 · 「同一处」是叠出来的，不是另算的", () => {
  it("folds A2 into A1 when A2 rewrites the very words A1 wrote", () => {
    // 作者的原话就是这一条的验收口径：同一段被 A1、A2 连着改，面板上是**一处**，
    // 一个「前→后」。这里没有任何相似度、距离阈值或 variantGroup 参与判断——
    // A2 的锚点落在 A1 写出来的字里，仅此而已。
    const fold = foldChanges(
      [replace("a1", 0, "甲乙丙", "丁戊己"), replace("a2", 1, "丁戊己", "庚辛壬")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].where).toEqual({ to: "chapter", chapterId: "c1" });
    expect(fold.spots[0].before).toBe("甲乙丙");
    expect(fold.spots[0].after).toBe("庚辛壬");
  });

  it("keeps two spots when the two edits do not touch each other", () => {
    // 反面：两条改的是同一章里隔开的两处，就该是两行，不许因为「同一章」并成一处。
    const fold = foldChanges(
      [replace("a1", 0, "开头", "序"), replace("a2", 1, "结尾", "终")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toHaveLength(2);
    expect(fold.spots.map((spot) => [spot.before, spot.after])).toEqual([
      ["开头", "序"],
      ["结尾", "终"],
    ]);
  });

  it("widens the one spot when A2 reaches past what A1 wrote", () => {
    // A2 的锚点一半是 A1 的产物、一半是原文。「前」要回到**原文**上取整段
    // `甲乙丙结尾`，不是 A1 之后的中间态——面板上那一行说的是「这一处原来是什么」。
    const fold = foldChanges(
      [replace("a1", 0, "甲乙丙", "丁戊己"), replace("a2", 1, "丁戊己结尾", "了结")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].before).toBe("甲乙丙结尾");
    expect(fold.spots[0].after).toBe("了结");
  });

  it("treats an edit that only abuts the previous one as the same spot", () => {
    // 相邻也算同一处：A2 紧接着 A1 写出来的那句话往下改，中间一个作者原来的字都没有。
    // 把它算成第二处，屏幕上就会出现两行讲同一句话。
    const fold = foldChanges(
      [replace("a1", 0, "甲乙丙", "丁"), replace("a2", 1, "结尾", "收梢")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].before).toBe("甲乙丙结尾");
    expect(fold.spots[0].after).toBe("丁收梢");
  });

  it("shifts an untouched spot that sits after one that grew", () => {
    // 前一处把正文撑长了，后一处在当前叠加态里的下标已经不是原来的了。算错了不会
    // 报错，只会让第二行的「前」少一个字或多一个字——这条钉住那个偏移。
    const fold = foldChanges(
      [replace("a1", 0, "开头", "很长很长的序"), replace("a2", 1, "结尾", "终")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toHaveLength(2);
    expect(fold.spots[1].before).toBe("结尾");
    expect(fold.spots[1].after).toBe("终");
  });

  it("folds two whole-field rewrites of the same node with no special case", () => {
    // 整字段替换的区间永远是 `[0, 长度)`，两条必然重叠，于是「后一条盖掉前一条」
    // 是叠加规则自己的结论，不是一个 if。
    const fold = foldChanges(
      [
        item({
          id: "n-a",
          position: 0,
          kind: "plan.node.body",
          target: { id: "n1", type: "plan.node" },
          payload: { description: "第一版正文。" },
          base: { exists: true, id: "n1", body: "原来的正文。" },
        }),
        item({
          id: "n-b",
          position: 1,
          variantGroup: "g2",
          kind: "plan.node.body",
          target: { id: "n1", type: "plan.node" },
          payload: { description: "第二版正文。" },
          base: { exists: true, id: "n1", body: "原来的正文。" },
        }),
      ],
      work({ nodeBodies: { n1: "原来的正文。" } }),
    );

    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].where).toEqual({ to: "node", nodeId: "n1" });
    expect(fold.spots[0].before).toBe("原来的正文。");
    expect(fold.spots[0].after).toBe("第二版正文。");
    expect(fold.spots[0].steps.map((step) => step.itemId)).toEqual(["n-a", "n-b"]);
  });

  it("keeps a card's 初始 description and one moment's own as two separate spots", () => {
    // 判据 B6。同一张卡上的两条提议：一条改初始那份，一条改 t3 那份。它们改的是
    // **两份互不相干的文字**，折叠的键不带 `at` 就会把它们并成一处，面板上显示成
    // 一个「前→后」——那不是合并，那是在说谎：作者会以为采纳一次就都算数了。
    const fold = foldChanges(
      [
        item({
          id: "c-origin",
          position: 0,
          kind: "card.description",
          target: { kind: "concept", id: "k1" },
          payload: { description: "改后的初始描述。" },
          base: { exists: true, kind: "concept", id: "k1", description: "初始描述。" },
        }),
        item({
          id: "c-t3",
          position: 1,
          variantGroup: "g2",
          kind: "card.description",
          target: { kind: "concept", id: "k1", at: "t3" },
          payload: { description: "改后的 t3 描述。" },
          base: {
            exists: true,
            kind: "concept",
            id: "k1",
            at: "t3",
            description: "t3 那一刻的描述。",
          },
        }),
      ],
      work({
        cardTextAt: cardsAt({
          "concept:k1@": "初始描述。",
          "concept:k1@t3": "t3 那一刻的描述。",
        }),
      }),
    );

    expect(fold.spots).toHaveLength(2);
    expect(fold.spots.map((spot) => spot.where)).toEqual([
      { to: "card", cardKind: "concept", id: "k1", at: null },
      { to: "card", cardKind: "concept", id: "k1", at: "t3" },
    ]);
    // 各说各的那一份：并成一处的话，这两行里必有一行的「前」是另一刻的文字。
    expect(fold.spots.map((spot) => spot.before)).toEqual(["初始描述。", "t3 那一刻的描述。"]);
    expect(fold.spots.map((spot) => spot.after)).toEqual([
      "改后的初始描述。",
      "改后的 t3 描述。",
    ]);
    expect(fold.spots.map((spot) => spot.steps.map((step) => step.itemId))).toEqual([
      ["c-origin"],
      ["c-t3"],
    ]);
  });

  it("locates a card by base.kind, not by the kind the agent reported", () => {
    // 判据 B7。和 B1 同一个病，只是在折叠这一层：`locate` 信 `target.kind` 的话，
    // 这一条会被算成「要改的那一处在当前作品里找不到」而进 `skipped`——一条正常的
    // 提议就这么从合并视图里消失了，而且理由说的是一件没发生的事。
    const fold = foldChanges(
      [
        item({
          id: "c-rel",
          kind: "card.description",
          target: { kind: "concept", id: "rel1" },
          payload: { description: "改后的描述。" },
          base: { exists: true, kind: "relation", id: "rel1", description: "原来的描述。" },
        }),
      ],
      work({ cardTextAt: cardsAt({ "relation:rel1@": "原来的描述。" }) }),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].where).toEqual({
      to: "card",
      cardKind: "relation",
      id: "rel1",
      at: null,
    });
  });
});

describe("叠加 · 展开里每一条的「前」是上一步的中间态", () => {
  it("feeds each step the text the step before it produced", () => {
    // §4.4，也是作者点名要的那一屏的正确性条件：展开里 A2 的「前」必须是
    // `丁戊己`（A1 之后的中间态）。显示成 `甲乙丙`（作者当前看得见的原文）就是在
    // 说谎——那会让作者以为 A2 是对着他现在屏幕上的字提的。
    const fold = foldChanges(
      [replace("a1", 0, "甲乙丙", "丁戊己"), replace("a2", 1, "丁戊己", "庚辛壬")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots[0].steps).toEqual([
      { of: "text", itemId: "a1", before: "甲乙丙", after: "丁戊己" },
      { of: "text", itemId: "a2", before: "丁戊己", after: "庚辛壬" },
    ]);
  });

  it("keeps the steps in the order the author was given them", () => {
    // 后提的那条改的是靠前的位置：区间按下标排，步骤按提议顺序排。两者混用，
    // 展开里的「前→后」就接不上链。
    //
    // 两条的 id 特意和提议顺序反着排（`z-first` 先提、`a-second` 后提）：叠加顺序
    // 但凡改成按 `item.id` 排，`a-second` 就会先叠，而它的锚点是 `z-first` 写出来的
    // 那句话——这一条于是必红。id 顺着排的夹具看不出这个差别。
    const fold = foldChanges(
      [
        replace("z-first", 0, "结尾", "终", "开头结尾"),
        replace("a-second", 1, "开头终", "序终", "开头结尾"),
      ],
      work({ chapters: { c1: "开头结尾" } }),
    );

    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].steps.map((step) => step.itemId)).toEqual(["z-first", "a-second"]);
    expect(fold.spots[0].steps[1].before).toBe("开头终");
  });
});

describe("叠加 · 真分叉原样回给作者", () => {
  it("stacks nothing from a variant group that still has more than one candidate", () => {
    // §4.5。同一处的两个候选是 agent 摆出来让作者挑的，替他选哪个都是越权。
    // 整组都不叠——不是叠第一个。
    const fold = foldChanges(
      [
        item({
          id: "v1",
          position: 0,
          variantGroup: "gv",
          variantIndex: 1,
          target: { chapter_id: "c1", anchor: "甲乙丙" },
          payload: { text: "丁戊己" },
          base: { exists: true, chapter_id: "c1", text: CHAPTER },
        }),
        item({
          id: "v2",
          position: 1,
          variantGroup: "gv",
          variantIndex: 2,
          target: { chapter_id: "c1", anchor: "甲乙丙" },
          payload: { text: "庚辛壬" },
          base: { exists: true, chapter_id: "c1", text: CHAPTER },
        }),
      ],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toEqual([]);
    expect(fold.skipped.map((skip) => [skip.itemId, skip.reason])).toEqual([
      ["v1", "variants"],
      ["v2", "variants"],
    ]);
    expect(fold.skipped[0].detail).toContain("2 个候选");
  });

  it("stacks nothing from an item the author has already drifted away from", () => {
    // 漂移是真分叉：作者自己动过这一段。合并视图不许替他决定怎么合，
    // 那三条路（覆盖应用 / 放弃 / 使用新版重做）要原样留在那一条上。
    const fold = foldChanges(
      [replace("a1", 0, "甲乙丙", "丁戊己", "开头甲乙丙收尾。")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toEqual([]);
    expect(fold.skipped).toHaveLength(1);
    expect(fold.skipped[0].reason).toBe("drifted");
  });
});

describe("叠加 · 叠不上就说出来，不猜也不炸", () => {
  it("says how many hits there were instead of taking the first", () => {
    // §4.1.3：**绝对不许「取第一处」**。这里没有作者可问，所以只能把事实说出口。
    const fold = foldChanges(
      [replace("a1", 0, "甲", "乙")],
      work({ chapters: { c1: "甲和甲。" } }),
    );

    expect(fold.spots).toEqual([]);
    expect(fold.skipped[0].reason).toBe("ambiguous");
    expect(fold.skipped[0].detail).toContain("有 2 处");
  });

  it("says missing when the anchor is nowhere in the stacked text", () => {
    const fold = foldChanges(
      [replace("a1", 0, "根本没有这句", "换成这句")],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.skipped).toEqual([
      { itemId: "a1", reason: "missing", detail: "要改的那一句，叠到这里的时候已经找不到了" },
    ]);
  });

  it("says unrecognised for a kind it has never seen, and does not throw", () => {
    // 一条认不出不该让整屏白掉，也不许默默当正文处理。
    // `time.point.merge`（把两条时刻并成一条）是**还没有的**一种：波 C 加完五种结构
    // kind 之后，这里必须换一个真的不在表里的名字，否则这条守卫就自己失效了。
    const fold = foldChanges(
      [item({ id: "x1", kind: "time.point.merge", target: { time_id: "t1" }, payload: { into: "t2" } })],
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toEqual([]);
    expect(fold.skipped.map((skip) => skip.reason)).toEqual(["unrecognised"]);
  });

  it("says missing when the chapter itself is not in the work", () => {
    const fold = foldChanges([replace("a1", 0, "甲乙丙", "丁戊己")], work());

    expect(fold.skipped.map((skip) => skip.reason)).toEqual(["missing"]);
  });
});

describe("叠加 · 合并的是显示，不是决定", () => {
  it("leaves every item's own verdict exactly where it was", () => {
    // 判据 7 在这一层的一半：叠加**不碰** `work`，也不改任何一条的判定。
    // 采纳写进作品的永远是 `assess(item, work).apply`，对着作者当前的作品算。
    // （另一半在面板测里：采纳 A2 之后写进作品的文本里不该有 A1 的改动。）
    const a1 = replace("a1", 0, "甲乙丙", "丁戊己");
    const a2 = replace("a2", 1, "丁戊己", "庚辛壬");
    const current = work({ chapters: { c1: CHAPTER } });
    const before = assess(a2, current);

    foldChanges([a1, a2], current);

    expect(current.chapters).toEqual({ c1: CHAPTER });
    expect(assess(a2, current)).toEqual(before);
    // A2 单独看仍然是「目标已经找不到」——它的锚点是 A1 的产物。叠加视图把它显示
    // 成一处，但一个字都没有替作者写进作品。
    expect(before.outcome).toBe("missing");
  });

  it("ignores items the author has already settled", () => {
    // 已经采纳的那条**已经在 `work` 里**了，再叠一遍就是把同一处改动算两次。
    const fold = foldChanges(
      [
        replace("done", 0, "开头", "序"),
        replace("a2", 1, "甲乙丙", "丁戊己"),
      ].map((one, index) => (index === 0 ? { ...one, status: "adopted" as const } : one)),
      work({ chapters: { c1: CHAPTER } }),
    );

    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].steps.map((step) => step.itemId)).toEqual(["a2"]);
    expect(fold.skipped).toEqual([]);
  });
});

/* ==========================================================================
 * 注册表
 * ========================================================================== */

/**
 * 波 C 会往这一层再加五种 kind。加之前先把「按 kind 分岔」这件事收成一张表，
 * 于是这一组测试问的不是「某一种 kind 算得对不对」——那些上面各章已经问过了——
 * 而是**三个入口认的是不是同一张表**。
 *
 * 判法只有一个：把表里某一整行拿掉，三个入口必须**同时**说「我暂时不认识」。
 * 只红一处或两处，说明还有入口在走自己那套分岔，那正是这一单要消掉的东西。
 */

/** 一条形状完整的 `card.description`，`base` 与作品对齐，好让判定说 `ready`。 */
function cardItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "c1",
    kind: "card.description",
    target: { kind: "concept", id: "k1" },
    payload: { description: "改后的描述。" },
    base: { exists: true, kind: "concept", id: "k1", description: "原来的描述。" },
    ...overrides,
  });
}

const CARD_WORK = () => work({ cardTextAt: cardsAt({ "concept:k1@": "原来的描述。" }) });

/** 一条形状完整的 `plan.node.body`。 */
function nodeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "n1",
    kind: "plan.node.body",
    target: { id: "n1", type: "plan.node" },
    payload: { description: "新正文。" },
    base: { exists: true, id: "n1", body: "原来的正文。" },
    ...overrides,
  });
}

const NODE_WORK = () => work({ nodeBodies: { n1: "原来的正文。" } });

describe("注册表 · 三个入口认的是同一张表", () => {
  it("takes card.description through the table at the 判定 door", () => {
    // 判据 R1 的第一条。表里没有这一行时，这里会变成「我暂时不认识」。
    expect(assess(cardItem(), CARD_WORK())).toEqual({
      outcome: "ready",
      detail: {
        of: "text",
        current: "原来的描述。",
        proposed: "改后的描述。",
      },
      apply: {
        to: "card",
        cardKind: "concept",
        id: "k1",
        at: null,
        description: "改后的描述。",
      },
    });
  });

  it("takes card.description through the table at the 变换 door", () => {
    // 判据 R1 的第二条。同一行被拿掉，这里给的是 `{ skip: "unrecognised" }`。
    expect(
      transform(
        "card.description",
        { kind: "concept", id: "k1" },
        { description: "改后的描述。" },
        "原来的描述。",
      ),
    ).toBe("改后的描述。");
  });

  it("takes card.description through the table at the 折叠 door", () => {
    // 判据 R1 的第三条。同一行被拿掉，这一条会从合并视图里整个消失，进 `skipped`。
    const fold = foldChanges([cardItem()], CARD_WORK());

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].where).toEqual({
      to: "card",
      cardKind: "concept",
      id: "k1",
      at: null,
    });
    expect(fold.spots[0].before).toBe("原来的描述。");
    expect(fold.spots[0].after).toBe("改后的描述。");
  });

  it("takes plan.node.body through the table at the 判定 door", () => {
    // 判据 R2 的第一条。
    expect(assess(nodeItem(), NODE_WORK())).toEqual({
      outcome: "ready",
      detail: {
        of: "text",
        current: "原来的正文。",
        proposed: "新正文。",
      },
      apply: { to: "node", nodeId: "n1", body: "新正文。" },
    });
  });

  it("takes plan.node.body through the table at the 变换 door", () => {
    // 判据 R2 的第二条。`node_id` 这个键是夹具那一侧的写法，两个键都得认。
    expect(
      transform("plan.node.body", { node_id: "n1" }, { description: "新正文。" }, "原来的正文。"),
    ).toBe("新正文。");
  });

  it("takes plan.node.body through the table at the 折叠 door", () => {
    // 判据 R2 的第三条。
    const fold = foldChanges([nodeItem()], NODE_WORK());

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].where).toEqual({ to: "node", nodeId: "n1" });
    expect(fold.spots[0].before).toBe("原来的正文。");
    expect(fold.spots[0].after).toBe("新正文。");
  });

  it("says 我暂时不认识 at all three doors for a kind the table has never heard of", () => {
    // 判据 R3。`time.point.merge`（把两条时刻并成一条）是表里**没有**的一种——
    // 波 C 之前这里写的是 `time.point.rename`，那五种进表以后它就成了熟人，
    // 这条守卫会自己失效，所以换成一个真的不在表里的名字。查不到时
    // **三个入口都得把这件事说出口**，一个都不许 throw：一条认不出的条目让整块面板
    // 白屏，作者连别的几条都看不见了。
    const stranger = item({
      id: "x1",
      kind: "time.point.merge",
      target: { time_id: "t1" },
      payload: { into: "t2" },
      base: { exists: true, id: "t1", title: "那一夜" },
    });

    expect(assess(stranger, work({ chapters: { c1: CHAPTER } }))).toEqual({
      outcome: "unrecognised",
      kind: "time.point.merge",
    });
    expect(transform("time.point.merge", { time_id: "t1" }, { into: "t2" }, "那一夜")).toEqual({
      skip: "unrecognised",
    });
    expect(mergeChange("time.point.merge", { time_id: "t1" }, { into: "t2" }, {})).toEqual({
      skip: "unrecognised",
    });

    const fold = foldChanges([stranger], work({ chapters: { c1: CHAPTER } }));
    expect(fold.spots).toEqual([]);
    expect(fold.skipped).toEqual([
      { itemId: "x1", reason: "unrecognised", detail: "这一条的形状我暂时不认识" },
    ]);
  });

  it("does not mistake a kind named after an Object prototype member for a known one", () => {
    // `kind` 是后端递过来的串，畸形的一条也得当数据看。这条钉的是**表用 `Map` 不用
    // 对象字面量**：写成 `{ "text.replace": … }` 的话，`kind: "constructor"` 会在原型
    // 链上查到东西，于是它不再是「我暂时不认识」，而是读 `.assess` 时的一次崩溃。
    const forged = item({
      id: "x2",
      kind: "constructor",
      target: { chapter_id: "c1" },
      payload: { text: "补一句。" },
    });

    expect(assess(forged, work({ chapters: { c1: CHAPTER } }))).toEqual({
      outcome: "unrecognised",
      kind: "constructor",
    });
    expect(transform("toString", { chapter_id: "c1" }, { text: "补一句。" }, CHAPTER)).toEqual({
      skip: "unrecognised",
    });
    expect(foldChanges([forged], work({ chapters: { c1: CHAPTER } })).skipped).toEqual([
      { itemId: "x2", reason: "unrecognised", detail: "这一条的形状我暂时不认识" },
    ]);
  });

  it("keeps text.insert on its own row instead of matching the text. prefix", () => {
    // 判据 R5。两条文本类 kind 的 `locate` 是同一段逻辑，但**它们是两行**。合成一条
    // 「以 `text.` 开头的都算章内改动」之后，insert 会掉进 replace 那一支：它没有锚，
    // 于是一条本来好好的追加会变成「我暂时不认识」。
    const insert = item({
      id: "t-ins",
      kind: "text.insert",
      target: { chapter_id: "c1" },
      payload: { text: "补一句。" },
      base: { exists: true, chapter_id: "c1", text: CHAPTER },
    });

    expect(assess(insert, work({ chapters: { c1: CHAPTER } })).outcome).toBe("ready");
    expect(transform("text.insert", { chapter_id: "c1" }, { text: "补一句。" }, CHAPTER)).toBe(
      `${CHAPTER}补一句。`,
    );

    const fold = foldChanges([insert], work({ chapters: { c1: CHAPTER } }));
    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    expect(fold.spots[0].where).toEqual({ to: "chapter", chapterId: "c1" });
    expect(fold.spots[0].after).toBe("补一句。");
  });

  it("has every row report its own key when it turns a proposal down", () => {
    // 表的键是这一层唯一写着 kind 名字的地方，但每一支判定在说「我暂时不认识」时
    // 还得自报是哪一种。这一条钉住那两处不许错开——错开了，面板上会出现一条说自己
    // 是另一种 kind 的条目，而三个入口谁都不会红。
    for (const kind of ["text.replace", "text.insert", "plan.node.body", "card.description"]) {
      expect(assess(item({ kind, target: {}, payload: {}, base: {} }), work())).toEqual({
        outcome: "unrecognised",
        kind,
      });
    }
  });
});

/* ==========================================================================
 * 结构族：改的不是一段字，是一条记录
 * ========================================================================== */

/**
 * 一小棵时间轴。`p1` 是个文件夹，`t1`/`t2` 在顶层顺排，`t3` 挂在 `p1` 底下。
 *
 * 缺省回 `undefined`（= 这条时刻查不到），理由与 `cardsAt` 一字不差：一个「安全」的
 * 兜底值会让「这条时刻还在不在」永远成立，`missing` 那一支就再也测不出来了。
 */
function timeline(points: TimePointNow[]): WorkText["timePoint"] {
  const table = new Map(points.map((one) => [one.id, one]));
  return (id) => table.get(id);
}

function point(one: Partial<TimePointNow> & { id: string; title: string }): TimePointNow {
  return { kind: "point", description: "", parentId: null, afterId: null, ...one };
}

const POINTS = [
  // t3 挂在它底下：它是分组（只有分组能挂下级）。
  point({ id: "p1", title: "第一章", kind: "folder" }),
  point({ id: "t1", title: "那一夜" }),
  point({ id: "t2", title: "第二天", afterId: "t1" }),
  point({ id: "t3", title: "第三刻", parentId: "p1", description: "他们分开了。" }),
];

/** 时间轴 + 一张在场区间从头到尾都没设限的概念卡。 */
function timeWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    timePoint: timeline(POINTS),
    cardExistence: (kind, id) =>
      kind === "concept" && id === "k1" ? { existsFrom: null, existsUntil: null } : undefined,
    ...overrides,
  });
}

/** 一条改 `t1` 标题的提议，`base` 默认对齐现值，好让 `assess` 说 `ready`。 */
function renameItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "r1",
    variantGroup: "g-r1",
    kind: "time.point.rename",
    target: { id: "t1" },
    payload: { title: "初雪那夜" },
    base: { exists: true, title: "那一夜", description: "" },
    ...overrides,
  });
}

/** 一条把 `t1` 挪进 `p1`、排在 `t3` 后面的提议。 */
function moveItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "m1",
    variantGroup: "g-m1",
    kind: "time.point.move",
    target: { id: "t1" },
    payload: { parent_id: "p1", after_id: "t3" },
    base: { exists: true, parent_id: null, after_id: null },
    ...overrides,
  });
}

function removeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "d1",
    variantGroup: "g-d1",
    kind: "time.point.remove",
    target: { id: "t1" },
    payload: {},
    base: { exists: true, title: "那一夜" },
    ...overrides,
  });
}

function existenceItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "e1",
    variantGroup: "g-e1",
    kind: "card.existence",
    target: { kind: "concept", id: "k1" },
    payload: { exists_from: "t2" },
    base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
    ...overrides,
  });
}

function addItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "n1",
    variantGroup: "g-n1",
    kind: "time.point.add",
    target: { parent_id: "p1", after_id: "t3" },
    payload: { title: "初雪那夜" },
    base: { siblings: [{ id: "t3", title: "第三刻" }] },
    ...overrides,
  });
}

/** 结构族那一支的 `spot`。narrow 不过就直接炸——测试要的是那一族，不是「随便哪一处」。 */
function structuralSpot(fold: ReturnType<typeof foldChanges>, index = 0) {
  const spot = fold.spots[index];
  if (spot === undefined || spot.of !== "structural") {
    throw new Error(`第 ${index} 处不是结构族：${JSON.stringify(spot)}`);
  }
  return spot;
}

/** 结构族那一支的 `detail`（`ready` / `drifted` 共用）。 */
function structuralDetail(verdict: ReturnType<typeof assess>) {
  if (verdict.outcome !== "ready" && verdict.outcome !== "drifted") {
    throw new Error(`不是 ready/drifted：${JSON.stringify(verdict)}`);
  }
  if (verdict.detail.of !== "structural") throw new Error("不是结构族的 detail");
  return verdict.detail;
}

describe("结构族 · 判定摆的是字段，不是一句话", () => {
  it("shows only the fields this proposal actually changes", () => {
    // §3.3「只摆真的变了的字段」。一条只改标题的提议，屏幕上就该只有「标题」一行。
    // 把整条记录摊出来（描述、上级、排在谁后面全列上、值还都一样），作者要在四行里
    // 找出唯一变了的那一行——那不是「看得见」，那是把找差异的活推给了他。
    const detail = structuralDetail(assess(renameItem(), timeWork()));

    expect(Object.keys(detail.after)).toEqual(["title"]);
    expect(detail.before).toEqual({ title: { label: "标题", value: "那一夜" } });
    expect(detail.after).toEqual({ title: { label: "标题", value: "初雪那夜" } });
  });

  it("renders a 时刻 id as the 时刻 title, because the author does not know t3", () => {
    // §3.3「`value` 是给人看的值」。一次移动的两个字段存的都是时刻 id。屏幕上摆
    // `t3` 等于没说——作者从来没见过这些 id，他见过的是「第三刻」。
    const detail = structuralDetail(assess(moveItem(), timeWork()));

    expect(detail.after).toEqual({
      parent_id: { label: "上级", value: "第一章" },
      after_id: { label: "排在谁后面", value: "第三刻" },
    });
    // 顶层 / 排在最前那一头没有标题可渲染，摆 `null` 而不是编一个「无」出来：
    // 那句话该由面板去说，判定层不替它挑措辞。
    expect(detail.before).toEqual({
      parent_id: { label: "上级", value: null },
      after_id: { label: "排在谁后面", value: null },
    });
  });

  it("查不到名字、原值又像编号的那一格不摆编号，说「书里没有的一个时间点」；不像编号的（样书短 id）照旧原样（作者 10-15）", () => {
    // 作者 2026-10-15：「删除一切莫名其妙出现的编号、主键等uuid系乱码」。排在这条对话里新提、还没进书的那一刻后面，卡上那一格
    // ~~原样摆 id~~。变异点：`renderValue` 查不到退回原值，这里红。
    const ghost = "01M4XG9MBKXHPRZTNFA493F709";
    const shownOf = (afterId: string) => {
      const verdict = assess(moveItem({ payload: { parent_id: "p1", after_id: afterId } }), timeWork());
      return "detail" in verdict ? JSON.stringify(verdict.detail) : "";
    };
    expect(shownOf(ghost)).not.toContain(ghost);
    expect(shownOf(ghost)).toContain("书里没有的一个时间点");
    expect(shownOf("t9")).toContain("t9");
  });

  it("shows a removal as one 整条 row, not as a record full of blanks", () => {
    const detail = structuralDetail(assess(removeItem(), timeWork()));

    expect(detail.before).toEqual({ removed: { label: "整条", value: "那一夜" } });
    expect(detail.after).toEqual({ removed: { label: "整条", value: "删除" } });
  });

  /*
    单 18 报的那一处（be 909fd9d：提议记下的 base 多一格 `isGroup`，合同 `contracts/proposal-payloads.json` 的 `bases`）：删文件夹那张卡叫「时间分组删除」，
    采纳以后文件夹不在书里了也一样。~~只能问现在的书，采纳以后退回「时间点删除」~~。之前记下的老条目没有那一格：照旧问书。
  */
  it("删文件夹的类名照 base.isGroup：采纳以后（书里没有它了）还是「时间分组删除」；老条目（没有 isGroup）照旧问书", () => {
    const gone = timeWork({ timePoint: timeline(POINTS.filter((one) => one.id !== "p1")) });
    const folder = (base: Record<string, unknown>, status: ChangeItemView["status"] = "pending") =>
      removeItem({ target: { id: "p1" }, base: { exists: true, title: "第一章", ...base }, status });

    expect(cardTitle(folder({ isGroup: true }), timeWork())).toBe("时间分组删除：第一章");
    expect(cardTitle(folder({ isGroup: true }, "adopted"), gone)).toBe("时间分组删除：第一章");
    // base 说不是文件夹就照 base（同一个 id 现在是什么不再问）。
    expect(cardTitle(removeItem({ base: { exists: true, title: "那一夜", isGroup: false } }), timeWork())).toBe("时间点删除：那一夜");
    // 老条目：问现在的书——还在就是文件夹，已经删了只能叫总名。
    expect(cardTitle(folder({}), timeWork())).toBe("时间分组删除：第一章");
    expect(cardTitle(folder({}, "adopted"), gone)).toBe("时间点删除：第一章");
  });

  it("hands 采纳 a session call, never a direct writes.ts route", () => {
    // 规格 §6.7：一条都不许绕过 `session.*`。判定层这边能守的是**形状**——
    // `apply` 里存的是 `afterId`，不是槽号：判定层没有兄弟顺序，也不许有。
    const verdict = assess(moveItem(), timeWork());
    if (verdict.outcome !== "ready") throw new Error("应当是 ready");

    expect(verdict.apply).toEqual({
      to: "timePointMove",
      id: "t1",
      parentId: "p1",
      afterId: "t3",
    });
  });
});

describe("结构族 · 漂移是逐字段比 base 与现值", () => {
  it("calls a move 已变 when the author already moved that 时刻 somewhere else", () => {
    // 判据 6。提议那会儿 `t1` 在顶层（`base.parent_id === null`），现在作者自己把它
    // 挪进了 `p1`。删掉 assess 里比 `parentId` 的那一句，这条就绿了——而屏幕上会
    // 冒出一次「上级：第一章 → 第一章」的空改动，作者不会知道他动过这条时刻。
    const moved = timeWork({
      timePoint: timeline([...POINTS.filter((one) => one.id !== "t1"), point({ id: "t1", title: "那一夜", parentId: "p1", afterId: "t3" })]),
    });
    const verdict = assess(moveItem({ payload: { parent_id: null, after_id: "t2" } }), moved);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("上级");
  });

  it("calls a move 已变 when only its place among its siblings moved", () => {
    // 同一条判据的另一半：上级没变、只是排序变了。两句比较各守各的一半，
    // 删掉任意一句都得有人红。
    const reordered = timeWork({
      timePoint: timeline([...POINTS.filter((one) => one.id !== "t1"), point({ id: "t1", title: "那一夜", afterId: "t2" })]),
    });
    const verdict = assess(moveItem({ base: { exists: true, parent_id: null, after_id: null } }), reordered);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("排在谁后面");
  });

  it("does not cry drift over a field this proposal never touches", () => {
    // 和文本族「比你要覆盖的那一段」同一条口径：一条只改标题的提议，作者自己改了
    // 描述不算漂。整条记录比一遍的实现会在这里把一条本来能直接采纳的提议判成冲突。
    const edited = timeWork({
      timePoint: timeline([...POINTS.filter((one) => one.id !== "t1"), point({ id: "t1", title: "那一夜", description: "作者后来补的一段。" })]),
    });

    expect(assess(renameItem(), edited).outcome).toBe("ready");
  });

  it("never calls an add 已变 just because a sibling appeared next to it", () => {
    // `base.siblings` 记的是提议那会儿那一层有谁，判定层**不读它**。拿它判漂移，
    // 作者每加一条时刻就会让一批还没采纳的提议集体喊冲突。
    expect(assess(addItem(), timeWork()).outcome).toBe("ready");
  });
});

describe("结构族 · add 落在一个位置上，不造空记录", () => {
  it("says 找不到 when the 时刻 it would sit after is gone", () => {
    // 判据 8。落点里点名的那条时刻已经不在了——「插到它后面」就不再是一个位置。
    // 删掉落点检查，这一条会一路走到 ready，采纳时算不出槽号，作者点下去什么也不发生。
    const verdict = assess(addItem({ target: { parent_id: "p1", after_id: "t404" } }), timeWork());

    expect(verdict.outcome).toBe("missing");
  });

  it("says 找不到 when the 时刻 it would sit after is on another layer", () => {
    // `t2` 在顶层，落点却说「挂在 p1 底下、排在 t2 后面」。两句话凑不成一个位置——
    // 只查「那条时刻还在不在」的实现会在这里绿，然后把新时刻插到一个谁也没指过的地方。
    const verdict = assess(addItem({ target: { parent_id: "p1", after_id: "t2" } }), timeWork());

    expect(verdict.outcome).toBe("missing");
  });

  it("offers no 前 side at all for a 找不到 add, instead of an invented blank record", () => {
    // §8.8 末段：**不许为了凑对称造一条空记录**。它还不存在，「它现在是什么样」
    // 就没有答案；摆一行空的出来，屏幕上是一条不存在的记录。
    const verdict = assess(addItem({ target: { parent_id: "p1", after_id: "t404" } }), timeWork());
    if (verdict.outcome !== "missing") throw new Error("前一条已经守了这个");
    if (verdict.detail.of !== "structural") throw new Error("应当是结构族的 missing");

    expect("before" in verdict.detail).toBe(false);
    expect(verdict.detail.after).toEqual({
      title: { label: "标题", value: "初雪那夜" },
      parent_id: { label: "上级", value: "第一章" },
      after_id: { label: "排在谁后面", value: "t404" },
    });
  });

  it("新建的那一条：「前」一侧一行都不摆", () => {
    /*
      ~~§3.4：落点还在 → `ready`，`before` 一侧所有 `value` 是 `null`。~~
      2026-09-20 作者裁了（「新增的内容不需要~(无)~，看着很丑」）：整条记录是新建的时候
      「前」那一侧**一行都不摆**——摆一排 `null` 会在屏幕上画成一排划着删除线的「（无）」，
      那是在说「原来有个叫（无）的值，被改掉了」。

      **和「这一个字段原来是空的」分得开**：一次移动里 `after_id` 从 `null` 变成某一条
      仍旧摆「（无）→ …」，那条判据在下面「挪一条时刻」那一族里。
    */
    const detail = structuralDetail(assess(addItem(), timeWork()));

    expect(detail.before).toEqual({});
    expect(detail.after.title).toEqual({ label: "标题", value: "初雪那夜" });
  });

  it("hands 采纳 the id the backend minted for this 时刻, too", () => {
    // 判据 7 在判定层的那一半。后端 `propose_time_point_add` 在 payload 里就把新时刻的
    // ULID 铸好了；这一层把它读出来递给采纳，采纳照着它建。丢掉这一格（`apply` 里不带
    // `id`，或者读了不传），接线层会现铸一个另外的 id——同一轮里后面那条「把刚才那一刻
    // 的描述改成…」就会落到一个不存在的时刻上，而且是安静地落空。
    //
    // 这一格**不进合并视图**：`mergeTimePointAdd` 叠出来的记录里没有 `id`（两侧共读的
    // 那张表如此），所以屏幕上不会多出一行裸 ULID。它只走采纳那一条路。
    const verdict = assess(
      addItem({ payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "初雪那夜" } }),
      timeWork(),
    );
    if (verdict.outcome !== "ready") throw new Error("应当是 ready");

    expect(verdict.apply).toEqual({
      to: "timePointAdd",
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      parentId: "p1",
      afterId: "t3",
      title: "初雪那夜",
      description: "",
    });
  });

  it("still lands an add whose payload never minted an id —— 那一格给 null", () => {
    // 和 `plan.node.add` 收得紧**故意不同**（理由写在 `ChangeApply.timePointAdd` 的
    // `id` 上）：`contracts/structural-change-cases.json` 里五条 `add/*` 的 payload
    // 一个 id 都没有，「没有 id」在那张表上仍然是一条成形的 `time.point.add`。这一侧
    // 改成 `unrecognised`，作者屏幕上已经摆着的提议会凭空消失。
    const none = assess(addItem(), timeWork());
    if (none.outcome !== "ready") throw new Error("应当是 ready");
    if (none.apply.to !== "timePointAdd") throw new Error("应当是 timePointAdd");
    expect(none.apply.id).toBeNull();

    // 空串按「没铸」算，走同一支：一个空 id 建不出时刻，但它同样不该把这一条判成
    // 认不出来。写成 `id: ""` 传下去，`insertTimeNode` 那边 `?? ulid()` 接不住空串。
    const blank = assess(addItem({ payload: { id: "", title: "初雪那夜" } }), timeWork());
    if (blank.outcome !== "ready") throw new Error("应当是 ready");
    if (blank.apply.to !== "timePointAdd") throw new Error("应当是 timePointAdd");
    expect(blank.apply.id).toBeNull();
  });
});

describe("结构族 · 一条时刻上的几笔是一处", () => {
  it("shows a rename and a move of the same 时刻 as one place on the panel", () => {
    // 判据 3（§8.4 规则 1）。分组键是**族别 + 被改记录的 id**，不是 kind 本身。
    // 换成 `item.kind`，同一条时刻的改名与挪动会在面板上裂成两处，作者看到的是
    // 「这条时刻有两件事」，而实际上只有一条时刻被动了一次。
    const fold = foldChanges([renameItem(), moveItem()], timeWork());

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    const spot = structuralSpot(fold);
    expect(spot.where).toEqual({ to: "timePoint", id: "t1" });
    expect(spot.steps.map((step) => step.itemId)).toEqual(["r1", "m1"]);
    expect(Object.keys(spot.after).sort()).toEqual(["after_id", "parent_id", "title"]);
  });

  it("lets the later of two title changes win, and still shows both steps", () => {
    // 判据 5（§8.4 规则 2）。A1、A2 都改标题 → 面板上一处、一个「前→后」、展开两步。
    // 改成「先到为准」，`after` 会停在 A1 那个标题上，这一行当场红。
    const fold = foldChanges(
      [
        renameItem({ id: "a1", variantGroup: "g-a1", payload: { title: "第一次改" } }),
        renameItem({ id: "a2", variantGroup: "g-a2", payload: { title: "第二次改" } }),
      ],
      timeWork(),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    const spot = structuralSpot(fold);
    expect(spot.before).toEqual({ title: { label: "标题", value: "那一夜" } });
    expect(spot.after).toEqual({ title: { label: "标题", value: "第二次改" } });
    expect(spot.steps).toHaveLength(2);
  });

  it("feeds each structural step the record the step before it produced", () => {
    // 展开里第二步的「前」是**第一步叠完之后**的那份记录，不是作者现在看得见的原值。
    // 给它显示原值就是在说谎——作者会以为第二笔是对着屏幕上的字提的。
    const fold = foldChanges(
      [
        renameItem({ id: "a1", variantGroup: "g-a1", payload: { title: "第一次改" } }),
        renameItem({ id: "a2", variantGroup: "g-a2", payload: { title: "第二次改" } }),
      ],
      timeWork(),
    );
    const spot = structuralSpot(fold);

    expect(spot.steps[0].before).toEqual({ title: { label: "标题", value: "那一夜" } });
    expect(spot.steps[1].before).toEqual({ title: { label: "标题", value: "第一次改" } });
    expect(spot.steps[1].after).toEqual({ title: { label: "标题", value: "第二次改" } });
  });

  it("never merges 删了它、然后给它改名 into one place", () => {
    // 判据 4（§8.4 规则 3）。去掉那道闸，屏幕上会同时出现「整条 → 删除」和
    // 「标题：那一夜 → 初雪那夜」——那是在说一件自相矛盾的事。
    const fold = foldChanges(
      [removeItem(), renameItem()],
      timeWork(),
    );

    expect(fold.spots).toHaveLength(1);
    const spot = structuralSpot(fold);
    expect(Object.keys(spot.after)).toEqual(["removed"]);
    expect(spot.after.removed.value).toBe("删除");
    // 落不下去的那一条要说得出「这一组前面有一条删除」，不是含糊的「认不出」。
    expect(fold.skipped).toEqual([
      {
        itemId: "r1",
        reason: "removed",
        detail: "这一组前面有一条删除，排在它后面的改动落不下去",
      },
    ]);
  });

  it("swallows everything proposed before it into the one removal row", () => {
    // 规则 3 的前半句：删除**吞掉同组里排在它之前的一切**。改名先提、删除后提，
    // 合起来仍然只有「整条 → 删除」一行——「改了名的那条被删了」也是同一条时刻。
    const fold = foldChanges([renameItem(), removeItem()], timeWork());

    expect(fold.skipped).toEqual([]);
    const spot = structuralSpot(fold);
    expect(Object.keys(spot.after)).toEqual(["removed"]);
    expect(spot.before).toEqual({ removed: { label: "整条", value: "那一夜" } });
  });

  it("keeps two 新时刻 apart even when they land in the very same spot", () => {
    // §8.4 规则 4。两条 `add` 是**两条不同的新时刻**，落点一样也不是同一处：
    // 叠在一起会合出一条谁也没提议过的记录（甲的标题配乙的描述）。
    const fold = foldChanges(
      [
        addItem({ id: "n1", variantGroup: "g-n1", payload: { title: "甲" } }),
        addItem({ id: "n2", variantGroup: "g-n2", payload: { title: "乙" } }),
      ],
      timeWork(),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(2);
    expect(structuralSpot(fold, 0).after.title.value).toBe("甲");
    expect(structuralSpot(fold, 1).after.title.value).toBe("乙");
  });

  it("keeps a 时刻 and a card's 在场区间 in two different places", () => {
    // 分组键的另一半：**被改记录的 id**。一条时刻和一张卡不是同一条记录，
    // 键只按族别分组的实现会把它们并成一处。
    const fold = foldChanges([renameItem(), existenceItem()], timeWork());

    expect(fold.spots).toHaveLength(2);
    expect(structuralSpot(fold, 0).where).toEqual({ to: "timePoint", id: "t1" });
    expect(structuralSpot(fold, 1).where).toEqual({
      to: "cardExistence",
      cardKind: "concept",
      id: "k1",
    });
  });

  it("leaves a 已变 structural proposal out of the merged view, like the text ones", () => {
    // §4.5：漂移的那几条不进合并视图，原样回给作者走那三条路。
    const moved = timeWork({
      timePoint: timeline([...POINTS.filter((one) => one.id !== "t1"), point({ id: "t1", title: "作者改过的名字" })]),
    });
    const fold = foldChanges([renameItem()], moved);

    expect(fold.spots).toEqual([]);
    expect(fold.skipped.map((skip) => skip.reason)).toEqual(["drifted"]);
  });

  it("keeps a structural container with nothing stacked into it off the panel", () => {
    // 容器是在 `locate` 认下这一格之后、`mergeChange` 之前就建好的，所以「认得这一格、
    // 但那一条落不下去」会留下一个 `steps` 为空的壳。壳摆上面板就是一处两边一模一样、
    // 展开里一步都没有的「前→后」——作者会以为自己漏看了什么。
    //
    // 空标题的改名走的正是这条路：`locate` 找得到 `t1`，`mergeTimePointRename` 却因为
    // 「改成空标题不算改名」而 skip。上面那条漂移用例盖不住这里——漂移在建容器之前就
    // `continue` 了，根本走不到这一步。
    const fold = foldChanges([renameItem({ payload: { title: "" } })], timeWork());

    expect(fold.skipped).toEqual([
      { itemId: "r1", reason: "unrecognised", detail: "这一条的形状我暂时不认识" },
    ]);
    expect(fold.spots).toEqual([]);
  });
});

describe("结构族 · 表接住了这一族的每一行", () => {
  it("takes card.existence through the table at the 判定 door", () => {
    // 判据 2 的第一条。表里没有这一行时，这里会变成「我暂时不认识」。
    expect(assess(existenceItem(), timeWork())).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: { exists_from: { label: "起于", value: null } },
        after: { exists_from: { label: "起于", value: "第二天" } },
      },
      apply: {
        to: "cardExistence",
        cardKind: "concept",
        id: "k1",
        patch: { existsFrom: "t2" },
      },
    });
  });

  it("reads exists_from: null at the 判定 door as 「从头就在」, not as 「没提这一头」", () => {
    // 这一层和 `merge` 那一层各有一份 `hasFrom`，两份都写着同一条规则：`null` 是真值，
    // 「给没给这个键」要用 `in` 判。合同表只喂 `merge`，所以判定这一份得自己有人守——
    // 改成拿值判（`payload[k] != null`），这一条会变成「我暂时不认识」，作者点了
    // 「它其实从头就在」之后屏幕上什么也不会发生，而合同表整张还是绿的。
    const fromT2 = timeWork({
      cardExistence: (kind, id) =>
        kind === "concept" && id === "k1" ? { existsFrom: "t2", existsUntil: null } : undefined,
    });
    const proposal = existenceItem({
      payload: { exists_from: null },
      base: { exists: true, kind: "concept", id: "k1", exists_from: "t2", exists_until: null },
    });

    expect(assess(proposal, fromT2)).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: { exists_from: { label: "起于", value: "第二天" } },
        after: { exists_from: { label: "起于", value: null } },
      },
      apply: {
        to: "cardExistence",
        cardKind: "concept",
        id: "k1",
        patch: { existsFrom: null },
      },
    });
  });

  it("takes card.existence through the table at the 合并 door", () => {
    // 判据 2 的第二条。
    expect(
      mergeChange(
        "card.existence",
        {},
        { exists_from: "t2" },
        { exists_from: null, exists_until: null },
      ),
    ).toEqual({ merged: { exists_from: "t2", exists_until: null } });
  });

  it("takes card.existence through the table at the 折叠 door", () => {
    // 判据 2 的第三条。
    const fold = foldChanges([existenceItem()], timeWork());

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    const spot = structuralSpot(fold);
    expect(spot.where).toEqual({ to: "cardExistence", cardKind: "concept", id: "k1" });
    expect(spot.after).toEqual({ exists_from: { label: "起于", value: "第二天" } });
  });

  it("reads which card it is from base, never from the AI's own target", () => {
    // 和 `card.description` 一字不差的理由：`base.kind` 是后端按 id 反查出来的真身，
    // `target.kind` 是 AI 自报的。target 里写着 relation 也不作数。
    const verdict = assess(existenceItem({ target: { kind: "relation", id: "别的卡" } }), timeWork());
    if (verdict.outcome !== "ready") throw new Error("应当是 ready");

    expect(verdict.apply).toMatchObject({ to: "cardExistence", cardKind: "concept", id: "k1" });
  });

  it("has every structural row report its own key when it turns a proposal down", () => {
    // 和四种旧 kind 那一条同形：表的键是这一层唯一写着 kind 名字的地方，
    // 每一支判定说「我暂时不认识」时还得自报是哪一种。
    for (const kind of STRUCTURAL_KINDS) {
      expect(assess(item({ kind, target: {}, payload: {}, base: {} }), timeWork())).toEqual({
        outcome: "unrecognised",
        kind,
      });
    }
  });

  it("keeps the two families' machines from covering for each other", () => {
    // 正文那一族的 kind 走到 `mergeChange` 是 unrecognised，反方向（`transform`）也一样。
    // 两族的机器互相兜底，一条提议就会被错的那一族处理，理由对得上、路径全错。
    expect(mergeChange("text.replace", { chapter_id: "c1" }, { text: "甲" }, {})).toEqual({
      skip: "unrecognised",
    });
    expect(transform("time.point.rename", { id: "t1" }, { title: "甲" }, "那一夜")).toEqual({
      skip: "unrecognised",
    });
  });
});

describe("结构族 · 改写那张表和注册表对得上", () => {
  it("lists every 正文族 kind in PROPOSED_KEY and no 结构族 one", () => {
    // §3.8。两张表按 kind 逐行配对，而 kind 的名字只写在注册表的键上。
    // 「表少了一行」（正文族的新 kind 改写不回去）和「表多了一行」（结构族被硬塞进
    // 一个「新样子」字段，`withProposedText` 会把一条移动提议写成半条）都在这里红。
    const payload = { text: "甲", description: "甲", title: "甲" };
    for (const { kind, shape } of changeKinds()) {
      expect([kind, proposedText(kind, payload) !== null]).toEqual([kind, shape === "text"]);
    }
  });

  it("hands 结构族 no rewrite route at all", () => {
    // `withProposedText` 也得一起闭嘴：给它硬编一个键，作者一改写，存回后端的是
    // 半条移动提议。
    expect(withProposedText("time.point.move", { parent_id: "p1", after_id: "t3" }, "甲")).toBeNull();
  });
});

/* ==========================================================================
 * 计划树族与关系族：同一台机器上的另外两族
 * ========================================================================== */

/**
 * 一小棵计划树。`l1` 的顶层顺排 `n1`、`n2`、`n4`，`n3` 挂在 `n1` 底下；
 * `n9` 在**另一根脉络** `l2` 的顶层——两根脉络的顶层 `parent_id` 都是 `null`，
 * 「只比上级」的落点检查正是在它身上露馅。
 */
function planNodeAt(
  one: Partial<PlanNodeNow> & { id: string; title: string },
): PlanNodeNow {
  return { lineId: "l1", body: "", parentId: null, afterId: null, textRefs: [], timePointId: null, ...one };
}

/** 缺省回 `undefined`（= 这条节点查不到），理由与 `timeline` / `cardsAt` 一字不差。 */
function planTree(nodes: PlanNodeNow[]): WorkText["planNode"] {
  const table = new Map(nodes.map((one) => [one.id, one]));
  return (id) => table.get(id);
}

const NODES = [
  planNodeAt({ id: "n1", title: "沈砚入巡夜司", body: "以夜试入职。" }),
  planNodeAt({ id: "n2", title: "青绫私信", afterId: "n1" }),
  planNodeAt({ id: "n4", title: "当众揭穿", afterId: "n2" }),
  planNodeAt({ id: "n3", title: "名册第三十七行", parentId: "n1" }),
  planNodeAt({ id: "n9", title: "北衙抄档旧事", lineId: "l2" }),
];

function relationAt(
  one: Partial<RelationNow> & { id: string; type: string },
): RelationNow {
  return { aId: "k1", bId: "k5", value: "", directed: true, description: "", ...one };
}

function relationTable(cards: RelationNow[]): WorkText["relation"] {
  const table = new Map(cards.map((one) => [one.id, one]));
  return (id) => table.get(id);
}

const RELATIONS = [
  relationAt({ id: "r1", type: "人物关系", value: "怀疑", description: "沈砚只见过墨点，还不知道有这个人。" }),
];

/**
 * 时间轴 + 计划树 + 关系 + 三张概念卡。
 *
 * 概念卡是拿 `cardTextAt` 喂的：这一层没有专门的概念查表，`conceptExists` 问的就是
 * 那一张（见它上面那段注释）。
 */
/** 两根脉络。`l9` 不在里面——「脉络已经删了」那一档要有东西可查不到。 */
const LINES: Record<string, string> = { l1: "主线", l2: "北衙旧案" };
/** 三张概念卡。`k9` 不在里面，同上。 */
const CARDS: Record<string, string> = { k1: "沈砚", k2: "巡夜司", k5: "程录事" };

/** 一张「线 id → 线名」表查成 `StoryLineNow`：表的先后就是线的先后，颜色一律界面那一色，线下没有节点。 */
function lineNow(table: Record<string, string>, id: string): StoryLineNow | undefined {
  const title = table[id];
  if (title === undefined) return undefined;
  const order = Object.keys(table);
  const at = order.indexOf(id);
  return { id, title, color: "#5b8def", afterId: at <= 0 ? null : order[at - 1], siblings: order, nodeCount: 0 };
}

function treeWork(overrides: Partial<WorkText> = {}): WorkText {
  return timeWork({
    planNode: planTree(NODES),
    relation: relationTable(RELATIONS),
    storyLine: (id) => lineNow(LINES, id),
    concept: (id) => (CARDS[id] === undefined ? undefined : { id, title: CARDS[id], type: "人物" }),
    cardTextAt: cardsAt({
      "concept:k1@": "巡夜司夜官。",
      "concept:k2@": "南衙下属，掌夜巡与火盗。",
      "concept:k5@": "北衙录事。",
    }),
    ...overrides,
  });
}

/** 后端在提议那一刻就铸好的那个 ULID。 */
const MINTED = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

/** 往 `l1` 顶层、`n1` 后面插一条新节点。 */
function planAddItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "pa1",
    variantGroup: "g-pa1",
    kind: "plan.node.add",
    target: { line_id: "l1", parent_id: null, after_id: "n1" },
    payload: { id: MINTED, title: "新节点", body: "正文" },
    base: { siblings: [{ id: "n1", title: "沈砚入巡夜司" }] },
    ...overrides,
  });
}

function planRemoveItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "pr1",
    variantGroup: "g-pr1",
    kind: "plan.node.remove",
    target: { id: "n2" },
    payload: {},
    base: { exists: true, id: "n2", title: "青绫私信", descendants: 0, text_ref_count: 1 },
    ...overrides,
  });
}

/**
 * 把 `n4` 从 `n2` 后面挪到 `n1` 后面。
 *
 * `target.after_id` 是**故意写错**的那一格：这一族的「挪到哪儿」只在 `payload` 上，
 * `target` 回答的是「挪哪一条」。合同用例 `plan-node/move-keeps-after-id` 同形。
 */
function planMoveItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "pm1",
    variantGroup: "g-pm1",
    kind: "plan.node.move",
    target: { id: "n4", after_id: "写错的那一格" },
    payload: { after_id: "n1" },
    base: { exists: true, parent_id: null, after_id: "n2" },
    ...overrides,
  });
}

/**
 * 新形状的 `plan.node.move`（作者 10-07）：payload 三格总带。缺省是「`n4` 挪到 `l2` 顶层、排在 `n9` 后面」（跨线），`base` 记的是它现在
 * 那一处（`l1` 顶层、`n2` 后面）。
 */
function planSpotItem(
  spot: { line_id: string; parent_id: string | null; after_id: string | null } = { line_id: "l2", parent_id: null, after_id: "n9" },
  overrides: Partial<ChangeItemView> = {},
): ChangeItemView {
  return planMoveItem({
    target: { id: "n4" },
    payload: spot,
    base: { exists: true, line_id: "l1", parent_id: null, after_id: "n2" },
    ...overrides,
  });
}

/** `plan.node.fields`（第 45 类，作者 10-07）：缺省是「把 `n2` 的标题改成『青绫密信』」。 */
function planFieldsItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "pf1",
    variantGroup: "g-pf1",
    kind: "plan.node.fields",
    target: { id: "n2" },
    payload: { title: "青绫密信" },
    base: { exists: true, title: "青绫私信", timePointId: null },
    ...overrides,
  });
}

function relationAddItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ra1",
    variantGroup: "g-ra1",
    kind: "relation.add",
    target: { a_id: "k1", b_id: "k2" },
    // 作者 10-06 起的形状：`type` 是分类、`value` 是线上的字（spec-card-categories）。
    payload: { id: MINTED, type: "人物关系", value: "隶属", description: "沈砚受其旧例约束。", directed: true },
    base: { a_id: "k1", a_title: "沈砚", b_id: "k2", b_title: "巡夜司" },
    ...overrides,
  });
}

function relationRemoveItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "rr1",
    variantGroup: "g-rr1",
    kind: "relation.remove",
    target: { id: "r1" },
    payload: {},
    base: {
      exists: true,
      id: "r1",
      a_id: "k1",
      b_id: "k5",
      // 作者 10-06 起的形状：`type` 是分类、`value` 是线上的字（老提议没有 `value`，见下面「迁移之前记下的老提议」那一条）。
      type: "人物关系",
      value: "怀疑",
      description: "沈砚只见过墨点，还不知道有这个人。",
    },
    ...overrides,
  });
}

describe("计划树族 · id 翻成名字，翻哪一张表由这一族说了算", () => {
  it("reads a plan node's after_id out of the plan tree, never out of the 时刻 table", () => {
    // 判据 5。两族的键名是撞的：`after_id` 在时刻那三种里存的是时刻 id，在计划树这三
    // 种里存的是计划节点 id。作品里恰好有一条 id 也叫 `n1` 的时刻——**「先查时刻、
    // 查不到再查计划节点」**的写法会在这里把那一行渲染成时刻的标题：不报错、不留痕，
    // 屏幕上那一行看着完全正常，而它说的是另一样东西。
    const collided = treeWork({
      timePoint: timeline([...POINTS, point({ id: "n1", title: "同名的那条时刻" })]),
    });
    const detail = structuralDetail(assess(planMoveItem(), collided));

    expect(detail.after).toEqual({
      after_id: { label: "排在谁后面", value: "沈砚入巡夜司" },
    });
    expect(detail.before).toEqual({
      after_id: { label: "排在谁后面", value: "青绫私信" },
    });
  });

  it("keeps the 时刻 family reading the 时刻 table when a plan node shares that id", () => {
    // 同一条判据的另一半：撞号时时刻那一族要照旧读时刻表。只留上面一句的话，
    // 把两张表整个调个个儿只红一处，另一族会安静地跟着错。
    const collided = treeWork({
      planNode: planTree([...NODES, planNodeAt({ id: "t3", title: "同名的那条计划节点" })]),
    });
    const detail = structuralDetail(assess(moveItem(), collided));

    expect(detail.after).toEqual({
      parent_id: { label: "上级", value: "第一章" },
      after_id: { label: "排在谁后面", value: "第三刻" },
    });
  });

  it("labels the plan family's own fields the way the author reads them", () => {
    const detail = structuralDetail(assess(planAddItem(), treeWork()));

    expect(detail.after).toEqual({
      /*
        ~~`id` 这一行摆的是**原样的 ULID**……屏幕上多一行乱码是认了的代价~~
        ——2026-09-20 作者不认这个代价：「id部分不重要，可以删去不显示」。那一行整行
        撤掉了（`facesOf` 里 `key === "id"` 那一跳），所以这里也不该再有它。

        **它只是不画，不是不发**：提议的载荷走的是另一条路，采纳时照旧按那个 id 建。
      */
      // `line_id` **翻成脉络的标题**（2026-09-20 补上 `WorkText.storyLine` 那一张）。
      // 它仍然不在 `PLAN_ID_FIELDS` 里——那一张查的是计划节点，两族各查各的。
      line_id: { label: "所属脉络", value: "主线" },
      after_id: { label: "排在谁后面", value: "沈砚入巡夜司" },
      title: { label: "标题", value: "新节点" },
      body: { label: "正文", value: "正文" },
    });
    // `parent_id` 那一行不在：顶层的「前」「后」都是 `null`，没变的字段不摆。
    expect("parent_id" in detail.after).toBe(false);
  });

  it("shows 有向 as 是 / 否 instead of leaving that row blank on both sides", () => {
    // 布尔要单说一句：不说的话它掉进 `renderValue` 最后那个 `null`，于是「有向」那一行
    // 两侧都是空的——一次真的改动在屏幕上长成了没有改动。
    const yes = structuralDetail(assess(relationAddItem(), treeWork()));
    expect(yes.after.directed).toEqual({ label: "有向", value: "是" });
    // ~~`{ label: "关系", value: "隶属" }`~~：分类、值两格分开（作者 10-06）。
    expect(yes.after.type).toEqual({ label: "分类", value: "人物关系" });
    expect(yes.after.value).toEqual({ label: "值", value: "隶属" });
    // 两端**翻成那两张概念卡现在的标题**（2026-09-20 补上 `WorkText.concept` 那一张）。
    // ~~这一层没有概念卡的标题，翻不了就原样摆~~——那条理由成立，办法是**再加一张表**，
    // 不是拿 `cardTextAt` 的描述去冒充名字。
    expect(yes.after.a_id).toEqual({ label: "两端", value: "沈砚" });
    expect(yes.after.b_id).toEqual({ label: "两端", value: "巡夜司" });

    const no = structuralDetail(
      assess(
        relationAddItem({ payload: { id: MINTED, type: "隶属", description: "d" } }),
        treeWork(),
      ),
    );
    expect(no.after.directed).toEqual({ label: "有向", value: "否" });
  });
});

/**
 * 「所属脉络」和关系那两端**翻成名字**（作者 2026-09-20：「**id 和所属脉络都是乱码**，
 * 可能是章的 id，但是给我的信息为 0，我希望显示的是原本的章信息」）。
 *
 * `bc3e270` 治了「id」那一半（卡上不再摆这条记录自己的 id）；这一组是欠着的另一半
 * ——那之后作者还一直看得见一串脉络 id。
 */
describe("结构族 · 那几个 id 翻成名字", () => {
  const lineRow = (one: ChangeItemView) => {
    const verdict = assess(one, treeWork());
    if (verdict.outcome === "missing") {
      if (verdict.detail.of !== "structural") throw new Error("不是结构族的 detail");
      return verdict.detail.after.line_id;
    }
    return structuralDetail(verdict).after.line_id;
  };
  /**
   * 「两端」那两行摆的是什么。
   *
   * **不走 `structuralDetail`**：一端查不到时整条判的是 `missing`（那是对的——落点不在
   * 书里），而 `missing` 那一档照样摆得出「本来想建成什么样」。这一组问的是那两行的
   * 字面，两档都要问得到。
   */
  const endsOf = (one: ChangeItemView) => {
    const verdict = assess(one, treeWork());
    if (verdict.outcome !== "ready" && verdict.outcome !== "missing") {
      throw new Error(`夹具坏了：判成了 ${verdict.outcome}`);
    }
    if (verdict.detail.of !== "structural") throw new Error("不是结构族的 detail");
    const after = verdict.detail.after;
    return [after.a_id?.value, after.b_id?.value];
  };

  it("脉络在：那一行摆的是脉络标题，不是 id", () => {
    expect(lineRow(planAddItem())).toEqual({ label: "所属脉络", value: "主线" });
    // 换一根，跟着换——只断一根的话，写死一个字符串也过得去。
    expect(lineRow(planAddItem({ target: { line_id: "l2", parent_id: null, after_id: null } })))
      .toEqual({ label: "所属脉络", value: "北衙旧案" });
  });

  it("脉络已经删了：摆的是 id，不是空白、也不是别族同 id 的名字", () => {
    /*
      **三件事要分得开**，所以断的是那个 id 本身：
      - 回空白 → 屏幕上那一行是空的，作者以为这条提议没说所属脉络；
      - 回别族的名字 → 更糟，它看着完全正常而说的是另一样东西；
      - 回 id → 作者至少知道「有这么一根，只是现在查不到了」。作者宁可看见 id。
    */
    expect(lineRow(planAddItem({ target: { line_id: "l9", parent_id: null, after_id: null } })))
      .toEqual({ label: "所属脉络", value: "l9" });
  });

  it("脉络那张表不许接到节点那张表上 —— 两族撞同一个 id 时会说成另一样东西", () => {
    /*
      **这一条是这一组的命门**（`IdFamily` 抬头那段规矩的实物判据）。喂一本「`l1` 这个 id
      在节点表里也查得到、而且叫别的名字」的书：`line_id` 那一行必须仍然是脉络那张表的
      答案「主线」。

      串族的那一版（`line_id` 去查 `planNode`）在这里报的是「一个撞名的节点」——不报错、
      不留痕，屏幕上那一行看着完全正常。
    */
    const crossed = treeWork({
      planNode: (id) =>
        id === "l1"
          ? { id: "l1", lineId: "l1", title: "撞了 id 的节点", body: "", parentId: null, afterId: null, textRefs: [], timePointId: null }
          : planTree(NODES)(id),
    });
    expect(structuralDetail(assess(planAddItem(), crossed)).after.line_id).toEqual({
      label: "所属脉络",
      value: "主线",
    });
  });

  it("关系两端：翻成那两张概念卡的标题；查不到那一端摆 id", () => {
    expect(endsOf(relationAddItem())).toEqual(["沈砚", "巡夜司"]);
    // `k9` 不在书里——那一端摆 id，另一端照旧是名字（**一端查不到不许把另一端也拖下水**）。
    expect(
      endsOf(relationAddItem({ target: { a_id: "k1", b_id: "k9" } })),
    ).toEqual(["沈砚", "k9"]);
  });

  it("别族那几个 id 字段不受影响", () => {
    /*
      补两张表是**加**，不是改：时刻那一族的「上级 / 排在谁后面」照旧查时刻表，计划树
      那一族的「排在谁后面」照旧查节点表。不断这一句的话，把 `LINE_ID_FIELDS` 写成
      `["line_id", "after_id"]`（让脉络表去接管节点那一格）也过得去。
    */
    const plan = structuralDetail(assess(planAddItem(), treeWork())).after;
    expect(plan.after_id).toEqual({ label: "排在谁后面", value: "沈砚入巡夜司" });
  });
});

describe("计划树族与关系族 · 判定交出去的那一手", () => {
  it("hands 采纳 the id the backend already minted, for both of the two adds", () => {
    // 判据 6 在判定层的那一半：`apply` 里必须带着提议那会儿铸好的那个 id。丢了它，
    // 同一轮里后面那条「把刚才那个节点的正文改成…」会落到一个不存在的节点上。
    const added = assess(planAddItem(), treeWork());
    if (added.outcome !== "ready") throw new Error("应当是 ready");
    expect(added.apply).toEqual({
      to: "planNodeAdd",
      id: MINTED,
      lineId: "l1",
      parentId: null,
      afterId: "n1",
      title: "新节点",
      body: "正文",
    });

    const related = assess(relationAddItem(), treeWork());
    if (related.outcome !== "ready") throw new Error("应当是 ready");
    expect(related.apply).toEqual({
      to: "relationAdd",
      id: MINTED,
      aId: "k1",
      bId: "k2",
      type: "人物关系",
      value: "隶属",
      directed: true,
      description: "沈砚受其旧例约束。",
    });
  });

  it("hands 采纳 只有 id 的那一手 for the other three", () => {
    // 判定层没有兄弟顺序，也不许有：`apply` 里存的是 `afterId`，不是槽号。
    const removed = assess(planRemoveItem(), treeWork());
    if (removed.outcome !== "ready") throw new Error("应当是 ready");
    expect(removed.apply).toEqual({ to: "planNodeRemove", id: "n2" });

    const moved = assess(planMoveItem(), treeWork());
    if (moved.outcome !== "ready") throw new Error("应当是 ready");
    // 老提议（只有 `after_id`）：线和上级是它现在那两个，判定层填进来（作者 10-07 起接线层只剩一条 `movePlanNode`）。
    expect(moved.apply).toEqual({ to: "planNodeMove", id: "n4", lineId: "l1", parentId: null, afterId: "n1" });

    const unrelated = assess(relationRemoveItem(), treeWork());
    if (unrelated.outcome !== "ready") throw new Error("应当是 ready");
    expect(unrelated.apply).toEqual({ to: "relationRemove", id: "r1" });
  });

  it("hands 采纳 an empty 正文 when the proposal never mentioned one", () => {
    // `apply` 这一格是 `?? ""`，而 `merge` 那一格是**键在不在**——两处故意不同：
    // `session.updateNode` 收的必须是一段字，一条节点的正文没有「不存在」这一态。
    const verdict = assess(planAddItem({ payload: { id: MINTED, title: "新节点" } }), treeWork());
    if (verdict.outcome !== "ready") throw new Error("应当是 ready");
    expect(verdict.apply).toEqual({
      to: "planNodeAdd",
      id: MINTED,
      lineId: "l1",
      parentId: null,
      afterId: "n1",
      title: "新节点",
      body: "",
    });
  });

  it("does not recognise a 关系 that would connect a card to itself", () => {
    expect(assess(relationAddItem({ target: { a_id: "k1", b_id: "k1" } }), treeWork())).toEqual({
      outcome: "unrecognised",
      kind: "relation.add",
    });
  });
});

describe("计划树族 · 落点是「脉络 + 上级」两件事", () => {
  it("lands a new node on every layer that is really there", () => {
    // 这一条同时钉住**不许复用时间轴那个 `landingExists`**：那一个查的是
    // `work.timePoint`，拿它来查计划树的落点，一个好好的落点会被判成「目标已经找不到」，
    // 采纳按钮压根不会亮。三种落法各一句：顶层排在某条后面、挂在某条底下、另一根脉络。
    expect(assess(planAddItem(), treeWork()).outcome).toBe("ready");
    expect(
      assess(
        planAddItem({ target: { line_id: "l1", parent_id: "n1", after_id: "n3" } }),
        treeWork(),
      ).outcome,
    ).toBe("ready");
    expect(
      assess(
        planAddItem({ target: { line_id: "l2", parent_id: null, after_id: null } }),
        treeWork(),
      ).outcome,
    ).toBe("ready");
  });

  it("says 目标已经找不到 when the after_id sits on another 脉络", () => {
    // 判据 4。`n9` 在 `l2` 的顶层，落点却说「`l1` 的顶层、排在 `n9` 后面」。两根脉络的
    // 顶层 `parent_id` 都是 `null`，**只比上级**的实现在这里会绿——然后 `planPositionAfter`
    // 算不出槽号，作者点下去屏幕上一个字都不变。
    expect(
      assess(
        planAddItem({ target: { line_id: "l1", parent_id: null, after_id: "n9" } }),
        treeWork(),
      ).outcome,
    ).toBe("missing");
  });

  it("says 目标已经找不到 when the after_id sits under another 上级", () => {
    // 同一道门的另一半：`n3` 挂在 `n1` 底下，落点却说「顶层、排在 `n3` 后面」。
    expect(
      assess(
        planAddItem({ target: { line_id: "l1", parent_id: null, after_id: "n3" } }),
        treeWork(),
      ).outcome,
    ).toBe("missing");
  });

  it("says 目标已经找不到 when the 上级 itself is gone", () => {
    expect(
      assess(
        planAddItem({ target: { line_id: "l1", parent_id: "n404", after_id: null } }),
        treeWork(),
      ).outcome,
    ).toBe("missing");
  });

  it("offers no 前 side at all for a 找不到 add, instead of an invented blank record", () => {
    // §8.8 末段，和时刻那一族一字不差的理由：它还不存在，「它现在是什么样」就没有答案。
    const verdict = assess(
      planAddItem({ target: { line_id: "l1", parent_id: null, after_id: "n404" } }),
      treeWork(),
    );
    if (verdict.outcome !== "missing") throw new Error("上一条已经守了这个");
    if (verdict.detail.of !== "structural") throw new Error("应当是结构族的 missing");

    expect("before" in verdict.detail).toBe(false);
    expect(verdict.detail.after.title).toEqual({ label: "标题", value: "新节点" });
    // 落点已经不在，`after_id` 翻不出名字就原样摆——**不回 `null`**：`null` 在这一层
    // 是「排在最前」，拿它当「查不到」用，两件事在屏幕上就分不开了。
    expect(verdict.detail.after.after_id).toEqual({ label: "排在谁后面", value: "n404" });
  });

  it("says 目标已经找不到 when a move's after_id is not in that node's own layer", () => {
    // 移动那一条读的是**这条节点自己现在的**脉络与上级（`target` 那一格不作数）：
    // `n3` 在 `n1` 底下、`n4` 在顶层，「排在 `n3` 后面」不是 `n4` 那一层的一个位置。
    expect(assess(planMoveItem({ payload: { after_id: "n3" } }), treeWork()).outcome).toBe(
      "missing",
    );
  });

  it("lets a move to the very front of its layer land", () => {
    // `after_id: null` 是「排到这一层最前」，是一个真的要写的值，不是「没提这个字段」。
    const verdict = assess(planMoveItem({ payload: { after_id: null } }), treeWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    expect(verdict.apply).toEqual({ to: "planNodeMove", id: "n4", lineId: "l1", parentId: null, afterId: null });
  });

  it("says 目标已经找不到 when one of a new 关系's two endpoints is gone", () => {
    // 后端在提议那一刻拿两端的存在性当门（`InvalidTarget`），这里是同一道门在采纳那一刻
    // 再问一遍：`k2` 是提议之后被作者删掉的，这一条就无处可落。
    const gone = treeWork({ cardTextAt: cardsAt({ "concept:k1@": "巡夜司夜官。" }) });

    expect(assess(relationAddItem(), gone).outcome).toBe("missing");
  });
});

describe("计划树族与关系族 · 漂移逐字段比 base 与现值", () => {
  it("calls a removal 已变 when the author renamed that node after the proposal", () => {
    const renamed = treeWork({
      planNode: planTree([
        ...NODES.filter((one) => one.id !== "n2"),
        planNodeAt({ id: "n2", title: "作者改过的名字", afterId: "n1" }),
      ]),
    });
    const verdict = assess(planRemoveItem(), renamed);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("标题");
  });

  it("calls a move 已变 when the author already moved that node into another 上级", () => {
    const moved = treeWork({
      planNode: planTree([
        ...NODES.filter((one) => one.id !== "n4"),
        planNodeAt({ id: "n4", title: "当众揭穿", parentId: "n1", afterId: "n3" }),
      ]),
    });
    // 落点得对着**它现在那一层**给：`n3` 和 `n4` 现在都在 `n1` 底下，这一条是落得下去
    // 的——不然先撞上「目标已经找不到」那道门，这一句就问不到漂移。
    const verdict = assess(planMoveItem({ payload: { after_id: "n3" } }), moved);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("上级");
  });

  it("calls a move 已变 when only its place among its siblings moved", () => {
    // 两句比较各守各的一半，删掉任意一句都得有人红。
    const reordered = treeWork({
      planNode: planTree([
        ...NODES.filter((one) => one.id !== "n4"),
        planNodeAt({ id: "n4", title: "当众揭穿", afterId: "n1" }),
      ]),
    });
    const verdict = assess(planMoveItem({ payload: { after_id: null } }), reordered);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("排在谁后面");
  });

  it("never calls an add 已变 just because a sibling appeared next to it", () => {
    // ⚠ `base.siblings` 记的是提议那会儿那一层有谁，**这一层一个字都不许读**。拿它判
    // 漂移，作者每加一条计划节点就会让一批还没采纳的提议集体喊冲突。
    const grown = treeWork({
      planNode: planTree([...NODES, planNodeAt({ id: "n5", title: "后来加的", afterId: "n4" })]),
    });

    expect(assess(planAddItem(), grown).outcome).toBe("ready");
  });

  it("calls a 关系 removal 已变 when its 关系 itself changed", () => {
    // 关系没有标题，`type` 是这条卡上唯一一个「改了之后这还是不是 agent 说的那一条」
    // 会变的字段。作者 10-06 起 `type` 是分类（~~「关系」~~），线上的字另起一格 `value`。
    const retyped = treeWork({ relation: relationTable([relationAt({ id: "r1", type: "师徒" })]) });
    const verdict = assess(relationRemoveItem(), retyped);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("分类");
  });

  it("迁移之前记下的老提议（base 里没有 `value`）：那时的 `type` 是线上的字，拿它比现在的值，不比分类", () => {
    const legacyBase = { exists: true, id: "r1", a_id: "k1", b_id: "k5", type: "怀疑", description: "沈砚只见过墨点，还不知道有这个人。" };
    // 迁移之后：分类空着、值是「怀疑」——同一条关系，不算已变。
    const migrated = treeWork({ relation: relationTable([relationAt({ id: "r1", type: "", value: "怀疑" })]) });
    expect(assess(relationRemoveItem({ base: legacyBase }), migrated).outcome).toBe("ready");
    // 线上的字变了才算。
    const revalued = treeWork({ relation: relationTable([relationAt({ id: "r1", type: "", value: "师徒" })]) });
    const verdict = assess(relationRemoveItem({ base: legacyBase }), revalued);
    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("值");
  });

  it("calls a 关系 removal 已变 when the word on its line changed (提议记了 `value` 时)", () => {
    const base = relationRemoveItem().base;
    const revalued = treeWork({
      relation: relationTable([relationAt({ id: "r1", type: String(base["type"]), value: "师徒" })]),
    });
    const verdict = assess(relationRemoveItem({ base: { ...base, value: "怀疑" } }), revalued);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("值");
  });

  it("does not cry drift over a 关系's description", () => {
    // `description` 改了不改变它是哪一条——和「比你要覆盖的那一段」同一条口径。
    const rewritten = treeWork({
      relation: relationTable([relationAt({ id: "r1", type: "人物关系", value: "怀疑", description: "作者后来补的。" })]),
    });

    expect(assess(relationRemoveItem(), rewritten).outcome).toBe("ready");
  });
});

describe("折叠 · 这两族各自的「同一处」", () => {
  it("shows a move and a removal of the same node as one place", () => {
    // 判据 3 在折叠层的样子：分组键是**族别 + 被改记录的 id**，`plan.node.move` 与
    // `plan.node.remove` 共用一个 `locate`。删除吞掉排在它前面的一切，屏幕上只剩
    // 「整条 → 删除」——`merge` 改成把字段清空的话，这里会摊出一条没有名字的节点。
    const fold = foldChanges(
      [
        planMoveItem(),
        planRemoveItem({ target: { id: "n4" }, base: { exists: true, id: "n4", title: "当众揭穿" } }),
      ],
      treeWork(),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(1);
    const spot = structuralSpot(fold);
    expect(spot.where).toEqual({ to: "planNode", id: "n4" });
    expect(spot.steps.map((step) => step.itemId)).toEqual(["pm1", "pr1"]);
    expect(Object.keys(spot.after)).toEqual(["removed"]);
    expect(spot.before).toEqual({ removed: { label: "整条", value: "当众揭穿" } });
  });

  it("names a 关系 by its 关系, because a 关系 has no title", () => {
    // `NAME_FIELD` 那张表：删除那一行的「前」摆的是这条记录**叫什么**，各族拿的字段
    // 不同。关系那一族拿 `title` 的话，这一行永远是空的。
    const fold = foldChanges([relationRemoveItem()], treeWork());

    expect(fold.skipped).toEqual([]);
    const spot = structuralSpot(fold);
    expect(spot.where).toEqual({ to: "relation", id: "r1" });
    expect(spot.before).toEqual({ removed: { label: "整条", value: "怀疑" } });
    expect(spot.after).toEqual({ removed: { label: "整条", value: "删除" } });
  });

  it("keeps two 新节点 apart even when they land in the very same spot", () => {
    // 判据 2 的前一半。两条 `add` 是**两条不同的新节点**，落点一样也不是同一处：
    // `group: "shared"` 会把它们叠成一条谁也没提议过的记录（甲的标题配乙的正文）。
    const fold = foldChanges(
      [
        planAddItem({
          id: "pa1",
          variantGroup: "g-pa1",
          payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FA1", title: "甲", body: "甲的正文" },
        }),
        planAddItem({
          id: "pa2",
          variantGroup: "g-pa2",
          payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FA2", title: "乙", body: "乙的正文" },
        }),
      ],
      treeWork(),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(2);
    expect(structuralSpot(fold, 0).after.title.value).toBe("甲");
    expect(structuralSpot(fold, 0).after.body.value).toBe("甲的正文");
    expect(structuralSpot(fold, 1).after.title.value).toBe("乙");
    expect(structuralSpot(fold, 1).where).toEqual({
      to: "planNodeAdd",
      lineId: "l1",
      parentId: null,
      afterId: "n1",
    });
  });

  it("keeps two 新关系 apart even when they hang between the very same two cards", () => {
    // 判据 2 的后一半：同两端之间提两条关系（「师徒」和「仇敌」）是两条。
    const fold = foldChanges(
      [
        relationAddItem({
          id: "ra1",
          variantGroup: "g-ra1",
          payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FA1", type: "师徒", description: "甲" },
        }),
        relationAddItem({
          id: "ra2",
          variantGroup: "g-ra2",
          payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FA2", type: "仇敌", description: "乙" },
        }),
      ],
      treeWork(),
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(2);
    expect(structuralSpot(fold, 0).after.type.value).toBe("师徒");
    expect(structuralSpot(fold, 1).after.type.value).toBe("仇敌");
    expect(structuralSpot(fold, 1).where).toEqual({
      to: "relationAdd",
      aId: "k1",
      bId: "k2",
    });
  });

  it("keeps a 时刻 and a plan node that share an id in two different places", () => {
    // 分组键上那个族别前缀（`time:` / `plan:`）就是这一条。去掉前缀，撞号的两条会被
    // 折成一处：屏幕上一条时刻的改名和一条计划节点的删除长成同一件事。
    const collided = treeWork({
      timePoint: timeline([...POINTS, point({ id: "n2", title: "同名的那条时刻" })]),
    });
    const fold = foldChanges(
      [
        renameItem({
          target: { id: "n2" },
          base: { exists: true, title: "同名的那条时刻", description: "" },
        }),
        planRemoveItem(),
      ],
      collided,
    );

    expect(fold.skipped).toEqual([]);
    expect(fold.spots).toHaveLength(2);
    expect(structuralSpot(fold, 0).where).toEqual({ to: "timePoint", id: "n2" });
    expect(structuralSpot(fold, 1).where).toEqual({ to: "planNode", id: "n2" });
  });
});

describe("计划树落点 · 顶层最前也必须有真实脉络", () => {
  it("does not treat a chapter id as a valid plan story-line landing", () => {
    const chapterId = "01M2X3G442MP7KRWJ0AWZA4871";
    const chapter = chapterNow({ id: chapterId, title: "少女只想过平静生活" });
    const current = treeWork({
      chapters: { [chapterId]: "结业前夕的伯伦私立学院。" },
      chapter: (id) => id === chapterId ? chapter : undefined,
    });
    expect(current.chapter(chapterId)).toEqual(chapter);
    expect(current.storyLine(chapterId)).toBeUndefined();
    const proposal = planAddItem({
      target: { line_id: chapterId, parent_id: null, after_id: null },
      base: { siblings: [] },
    });
    const verdict = assess(proposal, current);
    expect(foldChanges([proposal], current).spots).toEqual([]);

    expect(verdict.outcome).toBe("missing");
    expect("apply" in verdict).toBe(false);
  });

  it("still accepts a real story-line landing at the top", () => {
    const verdict = assess(
      planAddItem({ target: { line_id: "l1", parent_id: null, after_id: null } }),
      treeWork(),
    );

    expect(verdict.outcome).toBe("ready");
  });
});

describe("结构合并 · 计划树族只盖自己那几个字段", () => {
  it("writes what the proposal says, not what the record already said", () => {
    // 判据 1。`plan.node.add` 的 `merge` **不读 `before` 来决定写什么**——`before` 只
    // 原样带走。折叠层永远喂给它一份空记录（两条 add 各自一处），所以这一格只有这里
    // 有人守：写成 `title: str(before, "title") ?? title` 的实现在合同表上全绿。
    expect(
      mergeChange(
        "plan.node.add",
        { line_id: "l1", parent_id: null, after_id: "n1" },
        { id: MINTED, title: "新节点", body: "正文" },
        { title: "别人的标题", body: "别人的正文", note: "不认识的键也要原样留着" },
      ),
    ).toEqual({
      merged: {
        note: "不认识的键也要原样留着",
        id: MINTED,
        line_id: "l1",
        parent_id: null,
        after_id: "n1",
        title: "新节点",
        body: "正文",
      },
    });
  });

  it("keeps a body of null as null, because the backend keeps it too", () => {
    // `body` 用**键在不在**判，不是 `?? ""`：后端是 `payload.get("body", "")`，缺这个
    // 键才补空串。改回 `?? ""`，一条 `body: null` 会在这一侧变成空串、在后端留着
    // `None`——两份合出来的记录从此不是同一份，而合同表里没有这一条。
    expect(
      mergeChange(
        "plan.node.add",
        { line_id: "l1", parent_id: null, after_id: null },
        { id: MINTED, title: "新节点", body: null },
        {},
      ),
    ).toEqual({
      merged: {
        id: MINTED,
        line_id: "l1",
        parent_id: null,
        after_id: null,
        title: "新节点",
        body: null,
      },
    });
  });

  it("coerces 有向 the way the backend does, not with ===", () => {
    // 后端是 `bool(payload.get("directed", False))`。写成 `=== true` 的话，一个
    // `directed: 1` 会在这一侧收成 `false`、在后端收成 `True`——同一条提议两个答案。
    expect(
      mergeChange(
        "relation.add",
        { a_id: "k1", b_id: "k2" },
        { id: MINTED, type: "师徒", description: "描述", directed: 1 },
        {},
      ),
    ).toEqual({
      merged: {
        id: MINTED,
        a_id: "k1",
        b_id: "k2",
        type: "师徒",
        directed: true,
        description: "描述",
      },
    });
  });
});

/* ==========================================================================
 * 结构合并：合同用例逐条跑
 * ========================================================================== */

type StructuralCase = {
  id: string;
  why: string;
  kind: string;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  before: Record<string, unknown>;
  expected: { merged: Record<string, unknown> } | { skip: string };
};

type StructuralContract = { $comment: string[]; cases: StructuralCase[] };

const structuralContract = JSON.parse(structuralRaw) as StructuralContract;

/**
 * 同 `DECIDING`：用例表里**编码了一条决定**的那几条，点名而不是只数条数——
 * 只数条数的守卫挡不住「删一条再补一条无关的」。
 */
const STRUCTURAL_DECIDING = [
  "rename/empty-description-is-a-clearing",
  "rename/empty-title-is-not-a-rename",
  "rename/keeps-unknown-keys",
  "move/to-the-top-level",
  "move/to-the-front-of-its-layer",
  "move/without-after-id",
  "removed/rename-after-a-remove-does-not-land",
  "existence/null-until-means-still-there",
  "add/reads-the-position-from-target",
  "add/empty-title-is-not-an-add",
  "unknown-kind/is-never-guessed-as-structural",
  "text-kind/does-not-fall-through-to-structural",
  // 计划树与关系那两族各自编码了一条决定：新记录的 id 由后端铸、位置从 `target` 上读；
  // 移动读的是 `payload.after_id`（那一条的 `target.after_id` 是**故意写错**的）；
  // 删除写的是一面旗不是把字段清空；一条自己连自己的关系不认。
  "plan-node/add-keeps-id-and-position",
  "plan-node/move-keeps-after-id",
  "plan-node/remove-marks-the-node",
  "relation/add-keeps-type-and-endpoints",
  "relation/add-rejects-same-endpoint",
  "relation/remove-marks-removed",
];

/**
 * 结构族现在有几种。这张表在两处被用来「每一种都得有人跑到」，写死在各处的话，
 * 加了一种 kind 只补一处，另一处会安静地少查一种。
 */
const STRUCTURAL_KINDS = [
  "time.point.rename",
  "time.point.move",
  "time.point.remove",
  "card.existence",
  "time.point.add",
  "plan.node.add",
  "plan.node.remove",
  "plan.node.move",
  "relation.add",
  "relation.remove",
];

describe("结构合并 · 合同用例表", () => {
  it("still carries every structural case the two sides agreed on", () => {
    // 判据 7。用例表被清空之后，下面那组 it.each 会**一起消失**，而「一条测试都没有」
    // 和「测试全过」在报告里长得一模一样——这一条就是那个区别。
    // 下界钉在实际条数上，所以删掉**任意一条**也红，不是只有清空才红。
    expect(structuralContract.cases.length).toBeGreaterThan(0);
    expect(structuralContract.cases.length).toBeGreaterThanOrEqual(39);

    const ids = structuralContract.cases.map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of STRUCTURAL_DECIDING) expect(ids).toContain(id);

    // 每一种结构 kind 各要有人跑到；两种 skip 理由各要有人跑到。
    for (const kind of STRUCTURAL_KINDS) {
      expect(structuralContract.cases.some((one) => one.kind === kind)).toBe(true);
    }
    for (const reason of ["unrecognised", "removed"]) {
      expect(
        structuralContract.cases.some(
          (one) => "skip" in one.expected && one.expected.skip === reason,
        ),
      ).toBe(true);
    }
  });

  it("covers every 结构族 row in the registry", () => {
    // 「加一种 kind 是加一行」的另一半：加了行、没给用例，这里红。
    const kinds = new Set(structuralContract.cases.map((one) => one.kind));
    for (const { kind, shape } of changeKinds()) {
      if (shape === "structural") expect([kind, kinds.has(kind)]).toEqual([kind, true]);
    }
  });

  it.each(structuralContract.cases)("merge · $id", (entry) => {
    const got = mergeChange(entry.kind, entry.target, entry.payload, entry.before);
    if ("merged" in entry.expected) {
      // 比的是叠完之后那条记录的**完整**样子，不是「改到的那几个键」：
      // `before` 里没提到的键被弄丢了，只比补丁的断言看不出来。
      expect(got).toEqual({ merged: entry.expected.merged });
    } else {
      // 理由是载荷不是装饰：合并视图要把它写成一句给作者看的话。
      expect(got).toEqual({ skip: entry.expected.skip });
    }
  });
});

/* ==========================================================================
 * 稿子那一族：章、节拍、资料卡、守则（`design-proposal-cards.md`）
 * ========================================================================== */

function chapterNow(one: Partial<ChapterNow> & { id: string; title: string }): ChapterNow {
  return {
    volumeId: null,
    afterId: null,
    siblings: [one.id],
    hasBeats: false,
    hasTextRefs: false,
    beats: [],
    outline: "",
    ...one,
  };
}

/** 一本只有 `c1`「青绫纸」的书。 */
function chapterWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "青绫纸" }) : undefined),
    ...overrides,
  });
}

/** 一条把 `c1` 改名叫「夜巡」的提议，`base` 默认对齐现值，好让 `assess` 说 `ready`。 */
function renameChapterItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "cr1",
    variantGroup: "g-cr1",
    kind: "chapter.rename",
    target: { chapterId: "c1" },
    payload: { chapterId: "c1", title: "夜巡" },
    // 这一族的 base **没有 `exists` 那一格**（后端 `propose_chapter_rename` 给的就是这一个键）。
    base: { title: "青绫纸" },
    ...overrides,
  });
}

/**
 * 已经接上的那几类，各给一条**立得住**的提议和一本配得上的书。
 *
 * 一类一行。下面那条「十六类」的守卫拿它和合同里的名单对，所以接上一类却忘了往这里
 * 加一行，是那一条红，不是这一条。
 */
/** 一张资料卡现在的样子，只有被测的那几格值得写出来。 */
function materialNow(one: Partial<MaterialNow> & { id: string; title: string }): MaterialNow {
  return { useWhen: "", body: "", afterId: null, ...one };
}

/** 一本只有 `m1`「巡夜司规矩」的书，卡上两格都有字。 */
function materialWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    material: (id) =>
      id === "m1"
        ? materialNow({ id: "m1", title: "巡夜司规矩", body: "旧例照抄。", useWhen: "写值夜" })
        : undefined,
    ...overrides,
  });
}

/** 一条**只改「使用提示」**的提议，`base.before` 对齐现值，好让 `assess` 说 `ready`。 */
function editMaterialItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  const before = { body: "旧例照抄。", useWhen: "写值夜" };
  return item({
    id: "me1",
    variantGroup: "g-me1",
    kind: "material.edit",
    target: { materialId: "m1", fields: ["useWhen"] },
    payload: { materialId: "m1", before, after: { useWhen: "写值夜程序、报火旧例" } },
    base: { materialId: "m1", before },
    ...overrides,
  });
}

/** 一条「记进写作守则」的提议。payload 里的 `text` 是**未折空白的原文**（target 里那份折过）。 */
function addRuleItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "wr1",
    variantGroup: "g-wr1",
    kind: "writing.rule.add",
    target: { ruleId: "r1", text: "别写回忆杀。" },
    payload: { ruleId: "r1", text: "别写回忆杀。" },
    base: { exists: false, ruleId: "r1" },
    ...overrides,
  });
}

/** 样例书那两卷。 */
function volumeNow(id: string): VolumeNow | undefined {
  const table: Record<string, string> = { v1: "卷一 · 青绫", v2: "卷二 · 未名" };
  const title = table[id];
  if (title === undefined) return undefined;
  const order = Object.keys(table);
  const at = order.indexOf(id);
  return { id, title, outline: "", afterId: at <= 0 ? null : order[at - 1], siblings: order, chapterCount: 0 };
}

/**
 * 一本**有两卷**的书：卷一里有 `c1`，卷二里有 `c7`。
 *
 * 两卷是这一族的命门——「卷内槽号」和「全书第几章」只有在不止一卷时才不是同一个数。
 */
function chapterAddWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    volume: volumeNow,
    chapter: (id) =>
      id === "c1"
        ? chapterNow({ id: "c1", title: "入司", volumeId: "v1", siblings: ["c1"] })
        : id === "c7"
          ? chapterNow({ id: "c7", title: "旧档重启", volumeId: "v2", siblings: ["c7"] })
          : undefined,
    ...overrides,
  });
}

/** 一条「在卷二的 `c7` 后面新添一章」的提议。这一族的新添：`base` 是空的。 */
function addChapterItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ca1",
    variantGroup: "g-ca1",
    kind: "chapter.add",
    target: { volumeId: "v2", afterId: "c7" },
    payload: {
      chapterId: "c9",
      volumeId: "v2",
      afterId: "c7",
      title: "过渡",
      text: "夜里没有人说话。",
      outline: "把南市那条线收一收。",
    },
    base: {},
    ...overrides,
  });
}

/** 一条「排在 `m1` 后面新建一张资料卡」的提议。 */
function addMaterialItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ma1",
    variantGroup: "g-ma1",
    kind: "material.add",
    target: { materialId: "m9" },
    payload: {
      materialId: "m9",
      title: "南市火情备忘",
      body: "夜禁三刻落锁。",
      useWhen: "写火情",
      afterId: "m1",
    },
    base: { exists: false, materialId: "m9" },
    ...overrides,
  });
}

/**
 * 一本时间轴上有 `t1` / `t4` 两刻的书。`card.add` 这一族只拿它问一件事：在场区间指名
 * 道姓的那一头**还在不在树上**。
 */
function cardAddWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    timePoint: (id) =>
      id === "t1"
        ? { id: "t1", kind: "point", title: "入司夜", description: "", parentId: null, afterId: null }
        : id === "t4"
          ? { id: "t4", kind: "point", title: "南市火后", description: "", parentId: null, afterId: "t1" }
          : undefined,
    ...overrides,
  });
}

/**
 * 一条「新建一张人物卡」的提议。
 *
 * **payload 是 snake_case**，照后端 `propose_card_tool` 的 `add` 那一支原样摆
 * （`{id, title, type, description, exists_from, exists_until}`）——这一族只有它这样，
 * 照另外十五类写驼峰的话 `assess` 一格都读不到，整条判成「我暂时不认识」。
 * `target` 是 `{kind: "concept", id}`，`base` 是 `{}`（新建，没有旧值）。
 */
function addCardItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "kc1",
    variantGroup: "g-kc1",
    kind: "card.add",
    target: { kind: "concept", id: "k9" },
    payload: {
      id: "k9",
      title: "程录事",
      type: "人物",
      description: "巡夜司的录事，管名册。",
      exists_from: "t1",
      exists_until: null,
    },
    base: {},
    ...overrides,
  });
}

/**
 * 「改分类 / 改值」（`card.fields`，作者 10-06，第 44 类）：照后端 `propose_card_type` / `propose_relation_value` 记下的形状——
 * payload ⊆ `{cardType, value, description}`（驼峰），base `{exists, kind, id, cardType, description}`，关系另有 `value`。
 * 缺省是一张概念卡从「人物」换成有模板的「势力」：正文还是「人物」的模板原样，后端把「势力」的模板一起放进了这一条。
 */
function cardFieldsItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "cf1",
    variantGroup: "g-cf1",
    kind: "card.fields",
    target: { kind: "concept", id: "k1" },
    payload: { cardType: "势力", description: "宗旨：\n人手：" },
    base: { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "外貌：\n性格：" },
    ...overrides,
  });
}

/** 改关系线上的字：「沈砚 →怀疑→ 程录事」改成「猜忌」，payload 只有 `value`。 */
function relationValueItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return cardFieldsItem({
    target: { kind: "relation", id: "rel1" },
    payload: { value: "猜忌" },
    base: { exists: true, kind: "relation", id: "rel1", cardType: "", value: "怀疑", description: "" },
    ...overrides,
  });
}

function cardFieldsWork(overrides: Partial<WorkText> = {}): WorkText {
  const titles: Record<string, string> = { k1: "沈砚", k2: "程录事" };
  return work({
    concept: (id) => (titles[id] === undefined ? undefined : { id, title: titles[id], type: id === "k1" ? "人物" : "" }),
    relation: (id) =>
      id === "rel1" ? { id, aId: "k1", bId: "k2", type: "", value: "怀疑", directed: true, description: "" } : undefined,
    cardTextAt: cardsAt({ "concept:k1@": "外貌：\n性格：", "concept:k2@": "", "relation:rel1@": "" }),
    ...overrides,
  });
}

describe("改设定卡的几格（card.fields）· 判定", () => {
  it("换分类连同模板正文：ready，照原样往下写（不补、不再套一遍模板），卡上两行「分类」「描述」", () => {
    const verdict = assess(cardFieldsItem(), cardFieldsWork());
    expect(verdict).toMatchObject({
      outcome: "ready",
      apply: { to: "cardFields", cardKind: "concept", id: "k1", patch: { cardType: "势力", description: "宗旨：\n人手：" } },
    });
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应该是几格字段");
    expect(verdict.detail.before).toEqual({
      cardType: { label: "分类", value: "人物" },
      description: { label: "描述", value: "外貌：\n性格：" },
    });
    expect(verdict.detail.after).toEqual({
      cardType: { label: "分类", value: "势力" },
      description: { label: "描述", value: "宗旨：\n人手：" },
    });
    expect(cardTitle(cardFieldsItem(), cardFieldsWork())).toBe("概念分类修改：沈砚");
  });

  it("改关系线上的字：ready，只有「值」那一行；类名按卡的真身（base.kind）叫「关系修改」", () => {
    const verdict = assess(relationValueItem(), cardFieldsWork());
    expect(verdict).toMatchObject({ outcome: "ready", apply: { to: "cardFields", cardKind: "relation", id: "rel1", patch: { value: "猜忌" } } });
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应该是几格字段");
    expect(verdict.detail.before).toEqual({ value: { label: "值", value: "怀疑" } });
    expect(verdict.detail.after).toEqual({ value: { label: "值", value: "猜忌" } });
    expect(cardTitle(relationValueItem(), cardFieldsWork())).toBe("关系修改：沈砚 → 程录事");
  });

  it("改成未分类：那一格写「未分类」，不是一格空白", () => {
    const verdict = assess(cardFieldsItem({ payload: { cardType: "" } }), cardFieldsWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应该是几格字段");
    expect(verdict.detail.after).toEqual({ cardType: { label: "分类", value: "未分类" } });
  });

  it("只比要改的那几格：分类被作者换过 → 已变 · 分类；正文被作者改过、这一条带着正文 → 已变 · 描述；只改分类的那一条不管正文", () => {
    const retyped = cardFieldsWork({ concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "官员" } : undefined) });
    expect(assess(cardFieldsItem(), retyped)).toMatchObject({ outcome: "drifted", changedField: "分类" });
    const rewritten = cardFieldsWork({ cardTextAt: cardsAt({ "concept:k1@": "作者自己写的。" }) });
    expect(assess(cardFieldsItem(), rewritten)).toMatchObject({ outcome: "drifted", changedField: "描述" });
    expect(assess(cardFieldsItem({ payload: { cardType: "势力" } }), rewritten).outcome).toBe("ready");
    const revalued = cardFieldsWork({
      relation: (id) => (id === "rel1" ? { id, aId: "k1", bId: "k2", type: "", value: "提防", directed: true, description: "" } : undefined),
    });
    expect(assess(relationValueItem(), revalued)).toMatchObject({ outcome: "drifted", changedField: "值" });
  });

  it("卡不在了：目标已经找不到（只摆本来想改成什么）", () => {
    const verdict = assess(cardFieldsItem(), cardFieldsWork({ concept: () => undefined }));
    expect(verdict.outcome).toBe("missing");
    expect(assess(cardFieldsItem({ base: { exists: false, kind: "concept", id: "k1" } }), cardFieldsWork()).outcome).toBe("missing");
  });

  it("形状不对的一律「我暂时不认识」：概念卡带值、什么都不改、只有正文、不认识的格、不是字、真身不是卡", () => {
    const bad = [
      cardFieldsItem({ payload: { value: "怀疑" } }),
      cardFieldsItem({ payload: {} }),
      cardFieldsItem({ payload: { description: "只有正文" } }),
      // ~~`{ cardType: "势力", title: "改名" }`~~：E 单起 `title` 是认得的一格（概念卡改名），不认识的格换一个真不认识的。
      cardFieldsItem({ payload: { cardType: "势力", color: "#fff" } }),
      cardFieldsItem({ payload: { cardType: 1 } }),
      cardFieldsItem({ base: { exists: true, kind: "plan.node", id: "k1", cardType: "人物", description: "" } }),
      // E 单那几格放错了卡、形状不对：关系卡改名、概念卡改两端 / 方向、两端只给一头、别名不是一串字、方向不是真假、空名、两端同一张。
      relationValueItem({ payload: { title: "改名" } }),
      cardFieldsItem({ payload: { aId: "k1", bId: "k2" } }),
      cardFieldsItem({ payload: { directed: true } }),
      relationValueItem({ payload: { aId: "k1" } }),
      cardFieldsItem({ payload: { aliases: "老沈" } }),
      relationValueItem({ payload: { directed: "是" } }),
      cardFieldsItem({ payload: { title: "  " } }),
      relationValueItem({ payload: { aId: "k1", bId: "k1" } }),
    ];
    for (const one of bad) expect([one.payload, assess(one, cardFieldsWork()).outcome]).toEqual([one.payload, "unrecognised"]);
  });
});

/*
 * E 单（作者 10-15「建议做的全做」）：`card.fields` 多了改名、别名、两端、方向，新一类 `card.remove`（删概念卡）。形状照后端 `propose_card` /
 * `propose_relation` 记下的：payload 只含改的那一格，base 多带 `title` / `aliases`，关系另有 `aId` / `bId` / `directed`。
 */
describe("E 单 · 改名 / 别名 / 两端 / 方向（card.fields）· 判定与卡面", () => {
  const conceptBase = { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "外貌：\n性格：", title: "沈砚", aliases: ["老沈"] };
  const relationBase = {
    exists: true,
    kind: "relation",
    id: "rel1",
    cardType: "",
    description: "",
    value: "怀疑",
    aId: "k1",
    bId: "k2",
    directed: true,
    aliases: [],
  };
  const conceptItem = (payload: Record<string, unknown>) => cardFieldsItem({ payload, base: conceptBase });
  const relationItem = (payload: Record<string, unknown>) =>
    cardFieldsItem({ target: { kind: "relation", id: "rel1" }, payload, base: relationBase });
  /** 三张概念卡（沈砚 k1、程录事 k2、巡夜司 k3），沈砚有别名「老沈」；关系 rel1 沈砚 → 程录事。 */
  const book = (overrides: Partial<WorkText> = {}) => {
    const titles: Record<string, string> = { k1: "沈砚", k2: "程录事", k3: "巡夜司" };
    return cardFieldsWork({
      concept: (id) =>
        titles[id] === undefined ? undefined : { id, title: titles[id], type: id === "k1" ? "人物" : "", aliases: id === "k1" ? ["老沈"] : [] },
      relation: (id) =>
        id === "rel1" ? { id, aId: "k1", bId: "k2", type: "", value: "怀疑", directed: true, description: "", aliases: [] } : undefined,
      ...overrides,
    });
  };
  const faces = (verdict: ReturnType<typeof assess>) => {
    if ((verdict.outcome !== "ready" && verdict.outcome !== "drifted") || verdict.detail.of !== "structural") {
      throw new Error(`应该是几格字段：${verdict.outcome}`);
    }
    return verdict.detail;
  };

  it("改名：ready，卡上一行「标题：旧名 → 新名」；类名「概念改名」、抬头「旧名 → 新名」；照原样往下写", () => {
    const one = conceptItem({ title: "沈大人" });
    const verdict = assess(one, book());
    expect(verdict).toMatchObject({ outcome: "ready", apply: { to: "cardFields", cardKind: "concept", id: "k1", patch: { title: "沈大人" } } });
    expect(faces(verdict)).toEqual({
      of: "structural",
      before: { title: { label: "标题", value: "沈砚" } },
      after: { title: { label: "标题", value: "沈大人" } },
    });
    expect(cardTitle(one, book())).toBe("概念改名：沈砚 → 沈大人");
    // 作者在提议之后改过名：已经变过 · 标题，照给采纳。
    const renamed = book({ concept: (id) => (id === "k1" ? { id, title: "沈三", type: "人物", aliases: ["老沈"] } : undefined) });
    expect(assess(one, renamed)).toMatchObject({ outcome: "drifted", changedField: "标题" });
  });

  it("改别名：前后两份各一串（顿号连），空的写「没有别名」；类名按卡的真身分「概念别名修改 / 关系别名修改」；只比别名那一格", () => {
    const one = conceptItem({ aliases: ["老沈", "沈大人"] });
    expect(faces(assess(one, book()))).toEqual({
      of: "structural",
      before: { aliases: { label: "别名", value: "老沈" } },
      after: { aliases: { label: "别名", value: "老沈、沈大人" } },
    });
    expect(cardTitle(one, book())).toBe("概念别名修改：沈砚");
    const cleared = conceptItem({ aliases: [] });
    expect(faces(assess(cleared, book())).after).toEqual({ aliases: { label: "别名", value: "没有别名" } });
    const relation = relationItem({ aliases: ["猜疑"] });
    expect(faces(assess(relation, book())).before).toEqual({ aliases: { label: "别名", value: "没有别名" } });
    expect(cardTitle(relation, book())).toBe("关系别名修改：沈砚 → 程录事");
    // 先后也算：作者把两个别名换了个先后，同一组字也是变过。
    const reordered = book({ concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "人物", aliases: ["老沈", "x"] } : undefined) });
    expect(assess(one, reordered)).toMatchObject({ outcome: "drifted", changedField: "别名" });
    // 名字变了不碍别名那一条（只比要改的那一格）。
    const renamed = book({ concept: (id) => (id === "k1" ? { id, title: "沈三", type: "人物", aliases: ["老沈"] } : undefined) });
    expect(assess(one, renamed).outcome).toBe("ready");
  });

  it("改两端：「甲 → 乙」→「甲 → 丙」，写卡名不印 id；类名「关系两端修改」；换成的那张卡不在书里 → 目标已经找不到", () => {
    const one = relationItem({ aId: "k1", bId: "k3" });
    const verdict = assess(one, book());
    expect(verdict).toMatchObject({ outcome: "ready", apply: { to: "cardFields", cardKind: "relation", id: "rel1", patch: { aId: "k1", bId: "k3" } } });
    expect(faces(verdict)).toEqual({
      of: "structural",
      before: { ends: { label: "两端", value: "沈砚 → 程录事" } },
      after: { ends: { label: "两端", value: "沈砚 → 巡夜司" } },
    });
    expect(cardTitle(one, book())).toBe("关系两端修改：沈砚 → 程录事");
    const gone = relationItem({ aId: "k1", bId: "01M4XG9MBKXHPRZTNFA4900001" });
    const missing = assess(gone, book());
    expect(missing.outcome).toBe("missing");
    // 查不到的那一端不印编号（作者 10-15）。
    expect(JSON.stringify(missing)).not.toContain("01M4XG9MBKXHPRZTNFA4900001");
    expect(JSON.stringify(missing)).toContain("书里没有的一张设定卡");
  });

  it("改方向：「甲 → 乙」→「无方向」；起点换到另一端（两端一起带、对调）只摆「方向」一行「甲 → 乙」→「乙 → 甲」；类名都是「关系方向修改」", () => {
    const off = relationItem({ directed: false });
    expect(faces(assess(off, book()))).toEqual({
      of: "structural",
      before: { direction: { label: "方向", value: "沈砚 → 程录事" } },
      after: { direction: { label: "方向", value: "无方向" } },
    });
    expect(cardTitle(off, book())).toBe("关系方向修改：沈砚 → 程录事");
    const flip = relationItem({ directed: true, aId: "k2", bId: "k1" });
    const verdict = assess(flip, book());
    expect(verdict).toMatchObject({ outcome: "ready", apply: { patch: { directed: true, aId: "k2", bId: "k1" } } });
    expect(faces(verdict)).toEqual({
      of: "structural",
      before: { direction: { label: "方向", value: "沈砚 → 程录事" } },
      after: { direction: { label: "方向", value: "程录事 → 沈砚" } },
    });
    expect(cardTitle(flip, book())).toBe("关系方向修改：沈砚 → 程录事");
    // 作者在提议之后自己点过「关系方向」：已经变过 · 方向。
    const toggled = book({
      relation: (id) => (id === "rel1" ? { id, aId: "k1", bId: "k2", type: "", value: "怀疑", directed: false, description: "", aliases: [] } : undefined),
    });
    expect(assess(off, toggled)).toMatchObject({ outcome: "drifted", changedField: "方向" });
  });

  it("类名表按改的是哪几格分（`kindName` 带 payload）；不带 payload 的老调用照旧是那一类的总名", () => {
    expect(kindName("card.fields", "concept", { title: "x" })).toBe("概念改名");
    expect(kindName("card.fields", "relation", { aliases: [] })).toBe("关系别名修改");
    expect(kindName("card.fields", "relation", { aId: "a", bId: "b" })).toBe("关系两端修改");
    expect(kindName("card.fields", "relation", { directed: true, aId: "a", bId: "b" })).toBe("关系方向修改");
    expect(kindName("card.fields", "relation", { value: "x" })).toBe("关系修改");
    expect(kindName("card.fields", "concept", { cardType: "x" })).toBe("概念分类修改");
    expect(kindName("card.fields", "concept")).toBe("概念分类修改");
    // 合成一行归堆的键：改名和改分类是两个堆。
    expect(categoryNameOf("card.fields", conceptBase, { title: "x" })).not.toBe(categoryNameOf("card.fields", conceptBase, { cardType: "x" }));
  });
});

describe("E 单 · 删概念卡（card.remove）· 判定与卡面", () => {
  const base = {
    exists: true,
    id: "k1",
    title: "沈砚",
    type: "人物",
    relations: [
      { id: "rel1", aId: "k1", bId: "k2", aTitle: "沈砚", bTitle: "程录事", value: "怀疑", type: "" },
      { id: "rel2", aId: "k3", bId: "k1", aTitle: "巡夜司", bTitle: "沈砚", value: "", type: "" },
    ],
    mentions: 3,
  };
  const removeItem = (overrides: Partial<ChangeItemView> = {}) =>
    item({ id: "cr1", kind: "card.remove", target: { kind: "concept", id: "k1" }, payload: {}, base, ...overrides });
  /** 书里现在两端有沈砚的关系卡：缺省同提议那一刻（rel1、rel2）。 */
  const book = (title = "沈砚", ties: readonly string[] = ["rel1", "rel2"]) =>
    cardFieldsWork({
      concept: (id) => (id === "k1" ? { id, title, type: "人物" } : id === "k2" ? { id, title: "程录事", type: "" } : undefined),
      conceptRelations: (id) => (id === "k1" ? ties : []),
    });

  it("卡在、名字没变：ready，卡上一行「概念卡：沈砚（人物）→ 删除」，交回 `conceptRemove`；类名「概念删除」、badge「设定卡 · 删除」", () => {
    const verdict = assess(removeItem(), book());
    expect(verdict).toMatchObject({ outcome: "ready", apply: { to: "conceptRemove", id: "k1" } });
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应该是几格字段");
    expect(verdict.detail).toEqual({
      of: "structural",
      before: { removed: { label: "概念卡", value: "沈砚（人物）" } },
      after: { removed: { label: "概念卡", value: "删除" } },
    });
    expect(cardTitle(removeItem(), book())).toBe("概念删除：沈砚");
    expect(kindBadges("card.remove")).toEqual({ family: "card", act: "remove" });
    expect(shapeOf("card.remove")).toBe("record");
  });

  it("名字和提议那一刻不一样：已经变过 · 概念卡（照给采纳）；卡不在了：目标已经找不到；target 不是概念卡：我暂时不认识", () => {
    expect(assess(removeItem(), book("沈三"))).toMatchObject({ outcome: "drifted", changedField: "概念卡", apply: { to: "conceptRemove", id: "k1" } });
    expect(assess(removeItem(), cardFieldsWork({ concept: () => undefined })).outcome).toBe("missing");
    expect(assess(removeItem({ base: { exists: false, id: "k1" } }), book()).outcome).toBe("missing");
    expect(assess(removeItem({ target: { kind: "relation", id: "rel1" } }), book()).outcome).toBe("unrecognised");
    expect(assess(removeItem({ target: {} }), book()).outcome).toBe("unrecognised");
  });

  /*
    be 裁决（10-15）：卡上写的「连带删掉 K 张关系卡」是作者点「应用」的依据，书里现在两端有这张卡的关系卡和提议那一刻记下的不是同几张，就算已变。
    变异点：拿掉 `assessCardRemove` 里比连带那一道——下面几句判成 ready，红。
  */
  it("连带删掉的关系卡和提议那一刻不是同几张（之后多挂了一张 / 删掉了一张）：已经变过 · 连带删掉的关系卡，照给采纳；同几张、先后不同不算", () => {
    expect(assess(removeItem(), book("沈砚", ["rel1", "rel2", "rel9"]))).toMatchObject({
      outcome: "drifted",
      changedField: CASCADE_MOVED,
      apply: { to: "conceptRemove", id: "k1" },
    });
    expect(assess(removeItem(), book("沈砚", ["rel1"]))).toMatchObject({ outcome: "drifted", changedField: "连带删掉的关系卡" });
    expect(assess(removeItem(), book("沈砚", ["rel2", "rel1"])).outcome).toBe("ready");
    // 书里查不到连带的那几张（接线层没给这一格）：当成一张都没有，不是当成和提议那一刻一样放行。
    expect(assess(removeItem(), cardFieldsWork({ concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "人物" } : undefined) })).outcome).toBe(
      "drifted",
    );
    // 本来就一张都没挂：两边都空，ready。
    expect(assess(removeItem({ base: { ...base, relations: [] } }), book("沈砚", [])).outcome).toBe("ready");
  });

  it("卡面那一支：名字（分类）、连带删掉的关系卡逐张「甲 — 乙：值」（书里查不到那一张的照 base 里那一刻的名字）、正文里还有几处出场；0 张 / 0 处就是空的", () => {
    expect(conceptRemoveFace(removeItem(), book())).toEqual({
      name: "沈砚",
      shown: "沈砚（人物）",
      relations: [
        { id: "rel1", line: "沈砚 — 程录事：怀疑" },
        { id: "rel2", line: "巡夜司 — 沈砚" },
      ],
      mentions: 3,
    });
    // 卡已经删了（已采纳之后）：名字照 base 写，不印 id。
    expect(conceptRemoveFace(removeItem(), cardFieldsWork({ concept: () => undefined }))?.shown).toBe("沈砚（人物）");
    // 提议那一刻、现在都一张没挂（待处理那张卡照现在的书算，EXP-BATCH4 P6）。
    expect(conceptRemoveFace(removeItem({ base: { ...base, relations: [], mentions: 0 } }), book("沈砚", []))).toMatchObject({ relations: [], mentions: 0 });
    expect(conceptRemoveFace(cardFieldsItem(), book())).toBeNull();
    expect(CASCADE_RELATIONS(2)).toBe("连带删掉 2 张关系卡");
    expect(MENTIONS_LEFT(3)).toBe("正文里还有 3 处出场（删卡不改正文）");
  });

  /*
    EXP-BATCH4 P6（CONTROL 定）：待处理那张卡上「连带删掉 N 张关系卡」和名单照**现在的书**算——按下去外键真会连删的那几张（同 live 罩红）。
    exp 那个场景：提议时沈砚只挂着 rel1，之后作者又挂了 rel2、rel9，现在 3 张。~~卡上照 base「连带删掉 1 张」~~，「仍然应用」删的是 3 张。
    和提议那一刻不是同一组：多说一句提议时是几张。已采纳那张（卡已经没了）照旧照 base。
  */
  it("P6：提议之后关系变了——待处理那张卡上照现在的书：3 张、逐张点名（现在两端的名字、线上的字），带一句「提议时是 1 张，之后变过」；已采纳那张照 base", () => {
    const relations: Record<string, { aId: string; bId: string; value: string }> = {
      rel1: { aId: "k1", bId: "k2", value: "怀疑" },
      rel2: { aId: "k3", bId: "k1", value: "" },
      rel9: { aId: "k1", bId: "k3", value: "后来作者自己加的" },
    };
    const now = cardFieldsWork({
      concept: (id) =>
        id === "k1" ? { id, title: "沈砚", type: "人物" } : id === "k2" ? { id, title: "程录事", type: "" } : id === "k3" ? { id, title: "巡夜司", type: "" } : undefined,
      conceptRelations: (id) => (id === "k1" ? ["rel1", "rel2", "rel9"] : []),
      relation: (id) =>
        relations[id] === undefined
          ? undefined
          : { id, type: "", directed: false, description: "", ...relations[id] },
    });
    const proposedOne = { ...base, relations: [base.relations[0]] };
    const face = conceptRemoveFace(removeItem({ base: proposedOne }), now);
    expect(face?.relations).toEqual([
      { id: "rel1", line: "沈砚 — 程录事：怀疑" },
      { id: "rel2", line: "巡夜司 — 沈砚" },
      { id: "rel9", line: "沈砚 — 巡夜司：后来作者自己加的" },
    ]);
    expect(face?.proposedRelations).toBe(1);
    expect(CASCADE_WAS(1)).toBe("（提议时是 1 张，之后变过）");
    // 同一组（先后不同不算）：不多说那一句。
    expect(conceptRemoveFace(removeItem(), cardFieldsWork({ ...now, conceptRelations: () => ["rel2", "rel1"] }))?.proposedRelations).toBeUndefined();
    // 数一样、换了一张：也说。
    expect(conceptRemoveFace(removeItem({ base: proposedOne }), cardFieldsWork({ ...now, conceptRelations: () => ["rel9"] }))?.proposedRelations).toBe(1);
    // 已采纳：照 base（那几张关系卡也跟着没了）。
    expect(conceptRemoveFace(removeItem({ base: proposedOne, status: "adopted" }), now)?.relations).toEqual([{ id: "rel1", line: "沈砚 — 程录事：怀疑" }]);
  });
});

/**
 * 字段值那两类（C2，作者 10-10）的分类清单：概念卡「人物」有单选「阵营」（正派 / 反派）、任意值「境界」、多选「标签」（甲 / 乙）；「势力」
 * 只有任意值「驻地」；关系卡「人物关系」有单选「信任」（高 / 低）。字段 id、选项 id 都是稳定的那一种（值按 id 存）。
 */
const FIELD_CATEGORIES: CardCategory[] = [
  {
    id: "cat-person",
    kind: "concept",
    name: "人物",
    template: "",
    position: 0,
    description: "",
    fields: [
      { id: "f-side", name: "阵营", type: "single", options: [{ id: "o-good", label: "正派" }, { id: "o-bad", label: "反派" }] },
      { id: "f-rank", name: "境界", type: "text", options: [] },
      { id: "f-tags", name: "标签", type: "multi", options: [{ id: "o-a", label: "甲" }, { id: "o-b", label: "乙" }] },
    ],
  },
  {
    id: "cat-faction",
    kind: "concept",
    name: "势力",
    template: "",
    position: 1,
    description: "",
    fields: [{ id: "f-base", name: "驻地", type: "text", options: [] }],
  },
  {
    id: "cat-tie",
    kind: "relation",
    name: "人物关系",
    template: "",
    position: 0,
    description: "",
    fields: [{ id: "f-trust", name: "信任", type: "single", options: [{ id: "o-hi", label: "高" }, { id: "o-lo", label: "低" }] }],
  },
];

/**
 * 「从某一刻起改字段值」（`card.field_values`，第 46 类）：照后端 `propose_card_field_values` 记下的形状。缺省是「沈砚（k1）从入司夜（t1）起，
 * 境界 筑基 → 金丹、阵营 正派 → 反派」——**模型给的先后是境界在前**（卡上照模板先后摆，阵营在前）。
 */
function fieldValuesItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "fv1",
    variantGroup: "g-fv1",
    kind: "card.field_values",
    target: { kind: "concept", id: "k1" },
    payload: { at: "t1", values: { "f-rank": "金丹", "f-side": "o-bad" } },
    base: {
      exists: true,
      kind: "concept",
      id: "k1",
      at: "t1",
      values: { "f-rank": "筑基", "f-side": "o-good" },
      own: { "f-rank": false, "f-side": true },
    },
    ...overrides,
  });
}

/**
 * 字段值按 `${kind}:${id}@${at ?? ""}` 喂（同 `cardsAt`）：那一刻解析出来的、写过的那几格。卡在而表里没有那一刻 = 一格都没写过（`{}`）；
 * 卡不在回 `undefined`。缺省：沈砚在入司夜那一刻境界「筑基」、阵营「正派」（就是提议那一刻记下的 base）。
 */
function fieldValuesWork(
  table: Record<string, Record<string, FieldValue>> = { "concept:k1@t1": { "f-rank": "筑基", "f-side": "o-good" } },
  overrides: Partial<WorkText> = {},
): WorkText {
  const types: Record<string, string> = { "concept:k1": "人物", "concept:k2": "势力", "relation:rel1": "人物关系" };
  return work({
    concept: (id) =>
      id === "k1" ? { id, title: "沈砚", type: "人物" } : id === "k2" ? { id, title: "程录事", type: "势力" } : undefined,
    relation: (id) =>
      id === "rel1" ? { id, aId: "k1", bId: "k2", type: "人物关系", value: "怀疑", directed: true, description: "" } : undefined,
    timePoint: (id) => (id === "t1" ? { id, kind: "point", title: "入司夜", description: "", parentId: null, afterId: null } : undefined),
    cardCategories: FIELD_CATEGORIES,
    cardFieldValuesAt: (kind, id, at) =>
      types[`${kind}:${id}`] === undefined ? undefined : table[`${kind}:${id}@${at ?? ""}`] ?? {},
    ...overrides,
  });
}

describe("改设定卡的字段值（card.field_values，第 46 类）· 判定", () => {
  it("ready：卡上一格一行、照模板先后；键是 live 认的 `field:<字段 id>`，标签是字段名、值是选项文字；采纳照 payload 原样写", () => {
    const verdict = assess(fieldValuesItem(), fieldValuesWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready 的几格字段：${verdict.outcome}`);
    expect(verdict.detail.before).toEqual({
      "field:f-side": { label: "阵营", value: "正派" },
      "field:f-rank": { label: "境界", value: "筑基" },
    });
    expect(verdict.detail.after).toEqual({
      "field:f-side": { label: "阵营", value: "反派" },
      "field:f-rank": { label: "境界", value: "金丹" },
    });
    // 模板里阵营在前；模型给的先后（境界在前）不算数。
    expect(Object.keys(verdict.detail.after)).toEqual(["field:f-side", "field:f-rank"]);
    // `values` 原样（存 id、模型给的先后）：后端采纳绑定比的就是 `after == payload.values`。
    expect(verdict.apply).toEqual({
      to: "cardFieldValues",
      cardKind: "concept",
      id: "k1",
      at: "t1",
      values: { "f-rank": "金丹", "f-side": "o-bad" },
    });
  });

  it("卡上那几格的键和卡片 / 浮窗 / 列表行认的 live 键是同一个（两边各写一份前缀，这一条钉住它们不漂开）", () => {
    for (const id of ["f-rank", "01M3T11000000000000000000C"]) expect(cardFieldKey(id)).toBe(fieldLiveKey(id));
  });

  it("类名、标题、两个 badge：概念 / 关系各一个名字；从某一刻起写的标题后面跟那一刻，最初那一份只摆卡名", () => {
    expect(cardTitle(fieldValuesItem(), fieldValuesWork())).toBe("概念字段修改：沈砚 · 从入司夜起");
    const origin = fieldValuesItem({ payload: { at: null, values: { "f-rank": "金丹" } } });
    expect(cardTitle(origin, fieldValuesWork())).toBe("概念字段修改：沈砚");
    const tie = fieldValuesItem({
      target: { kind: "relation", id: "rel1" },
      payload: { at: null, values: { "f-trust": "o-lo" } },
      base: { exists: true, kind: "relation", id: "rel1", at: null, values: { "f-trust": null }, own: { "f-trust": false } },
    });
    expect(cardTitle(tie, fieldValuesWork())).toBe("关系字段修改：沈砚 → 程录事");
    expect(kindBadges("card.field_values")).toEqual({ family: "card", act: "edit" });
  });

  it("多选顿号连起来；清掉（空值）那一格「后」是没有值；没写过的那一格「前」是没有值", () => {
    const verdict = assess(
      fieldValuesItem({
        payload: { at: "t1", values: { "f-tags": ["o-a", "o-b"], "f-rank": "" } },
        base: { exists: true, kind: "concept", id: "k1", at: "t1", values: { "f-tags": null, "f-rank": "筑基" }, own: {} },
      }),
      fieldValuesWork(),
    );
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.before).toEqual({
      "field:f-rank": { label: "境界", value: "筑基" },
      "field:f-tags": { label: "标签", value: null },
    });
    expect(verdict.detail.after).toEqual({
      "field:f-rank": { label: "境界", value: null },
      "field:f-tags": { label: "标签", value: "甲、乙" },
    });
  });

  it("只比要改的那几格：那一刻那一格变过 → 已经变过 · 那一格（照给采纳）；作者动的是别的格 → 照样 ready", () => {
    const rewritten = assess(fieldValuesItem(), fieldValuesWork({ "concept:k1@t1": { "f-rank": "元婴", "f-side": "o-good" } }));
    expect(rewritten).toMatchObject({ outcome: "drifted", changedField: "境界", apply: { to: "cardFieldValues", at: "t1" } });
    const otherCell = assess(
      fieldValuesItem(),
      fieldValuesWork({ "concept:k1@t1": { "f-rank": "筑基", "f-side": "o-good", "f-tags": ["o-a"] } }),
    );
    expect(otherCell.outcome).toBe("ready");
    // 空值之间不分：base 里没写过的 `null` 和那一刻写空的 `""` 是同一件事。
    const blank = fieldValuesItem({
      payload: { at: "t1", values: { "f-rank": "金丹" } },
      base: { exists: true, kind: "concept", id: "k1", at: "t1", values: { "f-rank": null }, own: { "f-rank": false } },
    });
    expect(assess(blank, fieldValuesWork({ "concept:k1@t1": { "f-rank": "" } })).outcome).toBe("ready");
  });

  it("那一格那一刻已经是要写的值：不摆它（只摆真的会变的那几格）；几格都已经是了就全摆", () => {
    const half = assess(fieldValuesItem(), fieldValuesWork({ "concept:k1@t1": { "f-rank": "金丹", "f-side": "o-good" } }));
    if (half.outcome !== "drifted" || half.detail.of !== "structural") throw new Error(`应该是 drifted：${half.outcome}`);
    expect(Object.keys(half.detail.after)).toEqual(["field:f-side"]);
    const done = assess(fieldValuesItem(), fieldValuesWork({ "concept:k1@t1": { "f-rank": "金丹", "f-side": "o-bad" } }));
    if (done.outcome !== "drifted" || done.detail.of !== "structural") throw new Error(`应该是 drifted：${done.outcome}`);
    expect(Object.keys(done.detail.after)).toEqual(["field:f-side", "field:f-rank"]);
  });

  it("落不下去 → 目标已经找不到：卡不在、那一刻不在时间轴上、那一格不在卡现在的分类里、选项被删了、提议那一刻就不在、没有分类清单", () => {
    // 两侧一起断：好好的那一条是 ready，下面每一刀各自把它打成 missing。
    expect(assess(fieldValuesItem(), fieldValuesWork()).outcome).toBe("ready");
    const retyped = fieldValuesWork(undefined, {
      concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "势力" } : undefined),
    });
    const optionGone = FIELD_CATEGORIES.map((one) =>
      one.id !== "cat-person"
        ? one
        : { ...one, fields: one.fields.map((field) => (field.id === "f-side" ? { ...field, options: field.options.slice(0, 1) } : field)) },
    );
    const cuts: [string, ChangeItemView, WorkText][] = [
      ["卡不在", fieldValuesItem(), fieldValuesWork(undefined, { concept: () => undefined })],
      ["卡的值查不到", fieldValuesItem(), fieldValuesWork(undefined, { cardFieldValuesAt: () => undefined })],
      ["那一刻不在时间轴上", fieldValuesItem(), fieldValuesWork(undefined, { timePoint: () => undefined })],
      ["换了分类", fieldValuesItem(), retyped],
      ["选项被删", fieldValuesItem(), fieldValuesWork(undefined, { cardCategories: optionGone })],
      ["提议那一刻就不在", fieldValuesItem({ base: { exists: false, kind: "concept", id: "k1" } }), fieldValuesWork()],
      ["没有分类清单", fieldValuesItem(), fieldValuesWork(undefined, { cardCategories: undefined })],
    ];
    for (const [why, one, book] of cuts) expect([why, assess(one, book).outcome]).toEqual([why, "missing"]);

    // 换了分类：只摆本来想改成什么，字段名照样叫得出来（它还在「人物」里）。
    const gone = assess(fieldValuesItem(), retyped);
    if (gone.outcome !== "missing" || gone.detail.of !== "structural") throw new Error("应该是几格字段的 missing");
    expect(gone.detail.after).toEqual({
      "field:f-side": { label: "阵营", value: "反派" },
      "field:f-rank": { label: "境界", value: "金丹" },
    });
    // 最初那一份不问时间轴（`null` 不是一个时间点）。
    const origin = fieldValuesItem({ payload: { at: null, values: { "f-rank": "金丹" } }, base: { exists: true, kind: "concept", id: "k1", at: null, values: { "f-rank": null }, own: {} } });
    expect(assess(origin, fieldValuesWork(undefined, { timePoint: () => undefined })).outcome).toBe("ready");
  });

  it("认卡只看 base：AI 把关系卡报成概念卡，照样认出是关系卡、按关系卡的分类比", () => {
    const tie = fieldValuesItem({
      target: { kind: "concept", id: "rel1" },
      payload: { at: null, values: { "f-trust": "o-lo" } },
      base: { exists: true, kind: "relation", id: "rel1", at: null, values: { "f-trust": "o-hi" }, own: { "f-trust": true } },
    });
    const verdict = assess(tie, fieldValuesWork({ "relation:rel1@": { "f-trust": "o-hi" } }));
    expect(verdict).toMatchObject({
      outcome: "ready",
      detail: { before: { "field:f-trust": { label: "信任", value: "高" } }, after: { "field:f-trust": { label: "信任", value: "低" } } },
      apply: { to: "cardFieldValues", cardKind: "relation", id: "rel1", at: null },
    });
  });

  it("形状不对的一律「我暂时不认识」：没有 at 这一格、values 空 / 不是表 / 值不是字段值的形状、真身不是卡", () => {
    const base = fieldValuesItem().base;
    const bad = [
      fieldValuesItem({ payload: { values: { "f-rank": "金丹" } } }),
      fieldValuesItem({ payload: { at: "t1", values: {} } }),
      fieldValuesItem({ payload: { at: "t1", values: "金丹" } }),
      fieldValuesItem({ payload: { at: "t1", values: { "f-rank": 1 } } }),
      fieldValuesItem({ payload: { at: "t1", values: { "f-tags": ["o-a", 2] } } }),
      fieldValuesItem({ payload: { at: 3, values: { "f-rank": "金丹" } } }),
      fieldValuesItem({ base: { ...base, kind: "plan.node" } }),
      fieldValuesItem({ base: { ...base, id: "" } }),
    ];
    for (const one of bad) expect([one.payload, assess(one, fieldValuesWork()).outcome]).toEqual([one.payload, "unrecognised"]);
  });

  it("同一张卡同一刻同几格的候选（后端分进同一个 variantGroup）：合并视图整组不叠，一条一条摆回去让作者挑", () => {
    const first = fieldValuesItem({ id: "fv1", variantGroup: "g-k1-t1-rank" });
    const second = fieldValuesItem({ id: "fv2", variantGroup: "g-k1-t1-rank", payload: { at: "t1", values: { "f-rank": "元婴" } } });
    const lone = fieldValuesItem({ id: "fv3", variantGroup: "g-k1-t1-side" });
    const fold = foldChanges([first, second, lone], fieldValuesWork());
    const reasons = Object.fromEntries(fold.skipped.map((one) => [one.itemId, one.reason]));
    expect(reasons["fv1"]).toBe("variants");
    expect(reasons["fv2"]).toBe("variants");
    // 单独一条不是候选：它照这一族的规矩不进合并视图（不认识的那一档），不是被当成候选挡下。
    expect(reasons["fv3"]).not.toBe("variants");
  });

  it("已采纳的画它自己记下的前后两版（采纳记录），字段名、选项文字照现在的分类清单翻", () => {
    const shown = settledShow(
      fieldValuesItem({
        status: "adopted",
        application: {
          kind: "cardFieldValues",
          cardKind: "concept",
          cardId: "k1",
          at: "t1",
          hadOwnValues: { "f-side": true },
          before: { "f-side": "o-good" },
          after: { "f-side": "o-bad" },
        },
      }),
      // 采纳之后作品里已经是改后的样子：照现在判会画成「没变化」。
      fieldValuesWork({ "concept:k1@t1": { "f-side": "o-bad", "f-rank": "金丹" } }),
    );
    expect(shown).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { "field:f-side": { label: "阵营", value: "正派" } },
        after: { "field:f-side": { label: "阵营", value: "反派" } },
      },
    });
  });
});

describe("新建设定卡带字段值（card.add 的 values，C2）", () => {
  const withValues = (values: unknown, type = "人物") =>
    addCardItem({ payload: { ...addCardItem().payload, type, values } });

  it("带了最初那一份字段值：描述后面一格一行（照模板先后）；采纳那一笔原样带上 `values`", () => {
    const verdict = assess(withValues({ "f-rank": "练气", "f-side": "o-good" }), cardAddWork({ cardCategories: FIELD_CATEGORIES }));
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(Object.keys(verdict.detail.after)).toEqual([
      "cardType",
      "title",
      "existsFrom",
      "existsUntil",
      "description",
      "field:f-side",
      "field:f-rank",
    ]);
    expect(verdict.detail.after["field:f-side"]).toEqual({ label: "阵营", value: "正派" });
    expect(verdict.detail.after["field:f-rank"]).toEqual({ label: "境界", value: "练气" });
    // 新建：「前」一行都不摆。
    expect(verdict.detail.before).toEqual({});
    expect(verdict.apply).toMatchObject({ to: "cardAdd", cardId: "k9", values: { "f-rank": "练气", "f-side": "o-good" } });
  });

  it("不带字段值的老样子：一格都不多，`values` 那一格压根不在", () => {
    const verdict = assess(addCardItem(), cardAddWork({ cardCategories: FIELD_CATEGORIES }));
    if (verdict.outcome !== "ready") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.apply.to === "cardAdd" && "values" in verdict.apply).toBe(false);
  });

  it("那一格不在它要落进的分类里、或值不合那一格 → 目标已经找不到；values 形状不对 → 我暂时不认识", () => {
    const book = cardAddWork({ cardCategories: FIELD_CATEGORIES });
    expect(assess(withValues({ "f-side": "o-good" }), book).outcome).toBe("ready");
    expect(assess(withValues({ "f-side": "o-good" }, "势力"), book).outcome).toBe("missing");
    expect(assess(withValues({ "f-side": "o-nope" }), book).outcome).toBe("missing");
    expect(assess(withValues({}), book).outcome).toBe("unrecognised");
    expect(assess(withValues({ "f-rank": 1 }), book).outcome).toBe("unrecognised");
  });
});

/* ==========================================================================
 * C2 B 步（作者 10-10）：故事线的作用描述 / 节点模板、计划节点的字段值
 * ========================================================================== */

/** 「情绪折线」预设照样铸的一份（字段 id、选项 id 读得懂；名字、类型、选项文字和预设逐字一样）。 */
const LINE_DIR: FieldDef = {
  id: "f-dir",
  name: "方向",
  type: "single",
  options: [
    { id: "o-up", label: "↗ 上行" },
    { id: "o-down", label: "↘ 下行" },
    { id: "o-flat", label: "→ 平" },
  ],
};
const ROLE_LABELS = ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"];
const LINE_ROLE: FieldDef = {
  id: "f-role",
  name: "作用",
  type: "single",
  options: ROLE_LABELS.map((label, at) => ({ id: `o-role-${at}`, label })),
};
const EMOTION: FieldDef[] = [LINE_DIR, LINE_ROLE];

/**
 * 计划树那一本（`treeWork`），`l1` 套着「情绪折线」、`l2` 没有模板；节点上的值按 `values` 喂（缺省：`n2`「青绫私信」方向 ↗ 上行）。
 */
function fieldTreeWork(
  values: Record<string, Record<string, FieldValue>> = { n2: { "f-dir": "o-up" } },
  overrides: Partial<WorkText> = {},
): WorkText {
  const nodeOf = planTree(NODES);
  return treeWork({
    storyLine: (id) => {
      const line = lineNow(LINES, id);
      return line === undefined ? undefined : { ...line, description: "", fields: id === "l1" ? EMOTION : [] };
    },
    planNode: (id) => {
      const node = nodeOf(id);
      return node === undefined ? undefined : { ...node, fieldValues: values[id] ?? {} };
    },
    ...overrides,
  });
}

/** 改 `n2` 的两格字段值：作用 → 铺垫、方向 ↗ 上行 → ↘ 下行（**模型给的先后是作用在前**，卡上照模板先后，方向在前）。 */
function planValuesItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return planFieldsItem({
    id: "pv1",
    variantGroup: "g-pv1",
    payload: { values: { "f-role": "o-role-0", "f-dir": "o-down" } },
    base: { exists: true, title: "青绫私信", timePointId: null, values: { "f-dir": "o-up" } },
    ...overrides,
  });
}

describe("改计划节点的字段值（plan.node.fields 的 values，C2 B 步）· 判定", () => {
  it("ready：一格一行、照模板先后；键同设定卡那几格 `field:<字段 id>`，标签是字段名、值是选项文字；采纳照 payload 原样写", () => {
    const verdict = assess(planValuesItem(), fieldTreeWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.before).toEqual({
      "field:f-dir": { label: "方向", value: "↗ 上行" },
      "field:f-role": { label: "作用", value: null },
    });
    expect(verdict.detail.after).toEqual({
      "field:f-dir": { label: "方向", value: "↘ 下行" },
      "field:f-role": { label: "作用", value: "铺垫" },
    });
    expect(Object.keys(verdict.detail.after)).toEqual(["field:f-dir", "field:f-role"]);
    expect(verdict.apply).toEqual({ to: "planNodeFields", id: "n2", patch: { values: { "f-role": "o-role-0", "f-dir": "o-down" } } });
    expect(cardTitle(planValuesItem(), fieldTreeWork())).toBe("计划节点修改：青绫私信");
  });

  it("落不下去 → 目标已经找不到：选项外的值、那一格不在节点那条线的模板里、线没有模板、节点不在、提议那一刻就不在", () => {
    // 两侧一起断：好好的那一条是 ready，下面每一刀各自把它打成 missing。「选项外的值」那一刀守的是前端判定层也认值在不在模板里。
    expect(assess(planValuesItem(), fieldTreeWork()).outcome).toBe("ready");
    const n9 = planValuesItem({ target: { id: "n9" }, base: { exists: true, title: "北衙抄档旧事", timePointId: null, values: {} } });
    const cuts: [string, ChangeItemView, WorkText][] = [
      ["选项外的值", planValuesItem({ payload: { values: { "f-dir": "o-nope" } } }), fieldTreeWork()],
      ["多选的值给单选", planValuesItem({ payload: { values: { "f-dir": ["o-up"] } } }), fieldTreeWork()],
      ["不在模板里的一格", planValuesItem({ payload: { values: { "f-other": "x" } } }), fieldTreeWork()],
      ["节点那条线没有模板", n9, fieldTreeWork()],
      ["线上没有 fields 这一格", planValuesItem(), fieldTreeWork(undefined, { storyLine: (id) => lineNow(LINES, id) })],
      ["节点不在", planValuesItem(), fieldTreeWork(undefined, { planNode: () => undefined })],
      ["提议那一刻就不在", planValuesItem({ base: { exists: false } }), fieldTreeWork()],
    ];
    for (const [why, one, book] of cuts) expect([why, assess(one, book).outcome]).toEqual([why, "missing"]);
    // 找不到那一档只摆本来想改成什么（照模板翻名字）。
    const gone = assess(planValuesItem(), fieldTreeWork(undefined, { planNode: () => undefined }));
    if (gone.outcome !== "missing" || gone.detail.of !== "structural") throw new Error("应该是几格字段的 missing");
    expect(Object.keys(gone.detail.after)).toEqual(["field:f-role", "field:f-dir"]);
  });

  it("只比要改的那几格：那一格提议之后变过 → 已经变过 · 那一格（照给采纳）；变的是别的格 → 照样 ready；空值之间不分", () => {
    expect(assess(planValuesItem(), fieldTreeWork({ n2: { "f-dir": "o-flat" } }))).toMatchObject({
      outcome: "drifted",
      changedField: "方向",
      apply: { to: "planNodeFields", id: "n2" },
    });
    expect(assess(planValuesItem(), fieldTreeWork({ n2: { "f-dir": "o-up", "f-x": "别的线留下的" } })).outcome).toBe("ready");
    const fromBlank = planValuesItem({ payload: { values: { "f-role": "o-role-3" } }, base: { exists: true, title: "青绫私信", timePointId: null, values: {} } });
    expect(assess(fromBlank, fieldTreeWork({ n2: { "f-role": null } })).outcome).toBe("ready");
  });

  it("清掉一格（空值）：「后」是没有值；几格都已经是要写的值了就全摆", () => {
    const clear = assess(planValuesItem({ payload: { values: { "f-dir": null } } }), fieldTreeWork());
    if (clear.outcome !== "ready" || clear.detail.of !== "structural") throw new Error(`应该是 ready：${clear.outcome}`);
    expect(clear.detail.after).toEqual({ "field:f-dir": { label: "方向", value: null } });
    const done = assess(planValuesItem(), fieldTreeWork({ n2: { "f-dir": "o-down", "f-role": "o-role-0" } }));
    if (done.outcome !== "drifted" || done.detail.of !== "structural") throw new Error(`应该是 drifted：${done.outcome}`);
    expect(Object.keys(done.detail.after)).toEqual(["field:f-dir", "field:f-role"]);
  });

  it("形状不对的一律「我暂时不认识」：values 空 / 不是表 / 值不是字段值的形状；标题、时间那两格照旧", () => {
    for (const values of [{}, "铺垫", { "f-dir": 1 }, { "f-dir": ["o-up", 2] }]) {
      expect([values, assess(planValuesItem({ payload: { values } }), fieldTreeWork()).outcome]).toEqual([values, "unrecognised"]);
    }
    // 老的那两格没被这一格带坏。
    expect(assess(planFieldsItem(), treeWork()).outcome).toBe("ready");
  });

  it("已采纳的画它自己记下的前后两版（采纳记录），名字、选项文字照节点那条线现在的模板翻", () => {
    const shown = settledShow(
      planValuesItem({
        status: "adopted",
        application: {
          kind: "planNodeFields",
          planNodeId: "n2",
          before: { values: { "f-dir": "o-up", "f-role": null } },
          after: { values: { "f-dir": "o-down", "f-role": "o-role-0" } },
        },
      }),
      fieldTreeWork({ n2: { "f-dir": "o-down", "f-role": "o-role-0" } }),
    );
    expect(shown).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { "field:f-dir": { label: "方向", value: "↗ 上行" }, "field:f-role": { label: "作用", value: null } },
        after: { "field:f-dir": { label: "方向", value: "↘ 下行" }, "field:f-role": { label: "作用", value: "铺垫" } },
      },
    });
  });
});

describe("新添计划节点 / 新建关系带字段值（plan.node.add、relation.add 的 values，C2 B 步）", () => {
  const withNodeValues = (values: unknown, target: Record<string, unknown> = { line_id: "l1", parent_id: null, after_id: "n1" }) =>
    planAddItem({ target, payload: { ...planAddItem().payload, values } });

  it("新添节点带字段值：原来那几行后面一格一行（照模板先后），采纳那一笔原样带上 `values`；不带的老样子一格不多", () => {
    const verdict = assess(withNodeValues({ "f-role": "o-role-3", "f-dir": "o-down" }), fieldTreeWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.after["field:f-dir"]).toEqual({ label: "方向", value: "↘ 下行" });
    expect(verdict.detail.after["field:f-role"]).toEqual({ label: "作用", value: "转折" });
    expect(Object.keys(verdict.detail.after).slice(-2)).toEqual(["field:f-dir", "field:f-role"]);
    expect(verdict.apply).toMatchObject({ to: "planNodeAdd", id: MINTED, values: { "f-role": "o-role-3", "f-dir": "o-down" } });
    const plain = assess(planAddItem(), fieldTreeWork());
    if (plain.outcome !== "ready") throw new Error(`应该是 ready：${plain.outcome}`);
    expect("values" in plain.apply).toBe(false);
    expect(Object.keys(plain.detail.of === "structural" ? plain.detail.after : {}).some((key) => key.startsWith("field:"))).toBe(false);
  });

  it("值不合它要落进的那条线的模板 → 目标已经找不到；values 形状不对 → 我暂时不认识", () => {
    expect(assess(withNodeValues({ "f-dir": "o-up" }), fieldTreeWork()).outcome).toBe("ready");
    expect(assess(withNodeValues({ "f-dir": "o-nope" }), fieldTreeWork()).outcome).toBe("missing");
    // l2 没有模板：同一格落到 l2 上就落不下去。
    expect(assess(withNodeValues({ "f-dir": "o-up" }, { line_id: "l2", parent_id: null, after_id: null }), fieldTreeWork()).outcome).toBe("missing");
    expect(assess(withNodeValues({}), fieldTreeWork()).outcome).toBe("unrecognised");
    expect(assess(withNodeValues({ "f-dir": 3 }), fieldTreeWork()).outcome).toBe("unrecognised");
  });

  it("新建关系带字段值：按关系那个分类的模板认，卡上一格一行；采纳原样带上 `values`；选项外的值落不下去", () => {
    const book = treeWork({ cardCategories: FIELD_CATEGORIES });
    const withRelationValues = (values: unknown) =>
      relationAddItem({ payload: { ...relationAddItem().payload, values } });
    const verdict = assess(withRelationValues({ "f-trust": "o-lo" }), book);
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.after["field:f-trust"]).toEqual({ label: "信任", value: "低" });
    expect(verdict.apply).toMatchObject({ to: "relationAdd", id: MINTED, values: { "f-trust": "o-lo" } });
    expect(assess(withRelationValues({ "f-trust": "o-nope" }), book).outcome).toBe("missing");
    expect(assess(withRelationValues({ "f-side": "o-good" }), book).outcome).toBe("missing");
    expect(assess(withRelationValues({}), book).outcome).toBe("unrecognised");
    const plain = assess(relationAddItem(), book);
    expect(plain.outcome === "ready" && "values" in plain.apply).toBe(false);
  });
});

/** 给 `l2` 套「情绪折线」（`set_template`），提议那一刻 `l2` 没有描述、没有模板。 */
function lineSettingsItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "sls1",
    variantGroup: "g-sls1",
    kind: "story_line.settings",
    target: { id: "l2" },
    payload: { fields: EMOTION },
    base: { exists: true, title: "北衙旧案", description: "", fields: [] },
    ...overrides,
  });
}

/** `lineWork` 那两根线，`l2` 现在的描述 / 模板照给的写。 */
function settingsWork(l2: { description?: string; fields?: FieldDef[] } = {}): WorkText {
  const base = lineWork();
  return lineWork({}, {
    storyLine: (id) => {
      const line = base.storyLine(id);
      return line === undefined ? undefined : id === "l2" ? { ...line, description: "", fields: [], ...l2 } : line;
    },
  });
}

const EMOTION_WORDS =
  "方向（单选：↗ 上行、↘ 下行、→ 平）；作用（单选：铺垫、悬念、冲突、转折、爽点、反应、收获、余韵、日常、过渡、钩子）";

describe("改故事线的设置（story_line.settings，第 47 类）· 判定", () => {
  it("换模板 ready：卡上「节点模板」旧 → 新（预设名）、「字段」旧 → 新；采纳照 payload 原样写；类名、标题、两个 badge", () => {
    const verdict = assess(lineSettingsItem(), settingsWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.before).toEqual({
      template: { label: "节点模板", value: null },
      templateFields: { label: "字段", value: null },
    });
    expect(verdict.detail.after).toEqual({
      template: { label: "节点模板", value: "情绪折线" },
      templateFields: { label: "字段", value: EMOTION_WORDS },
    });
    expect(verdict.apply).toEqual({ to: "storyLineSettings", id: "l2", fields: EMOTION });
    expect(cardTitle(lineSettingsItem(), settingsWork())).toBe("故事线设置修改：北衙旧案");
    expect(kindBadges("story_line.settings")).toEqual({ family: "storyline", act: "edit" });
  });

  it("改作用描述 ready：旧 → 新，只摆这一样；清空是「后」没有值", () => {
    const describeItem = lineSettingsItem({ payload: { description: "期待账：记每个期待的埋和兑现" } });
    const verdict = assess(describeItem, settingsWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.before).toEqual({ description: { label: "作用描述", value: null } });
    expect(verdict.detail.after).toEqual({ description: { label: "作用描述", value: "期待账：记每个期待的埋和兑现" } });
    expect(verdict.apply).toEqual({ to: "storyLineSettings", id: "l2", description: "期待账：记每个期待的埋和兑现" });
    const clear = assess(
      lineSettingsItem({ payload: { description: "" }, base: { exists: true, title: "北衙旧案", description: "旧的", fields: [] } }),
      settingsWork({ description: "旧的" }),
    );
    expect(clear).toMatchObject({ outcome: "ready", detail: { after: { description: { value: null } } } });
  });

  it("模板和哪个预设都不逐字一样：写「自定义模板」；只换了一格的字段表只摆「字段」那一行", () => {
    const custom = EMOTION.map((field) => (field.id === "f-dir" ? { ...field, name: "走向" } : field));
    const verdict = assess(
      lineSettingsItem({ payload: { fields: custom }, base: { exists: true, title: "北衙旧案", description: "", fields: EMOTION } }),
      settingsWork({ fields: EMOTION }),
    );
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.after.template).toEqual({ label: "节点模板", value: "自定义模板" });
    expect(verdict.detail.before.template).toEqual({ label: "节点模板", value: "情绪折线" });
    expect(templateTitle(custom)).toBe(CUSTOM_TEMPLATE);
    expect(templateTitle(EMOTION)).toBe("情绪折线");
    expect(templateTitle([])).toBeNull();
    // 期待账那一份：名字、类型、选项文字照预设，id 随便。
    expect(templateTitle(mintPreset(FIELD_TEMPLATE_PRESETS[1], (() => { let n = 0; return () => `x${(n += 1)}`; })()))).toBe("期待账");
  });

  // 这里不给 `settingsDropImpact`（现算那一格，EXP-BATCH4 P2），走的是缺了才照 `base.impact` 那一支；产品接线层一定给、照现在的书现算，
  // 守在 `cardCategoryChanges.test`「现算」那一条和 `agent/change-apply.test`「换模板会清掉值」。
  it("换模板会清掉值：最后一行「采纳后 会清掉 N 个节点上的值：……」；没给现算那一格（早先的夹具）才照提议那一刻的 base.impact", () => {
    const impact = {
      nodes: 3,
      fields: [{ id: "f-dir", name: "方向", nodes: 3 }],
      options: [{ fieldId: "f-role", fieldName: "作用", optionId: "o-role-4", label: "爽点", nodes: 1 }],
    };
    const verdict = assess(
      lineSettingsItem({ payload: { fields: [LINE_ROLE] }, base: { exists: true, title: "北衙旧案", description: "", fields: EMOTION, impact } }),
      settingsWork({ fields: EMOTION }),
    );
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.after.impact).toEqual({ label: "采纳后", value: "会清掉 3 个节点上的值：「方向」3 个节点、「作用」的选项「爽点」1 个节点" });
    expect(Object.keys(verdict.detail.after).at(-1)).toBe("impact");
    // 不清掉值（影响数是 0、或者改的是描述）就没有这一行。
    const none = assess(lineSettingsItem({ base: { exists: true, title: "北衙旧案", description: "", fields: [], impact: { nodes: 0, fields: [], options: [] } } }), settingsWork());
    expect(none.outcome === "ready" && none.detail.of === "structural" && "impact" in none.detail.after).toBe(false);
  });

  it("只比要改的那一样：模板提议之后变过 → 已经变过 · 节点模板；描述变过而改的是模板 → 照样 ready", () => {
    expect(assess(lineSettingsItem(), settingsWork({ fields: [LINE_DIR] }))).toMatchObject({ outcome: "drifted", changedField: "节点模板" });
    expect(assess(lineSettingsItem(), settingsWork({ description: "作者后来写的" })).outcome).toBe("ready");
    const describeItem = lineSettingsItem({ payload: { description: "新的" } });
    expect(assess(describeItem, settingsWork({ description: "作者后来写的" }))).toMatchObject({ outcome: "drifted", changedField: "作用描述" });
    expect(assess(describeItem, settingsWork({ fields: [LINE_DIR] })).outcome).toBe("ready");
  });

  it("落不下去 → 目标已经找不到：线不在、提议那一刻就不在、新模板里有一格同 id 换了类型", () => {
    expect(assess(lineSettingsItem({ target: { id: "l9" } }), settingsWork()).outcome).toBe("missing");
    expect(assess(lineSettingsItem({ base: { exists: false } }), settingsWork()).outcome).toBe("missing");
    const retyped = [{ ...LINE_DIR, type: "text" as const, options: [] }];
    expect(
      assess(lineSettingsItem({ payload: { fields: retyped }, base: { exists: true, title: "北衙旧案", description: "", fields: [LINE_DIR] } }), settingsWork({ fields: [LINE_DIR] }))
        .outcome,
    ).toBe("missing");
  });

  it("形状不对的一律「我暂时不认识」：两样都没有、多了别的键、描述不是字、模板不是一份合规矩的字段表", () => {
    const bad: unknown[] = [
      {},
      { title: "x" },
      { description: 1 },
      { fields: "情绪折线" },
      { fields: [{ id: "f", name: "  ", type: "single", options: [] }] },
      { fields: [{ id: "f", name: "方向", type: "text", options: [{ id: "o", label: "x" }] }] },
      { fields: [{ ...LINE_DIR }, { ...LINE_ROLE, name: "方向" }] },
      { fields: [{ ...LINE_DIR, type: "rating" }] },
    ];
    for (const payload of bad) {
      expect([payload, assess(lineSettingsItem({ payload: payload as Record<string, unknown> }), settingsWork()).outcome]).toEqual([payload, "unrecognised"]);
    }
  });

  it("已采纳的画记录里那一份前后；采纳时清掉过值，说一句清掉了几个节点上的", () => {
    const shown = settledShow(
      lineSettingsItem({
        status: "adopted",
        application: {
          kind: "storyLineSettings",
          lineId: "l2",
          before: { fields: [] },
          after: { fields: EMOTION },
          droppedValues: { n9: { "f-old": "x" } },
        },
      }),
      settingsWork({ fields: EMOTION }),
    );
    expect(shown).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { template: { label: "节点模板", value: null }, templateFields: { label: "字段", value: null } },
        after: {
          template: { label: "节点模板", value: "情绪折线" },
          templateFields: { label: "字段", value: EMOTION_WORDS },
          impact: { label: "采纳时", value: "清掉了 1 个节点上的值" },
        },
      },
    });
  });
});

describe("新添故事线带作用描述和节点模板（story_line.add 的 description / fields，C2 B 步）", () => {
  it("带了：原来那几行后面摆「作用描述」「节点模板」「字段」；采纳那一笔原样带上；空的不摆", () => {
    const verdict = assess(
      addLineItem({ payload: { id: "l9", title: "南市火案", color: "#d9822b", description: "记南市火案的线索", fields: EMOTION } }),
      lineWork(),
    );
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error(`应该是 ready：${verdict.outcome}`);
    expect(verdict.detail.after).toMatchObject({
      description: { label: "作用描述", value: "记南市火案的线索" },
      template: { label: "节点模板", value: "情绪折线" },
      templateFields: { label: "字段", value: EMOTION_WORDS },
    });
    expect(verdict.apply).toEqual({
      to: "storyLineAdd",
      id: "l9",
      afterId: "l1",
      title: "南市火案",
      color: "#d9822b",
      description: "记南市火案的线索",
      fields: EMOTION,
    });
    const blank = assess(addLineItem({ payload: { id: "l9", title: "南市火案", color: "#d9822b", description: "", fields: [] } }), lineWork());
    if (blank.outcome !== "ready" || blank.detail.of !== "structural") throw new Error(`应该是 ready：${blank.outcome}`);
    expect(Object.keys(blank.detail.after)).toEqual(["title", "color", "afterId"]);
    expect(blank.apply).toMatchObject({ description: "", fields: [] });
    // 老提议两格都没有：采纳那一笔也没有（建出来的线没有描述、没有模板，同从前）。
    const old = assess(addLineItem(), lineWork());
    expect(old.outcome === "ready" && ("description" in old.apply || "fields" in old.apply)).toBe(false);
  });

  it("两格不成形 → 我暂时不认识", () => {
    for (const extra of [{ description: 1 }, { fields: "情绪折线" }, { fields: [{ id: "", name: "方向", type: "text", options: [] }] }]) {
      const one = addLineItem({ payload: { ...addLineItem().payload, ...extra } });
      expect([extra, assess(one, lineWork()).outcome]).toEqual([extra, "unrecognised"]);
    }
  });
});

describe("新增关系 · 迁移之前记下的老提议（payload 没有 `value`）", () => {
  const old = item({
    kind: "relation.add",
    target: { a_id: "k1", b_id: "k2" },
    payload: { id: "rel9", type: "怀疑", directed: true, description: "" },
    base: {},
  });

  it("照迁移的规矩读：那时的 `type` 是线上的字——建成值「怀疑」、未分类；卡上两行也这么写", () => {
    const verdict = assess(old, cardFieldsWork());
    expect(verdict).toMatchObject({
      outcome: "ready",
      apply: { to: "relationAdd", id: "rel9", type: "", value: "怀疑", directed: true },
    });
  });

  it("新记的（带 `value`，空也带）照新形状读：`type` 就是分类", () => {
    const fresh = { ...old, payload: { id: "rel9", type: "人物关系", value: "", directed: true, description: "" } };
    expect(assess(fresh, cardFieldsWork())).toMatchObject({
      outcome: "ready",
      apply: { to: "relationAdd", type: "人物关系", value: "" },
    });
  });
});

/**
 * 「青绫纸」那一章的正文，三段。偏移是 UTF-16（这几段全在 BMP 里，和字数一样）：
 * 第一段 [0,9]、第二段 [11,35]、第三段 [37,45]，段与段之间是一个空行。
 */
const BEAT_TEXT =
  "雨落到第三更才停。\n\n信是用旧年的青绫纸封的。这种纸只在北衙内库里有。\n\n可火光已经亮了。";

/** 把最后一段删掉之后的正文：只剩 [0,35]。 */
const BEAT_TEXT_CUT = "雨落到第三更才停。\n\n信是用旧年的青绫纸封的。这种纸只在北衙内库里有。";

function beatNow(one: Partial<BeatNow> & { id: string; title: string }): BeatNow {
  return {
    chapterId: "c3",
    rangeStart: null,
    rangeEnd: null,
    color: "#64748b",
    tailFollowing: false,
    afterId: null,
    siblings: ["b4", "b5"],
    ...one,
  };
}

/**
 * 一本「青绫纸」那一章有两个节拍的书：`b4`「雨停」压着第一段，`b5`「未拆的信」压着第二段，
 * **第三段没有节拍**。`b1`「夜试」在另一章（`c1`），用来试「落点在别章」。
 */
function beatWork(
  overrides: Partial<WorkText> = {},
  beats: Record<string, Partial<BeatNow>> = {},
): WorkText {
  const table: Record<string, BeatNow> = {
    b4: beatNow({ id: "b4", title: "雨停", rangeStart: 0, rangeEnd: 9, ...beats["b4"] }),
    b5: beatNow({
      id: "b5",
      title: "未拆的信",
      rangeStart: 11,
      rangeEnd: 35,
      afterId: "b4",
      ...beats["b5"],
    }),
    b1: beatNow({ id: "b1", chapterId: "c1", title: "夜试", siblings: ["b1"] }),
  };
  return work({
    chapters: { c3: BEAT_TEXT },
    chapter: (id) =>
      id === "c3"
        ? chapterNow({ id: "c3", title: "青绫纸", hasBeats: true, beats: ["b4", "b5"] })
        : undefined,
    beat: (id) => table[id],
    ...overrides,
  });
}

/** 一条「在 `b5` 后面新添一个节拍，压着第三段」的提议。新添：`base` 是空的。 */
function addBeatItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ba1",
    variantGroup: "g-ba1",
    kind: "beat.add",
    target: { chapterId: "c3", afterId: "b5" },
    payload: {
      beatId: "b9",
      chapterId: "c3",
      afterId: "b5",
      title: "火光",
      rangeStart: 37,
      rangeEnd: 45,
      color: "#64748b",
      tailFollowing: false,
    },
    base: {},
    ...overrides,
  });
}

/** 一条「把 `b5` 从第二段挪到第三段」的提议，`base` 对齐现值，好让 `assess` 说 `ready`。 */
function rangeBeatItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "br1",
    variantGroup: "g-br1",
    kind: "beat.range",
    target: { beatId: "b5" },
    payload: { beatId: "b5", rangeStart: 37, rangeEnd: 45 },
    base: { chapterId: "c3", rangeStart: 11, rangeEnd: 35 },
    ...overrides,
  });
}

/**
 * 一本两卷的书：卷一 [c1 入司, c2 名册, c3 青绫纸]，卷二 [c7 旧档重启, c8 认纸]。`ChapterNow` 的
 * `afterId` / `siblings` 照这张表算好——接线层用 `model.ts` 算，这一层只收结果。
 */
function chapterMoveWork(
  overrides: Partial<WorkText> = {},
  layout: Record<string, string[]> = { v1: ["c1", "c2", "c3"], v2: ["c7", "c8"] },
): WorkText {
  const titles: Record<string, string> = {
    c1: "入司",
    c2: "名册",
    c3: "青绫纸",
    c7: "旧档重启",
    c8: "认纸",
  };
  const table: Record<string, ChapterNow> = {};
  for (const [key, order] of Object.entries(layout)) {
    const volumeId = key === "卷外" ? null : key;
    order.forEach((id, index) => {
      table[id] = chapterNow({
        id,
        title: titles[id] ?? id,
        volumeId,
        afterId: index === 0 ? null : order[index - 1],
        siblings: order,
      });
    });
  }
  return work({ volume: volumeNow, chapter: (id) => table[id], ...overrides });
}

/** 一条「把 `c3` 挪到卷二、排在 `c7` 后面」的提议。base 是提议那一刻的卷一。 */
function moveChapterItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "cm1",
    variantGroup: "g-cm1",
    kind: "chapter.move",
    target: { chapterId: "c3" },
    payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
    base: { volumeId: "v1", siblings: ["c1", "c2", "c3"] },
    ...overrides,
  });
}

/** 「青绫纸」那一章的三个节拍 [b4 雨停, b5 未拆的信, b6 南市火光]；`b1` 夜试在 `c1`。 */
function beatMoveWork(
  overrides: Partial<WorkText> = {},
  order: string[] = ["b4", "b5", "b6"],
): WorkText {
  const titles: Record<string, string> = { b4: "雨停", b5: "未拆的信", b6: "南市火光" };
  const table: Record<string, BeatNow> = {
    b1: beatNow({ id: "b1", chapterId: "c1", title: "夜试", siblings: ["b1"] }),
  };
  order.forEach((id, index) => {
    table[id] = beatNow({
      id,
      title: titles[id] ?? id,
      afterId: index === 0 ? null : order[index - 1],
      siblings: order,
    });
  });
  return work({
    chapter: (id) =>
      id === "c3"
        ? chapterNow({ id: "c3", title: "青绫纸", hasBeats: true, beats: order })
        : id === "c1"
          ? chapterNow({ id: "c1", title: "入司", hasBeats: true, beats: ["b1"] })
          : undefined,
    beat: (id) => table[id],
    ...overrides,
  });
}

/** 一条「把 `b4` 挪到 `b5` 后面」的提议。 */
function moveBeatItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "bm1",
    variantGroup: "g-bm1",
    kind: "beat.move",
    target: { beatId: "b4" },
    payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
    base: { chapterId: "c3", siblings: ["b4", "b5", "b6"] },
    ...overrides,
  });
}

/**
 * 一条「把 `c1`「青绫纸」删了」的提议。base 是合同那两格 `{title, volumeId}`（S0-a 改回合同）——
 * 卡上那一行的章名取自它。
 */
function removeChapterItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "cd1",
    variantGroup: "g-cd1",
    kind: "chapter.remove",
    target: { chapterId: "c1" },
    payload: { chapterId: "c1" },
    base: { title: "青绫纸", volumeId: null },
    ...overrides,
  });
}

/** 一条「把 `b5`「未拆的信」删了」的提议。base 是合同那两格 `{chapterId, title}`。 */
function removeBeatItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "bd1",
    variantGroup: "g-bd1",
    kind: "beat.remove",
    target: { beatId: "b5" },
    payload: { beatId: "b5" },
    base: { chapterId: "c3", title: "未拆的信" },
    ...overrides,
  });
}

/* --------------------------------------------------------------------------
 * 拆章 / 拆节拍（提议卡 S7）
 * ------------------------------------------------------------------------ */

/** `structureSplit.testkit.ts` 那本书：卷 `vs` 三章 `sA`「雨夜」/ `sB`「两段」/ `sC`「空章」。 */
const splitBookNow = splitBook();

/**
 * 那本书的 `WorkText`：章与节拍两张查表照接线层（`VariantAWrite.tsx` 的 `chapterNow` / `beatNow`）的口径拼，
 * `manuscript` 就是整份书稿。`manuscript` 可以另给——测「现在的结构变了」用。
 */
function splitWork(book: Work = splitBookNow, manuscript: ManuscriptNow = manuscriptOf(book)): WorkText {
  return work({
    chapters: { ...manuscript.chapterTexts },
    chapter: (id) => {
      const one = book.chapters.find((chapter) => chapter.id === id);
      if (one === undefined) return undefined;
      const siblings = book.chapters
        .filter((chapter) => chapter.volumeId === one.volumeId)
        .sort((a, b) => a.position - b.position)
        .map((chapter) => chapter.id);
      return chapterNow({
        id: one.id,
        title: one.title,
        volumeId: one.volumeId,
        siblings,
        hasBeats: one.beats.length > 0,
        beats: one.beats.map((beat) => beat.id),
      });
    },
    beat: (id) => {
      const holder = book.chapters.find((chapter) => chapter.beats.some((beat) => beat.id === id));
      const one = holder?.beats.find((beat) => beat.id === id);
      if (holder === undefined || one === undefined) return undefined;
      return beatNow({
        id: one.id,
        chapterId: holder.id,
        title: one.title,
        rangeStart: one.range?.start ?? null,
        rangeEnd: one.range?.end ?? null,
        color: one.color,
        tailFollowing: one.tailFollowing,
        siblings: holder.beats.map((beat) => beat.id),
      });
    },
    manuscript,
  });
}

/** 一条「把雨夜从『火起。』那一段拆开」的提议：offset 11，新章 `sN`「火起」。base / preview 照后端那样给。 */
function splitChapterItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  const before = chapterStructureOf(splitBookNow, "sA");
  const after = plannedChapterSplit(before, 11, "sN", "火起");
  return item({
    id: "cs1",
    variantGroup: "g-cs1",
    kind: "chapter.split",
    target: { chapterId: "sA" },
    payload: { chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", preview: { before, after } },
    base: before,
    ...overrides,
  });
}

/** 一条「把『两段一起』从第二段拆开」的提议：offset 5，新节拍 `bBn`「二段」。 */
function splitBeatItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  const before = beatStructureNow(manuscriptOf(splitBookNow), "sB", ["bB1"]);
  if (before === null) throw new Error("fixture broken: 现算不出 sB 的节拍结构");
  const after = plannedBeatSplit(before, "bB1", 5, "bBn", "二段");
  return item({
    id: "bs1",
    variantGroup: "g-bs1",
    kind: "beat.split",
    target: { beatId: "bB1" },
    payload: { beatId: "bB1", newBeatId: "bBn", offset: 5, newTitle: "二段", preview: { before, after } },
    base: before,
    ...overrides,
  });
}

/** 一条「把雨夜和两段合成一章，留雨夜」的提议。base / preview 照后端那样给（`plannedChapterMerge` 手抄 `plan_chapter_merge`）。 */
function mergeChapterItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  const before = chapterStructureNow(manuscriptOf(splitBookNow), ["sA", "sB"]);
  if (before === null) throw new Error("fixture broken: 现算不出 sA、sB 的结构");
  const after = plannedChapterMerge(before, ["sA", "sB"], "sA");
  return item({
    id: "cm1",
    variantGroup: "g-cm1",
    kind: "chapter.merge",
    target: { chapterIds: ["sA", "sB"] },
    payload: { chapterIds: ["sA", "sB"], keepChapterId: "sA", preview: { before, after } },
    base: before,
    ...overrides,
  });
}

/** 一条「把雨夜里『信』『火』两个节拍合成一个，留『信』」的提议。 */
function mergeBeatItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  const before = beatStructureNow(manuscriptOf(splitBookNow), "sA", ["bA2", "bA3"]);
  if (before === null) throw new Error("fixture broken: 现算不出 sA 的节拍结构");
  const after = plannedBeatMerge(before, ["bA2", "bA3"], "bA2");
  return item({
    id: "bm1",
    variantGroup: "g-bm1",
    kind: "beat.merge",
    target: { beatIds: ["bA2", "bA3"] },
    payload: { beatIds: ["bA2", "bA3"], keepBeatId: "bA2", preview: { before, after } },
    base: before,
    ...overrides,
  });
}

const words = (text: string) => manuscriptCharacterCount(text, 0, text.length);

/* ---- 提议卡 fe-newkinds：章纲 / 卷纲、故事线、卷那十类的夹具（be 接口说明 §1 的形状） ---- */

/** 两根线：l1 主线、l2 北衙旧案。`nodes` 说哪根线下挂着几个计划节点。 */
function lineWork(nodes: Record<string, number> = {}, overrides: Partial<WorkText> = {}): WorkText {
  const titles: Record<string, string> = { l1: "主线", l2: "北衙旧案" };
  const order = Object.keys(titles);
  return work({
    storyLine: (id) => {
      const title = titles[id];
      if (title === undefined) return undefined;
      const at = order.indexOf(id);
      return {
        id,
        title,
        color: "#5b8def",
        afterId: at <= 0 ? null : order[at - 1],
        siblings: order,
        nodeCount: nodes[id] ?? 0,
      };
    },
    ...overrides,
  });
}

/** 两卷：v1 卷一、v2 卷二。`chapters` 说哪一卷里有几章，`outlines` 是各卷现在的卷纲。 */
function volumeWork(
  chapters: Record<string, number> = {},
  outlines: Record<string, string> = {},
  overrides: Partial<WorkText> = {},
): WorkText {
  const titles: Record<string, string> = { v1: "卷一", v2: "卷二" };
  const order = Object.keys(titles);
  return work({
    volume: (id) => {
      const title = titles[id];
      if (title === undefined) return undefined;
      const at = order.indexOf(id);
      return {
        id,
        title,
        outline: outlines[id] ?? "",
        afterId: at <= 0 ? null : order[at - 1],
        siblings: order,
        chapterCount: chapters[id] ?? 0,
      };
    },
    ...overrides,
  });
}

/** 一本只有 `c1`「青绫纸」的书，章纲是 `outline`。 */
function outlineWork(outline: string): WorkText {
  return work({ chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "青绫纸", outline }) : undefined) });
}

function chapterOutlineItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "co1",
    variantGroup: "g-co1",
    kind: "chapter.outline",
    target: { chapter_id: "c1" },
    payload: { outline: "沈砚第一次值夜。" },
    base: { exists: true, chapter_id: "c1", outline: "" },
    ...overrides,
  });
}

function volumeOutlineItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "vo1",
    variantGroup: "g-vo1",
    kind: "volume.outline",
    target: { volume_id: "v1" },
    payload: { outline: "巡夜司这一年。" },
    base: { exists: true, volume_id: "v1", outline: "" },
    ...overrides,
  });
}

function addLineItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "sla1",
    variantGroup: "g-sla1",
    kind: "story_line.add",
    target: { after_id: "l1" },
    payload: { id: "l9", title: "南市火案", color: "#d9822b" },
    base: { siblings: ["l1", "l2"] },
    ...overrides,
  });
}

function renameLineItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "slr1",
    variantGroup: "g-slr1",
    kind: "story_line.rename",
    target: { id: "l2" },
    payload: { title: "北衙旧档" },
    base: { exists: true, title: "北衙旧案" },
    ...overrides,
  });
}

function moveLineItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "slm1",
    variantGroup: "g-slm1",
    kind: "story_line.move",
    target: { id: "l2" },
    payload: { after_id: null },
    base: { siblings: ["l1", "l2"] },
    ...overrides,
  });
}

function removeLineItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "sld1",
    variantGroup: "g-sld1",
    kind: "story_line.remove",
    target: { id: "l2" },
    payload: {},
    base: { exists: true, title: "北衙旧案", color: "#5b8def", position: 1 },
    ...overrides,
  });
}

function addVolumeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "va1",
    variantGroup: "g-va1",
    kind: "volume.add",
    target: { afterId: "v1" },
    payload: { volumeId: "v9", afterId: "v1", title: "卷三", outline: "南市那一年。" },
    base: { siblings: ["v1", "v2"] },
    ...overrides,
  });
}

function renameVolumeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "vr1",
    variantGroup: "g-vr1",
    kind: "volume.rename",
    target: { volumeId: "v2" },
    payload: { volumeId: "v2", title: "卷二 · 旧档" },
    base: { exists: true, title: "卷二" },
    ...overrides,
  });
}

function moveVolumeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "vm1",
    variantGroup: "g-vm1",
    kind: "volume.move",
    target: { volumeId: "v2" },
    payload: { volumeId: "v2", afterId: null },
    base: { siblings: ["v1", "v2"] },
    ...overrides,
  });
}

function removeVolumeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "vd1",
    variantGroup: "g-vd1",
    kind: "volume.remove",
    target: { volumeId: "v2" },
    payload: { volumeId: "v2" },
    base: { exists: true, title: "卷二", outline: "", position: 1 },
    ...overrides,
  });
}

/** n1「沈砚入巡夜司」现在有两段（对应正文那三类的夹具，`WIRED` 要用，所以排在它前面）：ref-a 第1章整章；ref-b 第2章的节拍〈名册〉到第3章，挂在「入司夜」。 */
const REF_A = { id: "ref-a", position: 0, from: { chapterId: "c1", beatId: null }, to: { chapterId: "c1", beatId: null }, timePointId: null };
const REF_B = { id: "ref-b", position: 1, from: { chapterId: "c2", beatId: "b2" }, to: { chapterId: "c3", beatId: null }, timePointId: "t1" };

/** 笔记那 8 类（G 单）`WIRED` 用的书：「旧稿」里一条笔记，「空的」空着。逐类的判定、撤回在 `changeList.notes.test.ts`。 */
function noteWork(): WorkText {
  return work({
    note: (id) => (id === "n1" ? { body: "青绫纸的来历", folderId: "f1", createdAt: "t0", updatedAt: "t1" } : undefined),
    noteFolder: (id) =>
      id === "f1"
        ? { title: "旧稿", parentId: null, notes: 1, folders: 0 }
        : id === "f3"
          ? { title: "空的", parentId: null, notes: 0, folders: 0 }
          : undefined,
  });
}

function noteItem(kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return item({ id: `i-${kind}`, variantGroup: `g-${kind}`, kind, target, payload, base });
}

const WIRED: Record<string, { item: ChangeItemView; work: WorkText }> = {
  "chapter.rename": { item: renameChapterItem(), work: chapterWork() },
  "material.edit": { item: editMaterialItem(), work: materialWork() },
  "writing.rule.add": { item: addRuleItem(), work: work() },
  "chapter.add": { item: addChapterItem(), work: chapterAddWork() },
  "material.add": { item: addMaterialItem(), work: materialWork() },
  "beat.add": { item: addBeatItem(), work: beatWork() },
  "beat.range": { item: rangeBeatItem(), work: beatWork() },
  "chapter.move": { item: moveChapterItem(), work: chapterMoveWork() },
  "beat.move": { item: moveBeatItem(), work: beatMoveWork() },
  "chapter.remove": { item: removeChapterItem(), work: chapterWork() },
  "beat.remove": { item: removeBeatItem(), work: beatWork() },
  "chapter.split": { item: splitChapterItem(), work: splitWork() },
  "beat.split": { item: splitBeatItem(), work: splitWork() },
  "chapter.merge": { item: mergeChapterItem(), work: splitWork() },
  "beat.merge": { item: mergeBeatItem(), work: splitWork() },
  "card.add": { item: addCardItem(), work: cardAddWork() },
  // 作者 10-06：改分类 / 改关系的值（第 44 类）。
  "card.fields": { item: cardFieldsItem(), work: cardFieldsWork() },
  // C2（作者 10-10）：从某一刻起改设定卡的字段值（第 46 类，三十二 → 三十三）。
  "card.field_values": { item: fieldValuesItem(), work: fieldValuesWork() },
  // 调整大纲（作者 10-07，三十 → 三十二）：改计划节点的标题 / 时间，和挪节点（新形状，跨线那一条）。
  "plan.node.fields": { item: planFieldsItem(), work: treeWork() },
  "plan.node.move": { item: planSpotItem(), work: treeWork() },
  // 提议卡 fe-newkinds 的十类（十六 → 二十六）。
  "chapter.outline": { item: chapterOutlineItem(), work: outlineWork("") },
  "volume.outline": { item: volumeOutlineItem(), work: volumeWork() },
  "story_line.add": { item: addLineItem(), work: lineWork() },
  "story_line.rename": { item: renameLineItem(), work: lineWork() },
  "story_line.move": { item: moveLineItem(), work: lineWork() },
  "story_line.remove": { item: removeLineItem(), work: lineWork() },
  // C2 B 步（作者 10-10）：改故事线的作用描述 / 节点模板（第 47 类，三十三 → 三十四）。
  "story_line.settings": { item: lineSettingsItem(), work: lineWork() },
  // D（作者 10-14）：设定卡的分类那五类（~~三十四 → 三十九~~ 四十二 → 四十七：挪到 ae71c85 后叠在下面笔记那 8 类上）。逐类的判定在 `cardCategoryChanges.test.ts`。
  "card_category.add": { item: addCategoryItem(), work: categoryWork() },
  "card_category.rename": { item: renameCategoryItem(), work: categoryWork() },
  "card_category.move": { item: moveCategoryItem(), work: categoryWork() },
  "card_category.remove": { item: removeCategoryItem(), work: categoryWork() },
  "card_category.settings": { item: fieldsCategoryItem(), work: categoryWork() },
  "volume.add": { item: addVolumeItem(), work: volumeWork() },
  "volume.rename": { item: renameVolumeItem(), work: volumeWork() },
  "volume.move": { item: moveVolumeItem(), work: volumeWork() },
  "volume.remove": { item: removeVolumeItem(), work: volumeWork() },
  // 对应正文那三类（二十六 → 二十九，作者 10-05）。
  "plan.node.ref.add": { item: addRefItem(), work: refWork() },
  "plan.node.ref.update": { item: updateRefItem(), work: refWork() },
  "plan.node.ref.remove": { item: removeRefItem(), work: refWork() },
  // 笔记、笔记文件夹那 8 类（G 单，作者 10-15，三十四 → 四十二）。
  "note.add": { item: noteItem("note.add", { noteId: "n9" }, { noteId: "n9", body: "南市火情", folderId: "f1" }, { exists: false, noteId: "n9" }), work: noteWork() },
  "note.edit": {
    item: noteItem("note.edit", { noteId: "n1" }, { noteId: "n1", before: { body: "青绫纸的来历" }, after: { body: "青绫纸" } }, { noteId: "n1", before: { body: "青绫纸的来历" } }),
    work: noteWork(),
  },
  "note.move": { item: noteItem("note.move", { noteId: "n1" }, { noteId: "n1", folderId: null }, { exists: true, noteId: "n1", folderId: "f1" }), work: noteWork() },
  "note.remove": {
    item: noteItem("note.remove", { noteId: "n1" }, {}, { exists: true, noteId: "n1", body: "青绫纸的来历", folderId: "f1", createdAt: "t0", updatedAt: "t1" }),
    work: noteWork(),
  },
  "note.folder.add": {
    item: noteItem("note.folder.add", { folderId: "f9" }, { folderId: "f9", title: "人物小传", parentId: null }, { exists: false, folderId: "f9" }),
    work: noteWork(),
  },
  "note.folder.rename": {
    item: noteItem("note.folder.rename", { folderId: "f1" }, { folderId: "f1", before: { title: "旧稿" }, after: { title: "旧" } }, { folderId: "f1", before: { title: "旧稿" } }),
    work: noteWork(),
  },
  "note.folder.move": {
    item: noteItem("note.folder.move", { folderId: "f1" }, { folderId: "f1", parentId: "f3" }, { exists: true, folderId: "f1", parentId: null }),
    work: noteWork(),
  },
  // H 单（作者 10-15，四十二 → 四十七）：参考资料挪 / 删、改节拍的一格、时间轴分组新建 / 解散。逐类的判定、撤回在 `changeList.h.test.ts`。
  "material.move": {
    item: noteItem("material.move", { materialId: "m1" }, { materialId: "m1", afterId: null }, { exists: true, siblings: ["m1"] }),
    work: materialWork(),
  },
  "material.remove": {
    item: noteItem("material.remove", { materialId: "m1" }, { materialId: "m1" }, { exists: true, title: "巡夜司规矩", body: "旧例照抄。", useWhen: "写值夜", position: 0 }),
    work: materialWork(),
  },
  "beat.fields": {
    item: noteItem("beat.fields", { beatId: "b1" }, { beatId: "b1", before: { title: "夜试" }, after: { title: "夜试（改）" } }, { chapterId: "c1", before: { title: "夜试" } }),
    work: beatWork(),
  },
  "time.folder.add": {
    item: noteItem("time.folder.add", { parentId: null, afterId: "t1" }, { folderId: "f9", parentId: null, afterId: "t1", title: "第二章", description: "" }, { exists: false, folderId: "f9", siblings: [] }),
    work: timeWork(),
  },
  "time.folder.dissolve": {
    item: noteItem("time.folder.dissolve", { folderId: "p1" }, { folderId: "p1" }, { exists: true, title: "第一章", description: "", parentId: null, position: 0, childIds: ["t3"], children: [] }),
    work: timeWork(),
  },
  // F 单（作者 10-15，五十二 → 五十五）：写作守则改一格 / 删、改书名。逐类的判定、撤回在 `changeList.f.test.ts`。
  "writing.rule.edit": {
    item: noteItem("writing.rule.edit", { ruleId: "wr9" }, { ruleId: "wr9", before: { enabled: true }, after: { enabled: false } }, { exists: true, text: "别写心理。", enabled: true }),
    work: work({ writingRule: (id) => (id === "wr9" ? { id, text: "别写心理。", enabled: true, scope: [] } : undefined) }),
  },
  "writing.rule.remove": {
    item: noteItem("writing.rule.remove", { ruleId: "wr9" }, { ruleId: "wr9" }, { exists: true, text: "别写心理。", enabled: true, createdAt: "a", updatedAt: "b", sourceChangeItemId: null }),
    work: work({ writingRule: (id) => (id === "wr9" ? { id, text: "别写心理。", enabled: true, scope: [] } : undefined) }),
  },
  "work.title": {
    item: noteItem("work.title", {}, { title: "青绫夜巡" }, { exists: true, title: "青绫记" }),
    work: work({ workTitle: "青绫记" }),
  },
  "note.folder.remove": {
    item: noteItem("note.folder.remove", { folderId: "f3" }, {}, { exists: true, folderId: "f3", title: "空的", parentId: null }),
    work: noteWork(),
  },
};

/**
 * **还没接上的那几类**（S2–S8 逐步搬空）。**S8 做完，空了。**
 *
 * 当初写成一份显式名单，而不是让那条守卫「跳过认不出来的」：跳过的话，一类接上了没接好、
 * 或者压根没接，那条守卫会安静地少查一类。名单空了之后那条守卫**不再有跳过那一支**——十六类
 * 一类不少地要求在 `WIRED` 里（见下面「十六类」那一条头上的注释）；这一格留着、并断言它是空的，
 * 是不让谁以后把一类塞回来当作「先跳过」。
 */
const NOT_WIRED_YET: readonly string[] = [];

describe("稿子那一族 · 改章名", () => {
  it("改章名 · 卡上摆的是「名字：旧 → 新」，采纳交出的是 chapterRename", () => {
    const verdict = assess(renameChapterItem(), chapterWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    // 只摆真的变了的那一行。标签是「名字」不是「标题」——这一族自己一张表（§3.3）。
    expect(verdict.detail.before).toEqual({ title: { label: "名字", value: "青绫纸" } });
    expect(verdict.detail.after).toEqual({ title: { label: "名字", value: "夜巡" } });
    // `chapterId` 取自 **payload**：后端采纳绑定拿 application 和 payload 的同名字段逐个比。
    expect(verdict.apply).toEqual({ to: "chapterRename", chapterId: "c1", title: "夜巡" });
  });

  it("改章名 · 章已经不在 → 目标已经找不到", () => {
    // **两侧一起断。** 只断「不在 → missing」的话，把 `work.chapter` 整个换成恒回
    // `undefined` 也照样绿——那时候屏幕上每一条改章名都是「目标已经找不到」，而这道
    // 守卫一声不响。
    expect(assess(renameChapterItem(), chapterWork()).outcome).toBe("ready");

    const gone = assess(renameChapterItem(), chapterWork({ chapter: () => undefined }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing") return;
    if (gone.detail.of !== "structural") throw new Error("应当是字段那一族的 missing");
    // 章不在了就没有「它现在是什么样」可给，只摆这一条本来想改成什么样。
    expect(gone.detail.after).toEqual({ title: { label: "名字", value: "夜巡" } });
  });

  it("改章名 · 作者自己已经改过名 → 已经变过 · 名字", () => {
    const moved = chapterWork({
      chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "青绫纸（改）" }) : undefined),
    });
    const verdict = assess(renameChapterItem(), moved);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("名字");
    // 「前」摆的是**现值**，不是提议那一刻的 base——作者要看的是它现在叫什么。
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({ title: { label: "名字", value: "青绫纸（改）" } });
  });

  it("改章名 · payload 缺章或缺名字 → 我暂时不认识，不当成一次改名", () => {
    for (const payload of [{ title: "夜巡" }, { chapterId: "c1" }, { chapterId: "c1", title: "" }]) {
      expect(assess(renameChapterItem({ payload }), chapterWork()).outcome).toBe("unrecognised");
    }
  });
});

describe("稿子那一族 · 改资料卡", () => {
  it("改资料卡 · 只摆真的要改的那一行，采纳交出的是 materialEdit", () => {
    const verdict = assess(editMaterialItem(), materialWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    // **只有「使用提示」一行。** 正文那一格这一条根本没提，摆出来就是在屏幕上说这一条
    // 要把作者写的正文也重写一遍。
    expect(verdict.detail.before).toEqual({ useWhen: { label: "使用提示", value: "写值夜" } });
    expect(verdict.detail.after).toEqual({
      useWhen: { label: "使用提示", value: "写值夜程序、报火旧例" },
    });
    // `patch` **原样是 `payload.after`**——后端绑定比的就是这一格逐字相等。
    expect(verdict.apply).toEqual({
      to: "materialEdit",
      materialId: "m1",
      patch: { useWhen: "写值夜程序、报火旧例" },
    });
  });

  it("改资料卡 · 卡已经不在 → 目标已经找不到", () => {
    // 两侧一起断（同改章名那一条）：只断「不在 → missing」的话，把 `work.material` 换成
    // 恒回 `undefined` 也照样绿。
    expect(assess(editMaterialItem(), materialWork()).outcome).toBe("ready");

    const gone = assess(editMaterialItem(), materialWork({ material: () => undefined }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing") return;
    if (gone.detail.of !== "structural") throw new Error("应当是字段那一族的 missing");
    expect(gone.detail.after).toEqual({
      useWhen: { label: "使用提示", value: "写值夜程序、报火旧例" },
    });
  });

  it("改资料卡 · 只比要改的那几个键：作者动过另一格不算漂", () => {
    // 正文被作者重写过，可这一条改的是「使用提示」——它照样落得下去。拿两格一起比，
    // 一条还好好的提议会被判成「已经变过」。
    const elsewhere = materialWork({
      material: (id) =>
        id === "m1"
          ? materialNow({ id: "m1", title: "巡夜司规矩", body: "作者重写过了。", useWhen: "写值夜" })
          : undefined,
    });
    expect(assess(editMaterialItem(), elsewhere).outcome).toBe("ready");

    // 要改的**那一格**被动过，才是「已经变过」。
    const moved = materialWork({
      material: (id) =>
        id === "m1"
          ? materialNow({ id: "m1", title: "巡夜司规矩", body: "旧例照抄。", useWhen: "作者自己改过了" })
          : undefined,
    });
    const verdict = assess(editMaterialItem(), moved);

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBe("使用提示");
    // 「前」摆的是现值，不是提议那一刻的 base。
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({
      useWhen: { label: "使用提示", value: "作者自己改过了" },
    });
  });

  it("改资料卡 · payload 形状不对 → 我暂时不认识", () => {
    const cases = [
      // 没说是哪张卡。
      { before: {}, after: { useWhen: "甲" } },
      // 一格都没改——后端提议那一刻就拒了。
      { materialId: "m1", before: {}, after: {} },
      // ~~这一族改不动标题（后端要求键 ⊆ `{body, useWhen}`）~~：H 单（作者 10-15）起能改标题，键 ⊆ `{title, body, useWhen}`；表外的键照旧读不懂。
      { materialId: "m1", before: {}, after: { color: "甲" } },
      // 空标题不是一份参考资料（H 单）。
      { materialId: "m1", before: {}, after: { title: "  " } },
      // 值不是字符串。
      { materialId: "m1", before: {}, after: { useWhen: 1 } },
    ];
    for (const payload of cases) {
      expect(assess(editMaterialItem({ payload }), materialWork()).outcome).toBe("unrecognised");
    }
  });
});

describe("稿子那一族 · 加进写作守则", () => {
  it("加进写作守则 · 前一侧一行不摆、摆全文，采纳交出的是 writingRuleAdd（带条目 id）", () => {
    const verdict = assess(addRuleItem(), work());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    // 新添：整条是新建的，前一侧**一行都不摆**（`bc3e270` 定的规矩，`recordFaces` 的
    // `isNewRecord`）。原来这里断的是一行 `{text: {label:"守则", value: null}}`——那是
    // 屏幕上一行划着删除线的「（无）」，正是作者说「看着很丑」的那个。
    // 标签是「守则」不是「正文」——这一类在 `RECORD_FIELD_LABELS_BY_KIND` 里另说一句。
    expect(verdict.detail.before).toEqual({});
    expect(verdict.detail.after).toEqual({ text: { label: "守则", value: "别写回忆杀。" } });
    // `sourceItemId` 是**这条变更条目**的 id（`wr1`），不是守则 id：它是「AI 提的这一条」
    // 和「作者自己在守则页写的那一条」唯一的分别。
    expect(verdict.apply).toEqual({
      to: "writingRuleAdd",
      ruleId: "r1",
      text: "别写回忆杀。",
      // 适用范围（作者 10-21 使用意见第 8 条）：提议里没有这一格就是全部。
      scope: [],
      sourceItemId: "wr1",
    });
  });

  it("加进写作守则 · 摆的是未折空白的原文，不是 target 里折过的那一份", () => {
    const verdict = assess(
      addRuleItem({
        target: { ruleId: "r1", text: "别写 回忆杀。" },
        payload: { ruleId: "r1", text: "别写  \n 回忆杀。" },
      }),
      work(),
    );

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    expect(verdict.apply).toEqual({
      to: "writingRuleAdd",
      ruleId: "r1",
      text: "别写  \n 回忆杀。",
      scope: [],
      sourceItemId: "wr1",
    });
  });

  it("加进写作守则 · 没有 id、或正文只有空白 → 我暂时不认识", () => {
    for (const payload of [
      { text: "别写回忆杀。" },
      { ruleId: "r1" },
      { ruleId: "r1", text: "   \n " },
    ]) {
      expect(assess(addRuleItem({ payload }), work()).outcome).toBe("unrecognised");
    }
  });
});

describe("稿子那一族 · 新添一章", () => {
  it("新添一章 · 四行只摆新值、前一侧一行不摆，采纳交出的是 chapterAdd", () => {
    const verdict = assess(addChapterItem(), chapterAddWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    // 整条是新建的，前一侧**一行都不摆**（同「加进写作守则」那一条，理由写在那里）。
    expect(verdict.detail.before).toEqual({});
    expect(verdict.detail.after).toEqual({
      title: { label: "名字", value: "过渡" },
      text: { label: "正文", value: "夜里没有人说话。" },
      outline: { label: "章纲", value: "把南市那条线收一收。" },
      // 「排在谁后面」在这一类里存的是**章 id**，翻成章名。
      afterId: { label: "排在谁后面", value: "旧档重启" },
    });
    // 六格全取自 payload——后端采纳绑定拿 application 和 payload 的同名字段逐个比。
    expect(verdict.apply).toEqual({
      to: "chapterAdd",
      chapterId: "c9",
      volumeId: "v2",
      afterId: "c7",
      title: "过渡",
      text: "夜里没有人说话。",
      outline: "把南市那条线收一收。",
    });
  });

  it("新添一章 · 落点在别卷 → 目标已经找不到", () => {
    // 两侧一起断（同改章名那一条）：只断「别卷 → missing」的话，把 `work.chapter` 换成恒回
    // `undefined` 也照样绿。
    expect(assess(addChapterItem(), chapterAddWork()).outcome).toBe("ready");

    // `c1` 在卷一，这一条要落进卷二——**那一章确实还在**，所以「只查这一章在不在」那种写法
    // 会把它判成 ready，而采纳那一刻槽号是按卷二算的，新章于是落到卷二的另一个位置上。
    const elsewhere = addChapterItem({
      target: { volumeId: "v2", afterId: "c1" },
      payload: { ...addChapterItem().payload, afterId: "c1" },
    });
    expect(assess(elsewhere, chapterAddWork()).outcome).toBe("missing");
  });

  it("新添一章 · 卷已经不在 → 目标已经找不到", () => {
    const gone = addChapterItem({
      target: { volumeId: "v404", afterId: null },
      payload: { ...addChapterItem().payload, volumeId: "v404", afterId: null },
    });
    const verdict = assess(gone, chapterAddWork());

    expect(verdict.outcome).toBe("missing");
    if (verdict.outcome !== "missing") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 missing");
    // 卷不在了，也还写得出这一条本来想添的是什么。
    expect(verdict.detail.after.title).toEqual({ label: "名字", value: "过渡" });
  });

  it("新添一章 · 卷外那一组、排在最前：两格都是 null，「排在谁后面」那一行仍然摆得出来", () => {
    // `volumeId` 与 `afterId` 同为 `null` 是**真值**（卷外那一组 / 排在这一组的最前），
    // 不是「没给」。那一行要照摆——`recordFaces` 拿 `?? null` 一兜就会把它当成「没变」
    // 整行滤掉，屏幕上作者看不到这一章落在哪儿。
    const outside = addChapterItem({
      target: { volumeId: null, afterId: null },
      payload: { ...addChapterItem().payload, volumeId: null, afterId: null },
    });
    const verdict = assess(outside, chapterAddWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.after.afterId).toEqual({ label: "排在谁后面", value: null });
  });

  it("新添一章 · payload 缺一格、或可空那两格根本没给 → 我暂时不认识", () => {
    const full = addChapterItem().payload as Record<string, unknown>;
    for (const payload of [
      { ...full, chapterId: undefined },
      { ...full, title: "   " },
      { ...full, text: undefined },
      { ...full, outline: undefined },
      // **键缺了不等于 `null`**：`volumeId` 没给，不许当成「卷外那一组」照常采纳下去。
      { ...full, volumeId: undefined },
      { ...full, afterId: undefined },
    ]) {
      expect(assess(addChapterItem({ payload }), chapterAddWork()).outcome).toBe("unrecognised");
    }
  });
});

describe("稿子那一族 · 新资料卡", () => {
  it("新资料卡 · 四行前一侧全空，采纳交出的是 materialAdd", () => {
    const verdict = assess(addMaterialItem(), materialWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.after).toEqual({
      // 标签是「标题」不是「名字」：同一个 `title` 键在章那边叫「名字」，这一类在
      // `RECORD_FIELD_LABELS_BY_KIND` 里另说一句。
      title: { label: "标题", value: "南市火情备忘" },
      body: { label: "正文", value: "夜禁三刻落锁。" },
      useWhen: { label: "使用提示", value: "写火情" },
      // 「排在谁后面」在这一类里存的是**资料卡 id**，翻出来的是卡名，不是章名。
      afterId: { label: "排在谁后面", value: "巡夜司规矩" },
    });
    expect(verdict.apply).toEqual({
      to: "materialAdd",
      materialId: "m9",
      afterId: "m1",
      title: "南市火情备忘",
      body: "夜禁三刻落锁。",
      useWhen: "写火情",
    });
  });

  it("新资料卡 · 落点那张卡已经不在 → 目标已经找不到", () => {
    expect(assess(addMaterialItem(), materialWork()).outcome).toBe("ready");
    expect(
      assess(addMaterialItem(), materialWork({ material: () => undefined })).outcome,
    ).toBe("missing");
  });

  it("新资料卡 · 排在最前（afterId 为 null）：那一行仍然摆得出来", () => {
    const first = addMaterialItem({
      payload: { ...addMaterialItem().payload, afterId: null },
    });
    const verdict = assess(first, materialWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.after.afterId).toEqual({ label: "排在谁后面", value: null });
  });

  it("新资料卡 · payload 缺一格、或标题只有空白 → 我暂时不认识", () => {
    const full = addMaterialItem().payload as Record<string, unknown>;
    for (const payload of [
      { ...full, materialId: undefined },
      { ...full, title: "  " },
      { ...full, body: undefined },
      { ...full, useWhen: undefined },
      { ...full, afterId: undefined },
    ]) {
      expect(assess(addMaterialItem({ payload }), materialWork()).outcome).toBe("unrecognised");
    }
  });
});

describe("稿子那一族 · 新建设定卡", () => {
  it("新建设定卡 · 五行只摆新值，顺序照真卡片，采纳交出的是 cardAdd", () => {
    const verdict = assess(addCardItem(), cardAddWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    /*
      **顺序也断**，不只是断内容：`toEqual` 不看键的先后，而屏幕上那五行就是按这个先后
      画的（`FieldRows` 遍历 `Object.entries`）。顺序照**真卡片从上往下**：分类胶囊、
      标题、登场、退场、描述（`VariantA.tsx` 的 `ConceptCard` 与 `TensedEditor`）。
      按判定层顺手拼出来的顺序摆，作者在两处读的是同一张卡、顺序却不一样。
    */
    expect(Object.keys(verdict.detail.after)).toEqual([
      "cardType",
      "title",
      "existsFrom",
      "existsUntil",
      "description",
    ]);
    expect(verdict.detail.after).toEqual({
      // ~~「类型」~~：作者 10-06 起叫「分类」（卡上那一格）。
      cardType: { label: "分类", value: "人物" },
      // 同资料卡那一条：这一族的 `title` 在章那边叫「名字」，这一类另说一句「标题」。
      title: { label: "标题", value: "程录事" },
      // 在场区间那两头存的是**时刻 id**，翻出来的是时刻标题。
      existsFrom: { label: "登场时间", value: "入司夜" },
      // `null` 是「这一头不设限」（一直到最后），是真值。
      existsUntil: { label: "退场时间", value: null },
      description: { label: "描述", value: "巡夜司的录事，管名册。" },
    });
    // **整条是新建的，前一侧一行都不摆**（`bc3e270` 定的规矩）。
    expect(verdict.detail.before).toEqual({});
    expect(verdict.apply).toEqual({
      to: "cardAdd",
      cardKind: "concept",
      cardId: "k9",
      cardType: "人物",
      title: "程录事",
      description: "巡夜司的录事，管名册。",
      existsFrom: "t1",
      existsUntil: null,
      // 设定卡没有顺序这一维，这一格恒 `null`——合同的键集合里有它，所以照记。
      afterId: null,
    });
  });

  it("新建设定卡 · 在场区间指着一条已经不在的时刻 → 目标已经找不到", () => {
    // **两侧一起断**：只断「不在 → missing」的话，把 `timePoint` 整个换成恒 `undefined`
    // 也照样绿——那时候屏幕上每一条新建设定卡都是「目标已经找不到」。
    expect(assess(addCardItem(), cardAddWork()).outcome).toBe("ready");

    const gone = assess(
      addCardItem({ payload: { ...addCardItem().payload, exists_from: "t9" } }),
      cardAddWork(),
    );
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing") return;
    if (gone.detail.of !== "structural") throw new Error("应当是字段那一族的 missing");
    // 找不到那一档只摆「本来想建成什么样」，不编一份空的现值凑对称。
    expect(gone.detail.after.title).toEqual({ label: "标题", value: "程录事" });

    // 退场那一头同样要查：只查登场那一头的话，一条退场指着幽灵时刻的提议照样 `ready`。
    expect(
      assess(
        addCardItem({ payload: { ...addCardItem().payload, exists_until: "t9" } }),
        cardAddWork(),
      ).outcome,
    ).toBe("missing");
  });

  it("新建设定卡 · 两头都不设限（null）：那两行仍然摆得出来", () => {
    const open = addCardItem({
      payload: { ...addCardItem().payload, exists_from: null, exists_until: null },
    });
    const verdict = assess(open, cardAddWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.after.existsFrom).toEqual({ label: "登场时间", value: null });
    expect(verdict.detail.after.existsUntil).toEqual({ label: "退场时间", value: null });
  });

  it("新建设定卡 · payload 缺一格、标题或分类只有空白 → 我暂时不认识", () => {
    const full = addCardItem().payload as Record<string, unknown>;
    for (const payload of [
      { ...full, id: undefined },
      { ...full, title: "  " },
      { ...full, type: "  " },
      // 描述可以是空串（卡刚建出来本来就是空的），但那个键得在。
      { ...full, description: undefined },
      // 在场区间那两头：`null` 是真值，**键缺了**才是形状不对。
      { ...full, exists_from: undefined },
      { ...full, exists_until: undefined },
    ]) {
      expect(assess(addCardItem({ payload }), cardAddWork()).outcome).toBe("unrecognised");
    }
    // 空串描述是立得住的一条。
    expect(
      assess(addCardItem({ payload: { ...full, description: "" } }), cardAddWork()).outcome,
    ).toBe("ready");
    // 空串分类也是（作者 10-06：分类可以空着，未分类）——只有空白那一种照旧不认。
    expect(assess(addCardItem({ payload: { ...full, type: "" } }), cardAddWork()).outcome).toBe("ready");
  });

  it("新建设定卡 · target 自报的不是概念卡 → 我暂时不认识，不当成概念卡建下去", () => {
    /*
      这一条是一道真闸，不是形状检查的顺手一笔：`propose_card` 建的只有概念卡，后端
      `_validate_application` 对这一类也单查一道 `cardKind != "concept"`。这一端要是把
      `cardKind` 写死成常量，一条 `target.kind` 是 `relation` 的畸形提议会被**悄悄**当成
      概念卡建下去——不报错、不留痕。
    */
    for (const kind of ["relation", "", undefined]) {
      expect(
        assess(addCardItem({ target: { kind, id: "k9" } }), cardAddWork()).outcome,
      ).toBe("unrecognised");
    }
  });

  it("新建设定卡 · payload 写成驼峰就读不到 —— 这一类是 snake_case", () => {
    /*
      这一族只有它的 payload 是 snake_case（它由 `propose_card` 的 `add` 支直接
      `append_item` 写下，没经过 `propose_*` 那套换名）。照另外十五类写驼峰，`assess`
      一格都读不到——这一条把那件事钉死，省得哪天有人「统一」成驼峰，线上每一条新建
      设定卡都安静地变成「我暂时不认识」。
    */
    const camel = {
      cardId: "k9",
      title: "程录事",
      cardType: "人物",
      description: "巡夜司的录事，管名册。",
      existsFrom: "t1",
      existsUntil: null,
    };
    expect(assess(addCardItem({ payload: camel }), cardAddWork()).outcome).toBe("unrecognised");
  });
});

/**
 * 新添一拍「排在谁后面」：**采纳之后它在列表上排在谁后面**（调度员 09-27：前端按正文起点摆，后端不改 `afterId`）。卡上那一格和
 * live 预览里树上的绿影问的是同一个函数（`beatAddShownAfter`）；采纳写下去的照旧是提议里的 `afterId`。
 *
 * `beatWork` 那一章：雨停 [0,9)、未拆的信 [11,35)，第三段 [37,45) 空着。
 */
describe("稿子那一族 · 新添节拍 · 排在谁后面按正文位置", () => {
  const add = (payload: Record<string, unknown>) =>
    addBeatItem({ payload: { ...(addBeatItem().payload as Record<string, unknown>), ...payload } });

  it("有范围、模型给的 afterId 和正文对不上：卡上那一格摆正文里它前面那一拍；采纳照旧写提议里的 afterId", () => {
    // 压着第三段（正文最后），模型却说排在雨停后面。
    const verdict = assess(add({ afterId: "b4" }), beatWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应当是 ready 的字段族");
    expect(verdict.detail.after["afterId"]).toEqual({ label: "排在谁后面", value: "未拆的信" });
    expect(verdict.apply).toMatchObject({ to: "beatAdd", afterId: "b4" });
    expect(beatAddShownAfter(beatWork(), "c3", "b4", 37, 45)).toBe("b5");
  });

  it("有范围、正文里它最靠前：排在这一章最前（null），不管 afterId 指着谁", () => {
    // 雨停挪到第三段、未拆的信照旧在第二段，第一段空出来给新拍。
    const book = beatWork({}, { b4: { rangeStart: 37, rangeEnd: 45 } });
    expect(beatAddShownAfter(book, "c3", "b5", 0, 9)).toBeNull();
  });

  it("没定范围：排在这一章所有有范围的后面，彼此照 afterId 插进去的那一格", () => {
    // 未拆的信没定范围：显示是「雨停、未拆的信」（有范围的在前）。
    const book = beatWork({}, { b5: { rangeStart: null, rangeEnd: null } });
    // 插在最前（position 最小）：没范围的那几拍里它排第一，前面是有范围的最后一拍雨停——不是「最前」。
    expect(beatAddShownAfter(book, "c3", null, null, null)).toBe("b4");
    // 插在未拆的信后面：没范围的那几拍里排在它后面。
    expect(beatAddShownAfter(book, "c3", "b5", null, null)).toBe("b5");
    // 插在雨停后面（position 在未拆的信前面）：没范围的那几拍里排第一，前面照样是雨停。
    expect(beatAddShownAfter(book, "c3", "b4", null, null)).toBe("b4");
  });
});

describe("稿子那一族 · 新添节拍", () => {
  it("新添节拍 · 五行只摆新值，「范围」引的是那一段文字，采纳交出的是 beatAdd", () => {
    // 做完之后 5174 上：卡上是「节拍新增：火光」，底下五行，**只有新值**，左边不摆
    // 那一排「（无）」（原来是摆的，`card.add` 那一笔按 `bc3e270` 的规矩一起治了）。
    const verdict = assess(addBeatItem(), beatWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({});
    expect(verdict.detail.after).toEqual({
      title: { label: "节拍名", value: "火光" },
      // **不印数字**：[37,45] 在屏幕上那份正文里切出来，只有 8 个字，整段引一次。
      range: { label: "范围", value: "「可火光已经亮了。」" },
      // 「排在谁后面」在这一类里存的是**节拍 id**，翻成节拍名，不是章名。
      afterId: { label: "排在谁后面", value: "未拆的信" },
      color: { label: "颜色", value: "#64748b" },
      tailFollowing: { label: "跟着正文长", value: "否" },
    });
    // 八格全取自 payload，**范围仍是两个数**——转成 `{start, end}` 是接线层的事。
    expect(verdict.apply).toEqual({
      to: "beatAdd",
      beatId: "b9",
      chapterId: "c3",
      afterId: "b5",
      title: "火光",
      rangeStart: 37,
      rangeEnd: 45,
      color: "#64748b",
      tailFollowing: false,
    });
  });

  it("新添节拍 · 还没定范围：「范围」那一行写「还没定范围」，不去查正文", () => {
    // 5174 上：AI 只起了个名字没指段落，卡上「范围：（无） → 还没定范围」，照样能应用。
    const unset = addBeatItem({
      payload: { ...addBeatItem().payload, rangeStart: null, rangeEnd: null },
    });
    // 正文整章是空的也照样 ready——没有范围就没有「落不落得下」可问。
    const verdict = assess(unset, beatWork({ chapters: { c3: "" } }));

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.after.range).toEqual({ label: "范围", value: "还没定范围" });
    expect(verdict.apply).toMatchObject({ rangeStart: null, rangeEnd: null });
  });

  it("新添节拍 · 范围落不进当前正文 → 原文已变", () => {
    // 两侧一起断：正文还是三段时这一条是 ready，只断「删短了 → drifted」的话，把判据写成
    // 恒 drifted 也照样绿。
    expect(assess(addBeatItem(), beatWork()).outcome).toBe("ready");

    // 5174 上：作者把最后一段删了（草稿还没落盘也算），卡上写「原文已变」。
    const verdict = assess(addBeatItem(), beatWork({ chapters: { c3: BEAT_TEXT_CUT } }));
    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    // **不是「已经变过 · 范围」**：范围那两个数一个没动，动的是它落脚的那份正文。
    expect(verdict.changedField).toBeNull();
  });

  it("新添节拍 · 和现有节拍重叠 → 原文已变", () => {
    // 5174 上：作者自己先把「未拆的信」拖长盖住了最后一段，这一条卡上写「原文已变」。
    // 不拦的话采纳那一笔在服务端撞 422「beat ranges must not overlap」，而卡上说的是可以应用。
    const verdict = assess(addBeatItem(), beatWork({}, { b5: { rangeEnd: 45 } }));

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBeNull();

    // 首尾相接不算重叠（半开区间，同后端 `_validate_no_overlap`）。
    expect(assess(addBeatItem(), beatWork({}, { b5: { rangeEnd: 37 } })).outcome).toBe("ready");
  });

  it("新添节拍 · 章不在、落点在别章 → 目标已经找不到", () => {
    expect(assess(addBeatItem(), beatWork()).outcome).toBe("ready");

    const gone = assess(addBeatItem(), beatWork({ chapter: () => undefined }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing") return;
    if (gone.detail.of !== "structural") throw new Error("应当是字段那一族的 missing");
    // 章不在了，也还写得出这一条本来想添的是什么。
    expect(gone.detail.after.title).toEqual({ label: "节拍名", value: "火光" });

    // `b1` 在 `c1`，这一条要落进 `c3`——**那个节拍确实还在**，所以「只查它在不在」那种写法会
    // 判成 ready，而槽号是按 `c3` 那一组换的，新节拍于是落到本章的另一个位置上。
    const elsewhere = addBeatItem({
      target: { chapterId: "c3", afterId: "b1" },
      payload: { ...addBeatItem().payload, afterId: "b1" },
    });
    expect(assess(elsewhere, beatWork()).outcome).toBe("missing");
  });

  it("新添节拍 · payload 缺一格、范围只给一头、或形状不对 → 我暂时不认识", () => {
    const full = addBeatItem().payload as Record<string, unknown>;
    for (const payload of [
      { ...full, beatId: undefined },
      { ...full, chapterId: undefined },
      { ...full, title: "  " },
      { ...full, color: undefined },
      // 键缺了不等于 `null`：`afterId` 没给，不许当成「排在最前」照常采纳下去。
      { ...full, afterId: undefined },
      { ...full, rangeEnd: null },
      { ...full, rangeStart: 45, rangeEnd: 37 },
      { ...full, rangeStart: 1.5 },
      { ...full, tailFollowing: "false" },
    ]) {
      expect([payload, assess(addBeatItem({ payload }), beatWork()).outcome]).toEqual([
        payload,
        "unrecognised",
      ]);
    }
  });
});

describe("稿子那一族 · 改节拍范围", () => {
  it("改节拍范围 · 「范围」一行旧 → 新，两侧都是引文；采纳交出的是 beatRange", () => {
    // 5174 上：卡上是「节拍范围修改：未拆的信」，一行
    // 「范围：从「信是用旧年的青绫」到「在北衙内库里有。」 → 「可火光已经亮了。」」。
    const verdict = assess(rangeBeatItem(), beatWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    // [11,35] 24 个字：首尾各引 8 个；[37,45] 8 个字：整段引一次。
    expect(verdict.detail.before).toEqual({
      range: { label: "范围", value: "从「信是用旧年的青绫」到「在北衙内库里有。」" },
    });
    expect(verdict.detail.after).toEqual({ range: { label: "范围", value: "「可火光已经亮了。」" } });
    expect(verdict.apply).toEqual({ to: "beatRange", beatId: "b5", rangeStart: 37, rangeEnd: 45 });
  });

  it("改节拍范围 · 清掉范围：新的那一侧写「还没定范围」", () => {
    const cleared = rangeBeatItem({
      payload: { beatId: "b5", rangeStart: null, rangeEnd: null },
    });
    const verdict = assess(cleared, beatWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.after).toEqual({ range: { label: "范围", value: "还没定范围" } });
    expect(verdict.apply).toEqual({ to: "beatRange", beatId: "b5", rangeStart: null, rangeEnd: null });
  });

  it("改节拍范围 · 只改末端：两侧那一行不一样了", () => {
    // 把第三段也收进「未拆的信」——起点没动。~~两侧都是「从「信是用旧年的青绫」起」~~：只引起点
    // 的时候两侧逐字一样，作者看不出动了什么（CONTROL 2026-09-17 因此改成首尾都引）。现在
    // 5174 上是「从「信是用旧年的青绫」到「在北衙内库里有。」 → 从「信是用旧年的青绫」到「可火光已经亮了。」」。
    const longer = rangeBeatItem({ payload: { beatId: "b5", rangeStart: 11, rangeEnd: 45 } });
    const verdict = assess(longer, beatWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    const before = verdict.detail.before["range"]?.value;
    const after = verdict.detail.after["range"]?.value;
    expect(before).toBe("从「信是用旧年的青绫」到「在北衙内库里有。」");
    // 跨段那一处的空行折成一个空格，尾 8 字落在第三段里。
    expect(after).toBe("从「信是用旧年的青绫」到「可火光已经亮了。」");
    expect(before).not.toBe(after);
  });

  it("改节拍范围 · 节拍已经不在 → 目标已经找不到", () => {
    expect(assess(rangeBeatItem(), beatWork()).outcome).toBe("ready");

    const gone = assess(rangeBeatItem(), beatWork({ beat: () => undefined }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing") return;
    if (gone.detail.of !== "structural") throw new Error("应当是字段那一族的 missing");
    // 节拍不在了，引文从提议那一刻它所在的那一章（`base.chapterId`）现在的正文里切。
    expect(gone.detail.after).toEqual({ range: { label: "范围", value: "「可火光已经亮了。」" } });
  });

  it("改节拍范围 · 作者自己拖过范围 → 已经变过 · 范围", () => {
    // 两头都比：只动了末端也算。
    const moved = assess(rangeBeatItem(), beatWork({}, { b5: { rangeEnd: 30 } }));

    expect(moved.outcome).toBe("drifted");
    if (moved.outcome !== "drifted") return;
    expect(moved.changedField).toBe("范围");
    // 「前」摆的是**现值**，不是提议那一刻的 base。
    if (moved.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    // [11,30] 19 个字，首尾各引 8 个。
    expect(moved.detail.before).toEqual({
      range: { label: "范围", value: "从「信是用旧年的青绫」到「。这种纸只在北衙」" },
    });
  });

  it("改节拍范围 · 正文被删短 → 原文已变", () => {
    expect(assess(rangeBeatItem(), beatWork()).outcome).toBe("ready");

    // 5174 上：作者删了最后一段，这一条要挪去的那一段已经不在了，卡上写「原文已变」。
    // 「未拆的信」自己的范围没被碰（[11,35] 还在），所以不是「已经变过 · 范围」。
    const verdict = assess(rangeBeatItem(), beatWork({ chapters: { c3: BEAT_TEXT_CUT } }));
    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBeNull();
  });

  it("改节拍范围 · 压到本章别的节拍 → 原文已变", () => {
    // 把「未拆的信」往前拉到第一段起——那一段是「雨停」的。**和自己不算重叠**：同一个节拍
    // 新旧范围重合是这一类的常态（只改末端就是）。
    const wider = rangeBeatItem({ payload: { beatId: "b5", rangeStart: 0, rangeEnd: 35 } });
    const verdict = assess(wider, beatWork());

    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") return;
    expect(verdict.changedField).toBeNull();
  });

  it("改节拍范围 · payload 或 base 形状不对 → 我暂时不认识", () => {
    for (const overrides of [
      { payload: { rangeStart: 37, rangeEnd: 45 } },
      { payload: { beatId: "b5", rangeStart: 37, rangeEnd: null } },
      { payload: { beatId: "b5", rangeStart: 45, rangeEnd: 45 } },
      { base: { chapterId: "c3", rangeStart: 11 } },
    ]) {
      expect(assess(rangeBeatItem(overrides), beatWork()).outcome).toBe("unrecognised");
    }
  });
});

describe("稿子那一族 · 挪章", () => {
  it("挪章 · 两行「所在卷」「排在谁后面」，前一侧是现在的卷与前一章；采纳交出的是 chapterMove", () => {
    // 做完之后 5174 上：卡上是「章节移动：第3章 青绫纸」，底下两行
    // 「所在卷：卷一 · 青绫 → 卷二 · 未名」「排在谁后面：名册 → 旧档重启」。
    const verdict = assess(moveChapterItem(), chapterMoveWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({
      volumeId: { label: "所在卷", value: "卷一 · 青绫" },
      afterId: { label: "排在谁后面", value: "名册" },
    });
    expect(verdict.detail.after).toEqual({
      volumeId: { label: "所在卷", value: "卷二 · 未名" },
      // 这一类的 `afterId` 是**章 id**，翻成章名。
      afterId: { label: "排在谁后面", value: "旧档重启" },
    });
    // 三格原样是 payload；**不是整组顺序**——那一份由接线层采纳那一刻从当前作品现拼。
    expect(verdict.apply).toEqual({ to: "chapterMove", chapterId: "c3", volumeId: "v2", afterId: "c7" });
  });

  it("挪章 · 两行一律照摆：同卷里挪「所在卷」两侧一样，挪到卷外最前「排在谁后面」两侧都空", () => {
    // 5174 上：「章节移动：第1章 入司」——「所在卷：卷一 · 青绫 → 卷一 · 青绫」「排在谁后面：（无） → 名册」。
    const within = assess(
      moveChapterItem({ payload: { chapterId: "c1", volumeId: "v1", afterId: "c2" } }),
      chapterMoveWork(),
    );
    expect(within.outcome).toBe("ready");
    if (within.outcome !== "ready" || within.detail.of !== "structural") return;
    expect(within.detail.before["volumeId"]).toEqual({ label: "所在卷", value: "卷一 · 青绫" });
    expect(within.detail.after["volumeId"]).toEqual({ label: "所在卷", value: "卷一 · 青绫" });

    // 卷外那一组写「卷外」（和「过程」里「章节移动 · … · 到卷外」同一个词），不是「（无）」。
    const outside = assess(
      moveChapterItem({ payload: { chapterId: "c7", volumeId: null, afterId: null } }),
      chapterMoveWork(),
    );
    expect(outside.outcome).toBe("ready");
    if (outside.outcome !== "ready" || outside.detail.of !== "structural") return;
    expect(outside.detail.before).toEqual({
      volumeId: { label: "所在卷", value: "卷二 · 未名" },
      afterId: { label: "排在谁后面", value: null },
    });
    expect(outside.detail.after).toEqual({
      volumeId: { label: "所在卷", value: "卷外" },
      afterId: { label: "排在谁后面", value: null },
    });
  });

  it("挪章 · 不比 base：提议之后别的章挪过，照样可以应用", () => {
    // 5174 上：作者先把「名册」拖到了卷一最前，这一条卡上照旧是「这一条可以照原样应用」。
    // 落点说的是「排在谁后面」，不是「第几个」——`c7` 还在卷二，这一笔就落得下。
    const verdict = assess(
      moveChapterItem(),
      chapterMoveWork({}, { v1: ["c2", "c1", "c3"], v2: ["c7", "c8"] }),
    );
    expect(verdict.outcome).toBe("ready");
  });

  it("挪章 · 落点不在 → 目标已经找不到", () => {
    expect(assess(moveChapterItem(), chapterMoveWork()).outcome).toBe("ready");

    const missing = (payload: Record<string, unknown>, book: WorkText = chapterMoveWork()) =>
      assess(moveChapterItem({ payload }), book).outcome;
    // 5174 上：卡上「目标已经找不到」，没有「应用」。
    // 章不在了。
    expect(missing({ chapterId: "c9", volumeId: "v2", afterId: "c7" })).toBe("missing");
    // 卷不在了。
    expect(missing({ chapterId: "c3", volumeId: "v404", afterId: null })).toBe("missing");
    // 落点那一章不在了。
    expect(missing({ chapterId: "c3", volumeId: "v2", afterId: "c404" })).toBe("missing");
    // 落点**还在，但在别卷**：只查「那一章在不在」会判成 ready，而采纳那一刻拼的是卷二那一组。
    expect(missing({ chapterId: "c3", volumeId: "v2", afterId: "c1" })).toBe("missing");
    // 落点就是它自己。
    expect(missing({ chapterId: "c3", volumeId: "v1", afterId: "c3" })).toBe("missing");
    // 卷外那一组：落点在卷一的章，不在卷外。
    expect(missing({ chapterId: "c3", volumeId: null, afterId: "c1" })).toBe("missing");

    // 章已经不在，也还写得出这一条本来想挪到哪儿。
    const gone = assess(moveChapterItem(), chapterMoveWork({}, { v2: ["c7", "c8"] }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing" || gone.detail.of !== "structural") return;
    expect(gone.detail.after).toEqual({
      volumeId: { label: "所在卷", value: "卷二 · 未名" },
      afterId: { label: "排在谁后面", value: "旧档重启" },
    });
  });

  it("挪章 · payload 缺一格 → 我暂时不认识", () => {
    const full = moveChapterItem().payload as Record<string, unknown>;
    for (const payload of [
      { ...full, chapterId: undefined },
      { ...full, chapterId: "" },
      // 键缺了不等于 `null`：不许当成「卷外」「排在最前」照常采纳下去。
      { ...full, volumeId: undefined },
      { ...full, afterId: undefined },
      { ...full, volumeId: 2 },
    ]) {
      expect([payload, assess(moveChapterItem({ payload }), chapterMoveWork()).outcome]).toEqual([
        payload,
        "unrecognised",
      ]);
    }
  });
});

describe("稿子那一族 · 挪节拍", () => {
  it("挪节拍 · 一行「排在谁后面」，前一侧是它现在前面那一个；采纳交出的是 beatMove", () => {
    // 做完之后 5174 上：卡上是「节拍移动：雨停」，一行「排在谁后面：（无） → 未拆的信」。
    const verdict = assess(moveBeatItem(), beatMoveWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({ afterId: { label: "排在谁后面", value: null } });
    // 这一类的 `afterId` 是**节拍 id**，翻成节拍名。
    expect(verdict.detail.after).toEqual({ afterId: { label: "排在谁后面", value: "未拆的信" } });
    expect(verdict.apply).toEqual({ to: "beatMove", beatId: "b4", chapterId: "c3", afterId: "b5" });
  });

  it("挪节拍 · 不比 base：提议之后本章多了一个节拍，照样可以应用", () => {
    // 5174 上：作者在末尾又加了个节拍，这一条照旧能应用；采纳时发的顺序里会有那个新节拍。
    const verdict = assess(moveBeatItem(), beatMoveWork({}, ["b4", "b5", "b6", "b7"]));
    expect(verdict.outcome).toBe("ready");
  });

  it("挪节拍 · 落点不在 → 目标已经找不到", () => {
    expect(assess(moveBeatItem(), beatMoveWork()).outcome).toBe("ready");

    const outcome = (payload: Record<string, unknown>, book: WorkText = beatMoveWork()) =>
      assess(moveBeatItem({ payload }), book).outcome;
    // 章不在了。
    expect(outcome({ beatId: "b4", chapterId: "c404", afterId: null })).toBe("missing");
    // 节拍不在了。
    expect(outcome({ beatId: "b404", chapterId: "c3", afterId: null })).toBe("missing");
    // 节拍已经不在这一章（被拆 / 合进了别章）。
    expect(outcome({ beatId: "b1", chapterId: "c3", afterId: "b5" })).toBe("missing");
    // 落点**还在，但在别章**：`b1` 在 `c1`。
    expect(outcome({ beatId: "b4", chapterId: "c3", afterId: "b1" })).toBe("missing");
    // 落点不在了、落点就是它自己。
    expect(outcome({ beatId: "b4", chapterId: "c3", afterId: "b404" })).toBe("missing");
    expect(outcome({ beatId: "b4", chapterId: "c3", afterId: "b4" })).toBe("missing");
  });

  it("挪节拍 · payload 缺一格 → 我暂时不认识", () => {
    const full = moveBeatItem().payload as Record<string, unknown>;
    for (const payload of [
      { ...full, beatId: undefined },
      { ...full, chapterId: undefined },
      { ...full, afterId: undefined },
      { ...full, afterId: 3 },
    ]) {
      expect([payload, assess(moveBeatItem({ payload }), beatMoveWork()).outcome]).toEqual([
        payload,
        "unrecognised",
      ]);
    }
  });
});

describe("稿子那一族 · 挪节拍 · 有范围的那一拍挪了看不出来（调度员 09-27）", () => {
  it("那一拍有范围 → 卡上说那一句（一字不差）；没定范围 → 不说；别的类、查不到那一拍 → 不说", () => {
    expect(BEAT_MOVE_PINNED).toBe("这一拍按正文位置排，挪动不会改变它显示的位置；要调先后请改范围");
    const payload = moveBeatItem().payload as Record<string, unknown>;
    const placed = beatMoveWork({
      beat: (id) =>
        id === "b4" ? beatNow({ id: "b4", title: "雨停", rangeStart: 0, rangeEnd: 37, siblings: ["b4", "b5", "b6"] }) : undefined,
    });
    expect(beatMoveNote("beat.move", payload, placed)).toBe(BEAT_MOVE_PINNED);
    // `beatMoveWork` 里那几拍都没定范围。
    expect(beatMoveNote("beat.move", payload, beatMoveWork())).toBeNull();
    expect(beatMoveNote("beat.remove", { beatId: "b4" }, placed)).toBeNull();
    expect(beatMoveNote("beat.move", { ...payload, beatId: "b404" }, placed)).toBeNull();
  });
});

describe("稿子那一族 · 删章", () => {
  it("删章 · 卡上一行「章：整章 → 删除」，采纳交出的是 chapterRemove", () => {
    // 做完之后 5174 上：卡上是「章节删除：青绫纸」，底下一行「章　~~整章~~ → 删除」，有「应用」。
    // 连带删掉几个节拍、几处对应正文**不在卡上**，按「应用」时弹的那个删章确认框里说。
    const verdict = assess(removeChapterItem(), chapterWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({ chapterId: { label: "章", value: "整章" } });
    expect(verdict.detail.after).toEqual({ chapterId: { label: "章", value: "删除" } });
    // id 取自 payload；带不带墓碑、弹不弹框是接线层看采纳 / 撤回决定的，这一层只说删哪一章。
    expect(verdict.apply).toEqual({ to: "chapterRemove", id: "c1" });
  });

  it("删章 · 章已经不在 → 目标已经找不到", () => {
    // 两侧一起断（理由同「改章名 · 章已经不在」）：`work.chapter` 恒回 `undefined` 时这一句才红得出来。
    expect(assess(removeChapterItem(), chapterWork()).outcome).toBe("ready");

    // 5174 上：作者自己先把这一章删了，卡上「目标已经找不到」，没有「应用」。
    const gone = assess(removeChapterItem(), chapterWork({ chapter: () => undefined }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing" || gone.detail.of !== "structural") return;
    expect(gone.detail.after).toEqual({ chapterId: { label: "章", value: "删除" } });
  });

  it("删章 · 不比 base：提议之后章改过名、挪过卷，照样可以应用", () => {
    // 合同第 4 类 ⑥ 只有「章不在 → missing」一条；base 里的名字只拿来写卡上那一行标题。
    const renamed = chapterWork({
      chapter: (id) =>
        id === "c1" ? chapterNow({ id: "c1", title: "夜巡", volumeId: "v2" }) : undefined,
    });
    expect(assess(removeChapterItem(), renamed).outcome).toBe("ready");
  });

  it("删章 · payload 缺章 → 我暂时不认识", () => {
    for (const payload of [{}, { chapterId: "" }, { chapterId: 1 }]) {
      expect([payload, assess(removeChapterItem({ payload }), chapterWork()).outcome]).toEqual([
        payload,
        "unrecognised",
      ]);
    }
  });
});

describe("稿子那一族 · 删节拍", () => {
  it("删节拍 · 卡上一行「节拍：整条 → 删除」，采纳交出的是 beatRemove", () => {
    // 5174 上：卡上是「节拍删除：未拆的信」，底下一行「节拍　~~整条~~ → 删除」。
    const verdict = assess(removeBeatItem(), beatWork());

    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready") return;
    if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
    expect(verdict.detail.before).toEqual({ beatId: { label: "节拍", value: "整条" } });
    expect(verdict.detail.after).toEqual({ beatId: { label: "节拍", value: "删除" } });
    expect(verdict.apply).toEqual({ to: "beatRemove", id: "b5" });
  });

  it("删节拍 · 节拍已经不在 → 目标已经找不到", () => {
    expect(assess(removeBeatItem(), beatWork()).outcome).toBe("ready");
    const gone = assess(removeBeatItem(), beatWork({ beat: () => undefined }));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing" || gone.detail.of !== "structural") return;
    expect(gone.detail.after).toEqual({ beatId: { label: "节拍", value: "删除" } });
  });

  it("删节拍 · payload 缺节拍 → 我暂时不认识", () => {
    for (const payload of [{}, { beatId: "" }, { beatId: null }]) {
      expect([payload, assess(removeBeatItem({ payload }), beatWork()).outcome]).toEqual([
        payload,
        "unrecognised",
      ]);
    }
  });
});

describe("稿子那一族 · 拆章", () => {
  it("拆章 · 一张卡摆完整前后结构", () => {
    /*
     * 5174 上：卡上「章节拆分：雨夜」，底下两栏。「现在」：雨夜（10 字）· 3 个节拍 / 两段 / 空章，雨夜那一行底色轻标；
     * 「改完之后」：雨夜（7 字）· 2 个节拍 / 火起（3 字）· 1 个节拍 / 两段 / 空章，前两行轻标；一行小字「有 2 处对应正文
     * 跟着挪」。**整卷那一组都在**，不是只画变了的那一章——作者要看出新章落在谁和谁中间。
     */
    const verdict = assess(splitChapterItem(), splitWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structure") throw new Error("应当是结构卡");
    const face = (lines: StructureLine[]) => lines.map((line) => [line.id, line.name, line.note, line.changed]);
    expect(face(verdict.detail.before)).toEqual([
      ["sA", "雨夜", `（${words(SA_TEXT)} 字）· 3 个节拍`, true],
      ["sB", "两段", "（6 字）· 1 个节拍", false],
      ["sC", "空章", "（0 字）· 0 个节拍", false],
    ]);
    expect(face(verdict.detail.after)).toEqual([
      ["sA", "雨夜", "（7 字）· 2 个节拍", true],
      ["sN", "火起", "（3 字）· 1 个节拍", true],
      ["sB", "两段", "（6 字）· 1 个节拍", false],
      ["sC", "空章", "（0 字）· 0 个节拍", false],
    ]);
    expect(verdict.detail.unit).toBe("章");
    // `rs1`、`rs2` 那一端指着「火」，「火」挪进新章，两处跟着挪；`rs3` 在「两段」里，不动。
    expect(verdict.detail.refsMoved).toBe(2);
    // 采纳交出的是意图四格，id 用提议里铸好的那一个。
    expect(verdict.apply).toEqual({ to: "chapterSplit", chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起" });
  });

  it("拆章 · 被拆的章排在第 12 章：收着的卡上露出来的那一窗里有它", () => {
    // 5174 上：一卷二十章，AI 要拆第 12 章。收着的卡上露 8 行，被拆的那一章和新章都在里面，窗上窗下各一行
    // 「前面还有 N 章 / 后面还有 N 章」。照设计稿字面露前 8 行的话，卡上根本看不到它。
    const lines: StructureLine[] = Array.from({ length: 20 }, (_, index) => ({
      id: `c${index + 1}`,
      name: `第${index + 1}章`,
      note: "",
      changed: index === 11 || index === 12,
    }));
    const { start, end } = structureWindow(lines);
    expect(end - start).toBe(STRUCTURE_ROWS);
    const shown = lines.slice(start, end).map((line) => line.id);
    expect(shown).toContain("c12");
    expect(shown).toContain("c13");
    // 以变了的那两行为中心：前后各留三行。
    expect([start, end]).toEqual([8, 16]);
    // 不到一窗整组摊开；变了的排在最前 / 最后，窗顶到头 / 顶到尾；变了的比一窗还多，从第一处变的开始。
    expect(structureWindow(lines.slice(0, 6))).toEqual({ start: 0, end: 6 });
    expect(structureWindow(lines.map((line, index) => ({ ...line, changed: index === 0 })))).toEqual({ start: 0, end: 8 });
    expect(structureWindow(lines.map((line, index) => ({ ...line, changed: index === 19 })))).toEqual({ start: 12, end: 20 });
    expect(structureWindow(lines.map((line, index) => ({ ...line, changed: index >= 5 && index <= 15 })))).toEqual({
      start: 5,
      end: 13,
    });
  });

  it("拆章 · 本地现算的结构和 base 对不上 → 原文已变，不给采纳", () => {
    /*
     * 5174 上：AI 提议之后作者在雨夜里补了一个字，卡上「原文已变」，**没有「覆盖应用」**（只有「使用新版重做」
     * 和「放弃」）：后端拆分入口照提议那一刻的 offset 切，切在哪儿都不报错，拦得住的只有这一道。
     */
    const base = manuscriptOf(splitBookNow);
    const typed = splitWork(splitBookNow, { ...base, chapterTexts: { ...base.chapterTexts, sA: `！${SA_TEXT}` } });
    const drifted = assess(splitChapterItem(), typed);
    expect(drifted).toMatchObject({ outcome: "drifted", changedField: null, apply: null });
    // 两侧一起断：没动过是 ready（上面那条），动过一个字就不是。
    expect(assess(splitChapterItem(), splitWork()).outcome).toBe("ready");
    // base 里节拍的先后不同（形状照样合法）：同样对不上。
    const item = splitChapterItem();
    const reordered = { ...item.base, beats: [...(item.base["beats"] as unknown[])].reverse() };
    expect(assess({ ...item, base: reordered }, splitWork())).toMatchObject({ outcome: "drifted", apply: null });
  });

  it("拆章 · 章已经不在 → 目标已经找不到，只摆「改完之后」", () => {
    const book = { ...splitBookNow, chapters: splitBookNow.chapters.filter((one) => one.id !== "sA") };
    const gone = assess(splitChapterItem(), splitWork(book));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing" || gone.detail.of !== "structure") throw new Error("应当是结构卡");
    expect(gone.detail.after.map((line) => line.id)).toEqual(["sA", "sN", "sB", "sC"]);
  });

  it("拆章 · payload / base 形状不对 → 我暂时不认识", () => {
    const item = splitChapterItem();
    const payload = item.payload as Record<string, unknown>;
    const broken: Partial<ChangeItemView>[] = [
      { payload: { ...payload, offset: 0 } },
      { payload: { ...payload, offset: 1.5 } },
      { payload: { ...payload, newChapterId: "" } },
      { payload: { ...payload, preview: undefined } },
      // base 里章那一行多一个 `wordCount`：那不是后端会存的形状。
      {
        base: {
          ...item.base,
          chapters: (item.base["chapters"] as Record<string, unknown>[]).map((row) => ({ ...row, wordCount: 1 })),
        },
      },
    ];
    for (const overrides of broken) {
      expect([overrides, assess(splitChapterItem(overrides), splitWork()).outcome]).toEqual([overrides, "unrecognised"]);
    }
  });
});

describe("稿子那一族 · 拆节拍", () => {
  it("拆节拍 · 一张卡摆完整前后结构：引文用 quoteBeatRange，范围变的那几行标出来", () => {
    // 5174 上：卡上「节拍拆分：两段一起」。「现在」：两段一起 ·「一段。 二段。」（轻标）；「改完之后」：两段一起 ·「一段。 」、
    // 二段 ·「二段。」，两行都轻标；一行小字「有 1 处对应正文跟着挪」。
    const verdict = assess(splitBeatItem(), splitWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structure") throw new Error("应当是结构卡");
    const face = (lines: StructureLine[]) => lines.map((line) => [line.id, line.name, line.note, line.changed]);
    expect(face(verdict.detail.before)).toEqual([["bB1", "两段一起", "「一段。 二段。」", true]]);
    expect(face(verdict.detail.after)).toEqual([
      ["bB1", "两段一起", "「一段。 」", true],
      ["bBn", "二段", "「二段。」", true],
    ]);
    expect(verdict.detail.unit).toBe("个节拍");
    expect(verdict.detail.refsMoved).toBe(1);
    expect(verdict.apply).toEqual({ to: "beatSplit", beatId: "bB1", newBeatId: "bBn", offset: 5, newTitle: "二段" });
  });

  it("拆节拍 · 范围改过 → 原文已变，不给采纳；节拍不在 → 目标已经找不到", () => {
    const book = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) =>
        one.id !== "sB" ? one : { ...one, beats: one.beats.map((beat) => ({ ...beat, range: { start: 0, end: 3 } })) },
      ),
    };
    expect(assess(splitBeatItem(), splitWork(book))).toMatchObject({ outcome: "drifted", changedField: null, apply: null });
    const gone = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) => (one.id !== "sB" ? one : { ...one, beats: [] })),
    };
    expect(assess(splitBeatItem(), splitWork(gone)).outcome).toBe("missing");
  });
});

describe("稿子那一族 · 合并章", () => {
  const face = (lines: StructureLine[]) => lines.map((line) => [line.id, line.name, line.note, line.changed, line.mergedInto]);

  it("合并章 · 一张卡摆完整前后结构：被并掉的章在「现在」栏标出、「改完之后」栏没有", () => {
    /*
     * 5174 上：卡上「章节合并：雨夜、两段」，两栏。「现在」：雨夜（10 字）· 3 个节拍 / 两段（6 字）· 1 个节拍，底下一行小字
     * 「并进雨夜」/ 空章，前两行轻标；「改完之后」：雨夜（16 字）· 4 个节拍（轻标）/ 空章——**两段那一行没有了**；一行小字
     * 「有 2 处对应正文跟着挪」。
     */
    const verdict = assess(mergeChapterItem(), splitWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structure") throw new Error("应当是结构卡");
    expect(face(verdict.detail.before)).toEqual([
      ["sA", "雨夜", `（${words(SA_TEXT)} 字）· 3 个节拍`, true, undefined],
      ["sB", "两段", `（${words(SB_TEXT)} 字）· 1 个节拍`, true, "雨夜"],
      ["sC", "空章", "（0 字）· 0 个节拍", false, undefined],
    ]);
    expect(face(verdict.detail.after)).toEqual([
      ["sA", "雨夜", `（${words(SA_TEXT + SB_TEXT)} 字）· 4 个节拍`, true, undefined],
      ["sC", "空章", "（0 字）· 0 个节拍", false, undefined],
    ]);
    expect(verdict.detail.unit).toBe("章");
    // `rs1` 从两段整章指过来、`rs3` 两端都在两段，两处改指雨夜；`rs2` 两端本来就在雨夜，不动。
    expect(verdict.detail.refsMoved).toBe(2);
    // 采纳交出的是意图两格，参与的 id 保持提议里的先后。
    expect(verdict.apply).toEqual({ to: "chapterMerge", chapterIds: ["sA", "sB"], keepChapterId: "sA" });
  });

  it("合并章 · 本地现算的结构和 base 对不上 → 原文已变，不给采纳", () => {
    /*
     * 5174 上：AI 提议之后作者在「两段」（要被并掉的那一章）里补了一个字，卡上「原文已变」，**没有「覆盖应用」**，只有
     * 「使用新版重做」和「放弃」：后端合并入口现取现算、不比 base，还相邻就照现在的正文拼，拦得住的只有这一道。
     */
    expect(assess(mergeChapterItem(), splitWork()).outcome).toBe("ready");
    const base = manuscriptOf(splitBookNow);
    const typed = splitWork(splitBookNow, { ...base, chapterTexts: { ...base.chapterTexts, sB: `${SB_TEXT}补` } });
    expect(assess(mergeChapterItem(), typed)).toMatchObject({ outcome: "drifted", changedField: null, apply: null });
    // 不相邻了：空章挪到两段前面。`siblings` 跟着变，结构就不等。
    const apart: Work = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) =>
        one.id === "sB" ? { ...one, position: 2 } : one.id === "sC" ? { ...one, position: 1 } : one,
      ),
    };
    expect(assess(mergeChapterItem(), splitWork(apart))).toMatchObject({ outcome: "drifted", apply: null });
    // 不同卷了：两段挪到卷外。现算不出来（后端 `not_same_group`），同样是原文已变、不给采纳。
    const moved: Work = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) => (one.id === "sB" ? { ...one, volumeId: null } : one)),
    };
    expect(assess(mergeChapterItem(), splitWork(moved))).toMatchObject({ outcome: "drifted", apply: null });
  });

  it("合并章 · 参与的章有一章已经不在 → 目标已经找不到，只摆「改完之后」", () => {
    const book = { ...splitBookNow, chapters: splitBookNow.chapters.filter((one) => one.id !== "sB") };
    const gone = assess(mergeChapterItem(), splitWork(book));
    expect(gone.outcome).toBe("missing");
    if (gone.outcome !== "missing" || gone.detail.of !== "structure") throw new Error("应当是结构卡");
    expect(gone.detail.after.map((line) => line.id)).toEqual(["sA", "sC"]);
  });

  it("合并章 · payload / base 形状不对 → 我暂时不认识", () => {
    const item = mergeChapterItem();
    const payload = item.payload as Record<string, unknown>;
    const broken: Partial<ChangeItemView>[] = [
      { payload: { ...payload, chapterIds: ["sA"] } },
      { payload: { ...payload, chapterIds: ["sA", "sA"] } },
      { payload: { ...payload, keepChapterId: "sC" } },
      { payload: { ...payload, chapterIds: ["sA", ""] } },
      { payload: { ...payload, preview: undefined } },
      { base: { ...item.base, siblings: undefined } },
    ];
    for (const overrides of broken) {
      expect([overrides, assess(mergeChapterItem(overrides), splitWork()).outcome]).toEqual([overrides, "unrecognised"]);
    }
  });
});

describe("稿子那一族 · 合并节拍", () => {
  const face = (lines: StructureLine[]) => lines.map((line) => [line.id, line.name, line.note, line.changed, line.mergedInto]);

  it("合并节拍 · 一张卡摆完整前后结构：被并掉的节拍在「现在」栏标出、「改完之后」栏没有", () => {
    /*
     * 5174 上：卡上「节拍合并：信、火」。「现在」：雨 ·「雨夜。」/ 信 ·「信到了。」（轻标）/ 火 ·「火起。」（轻标，底下一行
     * 「并进信」）；「改完之后」：雨 ·「雨夜。」/ 信 ·「信到了。 火起。」（轻标）；一行小字「有 2 处对应正文跟着挪」。
     */
    const verdict = assess(mergeBeatItem(), splitWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structure") throw new Error("应当是结构卡");
    expect(face(verdict.detail.before)).toEqual([
      ["bA1", "雨", "「雨夜。」", false, undefined],
      ["bA2", "信", "「信到了。」", true, undefined],
      ["bA3", "火", "「火起。」", true, "信"],
    ]);
    expect(face(verdict.detail.after)).toEqual([
      ["bA1", "雨", "「雨夜。」", false, undefined],
      ["bA2", "信", "「信到了。 火起。」", true, undefined],
    ]);
    expect(verdict.detail.unit).toBe("个节拍");
    // `rs1`、`rs2` 那一端指着「火」，改指「信」。
    expect(verdict.detail.refsMoved).toBe(2);
    expect(verdict.apply).toEqual({ to: "beatMerge", beatIds: ["bA2", "bA3"], keepBeatId: "bA2" });
  });

  it("合并节拍 · 原文已变（范围改过 / 有一个换了章）→ 不给采纳；节拍不在 → 目标已经找不到", () => {
    // 5174 上：提议之后作者把「火」的范围往前拖了一格，卡上「原文已变」，没有「覆盖应用」。
    const ranged: Work = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) =>
        one.id !== "sA"
          ? one
          : { ...one, beats: one.beats.map((beat) => (beat.id === "bA3" ? { ...beat, range: { start: 10, end: 14 } } : beat)) },
      ),
    };
    expect(assess(mergeBeatItem(), splitWork(ranged))).toMatchObject({ outcome: "drifted", changedField: null, apply: null });
    // 「火」换到了「两段」里：所在章照后端取法按 `beatIds[0]`（「信」还在雨夜），现算不出来，同样不给采纳。
    const [fire] = splitBookNow.chapters.find((one) => one.id === "sA")?.beats.filter((beat) => beat.id === "bA3") ?? [];
    const rehomed: Work = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) =>
        one.id === "sA"
          ? { ...one, beats: one.beats.filter((beat) => beat.id !== "bA3") }
          : one.id === "sB"
            ? { ...one, beats: [...one.beats, { ...fire, position: 1, range: null }] }
            : one,
      ),
    };
    expect(assess(mergeBeatItem(), splitWork(rehomed))).toMatchObject({ outcome: "drifted", apply: null });
    // 两边都成立才是 ready（没动过的那一份，上面那条）。
    expect(assess(mergeBeatItem(), splitWork()).outcome).toBe("ready");
    const gone: Work = {
      ...splitBookNow,
      chapters: splitBookNow.chapters.map((one) =>
        one.id !== "sA" ? one : { ...one, beats: one.beats.filter((beat) => beat.id !== "bA3") },
      ),
    };
    expect(assess(mergeBeatItem(), splitWork(gone)).outcome).toBe("missing");
  });
});

describe("卡上那一行标题「类名：标题名」", () => {
  it("章节删除 / 节拍删除 · 标题名只取提议那一刻的名字（base），采纳前后不跳；base 没有名字就摆 id", () => {
    // 章已经不在了，卡上照样是「章节删除：青绫纸」——base 里提议那一刻的名字。
    expect(cardTitle(removeChapterItem(), chapterWork({ chapter: () => undefined }))).toBe(
      "章节删除：青绫纸",
    );
    // 作者后来改过名、或者章还在（有「第3章」那个说法）：抬头照样是提议那一刻的名字——删掉之后查不到现名，采纳前后
    // 抬头不该跟着从「第3章 青绫纸」跳成「青绫纸」。
    expect(
      cardTitle(
        removeChapterItem(),
        chapterWork({ chapter: () => chapterNow({ id: "c1", title: "夜巡" }) }),
      ),
    ).toBe("章节删除：青绫纸");
    expect(
      cardTitle(
        removeChapterItem(),
        chapterWork({ chapter: () => chapterNow({ id: "c1", title: "青绫纸", label: "第3章 青绫纸" }) }),
      ),
    ).toBe("章节删除：青绫纸");
    // 节拍删除照旧只取 base 里的名字。
    expect(cardTitle(removeBeatItem(), beatWork({ beat: () => undefined }))).toBe(
      "节拍删除：未拆的信",
    );
    // S0-a 之前提的旧条目，base 里没有名字、章也不在了：摆 id，不是一片空白。
    expect(
      cardTitle(
        removeChapterItem({ base: { chapterId: "c1", siblings: [] } }),
        chapterWork({ chapter: () => undefined }),
      ),
    ).toBe("章节删除：c1");
    expect(cardTitle(removeBeatItem({ base: {} }), beatWork())).toBe("节拍删除：b5");
  });

  it("章节拆分 / 节拍拆分 · 标题名是现在的名字；已经不在就退回 base 里那一份", () => {
    expect(cardTitle(splitChapterItem(), splitWork())).toBe("章节拆分：雨夜");
    expect(cardTitle(splitBeatItem(), splitWork())).toBe("节拍拆分：两段一起");
    const gone = { ...splitBookNow, chapters: splitBookNow.chapters.filter((one) => one.id !== "sA") };
    expect(cardTitle(splitChapterItem(), splitWork(gone))).toBe("章节拆分：雨夜");
  });

  it("章节合并 / 节拍合并 · 标题名是参与者按先后用「、」连起来；不在的退回 base 里的名字", () => {
    expect(cardTitle(mergeChapterItem(), splitWork())).toBe("章节合并：雨夜、两段");
    expect(cardTitle(mergeBeatItem(), splitWork())).toBe("节拍合并：信、火");
    // 两段已经不在：这一格退回 base 里那一份名字，雨夜照旧是现名。
    const renamed: Work = {
      ...splitBookNow,
      chapters: splitBookNow.chapters
        .filter((one) => one.id !== "sB")
        .map((one) => (one.id === "sA" ? { ...one, title: "雨夜（改）" } : one)),
    };
    expect(cardTitle(mergeChapterItem(), splitWork(renamed))).toBe("章节合并：雨夜（改）、两段");
  });

  it("卡上那一行是「类名：标题名」，三类都有", () => {
    expect(cardTitle(renameChapterItem(), chapterWork())).toBe("章名修改：青绫纸 → 夜巡");
    expect(cardTitle(editMaterialItem(), materialWork())).toBe("参考资料修改：巡夜司规矩");
    // ~~守则没有「哪一个」可说，这一行就只有类名~~：标题名是守则的前 14 个字。
    expect(cardTitle(addRuleItem(), work())).toBe("写作守则新增：别写回忆杀。");
  });

  it("写作守则新增 · 标题名是守则的前 14 个字，超出补「…」；没有字就只摆类名", () => {
    const long = addRuleItem({
      payload: { ruleId: "r1", text: "  写对话时不要让人物互相复述对方刚说过的话。  " },
    });
    expect(cardTitle(long, work())).toBe("写作守则新增：写对话时不要让人物互相复述对…");
    // 正好 14 个字：不补「…」。
    const exact = addRuleItem({ payload: { ruleId: "r1", text: "一二三四五六七八九十甲乙丙丁" } });
    expect(cardTitle(exact, work())).toBe("写作守则新增：一二三四五六七八九十甲乙丙丁");
    expect(cardTitle(addRuleItem({ payload: { ruleId: "r1", text: "   " } }), work())).toBe("写作守则新增");
  });

  it("章名修改 · 标题名是「旧名 → 新名」，旧名取提议那一刻的（base）；对象已经不在，也写得出是哪一个", () => {
    // ~~章还在：摆的是它现在叫什么~~：旧名取 `base.title`——采纳之后作品里已经是新名，拿现名当「旧」
    // 就成了「夜巡 → 夜巡」。
    const renamed = chapterWork({
      chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "青绫纸（改）" }) : undefined),
    });
    expect(cardTitle(renameChapterItem(), renamed)).toBe("章名修改：青绫纸 → 夜巡");
    const adopted = chapterWork({
      chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "夜巡" }) : undefined),
    });
    expect(cardTitle(renameChapterItem(), adopted)).toBe("章名修改：青绫纸 → 夜巡");

    // 章删了：旧名照样是提议那一刻的名字（`base.title`），不是一片空白、也不是一串 id。
    expect(cardTitle(renameChapterItem(), chapterWork({ chapter: () => undefined }))).toBe(
      "章名修改：青绫纸 → 夜巡",
    );
    // base 里没有旧名（旧条目）：退回现名，再退回 id。
    expect(cardTitle(renameChapterItem({ base: {} }), chapterWork())).toBe("章名修改：青绫纸 → 夜巡");
    expect(cardTitle(renameChapterItem({ base: {} }), chapterWork({ chapter: () => undefined }))).toBe(
      "章名修改：c1 → 夜巡",
    );
    // 资料卡的 `base` 里没有标题，翻不出就**原样摆 id**（§3.3），不回 `null`。
    expect(cardTitle(editMaterialItem(), materialWork({ material: () => undefined }))).toBe(
      "参考资料修改：m1",
    );
  });

  it("章节新增 · 标题名是新章的名字（payload.title），不再是卷名", () => {
    // ~~「新添一章 · 卷二 · 未名」、卷外写「卷外」~~：作者 2026-09-23 的规则是「类名：标题名」，标题名是这一章自己。
    // 卷写在卡上「所在卷」那一格，和「过程」里那句「章节新增 · 到卷外 · …」（`toolSummary.ts`）。
    expect(cardTitle(addChapterItem(), chapterAddWork())).toBe("章节新增：过渡");
    const outside = addChapterItem({
      payload: { ...addChapterItem().payload, volumeId: null },
    });
    expect(cardTitle(outside, chapterAddWork())).toBe("章节新增：过渡");
    // 没给名字：只摆类名，不摆一个空的「：」。
    const untitled = addChapterItem({
      payload: { ...addChapterItem().payload, title: "" },
    });
    expect(cardTitle(untitled, chapterAddWork())).toBe("章节新增");
  });

  it("参考资料新增 · 标题名是 payload 里那个标题（卡还不存在，查不到「现名」）", () => {
    expect(cardTitle(addMaterialItem(), materialWork())).toBe("参考资料新增：南市火情备忘");
  });

  it("节拍新增 · 标题名是新节拍的名字（payload.title），章已经删了也一样", () => {
    // ~~「新添节拍 · 在青绫纸」~~：标题名是这个节拍自己。
    expect(cardTitle(addBeatItem(), beatWork())).toBe("节拍新增：火光");
    expect(cardTitle(addBeatItem(), beatWork({ chapter: () => undefined }))).toBe("节拍新增：火光");
  });

  it("节拍范围修改 · 标题名是节拍现在的名字；节拍已经删了就摆 id", () => {
    expect(cardTitle(rangeBeatItem(), beatWork())).toBe("节拍范围修改：未拆的信");
    expect(cardTitle(rangeBeatItem(), beatWork({ beat: () => undefined }))).toBe(
      "节拍范围修改：b5",
    );
  });

  it("章节移动 / 节拍移动 · 标题名是现在的名字；已经不在就摆 id", () => {
    expect(cardTitle(moveChapterItem(), chapterMoveWork())).toBe("章节移动：青绫纸");
    expect(cardTitle(moveChapterItem(), chapterMoveWork({ chapter: () => undefined }))).toBe(
      "章节移动：c3",
    );
    expect(cardTitle(moveBeatItem(), beatMoveWork())).toBe("节拍移动：雨停");
    expect(cardTitle(moveBeatItem(), beatMoveWork({ beat: () => undefined }))).toBe(
      "节拍移动：b4",
    );
  });

  it("文本族也有这一行：「正文修改：第N章 名字」；没有 label 摆章名，章不在摆 id", () => {
    // ~~别的族没有这一行~~：作者 2026-09-23 给 30 类都起了名，文本族的判定那句同样退到抬头下面。
    expect(cardTitle(item(), work())).toBe("正文修改：c1");
    const withLabel = work({
      chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "青绫纸", label: "第3章 青绫纸" }) : undefined),
    });
    expect(cardTitle(item(), withLabel)).toBe("正文修改：第3章 青绫纸");
    expect(cardTitle(item(), chapterWork())).toBe("正文修改：青绫纸");
    expect(cardTitle(item({ kind: "text.insert", target: { chapter_id: "c1" } }), withLabel)).toBe(
      "正文新增：第3章 青绫纸",
    );
  });
});

describe("稿子那一族 · 表接住了这一族的每一行", () => {
  it("三十类一个都不许判成「我暂时不认识」", () => {
    // 点号 kind **从合同里读**，这一端不抄一份名单（`toolNames.test.ts` 同法）。
    // 十五 → 十六是 `card.add` 那一笔（be `6c0cc38` 提的后端半）；十六 → 二十六是提议卡 fe-newkinds（章纲 / 卷纲、故事线、
    // 卷那十类，be `86f834c`）；二十九 → 三十是 `card.fields`（设定卡分类那一单，be `61ba4b7`）；三十 → 三十二是 `plan.node.fields`
    // 和 `plan.node.move`（作者 10-07 调整大纲那一单；挪动的 `proposalKind` 原来是 `null`，CONTROL 10-07 定改成它，好让逐类 e2e 采纳挪动）；
    // 三十二 → 三十三是 `card.field_values`（C2 A 步，设定卡分类的结构化字段，作者 10-10）；三十三 → 三十四是 `story_line.settings`
    // （C2 B 步，故事线的作用描述 / 节点模板）；三十四 → 四十二是笔记、笔记文件夹那 8 类（G 单，作者 10-15）；四十二 → 四十七是设定卡的分类那五类（`card_category.*`，D，作者 10-14）；
    // 四十七 → 五十二是 H 单那五类（参考资料挪 / 删、改节拍的一格、时间轴分组新建 / 解散）；五十二 → 五十五是 F 单那三类（写作守则改一格 /
    // 删、改书名）。
    // **数字跟着合同走**，合同里 `proposalKind` 非空的有几个，这里就是几个。
    const proposalKinds = Object.values(applicationContract.kinds)
      .map((one) => one.proposalKind)
      .filter((one): one is string => one !== null);
    expect(proposalKinds).toHaveLength(55);

    /*
     * **名单收口（S8）**：`NOT_WIRED_YET` 空了，这一条**不许因此变成空转**。S7 以前那一版是「`NOT_WIRED_YET` ==
     * 合同里不在 `WIRED` 的那几类」，再对「没接上的」只问一句「注册表里没有它」、`continue`——名单空了之后那一支
     * 永远走不到，接上的也只在 `WIRED` 里有它的时候才查。改成下面两道，名单空不空都照样咬：
     *
     * 1. `WIRED` 的 kind 集合 **==** 合同里的十六类：`WIRED` 少一行（或多一行合同里没有的），这一句红；
     * 2. 十六类逐个查、**没有跳过那一支**：注册表里得有这一行、喂那条立得住的提议不许判「我暂时不认识」；
     *    循环跑了几类也数出来，必须是 15——`proposalKinds` 读错了变成空数组，这一句红，不会一条都不查就绿。
     */
    expect(Object.keys(WIRED).sort()).toEqual([...proposalKinds].sort());
    expect(NOT_WIRED_YET).toEqual([]);

    // 判据是**注册表成员**，不是「拿一条通用假提议去问 `assess`」。
    //
    // 那一问分不出两件事：这一族对形状不对的 payload 本来就判「我暂时不认识」（改章名
    // 缺 `chapterId` 就是那一支），而通用假提议 `item({ kind })` 的 payload 恰恰对谁都
    // 不成形。所以一个**已经接上**的类被挪进 `NOT_WIRED_YET`，那一问照样绿——实跑过：
    // 注册表里留着 `chapter.rename`，只把它从 `WIRED` 挪进 `NOT_WIRED_YET`，全绿。
    const registered = new Set(changeKinds().map((one) => one.kind));

    let checked = 0;
    for (const kind of proposalKinds) {
      const wired = WIRED[kind];
      // 上面第 1 道已经要求十六类都在 `WIRED` 里；这里再断一次，是不让这一支悄悄长回「没有就跳过」。
      expect([kind, wired !== undefined]).toEqual([kind, true]);
      if (wired === undefined) continue;
      // 注册表里有这一行，而且喂一条立得住的提议不判「我暂时不认识」。
      // 两句都要：只断前一句，登记了一行但 `assess` 从不认账也绿。
      expect([kind, registered.has(kind)]).toEqual([kind, true]);
      expect([kind, assess(wired.item, wired.work).outcome === "unrecognised"]).toEqual([
        kind,
        false,
      ]);
      checked += 1;
    }
    expect(checked).toBe(55);
  });

  it("这一族既不进合并视图，也没有「改一改」", () => {
    const recordKinds = changeKinds().filter((one) => one.shape === "record");
    expect(recordKinds.length).toBeGreaterThan(0);

    for (const { kind } of recordKinds) {
      // 合并视图：`mergeChange` 对这一族一律 `skip`，折叠层据此记一条，不叠。
      expect([kind, mergeChange(kind, {}, {}, {})]).toEqual([kind, { skip: "unrecognised" }]);
      // 「改一改」：payload 是几个字段一起说的一件事，没有「那一个字符串」给作者改。
      expect([
        kind,
        proposedText(kind, { title: "甲", text: "甲", description: "甲" }),
      ]).toEqual([kind, null]);
    }
  });
});

/**
 * 卡首行后两个 badge（提议类型 / 修改类型，作者 2026-09-23）的那张表和类名表**是同一组 kind**：一张多一类、少一类，那一类的卡上就少
 * 两个 badge，或者合成卡抬头没有类名，而且不报错。
 */
describe("提议类型 / 修改类型那张表", () => {
  it("和类名表、和 30 类的注册表是同一组 kind", () => {
    expect([...BADGED_KINDS].sort()).toEqual([...NAMED_KINDS].sort());
    expect([...BADGED_KINDS].sort()).toEqual(changeKinds().map((one) => one.kind).sort());
  });

  it("几类在屏幕上怎么说：正文修改 / 新建概念 / 节拍范围 / 删章", () => {
    expect(kindBadges("text.replace")).toEqual({ family: "text", act: "edit" });
    expect(kindBadges("card.add")).toEqual({ family: "card", act: "add" });
    expect(kindBadges("relation.remove")).toEqual({ family: "card", act: "remove" });
    // ~~节拍算「大纲」~~——作者 2026-09-27：「节拍proposal的badge也改成节拍，不要还叫大纲」。
    expect(kindBadges("beat.range")).toEqual({ family: "beat", act: "edit" });
    expect(kindBadges("chapter.remove")).toEqual({ family: "outline", act: "remove" });
    expect(kindBadges("time.point.move")).toEqual({ family: "time", act: "move" });
    expect(kindBadges("没有这一类")).toBeNull();
  });
});

/**
 * 待处理里「用不上」的那几条（`failedProposals`）：卡上写「失败」、不进待处理计数、不进 live 队列（作者 2026-09-23）。
 */
describe("哪几条算失败", () => {
  const CHAPTER = "开头甲乙丙结尾。";
  const w = () => work({ chapters: { c1: CHAPTER } });
  const text = (id: string, anchor: string, payload: string, position = 0, base = CHAPTER) =>
    item({
      id,
      position,
      variantGroup: `g-${id}`,
      target: { chapter_id: "c1", anchor },
      payload: { text: payload },
      base: { exists: true, chapter_id: "c1", text: base },
    });

  it("找不到（missing）、认不出（unrecognised）算失败", () => {
    const failed = failedProposals(
      [text("gone", "早删了的一句", "新的一句"), item({ id: "odd", kind: "没有这一类", variantGroup: "g-odd" })],
      w(),
    );
    expect([...failed].sort()).toEqual(["gone", "odd"]);
  });

  it("照原样用得上（ready）、原文已变（drifted）、目标不止一处（ambiguous）都不算", () => {
    const failed = failedProposals(
      [
        text("ok", "甲乙丙", "丁戊己", 0),
        // 提议那一刻这一段是另一个样子：drifted。
        text("drift", "甲乙丙", "庚辛壬", 1, "开头甲乙丙收尾。"),
      ],
      w(),
    );
    expect(failed.size).toBe(0);
    const twice = "甲乙。甲乙。";
    expect(failedProposals([text("two", "甲乙", "丙丁", 0, twice)], work({ chapters: { c1: twice } })).size).toBe(0);
  });

  it("同一处里接在前一步后面、单独判「找不到」的那一步不算（它在等前一步）", () => {
    const failed = failedProposals(
      [text("a1", "甲乙丙", "丁戊己", 0), text("a2", "丁戊己", "庚辛壬", 1)],
      w(),
    );
    expect(failed.size).toBe(0);
  });

  it("已经有结论的一条都不算（它们不是待处理）", () => {
    const failed = failedProposals([{ ...text("gone", "早删了的一句", "新的一句"), status: "adopted" }], w());
    expect(failed.size).toBe(0);
  });
});


/* ==========================================================================
 * 提议卡 fe-newkinds：章纲 / 卷纲、故事线、卷那十类（be 接口说明 §1–§3）
 * ========================================================================== */

describe("提议卡 fe-newkinds · 章纲 / 卷纲", () => {
  it("章纲修改 · 卡上是改前改后两段字（逐字红绿那一形），采纳交出 chapterOutline", () => {
    expect(assess(chapterOutlineItem(), outlineWork(""))).toEqual({
      outcome: "ready",
      detail: { of: "text", current: "", proposed: "沈砚第一次值夜。" },
      apply: { to: "chapterOutline", chapterId: "c1", outline: "沈砚第一次值夜。" },
    });
  });

  it("章纲修改 · 提议之后作者改过章纲：已经变过 · 章纲，照给采纳，「前」是现在那一份", () => {
    const verdict = assess(chapterOutlineItem(), outlineWork("他自己写的。"));
    expect(verdict).toEqual({
      outcome: "drifted",
      detail: { of: "text", current: "他自己写的。", proposed: "沈砚第一次值夜。" },
      changedField: "章纲",
      apply: { to: "chapterOutline", chapterId: "c1", outline: "沈砚第一次值夜。" },
    });
  });

  it("章纲修改 · 那一章不在了：目标已经找不到，只摆提议的那一段", () => {
    expect(assess(chapterOutlineItem(), work())).toEqual({
      outcome: "missing",
      detail: { of: "text", proposed: "沈砚第一次值夜。" },
    });
  });

  it("卷纲修改 · 交出 volumeOutline；卷纲改过 → 已经变过 · 卷纲；卷不在 → 找不到", () => {
    expect(assess(volumeOutlineItem(), volumeWork())).toMatchObject({
      outcome: "ready",
      apply: { to: "volumeOutline", volumeId: "v1", outline: "巡夜司这一年。" },
    });
    expect(assess(volumeOutlineItem(), volumeWork({}, { v1: "作者写的。" }))).toMatchObject({
      outcome: "drifted",
      changedField: "卷纲",
      detail: { of: "text", current: "作者写的。", proposed: "巡夜司这一年。" },
    });
    expect(assess(volumeOutlineItem({ target: { volume_id: "v7" } }), volumeWork()).outcome).toBe("missing");
  });
});

describe("提议卡 fe-newkinds · 故事线", () => {
  it("故事线新增 · 卡上是线名、颜色、排到哪儿；采纳交出 storyLineAdd，id 用提议里铸好的那一个", () => {
    expect(assess(addLineItem(), lineWork())).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: {},
        after: {
          title: { label: "线名", value: "南市火案" },
          color: { label: "颜色", value: "#d9822b" },
          afterId: { label: "排到", value: "主线 后面" },
        },
      },
      apply: { to: "storyLineAdd", id: "l9", afterId: "l1", title: "南市火案", color: "#d9822b" },
    });
  });

  it("故事线新增 · 落点那条线已经不在：目标已经找不到；排在最前是真的落点", () => {
    expect(assess(addLineItem({ target: { after_id: "l7" } }), lineWork()).outcome).toBe("missing");
    expect(assess(addLineItem({ target: { after_id: null } }), lineWork())).toMatchObject({
      outcome: "ready",
      apply: { afterId: null },
    });
  });

  it("故事线修改 · 旧名 → 新名；线被作者改过名 → 已经变过 · 线名；线不在 → 找不到", () => {
    expect(assess(renameLineItem(), lineWork())).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: { title: { label: "线名", value: "北衙旧案" } },
        after: { title: { label: "线名", value: "北衙旧档" } },
      },
      apply: { to: "storyLineRename", id: "l2", title: "北衙旧档" },
    });
    expect(assess(renameLineItem({ base: { exists: true, title: "别的名字" } }), lineWork())).toMatchObject({
      outcome: "drifted",
      changedField: "线名",
    });
    expect(assess(renameLineItem({ target: { id: "l7" } }), lineWork()).outcome).toBe("missing");
  });

  it("故事线移动 · 排到：主线 后面 → 最前面；落点就是它自己、或已经不在 → 找不到", () => {
    expect(assess(moveLineItem(), lineWork())).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: { afterId: { label: "排到", value: "主线 后面" } },
        after: { afterId: { label: "排到", value: "最前面" } },
      },
      apply: { to: "storyLineMove", id: "l2", afterId: null },
    });
    expect(assess(moveLineItem({ payload: { after_id: "l2" } }), lineWork()).outcome).toBe("missing");
    expect(assess(moveLineItem({ payload: { after_id: "l7" } }), lineWork()).outcome).toBe("missing");
  });

  it("故事线删除 · 线下没有节点：给采纳；线下挂着节点：不给采纳，卡上说为什么（不是 422 原文）", () => {
    expect(assess(removeLineItem(), lineWork())).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: { lineId: { label: "故事线", value: "北衙旧案" } },
        after: { lineId: { label: "故事线", value: "删除" } },
      },
      apply: { to: "storyLineRemove", id: "l2" },
    });
    expect(assess(removeLineItem(), lineWork({ l2: 3 }))).toEqual({
      outcome: "drifted",
      detail: {
        of: "structural",
        before: { lineId: { label: "故事线", value: "北衙旧案" } },
        after: { lineId: { label: "故事线", value: "删除" } },
      },
      changedField: null,
      apply: null,
      why: LINE_HAS_NODES(3),
    });
    expect(LINE_HAS_NODES(3)).toContain("3 个计划节点");
  });
});

describe("提议卡 fe-newkinds · 卷", () => {
  it("卷新增 · 卡上是卷名、卷纲、排到哪儿；采纳交出 volumeAdd（卷纲原样带着）", () => {
    expect(assess(addVolumeItem(), volumeWork())).toEqual({
      outcome: "ready",
      detail: {
        of: "structural",
        before: {},
        after: {
          title: { label: "卷名", value: "卷三" },
          outline: { label: "卷纲", value: "南市那一年。" },
          afterId: { label: "排到", value: "卷一 后面" },
        },
      },
      apply: { to: "volumeAdd", volumeId: "v9", afterId: "v1", title: "卷三", outline: "南市那一年。" },
    });
  });

  it("卷新增 · 卷纲是空的就不摆那一行（一行空着的卷纲读起来像要清空它）；落点那一卷不在 → 找不到", () => {
    const verdict = assess(
      addVolumeItem({ payload: { volumeId: "v9", afterId: "v1", title: "卷三", outline: "" } }),
      volumeWork(),
    );
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") return;
    expect(Object.keys(verdict.detail.after)).toEqual(["title", "afterId"]);
    expect(
      assess(addVolumeItem({ payload: { volumeId: "v9", afterId: "v7", title: "卷三", outline: "" } }), volumeWork())
        .outcome,
    ).toBe("missing");
  });

  it("卷修改 · 旧名 → 新名，交出 volumeRename；卷名改过 → 已经变过 · 卷名", () => {
    expect(assess(renameVolumeItem(), volumeWork())).toMatchObject({
      outcome: "ready",
      apply: { to: "volumeRename", volumeId: "v2", title: "卷二 · 旧档" },
    });
    expect(assess(renameVolumeItem({ base: { exists: true, title: "别的卷名" } }), volumeWork())).toMatchObject({
      outcome: "drifted",
      changedField: "卷名",
    });
  });

  it("卷移动 · 交出 volumeMove；落点就是它自己 → 找不到", () => {
    expect(assess(moveVolumeItem(), volumeWork())).toMatchObject({
      outcome: "ready",
      apply: { to: "volumeMove", volumeId: "v2", afterId: null },
    });
    expect(
      assess(moveVolumeItem({ payload: { volumeId: "v2", afterId: "v2" } }), volumeWork()).outcome,
    ).toBe("missing");
  });

  it("卷删除 · 空卷给采纳；卷里有章：不给采纳，卡上说为什么", () => {
    expect(assess(removeVolumeItem(), volumeWork())).toMatchObject({
      outcome: "ready",
      apply: { to: "volumeRemove", volumeId: "v2" },
    });
    expect(assess(removeVolumeItem(), volumeWork({ v2: 2 }))).toMatchObject({
      outcome: "drifted",
      apply: null,
      why: VOLUME_HAS_CHAPTERS(2),
    });
    expect(VOLUME_HAS_CHAPTERS(2)).toContain("2 章");
    expect(assess(removeVolumeItem({ payload: { volumeId: "v7" } }), volumeWork()).outcome).toBe("missing");
  });
});

describe("提议卡 fe-newkinds · 抬头与两个 badge", () => {
  const both = (): WorkText =>
    work({
      chapter: (id) => (id === "c1" ? chapterNow({ id: "c1", title: "青绫纸" }) : undefined),
      volume: volumeWork().volume,
      storyLine: lineWork().storyLine,
    });
  const rows: [ChangeItemView, string, string, string][] = [
    [chapterOutlineItem(), "章纲修改：青绫纸", "outline", "edit"],
    [volumeOutlineItem(), "卷纲修改：卷一", "outline", "edit"],
    [addLineItem(), "故事线新增：南市火案", "storyline", "add"],
    [renameLineItem(), "故事线修改：北衙旧案 → 北衙旧档", "storyline", "edit"],
    [moveLineItem(), "故事线移动：北衙旧案", "storyline", "move"],
    [removeLineItem(), "故事线删除：北衙旧案", "storyline", "remove"],
    [addVolumeItem(), "卷新增：卷三", "outline", "add"],
    [renameVolumeItem(), "卷修改：卷二 → 卷二 · 旧档", "outline", "edit"],
    [moveVolumeItem(), "卷移动：卷二", "outline", "move"],
    [removeVolumeItem(), "卷删除：卷二", "outline", "remove"],
  ];
  it.each(rows)("%# %s", (one, title, family, act) => {
    expect(cardTitle(one, both())).toBe(title);
    expect(kindBadges(one.kind)).toEqual({ family, act });
  });

  it("故事线是一类新的提议类型，屏幕上的字就叫「故事线」", () => {
    expect(FAMILY_WORD.storyline).toBe("故事线");
  });

  /*
    作者 2026-09-27：「节拍proposal的badge也改成节拍，不要还叫大纲」。节拍六类单成一类；章的结构类、章纲 / 卷纲、卷仍是「大纲」。
  */
  it("节拍七类是「节拍」（~~六类~~，H 单多了改节拍的一格 `beat.fields`）；章的结构类、章纲 / 卷纲、卷仍是「大纲」", () => {
    expect(FAMILY_WORD.beat).toBe("节拍");
    const beats = ["beat.add", "beat.move", "beat.remove", "beat.range", "beat.split", "beat.merge", "beat.fields"];
    expect(beats.map((kind) => kindBadges(kind)?.family)).toEqual(beats.map(() => "beat"));
    const outline = [
      "chapter.rename",
      "chapter.add",
      "chapter.move",
      "chapter.remove",
      "chapter.split",
      "chapter.merge",
      "chapter.outline",
      "volume.outline",
      "volume.add",
      "volume.rename",
      "volume.move",
      "volume.remove",
    ];
    expect(outline.map((kind) => kindBadges(kind)?.family)).toEqual(outline.map(() => "outline"));
    // 表里别的 kind 一条都不是「节拍」：节拍这一类恰好就是这七条。
    expect([...BADGED_KINDS].filter((kind) => kindBadges(kind)?.family === "beat").sort()).toEqual([...beats].sort());
  });
});

/**
 * 清单面板的 `ordered`：集按后端给的先后，集内按协作栏里卡片的先后（作者 2026-09-27：「live mode队列为什么不按照输出的顺序
 * 显示？」）。拿不到卡片先后的那一集整集退回 `position`。
 */
describe("提议的先后（`proposalsInCardOrder`）", () => {
  const one = (id: string, position: number) => ({ id, position });
  const sets = [{ id: "s1" }, { id: "s2" }];
  const itemsBySet = {
    s1: [one("a", 0), one("b", 1), one("c", 2)],
    s2: [one("x", 0), one("y", 1)],
  };
  const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

  it("集内每一条都有卡片先后：照卡片的先后，不照 position；集照后端给的先后", () => {
    const cardOrder = new Map([
      ["c", 0],
      ["a", 1],
      ["b", 2],
      ["y", 0],
      ["x", 1],
    ]);
    expect(ids(proposalsInCardOrder(sets, itemsBySet, cardOrder))).toEqual(["c", "a", "b", "y", "x"]);
  });

  it("一集里缺一条卡片先后：这一集整集退回 position，别的集照旧按卡片先后", () => {
    // 缺的是 a；认得的 c、b 两条照卡片先后是 c 在 b 前面——整集退回 position 就得是 a、b、c，只排认得的那几条会排出 c 在 b 前面。
    const cardOrder = new Map([
      ["c", 0],
      ["b", 1],
      ["y", 0],
      ["x", 1],
    ]);
    expect(ids(proposalsInCardOrder(sets, itemsBySet, cardOrder))).toEqual(["a", "b", "c", "y", "x"]);
  });

  it("一条卡片先后都没有：全按 position（老数据）", () => {
    expect(ids(proposalsInCardOrder(sets, itemsBySet, new Map()))).toEqual(["a", "b", "c", "x", "y"]);
  });
});

/* ==========================================================================
 * 对应正文那三类（`plan.node.ref.*`，作者 10-05：「要加上」）
 * ========================================================================== */


function refWork(refs = [REF_A, REF_B], overrides: Partial<WorkText> = {}): WorkText {
  const chapters: Record<string, ChapterNow> = {
    c1: chapterNow({ id: "c1", title: "入司", label: "第1章 入司" }),
    c2: chapterNow({ id: "c2", title: "名册", label: "第2章 名册" }),
    c3: chapterNow({ id: "c3", title: "青绫纸", label: "第3章 青绫纸" }),
  };
  return work({
    planNode: (id) =>
      id === "n1"
        ? { id: "n1", lineId: "l1", title: "沈砚入巡夜司", body: "", parentId: null, afterId: null, textRefs: refs, timePointId: null }
        : undefined,
    chapter: (id) => chapters[id],
    beat: (id) => (id === "b2" ? beatNow({ id: "b2", chapterId: "c2", title: "名册" }) : undefined),
    timePoint: (id) => (id === "t1" ? point({ id: "t1", title: "入司夜" }) : id === "t2" ? point({ id: "t2", title: "雨夜" }) : undefined),
    ...overrides,
  });
}

function addRefItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ra1",
    variantGroup: "g-ra1",
    kind: "plan.node.ref.add",
    target: { node_id: "n1" },
    payload: { id: "ref-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: "t2" },
    base: { exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_ids: ["ref-a", "ref-b"] },
    ...overrides,
  });
}

/** 把 ref-a（第1章整章）改成「第2章〈名册〉到第3章」，对应时间不变。 */
function updateRefItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ru1",
    variantGroup: "g-ru1",
    kind: "plan.node.ref.update",
    target: { node_id: "n1", ref_id: "ref-a" },
    payload: { from_chapter_id: "c2", from_beat_id: "b2", to_chapter_id: "c3", to_beat_id: null, time_point_id: null },
    base: {
      exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_id: "ref-a", position: 0,
      from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: null,
    },
    ...overrides,
  });
}

function removeRefItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "rr1",
    variantGroup: "g-rr1",
    kind: "plan.node.ref.remove",
    target: { node_id: "n1", ref_id: "ref-b" },
    payload: {},
    base: {
      exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_id: "ref-b", position: 1,
      from_chapter_id: "c2", from_beat_id: "b2", to_chapter_id: "c3", to_beat_id: null, time_point_id: "t1",
    },
    ...overrides,
  });
}

describe("对应正文那三类 · 卡上那一句", () => {
  it("加：只摆新的那一段（绿的，没有「（无）→」）和它的对应时间，采纳交出 planNodeRefAdd，id 是提议铸好的", () => {
    const verdict = assess(addRefItem(), refWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应当 ready");
    expect(verdict.detail.before).toEqual({});
    expect(verdict.detail.after).toEqual({
      span: { label: "对应正文", value: "第3章 青绫纸" },
      timePointId: { label: "对应时间", value: "雨夜" },
    });
    expect(verdict.apply).toEqual({
      to: "planNodeRefAdd",
      nodeId: "n1",
      refId: "ref-new",
      span: { from: { chapterId: "c3", beatId: null }, to: { chapterId: "c3", beatId: null } },
      timePointId: "t2",
    });
  });

  it("加：节点不在了、起止落不下（章删了、节拍不是那一章的）、对应时间删了 → 目标已经找不到", () => {
    expect(assess(addRefItem(), refWork([], { planNode: () => undefined })).outcome).toBe("missing");
    const chapterGone = refWork(undefined, { chapter: (id) => (id === "c3" ? undefined : chapterNow({ id, title: id })) });
    expect(assess(addRefItem(), chapterGone).outcome).toBe("missing");
    const beatElsewhere = addRefItem({ payload: { id: "ref-new", from_chapter_id: "c3", from_beat_id: "b2", to_chapter_id: "c3", to_beat_id: null, time_point_id: null } });
    expect(assess(beatElsewhere, refWork()).outcome).toBe("missing");
    expect(assess(addRefItem(), refWork(undefined, { timePoint: () => undefined })).outcome).toBe("missing");
  });

  it("改：「旧 → 新」只摆真的变了的那一行；前一侧是那一段**现在**的样子，后一侧是提议的", () => {
    const verdict = assess(updateRefItem(), refWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应当 ready");
    expect(verdict.detail.before).toEqual({ span: { label: "对应正文", value: "第1章 入司" } });
    expect(verdict.detail.after).toEqual({ span: { label: "对应正文", value: "第2章 名册 · 名册 – 第3章 青绫纸" } });
    expect(verdict.apply).toMatchObject({ to: "planNodeRefUpdate", nodeId: "n1", refId: "ref-a" });
  });

  it("改：只换对应时间，就只有对应时间那一行", () => {
    const onlyTime = updateRefItem({
      payload: { from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: "t2" },
    });
    const verdict = assess(onlyTime, refWork());
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应当 ready");
    expect(verdict.detail.before).toEqual({ timePointId: { label: "对应时间", value: null } });
    expect(verdict.detail.after).toEqual({ timePointId: { label: "对应时间", value: "雨夜" } });
  });

  it("改：那一段提议之后被作者动过 → 「已经变过 · 对应正文」，照给采纳；那一段不在了 → 找不到", () => {
    const moved = refWork([{ ...REF_A, to: { chapterId: "c2", beatId: null } }, REF_B]);
    const verdict = assess(updateRefItem(), moved);
    expect(verdict.outcome).toBe("drifted");
    if (verdict.outcome !== "drifted") throw new Error("应当 drifted");
    expect(verdict.changedField).toBe("对应正文");
    expect(verdict.apply).not.toBeNull();
    expect(assess(updateRefItem(), refWork([REF_B])).outcome).toBe("missing");
  });

  it("删：一行「~~那一段~~ → 删除」，采纳交出 planNodeRefRemove；那一段不在了 → 找不到", () => {
    const verdict = assess(removeRefItem(), refWork());
    expect(verdict.outcome).toBe("ready");
    if (verdict.outcome !== "ready" || verdict.detail.of !== "structural") throw new Error("应当 ready");
    expect(verdict.detail.before).toEqual({ span: { label: "对应正文", value: "第2章 名册 · 名册 – 第3章 青绫纸" } });
    expect(verdict.detail.after).toEqual({ span: { label: "对应正文", value: "删除" } });
    expect(verdict.apply).toEqual({ to: "planNodeRefRemove", nodeId: "n1", refId: "ref-b" });
    expect(assess(removeRefItem(), refWork([REF_A])).outcome).toBe("missing");
  });

  it("卡头：类名「对应正文新增 / 修改 / 删除」，标题名是那个节点；badge 是「对应正文」，不借「计划节点」", () => {
    for (const [one, act, name] of [
      [addRefItem(), "add", "对应正文新增"],
      [updateRefItem(), "edit", "对应正文修改"],
      [removeRefItem(), "remove", "对应正文删除"],
    ] as const) {
      expect(cardTitle(one, refWork())).toBe(`${name}：沈砚入巡夜司`);
      expect(kindBadges(one.kind)).toEqual({ family: "ref", act });
    }
    expect(FAMILY_WORD.ref).toBe("对应正文");
    // 节点删了：标题用提议那一刻的名字（`base.title`），不摆 id。
    expect(cardTitle(removeRefItem(), refWork([], { planNode: () => undefined }))).toBe("对应正文删除：沈砚入巡夜司");
  });
});

/* ==========================================================================
 * AI 提议调整故事线大纲（作者 10-07，spec-plan-node-proposals）
 * ========================================================================== */

describe("挪计划节点 · 新形状（跨层 / 跨线）", () => {
  it("同层、跨层、跨线各一条：ready，采纳那一手三格照 payload（线也带上）", () => {
    // 同层：还在 l1 顶层，排到 n1 后面。
    const same = assess(planSpotItem({ line_id: "l1", parent_id: null, after_id: "n1" }), treeWork());
    expect(same).toMatchObject({ outcome: "ready", apply: { to: "planNodeMove", id: "n4", lineId: "l1", parentId: null, afterId: "n1" } });
    // 跨层（缩进）：挂到 n2 底下当第一个。
    const deeper = assess(planSpotItem({ line_id: "l1", parent_id: "n2", after_id: null }), treeWork());
    expect(deeper).toMatchObject({ outcome: "ready", apply: { to: "planNodeMove", id: "n4", lineId: "l1", parentId: "n2", afterId: null } });
    /*
      跨线：l2 顶层、n9 后面。**证伪**（单子变异「跨线挪动判成 ready 但采纳时没带 lineId」）：判定这一半要红在这一句——`apply` 里的线
      必须是 payload 那一条，不是它现在那一条；接线那一半红在 `change-apply.test.tsx`（发出去的请求体）。
    */
    const across = assess(planSpotItem(), treeWork());
    expect(across).toMatchObject({ outcome: "ready", apply: { to: "planNodeMove", id: "n4", lineId: "l2", parentId: null, afterId: "n9" } });
  });

  it("卡上只摆真的变了的那几行：跨线写「所属脉络」，跨层写「上级」，前一个兄弟写「排在谁后面」；id 都翻成名字", () => {
    const across = structuralDetail(assess(planSpotItem(), treeWork()));
    expect(across.before).toEqual({
      line_id: { label: "所属脉络", value: "主线" },
      after_id: { label: "排在谁后面", value: "青绫私信" },
    });
    expect(across.after).toEqual({
      line_id: { label: "所属脉络", value: "北衙旧案" },
      after_id: { label: "排在谁后面", value: "北衙抄档旧事" },
    });
    const deeper = structuralDetail(assess(planSpotItem({ line_id: "l1", parent_id: "n2", after_id: null }), treeWork()));
    expect(Object.keys(deeper.after)).toEqual(["parent_id", "after_id"]);
    expect(deeper.after.parent_id).toEqual({ label: "上级", value: "青绫私信" });
  });

  it("「已变」：节点现在不在 base 记的那一处（线、上级、前一个兄弟任一不同）→ drifted，说是哪一格，照给采纳", () => {
    const others = NODES.filter((one) => one.id !== "n4");
    const moved = (n4: PlanNodeNow) => treeWork({ planNode: planTree([...others, n4]) });
    const cases: [PlanNodeNow, string][] = [
      [planNodeAt({ id: "n4", title: "当众揭穿", lineId: "l2", afterId: "n9" }), "所属脉络"],
      [planNodeAt({ id: "n4", title: "当众揭穿", parentId: "n1", afterId: "n3" }), "上级"],
      [planNodeAt({ id: "n4", title: "当众揭穿", afterId: "n1" }), "排在谁后面"],
    ];
    for (const [n4, field] of cases) {
      // 目标换成 l1 顶层最前：三种挪法都落得下，看的只是「已变」那一句。
      const verdict = assess(planSpotItem({ line_id: "l1", parent_id: null, after_id: null }), moved(n4));
      expect([field, verdict]).toMatchObject([field, { outcome: "drifted", changedField: field, apply: { to: "planNodeMove", lineId: "l1" } }]);
    }
  });

  it("「落点没了」：目标线、目标上级、after 那个兄弟现在不在了（或不在那一组、上级不在那条线上、排在它自己后面）→ missing", () => {
    for (const spot of [
      { line_id: "l9", parent_id: null, after_id: null },
      { line_id: "l1", parent_id: "n404", after_id: null },
      { line_id: "l1", parent_id: null, after_id: "n404" },
      { line_id: "l1", parent_id: null, after_id: "n3" },
      { line_id: "l1", parent_id: "n9", after_id: null },
      { line_id: "l1", parent_id: null, after_id: "n4" },
    ]) {
      expect([spot, assess(planSpotItem(spot), treeWork()).outcome]).toEqual([spot, "missing"]);
    }
  });

  it("挪进自己的子树（提议之后作者把那个上级挪进了它底下）：不给采纳，卡上说这一句", () => {
    // n1 底下挂着 n3。把 n1 挪到 n3 底下 / n1 自己底下，都是进自己的子树。
    for (const parent of ["n3", "n1"]) {
      const verdict = assess(
        planSpotItem({ line_id: "l1", parent_id: parent, after_id: null }, { target: { id: "n1" }, base: { exists: true, line_id: "l1", parent_id: null, after_id: null } }),
        treeWork(),
      );
      expect([parent, verdict]).toMatchObject([parent, { outcome: "drifted", apply: null, why: PLAN_MOVE_INTO_OWN_SUBTREE }]);
    }
  });

  it("新形状缺一格、线写坏了：形状不对，不许退回老形状去读", () => {
    for (const payload of [
      { line_id: "", parent_id: null, after_id: null },
      { line_id: 3, parent_id: null, after_id: null },
      { line_id: "l1", after_id: null },
      { line_id: "l1", parent_id: null },
      { line_id: "l1", parent_id: 7, after_id: null },
    ]) {
      expect([payload, assess(planMoveItem({ payload }), treeWork()).outcome]).toEqual([payload, "unrecognised"]);
    }
  });

  it("合并视图那一层：新形状三格一起盖上去，老形状照旧只盖 after_id", () => {
    expect(mergeChange("plan.node.move", { id: "n4" }, { line_id: "l2", parent_id: null, after_id: "n9" }, { title: "当众揭穿", line_id: "l1", parent_id: null, after_id: "n2" })).toEqual({
      merged: { title: "当众揭穿", line_id: "l2", parent_id: null, after_id: "n9" },
    });
    expect(mergeChange("plan.node.move", { id: "n4" }, { after_id: "n1" }, { title: "当众揭穿", line_id: "l1", parent_id: null, after_id: "n2" })).toEqual({
      merged: { title: "当众揭穿", line_id: "l1", parent_id: null, after_id: "n1" },
    });
  });
});

describe("挪计划节点 · 老提议照迁移读（payload 只有 after_id）", () => {
  /**
   * 证伪（单子变异「老 plan.node.move 提议当新形状读」）：老形状说的是「同一条线、同一个上级底下换先后」。当成新形状读，缺的 `line_id` /
   * `parent_id` 要么判成形状不对、要么读成 `null`（顶层）——挂在 `n1` 底下的 `n3` 会被挪到顶层。
   */
  it("挂在别人底下的那一个：落点那一层是它现在那一层，采纳那一手带上它现在的线和上级；base 没有 line_id 不算「已变」", () => {
    const verdict = assess(
      planMoveItem({ target: { id: "n3" }, payload: { after_id: null }, base: { exists: true, parent_id: "n1", after_id: null } }),
      treeWork(),
    );
    expect(verdict).toMatchObject({ outcome: "ready", apply: { to: "planNodeMove", id: "n3", lineId: "l1", parentId: "n1", afterId: null } });
  });

  it("老提议照旧比 parent_id / after_id：作者挪过就是「已变」", () => {
    const moved = treeWork({
      planNode: planTree([...NODES.filter((one) => one.id !== "n4"), planNodeAt({ id: "n4", title: "当众揭穿", afterId: "n1" })]),
    });
    expect(assess(planMoveItem({ payload: { after_id: null } }), moved)).toMatchObject({ outcome: "drifted", changedField: "排在谁后面" });
  });
});

describe("改计划节点的标题 / 时间（plan.node.fields，第 45 类）", () => {
  const withTime = (timePointId: string | null, title = "青绫私信") =>
    treeWork({
      planNode: planTree([...NODES.filter((one) => one.id !== "n2"), planNodeAt({ id: "n2", title, afterId: "n1", timePointId })]),
    });

  it("注册在这一族：类名「计划节点修改」，badge 计划节点 · 修改；不进合并视图，没有「改一改」", () => {
    expect(changeKinds().find((one) => one.kind === "plan.node.fields")?.shape).toBe("record");
    expect(kindBadges("plan.node.fields")).toEqual({ family: "plan", act: "edit" });
    expect(cardTitle(planFieldsItem(), treeWork())).toBe("计划节点修改：青绫私信 → 青绫密信");
    expect(proposedText("plan.node.fields", { title: "x" })).toBeNull();
  });

  it("改标题：ready，卡上一行「标题：旧 → 新」，采纳那一手只带那一格", () => {
    const verdict = assess(planFieldsItem(), treeWork());
    expect(verdict).toMatchObject({ outcome: "ready", apply: { to: "planNodeFields", id: "n2", patch: { title: "青绫密信" } } });
    expect(structuralDetail(verdict)).toEqual({
      of: "structural",
      before: { title: { label: "标题", value: "青绫私信" } },
      after: { title: { label: "标题", value: "青绫密信" } },
    });
  });

  it("改时间 / 清时间：卡上一行「时间：…」，时间点 id 翻成名字；清掉那一侧是空", () => {
    const set = assess(planFieldsItem({ payload: { timePointId: "t2" } }), treeWork());
    expect(set).toMatchObject({ outcome: "ready", apply: { to: "planNodeFields", id: "n2", patch: { timePointId: "t2" } } });
    expect(structuralDetail(set)).toEqual({
      of: "structural",
      before: { timePointId: { label: "时间", value: null } },
      after: { timePointId: { label: "时间", value: "第二天" } },
    });
    const cleared = assess(
      planFieldsItem({ payload: { timePointId: null }, base: { exists: true, title: "青绫私信", timePointId: "t1" } }),
      withTime("t1"),
    );
    expect(cleared).toMatchObject({ outcome: "ready", apply: { to: "planNodeFields", id: "n2", patch: { timePointId: null } } });
    expect(structuralDetail(cleared)).toEqual({
      of: "structural",
      before: { timePointId: { label: "时间", value: "那一夜" } },
      after: { timePointId: { label: "时间", value: null } },
    });
  });

  it("只比要改的那一格：作者改过时间不妨碍改标题；改过标题就是「已变 · 标题」，照给采纳", () => {
    expect(assess(planFieldsItem(), withTime("t1")).outcome).toBe("ready");
    expect(assess(planFieldsItem(), withTime(null, "作者改过的名字"))).toMatchObject({
      outcome: "drifted",
      changedField: "标题",
      apply: { to: "planNodeFields" },
    });
    expect(
      assess(planFieldsItem({ payload: { timePointId: "t2" } }), withTime("t1")),
    ).toMatchObject({ outcome: "drifted", changedField: "时间" });
    expect(assess(planFieldsItem({ payload: { timePointId: "t2" } }), withTime(null, "作者改过的名字")).outcome).toBe("ready");
  });

  it("节点不在了、要改成的那个时间点不在了：missing（只摆要改成什么）", () => {
    expect(assess(planFieldsItem({ target: { id: "n404" } }), treeWork()).outcome).toBe("missing");
    expect(assess(planFieldsItem({ base: { exists: false, title: null, timePointId: null } }), treeWork()).outcome).toBe("missing");
    const gone = assess(planFieldsItem({ payload: { timePointId: "t404" } }), treeWork());
    expect(gone).toEqual({ outcome: "missing", detail: { of: "structural", after: { timePointId: { label: "时间", value: "t404" } } } });
  });

  it("形状不对：空 payload、多一格、标题只有空白、类型不对 → 我暂时不认识", () => {
    for (const payload of [{}, { title: "x", body: "y" }, { title: "   " }, { title: 3 }, { timePointId: 3 }]) {
      expect([payload, assess(planFieldsItem({ payload }), treeWork()).outcome]).toEqual([payload, "unrecognised"]);
    }
  });
});

describe("已采纳的卡照它自己记下的前后画（挪节点新形状 / 改计划节点的几格）", () => {
  it("挪节点：照记录的两个位置画「所属脉络 / 排在谁后面」，不照现在的作品重判（采纳之后它已经在新位置上）", () => {
    const adopted = planSpotItem(undefined, {
      status: "adopted",
      application: {
        kind: "planNodeMove",
        planNodeId: "n4",
        before: { lineId: "l1", parentId: null, afterId: "n2" },
        after: { lineId: "l2", parentId: null, afterId: "n9" },
      } as ChangeItemView["application"],
    });
    expect(settledShow(adopted, treeWork())).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { line_id: { label: "所属脉络", value: "主线" }, after_id: { label: "排在谁后面", value: "青绫私信" } },
        after: { line_id: { label: "所属脉络", value: "北衙旧案" }, after_id: { label: "排在谁后面", value: "北衙抄档旧事" } },
      },
    });
  });

  it("改计划节点的几格：照记录画「时间：旧 → 新」", () => {
    const adopted = planFieldsItem({
      status: "adopted",
      payload: { timePointId: "t2" },
      application: { kind: "planNodeFields", planNodeId: "n2", before: { timePointId: "t1" }, after: { timePointId: "t2" } } as ChangeItemView["application"],
    });
    expect(settledShow(adopted, treeWork())).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { timePointId: { label: "时间", value: "那一夜" } },
        after: { timePointId: { label: "时间", value: "第二天" } },
      },
    });
  });
});

describe("时间点的落点要放进分组（单子 fe-deferred-batch 第 4 条）", () => {
  /*
    只有分组能挂下级（后端 `timeline._validate_parent`）。~~`landingExists` 只问上级在不在~~：老清单里 `parent_id` 指到时间点的
    `time.point.add` 判成能应用，作者一点就 422。后端从 fe-tp-chain 起提议那一刻就拒，新的造不出来；这里守的是清单里已经有的那几行。
  */
  it("新增放进一个时间点底下：落点没了，说「放进的「那一夜」是时间点，不是分组」", () => {
    const verdict = assess(addItem({ target: { parent_id: "t1", after_id: null } }), timeWork());
    expect(verdict.outcome).toBe("missing");
    expect(verdict.outcome === "missing" ? verdict.why : null).toBe("放进的「那一夜」是时间点，不是分组");
  });

  it("挪进一个时间点底下：同上", () => {
    const verdict = assess(moveItem({ payload: { parent_id: "t2", after_id: null } }), timeWork());
    expect(verdict.outcome).toBe("missing");
    expect(verdict.outcome === "missing" ? verdict.why : null).toBe("放进的「第二天」是时间点，不是分组");
  });

  it("放进分组照常能应用；上级不在的照旧只说找不到、不带这一句", () => {
    expect(assess(addItem(), timeWork()).outcome).toBe("ready");
    const gone = assess(addItem({ target: { parent_id: "nope", after_id: null } }), timeWork());
    expect(gone.outcome).toBe("missing");
    expect(gone.outcome === "missing" ? gone.why : "（不是 missing）").toBeUndefined();
  });
});

/* ==========================================================================
 * 书里查不到、是这条对话里还没应用的那一条（单子 fe-pending-names，作者 10-15）
 * ========================================================================== */

describe("提议卡 · 指着这条对话里刚提、还没应用的那一条", () => {
  /** 后端铸的 ULID 样子的 id（`looksLikeId` 认得出）。 */
  const NEW_CHAPTER = "01M4XG9MBKXHPRZTNFA493F710";
  const NEW_POINT = "01M4XG9MBKXHPRZTNFA493F711";
  const GONE = "01M4XG9MBKXHPRZTNFA493F799";
  /** 同一轮先提的那两条：一章新章、一个新时间点，都还待处理。 */
  const earlier = [
    item({
      id: "ca0",
      variantGroup: "g-ca0",
      kind: "chapter.add",
      target: { volumeId: "v2", afterId: "c7" },
      payload: { chapterId: NEW_CHAPTER, volumeId: "v2", afterId: "c7", title: "夜市", text: "", outline: "" },
      base: {},
    }),
    item({
      id: "tp0",
      variantGroup: "g-tp0",
      kind: "time.point.add",
      target: { parent_id: "p1", after_id: "t3" },
      payload: { id: NEW_POINT, title: "三更", description: null },
      base: {},
    }),
  ];
  const afterNewChapter = addChapterItem({
    target: { volumeId: "v2", afterId: NEW_CHAPTER },
    payload: { chapterId: "c9", volumeId: "v2", afterId: NEW_CHAPTER, title: "过渡", text: "", outline: "" },
  });
  const shownAfter = (verdict: ReturnType<typeof assess>, key: string) => {
    if (verdict.outcome !== "missing" && verdict.outcome !== "ready" && verdict.outcome !== "drifted") throw new Error(verdict.outcome);
    if (verdict.detail.of !== "structural") throw new Error(verdict.detail.of);
    return verdict.detail.after[key]?.value;
  };

  it("稿子那一族：「排在谁后面」是同一轮刚提的新章——写它的标题（还没应用），不印编号、不说「书里没有」", () => {
    const verdict = assess(afterNewChapter, withPendingNames(chapterAddWork(), [...earlier, afterNewChapter]));
    expect(shownAfter(verdict, "afterId")).toBe("夜市（还没应用）");
    expect(JSON.stringify(verdict)).not.toContain(NEW_CHAPTER);
  });

  it("那一章已经应用（书里有）：写书里的名字；拒绝了、或者根本不是这条对话里的：「书里没有的一章」，~~原样摆编号~~", () => {
    const inBook = chapterAddWork({
      chapter: (id) => (id === NEW_CHAPTER ? chapterNow({ id: NEW_CHAPTER, title: "夜市（书里）", volumeId: "v2" }) : undefined),
    });
    expect(shownAfter(assess(afterNewChapter, withPendingNames(inBook, earlier)), "afterId")).toBe("夜市（书里）");
    const rejected = earlier.map((one) => ({ ...one, status: "rejected" as const }));
    expect(shownAfter(assess(afterNewChapter, withPendingNames(chapterAddWork(), rejected)), "afterId")).toBe("书里没有的一章");
    const elsewhere = addChapterItem({ target: { volumeId: "v2", afterId: GONE }, payload: { ...afterNewChapter.payload, afterId: GONE } });
    expect(shownAfter(assess(elsewhere, withPendingNames(chapterAddWork(), earlier)), "afterId")).toBe("书里没有的一章");
    // 不像编号的（样书里的短 id）照旧原样。
    const short = addChapterItem({ target: { volumeId: "v2", afterId: "c404" }, payload: { ...afterNewChapter.payload, afterId: "c404" } });
    expect(shownAfter(assess(short, chapterAddWork()), "afterId")).toBe("c404");
  });

  it("新建分类（D，名字在 name 那一格）：乙排在同一轮刚提的甲后面——写「甲（还没应用）」，不说「书里没有的一个分类」（CONTROL 10-15）", () => {
    const CATEGORY_A = "01M4XG9MBKXHPRZTNFA493F713";
    const category = (id: string, itemId: string, name: string, afterId: string | null) =>
      item({
        id: itemId,
        variantGroup: `g-${itemId}`,
        kind: "card_category.add",
        target: { card_kind: "concept", after_id: afterId },
        payload: { id, name, description: "", template: "", fields: [] },
        base: { siblings: [] },
      });
    const first = category(CATEGORY_A, "cc0", "甲", null);
    const second = category("01M4XG9MBKXHPRZTNFA493F714", "cc1", "乙", CATEGORY_A);
    const verdict = assess(second, withPendingNames(chapterAddWork(), [first, second]));
    expect(shownAfter(verdict, "afterId")).toBe("甲（还没应用） 后面");
    expect(JSON.stringify(verdict)).not.toContain(CATEGORY_A);
    // 甲不在这条对话里（或者拒了）：照旧「书里没有的一个分类」。
    expect(shownAfter(assess(second, chapterAddWork()), "afterId")).toBe("书里没有的一个分类 后面");
  });

  it("结构族：新时间点排在同一轮刚提的新时间点后面，「找不到」那一档的卡面写它的标题", () => {
    const one = addItem({ target: { parent_id: "p1", after_id: NEW_POINT } });
    const verdict = assess(one, withPendingNames(timeWork(), [...earlier, one]));
    expect(verdict.outcome).toBe("missing");
    expect(shownAfter(verdict, "after_id")).toBe("三更（还没应用）");
    expect(shownAfter(assess(one, timeWork()), "after_id")).toBe("书里没有的一个时间点");
  });

  it("在场区间：登场那一刻是同一轮刚提的新时间点——写它的标题", () => {
    const one = item({
      kind: "card.existence",
      target: { kind: "concept", id: "k1" },
      payload: { exists_from: NEW_POINT },
      base: { kind: "concept", id: "k1", exists_from: null, exists_until: null },
    });
    expect(existenceEnds(one, withPendingNames(timeWork(), earlier), false)?.[0].after).toBe("三更（还没应用）");
    expect(existenceEnds(one, timeWork(), false)?.[0].after).toBe("书里没有的一个时间点");
  });

  it("这条对话里一条还待处理的新东西都没有：作品原样交回（身份不变）", () => {
    const book = chapterAddWork();
    expect(withPendingNames(book, [])).toBe(book);
    expect(withPendingNames(book, earlier.map((one) => ({ ...one, status: "adopted" as const })))).toBe(book);
  });
});
