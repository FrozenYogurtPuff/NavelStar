import { describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { manuscriptCharacterCount } from "./manuscript";
import {
  assembleContextList,
  buildCardEntry,
  buildContextList,
  buildNoteEntry,
  buildOutlineEntry,
  contextSections,
  noteSection,
  renderContextList,
  type ContextEntry,
  type ContextList,
} from "./contextList";
import { cardsBook } from "./cardTemplates.testkit";
import type { Chapter, Tensed, Volume, Work } from "./types";

const AT_C8 = { chapterId: "c8", beatId: null };
const AT_C3_B5 = { chapterId: "c3", beatId: "b5" };
const AT_C1 = { chapterId: "c1", beatId: null };

function sectionOf(list: ContextList, id: string) {
  return list.sections.find((section) => section.id === id)!;
}

function idsOf(list: ContextList, id: string): string[] {
  return sectionOf(list, id).entries.map((entry) => entry.id);
}

/** Every entry in the list, in send order. */
function allEntries(list: ContextList): ContextEntry[] {
  return list.sections.flatMap((section) => section.entries);
}

/** 计划那一段里的卷纲 / 章纲两行，按它们送出去的顺序。 */
function outlineRows(list: ContextList): ContextEntry[] {
  return sectionOf(list, "plan").entries.filter(
    (entry) => entry.detail.kind === "outline",
  );
}

const volumeOutline = (id: string) =>
  work.volumes.find((volume) => volume.id === id)!.outline;
const chapterOutline = (id: string) =>
  work.chapters.find((chapter) => chapter.id === id)!.outline;
/**
 * 纲目的字数，用和产品代码一样的那把尺（`/\s/g`，不算空白）。
 *
 * 今天这几份纲目里一个空白都没有，所以这个值和 `.length` 一模一样——原来这里写的
 * 就是 `.length`。换成同一把尺不是为了改数，是为了以后有人往纲目里敲一个换行时，
 * 期望值跟着 `contextList.ts` 一起动，而不是留一条恰好还对着的巧合。
 */
const outlineWords = (text: string) =>
  manuscriptCharacterCount(text, 0, text.length);

/** 送出去的正文里，一个小标题底下到下一个小标题之前的那一段。 */
function blockOf(sent: string, heading: string): string {
  const at = sent.indexOf(heading);
  expect(at).toBeGreaterThanOrEqual(0);
  const rest = sent.slice(at + heading.length);
  const next = rest.search(/\n【/);
  return heading + (next === -1 ? rest : rest.slice(0, next));
}

/** 写作简报那四块的 id（`writingBrief.ts` 造的那几段）。 */
/** 写作简报那几块。~~四块~~ **三块**：文风样例 2026-09-19 作者整块取消了。 */
// ~~"recap"~~：前情提要那一格 2026-09-23 从面板上撤了（作者），送出顺序表里也没有它了。
const BRIEF_SECTION_IDS: readonly string[] = ["passage", "beats", "cast"];

/** 表里有、`buildContextList` 不造的那几段：简报那几块，外加「笔记」那一段（09-30，`assembleContextList` 合进来）。 */
const NOT_BUILT_HERE: readonly string[] = [...BRIEF_SECTION_IDS, "note"];

describe("buildContextList · 六个区", () => {
  it("gives the six sections in the order they are sent", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    expect(list.sections.map((section) => section.id)).toEqual([
      "rule",
      "selection",
      "plan",
      "text",
      "setting",
      "material",
    ]);
    /*
      ~~逐条等于 `contextSections`~~ —— T5 之后那张表管的是**十区**（写作简报那四块由
      `writingBrief.ts` 造，理由见那个文件的头）。这一条问的仍然是同一件事：**这六区的
      次序就是表里给它们排的次序**，所以拿表过滤掉简报那几个 id 再比。09-30 起表里又多了
      「笔记」那一段（同样不在这里造），一并过滤掉（`NOT_BUILT_HERE`）。

      为什么不干脆写死六个标题：写死就和表分了家，哪天有人在表里把「计划」挪到「关联
      正文」后面，送出顺序变了而这一条还是绿的。
    */
    const builtIn = contextSections.filter(
      (section) => !NOT_BUILT_HERE.includes(section.id),
    );
    expect(list.sections.map((section) => section.title)).toEqual(
      builtIn.map((section) => section.title),
    );
  });

  it("关联正文按段算：前面那几章只带结尾几段，不再整章进整章出", () => {
    /*
      T5。整章进整章出的毛病是「全有或全无」：前一章长过预算，作者一段上文都拿不到。
      **变异点（派工第 2 刀）**：把 `tailParagraphs` 那一支拆掉、改回整章——这一条红。
    */
    const whole = buildContextList(work, { at: AT_C8 }, null, { wordBudget: 300 });
    const tails = buildContextList(work, { at: AT_C8 }, null, {
      wordBudget: 300,
      tailParagraphs: 3,
    });
    const textOf = (list: ContextList, chapterId: string) =>
      sectionOf(list, "text").entries.find((entry) => entry.id === `text:${chapterId}`);

    const wholeC3 = textOf(whole, "c3");
    const tailC3 = textOf(tails, "c3");
    expect(wholeC3?.badge).toBe("291 字");
    expect(tailC3?.badge).toBe("结尾 3 段 · 121 字");
    // 真的只发结尾那几段：整章的开头不在里面了。
    const c3 = work.chapters.find((item) => item.id === "c3")!;
    expect(wholeC3?.detail.kind === "chapter" && wholeC3.detail.text).toBe(c3.text);
    expect(tailC3?.detail.kind === "chapter" && tailC3.detail.text.startsWith("雨落到第三更")).toBe(
      false,
    );
    expect(tailC3?.detail.kind === "chapter" && c3.text.endsWith(tailC3.detail.text)).toBe(true);
  });

  it("前一章的结尾是保底的：它自己超了预算也带上", () => {
    /*
      **变异点（派工第 3 刀）**：把那句保底拆掉——前一章第一个超预算，被列出来却不勾，
      这一条红。接着往下写最要紧的就是上一章怎么收的，把它挤掉之后剩下几章反而没有落点。
    */
    const tiny = buildContextList(work, { at: AT_C8 }, null, {
      wordBudget: 1,
      tailParagraphs: 3,
    });
    const first = sectionOf(tiny, "text").entries.find((entry) => entry.id === "text:c3");
    expect(first?.included).toBe(true);
    expect(first?.reason).toBe("前一章的结尾，超预算也带上");
    // 再往前那一章没有这份保底：预算已经花光了。
    expect(
      sectionOf(tiny, "text").entries.find((entry) => entry.id === "text:c2")?.included,
    ).toBe(false);
  });

  it("写作简报那三块不由这个函数造——黄金合同钉的是这六区", () => {
    /*
      `contracts/context-list-golden.json` 用 `toEqual` 整份钉着这个函数的返回值。那几块
      要是哪天被顺手挪进来，那 12 条会一起红，而这一条先说清楚是怎么回事。

      反过来也钉一句：那张表里**确实有**这几块（它是送出顺序表，它们得在里面排队），
      所以「表里有、这个函数不造」两件事都要成立。
    */
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    expect(
      list.sections.filter((section) => BRIEF_SECTION_IDS.includes(section.id)),
    ).toEqual([]);
    expect(contextSections.filter((section) => BRIEF_SECTION_IDS.includes(section.id))).toHaveLength(
      BRIEF_SECTION_IDS.length,
    );
  });

  it("names 此刻 and the position it was built for", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    expect(list.now).toEqual({ id: "t5", title: "结案前夜" });
    expect(list.focus).toEqual(AT_C8);
  });

  it("gives every entry a stable id, which is what overrides hang on", () => {
    const once = allEntries(buildContextList(work, { at: AT_C3_B5 }, "t3"));
    const again = allEntries(buildContextList(work, { at: AT_C3_B5 }, "t3"));
    const ids = once.map((entry) => entry.id);
    expect(ids).toEqual(again.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.length > 0)).toBe(true);
  });
});

describe("② 计划", () => {
  it("sends the current plan node and its whole ancestor chain, root first", () => {
    // Dropping n8's span over 第三章–第四章 leaves 第四章 to resolve through the
    // inherited tier, which lands on n4 — a node with a parent.
    const chained: Work = {
      ...work,
      nodes: work.nodes.map((node) =>
        node.id === "n8"
          ? {
              ...node,
              textRefs: node.textRefs.filter((ref) => ref.id !== "ref-n8-3"),
            }
          : node,
      ),
    };
    const list = buildContextList(chained, { at: { chapterId: "c4", beatId: null } }, "t4");
    expect(idsOf(list, "plan").slice(0, 2)).toEqual(["plan:n3", "plan:n4"]);
    expect(sectionOf(list, "plan").entries[1].reason).toBe("当前计划节点");
    expect(sectionOf(list, "plan").entries[0].reason).toBe("上级安排");
  });

  it("sends titles and descriptions, never the manuscript behind textRefs", () => {
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3");
    const plan = sectionOf(list, "plan").entries.filter(
      (entry) => entry.detail.kind === "plan",
    );
    expect(plan).toHaveLength(1);
    expect(plan[0].detail).toMatchObject({
      kind: "plan",
      nodeId: "n5",
      body: "三年前他不该摸到那批青绫纸。",
    });
    // 别处的正文属于③，那里有字数与开关。
    expect(
      sectionOf(list, "plan").entries.some((entry) => entry.detail.kind === "chapter"),
    ).toBe(false);
  });

  it("gives 卷纲 and 章纲 a row each, and the id carries which 卷 / 章 it is", () => {
    const list = buildContextList(work, { at: AT_C1 }, "t1");
    const outline = outlineRows(list);
    // 不是固定的 `plan:outline:chapter`：「＋ 添加大纲」要能加**别的**卷、别的章的
    // 纲目，而手动加入整个是靠 id 认目标的，固定 id 会让第二条把第一条顶掉。
    expect(outline.map((entry) => entry.id)).toEqual([
      "plan:outline:volume:v1",
      "plan:outline:chapter:c1",
    ]);
    expect(outline.map((entry) => entry.detail)).toEqual([
      { kind: "outline", scope: "volume", volumeId: "v1", body: volumeOutline("v1") },
      { kind: "outline", scope: "chapter", chapterId: "c1", body: chapterOutline("c1") },
    ]);
  });

  it("keeps an unwritten 纲目 visible but unavailable", () => {
    // 卷二与第八章都还没写纲目。清单仍显示「还没写」，但不能勾选发送空正文。
    const empty = outlineRows(buildContextList(work, { at: AT_C8 }, "t5"));
    expect(
      empty.map((entry) => [entry.id, entry.badge, entry.included, entry.available]),
    ).toEqual([
      ["plan:outline:volume:v2", "还没写", false, false],
      ["plan:outline:chapter:c8", "还没写", false, false],
    ]);

    const written = outlineRows(buildContextList(work, { at: AT_C1 }, "t1"));
    expect(
      written.map((entry) => [entry.badge, entry.included, entry.available]),
    ).toEqual([
      [`${outlineWords(volumeOutline("v1"))} 字`, true, true],
      [`${outlineWords(chapterOutline("c1"))} 字`, true, true],
    ]);

    const manuallyExcluded = buildOutlineEntry(work, "chapter", "c1", { included: false });
    expect(manuallyExcluded).toMatchObject({ included: false, available: true });
  });

  /**
   * 08-21 的验收：纲目必须以「安排」的身份到模型手上，不是「已发生的正文」。
   *
   * 落在「这一段的安排」那一段、标题写着卷纲 / 章纲，就是那个标记；这条钉的是它
   * **没有**同时漏进「正文」那一段——一旦漏了，模型会把作者的安排当成已经写完的字
   * 接着往下写。
   */
  it("sends 纲目 as 安排, never inside 【正文】", () => {
    const list = buildContextList(work, { at: AT_C1 }, "t1");
    const sent = renderContextList(list);
    const body = chapterOutline("c1");
    // 空的纲目根本不发，那样这条测试是白绿的。
    expect(body).not.toBe("");

    const plan = blockOf(sent, "【这一段的安排");
    const text = blockOf(sent, "【正文】");
    expect(plan).toContain(`c1 · 章纲 · 第1章 入司 —— ${body}`);
    expect(plan).toContain(`v1 · 卷纲 · 卷一 · 青绫 —— ${volumeOutline("v1")}`);
    expect(text).not.toContain(body);
    expect(text).not.toContain(volumeOutline("v1"));
  });
});

describe("③ 关联正文", () => {
  it("前一章的结尾改过之后，送出去的是改过的那一版（按章缓存的结尾不许拿旧的顶上）", () => {
    /*
      `tailOf` 按章记住上一次切的结尾（218a9ac 起，省得每打一个章纲字就重切一遍）。**那份缓存
      要认的是正文本身**：作者在第 3 章写着（第 2 章的结尾已经切过、记住了），回第 2 章把结尾
      改了，再回第 3 章——送给 AI 的上下文里第 2 章的结尾必须是改过的。

      变异点：`tailOf` 里去掉 `held.text === chapter.text` 那一格（只认章 id 和段数）——这一条红。
      上一单的字数判据守的是「没变就别重数」，这一条守的是反方向「变了就得重切」。
    */
    const at = { chapterId: "c3", beatId: null };
    const before = buildContextList(work, { at }, null, { tailParagraphs: 3 });
    const c2Before = sectionOf(before, "text").entries.find((entry) => entry.id === "text:c2");
    expect(c2Before?.detail.kind === "chapter" && c2Before.detail.text).toBe("名册上第三十七行被墨点过。");

    const edited: typeof work = {
      ...work,
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c2"
          ? { ...chapter, text: `${chapter.text}\n\n墨点底下还压着一个名字，是改过的结尾。` }
          : chapter,
      ),
    };
    const after = buildContextList(edited, { at }, null, { tailParagraphs: 3 });
    const c2After = sectionOf(after, "text").entries.find((entry) => entry.id === "text:c2");
    expect(c2After?.detail.kind === "chapter" && c2After.detail.text).toContain("是改过的结尾");
    expect(renderContextList(after)).toContain("墨点底下还压着一个名字，是改过的结尾。");
  });

  it("always sends the current chapter, with its word count", () => {
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3");
    const first = sectionOf(list, "text").entries[0];
    expect(first.id).toBe("text:c3");
    expect(first.included).toBe(true);
    expect(first.badge).toBe("291 字");
    expect(first.detail).toMatchObject({ kind: "chapter", current: true, words: 291 });
  });

  it("marks which 节拍 the selection fell in", () => {
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3");
    expect(sectionOf(list, "text").entries[0].detail).toMatchObject({
      beatTitle: "未拆的信",
    });
    expect(renderContextList(list)).toContain(
      "第3章 青绫纸（当前章，选区在 b5「未拆的信」）",
    );
  });

  it("uses the narrative number and 未命名 for an empty chapter title", () => {
    const nameless: Work = {
      ...work,
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c3" ? { ...chapter, title: "" } : chapter,
      ),
    };
    const entry = sectionOf(
      buildContextList(nameless, { at: AT_C3_B5 }, "t3"),
      "text",
    ).entries[0];

    expect(entry.title).toBe("第3章 未命名（当前章）");
    expect(entry.sendTitle).toBe("第3章 未命名");
  });

  it("fills backwards a chapter at a time and stops at the budget", () => {
    // 第三章 291 字进得来，第二章会把它推到 304，超了。
    //
    // ~~第三章 303 字 fits under 310; 第二章 would take it to 316, which does not.~~
    // 2026-09-10 前后端把字数口径统一到「不数空白」（`/\s/g`，对上
    // `backend/text_metrics.py` 的 `manuscript_character_count`）之后，这三章从
    // 303 / 13 / 14 变成 291 / 13 / 14，累计从 303 / 316 / 330 变成 291 / 304 / 318。
    // **原来那个 310 是挑在 303 和 316 中间的，换尺之后它落到了 291 和 304 的外面**：
    // 291 + 13 = 304 ≤ 310，第二章会被悄悄收进来，底下「不入选 / 理由是超预算 /
    // 还剩 1 章」三条会一起翻面。所以预算跟着挪进 [291, 303]，取 300。
    // （实测：只改数字不改预算跑一次，这一条当场红在上面那句 `toEqual` 上——
    // `expected [ 'text:c3', 'text:c2', 'text:c1' ] to deeply equal
    // [ 'text:c3', 'text:c2' ]`；同一个 310 在「leaves out anything unticked」那条
    // 里也红了。）
    //
    // 预算写死在这里的原因照旧：一章的字数是从正文推出来的——后端算，从不存——而
    // 样书的正文比它代表的那本书短得多。
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3", {
      wordBudget: 300,
    });
    const text = sectionOf(list, "text");
    expect(text.entries.map((entry) => entry.id)).toEqual(["text:c3", "text:c2"]);
    expect(text.entries[1].included).toBe(false);
    expect(text.entries[1].reason).toBe("超出字数预算");
    expect(text.hint).toBe("约 291 字");
    expect(text.more).toBe(1);
  });

  it("takes more chapters when the budget is raised", () => {
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3", { wordBudget: 9000 });
    const text = sectionOf(list, "text");
    expect(text.entries.filter((entry) => entry.included).map((entry) => entry.id))
      .toEqual(["text:c3", "text:c2", "text:c1"]);
    expect(text.hint).toBe("约 318 字");
  });

  it("gives each chapter its own entry so one can be dropped alone", () => {
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3", { wordBudget: 9000 });
    sectionOf(list, "text").entries.forEach((entry) => {
      expect(entry.detail.kind).toBe("chapter");
      expect(entry.id.startsWith("text:")).toBe(true);
    });
  });
});

describe("④ 关联设定与关系", () => {
  it("brings out the cards that hold at 此刻, each at the version in force", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    const shen = sectionOf(list, "setting").entries.find(
      (entry) => entry.id === "card:k1",
    )!;
    expect(shen.badge).toBe("◷ 青绫抵司");
    expect(shen.detail).toMatchObject({
      kind: "card",
      standing: "active",
      versions: [{ asOf: "t3", order: "", name: "" }],
    });
  });

  it("never brings out a card that does not hold at 此刻", () => {
    // 程录事 and the 怀疑 relation both start at 青绫抵司.
    const list = buildContextList(work, { at: AT_C1 }, "t1", { cap: 20 });
    const ids = idsOf(list, "setting");
    expect(ids).not.toContain("card:k5");
    expect(ids).not.toContain("card:rel1");
    expect(ids).toContain("card:k1");
  });

  it("brings out a card that has a snapshot exactly at 此刻, whatever it scored", () => {
    const list = buildContextList(work, { at: AT_C1 }, "t3", { cap: 1 });
    const setting = sectionOf(list, "setting");
    expect(setting.entries).toHaveLength(3);
    expect(setting.entries.slice(1).map((entry) => entry.id).sort()).toEqual([
      "card:k3",
      "card:rel1",
    ]);
    setting.entries.slice(1).forEach((entry) => {
      expect(entry.reason).toBe("此刻正在改变");
    });
    expect(setting.more).toBe(4);
  });

  it("gives a card that is turning here the version before it as well", () => {
    // Only the new version leaves the model able to state the new fact but not
    // to write the *becoming* — which is the reason 此刻正在改变 is singled out.
    const list = buildContextList(work, { at: AT_C1 }, "t3", { cap: 1 });
    const relation = sectionOf(list, "setting").entries.find(
      (entry) => entry.id === "card:rel1",
    )!;
    expect(relation.detail).toMatchObject({
      kind: "card",
      moments: [null, "t3"],
      versions: [
        { order: "先前", name: "初始" },
        { order: "此刻", name: "青绫抵司" },
      ],
    });
  });

  it("caps the list and counts what is left over", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5", { cap: 2 });
    const setting = sectionOf(list, "setting");
    // Two by relevance, plus the 怀疑 relation, which turns at 结案前夜.
    expect(setting.entries).toHaveLength(3);
    expect(setting.more).toBe(4);
    expect(setting.hint).toBe("3 项");
  });

  it("carries relevance across a relation to the other end", () => {
    const focus = { at: AT_C1, selection: "沈砚" };
    const withRelation = buildContextList(work, focus, "t3", { cap: 3 });
    expect(idsOf(withRelation, "setting")).toContain("card:k5");

    const without: Work = {
      ...work,
      relations: work.relations.filter((relation) => relation.id !== "rel1"),
    };
    const alone = buildContextList(without, focus, "t3", { cap: 3 });
    // Nothing in 第一章 mentions 程录事; only the 怀疑 relation connects them.
    expect(idsOf(alone, "setting")).not.toContain("card:k5");
  });
});

describe("⑤ 关联参考资料", () => {
  it("has the same shape as the setting section", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    const material = sectionOf(list, "material");
    expect(material.entries.map((entry) => entry.id)).toEqual([
      "material:m2",
      "material:m1",
    ]);
    expect(material.entries.every((entry) => entry.included && entry.available)).toBe(true);
    expect(material.more).toBe(0);
  });

  it("ranks a 资料 by 什么时候用, and counts the rest as 还有 N 条", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5", { cap: 1 });
    // 「辨伪」 is in 青绫与笺纸笔记's 什么时候用 and in the plan node's title.
    expect(idsOf(list, "material")).toEqual(["material:m2"]);
    expect(sectionOf(list, "material").more).toBe(1);
  });

  it("同分的资料按 position 排，不按 materials 数组的下标", () => {
    // 两张卡的标题都不沾正在写的这一段，「什么时候用」也空着，双双 0 分——排序落到
    // 第二键上。它们**确实同分**由这条用例自己证：数组顺序一个字没动，只把 position
    // 对调，出来的次序就跟着翻了个个儿；分数要是不一样，第一键早把结果定死了，翻不动。
    //
    // 数组下标和 position 分家在真实包里不难出现：后端删一张、重排一次
    // （`materials.py` 会把 position 压回稠密唯一的 0..n-1），下标就跟 position 对不
    // 上了。两端商量好看的是 position——后端 `context_list.py` 的第二键就是它。
    const mA = { id: "m8", title: "魏博进奏院杂录", useWhen: "", body: "甲的正文" };
    const mB = { id: "m9", title: "河朔驿路里程记", useWhen: "", body: "乙的正文" };
    /** 数组顺序固定成 [mB, mA]，只有 position 在动。 */
    const arranged = (positionOfA: number): Work => ({
      ...work,
      materials: [
        { ...mB, position: 1 - positionOfA },
        { ...mA, position: positionOfA },
      ],
    });

    expect(
      idsOf(buildContextList(arranged(0), { at: AT_C8 }, "t5"), "material"),
    ).toEqual(["material:m8", "material:m9"]);
    expect(
      idsOf(buildContextList(arranged(1), { at: AT_C8 }, "t5"), "material"),
    ).toEqual(["material:m9", "material:m8"]);
  });
});

describe("① 写作守则", () => {
  const RULES: Work["writingRules"] = [
    {
      id: "wr1",
      text: "对话多一点，别大段描写心理。",
      enabled: true,
      createdAt: "2026-09-15T01:00:00.000Z",
      updatedAt: "2026-09-15T01:00:00.000Z",
      sourceChangeItemId: null,
      scope: [],
    },
    {
      id: "wr2",
      text: "每章结尾留一个钩子。",
      enabled: false,
      createdAt: "2026-09-15T02:00:00.000Z",
      updatedAt: "2026-09-15T02:00:00.000Z",
      sourceChangeItemId: null,
      scope: [],
    },
  ];
  const ruled: Work = { ...work, writingRules: RULES };

  it("写作守则 · 每一轮的开场清单里都有它，换一条对话也在", () => {
    /*
      守则是**全书**的，不是这一条对话的、也不是这个落点的。`buildContextList` 是
      `(work, focus, now)` 的纯函数——「换一条对话」在这一层唯一看得见的样子就是「换一个落
      点、换一个此刻」，所以判据是：两次算出来的守则那一节**一模一样**。任何「只收当前这
      一条」的过滤（按落点、按章、按此刻）都会让这一条红。
    */
    const here = buildContextList(ruled, { at: AT_C1 }, "t1");
    const elsewhere = buildContextList(
      ruled,
      { at: AT_C8, selection: "他把那张纸举到灯下。" },
      "t5",
    );

    expect(idsOf(here, "rule")).toEqual(["rule:wr1"]);
    expect(sectionOf(elsewhere, "rule")).toEqual(sectionOf(here, "rule"));

    // 光有条目不够：得真的出现在送出去的那一份里，而且排在全部材料之前。
    const sent = renderContextList(elsewhere);
    expect(sent).toContain("wr1 · 对话多一点，别大段描写心理。");
    expect(sent.indexOf("【写作守则")).toBe(0);
    expect(sent.indexOf("【写作守则")).toBeLessThan(sent.indexOf("【正在写的位置】"));
  });

  it("写作守则 · 停用的那条不进开场清单", () => {
    const list = buildContextList(ruled, { at: AT_C1 }, "t1");

    expect(idsOf(list, "rule")).not.toContain("rule:wr2");
    // 清单里没有还不够：送出去的那一份里也一个字都不许有。
    expect(renderContextList(list)).not.toContain("每章结尾留一个钩子。");
  });

  it("写作守则 · 一条都没有时，这一节是空的，送出去的文本里没有这个小标题", () => {
    // 空的一节仍然在 `sections` 里（六节恒在，同关联参考资料那一节），但 `renderContextList`
    // 不印空壳。
    const list = buildContextList(work, { at: AT_C1 }, "t1");
    expect(sectionOf(list, "rule").entries).toEqual([]);
    expect(renderContextList(list)).not.toContain("【写作守则");
  });

  it("写作守则 · 送出去的那一节小标题一字不差", () => {
    /*
      **这一句是给模型的命令口气，不是一个分类名。** 「全书通用，每一条都要照做」把整段的身份
      说死：守则是命令，不是又一份可供参考的材料。改弱成「【写作守则】」，屏幕上一个像素都不
      变、条目也照发——模型那头却可能把它读成参考资料，而谁都不会发现。所以逐字钉住。
    */
    const list = buildContextList(ruled, { at: AT_C1 }, "t1");
    expect(renderContextList(list)).toContain(
      "【写作守则 —— 全书通用，每一条都要照做】",
    );
  });
});

describe("笔记那一段（作者 09-30：「笔记可以被当作上下文的一部分」）", () => {
  // 笔记从样例书现成的那一张展开再改：笔记类型以后多了字段（文件夹），这里不用跟着补。
  const note = (id: string, body: string) => ({ ...cardsBook.notes[0], id, body });
  const noted: Work = {
    ...work,
    notes: [note("nt-a", "巡夜用鼓还是用铃？\n查过两本书，都说是鼓。"), note("nt-b", "程录事知道多少")],
  };

  it("自动那一半**从不带笔记**：书里有笔记，`buildContextList` 的清单里一条笔记都没有，也没有「笔记」那一段", () => {
    const list = buildContextList(noted, { at: AT_C8 }, "t5");
    expect(list.sections.map((section) => section.id)).not.toContain("note");
    expect(allEntries(list).filter((entry) => entry.detail.kind === "note")).toEqual([]);
    expect(renderContextList(list)).not.toContain("巡夜用鼓还是用铃");
  });

  it("底子拼好（`assembleContextList`）：「笔记」那一段在、是空的、排在「关联参考资料」后面（最后一段）", () => {
    const list = assembleContextList(buildContextList(noted, { at: AT_C8 }, "t5"), []);
    expect(list.sections.at(-1)).toEqual(noteSection());
    expect(noteSection().entries).toEqual([]);
    expect(list.sections.map((section) => section.id).slice(-2)).toEqual(["material", "note"]);
    // 次序就是表里的次序（送出顺序）。
    expect(list.sections.map((section) => section.id)).toEqual(
      contextSections.map((section) => section.id).filter((id) => !BRIEF_SECTION_IDS.includes(id)),
    );
  });

  it("一张笔记一条：id `note:<id>`、段 `note`、标题就是正文第一行（不再缀「笔记 · 」）、整段正文；空笔记叫「新笔记」、勾不动", () => {
    const entry = buildNoteEntry(noted, "nt-a", { pinned: true })!;
    expect(entry).toMatchObject({
      id: "note:nt-a",
      section: "note",
      title: "巡夜用鼓还是用铃？",
      sendTitle: "巡夜用鼓还是用铃？",
      pinned: true,
      available: true,
      detail: { kind: "note", noteId: "nt-a", body: "巡夜用鼓还是用铃？\n查过两本书，都说是鼓。" },
    });
    const empty = buildNoteEntry({ ...noted, notes: [note("nt-e", "")] }, "nt-e")!;
    expect([empty.title, empty.available]).toEqual(["新笔记", false]);
    expect(buildNoteEntry(noted, "gone")).toBeNull();
  });

  it("送出去：【笔记】一段，在【参考资料】后面；一张一块，`<id> · 标题` 再接整段正文", () => {
    const base = assembleContextList(buildContextList(noted, { at: AT_C8 }, "t5"), []);
    const list: ContextList = {
      ...base,
      sections: base.sections.map((section) =>
        section.id === "note" ? { ...section, entries: [buildNoteEntry(noted, "nt-a")!, buildNoteEntry(noted, "nt-b")!] } : section,
      ),
    };
    const sent = renderContextList(list);
    expect(sent.indexOf("【笔记】")).toBeGreaterThan(sent.indexOf("【参考资料】"));
    expect(blockOf(sent, "【笔记】")).toBe(
      "【笔记】\nnt-a · 巡夜用鼓还是用铃？\n巡夜用鼓还是用铃？\n查过两本书，都说是鼓。\n\nnt-b · 程录事知道多少\n程录事知道多少",
    );
  });
});

describe("送出文本", () => {
  it("sends the sections in list order", () => {
    const list = buildContextList(work, { at: AT_C8, selection: "他把那张纸举到灯下。" }, "t5");
    const sent = renderContextList(list);
    const order = [
      "【正在写的位置】",
      "这一段的安排",
      "【正文】",
      "【设定与关系】",
      "【参考资料】",
    ];
    const places = order.map((heading) => sent.indexOf(heading));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
  });

  it("does not name a time point for a card with one version", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    const sent = renderContextList(list);
    expect(sent).toContain(
      "沈砚 —— 巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
    );
    expect(sent).not.toContain("沈砚（青绫抵司）");
  });

  it("gives a multi-version card as 顺序词（时间点名）", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    const sent = renderContextList(list);
    expect(sent).toContain("沈砚对程录事（怀疑）");
    expect(sent).toContain(
      "  先前（青绫抵司）—— 沈砚由纸推出北衙内库，开始怀疑有人在名册上留了记号。",
    );
    expect(sent).toContain(
      "  此刻（结案前夜）—— 两人已当面交过手，沈砚确定是他，但拿不出能呈堂的东西。",
    );
  });

  it("marks plan nodes as arrangements that have not happened in the manuscript", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    expect(renderContextList(list)).toContain(
      "【这一段的安排 —— 是尚未写进正文的计划，不是已发生的正文】",
    );
  });

  it("sends the author's own line with the item it belongs to", () => {
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    const pinned = buildCardEntry(work, "k4", ["t5"], "t5", {
      pinned: true,
      note: "只提一句火光的方向，不要写出地名。",
    })!;
    sectionOf(list, "setting").entries.push(pinned);
    expect(renderContextList(list)).toContain(
      "  作者说明：只提一句火光的方向，不要写出地名。",
    );
  });

  it("never writes a 「（截至：X）」 prefix", () => {
    const positions = [
      { at: AT_C8, now: "t5" as string | null },
      { at: AT_C3_B5, now: "t3" as string | null },
      { at: AT_C1, now: "t1" as string | null },
      { at: AT_C1, now: null },
    ];
    positions.forEach(({ at, now }) => {
      const sent = renderContextList(
        buildContextList(work, { at, selection: "他把那张纸举到灯下。" }, now),
      );
      expect(sent).not.toContain("（截至：");
      expect(sent).not.toContain("截至");
    });
  });

  it("leaves out anything unticked", () => {
    // 和「fills backwards a chapter at a time and stops at the budget」同一个预算，
    // 同一条理由（写在那边）：291 进得来、304 超了，第二章因此落在预算外，不该出现在
    // 送出去的正文里。~~310~~ 跟着换尺一起挪到 300。
    //
    // 认的是那一行的整个抬头 `c2 · 第2章 名册`，不是光秃秃一个「名册」：章名剥掉号之后，
    // 「名册」两个字在计划那一段里也出现（节点「名册第三十七行」），只查章名会把
    // 一条本来就该在的行当成漏网的正文。
    const list = buildContextList(work, { at: AT_C3_B5 }, "t3", {
      wordBudget: 300,
    });
    const sent = renderContextList(list);
    expect(sent).not.toContain("c2 · 第2章 名册");
  });

  it("keeps a card that has not appeared yet out of the standing facts", () => {
    const list = buildContextList(work, { at: AT_C1 }, "t1", { cap: 20 });
    const foreshadow = buildCardEntry(work, "k5", ["t3"], "t1", {
      pinned: true,
      note: "只让读者看见墨点，不要出现这个名字。",
    })!;
    expect(foreshadow.detail).toMatchObject({ standing: "not-yet" });
    sectionOf(list, "setting").entries.push(foreshadow);

    const sent = renderContextList(list);
    const standing = sent.indexOf("【设定与关系】");
    const notYet = sent.indexOf("【以下尚未在正文中发生");
    expect(notYet).toBeGreaterThan(standing);
    expect(sent.indexOf("程录事")).toBeGreaterThan(notYet);
    expect(sent).toContain("将来（青绫抵司）—— 北衙录事。名册第三十七行的墨点出自他手。");
  });

  it("keeps a card that no longer holds out of them too", () => {
    const closed: Work = {
      ...work,
      concepts: work.concepts.map((concept) =>
        concept.id === "k2" ? { ...concept, existsUntil: "t1" } : concept,
      ),
    };
    const list = buildContextList(closed, { at: AT_C8 }, "t5");
    const gone = buildCardEntry(closed, "k2", ["t1"], "t5", { pinned: true })!;
    expect(gone.detail).toMatchObject({ standing: "ended" });
    sectionOf(list, "setting").entries.push(gone);

    const sent = renderContextList(list);
    expect(sent).toContain("【以下已经不再成立");
    expect(sent.indexOf("【以下已经不再成立")).toBeGreaterThan(
      sent.indexOf("【设定与关系】"),
    );
  });
});

/**
 * 送出的清单里，每一条都带着工具吃得下的那个 id。
 *
 * 没有 id 的时候模型只能拿名字去调 `read_chapter`，回来是 `found:false`——同一份
 * 回包里却写着 `candidates_matched:1`。所以这一组问的不是「有没有提到 id」，而是
 * 「**那一行的开头是不是那个 id**」：`text:c1` 也含有 `c1`，含有不算数。
 */
describe("送出文本 · 每条都带上域内 id", () => {
  const WITH_SELECTION = "他把那张纸举到灯下。";

  it("每一章的首行都从它自己的章 id 起头", () => {
    const sent = renderContextList(buildContextList(work, { at: AT_C3_B5 }, "t3"));
    expect(sent).toContain("c3 · 第3章 青绫纸（当前章");
    expect(sent).toContain("c2 · 第2章 名册");
    expect(sent).toContain("c1 · 第1章 入司");
  });

  it("当前章那一格里，节拍连 id 一起说", () => {
    const sent = renderContextList(buildContextList(work, { at: AT_C3_B5 }, "t3"));
    expect(sent).toContain("c3 · 第3章 青绫纸（当前章，选区在 b5「未拆的信」）");
  });

  it("只有一版的卡，id 在名字前面", () => {
    const sent = renderContextList(buildContextList(work, { at: AT_C1 }, "t1"));
    expect(sent).toContain("k1 · 沈砚 —— 巡夜司夜官。三年前曾在北衙抄档，对外从不提起。");
  });

  it("多版的卡，id 在标题那一行，不在每一版上", () => {
    const sent = renderContextList(buildContextList(work, { at: AT_C3_B5 }, "t3"));
    expect(sent).toContain("k3 · 青绫纸\n  先前（初始）—— 北衙内库用纸，浆色难仿。");
  });

  it("资料和计划节点也各带各的 id", () => {
    const sent = renderContextList(
      buildContextList(work, { at: AT_C3_B5, selection: WITH_SELECTION }, "t3"),
    );
    expect(sent).toContain("n5 · 北衙旧案 · 1 北衙抄档旧事");
    expect(sent).toContain("m1 · 唐代巡夜职掌摘录 —— 夜漏尽，街使巡行。");
    expect(sent).toContain("m2 · 青绫与笺纸笔记 —— 青绫纸多用于内库档册与密笺。");
  });

  /**
   * 选区自己没有 id，可是「在选区后面接着写」正是最需要落到 id 上的一句。两个 id
   * 都要出现：章 id 早就在下一行的章名里露过脸了，只报章 id 等于什么也没多说，而
   * `read_context_list` 要的恰恰是那个节拍 id。
   */
  it("选区那一格上面，把焦点的两个 id 都说出来", () => {
    const sent = renderContextList(
      buildContextList(work, { at: AT_C3_B5, selection: WITH_SELECTION }, "t3"),
    );
    expect(sent).toContain(
      "【正在写的位置】\n章 c3 · 节拍 b5\n第3章 青绫纸 ·「未拆的信」这一节拍",
    );
    expect(sent).toContain("节拍 b5");
  });

  it("焦点没落在节拍上时，只说章 id，不编一个节拍出来", () => {
    const sent = renderContextList(
      buildContextList(work, { at: AT_C8, selection: WITH_SELECTION }, "t5"),
    );
    expect(sent).toContain("【正在写的位置】\n章 c8\n第8章 认纸\n选区：");
    expect(sent).toContain("c8 · 第8章 认纸（当前章）");
    expect(sent).not.toContain("节拍");
  });

  /**
   * 节拍 id 走的是 `list.focus`，不是 `EntryDetail`——所以「有节拍名、却没有节拍
   * id」这个组合，光靠 `buildContextList` 是拼不出来的（名字本来就是由 id 查出来
   * 的）。这里手改 `focus` 把它拼出来，问的是那条兜底还在不在：**名字要留下，id
   * 不许编。** 顺带也是 `renderContextList` 只认 `list` 的一个证据。
   */
  it("焦点丢了节拍 id 而节拍名还在时，名字留下，id 不补", () => {
    const list = buildContextList(
      work,
      { at: AT_C3_B5, selection: WITH_SELECTION },
      "t3",
    );
    list.focus = { chapterId: "c3", beatId: null };

    const sent = renderContextList(list);
    expect(sent).toContain("c3 · 第3章 青绫纸（当前章，选区在「未拆的信」）");
    expect(sent).toContain("【正在写的位置】\n章 c3\n第3章 青绫纸 ·「未拆的信」这一节拍");
    expect(sent).not.toContain("b5");
  });

  /**
   * 用的是 `detail.*Id`，不是 `entry.id`。
   *
   * `entry.id` 是清单自己的复合键（`text:c1`、`card:k3`），**没有一个工具吃得下
   * 它**：拿它顶上去，人眼看着完全正常，每一次调用都会失败。所以这一条把每一行钉
   * 在行首，再把四个前缀全禁掉——只写「含有 `c1`」是拦不住 `text:c1` 的。
   */
  it("带的是工具吃得下的 id，不是清单自己的复合键", () => {
    const sent = renderContextList(
      buildContextList(work, { at: AT_C3_B5, selection: WITH_SELECTION }, "t3"),
    );
    expect(sent).toContain("\nc1 · 第1章 入司");
    expect(sent).toContain("\nk3 · 青绫纸\n");
    expect(sent).toContain("\nm1 · 唐代巡夜职掌摘录");
    expect(sent).toContain("\nn5 · 北衙旧案");
    expect(sent).not.toContain("text:");
    expect(sent).not.toContain("card:");
    expect(sent).not.toContain("material:");
    expect(sent).not.toContain("plan:");
  });
});

describe("buildCardEntry · 顺序词", () => {
  it("labels a lone version that is not 此刻 — that is the whole point of it", () => {
    const entry = buildCardEntry(work, "k1", ["t5"], "t1")!;
    expect(entry.detail).toMatchObject({
      versions: [{ order: "将来", name: "结案前夜" }],
    });
  });

  it("reads two earlier versions as 更早 then 稍后", () => {
    const entry = buildCardEntry(work, "rel1", ["t1", "t3"], "t5")!;
    expect(
      entry.detail.kind === "card" && entry.detail.versions.map((v) => v.order),
    ).toEqual(["更早", "稍后"]);
  });

  it("reads two later versions as 将来 then 更远", () => {
    const entry = buildCardEntry(work, "rel1", ["t5", "t3"], "t1")!;
    expect(
      entry.detail.kind === "card" && entry.detail.versions.map((v) => v.order),
    ).toEqual(["将来", "更远"]);
  });

  it("sorts the moments into story order however they arrive", () => {
    const entry = buildCardEntry(work, "rel1", ["t5", null, "t3"], "t5")!;
    expect(entry.detail).toMatchObject({
      moments: [null, "t3", "t5"],
      versions: [{ order: "更早" }, { order: "稍后" }, { order: "此刻" }],
    });
  });

  it("labels the version 此刻 sits on, and shows which version is in force", () => {
    // 沈砚 says nothing of his own at 结案前夜, so 此刻 carries 青绫抵司's words.
    const entry = buildCardEntry(work, "k1", ["t3", "t5"], "t5")!;
    expect(entry.badge).toBe("◷ 青绫抵司+青绫抵司");
    expect(entry.detail).toMatchObject({
      versions: [
        { at: "t3", asOf: "t3", order: "先前" },
        { at: "t5", asOf: "t3", order: "此刻" },
      ],
    });
  });

  it("gives back nothing for a card that is not there", () => {
    expect(buildCardEntry(work, "no-such-card", ["t5"], "t5")).toBeNull();
  });
});

describe("buildContextList · 纯函数", () => {
  it("gives the same answer for the same input", () => {
    const focus = { at: AT_C3_B5, selection: "这种纸只在北衙内库里有" };
    expect(buildContextList(work, focus, "t3")).toEqual(
      buildContextList(work, focus, "t3"),
    );
  });

  it("does not read the clock or the dice", () => {
    const now = vi.spyOn(Date, "now");
    const random = vi.spyOn(Math, "random");
    const list = buildContextList(work, { at: AT_C8 }, "t5");
    renderContextList(list);
    expect(now).not.toHaveBeenCalled();
    expect(random).not.toHaveBeenCalled();
    now.mockRestore();
    random.mockRestore();
  });

  it("depends on the work's contents, not on which object it is", () => {
    // model.ts memoises order tables on the Work identity. A structural copy
    // has to come back with exactly the same list, or the cache is state.
    const copy: Work = structuredClone(work);
    const focus = { at: AT_C8, selection: "他把那张纸举到灯下。" };
    expect(buildContextList(copy, focus, "t5")).toEqual(
      buildContextList(work, focus, "t5"),
    );
  });

  it("leaves the work untouched", () => {
    const before = structuredClone(work);
    renderContextList(buildContextList(work, { at: AT_C3_B5 }, "t3"));
    expect(work).toEqual(before);
  });
});

describe("清单与存在区间", () => {
  const shenyan = work.concepts.find((concept) => concept.id === "k1")!;
  /** 沈砚只在 t3 有自己的一版；把区间收成 t4-t5，那一版就落在外面了。 */
  const narrowed: Work = {
    ...work,
    concepts: work.concepts.map((concept) =>
      concept.id === "k1"
        ? { ...concept, existsFrom: "t4", existsUntil: "t5" }
        : concept,
    ),
  };

  it("takes the version the card itself would read, and no other", () => {
    // 收窄前：t5 沿用 t3 那一版。
    expect(buildCardEntry(work, "k1", ["t5"], "t5")!.detail).toMatchObject({
      versions: [{ at: "t5", asOf: "t3", text: shenyan.snapshots.t3 }],
    });

    // 收窄后：t3 那一版读不到，退回初始描述——清单不会自己另算一份。
    expect(buildCardEntry(narrowed, "k1", ["t5"], "t5")!.detail).toMatchObject({
      versions: [{ at: "t5", asOf: null, text: shenyan.description }],
    });
  });

  it("names 初始 in the badge rather than a moment the card cannot read", () => {
    expect(buildCardEntry(work, "k1", ["t5"], "t5")!.badge).toBe("◷ 青绫抵司");
    expect(buildCardEntry(narrowed, "k1", ["t5"], "t5")!.badge).toBe("◷ 初始");
  });

  it("gives the version back when the range is widened again", () => {
    const widened: Work = {
      ...work,
      concepts: work.concepts.map((concept) =>
        concept.id === "k1"
          ? { ...concept, existsFrom: "t3", existsUntil: "t5" }
          : concept,
      ),
    };
    expect(buildCardEntry(widened, "k1", ["t5"], "t5")!.detail).toMatchObject({
      versions: [{ at: "t5", asOf: "t3", text: shenyan.snapshots.t3 }],
    });
  });
});

/**
 * 卷纲 / 章纲**不参与时态投影**：作者在时间轴上换一个此刻，卡片的描述会换成那一刻
 * 那一份，纲目一个字都不变。
 *
 * 这个行为今天是对的，但在这一节写下来之前，它**只存在于「没有写那一行代码」里**
 * ——`Chapter` / `Volume` 没 extend `Tensed`，`buildOutlineEntry` 连 `nowId` 这个
 * 参数都没有。没人拦着下一个人「顺手加上」。
 *
 * 所以钉两道：下面这条问的是**行为**（换此刻，纲目是不是真的没动），
 * 紧跟着的两行编译期断言问的是**类型**（纲目那两个壳子还是不是时态之外的东西）。
 */
describe("纲目 · 不进时态投影", () => {
  const shenyan = work.concepts.find((concept) => concept.id === "k1")!;

  it("moves the card's description to another moment and leaves 卷纲 / 章纲 untouched", () => {
    // 同一个落点，只换此刻：t1 在沈砚那一版（t3）之前，t5 在它之后。
    const early = buildContextList(work, { at: AT_C1 }, "t1", { cap: 20 });
    const later = buildContextList(work, { at: AT_C1 }, "t5", { cap: 20 });

    // 先证明这一对此刻**真的**让投影动了一下，否则下面那半条是白绿的。
    const cardAt = (list: ContextList) => {
      const entry = allEntries(list).find((one) => one.id === "card:k1")!;
      expect(entry).toBeTruthy();
      const detail = entry.detail;
      expect(detail.kind).toBe("card");
      return detail.kind === "card" ? detail.versions.map((one) => one.text) : [];
    };
    expect(cardAt(early)).toEqual([shenyan.description]);
    expect(cardAt(later)).toContain(shenyan.snapshots.t3);
    expect(cardAt(later)).not.toEqual(cardAt(early));

    // 而纲目那两行两头一模一样——id、字数徽章、勾选、正文，全都是同一份。
    expect(outlineRows(later)).toEqual(outlineRows(early));
    // 并且那份正文就是库里存着的那一串，不是「两头同样错」。
    expect(outlineRows(early).map((entry) => entry.detail)).toEqual([
      { kind: "outline", scope: "volume", volumeId: "v1", body: volumeOutline("v1") },
      { kind: "outline", scope: "chapter", chapterId: "c1", body: chapterOutline("c1") },
    ]);
  });
});

/*
 * 编译期那一半。`tsc --noEmit` 跑 `src` 全域（含测试），所以这两行是真的会被检查的；
 * 哪天有人给 `Chapter` 或 `Volume` 加上 `Tensed`，`npm run typecheck` 当场红在这里。
 *
 * 用最朴素的条件类型，不引任何依赖：`NotTensed<T>` 在 `T` 能赋给 `Tensed` 时算出
 * `false`，而 `AssertTrue` 只收 `true`。
 */
type AssertTrue<T extends true> = T;
type NotTensed<T> = T extends Tensed ? false : true;

type ChapterIsNotTensed = AssertTrue<NotTensed<Chapter>>;
type VolumeIsNotTensed = AssertTrue<NotTensed<Volume>>;

describe("落不到一章上（书里还没有章，2026-10-01）", () => {
  /*
    空书上协作钉在整本书上，`useContextList` 拿空串当章 id 去算。~~「当前选区」写一行「未知章节」~~：那是编出来的一章，
    送出去就是「【正在写的位置】章 （空）/ 未知章节」。现在那一区空着，送出去的字里整段不出现；不跟章走的照常。
  */
  it("当前选区那一区空着，送出去的字里没有「正在写的位置」，也没有「未知章节」", () => {
    const list = buildContextList(work, { at: { chapterId: "", beatId: null } }, null);
    const selection = list.sections.find((section) => section.id === "selection");
    expect(selection?.entries).toEqual([]);
    const sent = renderContextList(list);
    expect(sent).not.toContain("【正在写的位置】");
    expect(sent).not.toContain("未知章节");
    // 不跟章走的照常：设定卡、参考资料还在。
    expect(sent).toContain("【设定与关系】");
    expect(sent).toContain("【参考资料】");
    // 地基：落在真有的一章上时，这一区是有一行的。
    const onChapter = buildContextList(work, { at: { chapterId: "c1", beatId: null } }, null);
    expect(onChapter.sections.find((section) => section.id === "selection")?.entries).toHaveLength(1);
  });
});
