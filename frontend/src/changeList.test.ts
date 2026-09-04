import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { assess, type WorkText } from "./changeList";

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
