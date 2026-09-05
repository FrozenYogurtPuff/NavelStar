import { describe, expect, it } from "vitest";
import { toolSummary } from "./toolSummary";
// 合同正文，不是 fixture：仓库根 `contracts/` 下那一份由**后端生成**（它 introspect
// pydantic-ai 的注册表），前后端读的是同一个文件。`?raw` 而非 JSON import —— tsconfig
// 没开 resolveJsonModule，先例是 `model.test.ts` 读 `projection-golden.json` 那处。
import agentToolsRaw from "../../../contracts/agent-tools.json?raw";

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
    // 夹具喂什么就断言什么，钉不住的正是「两侧对不对得上」。这几条钉的是**句子长
    // 什么样**，就到此为止——「两侧对不对得上」由本文件最后那个 describe
    // 「参数名对得上后端」管，它的键名全部从后端生成的 `contracts/agent-tools.json`
    // 里读，一个参数名都不在前端这边抄。**下面这些键名要是和合同对不上，那边会红。**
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

/**
 * 参数名这一层，两侧之间原先一道守卫都没有——已经断过一次：后端把
 * `read_plan_node` / `read_material` 的参数名从 `id_or_keyword` 改成 `title_or_id`，
 * 上面那些夹具照旧喂旧名，测试一路绿着，而作者屏幕上那两个工具的后半句是空的。
 *
 * **这一节和上面所有测试的区别，是它喂的 args 不由这个文件决定。** 键名全部从
 * `contracts/agent-tools.json` 里读出来——那份是后端生成的，前端在这里再抄一份
 * 参数名，就是把同一个假绿原地再造一次。所以下面**只有一张「值」的表，没有任何
 * 一张「哪个工具读哪个键」的表**。
 *
 * `api:check` 管不着这一层：agent 工具是 pydantic-ai 注册的，不在 OpenAPI 文档里。
 */
describe("工具摘要 · 参数名对得上后端 —— 读的是后端生成的合同", () => {
  const contract = JSON.parse(agentToolsRaw) as Record<string, readonly string[]>;

  /** prd §3 那张句式表上的六个工具。文案的家是那张表，这里只是引用它。 */
  const IN_THE_PRD_TABLE = [
    "search_text",
    "read_chapter",
    "read_setting_card",
    "read_plan_node",
    "read_material",
    "read_timeline",
  ] as const;

  /**
   * 合同里**故意不出句子**的工具，一个名字配一条理由。
   *
   * 往这张表里加名字是一个**决定**，不是把红消掉的手段：加进来等于说「作者看见这个
   * 工具名后面空着是对的」。
   */
  const NO_SENTENCE_ON_PURPOSE: Record<string, string> = {
    propose_text_change:
      "提议类工具。prd §3 的句式表只登记了六个读工具，提议落在表最后一行「未登记 → 只写工具名，后半句留空」；" +
      "它提的那条改动由变更清单那一层完整显示。要给它一句话，先改那张表。",
    propose_description_change: "同 propose_text_change。",
  };

  /**
   * 按**参数名**给一个说得过去的值。表里没有的名字一律喂 `"—"`（一个非空字符串）。
   *
   * 这张表的键是「参数名」不是「工具名」，故意的：它不知道谁读谁，所以它漂不到
   * 「前端以为后端会发什么」那边去。
   */
  function sampleFor(param: string): unknown {
    switch (param) {
      case "keyword":
        return "灯塔";
      case "chapter_ids":
        return ["c1", "c2", "c3"];
      case "chapter_id":
        return "c1";
      case "paragraph_start":
        return 3;
      case "paragraph_end":
        return 9;
      case "at":
        return "t1";
      default:
        return "—";
    }
  }

  const argsFrom = (params: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(params.map((param) => [param, sampleFor(param)]));

  const summaryOf = (name: string, args: Record<string, unknown>): string | null =>
    toolSummary(name, args, lookup, timeLookup);

  it("合同得盖住 prd §3 那张表上的六个工具 —— 空合同会让下面两条静静地全绿", () => {
    // 下面两条都在遍历合同。合同要是空的、或者少了某个工具，它们一条都不会红，
    // 只会一声不吭地跳过去。先把这件事拦住。
    for (const name of IN_THE_PRD_TABLE) {
      expect(Object.keys(contract), `${name} 在 prd §3 的句式表上，却不在合同里`).toContain(name);
    }
    for (const [name, params] of Object.entries(contract)) {
      expect(Array.isArray(params) && params.length > 0, `${name} 在合同里没有参数名单`).toBe(true);
    }
  });

  it("甲 · 合同里的每个参数都得对句子有影响 —— 后端改一个参数名，这里就红", () => {
    // 判定方式是**拿掉它再看句子变不变**，而不是去代码里找那个字符串：
    // 拿掉 `title_or_id` 句子不变，只可能是 `toolSummary` 读的根本不是这个名字。
    //
    // 这条钉的是 `read_chapter` / `search_text` / `read_timeline` 那三支——它们的
    // 参数名散在各自的小函数里，而且少一个参数往往还是出得来句子的（`read_timeline`
    // 丢了 `at` 会退回「读取时间轴」），只比对「有没有句子」抓不住。
    for (const [name, params] of Object.entries(contract)) {
      const full = argsFrom(params);
      const complete = summaryOf(name, full);
      // 整个工具都说不出话：那是「乙」的事，这里不重复报一遍。
      if (complete === null) continue;
      for (const param of params) {
        const dropped = { ...full };
        delete dropped[param];
        expect(
          summaryOf(name, dropped),
          `${name} 的 \`${param}\`：从 args 里拿掉它，句子一个字没变（${complete}）。` +
            `要么 toolSummary 读的不是合同里这个名字（后端改名了？），` +
            `要么这个参数在句式里根本没有位置——后者得先改 prd §3 那张表。`,
        ).not.toBe(complete);
      }
    }
  });

  it("乙 · 合同里的每个工具，要么出得来句子，要么在「故意不出句子」名单上", () => {
    // 这条钉的是**新工具落地时前端不会悄悄留空**，也顺手接住了「甲」漏下的那一类：
    // `read_setting_card` 这种只有一个参数的，参数名一改，整句话就没了——在这里
    // 表现成「合同里有、前端说不出话」。
    for (const [name, params] of Object.entries(contract)) {
      const speaks = summaryOf(name, argsFrom(params)) !== null;
      const excuse = NO_SENTENCE_ON_PURPOSE[name];
      expect(
        speaks,
        speaks
          ? `${name} 在「故意不出句子」名单上，可 toolSummary 认得它——名单和代码对不上了，删掉名单里这一条。`
          : `${name} 在合同里，但 toolSummary 说不出后半句。三种可能，按顺序查：` +
            `(1) 后端改了它的参数名，句式里那个字段取不到值——去合同里核这个工具的参数名；` +
            `(2) 它是新工具，该给它写一句——先改 prd §3 那张表，再加 case；` +
            `(3) 它本来就不该有句子——把它连同理由写进「故意不出句子」名单。`,
      ).toBe(excuse === undefined);
    }
  });

  it("「故意不出句子」名单里不许有合同上没有的名字 —— 那是过期的豁免", () => {
    for (const name of Object.keys(NO_SENTENCE_ON_PURPOSE)) {
      expect(Object.keys(contract), `${name} 已经不在合同里了，删掉它这一条豁免`).toContain(name);
    }
  });
});
