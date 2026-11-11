import { describe, expect, it } from "vitest";
// 合同（后端生成，`agent.py` 的 `@target.tool` introspect 出来的工具名 → 参数名），同 `tool-contract-coverage.test.ts`。
import agentToolsRaw from "../../../contracts/agent-tools.json?raw";
// 每个带 action 的提议工具有哪几个 action：出处是后端那张 `PROPOSE_ACTIONS`（工具说明和「action 无效」的报错都从它出），另记成一份合同
// （`backend/tests/test_agent_actions_contract.py` 断两边一字不差）。后端加一个 action，那一条逼着改合同，这里就多跑一份。
import agentActionsRaw from "../../../contracts/agent-propose-actions.json?raw";
import { READERS, stepDescription } from "./stepDescription";
import { basisLine, basisSources, toolSummary } from "./toolSummary";

/**
 * 「过程」里不许出现编号（作者 2026-10-15）：「删除一切莫名其妙出现的编号、主键等uuid系乱码，这些内容出现在步骤中只会让用户困惑。」
 *
 * 这一份守的是**全部**，不是作者贴的那两处：合同里每一个工具、每一个 action，都拿「查不到名字」的参数（每一格 id 都是一串 ULID，
 * 所有查表都回 `null`——多半就是这条对话里新提、还没进书的那一条，或者已经删掉的）跑一遍 `toolSummary`（「过程」那一行）和
 * `basisLine`（「参考了」那一格），断出来的话里：
 *
 * - 没有 ULID 样子的串（26 位 Crockford base32）、没有 UUID、没有 `0x…`；
 * - 没有 JSON 数组 / 对象（`["…"]`、`{"…`）。
 *
 * 门槛是硬的，三处会红：
 *
 * 1. 合同里新加了一个工具，`SHAPED` 那张表里没有它（不知道它的参数怎么造）；
 * 2. 后端 `PROPOSE_ACTIONS` 里新加了一个 action（合同 `agent-propose-actions.json` 跟着改，后端那一条测试逼着改），这一份照样跑它，
 *    `toolSummary` 认不出（回 `null`）也红——探针没走到造句那一支，等于没查；
 * 3. 合同里出现了一个 `PARAMS` 没归过类的参数名：它装的是 id 还是字，这里得有人说一句。
 *
 * 判据的正则写在这里，不借产品那一份（`toolSummary.ts` 的 `looksLikeId`）：借了的话，产品那一份写漏一种样子，这一份跟着一起漏。
 */

const contract = JSON.parse(agentToolsRaw) as Record<string, string[]>;

/** 每个带 action 的提议工具有哪几个 action（`PROPOSE_ACTIONS` 那一份合同）。 */
const ACTIONS = JSON.parse(agentActionsRaw) as Record<string, string[]>;
/** 交接单那两个工具的写在哪（`action`）：不是提议工具，不在 `PROPOSE_ACTIONS` 那份合同里，照后端 `WRITE_PROSE_ACTIONS` 写在这里。 */
const HANDOFF_ACTIONS = ["insert_after", "replace_range", "new_chapter"] as const;

/** 一串真的 ULID 样子的 id，每次一个新的（后面几位换着），同一句里两格 id 不会碰巧一样。 */
let serial = 0;
const ulid = (): string => `01M4XG9MBKXHPRZTNFA49${String(10000 + (serial++ % 90000)).slice(-5)}`.slice(0, 26);

/** 合同里每个参数名装的是什么。新参数名不在这里，「每个参数都归过类」那一条红。 */
const PARAMS: Record<string, "id" | "ids" | "text" | "number" | "special"> = {
  // 一格 id（含时刻：`at` / `exists_from` / `exists_until` / `time_point_id` 装的都是时刻 id）。`title_or_id` 也喂 id：问的就是 id 那一种写法。
  id: "id",
  chapter_id: "id",
  volume_id: "id",
  after_id: "id",
  parent_id: "id",
  // 笔记放进 / 挪进哪个文件夹（G 单，`propose_note`）。
  folder_id: "id",
  line_id: "id",
  node_id: "id",
  ref_id: "id",
  from_chapter_id: "id",
  to_chapter_id: "id",
  from_beat_id: "id",
  to_beat_id: "id",
  beat_id: "id",
  time_point_id: "id",
  keep_id: "id",
  a_id: "id",
  b_id: "id",
  viewpoint_card_id: "id",
  // 一条提议的 id（单子 order-be-ai-sees-versions）：读同一处几个版本给的那一条，提议工具标「是哪一版的新版本」那一格。
  item_id: "id",
  version_of: "id",
  at: "id",
  exists_from: "id",
  exists_until: "id",
  title_or_id: "id",
  // 一串 id。
  ids: "ids",
  chapter_ids: "ids",
  card_ids: "ids",
  version_at_ids: "ids",
  // 字（AI 写的内容 / 名字），照原样进句子是可以的。
  query: "text",
  title: "text",
  new_title: "text",
  body: "text",
  outline: "text",
  text: "text",
  description: "text",
  rationale: "text",
  use_when: "text",
  value: "text",
  card_type: "text",
  draft_text: "text",
  new_text: "text",
  head: "text",
  exact_text: "text",
  split_at_text: "text",
  range_text: "text",
  selection: "text",
  skill: "text",
  path: "text",
  template: "text",
  color: "text",
  // 设定卡分类的名字（`propose_card_category`，D）；查名字、找文风样子里的人物名（第 2a / 2e 步）。
  name: "text",
  // 找文风样子的场面关键词（第 2e 步），同 `query`。
  keywords: "text",
  // 数。
  limit: "number",
  offset: "number",
  paragraph_start: "number",
  paragraph_end: "number",
  // 读章索引的章号（第 1b 步）。
  from_chapter: "number",
  to_chapter: "number",
  // 未回收的事：到第几章为止、最近回收的几件（第 2b 步）。
  up_to_chapter: "number",
  recent_resolved: "number",
  // 读前面的对话：从第几轮到第几轮（单 33 第二步）。
  from_round: "number",
  to_round: "number",
  after_paragraph: "number",
  from_paragraph: "number",
  to_paragraph: "number",
  // 形状各异的，下面 `special` 给。
  action: "special",
  scope: "special",
  mode: "special",
  include: "special",
  directions: "special",
  decisions: "special",
  fields: "special",
  directed: "special",
  tail_following: "special",
  // 停用 / 启用那一格（F 单 `propose_writing_rule` 的 `set_enabled`）：真假一格，同上。
  enabled: "special",
  // 建的是概念分类还是关系分类（`propose_card_category`，D）。
  kind: "special",
  // 整份别名（`propose_card` / `propose_relation` 的 `set_aliases`，E 单）：一串字，不是 id。
  aliases: "special",
  // 交接单（正文模型，作者 10-26）：改哪一张、批准的第几版；要完成什么、视点是 AI 写的字；出场的人、不许写的是一串字，要照应的前文是几处位置，交接笔记是一份对象。
  handoff_id: "id",
  version: "number",
  goal: "text",
  viewpoint: "text",
  length: "number",
  characters: "special",
  avoid: "special",
  refs: "special",
  notes: "special",
};

const TEXT: Record<string, string> = {
  color: "#c69745",
  template: "情绪折线",
  skill: "审稿",
  path: "refs/清单.md",
  card_type: "人物",
};

function special(param: string, action: string | undefined, scope: string | undefined): unknown {
  switch (param) {
    case "action":
      return action;
    case "scope":
      return scope;
    case "mode":
      return "keyword";
    case "include":
      return ["versions", "appearances", "aliases_terms"];
    case "directions":
      return [{ id: ulid(), title: "先写雨夜", note: "" }];
    case "decisions":
      return [{ item_id: ulid(), decision: "adopt" }];
    case "fields":
      return { 境界: "金丹" };
    case "directed":
      return true;
    case "tail_following":
      return false;
    case "enabled":
      return false;
    case "kind":
      return "concept";
    case "aliases":
      return ["老沈", "沈大人"];
    case "characters":
      return ["沈砚", "青绫"];
    case "avoid":
      return ["不写信里写了什么"];
    case "refs":
      return [{ chapter_id: ulid(), paragraph_start: 0, paragraph_end: 2 }];
    case "notes":
      return { approach: "先写手上的动作", details: ["信封是青绫纸"], open_questions: [] };
    default:
      throw new Error(`special 没给 ${param}`);
  }
}

/** 照合同造一份「查不到名字」的参数：id 一律是 ULID。 */
function argsFor(name: string, action?: string, scope?: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const param of contract[name]) {
    const kind = PARAMS[param];
    if (kind === "id") args[param] = ulid();
    else if (kind === "ids") args[param] = [ulid(), ulid()];
    else if (kind === "number") args[param] = 3;
    else if (kind === "text") args[param] = TEXT[param] ?? `${param}的字`;
    // 守则的适用范围（作者 10-21 使用意见第 8 条）：和 `propose_outline` 那个同名的 `scope` 不是一回事，是四档的一串。
    else if (kind === "special") args[param] = name === "propose_writing_rule" && param === "scope" ? ["text"] : special(param, action, scope);
  }
  return args;
}

/**
 * 每个工具跑哪几份参数。`"auto"` = 照合同造一份（带 action 的按 `PROPOSE_ACTIONS` 每个 action 一份）；别的写明为什么另给。
 *
 * **合同里每一个工具都得在这里**（「每个工具都进了这张表」那一条）：新工具不进来，这一份就不知道它在不在守卫里。
 */
const SHAPED: Record<string, "auto" | (() => Record<string, unknown>[])> = {
  offer_directions: "auto",
  search_manuscript: "auto",
  list_chapters: "auto",
  list_story_lines: "auto",
  list_card_categories: "auto",
  read_timeline: "auto",
  read_chapter: "auto",
  read_chapter_index: "auto",
  lookup_name: "auto",
  read_book_map: "auto",
  read_open_threads: "auto",
  read_card: "auto",
  read_plan_node: "auto",
  read_material: "auto",
  read_note: "auto",
  read_proposal_versions: "auto",
  // 按轮号读前面的对话（单 33 第二步）。
  read_earlier_rounds: "auto",
  read_context_list: "auto",
  read_writing_rules: "auto",
  read_skill: "auto",
  check_draft: "auto",
  find_style_examples: "auto",
  propose_text_change: "auto",
  propose_plan_node: "auto",
  propose_text_ref: "auto",
  propose_card: "auto",
  propose_writing_rule: "auto",
  // 改书名（F 单）。
  propose_work_title: "auto",
  propose_material: "auto",
  // 笔记、笔记文件夹（G 单）。
  propose_note: "auto",
  propose_chapter: "auto",
  // `scope` 不在 `PROPOSE_ACTIONS` 里（它不是 action），两种各跑一份。
  propose_outline: () => [argsFor("propose_outline", undefined, "chapter"), argsFor("propose_outline", undefined, "volume")],
  propose_story_line: "auto",
  // `fields` 在这个工具里是一张字段表（`[{name, type, options}]`），不是 `propose_card` 那种「字段名 → 值」：照合同造的那一份（`special`）喂给它，
  // `set_fields` 那一支说不出话。每个 action 一份，字段表换成这个工具的形状（D，作者 10-14）。
  propose_card_category: () =>
    ACTIONS["propose_card_category"].map((action) => ({
      ...argsFor("propose_card_category", action),
      fields: [{ name: "境界", type: "single", options: ["练气", "金丹"] }],
    })),
  propose_volume: "auto",
  propose_chapter_structure: "auto",
  propose_beat: "auto",
  propose_beat_structure: "auto",
  propose_time_point: "auto",
  propose_relation: "auto",
  decide_proposals: "auto",
  // 正文模型那两个（作者 10-26）：`action` 不在 `PROPOSE_ACTIONS` 里（不是提议工具），三支各跑一份。
  draft_handoff: () => HANDOFF_ACTIONS.map((action) => argsFor("draft_handoff", action)),
  write_prose: () => HANDOFF_ACTIONS.map((action) => argsFor("write_prose", action)),
};

function casesOf(name: string): { label: string; args: Record<string, unknown> }[] {
  const shape = SHAPED[name];
  if (shape !== "auto") return shape().map((args, at) => ({ label: `${name} #${at + 1}`, args }));
  const actions = ACTIONS[name];
  if (actions === undefined) return [{ label: name, args: argsFor(name) }];
  return actions.map((action) => ({ label: `${name} · ${action}`, args: argsFor(name, action) }));
}

const noName = () => null;
const noCard = () => null;
const noCount = () => null;

const say = (name: string, args: Record<string, unknown>) =>
  toolSummary(name, args, noName, noName, noCard, noName, noCount, null);
const basis = (name: string, args: Record<string, unknown>) =>
  basisLine(name, args, noName, noName, noCard, noName, noCount, null);

/** 写作守则 id 的样子（32 位十六进制，`uuid4().hex`）。 */
const RULE_HEX = "3f9a1c0e7b2d4a6f8e1c5b9d0a7f3e21";

/** 出来的话里不许有的东西。 */
const LEAKS: { what: string; pattern: RegExp }[] = [
  { what: "ULID", pattern: /[0-9A-HJKMNP-TV-Z]{26}/i },
  { what: "UUID", pattern: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i },
  { what: "0x…", pattern: /\b0x[0-9a-f]+/i },
  // 写作守则的 id：32 位十六进制（`backend/writing_rules.py` 的 `uuid4().hex`），不是 ULID（单子 order-be-paragraph-markers）。
  { what: "32 位十六进制", pattern: /[0-9a-f]{32}/i },
  { what: "JSON 数组", pattern: /\[[^\]]*\]/ },
  { what: "JSON 对象", pattern: /\{"/ },
];

function leaksIn(text: string | null): string[] {
  if (text === null) return [];
  return LEAKS.filter((one) => one.pattern.test(text)).map((one) => one.what);
}

describe("「过程」「参考了」里不印编号（作者 2026-10-15）", () => {
  it("合同不是空的、PROPOSE_ACTIONS 读得出来——空了下面每一条都静静地全绿", () => {
    expect(Object.keys(contract).length).toBeGreaterThan(20);
    expect(Object.keys(ACTIONS).length).toBeGreaterThan(10);
    expect(ACTIONS["propose_card"]).toContain("set_existence");
    // 造出来的 id 真是 ULID 样子：不是的话下面断「没有 ULID」恒真。
    expect(ulid()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("合同里每一个工具都在 SHAPED 那张表里；表上没有合同里已经不在的", () => {
    expect(Object.keys(SHAPED).sort()).toEqual(Object.keys(contract).sort());
  });

  it("合同里每一个参数名都归过类（装的是 id、字、数还是别的形状）", () => {
    const params = new Set(Object.values(contract).flat());
    expect([...params].filter((param) => PARAMS[param] === undefined)).toEqual([]);
  });

  it("每个带 action 的工具：PROPOSE_ACTIONS 里那几个 action 都在合同里有这个工具", () => {
    expect(Object.keys(ACTIONS).filter((name) => contract[name] === undefined)).toEqual([]);
  });

  it("每个工具、每个 action，查不到名字时「过程」那一行说得出话，而且一个编号都没有", () => {
    const problems: string[] = [];
    for (const name of Object.keys(contract)) {
      for (const { label, args } of casesOf(name)) {
        const line = say(name, args);
        // 说不出话（`null`）就是探针没走到造句那一支：参数不对，或者这个 action 没人认。两样都得有人看一眼。
        if (line === null) problems.push(`${label}：说不出话（toolSummary 回 null）`);
        const leaks = leaksIn(line);
        if (leaks.length > 0) problems.push(`${label}：${leaks.join("、")} → ${line}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("「参考了」那一格（basisLine）查不到名字时也一个编号都没有", () => {
    const problems: string[] = [];
    for (const name of Object.keys(contract)) {
      for (const { label, args } of casesOf(name)) {
        const line = basis(name, args);
        const leaks = leaksIn(line);
        if (leaks.length > 0) problems.push(`${label}：${leaks.join("、")} → ${line}`);
      }
    }
    expect(problems).toEqual([]);
  });

  /*
    「过程」里每一步底下那一行（`stepDescription`）：工具回的话转给作者看的那一部分（单子：「工具回的错误话术里转给作者看的部分」）。后端
    「没找到」那几句会把 AI 传进去的那一格原样嵌进去（`章节「{chapter_id}」`、`时间点 {time_id}`），读到了的那几种回包里有名字缺席、只剩
    id 的时候。
  */
  it("「过程」每一步底下那一行（stepDescription）：没找到的话术里夹着编号、回包里只有 id 没有名字，都不出编号", () => {
    const ghost = ulid();
    const problems: string[] = [];
    const check = (label: string, name: string, result: unknown) => {
      const line = stepDescription(name, JSON.stringify(result));
      const leaks = leaksIn(line);
      if (leaks.length > 0) problems.push(`${label}：${leaks.join("、")} → ${line}`);
    };
    // 「没找到」喂给会这么回的那几个（`READERS` 认得的读工具）；认不出的工具原样印回包是另一条规矩（`stepDescription` 那一支「不藏」）。
    for (const name of Object.keys(contract).filter((one) => READERS[one] !== undefined)) {
      check(`${name} · 没找到`, name, { found: false, message: `查不到：章节「${ghost}」`, reason: `找不到章「${ghost}」` });
      check(`${name} · 没找到守则`, name, { found: false, message: `查不到：写作守则「${RULE_HEX}」` });
    }
    check("read_chapter · 只有 id", "read_chapter", { found: true, chapter_id: ghost, paragraphs: ["雨落到第三更才停。"], total: 1 });
    check("list_chapters · 只有 id", "list_chapters", { items: [{ id: ghost, word_count: 120 }], total: 1 });
    check("list_story_lines · 只有 id", "list_story_lines", { lines: [{ id: ghost, template: [] }] });
    check("search_manuscript · 只有 id", "search_manuscript", { hits: [{ chapter_id: ghost, paragraph: "雨落到第三更才停。" }] });
    expect(problems).toEqual([]);
  });

  it("「参考了」那一排（basisSources）：每个读工具读到了的那一次，标签上也没有编号", () => {
    const tools = Object.keys(contract).flatMap((name, at) =>
      casesOf(name).map((one, index) => ({
        id: `tc-${at}-${index}`,
        name,
        args: JSON.stringify(one.args),
        missed: false,
        // 读技能那一支的名字取自回包（`ToolTrace.skillName`），回包里是作者看得懂的技能名。
        skillName: name === "read_skill" ? "审稿" : null,
      })),
    );
    const sources = basisSources(tools, noName, noName, noCard, noName, noCount, null);
    expect(sources.length).toBeGreaterThan(5);
    expect(sources.flatMap((one) => leaksIn(`${one.main} ${one.kind ?? ""}`).map((what) => `${what} → ${one.line}`))).toEqual([]);
  });
});
