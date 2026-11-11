import { describe, expect, it } from "vitest";
import { stepDescription } from "./stepDescription";

/**
 * 「过程」每一步底下写什么（D61）。每个工具的结果形状见 `research/b8-step-descriptions.md`；样例照后端 `agent_tools.py`
 * 回的字段写。接到屏幕上的那一段在 `CollabRound.test.tsx`。
 */
const json = (value: unknown) => JSON.stringify(value, null, 2);
const NOW = { id: "t1", title: "入司夜", order: 2 };

describe("每一步的描述 · 读到了什么", () => {
  it("读章节：第一行「id · 章名」，下面每段一行（作者给的例子）", () => {
    const result = json({
      now: NOW,
      found: true,
      chapter_id: "c1",
      chapter_title: "第一章 入司",
      paragraphs: ["沈砚入司的那个晚上没有月亮。", "老吏嗯了一声。"],
      total: 2,
      truncated: false,
      view: { merged: false },
    });
    expect(stepDescription("read_chapter", result)).toBe("c1 · 第一章 入司\n沈砚入司的那个晚上没有月亮。\n老吏嗯了一声。");
  });

  it("读章节：每段行首的段号标记 `[N] ` 不给作者看（单子 order-be-paragraph-markers）；正文里行中间的方括号照旧", () => {
    // 后端从第 12 段读起：每一条行首是那一章里的真段号。屏幕上只剩正文。
    const result = json({
      found: true,
      chapter_id: "c1",
      chapter_title: "入司",
      paragraph_range: { start: 11, end: 13 },
      paragraphs: ["[12] 更夫敲过三更。", "[13] 帖子里写着 [3] 楼。"],
      total: 40,
    });
    expect(stepDescription("read_chapter", result)).toBe("c1 · 入司\n更夫敲过三更。\n帖子里写着 [3] 楼。");
  });

  it("读章节被截断：末尾说全章多少段", () => {
    const result = json({ found: true, chapter_id: "c1", chapter_title: "入司", paragraphs: ["一"], total: 40, truncated: true });
    expect(stepDescription("read_chapter", result)).toBe("c1 · 入司\n一\n……（全章共 40 段）");
  });

  it("搜正文：每个命中一行「章名：那一段」", () => {
    const result = json({
      found: true,
      keyword: "北衙",
      hits: [
        { chapter_id: "c3", chapter_title: "青绫纸", paragraph: "北衙内库用纸。" },
        { chapter_id: "c6", chapter_title: "对质", paragraph: "北衙的人来了。" },
      ],
      truncated: true,
    });
    expect(stepDescription("search_manuscript", result)).toBe("青绫纸：北衙内库用纸。\n对质：北衙的人来了。\n……还有更多命中");
  });

  it("搜正文被截断：后端给得出还有几条就说几条；给不准的说「至少」", () => {
    const hit = { chapter_id: "c3", chapter_title: "青绫纸", paragraph: "北衙内库用纸。" };
    expect(
      stepDescription("search_manuscript", json({ found: true, hits: [hit], truncated: true, total: 4, remaining: 3, remaining_exact: true })),
    ).toBe("青绫纸：北衙内库用纸。\n……还有 3 条命中没返回");
    expect(
      stepDescription("search_manuscript", json({ found: true, hits: [hit], truncated: true, remaining: 1, remaining_exact: false })),
    ).toBe("青绫纸：北衙内库用纸。\n……还有至少 1 条命中没返回");
  });

  it("读章节目录：先说共几章，一章一行（卷 · 章名（字数，有章纲）），后面还有的说还有几章、下一页从第几章起", () => {
    const result = json({
      items: [
        { id: "c1", title: "入司", volume_id: "v1", volume_title: "卷一 · 青绫", position: 0, word_count: 14, has_outline: true },
        { id: "c2", title: "名册", volume_id: "v1", volume_title: "卷一 · 青绫", position: 1, word_count: 13, has_outline: false },
      ],
      total: 60,
      offset: 0,
      limit: 2,
      remaining: 58,
      next_offset: 2,
      truncated: true,
      pagination_note: "还有 58 章未返回；请用 offset=2、limit=2 再调用 list_chapters。",
    });
    expect(stepDescription("list_chapters", result)).toBe(
      "共 60 章\n卷一 · 青绫 · 入司（14 字，有章纲）\n卷一 · 青绫 · 名册（13 字）\n……还有 58 章没列出来（下一页从第 3 章起）",
    );
  });

  it("读章节目录最后一页：不说「还有」；参数坏了印后端那句话", () => {
    const last = json({
      items: [{ id: "c60", title: "终章", volume_id: null, volume_title: null, position: 59, word_count: 900, has_outline: false }],
      total: 60, offset: 59, limit: 50, remaining: 0, next_offset: null, truncated: false,
    });
    expect(stepDescription("list_chapters", last)).toBe("共 60 章\n终章（900 字）");
    const bad = json({ error: "invalid_target", message: "章节目录 limit 必须是 1 到 100 的整数" });
    expect(stepDescription("list_chapters", bad)).toBe("章节目录 limit 必须是 1 到 100 的整数");
  });

  it("读章索引（第 1b 步）：先一行几章各什么状态，再一章一行「章名（状态）：摘要」；被截住补一句；不印章 id", () => {
    const result = json({
      found: true,
      from_chapter: 1,
      to_chapter: 3,
      total_chapters: 377,
      truncated: true,
      usage_note: "说给模型听的那一段",
      counts: { 已索引: 1, 过期: 1, 待索引: 1, 失败: 0, 空章: 0 },
      chapters: [
        { number: 1, chapter_id: "01JCH000000000000000000001", title: "入司", state: "已索引", summary: "沈砚入巡夜司。" },
        { number: 2, chapter_id: "01JCH000000000000000000002", title: "名册", state: "过期", summary: "名册被墨点过。", state_note: "改过了" },
        { number: 3, chapter_id: "01JCH000000000000000000003", title: "青绫纸", state: "待索引", state_note: "用 read_chapter 读原文" },
      ],
      truncation_note: "一次最多 30 章：……",
    });
    expect(stepDescription("read_chapter_index", result)).toBe(
      "第 1–3 章：已索引 1 章、过期 1 章、待索引 1 章\n入司（已索引）：沈砚入巡夜司。\n名册（过期）：名册被墨点过。\n青绫纸（待索引）\n……后面的这一次没读",
    );
  });

  it("查名字（第 2a 步）：规范名（种类 · 有没有设定卡）、出现几段几章、叫法、一处一行、截住补一句、没卡的那一句；不印 id", () => {
    const result = json({
      found: true,
      query: "沈大人",
      name: { id: "name-0123456789ab", canonical: "沈砚", aliases: ["沈砚", "沈大人"], kind: "人物", has_card: false, card_id: null },
      count: 12,
      chapter_count: 5,
      first: { number: 1, chapter_id: "01JCH000000000000000000001", title: "入司", paragraph_no: 2, read_from: 1, read_to: 2 },
      last: { number: 9, chapter_id: "01JCH000000000000000000009", title: "对质", paragraph_no: 4, read_from: 3, read_to: 4 },
      occurrences: [
        { number: 1, chapter_id: "01JCH000000000000000000001", title: "入司", paragraph_no: 2, read_from: 1, read_to: 2, excerpt: "沈砚站在廊下。" },
        { number: 2, chapter_id: "01JCH000000000000000000002", title: "名册", paragraph_no: 1, read_from: 0, read_to: 1, excerpt: "沈大人把名册合上。" },
      ],
      truncated: true,
      usage_note: "说给模型听的那一段",
      no_card_note: "这个名字出现了 12 次，还没有设定卡",
    });
    expect(stepDescription("lookup_name", result)).toBe(
      "沈砚（人物 · 没有设定卡）：出现在 12 段（5 章）\n叫法：沈砚、沈大人\n入司 · 第 2 段：沈砚站在廊下。\n名册 · 第 1 段：沈大人把名册合上。\n……一共 12 段，这里列了前 2 段\n这个名字出现了 12 次，还没有设定卡",
    );
  });

  it("全书地图（第 2b 步）：状态计数、一段一行「第 a–b 章 · 卷名：摘要」，过期标出来、还没做只到状态；截短了补一句", () => {
    const result = json({
      segments: [
        { number: 1, volume: "卷一", from_chapter: 1, to_chapter: 12, chapter_count: 12, state: "done", summary: "沈砚入巡夜司。" },
        { number: 2, volume: null, from_chapter: 13, to_chapter: 22, chapter_count: 10, state: "stale", summary: "南市起火…", cut: true },
        { number: 3, volume: null, from_chapter: 23, to_chapter: 23, chapter_count: 1, state: "pending", summary: null },
      ],
      counts: { done: 1, stale: 1, pending: 1 },
      total_chars: 80,
      max_chars: 6000,
      usage_note: "说给模型听的那一段",
      truncation_note: "整份超过 6000 字，长过 4 字的段摘要截到了 4 字（标 cut）。",
    });
    expect(stepDescription("read_book_map", result)).toBe(
      "已做 1 段、过期 1 段、还没做 1 段\n第 1–12 章 · 卷一：沈砚入巡夜司。\n第 13–22 章 · 没分卷（过期）：南市起火…\n第 23 章 · 没分卷（还没做）\n整份超过 6000 字，长过 4 字的段摘要截到了 4 字（标 cut）。",
    );
    expect(stepDescription("read_book_map", json({ segments: [], counts: { done: 0, stale: 0, pending: 0 }, message: "书里还没有有正文的章，地图是空的。" })))
      .toBe("书里还没有有正文的章，地图是空的。");
  });

  it("未回收的事（第 2b 步）：账记到哪、开着几件、一件一行（章名 · 第 p 段埋下）、最近回收的；不印事的 id、章 id", () => {
    const place = (title: string, paragraph: number) => ({
      number: 3, chapter_id: "01JCH000000000000000000003", title, paragraph_no: paragraph, read_from: paragraph - 1, read_to: paragraph,
    });
    const result = json({
      recorded_through: { number: 9, chapter_id: "01JCH000000000000000000009", title: "对质" },
      ledger_note: "账记到第 9 章；停在第 10 章「夜巡」：这一章的索引还没做好或者过期了，等它索引完再往后记。",
      as_of: { number: 9, chapter_id: "01JCH000000000000000000009", title: "对质" },
      as_of_note: "你要的是到第 12 章为止，账只记到第 9 章，这里给的是到第 9 章为止的。",
      open_count: 2,
      open: [
        { id: "t3", text: "沈砚没拆的那封信是谁写的", opened: place("入司", 2) },
        { id: "t7", text: "名册上被墨点过的第三十七行是谁", opened: place("名册", 1) },
      ],
      recently_resolved: [{ id: "t2", text: "南市的火是谁放的", opened: place("南市", 3), resolved: place("对质", 4) }],
      usage_note: "说给模型听的那一段",
    });
    expect(stepDescription("read_open_threads", result)).toBe(
      "账记到第 9 章；停在第 10 章「夜巡」：这一章的索引还没做好或者过期了，等它索引完再往后记。\n你要的是到第 12 章为止，账只记到第 9 章，这里给的是到第 9 章为止的。\n开着 2 件\n沈砚没拆的那封信是谁写的（入司 · 第 2 段埋下）\n名册上被墨点过的第三十七行是谁（名册 · 第 1 段埋下）\n最近回收的：\n南市的火是谁放的（南市埋下，对质 · 第 4 段回收）",
    );
    expect(stepDescription("read_open_threads", json({ error: "invalid_target", message: "up_to_chapter 要填 1 起的章号（书序第几章），recent_resolved 要填 0 或更大的数" })))
      .toBe("up_to_chapter 要填 1 起的章号（书序第几章），recent_resolved 要填 0 或更大的数");
  });

  it("同一处的几个版本（单子 order-be-ai-sees-versions）：改的是谁、共几版、一版一行结局，作者拒的带理由；不印正文、不印提议的 id", () => {
    const version = (number: number, outcome: string, extra: Record<string, unknown> = {}) => ({
      item_id: `01JVER00000000000000000000${number}`, version: number, status: "pending", outcome, kind: "text.replace", target: "第1回",
      rationale: "改第三段", content: { new_text: `第 ${number} 版的正文`, changes: { where: "换掉书里第 3 段", before: ["[3] 原文"], after: ["[3] 新的"] } },
      author_said: "再狠一点", ...extra,
    });
    const result = json({
      found: true, item_id: "01JVER000000000000000000002", total: 3, message: "这一处共 3 版……",
      versions: [version(1, "放弃", { status: "rejected", author_reason: "太啰嗦" }), version(2, "还在待定", { based_on_version: 1 }),
        version(3, "还在待定", { based_on_version: 2 })],
    });
    expect(stepDescription("read_proposal_versions", result)).toBe(
      "第1回 · 共 3 版\n版本 1 · 放弃（太啰嗦）\n版本 2 · 还在待定\n版本 3 · 还在待定",
    );
    expect(stepDescription("read_proposal_versions", json({ found: false, message: "查不到：这条对话里 id 为 x 的提议" })))
      .toBe("查不到：这条对话里 id 为 x 的提议");
  });

  it("前面的对话（单 33 第二步）：一行「第几轮到第几轮 · 共几轮」，再一轮一行作者那一句（收成一行、长的截断）；AI 的话、工具不印；轮号不对印后端那句话", () => {
    const long = "把青绫抵司那一段收紧，名册被点的那一下要让读的人心里一沉，别写成交代流程，也别让砚在那里想太多，最后一句落在她合上名册的手上";
    const result = json({
      rounds: [
        { round: 2, author: "入司那一场\n再紧一点", assistant: "好的，我改了三处。", tools: [{ name: "read_chapter", args: { chapter_id: "c1" } }] },
        { round: 3, author: long, assistant: "收紧了。", tools: [] },
      ],
      total_rounds: 7,
      truncated: false,
    });
    expect(stepDescription("read_earlier_rounds", result)).toBe(
      `第 2–3 轮 · 共 7 轮\n第 2 轮：入司那一场 再紧一点\n第 3 轮：${long.slice(0, 60)}…`,
    );
    const one = json({ rounds: [{ round: 1, author: "第一句", assistant: "", tools: [] }], total_rounds: 1, truncated: false });
    expect(stepDescription("read_earlier_rounds", one)).toBe("第 1 轮 · 共 1 轮\n第 1 轮：第一句");
    expect(stepDescription("read_earlier_rounds", result)).not.toContain("好的，我改了三处");
    expect(stepDescription("read_earlier_rounds", json({ error: "没有这几轮：这条对话现在一共 7 轮，轮号从 1 数。", total_rounds: 7 })))
      .toBe("没有这几轮：这条对话现在一共 7 轮，轮号从 1 数。");
  });

  it("查名字查不到：印后端那句话（带着字面相近的几个）", () => {
    const missing = json({ found: false, query: "沈", message: "名字表里没有「沈」；字面相近的有：沈砚、沈青", similar: ["沈砚", "沈青"] });
    expect(stepDescription("lookup_name", missing)).toBe("名字表里没有「沈」；字面相近的有：沈砚、沈青");
  });

  it("读章索引章号不对：印后端那句话", () => {
    const bad = json({ error: "invalid_target", message: "这本书一共 6 章，from_chapter 最大是 6" });
    expect(stepDescription("read_chapter_index", bad)).toBe("这本书一共 6 章，from_chapter 最大是 6");
  });

  it("读故事线：先说共几条，一条一行（标题，几个计划节点）；一条都没有就说没有，不印说给模型的那句", () => {
    const result = json({
      lines: [
        { id: "l1", title: "主线", plan_node_count: 6 },
        { id: "l2", title: "北衙旧案", plan_node_count: 0 },
      ],
      total: 2,
    });
    expect(stepDescription("list_story_lines", result)).toBe("共 2 条故事线\n主线（6 个计划节点）\n北衙旧案（0 个计划节点）");
    const none = json({ lines: [], total: 0, message: "这本书还没有故事线，……再让你提。" });
    expect(stepDescription("list_story_lines", none)).toBe("这本书还没有故事线");
  });

  it("读设定卡分类：概念卡、关系卡各一行，卡数、有没有模板、未分类几张；模板全文不印（作者 10-06）", () => {
    const result = json({
      concept: {
        categories: [
          { name: "人物", template: "籍贯：\n性情：", card_count: 2, declared: true },
          { name: "势力", template: "", card_count: 1, declared: true },
        ],
        uncategorized: 1,
      },
      relation: { categories: [], uncategorized: 0 },
    });
    expect(stepDescription("list_card_categories", result)).toBe(
      "概念卡：人物（2 张，有模板）、势力（1 张）、未分类 1 张\n关系卡：还没有分类",
    );
  });

  it("读设定卡：标题、此刻的说明（尚未出现也说一句）、关系", () => {
    const result = json({
      found: true,
      title: "沈砚",
      message: "此刻尚未出现；它在 入司夜 出现",
      text: "巡夜司夜官。",
      relations: [{ id: "rel1", title: "沈砚 →隶属→ 巡夜司" }],
    });
    expect(stepDescription("read_card", result)).toBe(
      "沈砚\n此刻尚未出现；它在 入司夜 出现\n巡夜司夜官。\n关系：沈砚 →隶属→ 巡夜司",
    );
  });

  it("读卡片版本：每个时刻一行", () => {
    const result = json({
      found: true,
      title: "青绫纸",
      versions: [
        { at: { id: null, title: "初始" }, projection: { state: "active", text: "北衙内库用纸。" } },
        { at: { id: "t3", title: "青绫抵司" }, projection: { state: "active", text: "浆色偏青一线。" } },
      ],
    });
    expect(stepDescription("read_card", result)).toBe("青绫纸\n初始：北衙内库用纸。\n青绫抵司：浆色偏青一线。");
  });

  it("读设定卡分类（C2）：写了描述的标「有描述」，有字段的列出字段名；描述全文、字段类型、选项文字不印", () => {
    const result = json({
      concept: {
        categories: [
          {
            name: "人物",
            description: "记人物的立场和修为，一张卡一个人。",
            template: "",
            fields: [
              { name: "阵营", type: "single", options: ["正派", "反派"] },
              { name: "境界", type: "text", options: [] },
            ],
            card_count: 2,
            declared: true,
          },
          { name: "势力", description: "", template: "", fields: [], card_count: 1, declared: true },
        ],
        uncategorized: 0,
      },
      relation: { categories: [], uncategorized: 0 },
    });
    expect(stepDescription("list_card_categories", result)).toBe(
      "概念卡：人物（2 张，有描述，字段：阵营、境界）、势力（1 张）\n关系卡：还没有分类",
    );
  });

  it("读设定卡带字段值（C2）：那一刻填了的那几格一行（没填的不列）；带 versions 时各时间点写过的那几格各一行，清掉的说「清掉」", () => {
    const result = json({
      found: true,
      title: "沈砚",
      text: "巡夜司夜官。",
      fields: { 阵营: "正派", 境界: "金丹", 标签: ["甲", "乙"], 籍贯: "", 师门: null, 法宝: [] },
      versions: [{ at: { id: "origin", title: "初始" }, projection: { state: "active", text: "巡夜司夜官。" } }],
      field_changes: [
        { at: { id: "origin", title: "初始" }, fields: { 阵营: "正派", 境界: "练气" } },
        { at: { id: "t3", title: "青绫抵司" }, fields: { 境界: "金丹", 阵营: null } },
      ],
    });
    expect(stepDescription("read_card", result)).toBe(
      [
        "沈砚",
        "巡夜司夜官。",
        "字段：阵营：正派；境界：金丹；标签：甲、乙",
        "初始：巡夜司夜官。",
        "初始起：阵营：正派；境界：练气",
        "青绫抵司起：境界：金丹；阵营：清掉",
      ].join("\n"),
    );
    // 没字段（空表）、一格都没填：那一行不写，不印一个空壳「字段：」。
    expect(stepDescription("read_card", json({ found: true, title: "沈砚", fields: {} }))).toBe("沈砚");
    expect(stepDescription("read_card", json({ found: true, title: "沈砚", fields: { 境界: "" } }))).toBe("沈砚");
  });

  /*
    各版、字段变化那一处在此刻之后（EXP-BATCH10 单 28，be f62f91f 起每一处带 `status`）：只给 `after_now` 那几行末尾加「（此刻之后）」，同出场那一截的说法
    （CONTROL 定）。~~一个字不标~~：作者在「过程」里分不出 AI 是不是把后面时刻写的设定当成现状读了。
  */
  const at = (id: string, title: string) => ({ id, title });
  const tensed = (status: string | undefined) =>
    json({
      found: true,
      versions: [{ at: at("t5", "结案前夜"), projection: { text: "已查明程录事。" }, ...(status === undefined ? {} : { status }) }],
      field_changes: [{ at: at("t5", "结案前夜"), fields: { 驻地: "刑部" }, ...(status === undefined ? {} : { status }) }],
    });

  it("读设定卡各版、字段变化：此刻之后（after_now）那一版、那一处行末带「（此刻之后）」", () => {
    expect(stepDescription("read_card", tensed("after_now"))).toBe("结案前夜：已查明程录事。（此刻之后）\n结案前夜起：驻地：刑部（此刻之后）");
  });

  it("此刻之前（before_now）、此刻那一版（now）不画；老记录没有 status 的照旧不画", () => {
    for (const status of ["before_now", "now", undefined]) {
      expect(stepDescription("read_card", tensed(status)), String(status)).toBe("结案前夜：已查明程录事。\n结案前夜起：驻地：刑部");
    }
  });

  it("此刻空着、认不出那个时间点（now_unset）：不画——说不准是不是此刻之后，不替它说", () => {
    expect(stepDescription("read_card", tensed("now_unset"))).toBe("结案前夜：已查明程录事。\n结案前夜起：驻地：刑部");
  });

  it("一张卡几版几处混着：只有 after_now 那几行带", () => {
    const result = json({
      found: true,
      versions: [
        { at: at("t3", "青绫抵司"), projection: { text: "仍未拆信。" }, status: "now" },
        { at: at("t5", "结案前夜"), projection: { text: "已查明程录事。" }, status: "after_now" },
      ],
      field_changes: [
        { at: null, fields: { 驻地: "南城" }, status: "before_now" },
        { at: at("t3", "青绫抵司"), fields: { 驻地: "北衙" }, status: "now" },
        { at: at("t5", "结案前夜"), fields: { 驻地: "刑部" }, status: "after_now" },
      ],
    });
    expect(stepDescription("read_card", result)).toBe(
      ["青绫抵司：仍未拆信。", "结案前夜：已查明程录事。（此刻之后）", "初始起：驻地：南城", "青绫抵司起：驻地：北衙", "结案前夜起：驻地：刑部（此刻之后）"].join("\n"),
    );
  });

  it("读计划节点：标题、正文、子节点数", () => {
    const result = json({ found: true, title: "沈砚入巡夜司", body: "以夜试入职。", children: [{}], children_total: 3 });
    expect(stepDescription("read_plan_node", result)).toBe("沈砚入巡夜司\n以夜试入职。\n子节点 3 个");
  });

  it("读计划节点带字段值（C2 B 步）：填了的那几格一行（没填的不列），同读设定卡那一行；没模板 / 一格都没填不写", () => {
    const result = json({
      found: true,
      title: "超市里的九条怜",
      body: "",
      fields: { 方向: "↘ 下行", 作用: "铺垫", 标签: ["甲", "乙"], 备注: "", 阶段: null },
      children_total: 0,
    });
    expect(stepDescription("read_plan_node", result)).toBe("超市里的九条怜\n字段：方向：↘ 下行；作用：铺垫；标签：甲、乙");
    expect(stepDescription("read_plan_node", json({ found: true, title: "超市里的九条怜", fields: {} }))).toBe("超市里的九条怜");
  });

  it("读故事线带作用描述和节点模板（C2 B 步）：写了描述标「有作用描述」，有模板列字段名；描述全文、选项文字不印", () => {
    const result = json({
      lines: [
        {
          id: "l1",
          title: "情绪线",
          description: "记每一章读者的情绪起落。",
          template: [
            { name: "方向", type: "single", options: ["↗ 上行", "↘ 下行", "→ 平"] },
            { name: "作用", type: "single", options: ["铺垫", "悬念"] },
          ],
          plan_node_count: 3,
        },
        { id: "l2", title: "北衙旧案", description: "", template: [], plan_node_count: 0 },
      ],
      total: 2,
    });
    expect(stepDescription("list_story_lines", result)).toBe(
      "共 2 条故事线\n情绪线（3 个计划节点，有作用描述，字段：方向、作用）\n北衙旧案（0 个计划节点）",
    );
  });

  it("读资料卡：标题、用在哪、正文", () => {
    const result = json({ found: true, title: "唐代巡夜职掌摘录", use_when: "写值夜程序", body: "夜漏尽，街使巡行。" });
    expect(stepDescription("read_material", result)).toBe("唐代巡夜职掌摘录\n用在：写值夜程序\n夜漏尽，街使巡行。");
  });

  it("读笔记：一条是标题、在哪个文件夹、正文（去掉标题那一行）；列出全部是先说几条、再一条一行", () => {
    // 笔记没有单独的标题，标题就是正文第一行不空的那一行（后端 `note_title`），`body` 是整段正文。~~标题、整段正文各印一遍~~——第一行印两遍。
    const one = json({ found: true, title: "青绫纸的来历", folder: "旧稿 / 第一卷", body: "青绫纸的来历\n纸背有墨点。" });
    expect(stepDescription("read_note", one)).toBe("青绫纸的来历\n在：旧稿 / 第一卷\n纸背有墨点。");
    // 只有一行（标题就是全部正文）：只印标题。前面空几行也认得出标题那一行。
    expect(stepDescription("read_note", json({ found: true, title: "火班名单", body: "\n\n火班名单" }))).toBe("火班名单");
    // 第一行不是标题（两边算法哪天分了家）：整段照印，不丢字。
    expect(stepDescription("read_note", json({ found: true, title: "别的标题", body: "火班名单\n第二行" }))).toBe("别的标题\n火班名单\n第二行");
    const listed = json({
      found: true,
      notes: [
        { id: "a", title: "青绫纸的来历", folder: "旧稿 / 第一卷" },
        { id: "b", title: "火班名单", folder: null },
      ],
      notes_total: 2,
    });
    expect(stepDescription("read_note", listed)).toBe("共 2 条笔记\n青绫纸的来历 · 旧稿 / 第一卷\n火班名单");
    expect(stepDescription("read_note", json({ found: true, notes: [], notes_total: 0 }))).toBe("还没有笔记");
  });

  it("读时间轴：此刻一行，下面每个节点一行，文件夹加方括号", () => {
    const result = json({
      now: NOW,
      found: true,
      timeline: [
        { id: "sf1", kind: "folder", title: "入司之前" },
        { id: "t1", kind: "point", title: "入司夜" },
      ],
    });
    expect(stepDescription("read_timeline", result)).toBe("此刻：入司夜\n〔入司之前〕\n入司夜");
  });

  it("读上下文清单：每个有条目的分组一行", () => {
    const result = json({
      now: { id: null, title: "初始" },
      sections: [
        { id: "selection", title: "当前选区", entries: [] },
        { id: "plan", title: "计划", entries: [{ title: "章纲 · 第1章 入司" }, { title: "沈砚入巡夜司" }] },
      ],
    });
    expect(stepDescription("read_context_list", result)).toBe("计划：章纲 · 第1章 入司、沈砚入巡夜司");
  });
});

describe("过程描述 · 设计稿二 S1 六个新工具", () => {
  it("过程描述 · 六个新工具都写得出描述，没有一个落回原样 JSON", () => {
    // semantic_search：backend/agent.py 的 semantic_search_tool 包装结果（~~按意思找~~ 第 2f 步删了那一档，这是删之前的老记录）。
    const semantic = { mode: "semantic", hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", excerpt: "沈砚推门。" }], truncated: false };
    // read_card(include=["appearances"])：backend/agent.py 的 read_card_tool 包装结果——出场套在 `appearances` 底下（`_read_appearances_result`）。
    // ~~顶层就是 `{found, title, hits}`~~：那是 T7 R3 合并之前 `read_appearances` 的回包，合成 `read_card` 以后真回包里没有这个形状。
    const appearances = {
      appearances: {
        found: true,
        card_id: "c1",
        title: "沈砚",
        total: 1,
        truncated: false,
        hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", status: "before_now", excerpt: "沈砚推门。", first: true, latest: true }],
      },
    };
    // read_card(include=["aliases_terms"])：backend/agent.py 的 read_card_tool 包装结果——别名在 `aliases_terms` 那一格（be 49c7909 起是真的别名）。
    // ~~`{ found, title, aliases, terms }`~~：那是合并之前 `read_aliases_terms` 的回包，`read_card` 从来不发顶层 `aliases`。
    const aliases = { aliases_terms: ["沈大人"] };
    // check_draft：backend/agent_tools.py 的 check_draft 返回结果。
    const draft = { chapter_id: "c1", at: "t1", issues: [{ kind: "not_yet_present", target: { id: "c1", name: "沈砚" }, message: "此刻尚未登场", evidence: { text: "沈砚" } }] };
    // read_writing_rules：backend/agent_tools.py 的 read_writing_rules 返回结果。
    const rules = { rules: [{ id: "r1", text: "少用空泛形容词。", enabled: true, source: null, updated_at: "" }], at: "t1", version: "" };
    // find_style_examples：backend/agent.py 的 find_style_examples_tool 包装结果。
    const examples = { found: true, mode: "semantic", hits: [{ chapter_id: "c2", chapter_title: "青绫纸", excerpt: "灯影压在窗纸上。" }], reason: "使用语义索引" };

    const cases = [
      ["search_manuscript", semantic, "第一章 入司：沈砚推门。"],
      ["read_card", appearances, "出场共 1 处\n最早 · 最近 · 第一章 入司：沈砚推门。"],
      // ~~「\n任何人 叫 沈砚：沈大人（伍长当面）」~~：称谓作者 10-06 删了，老记录里带着的 `terms` 不再印。
      ["read_card", aliases, "别名：沈大人"],
      ["check_draft", draft, "沈砚 · 此刻尚未登场：「沈砚」"],
      ["read_writing_rules", rules, "少用空泛形容词。"],
      ["find_style_examples", examples, "青绫纸：灯影压在窗纸上。"],
    ] as const;
    for (const [name, value, expected] of cases) {
      const output = stepDescription(name, json(value));
      expect(output).toBe(expected);
      expect(output).not.toBe(json(value));
    }
  });

  it("过程描述 · 找文风样子（第 2e 步）：一块一行「章名：摘录」，找不到时说后端那句为什么", () => {
    const found = json({
      found: true, mode: "name_index", kind: "dialogue",
      hits: [{ chapter_id: "c6", chapter_number: 6, chapter_title: "第6回", paragraph_no: 3, read_from: 0, read_to: 3, kind: "dialogue", excerpt: "「原来是你。」沈砚说。" }],
    });
    expect(stepDescription("find_style_examples", found)).toBe("第6回：「原来是你。」沈砚说。");
    const missing = json({ found: false, mode: "literal", hits: [], reason: "「周无名」：名字表里没有它，正文里按字面也没找到" });
    expect(stepDescription("find_style_examples", missing)).toBe("「周无名」：名字表里没有它，正文里按字面也没找到");
  });

  /*
    ~~按意思找~~那一档第 2f 步删了（作者 10-26），下面几条读的是删之前的老记录：那一行说明印后端当时写进记录的 `reason`（原话照
    `git show 332c00f:backend/agent.py` 的 `_semantic_search_result`），这一侧不再自己写。
  */
  it("过程描述 · 老记录 · 索引过期时第一行是记录里那句为什么", () => {
    const result = json({ mode: "stale", reason: "索引过期，以下结果来自旧索引；不许当成最近改动的完整结果", hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", excerpt: "旧结果。" }], truncated: false });
    expect(stepDescription("search_manuscript", result)).toBe("索引过期，以下结果来自旧索引；不许当成最近改动的完整结果\n第一章 入司：旧结果。");
  });

  it("过程描述 · 老记录 · 没写 reason 就不编那一行，只印命中", () => {
    const result = json({ mode: "keyword_fallback", hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", excerpt: "关键词命中。" }] });
    expect(stepDescription("search_manuscript", result)).toBe("第一章 入司：关键词命中。");
  });

  it("过程描述 · 查出场 · 此刻之后的那几次标出来", () => {
    const result = json({ appearances: { found: true, title: "沈砚", total: 2, truncated: false, hits: [
      { chapter_id: "c1", chapter_title: "第一章 入司", status: "before_now", first: true, excerpt: "过去。" },
      { chapter_id: "c2", chapter_title: "第二章 青绫纸", status: "after_now", latest: true, excerpt: "将来。" },
    ] } });
    expect(stepDescription("read_card", result)).toBe("出场共 2 处\n最早 · 第一章 入司：过去。\n（此刻之后）最近 · 第二章 青绫纸：将来。");
  });

  it("过程描述 · 查出场 · 卡在但没出场，说的不是「没找到」", () => {
    const result = json({ appearances: { found: false, card_id: "c1", title: "沈砚", total: 0, hits: [], truncated: false } });
    expect(stepDescription("read_card", result)).toBe("「沈砚」在正文里一次都没有出现");
  });

  it("过程描述 · 查出场 · 找不到这张卡：照后端那一句", () => {
    expect(stepDescription("read_card", json({ appearances: { found: false, reason: "找不到这张设定卡" } }))).toBe("找不到这张设定卡");
  });

  /*
    单 3（AI 工具上限）：后端最多列 30 处、回包带一共几处（`total`）、`truncated`。~~只画列出来的那 30 处~~——看不出一共几处（单子 order-fe-small-leftovers
    第 3 条）。截了说「出场共 N 处，列了前 M 处」（M 照回包里真列出来的那几处），没截说「出场共 N 处」。
  */
  it("过程描述 · 查出场 · 截了：先说一共几处、列了前几处", () => {
    const hits = Array.from({ length: 30 }, (_, at) => ({ chapter_id: "c1", chapter_title: "第一章 入司", status: "before_now", excerpt: `第 ${at + 1} 处。` }));
    const result = json({ appearances: { found: true, title: "沈砚", total: 412, before_now_count: 400, after_now_count: 12, truncated: true, truncation_note: "一共 412 处……", hits } });
    const lines = (stepDescription("read_card", result) ?? "").split("\n");
    expect(lines[0]).toBe("出场共 412 处，列了前 30 处");
    expect(lines).toHaveLength(31);
    expect(lines[30]).toBe("第一章 入司：第 30 处。");
  });

  it("过程描述 · 查出场 · 和卡面一起读：卡名只印一次，出场那一截照样先说一共几处", () => {
    const result = json({
      found: true,
      title: "沈砚",
      text: "北衙伍长。",
      appearances: { found: true, title: "沈砚", total: 1, truncated: false, hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", status: "before_now", excerpt: "沈砚推门。" }] },
    });
    const output = stepDescription("read_card", result) ?? "";
    expect(output.split("\n")[0]).toBe("沈砚");
    expect(output.match(/沈砚/g)?.length).toBe(2);
    expect(output).toBe("沈砚\n北衙伍长。\n出场共 1 处\n第一章 入司：沈砚推门。");
  });

  it("过程描述 · 检查草稿 · 没查出问题也写一行", () => {
    expect(stepDescription("check_draft", json({ chapter_id: "c1", at: "t1", issues: [] }))).toBe("自检没有查出问题");
  });

  it("过程描述 · 检查草稿 · 问题的格式读不懂时不说「没查出问题」", () => {
    const result = { chapter_id: "c1", at: "t1", issues: [{ kind: "unknown", target: { id: "c1" } }] };
    const output = stepDescription("check_draft", json(result));
    expect(output).not.toBe("自检没有查出问题");
    expect(output).toBe(JSON.stringify(result.issues, null, 2));
  });

  it("过程描述 · 找不到时说的是后端那句原因，不是兜底的「没找到」", () => {
    expect(stepDescription("read_card", json({ found: false, reason: "找不到这张设定卡" }))).toBe("找不到这张设定卡");
    expect(stepDescription("check_draft", json({ found: false, reason: "找不到章「c99」" }))).toBe("找不到章「c99」");
  });

  it("过程描述 · 老记录 · 命中行用章名，关键词降级和不可用各印记录里那句", () => {
    const keyword = stepDescription("search_manuscript", json({ mode: "keyword_fallback", reason: "语义索引不可用，改用关键词搜索", hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", excerpt: "关键词命中。" }] }));
    const unavailable = stepDescription("find_style_examples", json({ found: false, mode: "unavailable", hits: [], reason: "按意思搜索不可用" }));
    expect(keyword).toBe("语义索引不可用，改用关键词搜索\n第一章 入司：关键词命中。");
    expect(unavailable).toBe("按意思搜索不可用");
    expect(keyword).not.toContain("c1：");
  });

  it("过程描述 · 老记录 · 找不到时保留 reason", () => {
    expect(stepDescription("search_manuscript", json({ mode: "semantic", hits: [], reason: "没有和这句话意思相近的内容" }))).toBe("没有和这句话意思相近的内容");
  });

  it("过程描述 · 老记录 · 旧索引里定不到段的那一条，行尾标「（这一段之后改过）」", () => {
    const result = json({
      mode: "stale",
      hits: [{ chapter_id: "c1", chapter_title: "第一章 入司", excerpt: "旧段落。", position: "changed" }],
    });
    expect(stepDescription("search_manuscript", result)).toBe("第一章 入司：旧段落。（这一段之后改过）");
  });
});

describe("每一步的描述 · 没读到、不写、兜底", () => {
  it("没找到：写后端那一句原因；有候选再一行（最多 8 个）", () => {
    const candidates = Array.from({ length: 10 }, (_, index) => ({ id: `k${index}`, title: `卡${index}` }));
    const result = json({ found: false, message: "查不到：设定卡「k99」", candidates });
    expect(stepDescription("read_card", result)).toBe(
      "查不到：设定卡「k99」\n候选：卡0、卡1、卡2、卡3、卡4、卡5、卡6、卡7",
    );
  });

  it("同名：写那一句，候选跟在后面", () => {
    const result = json({
      found: false,
      ambiguous: true,
      message: "有多条同名：设定卡「沈砚」，请改用 id",
      candidates: [{ id: "k1", title: "沈砚" }, { id: "k7", title: "沈砚" }],
    });
    expect(stepDescription("read_card", result)).toBe("有多条同名：设定卡「沈砚」，请改用 id\n候选：沈砚、沈砚");
  });

  it("提议不写描述：那张卡就在「回复」里", () => {
    expect(stepDescription("propose_text_change", json({ message: "已记入清单第 1 条", item: { id: "i1" } }))).toBeNull();
  });

  it("结果不是 JSON：原样", () => {
    expect(stepDescription("read_chapter", "  后端直接回了一句话  ")).toBe("后端直接回了一句话");
  });

  it("认不出的工具：缩进后的原文，不藏", () => {
    expect(stepDescription("some_new_tool", '{"found":true,"x":1}')).toBe('{\n  "found": true,\n  "x": 1\n}');
  });

  it("认得的工具、一个字段都挑不出来：不写，不印空壳", () => {
    expect(stepDescription("read_chapter", '{"found":true}')).toBeNull();
    expect(stepDescription("read_card", '{"found":true}')).toBeNull();
  });

  it("还没有结果：不写", () => {
    expect(stepDescription("read_chapter", null)).toBeNull();
  });
});

describe("过程描述 · 读技能", () => {
  it("过程描述 · 读到的那一段原样写在底下；没找到写后端那句话", () => {
    // 设计 §5：read_skill 回 { found, name, body } 或 { found: false, message }。
    expect(stepDescription("read_skill", json({ found: true, name: "打斗场面", body: "一招一行。\n伤势要延续。" }))).toBe(
      "一招一行。\n伤势要延续。",
    );
    expect(stepDescription("read_skill", json({ found: false, message: "没有叫「打斗」的技能。" }))).toBe(
      "没有叫「打斗」的技能。",
    );
  });
});

describe("decide_proposals：照作者的话拍板那一步，底下逐条说结局（作者 2026-10-11）", () => {
  it("采纳了谁、拒绝了谁、没采纳的为什么、没动的为什么，一条一行；卡名用工具回来的 title", () => {
    const result = {
      results: [
        { item_id: "a", title: "沈砚", outcome: "adopted", message: "已采纳「沈砚」" },
        { item_id: "b", title: "青绫纸", outcome: "rejected", message: "已拒绝「青绫纸」" },
        { item_id: "c", title: "南市", outcome: "not_adopted", message: "没采纳成：卡上那一段对不上了" },
        { item_id: "d", title: "火班", outcome: "not_adopted", message: "作者那边 30 秒内没有执行，现在算没采纳" },
        { item_id: "e", title: "对质", outcome: "not_adopted", message: "没采纳：这一轮不是从界面上发的，作者那边没法执行" },
        { item_id: "f", title: null, outcome: "skipped", message: "找不到这一条提议" },
        { item_id: "g", title: "入司", outcome: "skipped", message: "这一条已经有结论了（已采纳），没再动" },
      ],
    };
    expect(stepDescription("decide_proposals", JSON.stringify(result))).toBe(
      [
        "照你的话采纳了「沈砚」",
        "照你的话拒绝了「青绫纸」",
        "没采纳「南市」：卡上那一段对不上了",
        "没采纳「火班」：作者那边 30 秒内没有执行，现在算没采纳",
        "没采纳「对质」：这一轮不是从界面上发的，作者那边没法执行",
        "找不到这一条提议",
        "「入司」：这一条已经有结论了（已采纳），没再动",
      ].join("\n"),
    );
  });

  it("整次被打回（空的、超过 10 条）：只有那一句 message，原样", () => {
    const refused = { error: "too_many", message: "一次最多 10 条，这一次给了 11 条，一条都没动；分几次调" };
    expect(stepDescription("decide_proposals", JSON.stringify(refused))).toBe(refused.message);
  });
});
