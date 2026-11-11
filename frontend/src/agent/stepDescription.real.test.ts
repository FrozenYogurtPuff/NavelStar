import { describe, expect, it } from "vitest";
import recordedRaw from "./realToolResults.fixture.json?raw";
import { READERS, stepDescription } from "./stepDescription";

/*
  「过程」那几步对着**真回包**画（单子 order-fe-steps-real-shape）：夹具是产品原样的后端真跑这些工具、这条对话记录里存下的那一份（`realToolResults.fixture.json`，
  头上写着从哪个 sha 录的、拿什么录的；手改无效，要换就重录）。~~手写夹具~~——查出场、别名两处都是「夹具比真回包多一格 / 停在老形状上」：真回包在「过程」里
  画不出来，测试一直绿。
  刷新以后「过程」读的就是记录里那一份（`rounds.ts` 的 `renderToolValue`：`JSON.stringify(result, null, 2)`），本次会话里读的是流里那一份——录的时候逐条比过，一样。
*/
type Recorded = { callId: string; name: string; args: unknown; result: unknown };
const records = (JSON.parse(recordedRaw) as { records: Recorded[] }).records;
const step = (callId: string): string => {
  const record = records.find((one) => one.callId === callId);
  if (record === undefined) throw new Error(`夹具里没有 ${callId}`);
  return stepDescription(record.name, JSON.stringify(record.result, null, 2)) ?? "";
};
const lines = (callId: string): string[] => step(callId).split("\n");

describe("「过程」那几步对着真回包画（单子 order-fe-steps-real-shape）", () => {
  it("夹具里每一个认得的读工具都有，每一步都画得出东西、没有一步落回原样 JSON", () => {
    const covered = new Set(records.map((one) => one.name));
    for (const name of Object.keys(READERS)) expect(covered.has(name), `夹具里没有 ${name}`).toBe(true);
    for (const record of records) {
      const shown = stepDescription(record.name, JSON.stringify(record.result, null, 2));
      if (record.name.startsWith("propose_")) {
        expect(shown, record.callId).toBeNull();
        continue;
      }
      expect(shown, `${record.callId} 什么都没画`).not.toBeNull();
      expect(shown?.trimStart().startsWith("{"), `${record.callId} 落回原样 JSON`).toBe(false);
    }
  });

  it("读设定卡只要别名：印出「别名：……」两个别名（~~读顶层 aliases，真回包没有这一格，什么都不印~~）", () => {
    expect(step("rc_read_card_aliases")).toBe("别名：沈大人、砚哥");
    expect(step("rc_read_card_all")).toContain("\n别名：沈大人、砚哥");
  });

  it("读一条笔记：标题只印一次，正文去掉标题那一行（~~第一行印两遍~~）", () => {
    expect(step("rc_read_note_one")).toBe("信的来历\n青绫纸只在北衙内库里有。");
  });

  it("出场：一处一行（摘录跨段落夹着的换行收成空格，~~一处拆成好几行~~）", () => {
    const shown = lines("rc_read_card_all");
    const head = shown.findIndex((line) => /^出场共 \d+ 处/.test(line));
    expect(head).toBeGreaterThan(-1);
    const record = records.find((one) => one.callId === "rc_read_card_all") as Recorded;
    const hits = ((record.result as { appearances: { hits: unknown[] } }).appearances.hits ?? []).length;
    expect(hits).toBeGreaterThan(1);
    // 出场那一截之后紧跟别名那一行：中间正好一处一行。
    expect(shown.slice(head + 1, head + 1 + hits).every((line) => /^(（此刻之后）)?(最早 · )?(最近 · )?[^：]+：/.test(line))).toBe(true);
    expect(shown[head + 1 + hits]).toBe("别名：沈大人、砚哥");
  });

  it("带版本读一张几个时间点改过字段值的卡：印出字段在各时间点的变化（be c3aea27 起才交，~~read_card 只抄 versions~~）；此刻空着时挂在时间点上的是 now_unset，一行都不标", () => {
    expect(step("rc_read_card_versions")).toBe(
      [
        "青绫抵司：巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
        "结案前夜：已查明在名册上点墨的是程录事，只差当众拆穿。",
        "初始起：驻地：南城",
        "青绫抵司起：驻地：北衙",
        "结案前夜起：驻地：刑部",
      ].join("\n"),
    );
  });

  /*
    此刻定在青绫抵司（t3）那一轮的同一张卡（VNOWSTEPS，EXP-BATCH10 单 28；be f62f91f 起每一处带 status：初始 before_now、t3 now、t5 after_now）：只有此刻之后
    那一版、那一处行末带「（此刻之后）」，同出场那一截的说法。~~一个字不标~~。
  */
  it("此刻在青绫抵司时带版本读那张卡：结案前夜那一版、那一处带「（此刻之后）」，青绫抵司那一版、初始 / 青绫抵司那两处不带", () => {
    expect(step("rc_read_card_versions_now_t3")).toBe(
      [
        "青绫抵司：巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
        "结案前夜：已查明在名册上点墨的是程录事，只差当众拆穿。（此刻之后）",
        "初始起：驻地：南城",
        "青绫抵司起：驻地：北衙",
        "结案前夜起：驻地：刑部（此刻之后）",
      ].join("\n"),
    );
    // 夹具里四种都有（同一张卡两轮）：after_now 两处、now 两处、before_now 两处（两轮各一处初始）、now_unset 四处。
    const statuses = (id: string) => {
      const result = (records.find((one) => one.callId === id) as Recorded).result as { versions: { status: string }[]; field_changes: { status: string }[] };
      return [...result.versions, ...result.field_changes].map((one) => one.status);
    };
    expect(statuses("rc_read_card_versions_now_t3")).toEqual(["now", "after_now", "before_now", "now", "after_now"]);
    expect(statuses("rc_read_card_versions")).toEqual(["now_unset", "now_unset", "before_now", "now_unset", "now_unset"]);
  });

  it("只要版本、只要别名，卡找不到：各说一句哪一样没读到、为什么（versions_note / aliases_terms_note，~~一片空白~~）", () => {
    expect(step("rc_read_card_missing_sections")).toBe("历次改动没读到：设定卡「查无此卡」不存在或不唯一\n别名没读到：找不到这张设定卡");
  });

  it("其余每一步要画出的那一格都在", () => {
    expect(lines("rc_read_chapter")).toEqual(["c1 · 入司", "沈砚入司的那个晚上没有月亮。"]);
    expect(lines("rc_lookup_name").slice(0, 2)).toEqual(["沈砚（人物 · 有设定卡）：出现在 4 段（2 章）", "叫法：沈砚、沈大人、砚哥"]);
    expect(step("rc_lookup_name_missing")).toBe("名字表里没有「查无此名」");
    expect(lines("rc_read_book_map")).toEqual(["已做 1 段", "第 1–3 章 · 卷一 · 青绫：这一段的段摘要。"]);
    expect(step("rc_read_open_threads")).toBe(
      "账记到第 3 章，全书有正文的章都记了。\n开着 1 件\n名册上第三十七行被谁墨点过（名册 · 第 1 段埋下）\n最近回收的：\n沈砚没拆的那封信是谁写的（入司埋下，青绫纸 · 第 2 段回收）",
    );
    expect(lines("rc_read_chapter_index")[0]).toBe("第 1–8 章：已索引 3 章、空章 5 章");
    expect(step("rc_search_manuscript")).toContain("青绫纸：信是用旧年的青绫纸封的。");
    expect(step("rc_read_card_current")).toBe("沈砚\n巡夜司夜官。三年前曾在北衙抄档，对外从不提起。\n字段：驻地：南城");
    expect(step("rc_read_card_at_t5")).toContain("\n关系：沈砚 →隶属→ 巡夜司、沈砚 →怀疑→ 程录事");
    expect(lines("rc_read_card_relation")[0]).toBe("沈砚 →隶属→ 巡夜司");
    expect(step("rc_read_card_missing")).toBe("查不到：设定卡「查无此卡」\n候选：北衙、巡夜司、沈砚、青绫纸");
    expect(lines("rc_read_plan_node")[0]).toBe("沈砚入巡夜司");
    expect(step("rc_read_plan_node")).toContain("\n子节点 1 个");
    expect(step("rc_read_material")).toContain("\n用在：写值夜程序、报火旧例\n");
    expect(step("rc_read_note_list")).toBe("共 1 条笔记\n信的来历");
    expect(lines("rc_list_chapters")[0]).toBe("共 8 章");
    expect(lines("rc_list_story_lines")[0]).toBe("共 2 条故事线");
    expect(lines("rc_list_card_categories")[0]).toBe("概念卡：人物（2 张，字段：驻地）、势力（1 张）、物件（1 张）、地点（1 张）");
    expect(lines("rc_read_timeline")[0]).toBe("此刻：初始");
    expect(lines("rc_read_context_list").slice(0, 2)).toEqual(["写作守则：对白里不用感叹号。", "当前选区：第3章 青绫纸"]);
    expect(step("rc_check_draft")).toBe("自检没有查出问题");
    expect(step("rc_check_draft_issues")).toBe("程录事 · 此刻尚未登场：「程录事」");
    expect(step("rc_read_writing_rules")).toBe("对白里不用感叹号。");
    expect(step("rc_read_skill")).toContain("对白里不用感叹号。");
    expect(lines("rc_find_style_examples")[0]).toMatch(/^青绫纸：/);
    expect(lines("rc_read_proposal_versions")).toEqual(["写作守则「对白里少用感叹号。」 · 共 1 版", "版本 1 · 还在待定"]);
    expect(step("rc_decide_proposals")).toBe("照你的话拒绝了「写作守则「对白里少用感叹号。」」");
    // 前面的对话（LCHAT2 那一轮录的，单 33 第二步）：第几轮到第几轮、共几轮，一轮一行作者那一句；轮号不对照印后端那句话。
    expect(lines("rc_read_earlier_rounds")).toEqual([
      "第 1–3 轮 · 共 3 轮",
      "第 1 轮：把那几个读工具都调一遍",
      "第 2 轮：看看那一条的几版，再拒掉它",
      "第 3 轮：此刻在青绫抵司，看看沈砚前后怎么变的",
    ]);
    expect(step("rc_read_earlier_rounds_missing")).toBe("没有这几轮：这条对话现在一共 3 轮，轮号从 1 数。");
  });
});
