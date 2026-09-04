import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applyAtOccurrence,
  assess,
  proposedText,
  withProposedText,
  type WorkText,
} from "./changeList";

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
  return { chapters: {}, nodeBodies: {}, cardDescriptions: {}, ...overrides };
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
      work({ cardDescriptions: { "concept:k1": "作者后来改过的描述。" } }),
    );

    expect(verdict).toEqual({
      outcome: "drifted",
      current: "作者后来改过的描述。",
      proposed: "改后的描述。",
      changedField: "描述",
      apply: { to: "card", cardKind: "concept", id: "k1", description: "改后的描述。" },
    });
  });

  it("refuses to guess when target.kind is neither concept nor relation", () => {
    // 后端 `proposal_base` 只判 `== "concept"`，其余一律当 relation。前端不跟着赌：
    // 赌错了就是把改动写到另一张表上去。
    const verdict = assess(
      item({
        kind: "card.description",
        target: { kind: "setting", id: "k1" },
        payload: { description: "改后的描述。" },
        base: { exists: true, kind: "setting", id: "k1", description: "旧的。" },
      }),
      work({ cardDescriptions: { "setting:k1": "旧的。" } }),
    );

    expect(verdict).toEqual({ outcome: "unrecognised", kind: "card.description" });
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
