import { describe, expect, it } from "vitest";
import { toolSummary } from "./toolSummary";

/** 换得到的那棵作品树：只有 `c1` 一章。 */
const lookup = (chapterId: string): string | null => (chapterId === "c1" ? "第三章" : null);
/** 一棵还没加载出来的作品树：什么都换不到。 */
const noLookup = (): string | null => null;
/** 换得到的那条时间轴：只有 `t1` 一个时刻。 */
const timeLookup = (timePointId: string): string | null =>
  timePointId === "t1" ? "雨夜之后" : null;
/** 一条还没加载出来的时间轴：什么都换不到。 */
const noTimeLookup = (): string | null => null;

describe("工具摘要 · read_chapter 的区间换算", () => {
  // 存的是 0 起半开 `[start, end)`，显示是 1 起闭区间。这四条对应 `prd.md` §3
  // 那张表的四行，一行一条。

  it("两端都是 null —— 整章，句子里不出现段号", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: null, paragraph_end: null },
        lookup,
        timeLookup,
      ),
    ).toBe("读取 第三章");
  });

  it("start=s, end=e —— `第 {s+1}–{e} 段`", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 },
        lookup,
        timeLookup,
      ),
    ).toBe("读取 第三章 第 6–105 段");
  });

  it("start=s, end=null —— `第 {s+1} 段起`", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: 5, paragraph_end: null },
        lookup,
        timeLookup,
      ),
    ).toBe("读取 第三章 第 6 段起");
  });

  it("start=null, end=e —— `前 {e} 段`", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: null, paragraph_end: 12 },
        lookup,
        timeLookup,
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
      timeLookup,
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
      toolSummary("read_chapter", { chapter_id: "c1", paragraph_start: "5" }, lookup, timeLookup),
    ).toBeNull();
    expect(
      toolSummary("read_chapter", { chapter_id: "c1", paragraph_start: -1 }, lookup, timeLookup),
    ).toBeNull();
    expect(
      toolSummary("read_chapter", { chapter_id: "c1", paragraph_end: 1.5 }, lookup, timeLookup),
    ).toBeNull();
  });

  it("章节名换不到就原样显示 id —— 不留空、不写「未知章节」", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "01J8ZC", paragraph_start: 5, paragraph_end: 105 },
        noLookup,
        timeLookup,
      ),
    ).toBe("读取 01J8ZC 第 6–105 段");
    // 换成空串也算换不到：空串就是留空。
    expect(toolSummary("read_chapter", { chapter_id: "01J8ZC" }, () => "", timeLookup)).toBe(
      "读取 01J8ZC",
    );
  });

  it("章节 id 缺了就只留工具名", () => {
    expect(toolSummary("read_chapter", { paragraph_start: 5 }, lookup, timeLookup)).toBeNull();
    expect(toolSummary("read_chapter", { chapter_id: "" }, lookup, timeLookup)).toBeNull();
  });
});

describe("工具摘要 · read_timeline 的四种 args", () => {
  // 对应 `prd.md` §3 里 `read_timeline` 那张表的四行，一行一条。

  it("没有 at —— 列的是整条时间轴，句子里不出现某一个时刻", () => {
    // 后端 `read_timeline_tool` 的 `at` 是可选的，缺省就是「列出整条时间轴」。
    // 这三种形状说的是同一件事：args 里根本没这个键、显式 `null`、显式 `undefined`。
    for (const args of [{}, { at: null }, { at: undefined }]) {
      expect(toolSummary("read_timeline", args, lookup, timeLookup)).toBe("读取时间轴");
    }
  });

  it("at 是 origin —— 说「初始」，不把三个英文字母印到作者眼前", () => {
    const summary = toolSummary("read_timeline", { at: "origin" }, lookup, timeLookup);
    expect(summary).toBe("读取时刻 · 初始");
    // 「初始」是作者在时间轴上看见的那两个字；`origin` 是后端的记号，不是文案。
    expect(summary).not.toContain("origin");
  });

  it("at 是一个时刻 id —— 换成标题", () => {
    expect(toolSummary("read_timeline", { at: "t1" }, lookup, timeLookup)).toBe(
      "读取时刻 · 雨夜之后",
    );
  });

  it("时刻标题换不到就原样显示 id —— 不留空、不写「未知时刻」", () => {
    expect(toolSummary("read_timeline", { at: "01J8ZC" }, lookup, noTimeLookup)).toBe(
      "读取时刻 · 01J8ZC",
    );
    // 换成空串也算换不到：空串就是留空。
    expect(toolSummary("read_timeline", { at: "01J8ZC" }, lookup, () => "")).toBe(
      "读取时刻 · 01J8ZC",
    );
  });

  it("at 在场但不是字符串、或是空串 —— 只留工具名，不退回「读取时间轴」", () => {
    // **这一条不能写成 `.not.toBe("读取时刻 · …")`。** 「没有 at」和「at 坏了」在
    // 屏幕上必须是两句不同的话：退回「读取时间轴」等于告诉作者 agent 读了整条轴，
    // 而它其实是去读某一个时刻、args 没存住。
    for (const at of [7, true, [], {}, ""]) {
      expect(toolSummary("read_timeline", { at }, lookup, timeLookup)).toBeNull();
    }
  });

  it("真实时刻 id 撞不上 origin —— 靠的是字母表，不是运气", () => {
    // ULID 的字母表是 Crockford base32（`ids.ts`），全大写。大写的 ORIGIN 是一个
    // 合法形状的 id，它必须走查表那一支，不能被那个小写记号顺手认掉。
    expect(toolSummary("read_timeline", { at: "ORIGIN" }, lookup, timeLookup)).toBe(
      "读取时刻 · ORIGIN",
    );
  });
});

describe("工具摘要 · 判据 5 · 摘要不是 JSON", () => {
  it("read_chapter 那次调用出的是句子，不出现 `paragraph_start`", () => {
    const summary = toolSummary(
      "read_chapter",
      { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 },
      lookup,
      timeLookup,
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
    // 下面这些键名是**后端发过来的形状**（`agent.py` 里各 `*_tool` 的
    // `args = {…}`），不是这里随手起的名字。已经错过一次：后端把
    // `read_plan_node` / `read_material` 的参数名从 `id_or_keyword` 改成
    // `title_or_id`，这里的夹具照旧喂旧名，于是这条测试一路绿着——而作者屏幕上
    // 那两个工具的后半句已经空了。
    //
    // 夹具喂什么就断言什么，钉不住的正是「两侧对不对得上」。这一层真正的守卫
    // 得走一份**后端生成**的合同（`contracts/agent-tools.json`，形状比照
    // `contracts/projection-golden.json` 那份两侧同读的），不能是前端自己抄的
    // 第二份副本——抄一份就是把这个假绿原地再造一次。
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
      ["search_text", { keyword: "灯塔", chapter_ids: null }, "搜索「灯塔」"],
      ["search_text", { keyword: "灯塔", chapter_ids: ["c1", "c2", "c3"] }, "在 3 章里搜索「灯塔」"],
      ["read_setting_card", { title_or_id: "沈砚" }, "读取设定卡 · 沈砚"],
      ["read_plan_node", { title_or_id: "第三幕转折" }, "读取计划节点 · 第三幕转折"],
      ["read_material", { title_or_id: "灯塔史料" }, "读取资料卡 · 灯塔史料"],
    ];
    for (const [name, args, expected] of cases) {
      const summary = toolSummary(name, args, lookup, timeLookup);
      expect(summary).toBe(expected);
      for (const key of Object.keys(args)) expect(summary).not.toContain(key);
    }
  });

  it("search_text 的 chapter_ids 空与非空是两句话", () => {
    expect(toolSummary("search_text", { keyword: "灯塔" }, lookup, timeLookup)).toBe("搜索「灯塔」");
    expect(
      toolSummary("search_text", { keyword: "灯塔", chapter_ids: [] }, lookup, timeLookup),
    ).toBe("搜索「灯塔」");
    expect(
      toolSummary("search_text", { keyword: "灯塔", chapter_ids: ["c1"] }, lookup, timeLookup),
    ).toBe("在 1 章里搜索「灯塔」");
  });

  it("句式里要填的字段缺了就只留工具名 —— 后半句空着和编一句话一样是假装知道", () => {
    expect(toolSummary("search_text", { chapter_ids: ["c1"] }, lookup, timeLookup)).toBeNull();
    expect(toolSummary("read_setting_card", {}, lookup, timeLookup)).toBeNull();
    expect(toolSummary("read_plan_node", { title_or_id: 7 }, lookup, timeLookup)).toBeNull();
    expect(toolSummary("read_material", { title_or_id: "" }, lookup, timeLookup)).toBeNull();
  });
});

describe("工具摘要 · 判据 6 · 未登记的工具不编话", () => {
  it("未登记的工具名返回 null，不抛异常", () => {
    // 给未登记那一支加任何一句兜底文案（「调用了工具」之类），这一条就红。
    // 留空是诚实的「我不认识这个工具」，兜底是假装认识。
    expect(() => toolSummary("some_new_tool", { anything: 1 }, lookup, timeLookup)).not.toThrow();
    expect(toolSummary("some_new_tool", { anything: 1 }, lookup, timeLookup)).toBeNull();
    expect(toolSummary("some_new_tool", {}, lookup, timeLookup)).toBeNull();
    expect(toolSummary("", {}, lookup, timeLookup)).toBeNull();
  });

  it("args 不是 dict 也不编话", () => {
    for (const args of [null, undefined, "read_chapter", 7, true, ["c1"], []]) {
      expect(toolSummary("read_chapter", args, lookup, timeLookup)).toBeNull();
      expect(toolSummary("search_text", args, lookup, timeLookup)).toBeNull();
      expect(toolSummary("read_timeline", args, lookup, timeLookup)).toBeNull();
      expect(toolSummary("some_new_tool", args, lookup, timeLookup)).toBeNull();
    }
  });

  it("认不出来时连章节名、时刻标题都不去查 —— 没有半句话要填", () => {
    let looked = 0;
    const counting = (id: string): string | null => {
      looked += 1;
      return id;
    };
    expect(toolSummary("some_new_tool", { chapter_id: "c1", at: "t1" }, counting, counting)).toBe(
      null,
    );
    expect(looked).toBe(0);
  });
});
