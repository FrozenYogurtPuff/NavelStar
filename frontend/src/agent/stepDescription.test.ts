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
    expect(stepDescription("search_text", result)).toBe("青绫纸：北衙内库用纸。\n对质：北衙的人来了。\n……还有更多命中");
  });

  it("读设定卡：标题、此刻的说明（尚未出现也说一句）、关系", () => {
    const result = json({
      found: true,
      title: "沈砚",
      message: "此刻尚未出现；它在 入司夜 出现",
      text: "巡夜司夜官。",
      relations: [{ id: "rel1", title: "沈砚 →隶属→ 巡夜司" }],
    });
    expect(stepDescription("read_setting_card", result)).toBe(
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
    expect(stepDescription("read_card_versions", result)).toBe("青绫纸\n初始：北衙内库用纸。\n青绫抵司：浆色偏青一线。");
  });

  it("读计划节点：标题、正文、子节点数", () => {
    const result = json({ found: true, title: "沈砚入巡夜司", body: "以夜试入职。", children: [{}], children_total: 3 });
    expect(stepDescription("read_plan_node", result)).toBe("沈砚入巡夜司\n以夜试入职。\n子节点 3 个");
  });

  it("读资料卡：标题、用在哪、正文", () => {
    const result = json({ found: true, title: "唐代巡夜职掌摘录", use_when: "写值夜程序", body: "夜漏尽，街使巡行。" });
    expect(stepDescription("read_material", result)).toBe("唐代巡夜职掌摘录\n用在：写值夜程序\n夜漏尽，街使巡行。");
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

describe("每一步的描述 · 没读到、不写、兜底", () => {
  it("没找到：写后端那一句原因；有候选再一行（最多 8 个）", () => {
    const candidates = Array.from({ length: 10 }, (_, index) => ({ id: `k${index}`, title: `卡${index}` }));
    const result = json({ found: false, message: "查不到：设定卡「k99」", candidates });
    expect(stepDescription("read_setting_card", result)).toBe(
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
    expect(stepDescription("read_setting_card", result)).toBe("有多条同名：设定卡「沈砚」，请改用 id\n候选：沈砚、沈砚");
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
    expect(stepDescription("read_setting_card", '{"found":true}')).toBeNull();
  });

  it("还没有结果：不写", () => {
    expect(stepDescription("read_chapter", null)).toBeNull();
  });
});
