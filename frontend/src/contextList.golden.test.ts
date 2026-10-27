import { describe, expect, it } from "vitest";
import { buildContextList, numberedText, renderContextList, withoutIds } from "./contextList";
import type { ContextFocus, ContextListOptions } from "./contextList";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端的移植读的是同一个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule，照 model.test.ts
// 读 projection-golden.json 的那条既有做法。
import goldenRaw from "../../contracts/context-list-golden.json?raw";
import type { CardCategory, Concept, FieldDef, PlanNode, RuleScope, Work } from "./types";

/**
 * 上下文清单的黄金合同 —— 前端这一侧的断言。
 *
 * 这份用例表是给**两侧**用的：后端要把 buildContextList 移植过去（08-25 波 4 的
 * 读工具要发的就是这份清单），移植方读同一个文件、断同一批期望值。所以这里断的
 * 不是「前端没写坏」，是「这份合同说的就是前端此刻的行为」——两句话在今天等价，
 * 明天前端改了行为而合同没跟着改时就不等价了，那一刻这条测试该红。
 *
 * 期望值由前端实现产出，用例语义由 Coordinator 在任务书里给定（`implement.md:13`：
 * 「用例表由 Coordinator 在任务书里给定，实现方只负责让它通过，不许自行增删用例
 * 语义」）。改这份 JSON 里的 `expect` 来让测试变绿是把合同倒过来写，不是修复。
 *
 * 每条用例单独一个 it：一次改动同时踩中几条时，要一眼看得出踩中的是哪几条。
 */

type Case = {
  id: string;
  why: string;
  focus: ContextFocus;
  now: string | null;
  options: ContextListOptions;
  expect: unknown;
};

type FieldCase = {
  caseId: string;
  cardCategories: CardCategory[];
  fieldValues: Record<string, Concept["fieldValues"]>;
  expectVersions: Record<string, unknown>;
};

type PlanFieldCase = {
  caseId: string;
  lineFields: Record<string, FieldDef[]>;
  nodeValues: Record<string, PlanNode["fieldValues"]>;
  expectPlan: Record<string, unknown>;
};

type MarkerCase = { id: string; text: string; first: number; expect: string };

type RuleScopeCase = {
  id: string;
  why: string;
  rules: Work["writingRules"];
  ruleScopes: RuleScope[] | null;
  expect: { hint: string; entries: unknown[]; text: string };
};

const golden = JSON.parse(goldenRaw) as {
  why: string;
  work: Work;
  cases: Case[];
  fieldCase: FieldCase;
  planFieldCase: PlanFieldCase;
  ruleScopeCases: { why: string; cases: RuleScopeCase[] };
  markerCases: { why: string; cases: MarkerCase[] };
  numberedCase: { why: string; caseId: string; expect: Record<string, { included: boolean; text: string }> };
};

describe("上下文清单黄金合同", () => {
  it("用例表不是空的", () => {
    // 合同文件读不进来或被清空时，`it.each([])` 会一条都不跑而整个文件仍然是绿的。
    expect(golden.cases.length).toBeGreaterThan(0);
  });

  it.each(golden.cases.map((one) => [one.id, one] as const))("%s", (_id, one) => {
    expect(buildContextList(golden.work, one.focus, one.now, one.options)).toEqual(
      one.expect,
    );
  });
});

/**
 * 卡上的字段值（C2）：合同 `fieldCase` 给 world 补上「人物」的字段和沈砚的值，套在 `caseId` 那一例上，只比设定那一节里点名的几条卡
 * 的 `versions`——每个版本带一行那一刻的值（后端 `test_context_list.py::test_card_entries_carry_a_field_line_per_version` 读同一份）。
 */
describe("上下文清单黄金合同 · 字段值", () => {
  it("每个版本带那一刻的字段那一行，前后端一样", () => {
    const field = golden.fieldCase;
    const one = golden.cases.find((item) => item.id === field.caseId)!;
    const work: Work = {
      ...golden.work,
      cardCategories: field.cardCategories,
      concepts: golden.work.concepts.map((card) =>
        field.fieldValues[card.id] === undefined ? card : { ...card, fieldValues: field.fieldValues[card.id] },
      ),
    };
    const setting = buildContextList(work, one.focus, one.now, one.options).sections.find((section) => section.id === "setting")!;
    const versions = Object.fromEntries(
      setting.entries
        .filter((entry) => entry.id in field.expectVersions)
        .map((entry) => [entry.id, entry.detail.kind === "card" ? entry.detail.versions : null]),
    );
    expect(versions).toEqual(field.expectVersions);
    expect(Object.keys(versions).length).toBe(Object.keys(field.expectVersions).length);
  });
});

/**
 * 计划节点的字段值（C2 B 步）：合同 `planFieldCase` 给两条线补上节点模板、给几个节点填值，「计划」段节点的条目带一行值（后端
 * `test_context_list.py::test_plan_entries_carry_a_field_line_from_their_lines_template` 读同一份）。
 */
describe("上下文清单黄金合同 · 计划节点的字段值", () => {
  it("节点条目带它那条线模板拼出的一行，前后端一样；一格都没填的不带", () => {
    const plan = golden.planFieldCase;
    const one = golden.cases.find((item) => item.id === plan.caseId)!;
    const work: Work = {
      ...golden.work,
      lines: golden.work.lines.map((line) => ({ ...line, fields: plan.lineFields[line.id] ?? [] })),
      nodes: golden.work.nodes.map((node) => ({ ...node, fieldValues: plan.nodeValues[node.id] ?? {} })),
    };
    const section = buildContextList(work, one.focus, one.now, one.options).sections.find((item) => item.id === "plan")!;
    const details = Object.fromEntries(
      section.entries.filter((entry) => entry.id in plan.expectPlan).map((entry) => [entry.id, entry.detail]),
    );
    expect(details).toEqual(plan.expectPlan);
    expect(Object.keys(details).length).toBe(Object.keys(plan.expectPlan).length);
  });
});

/**
 * 写作守则的适用范围（作者 10-21 使用意见第 8 条）：合同 `ruleScopeCases` 给 world 换上几条有范围的守则，按这一轮带全文的那几档
 * （`ruleScopes`，null = 不带这个选项）算「写作守则」那一段，比条目、小字和发出去的字（后端 `test_rule_scopes.py` 读同一份）。
 */
describe("写作守则的适用范围（ruleScopeCases）", () => {
  it("用例表不是空的", () => {
    expect(golden.ruleScopeCases.cases.length).toBeGreaterThan(0);
  });

  it.each(golden.ruleScopeCases.cases.map((one) => [one.id, one] as const))("%s", (_id, one) => {
    const work = { ...golden.work, writingRules: one.rules };
    const options = one.ruleScopes === null ? {} : { ruleScopes: one.ruleScopes };
    const list = buildContextList(work, { at: { chapterId: "c1", beatId: null } }, "t1", options);
    const section = list.sections[0];
    expect(section.id).toBe("rule");
    expect(section.hint).toBe(one.expect.hint);
    expect(section.entries).toEqual(one.expect.entries);
    expect(renderContextList({ ...list, sections: [section] })).toBe(one.expect.text);
    // 带了这个选项，清单把它原样带出来（发的时候照它填 `forwardedProps.ruleScopes`）；没带就没有这一格。
    expect(list.ruleScopes).toEqual(one.ruleScopes ?? undefined);
  });
});

/**
 * 段号标记（作者 10-27「现在文章标注的段落数和实际上高亮的对不上」，单子 order-be-paragraph-markers）：交给模型的整章正文每段行首标 `[N] `。
 * 合同 `markerCases` 钉着标法（后端 `test_context_list.py::test_paragraph_markers_match_the_golden` 读同一份）；`numberedCase` 钉着
 * 「结尾几段」那一例每一章那一块发出去的样子——段号是那一章里的真段号，不从 1 数（后端
 * `test_tail_paragraphs_reach_the_model_with_their_real_numbers` 拿 read_context_list 交给 AI 的那一份比同一份）。
 */
describe("段号标记（markerCases）", () => {
  it("用例表不是空的", () => {
    expect(golden.markerCases.cases.length).toBeGreaterThan(0);
  });

  it.each(golden.markerCases.cases.map((one) => [one.id, one] as const))("%s", (_id, one) => {
    expect(numberedText(one.text, one.first)).toBe(one.expect);
    // 给作者看的那一份（`withoutIds`）摘掉加上去的那一个，回到原文。
    expect(withoutIds(one.expect)).toBe(one.text);
  });
});

describe("交给模型的章正文带真段号（numberedCase）", () => {
  it("「结尾几段」那一例：发出去的每一章那一块照它在那一章里的段号标", () => {
    const spec = golden.numberedCase;
    const one = golden.cases.find((item) => item.id === spec.caseId)!;
    const sent = renderContextList(buildContextList(golden.work, one.focus, one.now, one.options));
    const blocks = Object.values(spec.expect).filter((block) => block.included && block.text.trim() !== "");
    expect(blocks.length).toBeGreaterThan(1);
    blocks.forEach((block) => expect(sent).toContain(block.text));
    // 前一章只带了结尾两段：它那一块从第 6 段起，不是 [1]。
    expect(blocks.some((block) => block.text.startsWith("[6] "))).toBe(true);
  });
});
