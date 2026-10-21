import { describe, expect, it } from "vitest";
import { isScopeList, pageRuleScopes, ruleHead, ruleInFull, scopeLabel } from "./ruleScopes";

/**
 * 写作守则的适用范围（作者 10-21 使用意见第 8 条）：「在哪一页 → 这一轮开场带全文的那几档」那张表（CONTROL 10-22 定），和后端
 * `backend/rule_scopes.py` 一字不差的那几样（只列一行的开头、库里存的样子）。开场清单那一段另由 `contextList.golden.test.ts` 对拍。
 */
describe("这一轮开场带全文的那几档：按作者在哪一页", () => {
  it.each([
    ["创作页", { surface: "write", planPane: "tree", hasChapters: true }, ["text", "outline"]],
    ["创作页 · 书里一章都没有（空书）", { surface: "write", planPane: "tree", hasChapters: false }, []],
    ["故事计划页 · 故事线", { surface: "plan", planPane: "tree", hasChapters: true }, ["plan"]],
    ["故事计划页 · 时序", { surface: "plan", planPane: "chronology", hasChapters: true }, ["plan"]],
    ["故事计划页 · 时间轴", { surface: "plan", planPane: "timeline", hasChapters: true }, ["plan"]],
    ["故事计划页 · 卷那一栏", { surface: "plan", planPane: "volumes", hasChapters: true }, ["outline"]],
    ["世界观页", { surface: "world", planPane: "tree", hasChapters: true }, ["setting"]],
    ["世界观页 · 空书也一样", { surface: "world", planPane: "tree", hasChapters: false }, ["setting"]],
  ] as const)("%s", (_name, page, expected) => {
    expect(pageRuleScopes(page)).toEqual(expected);
  });
});

describe("一条守则在开场里带不带全文", () => {
  it("全部的哪一页都带；有范围的和这一页有交集才带；不说是哪一页（undefined）每一条都带", () => {
    expect(ruleInFull([], ["setting"])).toBe(true);
    expect(ruleInFull([], [])).toBe(true);
    expect(ruleInFull(["text", "plan"], ["plan"])).toBe(true);
    expect(ruleInFull(["text"], ["setting"])).toBe(false);
    expect(ruleInFull(["text"], [])).toBe(false);
    expect(ruleInFull(["text"], undefined)).toBe(true);
  });
});

describe("只列一行时的开头（同后端 rule_head）", () => {
  it("前 24 个字按码点数：辅助平面的字一个算一个，不按 UTF-16 的两格", () => {
    const text = "𠮷野家、𠀋屋、𡈽井一律照原字写，不换成常用字，时间一律用十二时辰。";
    expect(Array.from(ruleHead(text))).toHaveLength(25);
    expect(ruleHead(text)).toBe("𠮷野家、𠀋屋、𡈽井一律照原字写，不换成常用字，时…");
  });

  it("空白压成一个（Python str.split 认的那一套，全角空格也算），短的原样不加省略号", () => {
    expect(ruleHead("  第一句\n\n第二句　第三句  ")).toBe("第一句 第二句 第三句");
  });
});

describe("库里存的那种样子（同后端 _rule_scope_cell）", () => {
  it("四档的键、不重复、按先后；空是全部", () => {
    expect(isScopeList([])).toBe(true);
    expect(isScopeList(["text", "setting"])).toBe(true);
    expect(isScopeList(["setting", "text"])).toBe(false);
    expect(isScopeList(["text", "text"])).toBe(false);
    expect(isScopeList(["正文"])).toBe(false);
    expect(isScopeList("text")).toBe(false);
    expect(scopeLabel([])).toBe("全部");
    expect(scopeLabel(["text", "plan"])).toBe("正文、故事计划");
  });
});
