import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applyAtOccurrence,
  assess,
  foldChanges,
  proposedText,
  transform,
  withProposedText,
  type WorkText,
} from "./changeList";
// 合同正文，不是 fixture：仓库根的 `contracts/` 下那一份，后端读的是同一个文件。
// `?raw` 而非 JSON import——tsconfig 没开 resolveJsonModule，而 vite/client 已经把
// `*?raw` 声明成 string，不必为了读一份用例表去动编译配置（`model.test.ts` 同法）。
import transformRaw from "../../contracts/change-transform-cases.json?raw";

/**
 * 判定层的测试。这一层是纯函数，所以这里喂的全是字面量——不造 `Work`、不挂组件、
 * 不 mock fetch。判定错了要在这里红，不是在面板里绕一圈才红。
 */

/** 一条 `ChangeItemView`，只有被测的那几个字段值得写出来。 */
function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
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
  return { chapters: {}, nodeBodies: {}, cardTextAt: () => undefined, ...overrides };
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
      current: "第二段有锚点在这里，收尾。",
      proposed: "第二段有换成这一句，收尾。",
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
      // 并排 diff 要有两边；`apply` 还得在，§4.3 的「仍然应用」那条路要靠它。
      current: "第二段改写过了，锚点在这里，另换一个收尾。",
      proposed: "第二段改写过了，换成这一句，另换一个收尾。",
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

    expect(verdict).toEqual({ outcome: "missing", proposed: "换成这一句" });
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
      current: "原本的一章。",
      proposed: "原本的一章。追加这一句。",
      apply: { to: "chapter", chapterId: "c1", text: "原本的一章。追加这一句。" },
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
      current: "作者重写过的一章。",
      proposed: "作者重写过的一章。追加这一句。",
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
      current: "作者后来改过的正文。",
      proposed: "改后的正文。",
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
      current: "作者后来改过的描述。",
      proposed: "改后的描述。",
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
      current: "提议那一刻的描述。",
      proposed: "改后的描述。",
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
      current: "t3 那一刻的描述。",
      proposed: "改后的描述。",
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
      { itemId: "a1", before: "甲乙丙", after: "丁戊己" },
      { itemId: "a2", before: "丁戊己", after: "庚辛壬" },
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
    // 那三条路（仍然应用 / 放弃 / 让 agent 重出）要原样留在那一条上。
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
    const fold = foldChanges(
      [item({ id: "x1", kind: "time.point.rename", target: { time_id: "t1" }, payload: { title: "初雪那夜" } })],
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
      current: "原来的描述。",
      proposed: "改后的描述。",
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
      current: "原来的正文。",
      proposed: "新正文。",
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
    // 判据 R3。`time.point.rename` 是波 C 要加的五种之一，现在还不在表里。查不到时
    // **三个入口都得把这件事说出口**，一个都不许 throw：一条认不出的条目让整块面板
    // 白屏，作者连别的几条都看不见了。
    const stranger = item({
      id: "x1",
      kind: "time.point.rename",
      target: { time_id: "t1" },
      payload: { title: "初雪那夜" },
      base: { exists: true, id: "t1", title: "那一夜" },
    });

    expect(assess(stranger, work({ chapters: { c1: CHAPTER } }))).toEqual({
      outcome: "unrecognised",
      kind: "time.point.rename",
    });
    expect(transform("time.point.rename", { time_id: "t1" }, { title: "初雪那夜" }, "那一夜")).toEqual(
      { skip: "unrecognised" },
    );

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
