import type { PlanPane, RuleScope, Surface } from "./types";

export type { RuleScope };

/**
 * 写作守则的「适用范围」（作者 10-21 使用意见第 8 条：「可以加一个适用范围字段，然后定向注入」；四档、怎么带由 CONTROL 定）。
 * 后端 `backend/rule_scopes.py` 的镜像：四档的键和名字、「这一条在开场清单里带不带全文」、只列一行时的那一行，两边一字不差
 * （`contracts/context-list-golden.json` 的 `ruleScopeCases` 对拍）。
 *
 * 每条守则可以勾几档，一档都不勾就是「全部」（默认；旧书升上来的每一条都是它）。
 */

export const RULE_SCOPES: readonly RuleScope[] = ["text", "outline", "plan", "setting"];

export const RULE_SCOPE_LABELS: Readonly<Record<RuleScope, string>> = {
  text: "正文",
  outline: "大纲",
  plan: "故事计划",
  setting: "设定",
};

/** 一档都不勾时对作者说的那两个字。 */
export const ALL_SCOPES_LABEL = "全部";

/** 每一档管哪些内容（守则那一栏小签的悬停说明）。 */
export const RULE_SCOPE_HINTS: Readonly<Record<RuleScope, string>> = {
  text: "正文",
  outline: "卷纲、章纲、节拍",
  plan: "故事线、计划节点、时间轴",
  setting: "设定卡、关系卡、参考资料",
};

export function isRuleScope(value: unknown): value is RuleScope {
  return typeof value === "string" && (RULE_SCOPES as readonly string[]).includes(value);
}

/** 按四档的先后、去重（后端 `normalize_scope` 存进库的样子）。不认识的丢掉——作者界面只给得出这四个。 */
export function normalizeScope(value: readonly string[]): RuleScope[] {
  return RULE_SCOPES.filter((scope) => value.includes(scope));
}

/** 是不是库里存的那种样子：四档的键、不重复、按先后（后端 `change_set._rule_scope_cell`）。 */
export function isScopeList(value: unknown): value is RuleScope[] {
  if (!Array.isArray(value) || !value.every(isRuleScope)) return false;
  const normalized = normalizeScope(value);
  return normalized.length === value.length && normalized.every((scope, index) => scope === value[index]);
}

/** 「全部」，或「正文、大纲」。 */
export function scopeLabel(scope: readonly RuleScope[]): string {
  return scope.length === 0 ? ALL_SCOPES_LABEL : scope.map((one) => RULE_SCOPE_LABELS[one]).join("、");
}

// ---------------------------------------------------------------------------
// 定向带给 AI（CONTROL 10-22 定：按作者发这一轮时在哪一页定）
// ---------------------------------------------------------------------------

/**
 * 这一轮开场清单里带全文的那几档（`forwardedProps.ruleScopes`，后端照它判工具返回里附不附、`read_context_list` 给不给全文）：
 *
 * - 创作页 → 正文、大纲；书里一章都没有（协作钉在整本书上）→ 一档都没有，有范围的都只列一行；
 * - 故事计划页 → 故事计划，卷那一栏 → 大纲；
 * - 世界观页（设定卡、关系卡、分类、参考资料）→ 设定。
 */
export function pageRuleScopes(page: { surface: Surface; planPane: PlanPane; hasChapters: boolean }): RuleScope[] {
  if (page.surface === "world") return ["setting"];
  if (page.surface === "plan") return page.planPane === "volumes" ? ["outline"] : ["plan"];
  return page.hasChapters ? ["text", "outline"] : [];
}

/** 这一条在这一轮开场清单里带不带全文。`ruleScopes` 不给（`undefined`）是每一条都带（加这一格之前的样子）。 */
export function ruleInFull(scope: readonly RuleScope[], ruleScopes: readonly RuleScope[] | undefined): boolean {
  return ruleScopes === undefined || scope.length === 0 || scope.some((one) => ruleScopes.includes(one));
}

export const BRIEF_HEAD_LIMIT = 24;

// Python `str.split()` 认的空白（后端 `" ".join(text.split())`）；和 JS 的 `\s` 差 U+001C–U+001F、U+0085、U+FEFF 这几个。
const PY_SPACE: ReadonlySet<string> = (() => {
  const codes = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680];
  for (let code = 0x2000; code <= 0x200a; code += 1) codes.push(code);
  codes.push(0x2028, 0x2029, 0x202f, 0x205f, 0x3000);
  return new Set(codes.map((code) => String.fromCharCode(code)));
})();

/** 只列一行时的开头：空白压成一个，前 24 个字（按码点数，同 Python；多的接「…」）。后端 `rule_head` 一字不差。 */
export function ruleHead(text: string): string {
  const words: string[] = [];
  let word = "";
  for (const char of text) {
    if (PY_SPACE.has(char)) {
      if (word) words.push(word);
      word = "";
    } else {
      word += char;
    }
  }
  if (word) words.push(word);
  const flat = Array.from(words.join(" "));
  return flat.length <= BRIEF_HEAD_LIMIT ? flat.join("") : `${flat.slice(0, BRIEF_HEAD_LIMIT).join("")}…`;
}
