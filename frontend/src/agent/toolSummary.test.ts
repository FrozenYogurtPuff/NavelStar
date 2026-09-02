import { describe, expect, it } from "vitest";
import { toolSummary } from "./toolSummary";

/** 换得到的那棵作品树：只有 `c1` 一章。 */
const lookup = (chapterId: string): string | null => (chapterId === "c1" ? "第三章" : null);
/** 一棵还没加载出来的作品树：什么都换不到。 */
const noLookup = (): string | null => null;

describe("工具摘要 · read_chapter 的区间换算", () => {
  // 存的是 0 起半开 `[start, end)`，显示是 1 起闭区间。这四条对应 `prd.md` §3
  // 那张表的四行，一行一条。

  it("两端都是 null —— 整章，句子里不出现段号", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: null, paragraph_end: null },
        lookup,
      ),
    ).toBe("读取 第三章");
  });

  it("start=s, end=e —— `第 {s+1}–{e} 段`", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 },
        lookup,
      ),
    ).toBe("读取 第三章 第 6–105 段");
  });

  it("start=s, end=null —— `第 {s+1} 段起`", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: 5, paragraph_end: null },
        lookup,
      ),
    ).toBe("读取 第三章 第 6 段起");
  });

  it("start=null, end=e —— `前 {e} 段`", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: null, paragraph_end: 12 },
        lookup,
      ),
    ).toBe("读取 第三章 前 12 段");
  });

  it("两种写法覆盖的是同一批段落 —— 印错就是把这组段落说成另一组", () => {
    // 这一条不是重复上面那条断言：上面钉的是字符串长什么样，这一条钉的是**为什么
    // 是这个字符串**。存 `[5, 105)` 读的是第 6 段到第 105 段共 100 段；把 `s+1`
    // 写成 `s`，首段和段数会同时对不上。
    const summary = toolSummary(
      "read_chapter",
      { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 },
      lookup,
    );
    const matched = /第 (\d+)–(\d+) 段/.exec(summary ?? "");
    expect(matched).not.toBeNull();
    const first = Number(matched![1]);
    const last = Number(matched![2]);
    expect(first).toBe(5 + 1); // 半开区间的下界（含）→ 闭区间的首段
    expect(last).toBe(105); // 半开区间的上界（不含）→ 闭区间的末段
    expect(last - first + 1).toBe(105 - 5); // 两种写法数出来的段数一样
  });

  it("段号解不出来时只留工具名 —— 印一个不存在的 `第 0 段` 比不印更糟", () => {
    expect(
      toolSummary("read_chapter", { chapter_id: "c1", paragraph_start: "5" }, lookup),
    ).toBeNull();
    expect(
      toolSummary("read_chapter", { chapter_id: "c1", paragraph_start: -1 }, lookup),
    ).toBeNull();
    expect(
      toolSummary("read_chapter", { chapter_id: "c1", paragraph_end: 1.5 }, lookup),
    ).toBeNull();
  });

  it("章节名换不到就原样显示 id —— 不留空、不写「未知章节」", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "01J8ZC", paragraph_start: 5, paragraph_end: 105 },
        noLookup,
      ),
    ).toBe("读取 01J8ZC 第 6–105 段");
    // 换成空串也算换不到：空串就是留空。
    expect(
      toolSummary("read_chapter", { chapter_id: "01J8ZC" }, () => ""),
    ).toBe("读取 01J8ZC");
  });

  it("章节 id 缺了就只留工具名", () => {
    expect(toolSummary("read_chapter", { paragraph_start: 5 }, lookup)).toBeNull();
    expect(toolSummary("read_chapter", { chapter_id: "" }, lookup)).toBeNull();
  });
});

describe("工具摘要 · 判据 5 · 摘要不是 JSON", () => {
  it("read_chapter 那次调用出的是句子，不出现 `paragraph_start`", () => {
    const summary = toolSummary(
      "read_chapter",
      { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 },
      lookup,
    );
    // 「不出现 args 的字段名」排在前面：摘要函数改回 `JSON.stringify(args)` 时，
    // 红的那一行说的就是判据 5 那句话本身，而不是顺带被字符串比对绊倒。
    expect(summary).not.toContain("paragraph_start");
    expect(summary).not.toContain("paragraph_end");
    expect(summary).not.toContain("chapter_id");
    expect(summary).not.toContain("{");
    expect(summary).toBe("读取 第三章 第 6–105 段");
  });

  it("其余四个工具也各自出句子，不出 JSON", () => {
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
      ["search_text", { keyword: "灯塔", chapter_ids: null }, "搜索「灯塔」"],
      ["search_text", { keyword: "灯塔", chapter_ids: ["c1", "c2", "c3"] }, "在 3 章里搜索「灯塔」"],
      ["read_setting_card", { title_or_id: "沈砚" }, "读取设定卡 · 沈砚"],
      ["read_plan_node", { id_or_keyword: "第三幕转折" }, "读取计划节点 · 第三幕转折"],
      ["read_material", { id_or_keyword: "灯塔史料" }, "读取资料卡 · 灯塔史料"],
    ];
    for (const [name, args, expected] of cases) {
      const summary = toolSummary(name, args, lookup);
      expect(summary).toBe(expected);
      for (const key of Object.keys(args)) expect(summary).not.toContain(key);
    }
  });

  it("search_text 的 chapter_ids 空与非空是两句话", () => {
    expect(toolSummary("search_text", { keyword: "灯塔" }, lookup)).toBe("搜索「灯塔」");
    expect(toolSummary("search_text", { keyword: "灯塔", chapter_ids: [] }, lookup)).toBe(
      "搜索「灯塔」",
    );
    expect(toolSummary("search_text", { keyword: "灯塔", chapter_ids: ["c1"] }, lookup)).toBe(
      "在 1 章里搜索「灯塔」",
    );
  });

  it("句式里要填的字段缺了就只留工具名 —— 后半句空着和编一句话一样是假装知道", () => {
    expect(toolSummary("search_text", { chapter_ids: ["c1"] }, lookup)).toBeNull();
    expect(toolSummary("read_setting_card", {}, lookup)).toBeNull();
    expect(toolSummary("read_plan_node", { id_or_keyword: 7 }, lookup)).toBeNull();
    expect(toolSummary("read_material", { id_or_keyword: "" }, lookup)).toBeNull();
  });
});

describe("工具摘要 · 判据 6 · 未登记的工具不编话", () => {
  it("未登记的工具名返回 null，不抛异常", () => {
    // 给未登记那一支加任何一句兜底文案（「调用了工具」之类），这一条就红。
    // 留空是诚实的「我不认识这个工具」，兜底是假装认识。
    expect(() => toolSummary("some_new_tool", { anything: 1 }, lookup)).not.toThrow();
    expect(toolSummary("some_new_tool", { anything: 1 }, lookup)).toBeNull();
    expect(toolSummary("some_new_tool", {}, lookup)).toBeNull();
    expect(toolSummary("", {}, lookup)).toBeNull();
  });

  it("args 不是 dict 也不编话", () => {
    for (const args of [null, undefined, "read_chapter", 7, true, ["c1"], []]) {
      expect(toolSummary("read_chapter", args, lookup)).toBeNull();
      expect(toolSummary("search_text", args, lookup)).toBeNull();
      expect(toolSummary("some_new_tool", args, lookup)).toBeNull();
    }
  });

  it("认不出来时连章节名都不去查 —— 没有半句话要填", () => {
    let looked = 0;
    const counting = (chapterId: string): string | null => {
      looked += 1;
      return chapterId;
    };
    expect(toolSummary("some_new_tool", { chapter_id: "c1" }, counting)).toBeNull();
    expect(looked).toBe(0);
  });
});
