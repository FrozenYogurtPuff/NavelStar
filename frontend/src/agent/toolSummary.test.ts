import { describe, expect, it } from "vitest";
import { basisLine, basisLines, basisSources, FORCED_SKILLS_STEP_ID, toolSummary, withForcedSkills } from "./toolSummary";
// 合同正文，不是 fixture：仓库根 `contracts/` 下那一份由**后端生成**（它 introspect
// pydantic-ai 的注册表），前后端读的是同一个文件。`?raw` 而非 JSON import —— tsconfig
// 没开 resolveJsonModule，先例是 `model.test.ts` 读 `projection-golden.json` 那处。
import agentToolsRaw from "../../../contracts/agent-tools.json?raw";

/** 换得到的那棵作品树：只有 `c1` 一章。 */
const lookup = (chapterId: string): string | null => (chapterId === "c1" ? "第三章" : null);
/** 合章用的三章作品树：三项必须各有不同名字，才能证明顺序与保留项都来自对应 id。 */
const mergeChapterLookup = (chapterId: string): string | null => {
  if (chapterId === "c1") return "第三章";
  if (chapterId === "c2") return "第二章";
  if (chapterId === "c3") return "第一章";
  return null;
};
/** 一棵还没加载出来的作品树：什么都换不到。 */
const noLookup = (): string | null => null;
/** 换得到的那条时间轴：只有 `t1` 一个时刻。 */
const timeLookup = (timePointId: string): string | null =>
  timePointId === "t1" ? "雨夜之后" : null;
/** 一条还没加载出来的时间轴：什么都换不到。 */
const noTimeLookup = (): string | null => null;
/**
 * 一条认得两个时刻的时间轴：`t1` 和 `t2`。
 *
 * 结构族那两句（加 / 挪）里「挂在谁下面」和「排在谁后面」是**两截不同的话**，
 * 两截喂同一个标题的话，句子读起来是「在「雨夜之后」下 · 排在「雨夜之后」之后」，
 * 断言照样过，可真红的时候那条报文没法读。
 */
const twoTimeLookup = (timePointId: string): string | null => {
  if (timePointId === "t1") return "雨夜之后";
  if (timePointId === "t2") return "灯塔熄灭";
  return null;
};
/**
 * 反查得到的那棵作品树：两张概念卡 `k1` / `k5`、一张关系卡 `r1`、两个计划节点
 * `n1` / `n6`、一张资料卡 `m1`。
 *
 * **`n1` 是计划节点**这件事下面要用两次：一次是它自己那句话，一次是判据 7——
 * AI 把它报成 `{"kind": "concept"}`，前缀必须跟着反查走。
 *
 * `k5` 是关系那一族要的第二端：`propose_relation_add` 报的是两端，两端喂同一张卡
 * 的话句子读成「沈砚 ↔ 沈砚」，断言照样过，可真红的时候那条报文没法读。
 * `n6` 是计划树那一族要的叶子，配着下面 `descendantLookup` 的 0 用。
 *
 * `m1` 是**第四族**（124-FE 补的）。它的用处不止「`read_material` 也能查到了」：
 * 读那四支各自只认一族，而「只认一族」这条规矩**必须拿一个真的查得到、但属于别族
 * 的 id 去问**才问得出来——拿一个查不到的词去问，答案跟没过滤时一模一样。所以
 * `m1` 一边是 `read_material` 的正例，一边是另外三支的反例；反过来 `k1` / `n1` 是
 * `read_material` 的反例。
 *
 * **这张表里的标签下面一个都不许当「查不到的词」用**：拿「沈砚」当查不到的词去问，
 * 印出来的「沈砚」到底是原样退回的还是反查回来的，谁也分不出来——那条用例等于什么
 * 都没断。（123-FE 在 `cardLookup` 上踩的就是这个。）查不到的词另挑：「老鸦」、
 * 「入司这一段」、「漕运图」、`01J8ZC`。
 */
const cardLookup = (
  id: string,
): { kind: "concept" | "relation" | "plan.node" | "material" | "note"; label: string } | null => {
  if (id === "k1") return { kind: "concept", label: "沈砚" };
  if (id === "k5") return { kind: "concept", label: "程录事" };
  if (id === "r1") return { kind: "relation", label: "沈砚 →怀疑→ 程录事" };
  if (id === "n1") return { kind: "plan.node", label: "第三幕转折" };
  if (id === "n6") return { kind: "plan.node", label: "当众揭穿" };
  if (id === "m1") return { kind: "material", label: "唐代官制" };
  return null;
};
/** 一棵还没加载出来的作品树：什么都反查不到。 */
const noCardLookup = (): null => null;
/** 换得到的那棵作品树里的节拍：只有 `b5` 一个。 */
const beatLookup = (beatId: string): string | null => (beatId === "b5" ? "未拆的信" : null);
/** 合节拍用的三项查表：名字互不相同，避免顺序或保留项读错仍然碰巧通过。 */
const mergeBeatLookup = (beatId: string): string | null => {
  if (beatId === "b1") return "夜试";
  if (beatId === "b2") return "未拆的信";
  if (beatId === "b3") return "第三拍";
  return null;
};
/** 一棵还没加载出来的作品树：什么节拍都换不到。 */
const noBeatLookup = (): string | null => null;
/**
 * 数得出后代数的那棵计划树：`n1` 底下还挂着两个，`n6` 是叶子（0 个）。
 *
 * **`n6` 给 0、不给 `null`，是这张夹具的整个用处所在。** 「查得到、是个叶子」和
 * 「这个节点已经不在树上」在句子里的结果一样——都不印那块括号——只有分开喂，才说
 * 得清是哪一条规矩在起作用。合并成一个 `0`，「树还没加载出来」从此就没人看得见了。
 *
 * 数的口径是**整棵子树的后代数、不含自己**（对齐后端 `change_set.py` 里
 * `plan.node.remove` 的 `descendants`）。这里只是一张查得到的表：口径本身由接线那
 * 一侧（`VariantAWrite` 的 `subtreeOf(work, node).length - 1`）负责，钉在
 * `margin-panel.test.tsx` 上。
 */
const descendantLookup = (id: string): number | null => {
  if (id === "n1") return 2;
  if (id === "n6") return 0;
  return null;
};
/** 一棵还没加载出来的计划树：一个数都给不出。 */
const noDescendantLookup = (): number | null => null;

/**
 * 「此刻」是哪一刻。`t1` —— 和 `timeLookup` / `twoTimeLookup` 换得出「雨夜之后」的
 * 那个 id 是同一个，所以 `at: "now"` 认对了，屏幕上出的就是那四个字。
 */
const nowT1: string | null = "t1";
/**
 * **没有此刻。** 不是「懒得传」：时间轴上一个确认过的时刻都没有，就是这个状态，
 * 后端 `resolve_at_alias` 在这一支上把 `now` 当 `origin`，这边照抄。
 *
 * 下面绝大多数用例传的是它——那些句子里根本没有 `now`，传谁都一样；传「没有此刻」
 * 顺带钉住一件事：**认 `now` 这条规矩没有顺手动到别的值**。
 */
const noNow: string | null = null;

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
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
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
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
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
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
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
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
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
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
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
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: "5" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: -1 },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "c1", paragraph_end: 1.5 },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
  });

  it("章节名换不到就原样显示 id —— 不留空、不写「未知章节」", () => {
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "01J8ZC", paragraph_start: 5, paragraph_end: 105 },
        noLookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取 01J8ZC 第 6–105 段");
    // 换成空串也算换不到：空串就是留空。
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "01J8ZC" },
        () => "",
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取 01J8ZC");
  });

  it("章节 id 缺了就只留工具名", () => {
    expect(
      toolSummary(
        "read_chapter",
        { paragraph_start: 5 },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "read_chapter",
        { chapter_id: "" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
  });
});

describe("工具摘要 · list_chapters 说的是「看哪一份目录、第几章到第几章」", () => {
  /** 产品里那个 `lookupChapterName` 也认卷 id（`VariantAWrite.tsx`）：这里 `v1` 换得到卷名。 */
  const volumeLookup = (id: string): string | null => (id === "v1" ? "卷一 · 青绫" : null);
  const say = (args: Record<string, unknown>) =>
    toolSummary("list_chapters", args, volumeLookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const basis = (args: Record<string, unknown>) =>
    basisLine("list_chapters", args, volumeLookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("全书第一页：缺省 offset 0、limit 50（同后端）", () => {
    expect(say({})).toBe("读章节目录 · 全书 · 第 1–50 章");
    expect(say({ volume_id: null, offset: 0, limit: 50 })).toBe("读章节目录 · 全书 · 第 1–50 章");
  });

  it("翻页：第几章到第几章跟着 offset / limit 走——作者核「它是不是只看了第一页」就看这一截", () => {
    expect(say({ volume_id: null, offset: 50, limit: 50 })).toBe("读章节目录 · 全书 · 第 51–100 章");
    expect(say({ offset: 25, limit: 25 })).toBe("读章节目录 · 全书 · 第 26–50 章");
  });

  it("某一卷：印卷名；换不到原样印 id", () => {
    expect(say({ volume_id: "v1", offset: 0, limit: 20 })).toBe("读章节目录 · 「卷一 · 青绫」 · 第 1–20 章");
    expect(say({ volume_id: "v9" })).toBe("读章节目录 · 「v9」 · 第 1–50 章");
  });

  it("参数坏了说不出话，不编一句", () => {
    expect(say({ offset: "三" })).toBeNull();
    expect(say({ offset: -1 })).toBeNull();
    expect(say({ limit: 0 })).toBeNull();
    expect(say({ volume_id: 3 })).toBeNull();
  });

  it("「参考了」那一排：全书目录 / 某一卷的目录，不印页码（翻三页是同一样东西）", () => {
    expect(basis({ offset: 0, limit: 50 })).toBe("全书章节目录");
    expect(basis({ offset: 50, limit: 50 })).toBe("全书章节目录");
    expect(basis({ volume_id: "v1" })).toBe("「卷一 · 青绫」章节目录");
  });
});

describe("工具摘要 · read_timeline 的四种 args", () => {
  // 对应 `prd.md` §3 里 `read_timeline` 那张表的四行，一行一条。

  it("没有 at —— 列的是整条时间轴，句子里不出现某一个时刻", () => {
    // 后端 `read_timeline_tool` 的 `at` 是可选的，缺省就是「列出整条时间轴」。
    // 这三种形状说的是同一件事：args 里根本没这个键、显式 `null`、显式 `undefined`。
    for (const args of [{}, { at: null }, { at: undefined }]) {
      expect(
        toolSummary(
          "read_timeline",
          args,
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBe("读取时间轴");
    }
  });

  it("at 是 origin —— 说「初始」，不把三个英文字母印到作者眼前", () => {
    const summary = toolSummary(
      "read_timeline",
      { at: "origin" },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
    expect(summary).toBe("读取时间点 · 初始");
    // 「初始」是作者在时间轴上看见的那两个字；`origin` 是后端的记号，不是文案。
    expect(summary).not.toContain("origin");
  });

  it("at 是一个时刻 id —— 换成标题", () => {
    expect(
      toolSummary(
        "read_timeline",
        { at: "t1" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取时间点 · 雨夜之后");
  });

  it("时刻标题换不到就原样显示 id —— 不留空、不写「未知时刻」", () => {
    expect(
      toolSummary(
        "read_timeline",
        { at: "01J8ZC" },
        lookup,
        noTimeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取时间点 · 01J8ZC");
    // 换成空串也算换不到：空串就是留空。
    expect(
      toolSummary(
        "read_timeline",
        { at: "01J8ZC" },
        lookup,
        () => "",
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取时间点 · 01J8ZC");
  });

  it("at 在场但不是字符串、或是空串 —— 只留工具名，不退回「读取时间轴」", () => {
    // **这一条不能写成 `.not.toBe("读取时间点 · …")`。** 「没有 at」和「at 坏了」在
    // 屏幕上必须是两句不同的话：退回「读取时间轴」等于告诉作者 agent 读了整条轴，
    // 而它其实是去读某一个时刻、args 没存住。
    for (const at of [7, true, [], {}, ""]) {
      expect(
        toolSummary(
          "read_timeline",
          { at },
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBeNull();
    }
  });

  it("真实时刻 id 撞不上 origin —— 靠的是字母表，不是运气", () => {
    // ULID 的字母表是 Crockford base32（`ids.ts`），全大写。大写的 ORIGIN 是一个
    // 合法形状的 id，它必须走查表那一支，不能被那个小写记号顺手认掉。
    expect(
      toolSummary(
        "read_timeline",
        { at: "ORIGIN" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取时间点 · ORIGIN");
  });
});

describe("工具摘要 · read_card（versions） 说的是「哪张卡、看几刻」", () => {
  // 对应 `prd.md` §3 里 `read_card_versions` 那张表的四行，一行一条。
  //
  // 这个工具的后半句**故意不点名是哪几刻**：`at_ids` 常常是十几个 ULID，逐个换成
  // 标题排成一行，那一行会长得盖住整张回合卡；而作者在这一行要认的是「它在翻这张
  // 卡的历史」，不是翻了哪几页。所以句子只报个数。

  it("没有 at_ids —— 说「变过的每一刻」，不留半句空话", () => {
    // 三种形状说的是同一件事：args 里根本没这个键、显式 `null`、显式 `undefined`。
    // 缺省这一支在后端那边是「这张卡自己真的变过的那几刻」，不是「全部时刻」。
    for (const args of [
      { id: "沈砚" },
      { id: "沈砚", version_at_ids: null },
      { id: "沈砚", version_at_ids: undefined },
    ]) {
      expect(summary(args)).toBe("读取设定卡 · 沈砚 · 历次改动 · 变过的每一刻");
    }
  });

  it("空数组和没有 at_ids 是同一句话 —— 不说「0 个时间点」", () => {
    // 「0 个时间点」在屏幕上读起来像「这张卡一次都没变过」，可它其实是「没指定」。
    expect(summary({ id: "沈砚", version_at_ids: [] })).toBe(
      "读取设定卡 · 沈砚 · 历次改动 · 变过的每一刻",
    );
  });

  it("非空数组 —— 报个数，不报是哪几刻", () => {
    expect(summary({ id: "沈砚", version_at_ids: ["t1", "t2", "t3"] })).toBe(
      "读取设定卡 · 沈砚 · 历次改动 · 3 个时间点",
    );
    expect(summary({ id: "沈砚", version_at_ids: ["t1"] })).toBe(
      "读取设定卡 · 沈砚 · 历次改动 · 1 个时间点",
    );
  });

  it("数的是元素个数，不是字符数", () => {
    // 一条长 id 单独装在数组里是 1 个时间点。要是哪天有人把这个参数当字符串读，
    // `.length` 会算出 26，这条当场红。
    expect(summary({ id: "沈砚", version_at_ids: ["01J8ZC0000000000000000000A"] })).toBe(
      "读取设定卡 · 沈砚 · 历次改动 · 1 个时间点",
    );
  });

  it("title_or_id 走反查换成标题，模型报标题就原样留着 —— 和 read_setting_card 同名同义", () => {
    /*
      ~~AI 报的常常就是作者写在卡上的那个标题，原样印出来比「反查不到就留空」有用。~~
      这条注释原先守着的是**今天要改掉的那条规矩**，而且它反驳的是个没人提过的方案：
      `cardLabel` 从来不「反查不到就留空」，它**反查不到就原样退回**。所以「原样印」
      和「走反查」根本不是一对二选一——走反查之后，模型报标题的那几次一个字都不会变，
      只有模型报 id 的那几次从一串裸 ULID 变成人话。

      「和 `read_setting_card` 同名同义」这半句仍然成立，而且比原先更硬：这一支的前半
      句现在就是从 `cardTitleSummary` 取的，和那三支同一条路。
    */
    // 查得到的 id —— 印现在的标题。
    expect(summary({ id: "k1", version_at_ids: ["t1"] })).toBe("读取设定卡 · 沈砚 · 历次改动 · 1 个时间点");
    // 查不到的词（模型直接写标题，一轮里多数是这种）—— 原样留着，不留空。
    expect(summary({ id: "01J8ZC", version_at_ids: ["t1"] })).toBe(
      "读取设定卡 · 01J8ZC · 历次改动 · 1 个时间点",
    );
  });

  it("认的是设定卡那一族 —— 计划节点的 id 当查不到，退回原样", () => {
    // 后端这一支和 `read_setting_card` 查的是同一张 `_cards`，`nodes` 那张它不看：
    // 报一个计划节点的 id 进来，后端那一次**什么都没查到**（而且不抛，照样记进本轮）。
    // 这一行印出「第三幕转折」等于替它说了一件没发生的事。
    //
    // **`n1` 必须是查得到的**——下面第一句就是这条用例的地基：拿一个压根查不到的 id
    // 来问，过滤在不在都印原样，这条等于什么都没断。
    expect(cardLookup("n1")).not.toBeNull();
    expect(summary({ id: "n1", version_at_ids: ["t1"] })).not.toContain("第三幕转折");
    expect(summary({ id: "n1", version_at_ids: ["t1"] })).toBe(
      "读取设定卡 · n1 · 历次改动 · 1 个时间点",
    );
    // 关系卡**在**这一族里（界面上概念和关系合称「设定卡」，后端也同一张表）。
    expect(summary({ id: "r1", version_at_ids: ["t1"] })).toBe(
      "读取设定卡 · 沈砚 →怀疑→ 程录事 · 历次改动 · 1 个时间点",
    );
  });

  it("at_ids 在场但不是数组 —— 只留工具名，不退回「变过的每一刻」", () => {
    // **不能写成 `.not.toBe("… · 3 个时间点")`。** 「没指定」和「指定了但 args 没存
    // 住」在屏幕上必须是两句不同的话：退回「变过的每一刻」等于告诉作者 agent 翻了
    // 整张卡的历史，而它其实是去翻某几刻、参数坏了。
    for (const atIds of [3, "t1", true, {}, { 0: "t1" }]) {
      expect(summary({ id: "沈砚", version_at_ids: atIds })).toBeNull();
    }
  });

  it("title_or_id 缺了、不是字符串、或是空串 —— 只留工具名", () => {
    expect(summary({ version_at_ids: ["t1"] })).toBeNull();
    expect(summary({ id: "", version_at_ids: ["t1"] })).toBeNull();
    expect(summary({ id: 7, version_at_ids: ["t1"] })).toBeNull();
  });

  function summary(args: Record<string, unknown>): string | null {
    return toolSummary(
      "read_card",
      // T7 R3：历次改动那一截由 `include` 点名（四个读卡工具合成一个之后）。
      { include: ["versions"], ...args },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
  }
});

describe("工具摘要 · 卡 / 计划节点 / 资料那三行走反查", () => {
  /*
    这三支原先走 `echoSummary`：`title_or_id` **原样印**。模型报标题的那几次看着没
    事，报 id 的那几次屏幕上就是一串裸 ULID——而作者在这一行要认的就是「它翻的是哪
    张卡」。走 `cardLabel` 之后：**查得到印现在的标题，查不到原样退回那个词**，所以
    报标题的那几次一个字都不会变。

    **三支各写各的，不合并成一条 `it.each`。** 它们是三条各自的接线；一条大用例同时
    盖三支，断一支它也红，可红的时候没人知道断的是哪一支。（同一个亏这仓库吃过：
    120-BE 那条硬编 4 键的 `expected`。）`read_card_versions` 是第四支，它的那条在上
    面它自己的 describe 里。

    底下 `四支各认各的族` 那条是**例外，而且是有意的**：它断的不是三条接线，是**一条
    规矩**（别族的 id 当查不到）在三支上各走一遍。规矩只有一条，报文里那一行 `name`
    就够指出是哪一支断的；拆成三条只会让同一段话抄三遍，改规矩时漏改一条。
  */

  it("read_setting_card —— 查得到的 id 换成现在的标题", () => {
    expect(summary("read_card", { id: "k1" })).toBe("读取设定卡 · 沈砚");
  });

  it("read_setting_card —— 关系卡同样换，界面上这两样合称「设定卡」", () => {
    expect(summary("read_card", { id: "r1" })).toBe(
      "读取设定卡 · 沈砚 →怀疑→ 程录事",
    );
  });

  it("read_plan_node —— 查得到的 id 换成现在的标题", () => {
    expect(summary("read_plan_node", { title_or_id: "n1" })).toBe("读取计划节点 · 第三幕转折");
  });

  it("read_material —— 查得到的资料卡 id 换成现在的标题", () => {
    /*
      ~~资料卡**注定**反查不到：`LookupCardLabel` 只认概念、关系、计划节点三种（照
      `design.md` §4.3），没有第四种。所以这一支功能上是空转——今天它的行为和原样回
      显一个字不差，**除了下面这一句**。

      `cardLabel` 只按 id 查、不看 `kind`，于是一次 `read_material` 把 `title_or_id`
      报成一张概念卡的 id，这里会拿概念卡的标题回来。**这不是想要的输出，是写下来的
      代价**：「根据」那一侧一直就是这样，两侧一致比两侧各错一种好。

      这一句同时是这一支**唯一**能被变异抓住的地方：把这一支退回原样回显，红的只有
      它。所以别为了「看着更对」把它删了——删掉之后这一支的接线断了不会有人喊。
      按 `kind` 过滤是另一条路，没走：过滤等于让这一支永远不查，那就既没治错位、又把
      接线变成一段没有任何变异抓得住的死码。~~

      上面整段被 124-FE 推翻了。「过滤等于让这一支永远不查」成立的前提是
      `LookupCardLabel` 没有资料这一族——而那是个**可以补的**前提，补掉之后（`kind`
      多了 `"material"`，接线在 `VariantAWrite.tsx` 的 `planWork.materials` 那一支）
      这一支既真的查得到，也真的查不到，两边都有变异抓得住。至于「两侧一致比两侧各错
      一种好」：那半句是对的，但它只说明两侧要**一起**改，从来不说明错位可以留着。
      错位那一条现在写在下面 `四支各认各的族` 里。
    */
    expect(summary("read_material", { title_or_id: "m1" })).toBe("读取参考资料 · 唐代官制");
  });

  it("三支都是「查不到就原样退回」，不是「查不到就留空」", () => {
    // 一轮里多数调用是这一支：`title_or_id` 里模型直接写的就是作者写在卡上的标题。
    // 走反查之后这几句**一个字都不变**——这一条就是「只在今天印得最糟的那几次有
    // 变化」那句话的判据。
    //
    // 这三个词一个都不在 `cardLookup` 里（「唐代官制」现在是 `m1` 的标签，从这里
    // 挪走了，换成「漕运图」）：拿查表里有的标签当「查不到的词」，印出来的那几个字
    // 是原样退回的还是反查回来的，分不出来。
    expect(summary("read_card", { id: "老鸦" })).toBe("读取设定卡 · 老鸦");
    expect(summary("read_plan_node", { title_or_id: "入司这一段" })).toBe(
      "读取计划节点 · 入司这一段",
    );
    expect(summary("read_material", { title_or_id: "漕运图" })).toBe("读取参考资料 · 漕运图");
  });

  it("四支各认各的族 —— 别族的 id 当查不到，退回原样显示那个词", () => {
    /*
      这一单真正治的那件事。后端那四支查的是**三张不同的表**（`agent_tools.py`）：
      设定卡那两支查 `_cards`、`read_plan_node` 查 `nodes`、`read_material` 查
      `materials`。**四支查不到的时候都不抛**——回一个 `found: False` 的 dict，而不抛
      就一定被记进本轮，`CollabThread` 照着 args 把这一行印出来。于是「后端那一次其实
      什么都没找到」在屏幕上唯一的痕迹就是这一行；它印出一张**别族**卡现在的标题
      （`read_material` 报了 `k1` → 「读取参考资料 · 沈砚」），比印一串 id 更糟——它看
      起来像查到了。

      **每一行的第一句是这条用例的地基**：喂进去的 id 必须真的查得到、而且查到的是
      别族。拿一个压根查不到的 id 来问，过滤在不在都印原样，这一条就退化成了上面那条
      「查不到就原样退回」的复读。

      判据：把 `toolSummary` 那三支（外加 `readCardVersionsSummary`）里的族参数去掉，
      这一条红。
    */
    for (const [name, id, otherKind, otherLabel, expected] of [
      ["read_card", "n1", "plan.node", "第三幕转折", "读取设定卡 · n1"],
      ["read_card", "m1", "material", "唐代官制", "读取设定卡 · m1"],
      ["read_plan_node", "k1", "concept", "沈砚", "读取计划节点 · k1"],
      ["read_plan_node", "m1", "material", "唐代官制", "读取计划节点 · m1"],
      ["read_material", "k1", "concept", "沈砚", "读取参考资料 · k1"],
      ["read_material", "n1", "plan.node", "第三幕转折", "读取参考资料 · n1"],
    ] as const) {
      // `read_card` 的那一格叫 `id`，另两支仍是 `title_or_id`（T7 R3 没动它们）。
      const args = name === "read_card" ? { id } : { title_or_id: id };
      expect(cardLookup(id)).toEqual({ kind: otherKind, label: otherLabel });
      expect(summary(name, args)).not.toContain(otherLabel);
      expect(summary(name, args)).toBe(expected);
    }
  });

  it("同族的 id 照样换 —— 族过滤不是把反查整个关掉", () => {
    // 上一条只断了「别族不认」。少了这一条，把 `cardLabel` 改成永远退回 `id`
    // （四支全都不查了）上一条照样全绿——那是这一单最容易走反的一步。
    expect(summary("read_card", { id: "k1" })).toBe("读取设定卡 · 沈砚");
    expect(summary("read_card", { id: "r1" })).toBe(
      "读取设定卡 · 沈砚 →怀疑→ 程录事",
    );
    expect(summary("read_plan_node", { title_or_id: "n6" })).toBe("读取计划节点 · 当众揭穿");
    expect(summary("read_material", { title_or_id: "m1" })).toBe("读取参考资料 · 唐代官制");
  });

  it("title_or_id 缺了、不是字符串、或是空串 —— 只留工具名", () => {
    // 反查这一层不吃掉 `requiredString` 那道闸：`读取设定卡 · ` 后面空着，和编一句
    // 话一样是在假装知道。
    for (const name of ["read_card", "read_plan_node", "read_material"]) {
      expect(summary(name, {})).toBeNull();
      expect(summary(name, { id: "" })).toBeNull();
      expect(summary(name, { id: 7 })).toBeNull();
    }
  });

  function summary(name: string, args: Record<string, unknown>): string | null {
    return toolSummary(
      name,
      args,
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
  }
});

describe("工具摘要 · read_context_list 说的是「重算哪一处的清单」", () => {
  // 对应 `prd.md` §3 里 `read_context_list` 那张逐格表：章是必填，节拍 / 选区 /
  // 此刻三格各自「在场就说、缺了整段不出现」。
  //
  // 焦点在合同里是**摊平的一对** `chapter_id` / `beat_id`，所以句子也是摊平的两
  // 段，不是「第三章 > 未拆的信」这种路径。

  it("四格齐全 —— 章、节拍、选区、此刻，按这个顺序", () => {
    // 顺序是句子的一部分：把「此刻」挪到最前面，这条当场红。
    expect(
      summary({
        chapter_id: "c1",
        beat_id: "b5",
        selection: "名册上第三十七行被墨点过",
        at: "t1",
      }),
    ).toBe("重算上下文清单 · 第三章 · 「未拆的信」这一节拍 · 「名册上第三十七行被墨点过」 · 在「雨夜之后」");
  });

  it("只有章 —— 后面三段一段都不出现", () => {
    // 三种形状说的是同一件事：键不在、显式 `null`、显式 `undefined`。
    for (const rest of [
      {},
      { beat_id: null, selection: null, at: null },
      { beat_id: undefined, selection: undefined, at: undefined },
    ]) {
      expect(summary({ chapter_id: "c1", ...rest })).toBe("重算上下文清单 · 第三章");
    }
  });

  it("章级焦点 —— 没有节拍，选区和此刻照说", () => {
    expect(summary({ chapter_id: "c1", selection: "青绫纸", at: "t1" })).toBe(
      "重算上下文清单 · 第三章 · 「青绫纸」 · 在「雨夜之后」",
    );
  });

  it("章名换不到就原样显示 id —— 不留空、不写「未知章节」", () => {
    expect(summary({ chapter_id: "01J8ZC", beat_id: "b5" })).toBe(
      "重算上下文清单 · 01J8ZC · 「未拆的信」这一节拍",
    );
  });

  it("节拍标题换不到就原样显示 id —— 和另外三个查表同一条规矩", () => {
    expect(summary({ chapter_id: "c1", beat_id: "b9" })).toBe(
      "重算上下文清单 · 第三章 · 「b9」这一节拍",
    );
    // 换成空串也算换不到：空串就是留空。
    expect(
      toolSummary(
        "read_context_list",
        { chapter_id: "c1", beat_id: "b9" },
        lookup,
        timeLookup,
        cardLookup,
        () => "",
        descendantLookup,
        noNow,
      ),
    ).toBe("重算上下文清单 · 第三章 · 「b9」这一节拍");
  });

  it("选区截到 12 个字，末尾补一个 …，换行先压成空格", () => {
    // 和 `propose_text_change` 的 `exact_text` 同一套 `clipAnchor`：选中的往往
    // 是整段。第 13 个字起不该出现在这一行里。
    const summarised = summary({
      chapter_id: "c1",
      selection: "名册上第三十七行被墨点过，\n  墨迹压着那个名字",
    });
    expect(summarised).toBe("重算上下文清单 · 第三章 · 「名册上第三十七行被墨点过…」");
    expect(summarised).not.toContain("\n");
    expect(summarised).not.toContain("墨迹压着");
  });

  it("at 是 origin —— 说「初始」，不把三个英文字母印到作者眼前", () => {
    // 和 `read_timeline` 同一条：`origin` 是后端的记号，「初始」才是作者看见的字。
    const summarised = summary({ chapter_id: "c1", at: "origin" });
    expect(summarised).toBe("重算上下文清单 · 第三章 · 在「初始」");
    expect(summarised).not.toContain("origin");
  });

  it("没有 at —— 整段不出现，**不说「初始」**", () => {
    // 这一条和 `propose_description_change` 的 `at` 不一样，别照搬。上一版给的两条
    // 理由今天都不成立，逐条记在这里：
    //
    // - 那边缺省不是「后端写死的初始版本」——`agent_tools.py` 的
    //   `propose_description_change` 里 `at is None` 当场抛 `InvalidTarget`。
    // - 说这个工具的后端尚未落地也不对——`read_context_list` 早就落地了，它 `at` 缺省
    //   时传给 `build_context_list` 的是 `None`，而在那一层 `None` 和 `"origin"` 是同
    //   一件事（都是初始）。
    //
    // **所以缺省这一支面板上该不该印「初始」，正在等作者定。** 断言先按今天的行为
    // 钉住：整段不出现。裁决下来再改这一条，别顺手改。
    const summarised = summary({ chapter_id: "c1", beat_id: "b5" });
    expect(summarised).toBe("重算上下文清单 · 第三章 · 「未拆的信」这一节拍");
    expect(summarised).not.toContain("初始");
  });

  it("时刻标题换不到就原样显示 id", () => {
    expect(summary({ chapter_id: "c1", at: "01J8ZC" })).toBe(
      "重算上下文清单 · 第三章 · 在「01J8ZC」",
    );
  });

  it("chapter_id 不是字符串、或是空串 —— 只留工具名；缺了却给了节拍，也只留工具名", () => {
    // ~~焦点没有章就没有落点~~——2026-10-01 起章不填就是整本书（下一条）。坏了的照旧只留工具名：空串、数字是
    // 「给了但没存住」，不当成缺省悄悄说「整本书」。节拍离了章没有着落，章不填却给了节拍，说不清是哪儿。
    expect(summary({ beat_id: "b5", selection: "青绫纸", at: "t1" })).toBeNull();
    expect(summary({ chapter_id: "" })).toBeNull();
    expect(summary({ chapter_id: 7 })).toBeNull();
  });

  it("chapter_id 不填 —— 重算的是整本书那一份（书里还没有章的时候）", () => {
    // 后端 `read_context_list` 的 `chapter_id` 2026-10-01 起可缺省：不填就是整本书，空书上模型没有章 id 可给。
    for (const rest of [{}, { chapter_id: null }, { chapter_id: undefined }]) {
      expect(summary(rest)).toBe("重算上下文清单 · 全书"); // ~~整本书~~：作者 11-15「「整本书」->「全书」」（`WHOLE_BOOK`）
    }
    expect(summary({ chapter_id: null, selection: "青绫纸", at: "t1" })).toBe(
      "重算上下文清单 · 全书 · 「青绫纸」 · 在「雨夜之后」",
    );
  });

  it("三个可缺省的格子在场但坏了 —— 只留工具名，不当成缺省悄悄跳过", () => {
    // **这三条不能写成「掉这一段、别的照说」。** 「作者没选中什么」和「选中了但
    // args 没存住」在屏幕上是两句话：后者悄悄降级成前者，作者会以为 agent 真的是
    // 按整章重算的，而它其实带着一段选区去了、只是没送到。
    for (const broken of [
      { beat_id: 7 },
      { beat_id: "" },
      { beat_id: ["b5"] },
      { selection: 7 },
      { selection: "" },
      { at: 7 },
      { at: "" },
      { at: {} },
    ]) {
      expect(summary({ chapter_id: "c1", ...broken })).toBeNull();
    }
  });

  function summary(args: Record<string, unknown>): string | null {
    return toolSummary(
      "read_context_list",
      args,
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
  }
});

describe("工具摘要 · 判据 5 · 摘要不是 JSON", () => {
  it("read_chapter 那次调用出的是句子，不出现 `paragraph_start`", () => {
    const summary = toolSummary(
      "read_chapter",
      { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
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
      ["search_manuscript", { query: "灯塔", chapter_ids: null }, "搜索「灯塔」"],
      ["search_manuscript", { query: "灯塔", chapter_ids: ["c1", "c2", "c3"] }, "在 3 章里搜索「灯塔」"],
      // 第 2f 步删了 semantic 那一档（作者 10-26）：删之前那几轮老记录里带着 `mode: "semantic"` 的，也印关键词这一句，不再说~~「按意思找了「…」」~~。
      ["search_manuscript", { query: "灯塔", mode: "semantic" }, "搜索「灯塔」"],
      ["search_manuscript", { query: "灯塔", mode: "semantic", chapter_ids: ["c1"] }, "在 1 章里搜索「灯塔」"],
      ["read_card", { id: "沈砚" }, "读取设定卡 · 沈砚"],
      ["read_plan_node", { title_or_id: "第三幕转折" }, "读取计划节点 · 第三幕转折"],
      ["read_material", { title_or_id: "灯塔史料" }, "读取参考资料 · 灯塔史料"],
    ];
    for (const [name, args, expected] of cases) {
      const summary = toolSummary(
        name,
        args,
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      );
      expect(summary).toBe(expected);
      for (const key of Object.keys(args)) expect(summary).not.toContain(key);
    }
  });

  it("search_text 的 chapter_ids 空与非空是两句话", () => {
    expect(
      toolSummary(
        "search_manuscript",
        { query: "灯塔" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("搜索「灯塔」");
    expect(
      toolSummary(
        "search_manuscript",
        { query: "灯塔", chapter_ids: [] },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("搜索「灯塔」");
    expect(
      toolSummary(
        "search_manuscript",
        { query: "灯塔", chapter_ids: ["c1"] },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("在 1 章里搜索「灯塔」");
  });

  it("句式里要填的字段缺了就只留工具名 —— 后半句空着和编一句话一样是假装知道", () => {
    expect(
      toolSummary(
        "search_manuscript",
        { chapter_ids: ["c1"] },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "read_card",
        {},
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "read_plan_node",
        { title_or_id: 7 },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "read_material",
        { title_or_id: "" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
  });
});

/**
 * 提议那两个工具的句子说的是**这一笔提在哪儿**（定位），不是**它提成什么**（内容）。
 * 新正文、新描述、理由都不进这一行——那三样由变更清单那一格完整显示，塞进摘要行，
 * 一轮三笔提议就是三行长文。这条界线由本文件最后那个 `PARAM_NOT_IN_SENTENCE` 钉住。
 */
describe("工具摘要 · propose_text_change 印的是「提在哪儿」", () => {
  const propose = (extra: Record<string, unknown>): string | null =>
    toolSummary(
      "propose_text_change",
      // T7 R2 起这个工具也带 `action`；锚点那条老路是 `replace_exact`。
      { chapter_id: "c1", action: "replace_exact", new_text: "灯塔早就灭了", rationale: "前后对不上", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("章节名 + 锚点 —— 同一章的三笔提议靠锚点才分得开", () => {
    // 只印章节名的话，同一章的三笔提议在屏幕上是三行一模一样的字。
    expect(propose({ exact_text: "灯塔灭了" })).toBe("正文修改 · 第三章 · 「灯塔灭了」");
  });

  it("提的**内容**不进这一行 —— 新正文和理由都不出现", () => {
    const summary = propose({ exact_text: "灯塔灭了" });
    expect(summary).not.toContain("灯塔早就灭了");
    expect(summary).not.toContain("前后对不上");
  });

  it("章节名换不到就原样显示 id —— 和 read_chapter 同一条规矩", () => {
    expect(
      toolSummary(
        "propose_text_change",
        { chapter_id: "01J8ZC", exact_text: "灯塔灭了", new_text: "x", rationale: "y" },
        noLookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("正文修改 · 01J8ZC · 「灯塔灭了」");
  });

  it("章节 id 或锚点缺了、不是字符串、是空串 —— 只留工具名", () => {
    expect(propose({})).toBeNull();
    expect(propose({ exact_text: "" })).toBeNull();
    expect(propose({ exact_text: 7 })).toBeNull();
    expect(
      toolSummary(
        "propose_text_change",
        { exact_text: "灯塔灭了", new_text: "x", rationale: "y" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "propose_text_change",
        { chapter_id: "", exact_text: "灯塔灭了", new_text: "x", rationale: "y" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
  });

  it("锚点超过 12 个字就截断，末尾补一个 `…` —— 第 13 个字必须落在句子外面", () => {
    // 阈值放宽（12 → 40 之类）等于把锚点全文照印，一行摘要会被一整段正文撑开。
    // 所以这一条**同时**钉两件事：结尾确实是那个省略号，且第 13 个字不在句子里。
    const anchor = "一二三四五六七八九十甲乙丙";
    const thirteenth = Array.from(anchor)[12];
    const summary = propose({ exact_text: anchor });

    expect(summary).toMatch(/…」$/);
    expect(summary).not.toContain(thirteenth);
    // 省略号是**一个字符** `…`（U+2026），不是三个点。
    expect(summary).not.toContain("...");
    expect(summary).toBe("正文修改 · 第三章 · 「一二三四五六七八九十甲乙…」");
  });

  it("截断按「字」数，不按 UTF-16 —— 截出来的最后一个字不许是半个", () => {
    // 中文在 UTF-16 里多数是一个 code unit，表情和一部分生僻字是两个。按
    // `s.slice(0, 12)` 截，边界落在代理对中间时会切出一个孤立的高位代理，
    // 屏幕上就是半个乱码方块。
    //
    // 这条锚点是特意配的：一个 BMP 字 + 14 个代理对字符 = 15 个字（要截），而
    // 前 12 个字占 23 个 code unit —— `s.slice(0, 12)` 的边界正好落在第 6 个
    // 表情的中间。
    const anchor = `甲${"🌊".repeat(14)}`;
    expect(Array.from(anchor).length).toBe(15);
    expect(anchor.length).toBe(29);

    const summary = propose({ exact_text: anchor });
    // 孤立的高位代理（D800–DBFF 后面没跟低位代理）——它不是任何一个字。
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(summary ?? "")).toBe(false);
    expect(summary).toBe(`正文修改 · 第三章 · 「甲${"🌊".repeat(11)}…」`);
  });

  it("锚点里的换行、制表符先压成一个空格 —— 单行布局里塞进真换行会撞坏排版", () => {
    expect(propose({ exact_text: "灯塔灭了\n那一夜" })).toBe("正文修改 · 第三章 · 「灯塔灭了 那一夜」");
    expect(propose({ exact_text: "灯塔\t\t灭了" })).toBe("正文修改 · 第三章 · 「灯塔 灭了」");
    // 压完再数长度：压之前是 13 个字符，压完是 9 个字，不该被截。
    expect(propose({ exact_text: "灯塔灭了\n\n\n\n\n那一夜" })).toBe(
      "正文修改 · 第三章 · 「灯塔灭了 那一夜」",
    );
  });
});

describe("工具摘要 · propose_card（set_fields，C2）印的是「哪张卡、从哪一刻起、改哪几格」", () => {
  const fields = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_card",
      { action: "set_fields", id: "k1", at: "t1", fields: { 境界: "金丹", 阵营: "反派" }, rationale: "入司夜之后", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("概念卡：类名、卡名、从哪一刻起、字段名照模型给的先后；值不印（那是内容，卡上逐格摆着前后）", () => {
    expect(fields()).toBe("概念字段修改 · 沈砚 · 从「雨夜之后」起的字段：境界、阵营");
    expect(fields()).not.toContain("金丹");
  });

  it("最初那一份：说「最初那一份」，不说「从「初始」起」", () => {
    expect(fields({ at: "origin" })).toBe("概念字段修改 · 沈砚 · 最初那一份的字段：境界、阵营");
  });

  it("关系卡类名跟着卡的真身走；查不到的卡、查不到的时刻原样摆 id", () => {
    expect(fields({ id: "r1", fields: { 信任: "低" } })).toBe("关系字段修改 · 沈砚 →怀疑→ 程录事 · 从「雨夜之后」起的字段：信任");
    expect(fields({ id: "01J8ZC", at: "t9" })).toBe("概念字段修改 · 01J8ZC · 从「t9」起的字段：境界、阵营");
  });

  it("fields 不是一张「字段名 → 值」的表、或者一格都没有：整句退回工具名，不编半句", () => {
    for (const bad of [undefined, null, "境界", ["境界"], {}]) {
      expect([bad, fields({ fields: bad })]).toEqual([bad, null]);
    }
  });
});

describe("工具摘要 · 设定卡的分类（propose_card_category，D，作者 10-14）", () => {
  // 分类名借章名那一条查（接线那一侧查得到分类名，同卷名）：这里 `cat-p` 是「人物」。
  const categoryLookup = (id: string): string | null => (id === "cat-p" ? "人物" : id === "cat-q" ? "地点" : null);
  const say = (args: Record<string, unknown>): string | null =>
    toolSummary("propose_card_category", { rationale: "因为", ...args }, categoryLookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("七种动作各说各的：新建说哪一类、叫什么、带了什么；改名「原名 → 新名」；挪动排到谁后面；删除；改设置说改的是哪一样", () => {
    expect(
      say({
        action: "add",
        kind: "concept",
        name: "法器",
        description: "拿在手里用的东西，写清来历和用法",
        template: "来历：\n用法：",
        fields: [{ name: "品阶", type: "single", options: ["下品", "上品"] }, { name: "主人", type: "text" }],
      }),
    ).toBe("分类新增 · 概念分类「法器」 · 描述「拿在手里用的东西，写清来」 · 正文模板「来历：\n用法：」 · 字段：品阶、主人");
    expect(say({ action: "add", kind: "relation", name: "师徒" })).toBe("分类新增 · 关系分类「师徒」");
    expect(say({ action: "rename", id: "cat-p", name: "角色" })).toBe("分类修改 · 「人物」→「角色」");
    expect(say({ action: "move", id: "cat-p", after_id: "cat-q" })).toBe("分类移动 · 「人物」排到「地点」后面");
    expect(say({ action: "move", id: "cat-p", after_id: null })).toBe("分类移动 · 「人物」排到最前");
    expect(say({ action: "remove", id: "cat-q" })).toBe("分类删除 · 「地点」");
    expect(say({ action: "set_description", id: "cat-p", description: "" })).toBe("分类设置修改 · 「人物」 · 清掉描述");
    expect(say({ action: "set_template", id: "cat-p", template: "外貌：" })).toBe("分类设置修改 · 「人物」 · 正文模板改成「外貌：」");
    expect(say({ action: "set_template", id: "cat-p", template: "" })).toBe("分类设置修改 · 「人物」 · 去掉正文模板");
    expect(say({ action: "set_fields", id: "cat-p", fields: [{ name: "境界", type: "single", options: ["练气"] }] })).toBe(
      "分类设置修改 · 「人物」 · 字段换成：境界",
    );
    expect(say({ action: "set_fields", id: "cat-p", fields: [] })).toBe("分类设置修改 · 「人物」 · 去掉全部字段");
  });

  it("查不到名字的分类不印编号：说「书里没有的一个分类」", () => {
    expect(say({ action: "remove", id: "01M4XG9MBKXHPRZTNFA4900001" })).toBe("分类删除 · 书里没有的一个分类");
  });

  it("该给的没给、形状认不出：整句退回工具名，不编半句", () => {
    expect(say({ action: "add", kind: "note", name: "法器" })).toBeNull();
    expect(say({ action: "add", kind: "concept", name: " " })).toBeNull();
    expect(say({ action: "rename", id: "cat-p" })).toBeNull();
    expect(say({ action: "set_fields", id: "cat-p", fields: { 境界: "金丹" } })).toBeNull();
    expect(say({ action: "set_fields", id: "cat-p", fields: [{ type: "text" }] })).toBeNull();
    expect(say({ action: "set_description", id: "cat-p" })).toBeNull();
    expect(say({ action: "rename_all", id: "cat-p" })).toBeNull();
  });
});

describe("工具摘要 · 故事线的作用描述 / 节点模板、节点和关系的字段值（C2 B 步）", () => {
  const say = (name: string, args: Record<string, unknown>): string | null =>
    toolSummary(name, args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const line = (extra: Record<string, unknown>) =>
    say("propose_story_line", { id: null, title: null, color: null, after_id: null, rationale: "因为", ...extra });

  it("新建故事线：带预设模板说预设名、带字段表说「自定义」+ 字段名，作用描述截前十几个字；都不带就和从前一样", () => {
    expect(line({ action: "add", title: "情绪线", template: "情绪折线", description: "记每一章读者的情绪起落和它的作用" })).toBe(
      "故事线新增 · 「情绪线」 · 节点模板「情绪折线」 · 作用「记每一章读者的情绪起落和」",
    );
    expect(
      line({ action: "add", title: "期待", template: [{ name: "方向", type: "single", options: ["上", "下"] }, { name: "作用", type: "text" }] }),
    ).toBe("故事线新增 · 「期待」 · 节点模板自定义（方向、作用）");
    expect(line({ action: "add", title: "主线", template: null, description: null })).toBe("故事线新增 · 「主线」");
    // 空表、空描述：没有模板、没有描述，不说一句空的。
    expect(line({ action: "add", title: "主线", template: [], description: "  " })).toBe("故事线新增 · 「主线」");
  });

  it("改已有线的设置：换模板 / 去掉模板 / 改作用描述 / 清掉作用描述，各说各的；该给的没给退回工具名", () => {
    expect(line({ action: "set_template", id: "l1", template: "期待账" })).toBe("故事线设置修改 · 「l1」 · 节点模板换成「期待账」");
    expect(line({ action: "set_template", id: "l1", template: [] })).toBe("故事线设置修改 · 「l1」 · 去掉节点模板");
    expect(line({ action: "set_template", id: "l1", template: [{ name: "阶段", type: "single", options: ["埋"] }] })).toBe(
      "故事线设置修改 · 「l1」 · 节点模板换成自定义（阶段）",
    );
    expect(line({ action: "set_description", id: "l1", description: "期待账：记每个期待的埋和兑现" })).toBe(
      "故事线设置修改 · 「l1」 · 作用描述改成「期待账：记每个期待的埋和」",
    );
    expect(line({ action: "set_description", id: "l1", description: "" })).toBe("故事线设置修改 · 「l1」 · 清掉作用描述");
    expect(line({ action: "set_template", id: "l1", template: null })).toBeNull();
    expect(line({ action: "set_description", id: "l1", description: null })).toBeNull();
    // 卷那一族没有这两种动作。
    expect(say("propose_volume", { action: "set_template", id: "v1", template: "情绪折线" })).toBeNull();
  });

  it("计划节点：新建带字段说字段名（值不印），改字段值说哪个节点、哪几格；fields 不成形退回工具名", () => {
    const node = (extra: Record<string, unknown>) =>
      say("propose_plan_node", { line_id: "l1", parent_id: null, after_id: null, title: "转折", rationale: "因为", ...extra });
    expect(node({ action: "add", fields: { 方向: "↘ 下行", 作用: "铺垫" } })).toBe(
      "计划节点新增 · 转折 · 在最外层 · 排在最前 · 字段：方向、作用",
    );
    expect(node({ action: "add", fields: { 方向: "↘ 下行" } })).not.toContain("下行");
    expect(node({ action: "add" })).toBe("计划节点新增 · 转折 · 在最外层 · 排在最前");
    expect(node({ action: "set_fields", id: "n1", fields: { 作用: "转折" } })).toBe("计划节点修改 · 第三幕转折 · 改字段：作用");
    for (const bad of [undefined, null, "作用", ["作用"], {}]) {
      expect([bad, node({ action: "set_fields", id: "n1", fields: bad })]).toEqual([bad, null]);
    }
  });

  it("新建关系带字段说字段名", () => {
    expect(say("propose_relation", { action: "add", a_id: "k1", b_id: "k5", fields: { 信任: "低" } })).toBe(
      "关系新增 · 沈砚 ↔ 程录事 · 字段：信任",
    );
  });
});

describe("工具摘要 · propose_card（set_description）/ propose_plan_node（edit_body）", () => {
  /*
    **T7 R2 把 `propose_description_change` 按目标拆成了两个工具。** 原来那一族有一整套
    「前缀由反查决定」的判据——AI 报的 `target.kind` 不可信，得拿 id 反查是卡还是节点，
    报错了还要以反查到的为准。

    **那些判据连同它们守的那件事一起没了**，不是被删掉不管了：拆开之后「这一笔改的是卡
    还是计划节点」由**工具名**说死（`propose_card` / `propose_plan_node`），没有一张开放的
    目标表可猜，也就不存在「猜错」这回事。T7 对照表里那一句「不再用一张开放目标表同时猜
    卡片和计划节点」说的就是这件事。

    留下来的是拆开之后仍然成立的那几条：印什么、查不到怎么退、缺 id 怎么办。
  */
  const card = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_card",
      { action: "set_description", id: "k1", description: "他不再信任何人", rationale: "第三章那段之后", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
  const node = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_plan_node",
      { action: "edit_body", id: "n1", body: "他不再信任何人", rationale: "第三章那段之后", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("概念卡 —— 印标题", () => {
    expect(card()).toBe("概念描述修改 · 沈砚 · 在「初始」");
  });

  it("关系卡 —— 印的是「沈砚 →怀疑→ 程录事」那个形状", () => {
    // 关系卡没有标题。这一串由 `relationLabel` 出，反查那一侧给过来——摘要这一层
    // 不认识 `Work`，也就不可能在这里重写一份、让同一张卡在两处叫两个名字。
    expect(card({ id: "r1" })).toBe("关系描述修改 · 沈砚 →怀疑→ 程录事 · 在「初始」");
  });

  it("计划节点 —— 另一句前缀，而且**不提时刻**", () => {
    // 计划节点的描述不随时间分版。印一句「在「…」」等于替它说了一件不会发生的事。
    // 喂一个 `at` 进去也不许冒出来——这一句就是这一条的全部意思。
    expect(node({ at: "t1" })).toBe("计划节点描述修改 · 第三幕转折");
  });

  it("反查不到 —— 原样显示 id，不写「未知卡片」", () => {
    // 「未知」是一句比 id 信息量更少的话，而 id 至少还能被搜索。同 `chapterName`。
    expect(
      toolSummary(
        "propose_card",
        { action: "set_description", id: "01J8ZC", description: "x", rationale: "y" },
        lookup,
        timeLookup,
        noCardLookup,
        noBeatLookup,
        noDescendantLookup,
        noNow,
      ),
    ).toBe("概念描述修改 · 01J8ZC · 在「初始」");
    expect(
      toolSummary(
        "propose_plan_node",
        { action: "edit_body", id: "01J8ZC", body: "x", rationale: "y" },
        lookup,
        timeLookup,
        noCardLookup,
        noBeatLookup,
        noDescendantLookup,
        noNow,
      ),
    ).toBe("计划节点描述修改 · 01J8ZC");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["k1"], {}]) {
      expect(card({ id })).toBeNull();
      expect(node({ id })).toBeNull();
    }
  });

  it("认不出的 action —— 只留工具名，不编一句通用话", () => {
    expect(card({ action: "—" })).toBeNull();
    expect(node({ action: "—" })).toBeNull();
  });

  it("at 说的是「改哪一刻的这张卡」—— 缺省和 origin 都是「初始」", () => {
    // 缺省印「初始」是前端**自己**的选择（后端那一支 `at is None` 当场抛），这一支印什么
    // 正在等作者定；断言先按今天的行为钉住，裁决下来再改。
    expect(card()).toBe("概念描述修改 · 沈砚 · 在「初始」");
    expect(card({ at: null })).toBe("概念描述修改 · 沈砚 · 在「初始」");
    expect(card({ at: "origin" })).toBe("概念描述修改 · 沈砚 · 在「初始」");
  });
});

describe("工具摘要 · propose_material（edit） 资料卡标题", () => {
  it("印标题，查不到时退回 id，不出现对象或 null", () => {
    for (const [id, expected] of [["m1", "唐代官制"], ["missing", "missing"]]) {
      const summary = toolSummary("propose_material", { action: "edit", id, body: "新正文", rationale: "改" }, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, null);
      expect(summary).toContain(expected);
      expect(summary).not.toContain("[object Object]");
      expect(summary).not.toContain("null");
    }
  });
});

describe("工具摘要 · propose_time_point（add） 印的是「加在哪儿」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_time_point",
      { action: "add", title: "新的一刻", description: "他终于回到灯塔", rationale: "前后对不上", ...extra },
      lookup,
      twoTimeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("新标题 + 挂在谁下面 + 排在谁后面 —— 一轮里三笔「加时间点」靠这两截才分得开", () => {
    expect(propose({ parent_id: "t1", after_id: "t2" })).toBe(
      "时间点新增 · 新的一刻 · 在「雨夜之后」下 · 排在「灯塔熄灭」之后",
    );
  });

  it("时刻标题换不到就原样显示 id —— 和 read_chapter / read_timeline 同一条规矩", () => {
    // 「未知时刻」是一句比 id 信息量更少的话，而 id 至少还能被搜索。
    expect(propose({ parent_id: "01J8ZC", after_id: "01J8ZD" })).toBe(
      "时间点新增 · 新的一刻 · 在「01J8ZC」下 · 排在「01J8ZD」之后",
    );
  });

  it("parent_id 缺省或 null —— 那是「挂在顶层」，不是残缺的 args", () => {
    expect(propose({ after_id: "t2" })).toBe("时间点新增 · 新的一刻 · 在顶层 · 排在「灯塔熄灭」之后");
    expect(propose({ parent_id: null, after_id: "t2" })).toBe(
      "时间点新增 · 新的一刻 · 在顶层 · 排在「灯塔熄灭」之后",
    );
  });

  it("after_id 缺省或 null —— 那是「排在最前」，不是残缺的 args", () => {
    expect(propose({ parent_id: "t1" })).toBe("时间点新增 · 新的一刻 · 在「雨夜之后」下 · 排在最前");
    expect(propose({ parent_id: "t1", after_id: null })).toBe(
      "时间点新增 · 新的一刻 · 在「雨夜之后」下 · 排在最前",
    );
    // 两个都缺省：顶层最前，一句话里两截缺省互不干扰。
    expect(propose()).toBe("时间点新增 · 新的一刻 · 在顶层 · 排在最前");
  });

  it("origin 落在 parent_id 上是「初始」，不是三个英文字母", () => {
    expect(propose({ parent_id: "origin", after_id: "origin" })).toBe(
      "时间点新增 · 新的一刻 · 在「初始」下 · 排在「初始」之后",
    );
  });

  it("title 缺了、不是字符串、是空串 —— 只留工具名", () => {
    // 新加的那一刻还没有 id，`title` 就是这句话的主语；主语没了印「时间点新增 · 」
    // 和编一句话一样是假装知道。
    for (const title of [undefined, null, "", 7, ["新的一刻"], {}]) {
      expect(
        toolSummary(
          "propose_time_point",
          { action: "add", title, parent_id: "t1", after_id: "t2", rationale: "y" },
          lookup,
          twoTimeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBeNull();
    }
  });

  it("parent_id / after_id 在场但不成形 —— 只留工具名，不退回「顶层」「最前」", () => {
    // 退回「在顶层」等于替它说了一件不会发生的事：这一笔其实是提在某个父时刻下、
    // args 没存住。同 propose_description_change 的 at 那一条。
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ parent_id: bad, after_id: "t2" })).toBeNull();
      expect(propose({ parent_id: "t1", after_id: bad })).toBeNull();
    }
  });

  it("提的**内容**不进这一行 —— 新描述和理由都不出现", () => {
    const summary = propose({ parent_id: "t1", after_id: "t2" });
    expect(summary).not.toContain("他终于回到灯塔");
    expect(summary).not.toContain("前后对不上");
  });
});

describe("工具摘要 · propose_time_point（move） 印的是「从哪儿挪到哪儿」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_time_point",
      { action: "move", id: "t1", rationale: "顺序反了", ...extra },
      lookup,
      twoTimeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("挪的是已经存在的一刻 —— 主语是它的**旧标题**", () => {
    // 这个工具压根没有 `title` 参数：它不改名，只改位置。
    expect(propose({ parent_id: "t2", after_id: "origin" })).toBe(
      "时间点移动 · 雨夜之后 · 到「灯塔熄灭」下 · 排在「初始」之后",
    );
  });

  it("三个槽的标题换不到都原样显示 id", () => {
    expect(propose({ id: "01J8ZC", parent_id: "01J8ZD", after_id: "01J8ZE" })).toBe(
      "时间点移动 · 01J8ZC · 到「01J8ZD」下 · 排在「01J8ZE」之后",
    );
  });

  it("parent_id / after_id 缺省 —— 挪到顶层、排在最前", () => {
    expect(propose()).toBe("时间点移动 · 雨夜之后 · 到顶层 · 排在最前");
    expect(propose({ parent_id: null, after_id: null })).toBe(
      "时间点移动 · 雨夜之后 · 到顶层 · 排在最前",
    );
    expect(propose({ after_id: "t2" })).toBe("时间点移动 · 雨夜之后 · 到顶层 · 排在「灯塔熄灭」之后");
    expect(propose({ parent_id: "t2" })).toBe("时间点移动 · 雨夜之后 · 到「灯塔熄灭」下 · 排在最前");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["t1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });

  it("parent_id / after_id 在场但不成形 —— 只留工具名", () => {
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ parent_id: bad })).toBeNull();
      expect(propose({ after_id: bad })).toBeNull();
    }
  });

  it("真实时刻 id 撞不上 origin —— 靠的是字母表，不是运气", () => {
    // ULID 的字母表是 Crockford base32（`ids.ts`），全大写。大写的 ORIGIN 是一个
    // 合法形状的 id，它必须走查表那一支。
    expect(propose({ id: "ORIGIN", parent_id: "ORIGIN" })).toBe(
      "时间点移动 · ORIGIN · 到「ORIGIN」下 · 排在最前",
    );
  });

  it("提的**理由**不进这一行", () => {
    expect(propose({ parent_id: "t2" })).not.toContain("顺序反了");
  });
});

describe("工具摘要 · propose_time_point（edit） 印的是「改哪一刻」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_time_point",
      { action: "edit", id: "t1", title: "灯塔重燃之夜", description: "他终于回到灯塔", rationale: "名字太含糊", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("印的是**旧**标题 —— 新名字进不了这一行", () => {
    // 印新名字会让面板和时间轴对不上：提议还没落地，作者眼前的时间轴上还是旧名字，
    // 摘要行却已经在说新的，他找不到那一刻在哪儿。
    const summary = propose();
    expect(summary).toBe("时间点修改 · 雨夜之后");
    expect(summary).not.toContain("灯塔重燃之夜");
    expect(summary).not.toContain("他终于回到灯塔");
    expect(summary).not.toContain("名字太含糊");
  });

  it("旧标题换不到就原样显示 id", () => {
    expect(propose({ id: "01J8ZC" })).toBe("时间点修改 · 01J8ZC");
  });

  it("origin 是「初始」", () => {
    expect(propose({ id: "origin" })).toBe("时间点修改 · 初始");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["t1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });
});

describe("工具摘要 · propose_time_point（remove） 印的是「删哪一刻」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_time_point",
      { action: "remove", id: "t1", rationale: "这一刻是多余的", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("印被删那一刻的标题 —— 删和改是两句不同的话", () => {
    const summary = propose();
    expect(summary).toBe("时间点删除 · 雨夜之后");
    // 「删」和「改」共用一条实现，前缀要是串了，作者看见的是一笔性质完全不同的提议。
    expect(summary).not.toContain("时间点修改");
    expect(summary).not.toContain("这一刻是多余的");
  });

  it("标题换不到就原样显示 id", () => {
    expect(propose({ id: "01J8ZC" })).toBe("时间点删除 · 01J8ZC");
  });

  it("origin 是「初始」", () => {
    expect(propose({ id: "origin" })).toBe("时间点删除 · 初始");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["t1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });

  // 单 18 报的那一处（be 909fd9d：提议记下的 base 多一格 `isGroup`）：删的是文件夹，「过程」那一步同卡的类名叫「时间分组删除」。这一层手上只有
  // 这一步记下的那条提议（`ToolTrace.proposedItem`），没有书：老条目没有那一格就照旧「时间点删除」。
  it("这一步记下的提议 base 说是文件夹：「时间分组删除 · …」；不是、没记那一格、没有提议：照旧「时间点删除」", () => {
    const withProposed = (base: unknown, kind = "time.point.remove"): string | null =>
      toolSummary(
        "propose_time_point",
        { action: "remove", id: "t1" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
        { kind, base },
      );
    expect(withProposed({ exists: true, title: "雨夜之后", isGroup: true })).toBe("时间分组删除 · 雨夜之后");
    expect(withProposed({ exists: true, title: "雨夜之后", isGroup: false })).toBe("时间点删除 · 雨夜之后");
    expect(withProposed({ exists: true, title: "雨夜之后" })).toBe("时间点删除 · 雨夜之后");
    expect(withProposed(null)).toBe("时间点删除 · 雨夜之后");
    // 记下的不是这一类（不该有，防串）：不认那一格。
    expect(withProposed({ isGroup: true }, "time.point.rename")).toBe("时间点删除 · 雨夜之后");
    expect(propose()).toBe("时间点删除 · 雨夜之后");
  });
});

describe("工具摘要 · propose_card（set_existence）印的是「改哪张卡的在场区间，从哪到哪」", () => {
  // 夹具喂的是 `twoTimeLookup` 不是 `timeLookup`：区间有**两头**，两头都得各自读得出
  // 话。只认得 `t1` 的那个夹具会让两截印出同一个标题——断言照样过，真红的时候那条
  // 报文没法读（同文件头 `twoTimeLookup` 那段注释）。
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_card",
      { action: "set_existence", id: "k1", exists_from: "t1", exists_until: "t2", rationale: "他第三章才出场", ...extra },
      lookup,
      twoTimeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("卡名由 id 反查而来 —— 概念卡", () => {
    expect(propose()).toBe("概念在场区间修改 · 沈砚 · 从「雨夜之后」起 · 到「灯塔熄灭」为止");
  });

  it("关系卡印的是「沈砚 →怀疑→ 程录事」那个形状", () => {
    // 关系卡没有标题，这一串由反查那一侧给过来——摘要这一层不认识 `Work`，
    // 也就不可能在这里重写一份、让同一张卡在两处叫两个名字。
    expect(propose({ id: "r1" })).toBe(
      "关系在场区间修改 · 沈砚 →怀疑→ 程录事 · 从「雨夜之后」起 · 到「灯塔熄灭」为止",
    );
  });

  it("只按「是不是关系」分两个类名 —— 别的 kind 一律落「概念」那一句", () => {
    // ~~**不按 kind 分支**，一句话管所有卡~~：作者 2026-09-23 把「设定卡」拆成概念 / 关系两个类名（`KIND_NAMES`
    // 的 `card.existence`），只有反查回来是关系的才换成「关系在场区间修改」。反查回来是个计划节点也照样是概念那一句：
    // 再多分一支只会凭空多出一个说法，而后端那一侧根本没有第二种在场区间。
    expect(propose({ id: "n1" })).toBe(
      "概念在场区间修改 · 第三幕转折 · 从「雨夜之后」起 · 到「灯塔熄灭」为止",
    );
  });

  it("反查不到就原样显示 id，不写「未知卡片」", () => {
    expect(propose({ id: "01J8ZC" })).toBe(
      "概念在场区间修改 · 01J8ZC · 从「雨夜之后」起 · 到「灯塔熄灭」为止",
    );
    expect(
      toolSummary(
        "propose_card",
        { action: "set_existence", id: "k1", exists_from: "t1", rationale: "y" },
        lookup,
        twoTimeLookup,
        noCardLookup,
        noBeatLookup,
        noDescendantLookup,
        noNow,
      ),
    ).toBe("概念在场区间修改 · k1 · 从「雨夜之后」起");
    // 反查回来的 label 是空串也按「查不到」算：空串就是留空。
    expect(
      toolSummary(
        "propose_card",
        { action: "set_existence", id: "k1", exists_from: "t1", rationale: "y" },
        lookup,
        twoTimeLookup,
        () => ({ kind: "concept", label: "" }),
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("概念在场区间修改 · k1 · 从「雨夜之后」起");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["k1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });

  it("下界是 origin —— 印「打一开始就在」，**不是「初始」**", () => {
    // 「初始」是时间轴那一族的词，那边说的是「哪一刻」；这里说的是「有没有下界」。
    // 作者选中的那一屏上写的就是「打一开始就在」，所以这里不复用 `timePointLabel`。
    const summary = propose({ exists_from: "origin" });
    expect(summary).toBe("概念在场区间修改 · 沈砚 · 打一开始就在 · 到「灯塔熄灭」为止");
    expect(summary).not.toContain("初始");
    expect(summary).not.toContain("origin");
  });

  it("上界是 forever —— 印「一直到最后」，不把那个英文词印到作者眼前", () => {
    const summary = propose({ exists_until: "forever" });
    expect(summary).toBe("概念在场区间修改 · 沈砚 · 从「雨夜之后」起 · 一直到最后");
    expect(summary).not.toContain("forever");
  });

  it("两头都没有边 —— 「打一开始就在 · 一直到最后」", () => {
    expect(propose({ exists_from: "origin", exists_until: "forever" })).toBe(
      "概念在场区间修改 · 沈砚 · 打一开始就在 · 一直到最后",
    );
  });

  it("时刻标题换不到就原样显示 id，不写「未知时刻」", () => {
    // 同这个文件里另外四处：「未知」是一句比 id 信息量更少的话，而 id 至少还能搜。
    const summary = propose({ exists_from: "01J8ZC", exists_until: "01J8ZD" });
    expect(summary).toBe("概念在场区间修改 · 沈砚 · 从「01J8ZC」起 · 到「01J8ZD」为止");
    expect(summary).not.toContain("未知");
  });

  it("两个词用反了也没有第二条路 —— 落进「换不到就原样显示 id」那一支", () => {
    // AI 要是把两个词用反，69-BE 会在后端当场退回并点名该用哪个词，这条调用根本不会
    // 被记下来，前端见不到。这里钉的是**真漏过来时的既有规矩**，不是给它开的分支：
    // 别照着这一条去加「用反了」的特判。
    expect(propose({ exists_from: "forever", exists_until: "origin" })).toBe(
      "概念在场区间修改 · 沈砚 · 从「forever」起 · 到「origin」为止",
    );
  });

  it("那一头没说 —— 那一段整个不出现，**不当成哨兵**", () => {
    // `null` 是「这次没提这一头」，后端会把那一头原样不动。印「打一开始就在」就是
    // 替它说了一件它没说的话。
    expect(propose({ exists_from: null })).toBe("概念在场区间修改 · 沈砚 · 到「灯塔熄灭」为止");
    expect(propose({ exists_from: undefined })).toBe(
      "概念在场区间修改 · 沈砚 · 到「灯塔熄灭」为止",
    );
    expect(propose({ exists_until: null })).toBe("概念在场区间修改 · 沈砚 · 从「雨夜之后」起");
    expect(propose({ exists_until: undefined })).toBe(
      "概念在场区间修改 · 沈砚 · 从「雨夜之后」起",
    );
  });

  it("两头都没说 —— 退回那句短的，**不是 null**", () => {
    // 卡名那一半照样说得出话，同 `read_timeline` 缺 `at` 退回「读取时间轴」。
    // 后端这一种会当场退回、不记账，线上大概率见不到；但这是个纯函数，喂什么都得
    // 有个说法。
    expect(propose({ exists_from: null, exists_until: null })).toBe("概念在场区间修改 · 沈砚");
    expect(propose({ exists_from: undefined, exists_until: undefined })).toBe(
      "概念在场区间修改 · 沈砚",
    );
  });

  it("那一头在场但不是字符串、或是空串 —— 整句退回 null", () => {
    // 和上一条是**两件事**：`null` 是「没提这一头」，`7` / `[]` / `""` 是「说了句听不
    // 懂的」。听不懂就别猜着说，同 `proposalTimePoint`。
    for (const bad of ["", 7, ["t1"], {}, true]) {
      expect(propose({ exists_from: bad })).toBeNull();
      expect(propose({ exists_until: bad })).toBeNull();
    }
  });

  it("区间的两端**要**进这一行，印的是标题不是 id —— 这一条原来是反的", () => {
    // 原来它断言「两端不进这一行」，理由是「那是内容，而且印出来就是两行 id」。
    // 后半截已经不成立：这个文件里 `lookupTimePointTitle` 四处在把时刻 id 换成标题。
    // 作者据此裁定两头要说出来，所以这一条整个反过来——不是删掉它。
    //
    // `rationale` 不进句子那一半没有翻案，留在这里继续咬。
    const summary = propose();
    expect(summary).toContain("雨夜之后");
    expect(summary).toContain("灯塔熄灭");
    // 印的是标题，所以那两个 id 本身反而不该出现。
    expect(summary).not.toContain("t1");
    expect(summary).not.toContain("t2");
    expect(summary).not.toContain("他第三章才出场");
  });
});

describe("工具摘要 · propose_plan_node（add） 印的是「建一个叫什么的节点」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_plan_node",
      {
        action: "add",
        line_id: "l1",
        parent_id: "n1",
        after_id: "n6",
        title: "青绫辨伪",
        body: "把纸的来路查到底",
        rationale: "这一段缺一个收束",
        ...extra,
      },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("主语是 title —— 新节点这一刻还没有 id", () => {
    expect(propose()).toBe(
      "计划节点新增 · 青绫辨伪 · 在「第三幕转折」下 · 排在「当众揭穿」之后",
    );
  });

  it("上级、排在谁后面 —— 反查不到就原样显示 id，同 propose_time_point_add", () => {
    expect(propose({ parent_id: "01J8ZC", after_id: "01J8ZD" })).toBe(
      "计划节点新增 · 青绫辨伪 · 在「01J8ZC」下 · 排在「01J8ZD」之后",
    );
  });

  it("上级、排在谁后面查不到、原值又像编号 —— 说「书里没有的一个计划节点」，~~「一张卡」~~（CONTROL 10-15：查表指定计划节点这一族）", () => {
    expect(propose({ parent_id: "01M4XG9MBKXHPRZTNFA493F701", after_id: "01M4XG9MBKXHPRZTNFA493F709" })).toBe(
      "计划节点新增 · 青绫辨伪 · 在书里没有的一个计划节点下 · 排在书里没有的一个计划节点之后",
    );
    // 一张设定卡的 id 填进了计划节点那一格：不拿设定卡的名字冒充节点（族对不上就当查不到）。
    expect(propose({ after_id: "k1" })).toBe("计划节点新增 · 青绫辨伪 · 在「第三幕转折」下 · 排在「k1」之后");
  });

  it("parent_id 缺省或 null —— 那是「在最外层」，不是残缺的 args", () => {
    // **「在最外层」不是时刻那边的「在顶层」，故意不同。** 没有上级的计划节点不在
    // 整棵树的顶上，它挂在那条脉络下面的最外一层；写「顶层」会让人以为它跑到脉络
    // 外面去了。作者裁的就是这两个词。
    expect(propose({ parent_id: undefined })).toBe(
      "计划节点新增 · 青绫辨伪 · 在最外层 · 排在「当众揭穿」之后",
    );
    expect(propose({ parent_id: null })).toBe(
      "计划节点新增 · 青绫辨伪 · 在最外层 · 排在「当众揭穿」之后",
    );
  });

  it("after_id 缺省或 null —— 那是「排在最前」，不是残缺的 args", () => {
    expect(propose({ after_id: undefined })).toBe(
      "计划节点新增 · 青绫辨伪 · 在「第三幕转折」下 · 排在最前",
    );
    expect(propose({ after_id: null })).toBe(
      "计划节点新增 · 青绫辨伪 · 在「第三幕转折」下 · 排在最前",
    );
    // 两个都缺省：最外层、最前，一句话里两截缺省互不干扰。
    expect(propose({ parent_id: undefined, after_id: undefined })).toBe(
      "计划节点新增 · 青绫辨伪 · 在最外层 · 排在最前",
    );
  });

  it("parent_id 在场但不成形 —— 只留工具名，不退回「在最外层」", () => {
    // 退回「在最外层」等于替它说了一件不会发生的事：这一笔其实是提在某个上级下、
    // args 没存住。同 propose_time_point_add 那一条。
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ parent_id: bad })).toBeNull();
    }
  });

  it("after_id 在场但不成形 —— 只留工具名，不退回「排在最前」", () => {
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ after_id: bad })).toBeNull();
    }
  });

  it("title 缺了、不是字符串、是空串 —— 只留工具名", () => {
    // 同 propose_time_point_add：缺了它这句话没有主语，编一个出来只会更糟。
    for (const title of [undefined, null, "", 7, ["青绫辨伪"], {}]) {
      expect(propose({ title })).toBeNull();
    }
  });

  it("落点三截里只有 line_id 不进这一行 —— 这一侧没有脉络的查表", () => {
    // 上级和排在谁后面那两截查得到名字，所以它们进句子（作者裁的：三截全不说，
    // 一轮里三笔「建计划节点」除了标题就长得一模一样，看不出谁落在哪儿）。
    // `line_id` 存的是脉络 id，而这一侧没有脉络的查表（`LookupCardLabel` 认概念、
    // 关系、计划节点，不认脉络），印出来只能是一串裸 id——一行字里夹一串 ULID 比
    // 少说一截更糟。三截仍然由变更清单那一格完整显示。
    expect(propose()).not.toContain("l1");
  });

  it("正文和理由也不进这一行 —— 那是内容", () => {
    const summary = propose();
    expect(summary).not.toContain("把纸的来路查到底");
    expect(summary).not.toContain("这一段缺一个收束");
  });
});

describe("工具摘要 · propose_plan_node（remove） 印的是「删哪个节点、带几个」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_plan_node",
      { action: "remove", id: "n1", rationale: "这一节和上一节重了", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("标题由 id 反查，后面跟一块「带 N 个子节点」", () => {
    const summary = propose();
    expect(summary).toBe("计划节点删除 · 第三幕转折（带 2 个子节点）");
    expect(summary).not.toContain("这一节和上一节重了");
  });

  it("N === 0 —— 整块括号不印，叶子后面不缀「带 0 个子节点」", () => {
    // 这半句存在的理由只有一个：警告这一删会连带整棵子树。没有连带可警告的时候它
    // 就该消失，否则每一个叶子后面都挂着一句噪音。
    expect(propose({ id: "n6" })).toBe("计划节点删除 · 当众揭穿");
  });

  it("查不到数 —— 也不印括号；标题照旧退回 id", () => {
    expect(propose({ id: "01J8ZC" })).toBe("计划节点删除 · 01J8ZC");
    expect(
      toolSummary(
        "propose_plan_node",
        { action: "remove", id: "n1", rationale: "y" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        noDescendantLookup,
        noNow,
      ),
    ).toBe("计划节点删除 · 第三幕转折");
  });

  it("负数也不印 —— 接线那侧要是把 `- 1` 减多了，宁可整块不印", () => {
    // `<= 0` 而不是 `=== 0`：「带 -1 个子节点」比不印更糟，它看上去像一句真话。
    expect(
      toolSummary(
        "propose_plan_node",
        { action: "remove", id: "n1", rationale: "y" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        () => -1,
        noNow,
      ),
    ).toBe("计划节点删除 · 第三幕转折");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["n1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });
});

describe("工具摘要 · propose_text_ref 印的是「哪个节点、哪一段」", () => {
  const propose = (args: Record<string, unknown>): string | null =>
    toolSummary("propose_text_ref", { rationale: "理由", ...args }, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("加：节点名 + 那一段（起止同一处只说一次）", () => {
    expect(propose({ action: "add", node_id: "n1", from_chapter_id: "c1", to_chapter_id: "c1" })).toBe(
      "对应正文新增 · 第三幕转折 · 第三章",
    );
    expect(propose({ action: "add", node_id: "n1", from_chapter_id: "c1", from_beat_id: "b5", to_chapter_id: "c9" })).toBe(
      "对应正文新增 · 第三幕转折 · 第三章 · 未拆的信 – c9",
    );
  });

  it("改：说改成哪一段（整段换，只说新的）", () => {
    expect(
      propose({ action: "update", node_id: "n1", ref_id: "r1", from_chapter_id: "c1", to_chapter_id: "c1", to_beat_id: "b5" }),
    ).toBe("对应正文修改 · 第三幕转折 · 改成第三章 – 第三章 · 未拆的信");
  });

  it("删：只说节点；那一段的 id 不印、对应时间不印、理由不印", () => {
    const summary = propose({ action: "remove", node_id: "n1", ref_id: "r1", time_point_id: "t1" });
    expect(summary).toBe("对应正文删除 · 第三幕转折");
    expect(summary).not.toContain("r1");
    expect(summary).not.toContain("理由");
  });

  it("少了节点、少了起止、删时少了那一段 —— 说不出就不说", () => {
    expect(propose({ action: "add", from_chapter_id: "c1", to_chapter_id: "c1" })).toBeNull();
    expect(propose({ action: "add", node_id: "n1", from_chapter_id: "c1" })).toBeNull();
    expect(propose({ action: "remove", node_id: "n1" })).toBeNull();
    expect(propose({ action: "move", node_id: "n1" })).toBeNull();
  });
});

describe("工具摘要 · propose_plan_node（move） 印的是「挪哪个节点」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_plan_node",
      { action: "move", id: "n1", after_id: "n6", rationale: "顺序反了", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("主语是节点现在的标题 —— 这个工具没有 title 参数", () => {
    expect(propose()).toBe("计划节点移动 · 第三幕转折 · 排在「当众揭穿」之后");
  });

  it("标题反查不到就原样显示 id", () => {
    expect(propose({ id: "01J8ZC" })).toBe("计划节点移动 · 01J8ZC · 排在「当众揭穿」之后");
  });

  it("没有「在「谁」下」那一截 —— 这个工具的合同里压根没有 parent_id", () => {
    // 它只在同一层里换位置。为了和「建」那一句对称给它编一截出来，等于替一件不会
    // 发生的事说话。就算 args 里混进一个 parent_id，句子也不许多长出一截。
    expect(propose()).not.toContain("」下");
    expect(propose({ parent_id: "n6" })).toBe(
      "计划节点移动 · 第三幕转折 · 排在「当众揭穿」之后",
    );
  });

  it("after_id 缺省或 null —— 那是「排在最前」，不是残缺的 args", () => {
    expect(propose({ after_id: undefined })).toBe("计划节点移动 · 第三幕转折 · 排在最前");
    expect(propose({ after_id: null })).toBe("计划节点移动 · 第三幕转折 · 排在最前");
  });

  it("after_id 在场但不成形 —— 只留工具名，不退回「排在最前」", () => {
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ after_id: bad })).toBeNull();
    }
  });

  it("**不印后代数** —— 挪不连带删，那块括号是删那一句独有的", () => {
    // 两句共用同一个 `id` 反查，接线那侧的查表也是同一个（`n1` 这里数得出 2）。
    // 把括号顺手挪到这一句上，作者会以为这一挪要连带两个节点一起走。
    expect(propose()).not.toContain("带 2 个子节点");
  });

  it("after_id 进这一行 —— 换一个落点它就跟着变；理由仍然不进", () => {
    // 这一条原先钉的是反过来的「after_id 不进这一行」，靠的是「这一族的落点一律归
    // 变更清单」那个统一说法。作者把那个说法推翻了：不写落点，一轮里三笔「移计划
    // 节点」屏幕上就只剩三个节点名，看不出谁挪到了哪儿。
    //
    // **被推翻的只有落点这一半。** `rationale` 是内容不是定位，仍然不进句子。
    expect(propose()).toContain("排在「当众揭穿」之后");
    expect(propose({ after_id: "n1" })).toContain("排在「第三幕转折」之后");
    expect(propose()).not.toContain("顺序反了");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["n1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });
});

/*
  调整大纲那五支（作者 10-07：「AI 可以提议调整故事线大纲」）。主语一律是节点**现在**的标题（`id` 反查，查不到原样显示 id）。
  挪动那三支和 `move` 记的是同一种提议（`plan.node.move`），类名同；改标题 / 改时间是 `plan.node.fields`（「计划节点修改」）。
*/
describe("工具摘要 · propose_plan_node（indent / outdent / relocate / set_title / set_time）", () => {
  const propose = (args: Record<string, unknown>): string | null =>
    toolSummary(
      "propose_plan_node",
      { rationale: "理顺先后", ...args },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("缩进 / 提级只说一层 —— 落点是后端在记提议那一刻算的，这一行不替它再算", () => {
    expect(propose({ action: "indent", id: "n6" })).toBe("计划节点移动 · 当众揭穿 · 缩进一层");
    expect(propose({ action: "outdent", id: "n6" })).toBe("计划节点移动 · 当众揭穿 · 提级一层");
    // 混进来的落点格子不进这两句：模型给了也是后端算的那一处算数。
    expect(propose({ action: "indent", id: "n6", parent_id: "n1", after_id: "n1" })).toBe("计划节点移动 · 当众揭穿 · 缩进一层");
    expect(propose({ action: "outdent", id: "01J8ZC" })).toBe("计划节点移动 · 01J8ZC · 提级一层");
  });

  it("挪到指定位置说两截：到谁下、排在谁之后；缺省是「到最外层」「排在最前」", () => {
    expect(propose({ action: "relocate", id: "n6", line_id: "l2", parent_id: "n1", after_id: null })).toBe(
      "计划节点移动 · 当众揭穿 · 到「第三幕转折」下 · 排在最前",
    );
    expect(propose({ action: "relocate", id: "n1", line_id: "l2", parent_id: null, after_id: "n6" })).toBe(
      "计划节点移动 · 第三幕转折 · 到最外层 · 排在「当众揭穿」之后",
    );
    // 线不进句子（这一侧没有脉络的查表）：换一条线，句子一个字不变。
    expect(propose({ action: "relocate", id: "n1", line_id: "l1", after_id: "n6" })).toBe(
      propose({ action: "relocate", id: "n1", line_id: "l2", after_id: "n6" }),
    );
  });

  it("挪到指定位置：落点那两格在场但不成形 —— 只留工具名", () => {
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ action: "relocate", id: "n6", line_id: "l1", parent_id: bad })).toBeNull();
      expect(propose({ action: "relocate", id: "n6", line_id: "l1", after_id: bad })).toBeNull();
    }
  });

  it("改标题印改成的标题（去掉首尾空白）；没给标题只留工具名", () => {
    expect(propose({ action: "set_title", id: "n6", title: "  堂上揭穿 " })).toMatch(/ · 当众揭穿 · 标题改成「堂上揭穿」$/);
    expect(propose({ action: "set_title", id: "n6", title: null })).toBeNull();
    expect(propose({ action: "set_title", id: "n6", title: "" })).toBeNull();
  });

  it("改时间印时间点名字（换不到原样 id）；不填或 null 是清掉；在场但不是字符串只留工具名", () => {
    expect(propose({ action: "set_time", id: "n6", time_point_id: "t1" })).toMatch(/ · 当众揭穿 · 时间改到「雨夜之后」$/);
    expect(propose({ action: "set_time", id: "n6", time_point_id: "t9" })).toMatch(/ · 当众揭穿 · 时间改到「t9」$/);
    expect(propose({ action: "set_time", id: "n6", time_point_id: null })).toMatch(/ · 当众揭穿 · 清掉时间$/);
    expect(propose({ action: "set_time", id: "n6" })).toMatch(/ · 当众揭穿 · 清掉时间$/);
    for (const bad of [7, true, [], {}, ""]) {
      expect(propose({ action: "set_time", id: "n6", time_point_id: bad })).toBeNull();
    }
  });

  it("改标题 / 改时间的类名是「计划节点修改」（fe 判定层 `KIND_NAMES` 的那一格）", () => {
    // ⚠ be 这一笔合进来、fe 那一单（第 45 类 `plan.node.fields`）还没合的时候这一条是红的：类名由 `changeList.ts` 的
    // `KIND_NAMES` 一处给（`named`），这里不另抄一份。
    expect(propose({ action: "set_title", id: "n6", title: "堂上揭穿" })).toBe("计划节点修改 · 当众揭穿 · 标题改成「堂上揭穿」");
    expect(propose({ action: "set_time", id: "n6", time_point_id: null })).toBe("计划节点修改 · 当众揭穿 · 清掉时间");
  });

  it("五支的 id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const action of ["indent", "outdent", "relocate", "set_title", "set_time"]) {
      for (const id of [undefined, null, "", 7, ["n1"], {}]) {
        expect(propose({ action, id, line_id: "l1", title: "新", time_point_id: "t1" })).toBeNull();
      }
    }
  });
});

describe("工具摘要 · propose_relation（add） 报的是「哪两端」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_relation",
      {
        action: "add",
        a_id: "k1",
        b_id: "k5",
        value: "怀疑",
        description: "名册那一行是他改的",
        directed: true,
        rationale: "第三章需要这条线",
        ...extra,
      },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("报两端，不拼关系名 —— 建的这一刻那张卡还不存在", () => {
    // 和 propose_relation_remove 那一句**故意不同**，别把两边统一：删的那一张卡在
    // 别处已经有名字了，建的这一张还没有。在这里拿 type 拼一个「沈砚 →怀疑→ 程录事」
    // 出来，等于赶在提议落地之前先造了同一张卡的第二种说法。
    expect(propose()).toBe("关系新增 · 沈砚 ↔ 程录事");
    expect(propose()).not.toContain("→怀疑→");
  });

  it("哪一端反查不到就原样显示 id", () => {
    expect(propose({ a_id: "01J8ZC" })).toBe("关系新增 · 01J8ZC ↔ 程录事");
    expect(propose({ b_id: "01J8ZD" })).toBe("关系新增 · 沈砚 ↔ 01J8ZD");
  });

  it("两端任缺一个 —— 只留工具名", () => {
    for (const bad of [undefined, null, "", 7, ["k1"], {}]) {
      expect(propose({ a_id: bad })).toBeNull();
      expect(propose({ b_id: bad })).toBeNull();
    }
  });

  it("类型、方向、描述、理由都不进这一行 —— 那是这张卡将会成为什么", () => {
    const summary = propose();
    expect(summary).not.toContain("怀疑");
    expect(summary).not.toContain("名册那一行是他改的");
    expect(summary).not.toContain("第三章需要这条线");
  });
});

describe("工具摘要 · propose_relation（remove） 印的是「删哪一张关系卡」", () => {
  const propose = (extra: Record<string, unknown> = {}): string | null =>
    toolSummary(
      "propose_relation",
      { action: "remove", id: "r1", rationale: "这条线后来废了", ...extra },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  it("印的是这张卡现在的名字 —— 同一张卡在两处不叫两个名字", () => {
    // 「沈砚 →怀疑→ 程录事」这一串由反查那一侧（`model.ts` 的 `relationLabel`）给
    // 过来，摘要这一层不认识 `Work`，也就不可能在这里重写一份。
    expect(propose()).toBe("关系删除 · 沈砚 →怀疑→ 程录事");
    expect(propose()).not.toContain("这条线后来废了");
  });

  it("**不报两端** —— 和 propose_relation_add 那一句故意不同", () => {
    expect(propose()).not.toContain("↔");
  });

  it("反查不到就退回只留 id，不写「未知关系」", () => {
    expect(propose({ id: "01J8ZC" })).toBe("关系删除 · 01J8ZC");
    expect(
      toolSummary(
        "propose_relation",
        { action: "remove", id: "r1", rationale: "y" },
        lookup,
        timeLookup,
        noCardLookup,
        noBeatLookup,
        noDescendantLookup,
        noNow,
      ),
    ).toBe("关系删除 · r1");
  });

  it("id 缺了、不是字符串、是空串 —— 只留工具名", () => {
    for (const id of [undefined, null, "", 7, ["r1"], {}]) {
      expect(propose({ id })).toBeNull();
    }
  });
});

describe("工具摘要 · offer_directions 印的是「给了哪几个方向」", () => {
  const offer = (directions: unknown): string | null =>
    toolSummary(
      "offer_directions",
      { directions },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );

  const two = [
    { id: "d1", title: "收在动作上", note: "不写心理。" },
    { id: "d2", title: "保留心理", note: "让两个人说出来。" },
  ];

  it("**标题要印出来**，不是只报个数", () => {
    /*
      这一条是这几条里唯一咬得住「印标题」的：合同那两道通用探针换的两列**个数也不同**，
      所以把句子改成只印个数（`给了 2 个方向`）它们照样全绿。作者在「过程」里回看这一步，
      只报个数的话三次调用长得一模一样，他分不出哪一次给的是哪几个。
    */
    expect(offer(two)).toBe("给了 2 个方向 · 收在动作上 / 保留心理");
  });

  it("个数跟着**能用的那几条**走，不是数组长度", () => {
    // 没有标题那一条发不出话、没有 id 那一条发不回去——两条都不算数（`directions.ts`）。
    // 数数组长度的话，屏幕上画着 1 个选项，「过程」里写着「给了 3 个方向」。
    const mixed = [...two, { id: "d3" }, { title: "没有 id" }];
    expect(offer(mixed)).toBe("给了 2 个方向 · 收在动作上 / 保留心理");
  });

  it("验型和渲染那一侧是同一份 —— 重复 id 只算一条", () => {
    // `directionsIn` 的规矩：同一个 id 只留第一条。这一层自己再写一份验型的话，
    // 屏幕上两个选项、「过程」里三个，而两边都不报错。
    const repeated = [...two, { id: "d1", title: "又一个 d1" }];
    expect(offer(repeated)).toBe("给了 2 个方向 · 收在动作上 / 保留心理");
  });

  it("参数坏了、一条能用的都没有 —— 只留工具名，不编兜底话", () => {
    for (const bad of [undefined, null, "—", 7, {}, [], [{ id: "d1" }], [{ title: "没有 id" }]]) {
      expect(offer(bad)).toBeNull();
    }
  });
});

describe("工具摘要 · 判据 6 · 未登记的工具不编话", () => {
  it("未登记的工具名返回 null，不抛异常", () => {
    // 给未登记那一支加任何一句兜底文案（「调用了工具」之类），这一条就红。
    // 留空是诚实的「我不认识这个工具」，兜底是假装认识。
    expect(() => toolSummary(
      "some_new_tool",
      { anything: 1 },
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    )).not.toThrow();
    expect(
      toolSummary(
        "some_new_tool",
        { anything: 1 },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary(
        "some_new_tool",
        {},
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBeNull();
    expect(
      toolSummary("", {}, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow),
    ).toBeNull();
  });

  it("args 不是 dict 也不编话", () => {
    for (const args of [null, undefined, "read_chapter", 7, true, ["c1"], []]) {
      expect(
        toolSummary(
          "read_chapter",
          args,
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBeNull();
      expect(
        toolSummary(
          "search_manuscript",
          args,
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBeNull();
      expect(
        toolSummary(
          "read_timeline",
          args,
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBeNull();
      expect(
        toolSummary(
          "some_new_tool",
          args,
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBeNull();
    }
  });

  it("认不出来时连章节名、时刻标题、卡片标题都不去查 —— 没有半句话要填", () => {
    let looked = 0;
    const counting = (id: string): string | null => {
      looked += 1;
      return id;
    };
    const countingCard = (id: string) => {
      looked += 1;
      return { kind: "concept" as const, label: id };
    };
    const countingDescendants = (): number | null => {
      looked += 1;
      return 0;
    };
    expect(
      toolSummary(
        "some_new_tool",
        { chapter_id: "c1", at: "t1", target: { kind: "concept", id: "k1" } },
        counting,
        counting,
        countingCard,
        counting,
        countingDescendants,
        noNow,
      ),
    ).toBe(null);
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
describe("工具摘要 · 找文风样子（第 2e 步：按人物找对白、按关键词找场面）", () => {
  const summary = (args: Record<string, unknown>) => toolSummary("find_style_examples", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  it("人物、关键词、两样一起、对白 / 叙述 / 场面各一句；老记录里的 query 照旧", () => {
    expect(summary({ name: "沈砚", viewpoint_card_id: null, keywords: null, kind: "auto", limit: 3 })).toBe("找了「沈砚」的对白样子");
    expect(summary({ name: "沈砚", keywords: "青绫纸", kind: "auto" })).toBe("找了「沈砚」在「青绫纸」附近的对白样子");
    expect(summary({ name: "沈砚", kind: "narration" })).toBe("找了「沈砚」的叙述样子");
    expect(summary({ keywords: "雨夜 对峙", kind: "auto" })).toBe("找了「雨夜 对峙」的场面样子");
    expect(summary({ keywords: "雨夜", kind: "dialogue" })).toBe("找了「雨夜」的对白样子");
    expect(summary({ query: "雨夜里两人对峙", viewpoint_card_id: null, limit: 3 })).toBe("找了「雨夜里两人对峙」的文风样本");
  });
});

describe("工具摘要 · 参数名对得上后端 —— 读的是后端生成的合同", () => {
  const contract = JSON.parse(agentToolsRaw) as Record<string, readonly string[]>;

  /**
   * prd §3 那张句式表上的每一个工具。文案的家是那张表，这里只是引用它。
   *
   * 这个数组是整个 describe 里**唯一一处「代码 → 合同」方向的遍历**，另外两条
   * （「甲」「乙」）走的都是反方向。反方向答不了这个问题：后端把某个工具删了、
   * 或者改了名，遍历合同的两条只会少转一圈，一声不吭地全绿；只有这个方向会红，
   * 报的是「它在 prd 表上，却不在合同里」。
   *
   * **数组里不写个数、标题里也不写**：上一版写着「八个」，而合同从 13 长到 15
   * 的那天这两处都得跟着改——一个只在别处变动时才腐烂的数字，是白放的绊子。
   * 要问的是「表上每一条合同里都有」，不是「一共几条」。
   */
  /**
   * 合并成一个工具、靠 `action` 分支的那几族（T7）。一个名字配它**全部合法的 action**。
   *
   * 下面「甲」「乙」两道探针要按 action 逐支试：一个工具四种动作，固定用一种试的话，
   * 另外三支整支没写也照样绿——而作者在协作栏读到的正是那一句。
   *
   * 这张表是**手写的**，因为合同里只有参数名、没有枚举值。所以它自己也要被守：下面
   * 「ACTIONS 上的名字得还在合同里、而且那个工具真有 action 这一格」那一条管这件事。
   */
  const ACTIONS: Record<string, readonly string[]> = {
    // `move` / `remove`：H 单（作者 10-15）。
    propose_material: ["add", "edit", "move", "remove"],
    // F 单（作者 10-15）：原来只有加一条（不带 action），现在加 / 改字 / 停用启用 / 删；改适用范围（作者 10-21 使用意见第 8 条）。
    propose_writing_rule: ["add", "edit", "set_enabled", "set_scope", "remove"],
    // 笔记、笔记文件夹（G 单，作者 10-15）。
    propose_note: ["add", "edit", "move", "remove", "add_folder", "rename_folder", "move_folder", "remove_folder"],
    // `set_value`、`propose_card` 的 `set_type`：作者 10-06 的设定卡分类那一单（`card.fields`）。`set_ends` / `set_directed` / `set_aliases`：E 单（10-15）。
    propose_relation: ["add", "remove", "set_value", "set_ends", "set_directed", "set_aliases"],
    // `add_folder` / `dissolve`：H 单（作者 10-15）。
    propose_time_point: ["add", "move", "edit", "remove", "add_folder", "dissolve"],
    // T7 R2。`add` 是第 16 类 `card.add` 那一笔补的（be `6c0cc38` 加的那一支）；`set_fields` 是 C2 改字段值（`card.field_values`）。
    // `rename` / `set_aliases` / `remove`：E 单（作者 10-15，改名、改别名、删概念卡）。
    propose_card: ["add", "set_description", "set_existence", "set_type", "set_fields", "rename", "set_aliases", "remove"],
    // 调整大纲那五支（indent / outdent / relocate / set_title / set_time）：作者 10-07。`set_fields`：C2 B 步改节点的字段值。
    propose_plan_node: ["add", "edit_body", "move", "indent", "outdent", "relocate", "set_title", "set_time", "set_fields", "remove"],
    propose_text_change: ["insert_after", "replace_range", "delete_range", "replace_exact"],
    // T7 R3。
    propose_chapter: ["add", "rename", "move", "remove"],
    propose_chapter_structure: ["split", "merge"],
    // `rename` / `set_color` / `set_tail_following`：H 单（作者 10-15）。
    propose_beat: ["add", "move", "set_range", "remove", "rename", "set_color", "set_tail_following"],
    propose_beat_structure: ["split", "merge"],
    // 故事线、卷（2026-09-24）。`set_description` / `set_template`：C2 B 步改线的作用描述 / 节点模板（`story_line.settings`）。
    propose_story_line: ["add", "rename", "move", "remove", "set_description", "set_template"],
    // 设定卡的分类（D，作者 10-14）。
    propose_card_category: ["add", "rename", "move", "remove", "set_description", "set_template", "set_fields"],
    propose_volume: ["add", "rename", "move", "remove"],
    // 对应正文（2026-10-05）。
    propose_text_ref: ["add", "update", "remove"],
    // 正文模型那两个（作者 10-26）：写在哪三种，同后端 `WRITE_PROSE_ACTIONS`（插在某一段后面、换掉连续几段、写新的一章）。
    draft_handoff: ["insert_after", "replace_range", "new_chapter"],
    write_prose: ["insert_after", "replace_range", "new_chapter"],
    /*
      ~~`search_manuscript: ["keyword", "semantic"]`（`mode` 不是 `action`，但作用一样：一格参数分出两句话）~~：第 2f 步删了 `semantic`
      那一档（作者 10-26），`mode` 只剩 `keyword`，分不出第二句了，这一行跟着拿掉；下面认 `mode` 那几处也一起拿掉。
    */
  };

  const IN_THE_PRD_TABLE = [
    "search_manuscript",
    "read_chapter",
    "read_card",
    "read_plan_node",
    "read_material",
    "read_timeline",
    "read_card",
    "read_context_list",
    "propose_text_change",
    "propose_time_point",
    "propose_card",
    "propose_plan_node",
    "propose_relation",
  ] as const;

  /**
   * 合同里**故意不出句子**的工具，一个名字配一条理由。
   *
   * 往这张表里加名字是一个**决定**，不是把红消掉的手段：加进来等于说「作者看见这个
   * 工具名后面空着是对的」。
   *
   * **今天这张表是空的**，而空着是有代价地换来的：两个 `propose_*` 原先在这上面，
   * 理由是「prd §3 的句式表只登记了六个读工具」。那条理由过期了——波 A 之后模型
   * 真的开始提议，一轮里连着三行 `· 工具：propose_text_change`、后半句全空，作者
   * 分不出哪一行提的是哪一处。现在它们有句子了，所以从这里拿掉。
   */
  const NO_SENTENCE_ON_PURPOSE: Record<string, string> = {};

  /**
   * 合同里**故意不进句子**的参数：工具名 → 参数名 → 理由。
   *
   * 句子说的是「这一笔落在哪儿」（定位），不是「它说了什么」（内容）。内容那一侧
   * 由变更清单完整显示，塞进摘要行只会让一轮三笔提议变成三行长文。
   *
   * 纪律和 `NO_SENTENCE_ON_PURPOSE` 一模一样：**一个参数配一条理由，加进来是一个
   * 决定，不是把「甲」的红消掉的手段。**
   */
  /**
   * 交接单那两个工具（正文模型，作者 10-26）不进句子的那几格，两个工具同一份：抬头只说写在哪、多长；交接单的内容和笔记写在「过程」那一步底下、交接单卡上（`handoff.ts`），
   * 塞进一行摘要就是把一张交接单抄一遍。
   */
  const HANDOFF_NOT_IN_SENTENCE: Record<string, string> = {
    head: "段号核对的那几个字：写在底下「写在哪」那一行（`handoffPlace` 带 `withHead`），抬头再印一遍是同一句说两遍。",
    goal: "要完成什么是内容，在底下那一段和卡上。",
    viewpoint: "同 goal：内容。",
    characters: "同 goal：内容。",
    avoid: "同 goal：内容。",
    refs: "要照应的前文是好几处位置，在底下那一段和卡上一处一处列。",
    notes: "交接笔记是内容，在底下那一段和卡上。",
    rationale: "同 propose_text_change 的 rationale：理由是内容，不是定位。",
    handoff_id: "改哪一张是编号，抬头不印编号（作者 10-15）；写交接单那一步给了它就说「改交接单」，改的是第几版写在底下。",
  };

  const PARAM_NOT_IN_SENTENCE: Record<string, Record<string, string>> = {
    check_draft: {
      item_id: "提议的 id：抬头不印编号（作者 10-15），只说查的是「提议里的那一段」（下面单有一条）；换一个 id 这句话不变。",
    },
    draft_handoff: HANDOFF_NOT_IN_SENTENCE,
    write_prose: {
      ...HANDOFF_NOT_IN_SENTENCE,
      version: "批准的是第几版：批准那一轮里后端核版本用的，抬头那一行只说写在哪；交接单卡上写着第几版。",
    },
    propose_text_change: {
      new_text:
        "提议**改成什么**是内容。摘要行只说这一笔提在哪一章、哪个锚点上；新正文由变更清单那一层完整显示，" +
        "而且它常常是整段话，塞进一行摘要就是把这一行撑成一段。",
      rationale: "同 new_text：理由是内容，不是定位。它比新正文更长。",
    },
    /*
      T7 R1 合并之后，这三族各自一条。**每一格的理由照旧是那一格自己的**——合并只把入口
      并了，没改「这一格是内容还是定位」这件事。

      合并带来的一类新豁免单独标出来：**那一格只在某几支 action 里用得上**。「甲」问的是
      「有没有任何一支把它印出来」，所以这类其实不用豁免——真需要豁免的仍然只有「是内容，
      不是定位」那一类。
    */
    propose_material: {
      title: "新参考资料",
      body: "正文",
      use_when: "提示",
      after_id: "m1",
      rationale: "理由",
    },
    propose_relation: {
      // ~~`relation_type`~~：作者 10-06 起关系线上的字（`value`）和卡上的分类（`card_type`）分开两格，理由同原来那一格。
      value:
        "这条关系**将会成为什么**，是内容不是定位。句子报的是两端——建的这一刻那张卡还" +
        "不存在，没有名字可用，也就不该在这里拿它拼一个出来（拼出来就是同一张卡在两处" +
        "有了两个名字，见 remove 那一支）。",
      card_type: "同 value：分类是这张卡的内容（卡上那颗小标签），不是它提在哪儿。",
      description: "同 propose_text_change 的 new_text：描述是内容，而且往往是整段话。",
      /*
        ~~`directed`：同 value，有没有方向是这张卡的内容；印进句子只能是「有向」「无向」这样一块与「提在哪儿」无关的字~~——E 单（10-15）起
        `set_directed` 那一支说的就是「改成有向 / 无向」，它是那一句的全部内容，豁免拿掉，交给「甲」管（样例见 `SAMPLES.directed`）。
      */
      rationale: "同上。",
    },
    propose_time_point: {
      description:
        "同 propose_text_change 的 new_text：描述是内容，不是定位。`add` 那一支标题留在" +
        "句子里、描述不留，是因为标题短、而且它是这个新时刻**唯一的身份**（它还没有 id）；" +
        "描述则和别处的长文一样归变更清单。",
      rationale: "理由是内容，不是定位。和另外几个结构工具同一条。",
    },
    /*
      T7 R2 合并之后，这两族各自一条。理由照旧是那一格自己的——合并只把入口并了。
    */
    propose_card: {
      description: "改成什么描述是内容，不是定位。而且它往往是整段话。`add` 那一支同理——新卡的描述归变更清单，摘要行只报它是谁、是哪一类。",
      exists_from: "在场区间那两头**是内容**：`set_existence` 那一支的句子里已经把它们印出来了（见那一族的判据），这里说的是另外两支（`set_description` / `add`）不读它。",
      exists_until: "同上。",
      rationale: "同 propose_text_change 的 rationale：理由是内容，不是定位。",
    },
    propose_plan_node: {
      line_id:
        "落点三截里只有它不进句子：这一侧**没有脉络的查表**（`lookupCardLabel` 只反查卡和" +
        "节点），印出来只能是一个裸 id，而另外两截印的是名字。三截里混一个 id 比不印更难读。" +
        "`relocate`（作者 10-07，可以跨线）同一条：挪到哪条线由变更清单那一格说。",
      body: "改成什么正文是内容，不是定位。同 propose_text_change 的 new_text。",
      rationale: "同上。",
    },
    /*
      **这三条是 R3 削表时误删、又被「甲」抓回来的**：`find_style_examples` 和
      `propose_writing_rule` 这一批根本没动，豁免自然照旧。记一笔是因为它们证明了那道
      探针有用——删错了当场有人喊。
    */
    find_style_examples: {
      // ~~视角卡由工具内部筛选~~：第 2e 步起卡 id 也是认人的一种，可句子里人物写的是 `name`（作者给的叫法更好认），只有没给 `name` 才换卡名；
      // 「甲」把参数一起喂进来时 `name` 在，卡 id 那一格就进不了句子。
      viewpoint_card_id: "人物先写 name（作者给的那个叫法），没给 name 才拿卡 id 换卡名；两个都给时句子里只有 name。",
      limit: "限制数量不是作者要读的定位。",
    },
    propose_writing_rule: { rationale: "理由是内容，不放进短摘要。" },
    // 改书名（F 单）：同上。
    propose_work_title: { rationale: "理由是内容，不放进短摘要。" },
    /* T7 R3 合并之后，章 / 节拍 / 搜索这几族各自一条。理由照旧是那一格自己的。 */
    read_card: {
      at: "查询时刻不放进一句短摘要（合并之前 `read_appearances` / `read_aliases_terms` 那两支就是这条）。这一行说的是「翻的是哪张卡、翻了哪几样」，哪一刻由卡自己那一层说。",
    },
    search_manuscript: {
      // ~~`chapter_ids`（语义那一支的范围由工具内部处理）~~：那一支第 2f 步删了，关键词那一支印得出来，豁免跟着拿掉。
      // `mode` 只剩 `keyword` 一档（老历史里带着它的调用照样认），不是作者要读的定位。
      mode: "只剩 keyword 一档，不分句子；留着这一格是为了老历史里带着它的调用照样过参数校验（第 2f 步）。",
      limit: "限制数量不是作者要读的定位。",
    },
    propose_outline: {
      outline: "纲是内容，由变更清单完整显示。",
      rationale: "理由是内容，不放进短摘要。",
    },
    propose_story_line: {
      color: "颜色是内容，不放进短摘要。",
      rationale: "理由是内容，不放进短摘要。",
    },
    propose_card_category: {
      rationale: "理由是内容，不放进短摘要。",
    },
    propose_text_ref: {
      ref_id:
        "那一段的 id 作者认不出来（不是名字，是一串字母数字）。改那一支句子说「改成哪一段」，删那一支只说是哪个节点——" +
        "删的是哪一段由卡上那一段的起止说（`refSpanFace`），印一个 id 比不印更难读。",
      time_point_id: "对应时间是内容，卡上那一行「对应时间」完整显示；这一句只说节点落在书稿哪里。",
      rationale: "理由是内容，不放进短摘要。",
    },
    propose_volume: {
      outline: "卷纲是内容，由变更清单完整显示。",
      rationale: "理由是内容，不放进短摘要。",
    },
    // 笔记（G 单）：正文只取第一行当名字进句子（新建那一支），整段由变更清单完整显示。
    propose_note: {
      rationale: "理由是内容，不放进短摘要。",
    },
    propose_chapter: {
      volume_id: "卷是定位，但 rename / remove 两支根本不读它。",
      title: "新章名是内容，不放进定位摘要。",
      text: "正文是内容，由变更清单完整显示。",
      outline: "章纲是内容，由变更清单完整显示。",
      rationale: "理由是内容，不放进短摘要。",
    },
    propose_chapter_structure: {
      new_title: "新章名由变更清单完整显示。",
      rationale: "理由是内容，不放进短摘要。",
    },
    /*
      ~~propose_beat：title「新节拍标题是内容」、color「颜色是内容」、tail_following「跟随尾部是内容」~~——H 单（作者 10-15）起这三格各有一支
      专门改它（rename / set_color / set_tail_following），那一句说的就是改成什么，三格都进句子，豁免拿掉，让「甲」照常查它们。
    */
    propose_beat_structure: {
      new_title: "新节拍标题由变更清单完整显示。",
      rationale: "理由是内容，不放进短摘要。",
    },
    // 同一处的每一版（单子 order-be-ai-sees-versions）。
    read_proposal_versions: {
      item_id: "一条提议的 id：抬头不印编号（作者 10-15），这一侧也没有提议 id 的查表；看了哪几版写在「过程」那一步底下。",
    },

  };
  /*
    `version_of`（单子 order-be-ai-sees-versions）：记成提议的 propose_* 都带这一格——AI 把这一条标成哪一版的同一处新版本。它是一条提议的 id，
    抬头不印编号，换一个 id 句子也不该变；作者看到的是卡组里那一家多一页（「版本 N」，卡那一侧照回包的 `versionNumber` 画）。所有带它的工具一条理由。
  */
  for (const name of Object.keys(contract).filter((one) => contract[one].includes("version_of"))) {
    PARAM_NOT_IN_SENTENCE[name] = {
      ...PARAM_NOT_IN_SENTENCE[name],
      version_of: "指向哪一版的提议 id，抬头不印编号；作者看到的是卡组里那一家多一页（版本 N）。",
    };
  }

  /**
   * 按**参数名**给两个说得过去的值：`[本来的, 换一个]`。表里没有的名字一律喂
   * `["—", "＝"]`（两个不一样的非空字符串）。
   *
   * 第二列是「甲」的第二道探针要用的——两个值都得**合法**（不能让句子退回 null），
   * 而且换过去之后**句子必须跟着变**，否则那个参数就没在句子里说话。
   *
   * 这张表的键是「参数名」不是「工具名」，故意的：它不知道谁读谁，所以它漂不到
   * 「前端以为后端会发什么」那边去。
   */
  const SAMPLES: Record<string, readonly [unknown, unknown]> = {
    query: ["灯塔", "钟楼"],
    // 真假一格（H 单 `propose_beat` 的 `set_tail_following`）：给两个字串那一支出不了句子。
    tail_following: [true, false],
    // 真假一格（F 单 `propose_writing_rule` 的 `set_enabled`），同上。
    enabled: [true, false],
    /*
      T7 R3 的拆 / 合两支用的是 `ids`（不带族名前缀）。**两列长度和内容都不一样**：拆那一
      支只看第一个，合那一支印全部——只换长度的话，拆那一支两列印出同一句，探针会报
      「`ids` 对句子没影响」。
    */
    ids: [["c1", "c2", "c3"], ["c2"]],
    include: [["versions", "appearances"], ["aliases_terms"]],
    version_at_ids: [["t1", "t2", "t3"], ["t1"]],
    split_at_text: ["一二三四五六七八九十", "另起一段的头几个字"],
    keep_id: ["c2", "c1"],
    chapter_ids: [["c1", "c2", "c3"], ["c1"]],
    beat_ids: [["b1", "b2", "b3"], ["b5"]],
    // `check_draft` 对照的那几张卡（作者 10-15 起印名字，~~整份 `JSON.stringify`~~）：数组，两份换着名字不同。
    card_ids: [["k1", "k5"], ["k1"]],
    chapter_id: ["c1", "c2"],
    paragraph_start: [3, 4],
    paragraph_end: [9, 10],
    // 读章索引的章号（第 1b 步）：起点不给是第 1 章，所以样例别用 1——拿掉它要看得出句子变了。
    from_chapter: [3, 5],
    to_chapter: [8, 9],
    // 未回收的事（第 2b 步）：两个都别用缺省值（不给 / 0），拿掉它要看得出句子变了。
    up_to_chapter: [5, 7],
    recent_resolved: [3, 4],
    // 读前面的对话（单 33 第二步）：读到的别和读起的一样（一样就只说一轮，拿掉 to_round 看不出句子变了）。
    from_round: [3, 4],
    to_round: [5, 6],
    at: ["t1", "t2"],
    // 结构族那五个工具的槽。**三个时刻槽故意给三组互不相同的值**：给同一组的话，
    // `propose_time_point_move` 的完整句子会是「时间点移动 · 雨夜之后 · 到「雨夜
    // 之后」下 · 排在「雨夜之后」之后」——两道探针照样咬得住（拿掉和换值都仍然
    // 让句子变），可真红的时候那条报文没法读。
    //
    // 上面那棵夹具时间轴只认得 `t1`，`t2` / `t3` 一律原样显示 id——**那正是「换不到
    // 就原样显示 id」这条规矩本身**，不是夹具缺了东西，别去补。
    id: ["t1", "t2"],
    parent_id: ["t2", "t3"],
    after_id: ["t3", "t1"],
    title: ["新的一刻", "另起一刻"],
    // 在场区间那两头。**第一列走哨兵那一句、第二列走真时刻**——两句话形状完全不同
    // （「打一开始就在」对「从「X」起」），第二道探针换过去句子一定跟着变。
    //
    // 两列都得**合法**：`"origin"` / `"forever"` 不是随手挑的字符串，它们是后端定给
    // AI 的那两个词，原样进 args，句子里印成「打一开始就在」/「一直到最后」。
    //
    // **两个槽的任何一列都不和 `id` 那一列的同一列撞值**（`id` 是 `["t1", "t2"]`）：
    // 撞上的话完整句子读成「概念在场区间修改 · t2 · … · 到「t2」为止」，两道探针
    // 照样咬得住，可真红的时候那条报文没法读。同上面三个时刻槽、`b_id` 那两条理由。
    //
    // 换成缺省那两个 `["—", "＝"]` 也是绿的——它们会走「换不到就原样显示 id」印成
    // 「从「—」起」，那是**拿两个假 id 当时刻用**，读起来不像话。所以这两条得写出来。
    exists_from: ["origin", "t1"],
    exists_until: ["forever", "t3"],
    // 新建设定卡、换分类那一格分类。缺省那两个（`["—", "＝"]`）两道探针也照样咬得住，可句子会
    // 读成「分类「—」」——真红的时候那条报文没法读。同上面几条写出真值的理由。
    card_type: ["人物", "地点"],
    /*
      改字段值（`propose_card` 的 `set_fields`，C2）那一格是**一张「字段名 → 值」的表**。缺省样例是字符串 `"—"`，那一支收到它就说不出话
      （同 `directions` 那条：样例要和参数的类型对得上）。两列**字段名不一样**——句子印的是字段名，只换值的话第二道探针看见的是同一句。
    */
    fields: [{ 境界: "金丹", 阵营: "反派" }, { 驻地: "南城" }],
    /*
      改别名（`propose_card` / `propose_relation` 的 `set_aliases`，E 单）那一格是**一串字**。缺省样例是字符串 `"—"`，那一支收到它就说不出话（同
      `fields` 那条：样例要和参数的类型对得上）。第二列是空的——「清空别名」，句子一定跟着变。
    */
    aliases: [["老沈", "沈大人"], []],
    /*
      改方向（`propose_relation` 的 `set_directed`，E 单）那一格是**真假**。缺省那两个字符串在句子那一侧都不是真假（整句说不出话），也都是「真」
      ——换过去句子一个字不变，「甲」会报「`directed` 对句子没影响」，而那是夹具的毛病。
    */
    directed: [true, false],
    // 缺省那个 `"—"` 不是 dict，`propose_description_change` 拿到它就说不出话——
    // 而那会红在「乙」上，报成「合同里有、前端说不出话」。那是夹具的毛病，不是
    // 代码的。喂两条**在上面那棵夹具作品树里反查得到**的 target，而且两条的标签
    // 不一样（概念卡 / 关系卡），第二道探针才有得比。
    target: [
      { kind: "concept", id: "k1" },
      { kind: "concept", id: "r1" },
    ],
    // `read_card_versions` 的那一组时刻。**喂的必须是数组**：表里没有的名字会落到
    // `FALLBACK_SAMPLES` 那两个**字符串**上，而句子读的是这个值的 `.length`——喂
    // 字符串的话「一个字符算一个时刻」会悄悄成立，句子照样出得来，探针照样绿。
    //
    // **两列长度故意不一样**（3 个 / 1 个）：句子里说的是「几个时间点」，两列都给
    // 三个的话，第二道探针换过去看见的是一模一样的句子，于是报「at_ids 没进句
    // 子」——那会是夹具的毛病，不是代码的。照 `chapter_ids` 那条写。
    // `read_context_list` 的节拍槽。`b5` 在上面那棵夹具作品树里换得到标题、`b7`
    // 换不到原样显示 id——两列因此长得不一样。**这两条正好也是「换得到」和「换
    // 不到」各一条**，不是随手挑的。
    beat_id: ["b5", "b7"],
    // 同一个工具的选区。两条都**短于 12 个字**是故意的：这一段按 `exact_text`
    // 那套截到 12 个字，两条长文只要前十二个字一样，截完就一模一样，第二道探针
    // 会看见同一句话。截断本身由下面 `read_context_list` 那个 describe 咬着，
    // 这里只负责「换一条选区，句子得跟着变」。
    selection: ["名册上第三十七行", "灯塔熄灭那一夜"],
    // 改计划节点挂的时间点（`propose_plan_node` 的 `set_time`，作者 10-07）。缺省那两个也咬得住，可句子会读成
    // 「时间改到「—」」——真红的时候报文没法读。`t1` 换得到「雨夜之后」、`t2` 原样显示 id。
    time_point_id: ["t1", "t2"],
    // 关系那一族的两端，喂的都是概念卡 id。**`k1` 在上面那棵夹具作品树里反查得到、
    // `k2` 反查不到原样显示 id**——照 `beat_id` 那条写，两列正好是「换得到」和「换
    // 不到」各一条。
    a_id: ["k1", "k2"],
    // 另一端第一列喂 `k5`（反查得到「程录事」），第二列才换回 `k1`。**两端第一列
    // 不能是同一张卡**：那样完整句子读成「关系新增 · 沈砚 ↔ 沈砚」，两道探针照样
    // 咬得住，可真红的时候那条报文没法读。同上面三个时刻槽那条理由。
    b_id: ["k5", "k1"],
    /*
      段号那一路是**数字**（T4）。缺省样例是 `"—"`（一个字符串），喂给它的话
      `after_paragraph` 这类参数根本进不了那一支——探针于是报「这个参数对句子没影响」，
      而真正的原因是它压根没被行使到。样例要和参数的类型对得上，探针才问得出东西。
    */
    after_paragraph: [2, 5],
    // T7 R2：工具参数那一套（落库那一套 `replace_from` / `delete_from` 没改，见下）。
    from_paragraph: [2, 3],
    to_paragraph: [3, 4],
    replace_from: [2, 3],
    replace_to: [3, 4],
    delete_from: [4, 5],
    delete_to: [4, 6],
    head: ["第二段的字。", "另一个开头。"],
    /*
      `offer_directions` 的那一格是**一组对象**（T8）。缺省样例是字符串 `"—"`，喂给它
      的话句子读不出任何标题、两列还长得一模一样，探针于是报「`directions` 对句子没影
      响」——而真正的原因是样例和参数的类型对不上（同 `after_paragraph` 那条）。

      两列**个数和标题都不一样**：只换个数的话，句子里印标题那一段换了内容也照样被
      「长度不同」盖过去；只换标题的话，漏印个数同理。
    */
    directions: [
      [
        { id: "d1", title: "收在动作上", note: "不写心理。" },
        { id: "d2", title: "保留心理", note: "让两个人说出来。" },
      ],
      [{ id: "d9", title: "改成对话推进", note: "整段改成对白。" }],
    ],
    /*
      `list_chapters` 那三格（2026-09-24）。翻页的两格是**数字**：缺省样例 `"—"` 喂进去，句子直接说不出话（页码算不出来），「乙」
      会报成「合同里有、前端说不出话」——那是夹具的毛病。两列取不同的值，第二道探针换过去页码一定跟着变。`limit` 另外两个用它的
      工具（`search_manuscript` / `find_style_examples`）在豁免表上，这两个数对它们没有影响。
    */
    volume_id: ["v1", "v2"],
    offset: [25, 50],
    limit: [25, 10],
    // `propose_outline` 那一格：只认 chapter / volume，缺省样例两列都认不出，句子一句都说不出来。
    scope: ["chapter", "volume"],
    /*
      `decide_proposals` 那一格（作者 2026-10-11）：一组 `{item_id, decision}`。缺省样例 `"—"` 不是数组，句子说不出话；两列采纳 / 拒绝的
      条数不一样，第二道探针换过去句子跟着变。
    */
    decisions: [
      [
        { item_id: "i1", decision: "adopt" },
        { item_id: "i2", decision: "reject" },
      ],
      [{ item_id: "i3", decision: "reject" }],
    ],
  };
  const FALLBACK_SAMPLES = ["—", "＝"] as const;

  /**
   * 同一个参数名在两个工具里装的东西不一样的那几处，按工具另给（D，作者 10-14）：`propose_card_category` 的 `fields` 是一张**字段表**
   * （`[{name, type, options}]`），`propose_card` 的 `fields` 是「字段名 → 值」——共用上面那一份，分类那一支收到一张 dict 就说不出话（同
   * `directions` 那条：样例要和参数的类型对得上）。`kind` 是分类那一支建的是概念分类还是关系分类，别的工具没有这一格。两列名字不一样。
   */
  const SAMPLES_BY_TOOL: Record<string, Record<string, readonly [unknown, unknown]>> = {
    // 守则的适用范围（作者 10-21 使用意见第 8 条）：和 `propose_outline` 那个同名的 `scope` 不是一回事——这里是四档的一串，两列取不同的几档。
    propose_writing_rule: {
      scope: [["text"], ["outline", "setting"]],
    },
    propose_card_category: {
      kind: ["concept", "relation"],
      fields: [
        [
          { name: "境界", type: "single", options: ["练气", "金丹"] },
          { name: "阵营", type: "text" },
        ],
        [{ name: "驻地", type: "text" }],
      ],
      name: ["人物", "角色"],
    },
    // 查名字（第 2a 步）：`name` 是要查的那个名字（不是分类名那一格）。
    lookup_name: {
      name: ["沈砚", "林照"],
    },
    // 交接单那两个（正文模型）：字数是数（缺省样例是字串，句子里那一截出不来）。
    draft_handoff: { length: [300, 500] },
    write_prose: { length: [300, 500] },
    // 找文风样子（第 2e 步）：`kind` 要合法的两档（缺省两个字串都当 auto，换过去句子一个字不变）；拿掉 `narration` 回到 auto（有人物算对白），句子跟着变。
    find_style_examples: {
      name: ["沈砚", "林照"],
      keywords: ["雨夜 对峙", "青绫纸"],
      kind: ["narration", "any"],
    },
  };

  const sampleFor = (param: string, which: 0 | 1, name?: string): unknown =>
    ((name === undefined ? undefined : SAMPLES_BY_TOOL[name]?.[param]) ?? SAMPLES[param] ?? FALLBACK_SAMPLES)[which];

  const argsFrom = (
    params: readonly string[],
    which: 0 | 1,
    action?: string,
    name?: string,
  ): Record<string, unknown> => {
    const built = Object.fromEntries(params.map((param) => [param, sampleFor(param, which, name)]));
    // `action` 不走样例表：它的合法值是每个工具自己的（见 `ACTIONS`），
    // 喂一个缺省字符串的话那一支整个走不到 `default` 之外。
    // ~~`search_manuscript` 分支靠的是 `mode` 那一格~~：第 2f 步 `mode` 只剩一档，不再分支（见 `ACTIONS` 上那段）。
    if (action !== undefined) built.action = action;
    return built;
  };

  /** 这个工具要按哪几种 action 试。不带 `action` 那一格的，就一支（`undefined`）。 */
  const actionsOf = (name: string): readonly (string | undefined)[] =>
    ACTIONS[name] ?? [undefined];

  const summaryOf = (name: string, args: Record<string, unknown>): string | null =>
    toolSummary(name, args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("合同得盖住 prd §3 那张表上的每一个工具 —— 空合同会让下面两条静静地全绿", () => {
    // 下面两条都在遍历合同。合同要是空的、或者少了某个工具，它们一条都不会红，
    // 只会一声不吭地跳过去。先把这件事拦住。
    for (const name of IN_THE_PRD_TABLE) {
      expect(Object.keys(contract), `${name} 在 prd §3 的句式表上，却不在合同里`).toContain(name);
    }
    /*
      **没有参数的工具要点名**（2026-09-24，`list_story_lines`）。合同由后端测试从模型 schema 生成，空名单只可能是它真没参数；
      可一个本来有参数的工具名单掉成空的，下面「甲」对它就整个空转——所以照旧要非空，只放过这里点了名的。
    */
    const NO_PARAMETERS = ["list_story_lines", "list_card_categories", "read_book_map"];
    for (const [name, params] of Object.entries(contract)) {
      expect(
        Array.isArray(params) && (params.length > 0 || NO_PARAMETERS.includes(name)),
        `${name} 在合同里没有参数名单`,
      ).toBe(true);
    }
    for (const name of NO_PARAMETERS) {
      expect(contract[name], `${name} 点名说没有参数，可合同里它有参数或者不在了`).toEqual([]);
    }
  });

  // 变异点：不认 `item_id`，查提议里那一段时写成「无正文」（AITRUST 第 6 条加的参数，12-23 整门槛红出来的）。
  it("check_draft 给的是提议编号：说「提议里的那一段」，不印编号、不说「无正文」；给了正文照旧印开头几个字", () => {
    expect(summaryOf("check_draft", { chapter_id: "c1", item_id: "7ee885d1-4599" })).toMatch(/的草稿（提议里的那一段 · 此刻）$/);
    expect(summaryOf("check_draft", { chapter_id: "c1", draft_text: "沈砚推门出去，雨还没停" })).toMatch(/的草稿（沈砚推门出去，雨 · 此刻）$/);
    expect(summaryOf("check_draft", { chapter_id: "c1" })).toMatch(/的草稿（无正文 · 此刻）$/);
  });

  it("甲 · 合同里的每个参数都得对句子有影响 —— 后端改一个参数名，这里就红", () => {
    // 判定方式是**动它再看句子变不变**，而不是去代码里找那个字符串：拿掉
    // `title_or_id` 句子不变，只可能是 `toolSummary` 读的根本不是这个名字。
    //
    // 这条钉的是 `read_chapter` / `search_text` / `read_timeline` 那三支——它们的
    // 参数名散在各自的小函数里，而且少一个参数往往还是出得来句子的（`read_timeline`
    // 丢了 `at` 会退回「读取时间轴」），只比对「有没有句子」抓不住。
    //
    // **两道探针，任一不动就算掉出句子：**
    // 1. 拿掉它——抓「句子里根本没读这个名字」；
    // 2. 换一个合法值——抓「只校验、不印」。第二道是必须的：把
    //    `propose_text_change` 的句子改成只印章节名、`exact_text` 那两行校验
    //    留着，第一道探针会说「没了它句子就变 null 了，算数」，可作者眼前同一章
    //    的三笔提议还是三行一模一样的字。
    //
    // **一次收齐再断言，不是逐条 expect。** 逐条的话第一个失败就把这条测试打断，
    // 报文里只看得见一个参数名——而这道守卫真正要回答的是「一共有几个参数掉出了
    // 句子」。把豁免表整张清空时，要一眼看见掉出去的是哪几个。
    const wordless: string[] = [];
    for (const [name, params] of Object.entries(contract)) {
      const exempt = PARAM_NOT_IN_SENTENCE[name] ?? {};
      for (const param of params) {
        // 明写在豁免表上的那几个：句子里没有它是一个**决定**，不是漏。
        if (exempt[param] !== undefined) continue;
        /*
          **按 action 逐支试，有一支印出来就算数**（T7）。

          合并之后一个工具带好几种动作，而一格参数往往**只在其中一支里用得上**
          （`propose_time_point` 的 `id`：`add` 那一支根本没有 id，`move`/`edit`/`remove`
          才有）。固定用一支试的话，那些格会被整批报成「掉出句子」，于是只能写进豁免表
          ——而豁免一写，它在真正用得上的那一支里掉出去也没人管了。

          所以问的是「**有没有任何一支**把它印出来」。这仍然拦得住要拦的那件事：后端改了
          参数名，它在**每一支**里都取不到值。
        */
        const seen = actionsOf(name).some((action) => {
          const full = argsFrom(params, 0, action, name);
          const complete = summaryOf(name, full);
          // 这一支整个说不出话：那是「乙」的事，这里不当成「这一格没印」。
          if (complete === null) return false;
          const dropped = { ...full };
          delete dropped[param];
          const swapped = { ...full, [param]: sampleFor(param, 1, name) };
          if (param === "action") {
            // `action` 自己：换成**另一支**才问得出它有没有影响（换个乱值只会掉进
            // `default` 那一支，句子变 null，看着像「有影响」）。
            return actionsOf(name).some(
              (other) =>
                other !== action && summaryOf(name, argsFrom(params, 0, other, name)) !== complete,
            );
          }
          return summaryOf(name, dropped) !== complete && summaryOf(name, swapped) !== complete;
        });
        if (!seen) wordless.push(`${name} 的 \`${param}\``);
      }
    }
    expect(
      wordless,
      `这些参数——从 args 里拿掉、或者换一个值——句子一个字没变。` +
        `要么 toolSummary 读的不是合同里这个名字（后端改名了？），` +
        `要么它只被校验、没被印出来（拿掉会 null，换一个值却没反应），` +
        `要么这个参数在句式里根本没有位置——后者得先改 prd §3 那张表，` +
        `再连同理由写进 \`PARAM_NOT_IN_SENTENCE\`。`,
    ).toEqual([]);
  });

  it("「故意不进句子」名单里不许有合同上没有的工具名或参数名 —— 那是过期的豁免", () => {
    // 遍历方向是**表 → 合同**，不能反过来。反过来（遍历合同去查表）只会证明
    // 「表是合同的子集」——而那是「甲」跳过去的方向，永远绿。后端把 `rationale`
    // 改名成 `reason`，只有这个方向会红：表上那条豁免指向一个不存在的参数，
    // 于是 `reason` 悄悄地从此不受「甲」管。
    for (const [name, params] of Object.entries(PARAM_NOT_IN_SENTENCE)) {
      expect(
        Object.keys(contract),
        `\`PARAM_NOT_IN_SENTENCE\` 上有 ${name}，可它已经不在合同里了——删掉它这一整条。`,
      ).toContain(name);
      for (const param of Object.keys(params)) {
        expect(
          contract[name] ?? [],
          `\`PARAM_NOT_IN_SENTENCE\` 给 ${name} 豁免了 \`${param}\`，可合同里它没有这个参数。` +
            `后端把它改名或删了——这条豁免现在挡的是空气，而真正的那个参数没人管。`,
        ).toContain(param);
      }
    }
  });

  it("乙 · 合同里的每个工具，要么出得来句子，要么在「故意不出句子」名单上", () => {
    // 这条钉的是**新工具落地时前端不会悄悄留空**，也顺手接住了「甲」漏下的那一类：
    // `read_setting_card` 这种只有一个参数的，参数名一改，整句话就没了——在这里
    // 表现成「合同里有、前端说不出话」。
    for (const [name, params] of Object.entries(contract)) {
      /*
        **每一支 action 都要出得来话**（T7）。合并之后一个工具带好几种动作，只试一支的话，
        另外三支整支没写也照样绿——而作者在协作栏读到的正是那一句。
      */
      const speaks = actionsOf(name).every(
        (action) => summaryOf(name, argsFrom(params, 0, action, name)) !== null,
      );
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

  it("丙 · 同一个工具的不同 action，说出来的不是同一句话", () => {
    /*
      T7 把一族动作合并成一个工具之后，这一条才谈得上。CONTROL 的原话：「「提议章」和
      「改章名」不是一回事」——作者在协作栏读到的就是这一行，四种动作印同一句的话，他分不出
      这一笔是加了一个时刻还是删了一个。

      「乙」只问出不出得来话，出得来但四支一模一样它照样绿；这一条问的是**互不相同**。
    */
    for (const [name, actions] of Object.entries(ACTIONS)) {
      const said = actions.map((action) => summaryOf(name, argsFrom(contract[name], 0, action, name)));
      expect(new Set(said).size, `${name} 的 ${actions.length} 种 action 里有说出同一句话的：${said.join(" / ")}`).toBe(
        actions.length,
      );
    }
  });

  it("ACTIONS 那张手写表也要跟着合同 —— 名字还在、而且那个工具真有 action 这一格", () => {
    // 这张表是手写的（合同里只有参数名、没有枚举值），所以它自己也会过期。
    for (const [name, actions] of Object.entries(ACTIONS)) {
      expect(Object.keys(contract), `ACTIONS 上有 ${name}，可它已经不在合同里了`).toContain(name);
      /*
        分支靠的那一格叫 `action`，**必须有**：没有说明这张表指着一个不存在的分支。~~`mode` 也认（`search_manuscript`）~~：第 2f 步
        那一格只剩一档，不再分支。
      */
      expect(contract[name].includes("action"), `ACTIONS 给 ${name} 列了动作，可它没有 action 这一格`).toBe(true);
      expect(actions.length).toBeGreaterThan(1);
    }
    // 反方向：合同里带 action 的工具，都得在这张表上——不然「乙」「丙」够不到它。
    const withAction = Object.entries(contract)
      .filter(([, params]) => params.includes("action"))
      .map(([name]) => name);
    expect(withAction.filter((name) => ACTIONS[name] === undefined)).toEqual([]);
  });

  it("「故意不出句子」名单里不许有合同上没有的名字 —— 那是过期的豁免", () => {
    for (const name of Object.keys(NO_SENTENCE_ON_PURPOSE)) {
      expect(Object.keys(contract), `${name} 已经不在合同里了，删掉它这一条豁免`).toContain(name);
    }
  });

  it("绊线 · 「故意不出句子」名单空着 —— 往里加名字会同时把「甲」对那个工具关掉", () => {
    // 这条不是在禁止豁免，是在**逼一个决定被看见**。
    //
    // 「甲」是这么写的：`if (complete === null) continue`。工具整个说不出话就跳过，
    // 而「故意不出句子」名单正是让一个工具合法地说不出话——两件事凑在一起，被豁免
    // 的工具连**参数**一起逃出「甲」的管辖：后端给它加十个参数、改光所有参数名，
    // 这一整个 describe 一条都不会红。今天名单空着，洞是关着的。
    //
    // 要真的加一个进去，先决定它的参数怎么办（比如在这里钉死它在合同里的参数
    // 名单，让后端一改就红），再把这条绊线连同那个决定一起改掉。**不许只删这条。**
    expect(
      Object.keys(NO_SENTENCE_ON_PURPOSE),
      `名单不再是空的了。先读上面那段：被豁免的工具的参数会一起逃出「甲」。`,
    ).toEqual([]);
  });
});

/**
 * `now` 不许原样印给作者（71-FE）。
 *
 * 模型按后端说明书写 `at: "now"` 是**完全合法**的（`agent_tools.py` 的
 * `resolve_at_alias` 认它）。面板不认的话，`timePointTitle` 会落进「换不到就原样显示
 * id」那条兜底，屏幕上出现「读取时间点 · now」——**那条兜底本身没错**（69-FE 专门钉过），
 * 错的是 `now` 压根不该走到它跟前。
 *
 * 规矩和后端**同一条、同一个形状**：`"now"` → 此刻的时刻 id；没有此刻的时候
 * `"now"` 等价于 `"origin"`；其它值原样不动。
 */
describe("工具摘要 · 「此刻」这个别名", () => {
  describe("有此刻的时候，印的是那一刻的标题", () => {
    it("read_timeline 的 at：`now` 印成此刻那一刻，句子里不许出现 `now`", () => {
      const summary = toolSummary(
        "read_timeline",
        { at: "now" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      );
      expect(summary).toBe("读取时间点 · 雨夜之后");
      // 反着钉一遍：这个英文词不许漏到屏幕上，哪怕句子别处看着正常。
      expect(summary).not.toContain("now");
    });

    it("read_context_list 的 at：同一条规矩，同一个词", () => {
      const summary = toolSummary(
        "read_context_list",
        { chapter_id: "c1", at: "now" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      );
      expect(summary).toBe("重算上下文清单 · 第三章 · 在「雨夜之后」");
      expect(summary).not.toContain("now");
    });

    it("propose_card（set_description）的 at：同一条规矩，同一个词", () => {
      const summary = toolSummary(
        "propose_card",
        { action: "set_description", id: "k1", description: "x", rationale: "y", at: "now" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      );
      expect(summary).toBe("概念描述修改 · 沈砚 · 在「雨夜之后」");
      expect(summary).not.toContain("now");
    });

    it("propose_card（set_existence）的两头：`now` 在哪一头都得认", () => {
      // 两头**各喂各的值**：两头都喂 `now` 的话，句子读成「从「雨夜之后」起 · 到
      // 「雨夜之后」为止」，只认对一头的实现照样绿。
      const summary = toolSummary(
        "propose_card",
        { action: "set_existence", id: "k1", exists_from: "now", exists_until: "t2", rationale: "y" },
        lookup,
        twoTimeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      );
      expect(summary).toBe("概念在场区间修改 · 沈砚 · 从「雨夜之后」起 · 到「灯塔熄灭」为止");
      expect(summary).not.toContain("now");
    });

    it("另一头也认：`exists_until: \"now\"`", () => {
      expect(
        toolSummary(
          "propose_card",
          { action: "set_existence", id: "k1", exists_from: "t2", exists_until: "now", rationale: "y" },
          lookup,
          twoTimeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          nowT1,
        ),
      ).toBe("概念在场区间修改 · 沈砚 · 从「灯塔熄灭」起 · 到「雨夜之后」为止");
    });
  });

  describe("没有此刻的时候，`now` 等价于 `origin`", () => {
    // **这一支是后端 `resolve_at_alias` 的后一半，照抄**：`now if now_time_id is not
    // None else "origin"`。前端另立一条（比如「说不出来就只印工具名」、或者原样把
    // `now` 留下），作者读到的就和后端真正拿去改的那一刻不是一回事了。
    //
    // 这一支和上面那一支是**两个方向**，只做一个等于只对了一半：只认「有此刻」的
    // 实现在新作品上（时间轴还是空的）会把 `now` 原样印出来。

    it("read_timeline：落到「初始」，不是 `now`、也不是只剩工具名", () => {
      const summary = toolSummary(
        "read_timeline",
        { at: "now" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      );
      expect(summary).toBe("读取时间点 · 初始");
      expect(summary).not.toContain("now");
    });

    it("read_context_list / propose_card：一样落到「初始」", () => {
      expect(
        toolSummary(
          "read_context_list",
          { chapter_id: "c1", at: "now" },
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBe("重算上下文清单 · 第三章 · 在「初始」");
      expect(
        toolSummary(
          "propose_card",
          { action: "set_description", id: "k1", description: "x", rationale: "y", at: "now" },
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBe("概念描述修改 · 沈砚 · 在「初始」");
    });

    it("propose_card_existence：`now` 走的是 `origin` 那一支，印「打一开始就在」", () => {
      expect(
        toolSummary(
          "propose_card",
          { action: "set_existence", id: "k1", exists_from: "now", rationale: "y" },
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          noNow,
        ),
      ).toBe("概念在场区间修改 · 沈砚 · 打一开始就在");
    });
  });

  describe("`origin` / `forever` 一个字没变", () => {
    // 认 `now` 是**在进这些分支之前**换掉一个值，不是在这些分支里各加一句 if。所以
    // 顺手把 `origin` 也映射到此刻，是一种很容易写出来的写法——而它会把作者亲手选的
    // 「打一开始就在」改成「从某一刻起」。这三条就是钉那件事。

    it("read_timeline 的 `origin` 还是「初始」，哪怕此刻是 t1", () => {
      expect(
        toolSummary(
          "read_timeline",
          { at: "origin" },
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          nowT1,
        ),
      ).toBe("读取时间点 · 初始");
    });

    it("在场区间那两个哨兵都不受此刻影响", () => {
      expect(
        toolSummary(
          "propose_card",
          { action: "set_existence", id: "k1", exists_from: "origin", exists_until: "forever", rationale: "y" },
          lookup,
          timeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          nowT1,
        ),
      ).toBe("概念在场区间修改 · 沈砚 · 打一开始就在 · 一直到最后");
    });

    it("真时刻 id 原样不动 —— 只有 `now` 那一个词会被换", () => {
      expect(
        toolSummary(
          "read_timeline",
          { at: "t2" },
          lookup,
          twoTimeLookup,
          cardLookup,
          beatLookup,
          descendantLookup,
          nowT1,
        ),
      ).toBe("读取时间点 · 灯塔熄灭");
    });
  });

  it("read_card_versions 的 at_ids **故意不认** `now`", () => {
    // 「为什么不做」，写在这里免得下一个人照着「五个口子」的说法把它补上：
    //
    // **这个工具的摘要句只印个数（`· N 个时间点`），`at_ids` 里的值一个都不会印到屏幕
    // 上，所以 `now` 从来走不到作者跟前——换了没有任何人看得见。** 后端在 `at_ids`
    // 里是解析 `now` 的（`agent.py` 那一处），两边这处不对称是故意的：后端要拿那几个
    // id 去查数据，面板只数了个数。
    expect(
      toolSummary(
        "read_card",
        { include: ["versions"], id: "沈砚", version_at_ids: ["now", "t1"] },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      ),
    ).toBe("读取设定卡 · 沈砚 · 历次改动 · 2 个时间点");
  });
});

/**
 * 「根据：」那一行的夹具：八个参数和上面那些 `toolSummary(...)` 完全一样，
 * 一批查表、一个「此刻」。两个函数的参数表是同一张，所以这里也只包一层。
 */
const basis = (name: string, args: unknown): string | null =>
  basisLine(name, args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

describe("工具摘要 · 拆章 / 拆节拍的定位句", () => {
  it("propose_chapter_structure（split）：查得到章名，并只保留 at_text 前 8 个字", () => {
    expect(
      toolSummary(
        "propose_chapter_structure",
        { action: "split", ids: ["c1"], split_at_text: "一二三四五六七八九十", new_title: "新章", rationale: "r" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("章节拆分 · 第三章 · 从「一二三四五六七八」起");
  });

  it("propose_chapter_structure（split）：查不到章名时退回 chapter_id", () => {
    expect(
      toolSummary(
        "propose_chapter_structure",
        { action: "split", ids: ["missing"], split_at_text: "一二三四五六七八九", new_title: "新章", rationale: "r" },
        noLookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("章节拆分 · missing · 从「一二三四五六七八」起");
  });

  it("propose_beat_structure（split）：查得到节拍名，并只保留 at_text 前 8 个字", () => {
    expect(
      toolSummary(
        "propose_beat_structure",
        { action: "split", ids: ["b5"], split_at_text: "一二三四五六七八九十", new_title: "新节拍", rationale: "r" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("节拍拆分 · 未拆的信 · 从「一二三四五六七八」起");
  });

  it("propose_chapter_structure（merge）：三个章按参数顺序显示，并标出中间的保留章", () => {
    expect(toolSummary("propose_chapter_structure", { action: "merge", ids: ["c1", "c2", "c3"], keep_id: "c2", rationale: "r" }, mergeChapterLookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow)).toBe("章节合并 · 第三章、第二章、第一章 · 保留第二章");
  });

  it("propose_chapter_structure（merge）：查不到章名时退回 id", () => {
    expect(toolSummary("propose_chapter_structure", { action: "merge", ids: ["x", "y", "z"], keep_id: "y", rationale: "r" }, () => null, timeLookup, cardLookup, beatLookup, descendantLookup, noNow)).toBe("章节合并 · x、y、z · 保留y");
  });

  it("propose_beat_structure（merge）：三个节拍按参数顺序显示，并标出中间的保留节拍", () => {
    expect(toolSummary("propose_beat_structure", { action: "merge", ids: ["b1", "b2", "b3"], keep_id: "b2", rationale: "r" }, lookup, timeLookup, cardLookup, mergeBeatLookup, descendantLookup, noNow)).toBe("节拍合并 · 夜试、未拆的信、第三拍 · 保留未拆的信");
  });

  it("propose_beat_structure（merge）：查不到节拍名时退回 id", () => {
    expect(toolSummary("propose_beat_structure", { action: "merge", ids: ["x", "y", "z"], keep_id: "y", rationale: "r" }, lookup, timeLookup, cardLookup, noBeatLookup, descendantLookup, noNow)).toBe("节拍合并 · x、y、z · 保留y");
  });

  it("propose_beat_structure（split）：查不到节拍名时退回 beat_id", () => {
    expect(
      toolSummary(
        "propose_beat_structure",
        { action: "split", ids: ["missing"], split_at_text: "一二三四五六七八九", new_title: "新节拍", rationale: "r" },
        lookup,
        timeLookup,
        cardLookup,
        noBeatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("节拍拆分 · missing · 从「一二三四五六七八」起");
  });
});

describe("根据 · read_chapter 那一行说的是「哪一章、哪几段」", () => {
  // 作者 2026-09-11 画的那一屏上，这一行原样是 `第三章 入司 · 第 12 段`：
  // **一个出处，不是一个动作。** 摘要行那边说的是「读取 第三章 第 12–13 段」，
  // 两句话措辞不同是故意的，段号的换算却必须是同一套（见最后那条）。

  it("两端都没给 —— 出处就是这一章，不带段号", () => {
    expect(basis("read_chapter", { chapter_id: "c1" })).toBe("第三章");
  });

  it("两端都给了、跨好几段 —— `· 第 {s+1}–{e} 段`", () => {
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_start: 11, paragraph_end: 14 })).toBe(
      "第三章 · 第 12–14 段",
    );
  });

  it("两端都给了、只有一段（`e === s + 1`）—— 收成一个段号，不印 `第 12–12 段`", () => {
    // M6 的靶子。一段就是一段，写成区间是在说「这里有好几段」——作者拿这一行去核
    // 对的时候，`第 12–12 段` 会让他先去找第二个段号。
    //
    // 摘要行那边**今天仍然印 `读取 第三章 第 12–12 段`**（下面第二句钉着）。那一句
    // 的文案家在 `prd.md` §3 的句式表上，不在这一单的范围里；这里只保证「根据」这
    // 一侧是对的，并把两边的差别写在明处，免得下一个人以为哪边是笔误。
    const args = { chapter_id: "c1", paragraph_start: 11, paragraph_end: 12 };
    expect(basis("read_chapter", args)).toBe("第三章 · 第 12 段");
    expect(
      toolSummary(
        "read_chapter",
        args,
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取 第三章 第 12–12 段");
  });

  it("只给了上界 —— `· 第 1–{e} 段`", () => {
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_end: 14 })).toBe(
      "第三章 · 第 1–14 段",
    );
  });

  it("只给了上界、而且只有一段 —— 同样收成一个段号", () => {
    // 单子的表里没有这一行。它落在和上面那条**同一条规矩**下（`first === last`
    // 就只印一个号），所以不另立一支：另立一支等于让同一件事有两种说法，而两种
    // 说法迟早各自漂。
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_end: 1 })).toBe("第三章 · 第 1 段");
  });

  it("只给了下界 —— `· 第 {s+1} 段起`", () => {
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_start: 11 })).toBe(
      "第三章 · 第 12 段起",
    );
  });

  it("换不到章名就原样印 id —— 同摘要行那条规矩", () => {
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_start: 11 })).toBe(
      "第三章 · 第 12 段起",
    );
    expect(
      basisLine(
        "read_chapter",
        { chapter_id: "c1", paragraph_start: 11 },
        noLookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("c1 · 第 12 段起");
  });

  it("没有 chapter_id —— 这一行没有主语，整行不出", () => {
    expect(basis("read_chapter", { paragraph_start: 11 })).toBeNull();
  });

  it("段号解不出来 —— 整行不出，不印一个编出来的段号", () => {
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_start: -1 })).toBeNull();
    expect(basis("read_chapter", { chapter_id: "c1", paragraph_end: 1.5 })).toBeNull();
  });

  it("和摘要行**共用同一套段号换算** —— 两句话说的必须是同一批段落", () => {
    /*
      这一条是 M3 的靶子，而且是它**唯一**一条把两边钉在一起的用例：把
      `paragraphRange` 里那个 `start + 1` 改成 `start`，下面两句必须**一起**红。
      只红一句，就说明有人又抄了一份换算——而两处换算迟早差一，差一在这里不是
      显示瑕疵：`第 5–105 段` 和 `第 6–105 段` 说的是两组不同的段落。
    */
    const args = { chapter_id: "c1", paragraph_start: 5, paragraph_end: 105 };
    expect(
      toolSummary(
        "read_chapter",
        args,
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("读取 第三章 第 6–105 段");
    expect(basis("read_chapter", args)).toBe("第三章 · 第 6–105 段");
  });
});

describe("根据 · 卡 / 计划节点 / 资料那四行走反查", () => {
  it("read_setting_card —— `{标题}（设定卡）`", () => {
    expect(basis("read_card", { id: "k1" })).toBe("沈砚（设定卡）");
  });

  it("read_card_versions —— `{标题}（设定卡）`", () => {
    // 「看了几刻」不进这一行：那是**怎么读的**，不是**读到了什么**。出处是这张卡。
    expect(basis("read_card", { id: "k1", version_at_ids: ["t1", "t2"] })).toBe(
      "沈砚（设定卡）",
    );
  });

  it("read_plan_node —— `{标题}（计划节点）`", () => {
    expect(basis("read_plan_node", { title_or_id: "n1" })).toBe("第三幕转折（计划节点）");
  });

  it("read_material —— `{标题}（参考资料）`", () => {
    expect(basis("read_material", { title_or_id: "m1" })).toBe("唐代官制（参考资料）");
  });

  it("**id 要走反查换成标题**，不许原样回显", () => {
    /*
      承重的一条。「根据」这一行是作者拿去核对的索引，印一串 id 等于没说。

      ~~`toolSummary` 那四支今天走的是 `echoSummary` / `readCardVersionsSummary`，把
      `title_or_id` **原样回显**——模型写 id 的那几次，摘要行上就是一串裸 id。~~
      那四支后来也接上了 `cardLabel`（经 `cardTitleSummary`），两侧从此说的是同一个
      名字；绑住两侧的是下面那个 describe「摘要行和「根据」行说的是同一张卡」。

      把 `cardBasis` 里的 `cardLabel(...)` 换回 `titleOrId`，这四句里前三句红。
    */
    expect(basis("read_card", { id: "k1" })).toBe("沈砚（设定卡）");
    expect(basis("read_plan_node", { title_or_id: "n6" })).toBe("当众揭穿（计划节点）");
    expect(basis("read_card", { id: "r1" })).toBe(
      "沈砚 →怀疑→ 程录事（设定卡）",
    );
    // ~~资料那一支反查不到，退回原值——见下一条。~~ 它现在也查得到了。
    expect(basis("read_material", { title_or_id: "m1" })).toBe("唐代官制（参考资料）");
  });

  it("反查不到就原样印 —— 同 `chapterName` / `timePointTitle` 那条规矩", () => {
    expect(
      basisLine(
        "read_card",
        { id: "k1" },
        lookup,
        timeLookup,
        noCardLookup,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toBe("k1（设定卡）");
  });

  it("四支各认各的族 —— 别族的 id 当查不到，退回原样印那个词", () => {
    /*
      ~~资料卡**注定**反查不到：这不是这一单漏接的线，是 `design.md` §4.3 定下的边界，
      `LookupCardLabel` 只认概念、关系、计划节点三种，没有第四种。于是 `read_material`
      这一行永远走「查不到就原样印」那一支。要不要补第六张查表是作者的裁决，不在这一
      单里定——写成用例是为了**这个限制一旦被悄悄改掉，这里会红**。~~

      那张查表 124-FE 补了，所以「注定查不到」这条前提没了，原来那条用例连同它断的
      `第三幕转折（参考资料）` 一起作废——那个输出正是这一单要治的病：后端 `read_material`
      去 `materials` 里找 `n1`，**什么都没找到、而且不抛**，屏幕上却印着一个计划节点
      现在的标题。

      今天的规矩和摘要行那一侧是同一条、走的是同一个 `cardLabel`：别族的 id 当查不到，
      退回原样印那个词。**每一行的第一句是地基**（那个 id 真的查得到、查到的是别族），
      否则这条退化成上面「反查不到就原样印」的复读。判据：把 `basisLine` 那四支的族
      参数去掉，这一条红。
    */
    for (const [name, id, otherKind, otherLabel, expected] of [
      ["read_card", "n1", "plan.node", "第三幕转折", "n1（设定卡）"],
      ["read_card", "m1", "material", "唐代官制", "m1（设定卡）"],
      ["read_card", "m1", "material", "唐代官制", "m1（设定卡）"],
      ["read_plan_node", "k1", "concept", "沈砚", "k1（计划节点）"],
      ["read_material", "k1", "concept", "沈砚", "k1（参考资料）"],
      ["read_material", "n1", "plan.node", "第三幕转折", "n1（参考资料）"],
    ] as const) {
      const args = name === "read_card" ? { id } : { title_or_id: id };
      expect(cardLookup(id)).toEqual({ kind: otherKind, label: otherLabel });
      expect(basis(name, args)).not.toContain(otherLabel);
      expect(basis(name, args)).toBe(expected);
    }
  });

  it("同族的 id 照样换 —— 族过滤不是把「根据」这一行的反查整个关掉", () => {
    // 少了这一条，把 `cardLabel` 改成永远退回 `id`（四支全都不查了）上一条照样全绿。
    expect(basis("read_card", { id: "r1" })).toBe(
      "沈砚 →怀疑→ 程录事（设定卡）",
    );
    expect(basis("read_card", { id: "k1" })).toBe("沈砚（设定卡）");
    expect(basis("read_plan_node", { title_or_id: "n6" })).toBe("当众揭穿（计划节点）");
    expect(basis("read_material", { title_or_id: "m1" })).toBe("唐代官制（参考资料）");
  });

  it("查不到的词照旧原样印 —— 族过滤没吃掉这一支", () => {
    // 「漕运图」不在 `cardLookup` 里（查表里的标签一个都不能拿来当查不到的词）。
    expect(basis("read_material", { title_or_id: "漕运图" })).toBe("漕运图（参考资料）");
    expect(basis("read_card", { id: "老鸦" })).toBe("老鸦（设定卡）");
  });

  it("没有 title_or_id —— 整行不出", () => {
    expect(basis("read_card", {})).toBeNull();
    expect(basis("read_card", {})).toBeNull();
    expect(basis("read_plan_node", { title_or_id: "" })).toBeNull();
    expect(basis("read_material", { title_or_id: 3 })).toBeNull();
  });
});

describe("同一次调用，摘要行和「根据」行说的是同一张卡", () => {
  /*
    这一单真正交付的东西不是「摘要行好看一点」，是**同一次读在屏幕上两处出现，必须
    是同一个名字**。作者看到的那一屏上这两行是挨着的：回合卡里一行
    `读取设定卡 · 沈砚`，底下「根据：」块里一行 `沈砚（设定卡）`。一处印 id、一处
    印标题，作者会以为这是两次不同的读。

    **判据：只改其中一侧，这个 describe 必须红。** 把 `cardTitleSummary` 退回原样回
    显 → `$tool` 那几行的前一句红；把 `cardBasis` 里的 `cardLabel(...)` 换回
    `titleOrId` → 后一句红。两边一起改才绿的用例，钉住的才是「两侧一致」而不是各写
    各的两句话。

    上面那些 describe 各自钉的是**一侧**；这里钉的是**两侧的关系**。两样都要：只有
    关系的话，两边一起坏掉会静悄悄地绿。
  */

  const SAME_CARD: ReadonlyArray<{
    tool: string;
    id: string;
    inSummary: string;
    inBasis: string;
    /** 这一支的 id 写在哪一格：`read_card` 是 `id`，另两支仍是 `title_or_id`（T7 R3 没动它们）。 */
    param?: string;
    /** 这一支要带的别的参数（`read_card` 的 `include`）。 */
    extra?: Record<string, unknown>;
  }> = [
    { tool: "read_card", id: "k1", inSummary: "读取设定卡 · 沈砚", inBasis: "沈砚（设定卡）" },
    {
      tool: "read_plan_node",
      id: "n1",
      param: "title_or_id",
      inSummary: "读取计划节点 · 第三幕转折",
      inBasis: "第三幕转折（计划节点）",
    },
    {
      tool: "read_card",
      id: "k1",
      extra: { include: ["versions"] },
      inSummary: "读取设定卡 · 沈砚 · 历次改动 · 变过的每一刻",
      inBasis: "沈砚（设定卡）",
    },
    // ~~资料那一支的代价见上面 `read_material —— 接线是活的`：`cardLabel` 不看 `kind`，
    // 报了概念卡的 id 就拿概念卡的标题回来。**两侧错得一模一样**，正是这里要的。~~
    // 那笔代价 124-FE 还了：资料卡有自己的一族，喂它自己的 id 就换它自己的标题。
    { tool: "read_material", id: "m1", param: "title_or_id", inSummary: "读取参考资料 · 唐代官制", inBasis: "唐代官制（参考资料）" },
  ];

  it("卡族四支一支不少 —— 表空了 `it.each` 会静悄悄地一条都不跑", () => {
    // 抄 `errors.test.ts` 那条：数据源少一行，下面那几条就跟着消失，一条报错都没有。
    expect(SAME_CARD.map((row) => row.tool)).toEqual([
      "read_card",
      "read_plan_node",
      "read_card",
      "read_material",
    ]);
  });

  it.each(SAME_CARD)("$tool —— 两行印的是同一个名字，两行都不露那串 id", (row) => {
    const args = { [row.param ?? "id"]: row.id, ...row.extra };
    const summaryLine = toolSummary(
      row.tool,
      args,
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
    const basisRow = basis(row.tool, args);

    // 「两侧都不该露出那串 id」排在精确比对**前面**，抄的是上面判据 5 那条的办法：
    // 哪一侧偷偷退回原样回显，红的那一行就直接指着 `k1` / `n1` 说话，而不是甩一条
    // 字符串 diff 让人自己找。放在后面等于白写——精确比对先炸，它永远跑不到。
    expect(summaryLine).not.toContain(row.id);
    expect(basisRow).not.toContain(row.id);

    expect(summaryLine).toBe(row.inSummary);
    expect(basisRow).toBe(row.inBasis);
  });

  /**
   * 同一件事的第二半：**族过滤也得两侧一起**。
   *
   * 上面那张表钉的是「查得到的时候两行印同一个标题」。只有那一张的话，把族过滤只加
   * 在摘要行、「根据」那一行忘了加（或者反过来），上面全绿——而屏幕上那两行会一个
   * 印 `m1`、一个印「唐代官制」，作者又回到了「这是两次不同的读」那个误会里。
   *
   * 这几行喂的都是**真的查得到、但属于别族**的 id，两侧都该退回那串 id。
   */
  const OTHER_FAMILY: ReadonlyArray<{
    tool: string;
    id: string;
    otherLabel: string;
    inSummary: string;
    inBasis: string;
    /** id 写在哪一格：`read_card` 是 `id`，另两支仍是 `title_or_id`。 */
    param?: string;
    /** 这一支要带的别的参数（`read_card` 的 `include`）。 */
    extra?: Record<string, unknown>;
  }> = [
    {
      tool: "read_card",
      id: "m1",
      otherLabel: "唐代官制",
      inSummary: "读取设定卡 · m1",
      inBasis: "m1（设定卡）",
    },
    {
      tool: "read_plan_node",
      id: "k1",
      param: "title_or_id",
      otherLabel: "沈砚",
      inSummary: "读取计划节点 · k1",
      inBasis: "k1（计划节点）",
    },
    {
      tool: "read_card",
      id: "n1",
      extra: { include: ["versions"] },
      otherLabel: "第三幕转折",
      inSummary: "读取设定卡 · n1 · 历次改动 · 变过的每一刻",
      inBasis: "n1（设定卡）",
    },
    {
      tool: "read_material",
      id: "k1",
      param: "title_or_id",
      otherLabel: "沈砚",
      inSummary: "读取参考资料 · k1",
      inBasis: "k1（参考资料）",
    },
  ];

  it("别族那张表也是四支一支不少", () => {
    expect(OTHER_FAMILY.map((row) => row.tool)).toEqual([
      "read_card",
      "read_plan_node",
      "read_card",
      "read_material",
    ]);
  });

  it.each(OTHER_FAMILY)("$tool —— 别族的 id，两行一起退回原样", (row) => {
    // 地基：这个 id 真的查得到、查到的是别族那个标签。否则两侧都印原样是因为压根
    // 查不到，这一条就跟族过滤没关系了。
    expect(cardLookup(row.id)).toEqual({ kind: expect.any(String), label: row.otherLabel });

    const args = { [row.param ?? "id"]: row.id, ...row.extra };
    const summaryLine = toolSummary(
      row.tool,
      args,
      lookup,
      timeLookup,
      cardLookup,
      beatLookup,
      descendantLookup,
      noNow,
    );
    const basisRow = basis(row.tool, args);

    // 同上面那条的排法：「不许露出别族那个标签」放在精确比对**前面**，哪一侧漏了
    // 族过滤，红的那一行直接指着「沈砚」说话。
    expect(summaryLine).not.toContain(row.otherLabel);
    expect(basisRow).not.toContain(row.otherLabel);

    expect(summaryLine).toBe(row.inSummary);
    expect(basisRow).toBe(row.inBasis);
  });
});

describe("根据 · 时间轴 / 搜索 / 上下文清单那三行", () => {
  it("read_timeline 没给 at —— 出处就是整条时间轴", () => {
    expect(basis("read_timeline", {})).toBe("时间轴");
    expect(basis("read_timeline", { at: null })).toBe("时间轴");
  });

  it("read_timeline 给了 at —— `时间轴 · 在「{时刻标题}」`", () => {
    expect(basis("read_timeline", { at: "t1" })).toBe("时间轴 · 在「雨夜之后」");
  });

  it("read_timeline 的 `origin` 印「初始」，不印三个英文字母", () => {
    expect(basis("read_timeline", { at: "origin" })).toBe("时间轴 · 在「初始」");
  });

  it("read_timeline 的 `now` 换成此刻那一刻 —— 同摘要行", () => {
    expect(
      basisLine(
        "read_timeline",
        { at: "now" },
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      ),
    ).toBe("时间轴 · 在「雨夜之后」");
    // 没有此刻的时候 `now` 等价于 `origin`，照抄后端 `resolve_at_alias`。
    expect(basis("read_timeline", { at: "now" })).toBe("时间轴 · 在「初始」");
  });

  it("search_text 没给 chapter_ids —— `搜索「{词}」`", () => {
    expect(basis("search_manuscript", { query: "喝酒" })).toBe("搜索「喝酒」");
    expect(basis("search_manuscript", { query: "喝酒", chapter_ids: [] })).toBe("搜索「喝酒」");
  });

  it("search_text 给了 N 章 —— `搜索「{词}」 · 限 N 章`", () => {
    expect(basis("search_manuscript", { query: "喝酒", chapter_ids: ["c1", "c2", "c3"] })).toBe(
      "搜索「喝酒」 · 限 3 章",
    );
  });

  it("search_text 的「根据」是**搜了什么**，不是搜出了什么", () => {
    // 命中条数不进这一行：搜出来的那几段各自是不是根据，要看 agent 接着有没有真的
    // 去读它们——读了就有各自的 `read_chapter` 那一行。把命中数写进来，等于替它认下
    // 了一批它可能一眼都没看的段落。这一条钉的是那个**没有**：行里不带数字。
    expect(basis("search_manuscript", { query: "喝酒" })).toBe("搜索「喝酒」");
  });

  it("read_context_list —— 整份清单就是一样东西", () => {
    expect(
      basis("read_context_list", { chapter_id: "c1", beat_id: "b5", at: "t1" }),
    ).toBe("本轮上下文清单");
  });

  it("说不出来的 args —— 整行不出，不编", () => {
    expect(basis("search_manuscript", {})).toBeNull();
    expect(basis("search_manuscript", { query: "喝酒", chapter_ids: "c1" })).toBeNull();
    expect(basis("read_timeline", { at: "" })).toBeNull();
    expect(basis("read_chapter", null)).toBeNull();
    expect(basis("read_chapter", "第三章")).toBeNull();
    expect(basis("read_chapter", ["c1"])).toBeNull();
  });

  it("未登记的工具不编话 —— 同 `toolSummary` 判据 6", () => {
    expect(basis("read_everything", { chapter_id: "c1" })).toBeNull();
  });
});

describe("根据 · 提议不是根据", () => {
  const contract = JSON.parse(agentToolsRaw) as Record<string, readonly string[]>;

  /**
   * 合同里每一个 `propose_*`。**从合同里数出来，不在这里抄一份名单**——抄一份短
   * 名单，后端哪天加第十三个提议工具，这里不会红、不会报错，只是那一个悄悄进了
   * 「根据」那一块。
   */
  const PROPOSE_TOOLS = Object.keys(contract).filter((name) => name.startsWith("propose_"));

  /**
   * 十二个提议工具的参数**全堆在一个对象里**。
   *
   * 这是为了让 M1 咬得住：真去给某一个 `propose_*` 补一支出来，不管它读的是
   * `chapter_id`、`title_or_id`、`id` 还是 `title`，手里都有一个像样的值，那一支
   * 就真的会吐出一行字来，这条用例当场红。喂 `{}` 的话，补出来的那一支多半自己
   * 返回 `null`，变异就白留了。
   */
  const EVERY_PROPOSE_ARG = {
    chapter_id: "c1",
    exact_text: "自斟自饮",
    new_text: "他没有碰那只杯子。",
    new_description: "不饮酒。",
    rationale: "和第三章对不上",
    id: "k1",
    title: "入司",
    description: "入司这一段",
    body: "正文",
    at: "t1",
    parent_id: "n1",
    after_id: "n6",
    line_id: "L1",
    exists_from: "origin",
    exists_until: "forever",
    a_id: "k1",
    b_id: "k5",
    type: "怀疑",
  };

  it("合同里真的有一批 propose_* —— 这张名单不许数出空的来", () => {
    // 上面那个 filter 要是哪天什么都没数着（合同挪了地方、改了命名），下面那条
    // 遍历会「零次通过」，一声不吭地全绿。这一句是它的看门人。
    // T7 把 42 个工具收成 22 个，`propose_*` 从 27 个降到 11 个（对照表最后那张签名表）。
    expect(PROPOSE_TOOLS.length).toBeGreaterThanOrEqual(10);
  });

  it.each(PROPOSE_TOOLS)("%s 不出现在「根据」里", (name) => {
    /*
      M1 的靶子。**一条提议不是根据，它是这一轮的产物。** 把它列进「根据」，等于
      告诉作者「我参考了我自己刚写的东西」——而这一块的全部价值就是它列的每一样
      东西都是作者自己的作品里已经有的。

      提议照旧流进变更清单那一格（`proposedItemId` 那条路），这一块不碰它。
    */
    expect(basis(name, EVERY_PROPOSE_ARG)).toBeNull();
  });
});

/*
  读技能进「参考了」（作者 2026-10-14：「读取技能的话，也要添加到 参考了 的那些小标记里」）。标签主名是**回包里的技能名**（`rounds.ts` 造段时
  取的 `skillName`），不是 AI 传进来的那一格；小一号的类别字写「技能」。
*/
describe("参考了 · 读技能进「参考了」（作者 2026-10-14）", () => {
  const skillCall = (id: string, args: Record<string, unknown>, skillName: string | null, missed = false) => ({
    id,
    name: "read_skill",
    args: JSON.stringify(args),
    missed,
    skillName,
  });
  const call = (id: string, name: string, args: unknown) => ({ id, name, args: JSON.stringify(args), missed: false });
  const sourcesOf = (tools: readonly { id: string; name: string; args: string; missed: boolean; skillName?: string | null }[]) =>
    basisSources(tools, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const shape = (tools: Parameters<typeof sourcesOf>[0]) => sourcesOf(tools).map((one) => [one.main, one.kind, one.toolId]);

  it("读到了 → 一个「审稿（技能）」，主名用回包里的名字（AI 传的是文件夹名也一样）", () => {
    // 变异点：`read_skill` 那一支回 `null`（同改之前），这里红。
    expect(shape([skillCall("s1", { skill: "review-pass" }, "审稿")])).toEqual([["审稿", "技能", "s1"]]);
    expect(sourcesOf([skillCall("s1", { skill: "review-pass" }, "审稿")])[0].line).toBe("审稿（技能）");
  });

  it("同一个技能带 path 再读一次 → 还是一个，指着第一次", () => {
    // 变异点：不去重（带 path 的再出一个），这里红。
    expect(
      shape([skillCall("s1", { skill: "审稿" }, "审稿"), skillCall("s2", { skill: "审稿", path: "refs/清单.md" }, "审稿")]),
    ).toEqual([["审稿", "技能", "s1"]]);
  });

  it("没读到（found: false）→ 没有", () => {
    // 变异点：不看 `found`（没读到的也进），这里红。`rounds.ts` 那一侧没读到的 `missed` 为真、`skillName` 为 `null`。
    expect(shape([skillCall("s1", { skill: "不存在" }, null, true)])).toEqual([]);
    // 只靠 `missed` 那一道也挡得住：名字碰巧有、却标着没读到的，同样不进。
    expect(shape([skillCall("s1", { skill: "审稿" }, "审稿", true)])).toEqual([]);
  });

  it("read_writing_rules 和 read_skill(写作守则) 都读了 → 一个「写作守则（技能）」", () => {
    expect(
      shape([call("w1", "read_writing_rules", {}), skillCall("s1", { skill: "managed:writing-rules" }, "写作守则")]),
    ).toEqual([["写作守则", "技能", "w1"]]);
    expect(shape([call("w1", "read_writing_rules", {})])).toEqual([["写作守则", "技能", "w1"]]);
  });

  it("作者点名带上的技能排在最前，和读到的去重；点它落到「过程」里带上技能那一步", () => {
    const sources = withForcedSkills(
      [{ id: "builtin:review", name: "审稿" }],
      sourcesOf([skillCall("s1", { skill: "审稿", path: "refs/清单.md" }, "审稿"), call("t3", "read_card", { id: "k1" })]),
    );
    expect(sources.map((one) => [one.main, one.kind, one.toolId])).toEqual([
      ["审稿", "技能", FORCED_SKILLS_STEP_ID],
      ["沈砚", "设定卡", "t3"],
    ]);
    expect(withForcedSkills([], [])).toEqual([]);
  });
});

describe("参考了 · 拆开的「根据」（basisSources）", () => {
  /** 一条工具调用：`basisSources` 比 `basisLines` 多要一个 `id`。 */
  const call = (id: string, name: string, args: unknown, missed = false) => ({
    id,
    name,
    args: JSON.stringify(args),
    missed,
  });

  const sourcesOf = (tools: readonly { id: string; name: string; args: string; missed: boolean }[]) =>
    basisSources(tools, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  const mixed = [
    call("t1", "search_manuscript", { query: "喝酒" }),
    call("t2", "read_chapter", { chapter_id: "c1", paragraph_start: 11, paragraph_end: 12 }),
    call("t3", "read_card", { id: "k1" }),
  ];

  it("和 basisLines 是同一批行、同一个顺序", () => {
    expect(sourcesOf(mixed).map((source) => source.line)).toEqual(
      basisLines(mixed, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow),
    );
  });

  it("卡那几支拆成名字和类别；章、搜索没有类别", () => {
    expect(sourcesOf(mixed).map((source) => [source.main, source.kind])).toEqual([
      ["搜索「喝酒」", null],
      ["第三章 · 第 12 段", null],
      ["沈砚", "设定卡"],
    ]);
  });

  it("每一项指回它来自哪一次调用；重复的行留第一次那一次", () => {
    expect(
      sourcesOf([
        call("t1", "read_chapter", { chapter_id: "c1" }),
        call("t2", "read_card", { id: "k1" }),
        call("t3", "read_chapter", { chapter_id: "c1" }),
      ]).map((source) => source.toolId),
    ).toEqual(["t1", "t2"]);
  });

  it("查不到的那次、解不开的、提议都不进", () => {
    expect(
      sourcesOf([
        call("t1", "read_card", { id: "k1" }, true),
        { id: "t2", name: "read_chapter", args: "{不是 JSON", missed: false },
        call("t3", "propose_text_change", {
          chapter_id: "c1",
          exact_text: "自斟自饮",
          new_text: "他没有碰那只杯子。",
          rationale: "对不上",
        }),
        call("t4", "read_chapter", { chapter_id: "c1" }),
      ]).map((source) => source.toolId),
    ).toEqual(["t4"]);
  });
});

describe("根据 · 一轮凑出来的那几行", () => {
  /** 一条工具调用：`basisLines` 只要这三个字段。 */
  const call = (name: string, args: unknown, missed = false) => ({
    name,
    args: JSON.stringify(args),
    missed,
  });

  const linesOf = (tools: readonly { name: string; args: string; missed: boolean }[]): string[] =>
    basisLines(tools, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("按调用顺序排，不排序", () => {
    // 调用顺序就是 agent 的推理顺序。按字典序或按工具名重排一遍，作者就再也看不出
    // 它是先搜后读还是先读后搜。
    expect(
      linesOf([
        call("search_manuscript", { query: "喝酒" }),
        call("read_chapter", { chapter_id: "c1", paragraph_start: 11, paragraph_end: 12 }),
        call("read_card", { id: "k1" }),
      ]),
    ).toEqual(["搜索「喝酒」", "第三章 · 第 12 段", "沈砚（设定卡）"]);
  });

  it("**查不到的那次读不进「根据」**", () => {
    /*
      M2 的靶子。`{"found": false}` 是一次**正常**的返回，所以它照旧在工具列表里
      （`rounds.ts` 的 `hiddenFromAuthor` 只认 `error`，那条口径是对的）——作者该
      看见 agent 试过查这张卡。

      但它不是根据：列进去就是告诉作者「我读了沈砚这张卡」，而事实是那张卡不存在。
    */
    expect(
      linesOf([
        call("read_card", { id: "k1" }, true),
        call("read_chapter", { chapter_id: "c1" }),
      ]),
    ).toEqual(["第三章"]);
  });

  it("整轮都没读到东西 —— 一行都没有", () => {
    // 「一行都没有」是 `BasisBlock` 整块消失的入口条件，所以它得是个真能出现的
    // 状态，不是只在空数组上成立。
    expect(linesOf([call("read_card", { id: "k1" }, true)])).toEqual([]);
    expect(linesOf([])).toEqual([]);
  });

  it("args 解不开就跳过，不编一行出来", () => {
    expect(
      linesOf([
        { name: "read_chapter", args: "{不是 JSON", missed: false },
        { name: "read_chapter", args: "", missed: false },
        call("read_chapter", { chapter_id: "c1" }),
      ]),
    ).toEqual(["第三章"]);
  });

  it("**完全相同的行去重，保留第一次出现的位置**", () => {
    /*
      M4 的靶子。一轮里 agent 常常把同一章读两遍（先整章、再回头读同一段），两行
      一模一样的字在屏幕上只是噪音，而它并没有多说一样东西。

      「保留第一次出现的位置」是承重的，不是「反正都一样」：去重要是留最后一次，
      这三行在屏幕上的顺序就成了「沈砚 → 第三章」，而 agent 是先读的章。
    */
    expect(
      linesOf([
        call("read_chapter", { chapter_id: "c1" }),
        call("read_card", { id: "k1" }),
        call("read_chapter", { chapter_id: "c1" }),
      ]),
    ).toEqual(["第三章", "沈砚（设定卡）"]);
  });

  it("只有**完全相同**的才算重 —— 同一章的两段各留各的", () => {
    // 去重的口径是整行字，不是「同一个工具」或「同一章」：第 12 段和第 40 段是两
    // 个出处，合成一行就把作者读得到的东西说少了。
    expect(
      linesOf([
        call("read_chapter", { chapter_id: "c1", paragraph_start: 11, paragraph_end: 12 }),
        call("read_chapter", { chapter_id: "c1", paragraph_start: 39, paragraph_end: 40 }),
      ]),
    ).toEqual(["第三章 · 第 12 段", "第三章 · 第 40 段"]);
  });

  it("提议夹在中间也只是被跳过，不影响别的行的顺序", () => {
    expect(
      linesOf([
        call("read_chapter", { chapter_id: "c1" }),
        call("propose_text_change", {
          chapter_id: "c1",
          exact_text: "自斟自饮",
          new_text: "他没有碰那只杯子。",
          rationale: "对不上",
        }),
        call("read_card", { id: "k1" }),
      ]),
    ).toEqual(["第三章", "沈砚（设定卡）"]);
  });

  it("八个参数一路传到底 —— 查表和「此刻」都不是摆设", () => {
    // 接线漏一个查表的症状是屏幕上从此印 id，而不是报错。这一条把那五个（今天用
    // 得上的三个）和 `nowTimeId` 一起过一遍。
    expect(
      basisLines(
        [
          call("read_chapter", { chapter_id: "c1" }),
          call("read_card", { id: "k1" }),
          call("read_timeline", { at: "now" }),
        ],
        lookup,
        timeLookup,
        cardLookup,
        beatLookup,
        descendantLookup,
        nowT1,
      ),
    ).toEqual(["第三章", "沈砚（设定卡）", "时间轴 · 在「雨夜之后」"]);
  });

  it("**作者选中的那一屏：读过的全都列，一样不落**", () => {
    /*
      作者 2026-09-11 裁决的那一屏，原样：

          根据：
            第三章 入司 · 第 12 段
            第七章 夜雨 · 第 3–9 段
            沈砚（设定卡）
            老鸦（设定卡）
            搜索「喝酒」

      「列全部」和「只列它说用到的」两个选项呈上去，作者点的是**全部**——这一轮它
      翻过的，一样不落。所以这一条钉的是「**没有第三把闸**」：`missed`（没读到不
      算读过）和去重（同一处别说两遍）之外，再添任何一条筛选规矩都会让它红，**尤
      其是按「模型自己说它用了哪几处」来挑**。

      这一屏里的「老鸦（设定卡）」就是那种「其实没派上用场」的行。它是故意留着的：
      五六行里有两三行用不上，是呈上去时写明了、作者也接受了的代价——换来的是这
      一行行由软件记下来、AI 编不了。谁哪天觉得这块太长想去剪，先读这一条。
    */
    const chapters = (chapterId: string): string | null => {
      if (chapterId === "c1") return "第三章 入司";
      if (chapterId === "c7") return "第七章 夜雨";
      return null;
    };
    const cards = (id: string) => {
      if (id === "k1") return { kind: "concept" as const, label: "沈砚" };
      if (id === "k9") return { kind: "concept" as const, label: "老鸦" };
      return null;
    };
    expect(
      basisLines(
        [
          call("read_chapter", { chapter_id: "c1", paragraph_start: 11, paragraph_end: 12 }),
          call("read_chapter", { chapter_id: "c7", paragraph_start: 2, paragraph_end: 9 }),
          call("read_card", { id: "k1" }),
          call("read_card", { id: "k9" }),
          call("search_manuscript", { query: "喝酒" }),
        ],
        chapters,
        timeLookup,
        cards,
        beatLookup,
        descendantLookup,
        noNow,
      ),
    ).toEqual([
      "第三章 入司 · 第 12 段",
      "第七章 夜雨 · 第 3–9 段",
      "沈砚（设定卡）",
      "老鸦（设定卡）",
      "搜索「喝酒」",
    ]);
  });
});

/**
 * 读技能那一步（`docs/skills-design.md` §2：「读过哪个技能，那一轮的『过程』里写出来」）。
 *
 * 两种句子：读的是 `SKILL.md` 本身，和读的是技能文件夹里别的文件。参数名照设计 §5 的
 * `read_skill(skill, path?)`；后端那一半合进来、合同里有了这个工具之后，本文件「参数名对得上
 * 后端」那一节会再从合同那一头核一遍。
 */
describe("工具摘要 · 读技能", () => {
  const summaryOf = (args: Record<string, unknown>) =>
    toolSummary("read_skill", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, nowT1);

  /*
    下面几条的参数名是手写的。**手写的名字要对得上后端生成的合同**，不然就是「夹具喂什么就断言什么」：
    后端把 `path` 改名成 `file`，这几条照样绿，而作者屏幕上那半句「里的 <文件>」已经没了。合同那一头
    「甲」「乙」会从合同扫一遍；这一条管的是反方向——这里用到的名字，合同里都得有。
  */
  it("这几条用到的参数名，正是合同里 read_skill 的那两个", () => {
    const contract = JSON.parse(agentToolsRaw) as Record<string, readonly string[]>;
    expect(contract.read_skill).toEqual(["skill", "path"]);
  });

  it("读技能本身：「读了技能「名字」」，不印工具原名 read_skill", () => {
    expect(summaryOf({ skill: "打斗场面" })).toBe("读了技能「打斗场面」");
    expect(summaryOf({ skill: "打斗场面", path: null })).toBe("读了技能「打斗场面」");
  });

  it("读技能文件夹里别的文件：「读了技能「名字」里的 <文件>」", () => {
    expect(summaryOf({ skill: "打斗场面", path: "refs/招式.md" })).toBe("读了技能「打斗场面」里的 refs/招式.md");
  });

  it("写作守则那一项的 id 换成它的名字：那串英文作者从没见过", () => {
    expect(summaryOf({ skill: "managed:writing-rules" })).toBe("读了技能「写作守则」");
  });

  it("参数坏了说不出话（null），不编一句", () => {
    expect(summaryOf({})).toBeNull();
    expect(summaryOf({ skill: "" })).toBeNull();
    expect(summaryOf({ skill: "打斗场面", path: 3 })).toBeNull();
  });
});

/**
 * 读笔记（2026-10-05，`read_note`）：同参考资料那一支——id 换成现在的标题（笔记的标题就是正文第一行，`VariantAWrite` 的
 * `lookupCardLabel` 那一支），别族的 id 当查不到退回原样；不给参数是「列出全部」，不指向哪一条，「参考了」里不出这一格。
 */
describe("read_note —— 读作者的笔记", () => {
  const withNote = (id: string) =>
    id === "note1" ? { kind: "note" as const, label: "青绫纸的来历" } : cardLookup(id);
  const summaryOf = (args: Record<string, unknown>) =>
    toolSummary("read_note", args, lookup, timeLookup, withNote, beatLookup, descendantLookup, noNow);
  const basisOf = (name: string, args: Record<string, unknown>) =>
    basisLine(name, args, lookup, timeLookup, withNote, beatLookup, descendantLookup, noNow);

  it("按 id 读：换成那条笔记现在的标题；摘要和「参考了」说的是同一条", () => {
    expect(summaryOf({ title_or_id: "note1" })).toBe("读取笔记 · 青绫纸的来历");
    expect(basisOf("read_note", { title_or_id: "note1" })).toBe("青绫纸的来历（笔记）");
  });

  it("按标题读：原样印那个标题", () => {
    expect(summaryOf({ title_or_id: "火班名单" })).toBe("读取笔记 · 火班名单");
  });

  it("别族的 id 当查不到：笔记那一支不印参考资料的标题，参考资料那一支也不印笔记的标题", () => {
    expect(summaryOf({ title_or_id: "m1" })).toBe("读取笔记 · m1");
    expect(
      toolSummary("read_material", { title_or_id: "note1" }, lookup, timeLookup, withNote, beatLookup, descendantLookup, noNow),
    ).toBe("读取参考资料 · note1");
  });

  it("不给参数是列出全部：摘要说「列出全部」，「参考了」里不出这一格", () => {
    expect(summaryOf({ title_or_id: null })).toBe("读取笔记 · 列出全部");
    expect(summaryOf({})).toBe("读取笔记 · 列出全部");
    expect(basisOf("read_note", { title_or_id: null })).toBeNull();
  });
});

/** 全书地图、未回收的事（第 2b 步，作者 10-26）：「看了全书地图」「看了到第 5 章为止还开着的事」；「参考了」里「全书（地图）」「第 5 章为止（未回收的事）」。 */
describe("read_book_map / read_open_threads —— 全书地图、未回收的事", () => {
  const summaryOf = (name: string, args: Record<string, unknown>) =>
    toolSummary(name, args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const basisOf = (name: string, args: Record<string, unknown>) =>
    basisLine(name, args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("地图没有参数：一句话，「参考了」里是「全书（地图）」", () => {
    expect(summaryOf("read_book_map", {})).toBe("看了全书地图");
    expect(basisOf("read_book_map", {})).toBe("全书（地图）");
  });

  it("未回收的事：到第几章为止、带最近回收的几件都进句子；不给章号是账记到的那一章", () => {
    expect(summaryOf("read_open_threads", { up_to_chapter: 5, recent_resolved: 3 })).toBe("看了到第 5 章为止还开着的事，带最近回收的 3 件");
    expect(summaryOf("read_open_threads", { up_to_chapter: null, recent_resolved: 0 })).toBe("看了还开着的事");
    expect(basisOf("read_open_threads", { up_to_chapter: 5 })).toBe("第 5 章为止（未回收的事）");
    expect(basisOf("read_open_threads", {})).toBe("全书（未回收的事）");
  });

  it("章号、件数坏了：说不出话，不编一句", () => {
    expect(summaryOf("read_open_threads", { up_to_chapter: 0 })).toBeNull();
    expect(summaryOf("read_open_threads", { up_to_chapter: "5" })).toBeNull();
    expect(summaryOf("read_open_threads", { recent_resolved: -1 })).toBeNull();
    expect(basisOf("read_open_threads", { up_to_chapter: 2.5 })).toBeNull();
  });
});

/** 同一处的每一版（作者 10-28，单子 order-be-ai-sees-versions）：「看了同一处的几个版本」；「参考了」里「同一处的几个版本（提议）」，不印提议的 id。 */
describe("read_proposal_versions —— 同一处的几个版本", () => {
  const summaryOf = (args: Record<string, unknown>) =>
    toolSummary("read_proposal_versions", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const basisOf = (args: Record<string, unknown>) =>
    basisLine("read_proposal_versions", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("一句话、一格，id 不进句子", () => {
    const id = "01J9ZQ4K8M2N3P4Q5R6S7T8V9W";
    expect(summaryOf({ item_id: id })).toBe("看了同一处的几个版本");
    expect(basisOf({ item_id: id })).toBe("同一处的几个版本（提议）");
  });
});

/** 按轮号读前面的对话（单 33 第二步，`read_earlier_rounds`）：「查看了第 3–5 轮的对话」；「参考了」里「第 3–5 轮（对话）」。 */
describe("read_earlier_rounds —— 前面的对话", () => {
  const summaryOf = (args: Record<string, unknown>) =>
    toolSummary("read_earlier_rounds", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const basisOf = (args: Record<string, unknown>) =>
    basisLine("read_earlier_rounds", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("第几轮到第几轮；不给 to_round、或者两头一样，是一轮", () => {
    expect(summaryOf({ from_round: 3, to_round: 5 })).toBe("查看了第 3–5 轮的对话");
    expect(summaryOf({ from_round: 3, to_round: null })).toBe("查看了第 3 轮的对话");
    expect(summaryOf({ from_round: 3 })).toBe("查看了第 3 轮的对话");
    expect(summaryOf({ from_round: 3, to_round: 3 })).toBe("查看了第 3 轮的对话");
    expect(basisOf({ from_round: 3, to_round: 5 })).toBe("第 3–5 轮（对话）");
    expect(basisOf({ from_round: 2 })).toBe("第 2 轮（对话）");
  });

  it("轮号坏了：说不出话，不编一句", () => {
    expect(summaryOf({})).toBeNull();
    expect(summaryOf({ from_round: 0 })).toBeNull();
    expect(summaryOf({ from_round: "3" })).toBeNull();
    expect(summaryOf({ from_round: 5, to_round: 3 })).toBeNull();
    expect(summaryOf({ from_round: 3, to_round: 4.5 })).toBeNull();
    expect(basisOf({ from_round: 5, to_round: 3 })).toBeNull();
  });
});

/** 查名字（第 2a 步，作者 10-26，`lookup_name`）：查的那个名字原样印；「参考了」那一格「沈砚（名字）」。 */
describe("lookup_name —— 查名字", () => {
  const summaryOf = (args: Record<string, unknown>) =>
    toolSummary("lookup_name", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const basisOf = (args: Record<string, unknown>) =>
    basisLine("lookup_name", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("「查了名字「沈大人」」，「参考了」里是「沈大人（名字）」", () => {
    expect(summaryOf({ name: " 沈大人 " })).toBe("查了名字「沈大人」");
    expect(basisOf({ name: "沈大人" })).toBe("沈大人（名字）");
  });

  it("名字空着、不是字串（参数坏了）：说不出话，不编一句", () => {
    expect(summaryOf({ name: "  " })).toBeNull();
    expect(summaryOf({})).toBeNull();
    expect(basisOf({ name: 3 })).toBeNull();
  });
});

/**
 * 读章索引（第 1b 步，作者 10-26，`read_chapter_index`）：书序第几章到第几章；「参考了」里那一格是「第 a–b 章（章索引）」——读的是索引层，
 * 不是那几章的正文，所以不报成章名。
 */
describe("read_chapter_index —— 读章索引", () => {
  const summaryOf = (args: Record<string, unknown>) =>
    toolSummary("read_chapter_index", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);
  const basisOf = (args: Record<string, unknown>) =>
    basisLine("read_chapter_index", args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("给了两头：「读了第 a–b 章的索引」，「参考了」里是同一段", () => {
    expect(summaryOf({ from_chapter: 41, to_chapter: 46 })).toBe("读了第 41–46 章的索引");
    expect(basisOf({ from_chapter: 41, to_chapter: 46 })).toBe("第 41–46 章（章索引）");
    expect(summaryOf({ from_chapter: 7, to_chapter: 7 })).toBe("读了第 7 章的索引");
  });

  it("只给起点是「第 a 章起」；起点不给是第 1 章（同后端的缺省）", () => {
    expect(summaryOf({ from_chapter: 31, to_chapter: null })).toBe("读了第 31 章起的索引");
    expect(summaryOf({})).toBe("读了第 1 章起的索引");
    expect(basisOf({})).toBe("第 1 章起（章索引）");
  });

  it("章号不是正整数（参数坏了）：说不出话，不编一句", () => {
    expect(summaryOf({ from_chapter: 0 })).toBeNull();
    expect(summaryOf({ from_chapter: "三" })).toBeNull();
    expect(summaryOf({ from_chapter: 3, to_chapter: 2.5 })).toBeNull();
    expect(basisOf({ from_chapter: 0 })).toBeNull();
  });
});

/*
 * E 单（作者 10-15「建议做的全做」）：`propose_card` 的改名 / 改别名 / 删卡，`propose_relation` 的改两端 / 改方向 / 改别名。类名照卡上那一行抬头
 * （`changeList.ts` 的 `KIND_NAMES`，`card.fields` 按改的是哪几格分名字）；名字照 `lookupCardLabel` 查，查不到不印编号（`no-ids-in-steps.test.ts`）。
 */
describe("工具摘要 · E 单：改名 / 别名 / 删卡 / 两端 / 方向", () => {
  const say = (name: string, args: Record<string, unknown>) =>
    toolSummary(name, args, lookup, timeLookup, cardLookup, beatLookup, descendantLookup, noNow);

  it("propose_card 改名：「概念改名 · 沈砚 · 改成「沈大人」」；没给新名只留工具名", () => {
    expect(say("propose_card", { action: "rename", id: "k1", title: "沈大人" })).toBe("概念改名 · 沈砚 · 改成「沈大人」");
    expect(say("propose_card", { action: "rename", id: "k1" })).toBeNull();
  });

  it("propose_card 改别名：类名按卡的真身分；印改成哪几个，空的说「清空别名」；不是一串字只留工具名", () => {
    expect(say("propose_card", { action: "set_aliases", id: "k1", aliases: ["老沈", " 沈大人 ", ""] })).toBe(
      "概念别名修改 · 沈砚 · 别名改成：老沈、沈大人",
    );
    expect(say("propose_card", { action: "set_aliases", id: "r1", aliases: [] })).toBe("关系别名修改 · 沈砚 →怀疑→ 程录事 · 清空别名");
    expect(say("propose_card", { action: "set_aliases", id: "k1", aliases: "老沈" })).toBeNull();
    expect(say("propose_card", { action: "set_aliases", id: "k1" })).toBeNull();
  });

  it("propose_card 删卡：只说删哪一张（连带删几张关系卡、正文出场在卡上）", () => {
    expect(say("propose_card", { action: "remove", id: "k1", rationale: "这个人写不下去了" })).toBe("概念删除 · 沈砚");
  });

  it("propose_relation 改两端：主语是这张关系卡现在的名字，后面是换成的那两张卡", () => {
    expect(say("propose_relation", { action: "set_ends", id: "r1", a_id: "k1", b_id: "k5" })).toBe(
      "关系两端修改 · 沈砚 →怀疑→ 程录事 · 两端改成 沈砚 ↔ 程录事",
    );
    expect(say("propose_relation", { action: "set_ends", id: "r1", a_id: "k1" })).toBeNull();
  });

  it("propose_relation 改方向：有向说从哪一张出发（没给就只说改成有向），无向说改成无向；不是真假只留工具名", () => {
    expect(say("propose_relation", { action: "set_directed", id: "r1", directed: true, a_id: "k5" })).toBe(
      "关系方向修改 · 沈砚 →怀疑→ 程录事 · 改成有向，从「程录事」出发",
    );
    expect(say("propose_relation", { action: "set_directed", id: "r1", directed: true })).toBe("关系方向修改 · 沈砚 →怀疑→ 程录事 · 改成有向");
    expect(say("propose_relation", { action: "set_directed", id: "r1", directed: false })).toBe("关系方向修改 · 沈砚 →怀疑→ 程录事 · 改成无向");
    expect(say("propose_relation", { action: "set_directed", id: "r1", directed: "是" })).toBeNull();
  });

  it("propose_relation 改别名：同 propose_card 那一支的说法，类名「关系别名修改」", () => {
    expect(say("propose_relation", { action: "set_aliases", id: "r1", aliases: ["猜疑"] })).toBe("关系别名修改 · 沈砚 →怀疑→ 程录事 · 别名改成：猜疑");
  });
});
