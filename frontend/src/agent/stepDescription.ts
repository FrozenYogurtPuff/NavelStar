/**
 * 「过程」里每一步底下那一行描述：这一次工具调用**读到了什么**（B8-2，D61；作者 2026-09-15 第 2 条）。
 *
 * 作者：「展开本轮明细部分删除，对应读取的描述……合并到现在的过程的对应步骤中。现在过程很多读取只有一行，下面可以
 * 再开一行开始写对应的描述。」原来那块「本轮明细」印的是原样的 JSON；这里按工具挑出作者要读的那几样，写成几行字。
 * 每个工具的结果长什么样见 `research/b8-step-descriptions.md`。
 *
 * - 结果不是 JSON：原样。
 * - `found: false`：后端那一句原因（「查不到：……」「有多条同名：……」），有候选再一行候选；新工具的 `reason` 也必须保留，工具自己的特殊「没找到」文案由 `MISSES` 负责。
 * - 认得的读工具：挑字段写几行；一个字段都挑不出来就不写（不印空壳）。
 *
 * 六个新读工具已进 `READERS`。它们的后端结果不是给人看的句子：`reason` 不能丢，
 * `MISSES` 让「卡不存在」和「卡存在但正文没出现」保持不同说法。
 * - 认不出的工具：缩进后的原文，**不藏**——编一句通用话比留原文更糟，它看起来像知道（判据 6）。
 * - `propose_*`：不写，那张卡就在「回复」里。
 *
 * 长度不在这里管：超过 5 行由「想了想」那个折叠件截住（`CollabRound`）。
 */

import { withoutMarker } from "../contextList";
import { looksLikeId, namingIds, withoutIds } from "../idLike";
import { MCP_ONLY_TOOL_NAMES } from "./toolNames";

type Json = Record<string, unknown>;

const MAX_CANDIDATES = 8;
/** 「前面的对话」那一步底下，每一轮作者那一句最多印几个字（`read_earlier_rounds`，单 33 第二步）。 */
const EARLIER_AUTHOR_CHARS = 60;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function titleOf(value: unknown): string | null {
  return isObject(value) ? str(value.title) ?? str(value.label) ?? str(value.name) : null;
}

function joined(lines: readonly (string | null)[]): string | null {
  const kept = lines.filter((line): line is string => line !== null && line !== "");
  return kept.length === 0 ? null : kept.join("\n");
}

function missedLines(result: Json): string | null {
  const titles = list(result.candidates)
    .map(titleOf)
    .filter((title): title is string => title !== null)
    .slice(0, MAX_CANDIDATES);
  return joined([str(result.message) ?? str(result.reason) ?? "没找到", titles.length > 0 ? `候选：${titles.join("、")}` : null]);
}

/**
 * 「没找到」时那句话和通用的不一样的工具，一个名字一条。
 *
 * **这是一张 opt-in 的表**：绝大多数工具用 `missedLines` 那句通用的就够了，不在这里不算漏。
 * 所以守卫问的是**反方向**——表里的名字得还在合同上、而且得在 `READERS` 里（`stepDescription`
 * 只有先认得这个工具才走得到 `MISSES`，认不出的在上一支就返回原样 JSON 了）。
 * 判据在 `agent/tool-contract-coverage.test.ts`。
 */
export const MISSES: Readonly<Record<string, (result: Json) => string | null>> = {
  /*
    ~~`read_appearances`~~ **T7 R3 起是 `read_card`**（四个读卡工具合成一个）。

    这句特殊说法**不能丢**：「这张卡不存在」和「卡在、可正文里一次都没提过」是两件事，
    退回通用的「没找到」就把后者说成了前者。带 `include: ["appearances"]` 那一支才走得到
    这里——后端找不到卡时会给 `reason`，上面那一句先接住。
  */
  read_card(result) {
    const reason = str(result.reason);
    if (reason !== null) return reason;
    const title = str(result.title);
    return title === null ? null : `「${title}」在正文里一次都没有出现`;
  },
};

/**
 * 老记录里那一行模式说明。~~按意思找那一档自己写的几句（`stale` 索引过期、`keyword_fallback` 改用关键词、`unavailable` 不可用）~~：
 * 作者 10-26 定删掉嵌入模型（第 2f 步），那一档没了，新记录里不会再有这几种 `mode`。删之前那几轮的记录还在书里，那一行改印**后端当时写进
 * 记录的 `reason`**——这一侧不再替一个不存在的功能编句子。`semantic` 那一种原来只在一条没命中时才说（「使用语义索引」那种不是作者要读的），照旧。
 */
const RETIRED_SEARCH_MODES: ReadonlySet<string> = new Set(["semantic", "stale", "keyword_fallback", "unavailable"]);

function retiredModeLine(result: Json, includeQuietReason: boolean): string | null {
  const mode = str(result.mode);
  if (mode === null || !RETIRED_SEARCH_MODES.has(mode)) return null;
  return mode !== "semantic" || includeQuietReason ? str(result.reason) : null;
}

/** 一块一行「章名：摘录」：`find_style_examples` 的块，和老记录里那一档的块（~~`semanticHits`~~，第 2f 步改了名）。 */
function excerptHits(result: Json): string[] {
  return list(result.hits)
    .map((hit) => {
      if (!isObject(hit)) return null;
      const chapter = str(hit.chapter_title) ?? idAsName(str(hit.chapter_id)) ?? "某一章";
      const excerpt = str(hit.excerpt);
      if (excerpt === null) return null;
          return `${chapter}：${excerpt}${hit.position === "changed" ? "（这一段之后改过）" : ""}`;
    })
    .filter((line): line is string => line !== null);
}

/** 卡面自己那一截（include 里带 current 时）：留言、正文、关系。标题由调用方印。 */
function settingCardBody(result: Json): string | null {
  const relations = list(result.relations)
    .map(titleOf)
    .filter((title): title is string => title !== null);
  return joined([
    str(result.message),
    str(result.text),
    relations.length > 0 ? `关系：${relations.join("、")}` : null,
  ]);
}

/**
 * 一组字段值（C2，后端 `card_fields_for_reader` / `card_field_changes` 给的「字段名 → 值的文字」：任意值是字、单选是选项文字或 `null`、
 * 多选是选项文字的数组）拼成一行：「阵营：正派；境界：金丹；标签：甲、乙」——同卡片上、上下文清单里那一行的拼法（`fieldSummaryLine`）。
 *
 * `cleared`：没填的那几格怎么说。读卡那一刻的值里没填就是没填，不列（`null`）；「各时间点的变化」里一格写成空值是「从这一刻起清掉」，
 * 那是一次真的改动，得说出来。一格都没有可说的回 `null`。
 */
function fieldValueLine(value: unknown, cleared: string | null): string | null {
  if (!isObject(value)) return null;
  const parts = Object.entries(value).flatMap(([name, one]) => {
    const shown = Array.isArray(one) ? one.map(str).filter((item): item is string => item !== null).join("、") : str(one) ?? "";
    if (shown !== "") return [`${name}：${shown}`];
    return cleared === null ? [] : [`${name}：${cleared}`];
  });
  return parts.length === 0 ? null : parts.join("；");
}

/** 卡在读的那一刻的字段值（`result.fields`）：「字段：阵营：正派；境界：金丹」。没字段、一格都没填就不写。 */
function cardFieldsLine(result: Json): string | null {
  const line = fieldValueLine(result.fields, null);
  return line === null ? null : `字段：${line}`;
}

/** 此刻之后的那一处后面那几个字：出场那一截、各版、字段变化三处同一个说法。 */
const AFTER_NOW = "（此刻之后）";

/**
 * 读卡各版、字段变化那一处在此刻之后（be f62f91f 起每一处带 `status`：`before_now` / `now` / `after_now` / `now_unset`，EXP-BATCH10 单 28）：行末加
 * `AFTER_NOW`，同出场那一截的说法。CONTROL 定只画 `after_now`；此刻之前、此刻那一版、此刻空着认不出来（`now_unset`）的不画，老记录没有 `status` 的照旧不画。
 * ~~一个字不标~~：作者在「过程」里看到后面时刻写的设定，分不出 AI 是不是当成现状读的。
 */
function afterNow(entry: Json): string {
  return entry.status === "after_now" ? AFTER_NOW : "";
}

/** 字段值在各时间点的变化（include 里带 versions 时的 `field_changes`）：一处一行，「初始起：驻地：南城」「结案前夜起：境界：金丹（此刻之后）」。 */
function fieldChangeLines(result: Json): string | null {
  return joined(
    list(result.field_changes).map((change) => {
      if (!isObject(change)) return null;
      const line = fieldValueLine(change.fields, "清掉");
      return line === null ? null : `${titleOf(change.at) ?? "初始"}起：${line}${afterNow(change)}`;
    }),
  );
}

/** 历次改动那一截（include 里带 versions 时）：一刻一行，此刻之后那几版行末带「（此刻之后）」。 */
function versionLines(result: Json): string | null {
  return joined(
    list(result.versions).map((version) => {
      if (!isObject(version)) return null;
      const at = titleOf(version.at) ?? "初始";
      const projection = isObject(version.projection) ? version.projection : {};
      const body = str(projection.text) ?? str(projection.state);
      return body === null ? null : `${at}：${body}${afterNow(version)}`;
    }),
  );
}

/**
 * 只要各版 / 只要别名时那一样自己没读到（卡找不到、要看的时间点查不到）：后端放在 `versions_note` / `aliases_terms_note` 那一格的那一句（be c3aea27）。
 * 前面带上是哪一样没读到——同一张不存在的卡两样都要时两句都在，一句说「不存在或不唯一」、一句说「找不到」，不带名目分不出各是哪一样的。~~什么都不印~~：
 * 「没这张卡 / 时间点不对」和「这张卡没有改版 / 没有别名」在「过程」里都是一片空白。卡面那一份已经说了找不到时后端不给这两格，不重复。
 */
function sectionMissLine(label: string, note: unknown): string | null {
  const text = str(note);
  return text === null ? null : `${label}没读到：${text}`;
}

/** 一段字收成一行：换行（连着两头的空白）换成一个空格。 */
function oneLine(text: string | null): string | null {
  return text === null ? null : text.replace(/\s*\n\s*/g, " ");
}

/**
 * 笔记正文去掉标题那一行。笔记没有单独的标题：标题就是正文第一行不空的那一行（后端 `note_title`，前端 `model.ts` 的 `noteTitle`），
 * 回包里 `body` 是整段正文。~~标题、整段正文各印一遍~~——第一行印两遍（单子 order-fe-steps-real-shape 对真回包查出来的）。第一行不是标题（老记录、
 * 两边算法哪天分了家）就整段照印，不丢字。
 */
function noteBodyAfterTitle(body: unknown, title: string | null): string | null {
  if (typeof body !== "string") return null;
  const lines = body.split("\n");
  const at = lines.findIndex((line) => line.trim() !== "");
  if (at < 0 || title === null || lines[at].trim() !== title) return str(body);
  return str(lines.slice(at + 1).join("\n"));
}

/**
 * 出场那一截（include 里带 appearances 时）：先一行一共几处，再一处一行，带最早 / 最近 / 此刻之后的记号。
 *
 * **读 `result.appearances`**（后端 `read_card_tool`：`result["appearances"] = _read_appearances_result(...)`）。~~读顶层的 `result.hits`~~——那是 T7 R3 合并
 * 之前 `read_appearances` 自己的回包；合成 `read_card` 起出场套在 `appearances` 底下，真回包在「过程」里一处都画不出来，只有测试喂的老形状画得出（单子
 * order-fe-small-leftovers 第 3 条核出来的）。
 *
 * 一共几处照回包的 `total`（单 3：后端最多列 `APPEARANCE_LIMIT` 30 处，`truncated` 说截了没有）：截了说「出场共 N 处，列了前 M 处」，M 是回包里真列出来的那几处；
 * 没截说「出场共 N 处」。这一截自己没找到（`found: false`：找不到这张卡、正文里一次都没出现）照 `MISSES.read_card` 那一句说。
 */
function appearanceLines(result: Json): string | null {
    if (!isObject(result.appearances)) return null;
    const section = result.appearances;
    if (section.found === false) return MISSES.read_card(section);
    const listed = list(section.hits);
    const total = typeof section.total === "number" ? section.total : null;
    const head = total === null ? null : section.truncated === true ? `出场共 ${total} 处，列了前 ${listed.length} 处` : `出场共 ${total} 处`;
    const hits = listed.map((hit) => {
      if (!isObject(hit)) return null;
      const chapter = str(hit.chapter_title) ?? idAsName(str(hit.chapter_id)) ?? "某一章";
      // 摘录是那一处前后各 40 字（后端 `APPEARANCE_EXCERPT_RADIUS`），常常跨过段落、夹着换行：收成一个空格，一处一行。~~原样印~~——一处被拆成好几行、
      // 和下一处挤在一起，认不出哪一行是哪一处（单子 order-fe-steps-real-shape 对真回包查出来的）。
      const excerpt = oneLine(str(hit.excerpt));
      if (excerpt === null) return null;
      const markers = [
        hit.status === "after_now" ? AFTER_NOW : null,
        hit.first === true ? "最早 · " : null,
        hit.latest === true ? "最近 · " : null,
      ].filter((marker): marker is string => marker !== null).join("");
      return `${markers}${chapter}：${excerpt}`;
    }).filter((line): line is string => line !== null);
    return joined([head, ...hits]);
}

/**
 * 别名那一截（include 里带 aliases_terms 时）。标题由调用方印。
 *
 * ~~称谓那几行（`result.terms`：「X 叫 Y：Z（备注）」）~~：作者 10-06「彻底删除称谓字段」，后端 `read_card` 的 include 也去掉称谓
 * （spec-card-categories「AI 工具」）。老记录里带着的 `terms` 不再印。
 */
function aliasesTermsBody(result: Json): string | null {
  /*
    **读 `result.aliases_terms`**（后端 `read_card_tool`：`result["aliases_terms"] = read_aliases_terms(...).get("aliases", [])`，be 49c7909 起是真的别名）。~~读顶层的
    `result.aliases`~~——那是 T7 R3 合并之前 `read_aliases_terms` 自己的回包；`read_card` 从来不发这一格（卡面那一份 `read_setting_card` 也没有别名），「过程」里
    读设定卡那一步从来印不出别名（be ALIASES 第六节、单子 order-fe-steps-real-shape 第 1 条）。顶层那一格不留：`read_card` 的记录里一条都没有过。
    只认字符串：10-06 以前这一格装的是称谓（`{speaker, addressee, form, note}`），作者删了称谓，老记录里带着的照旧不印；10-06 到 49c7909 之间是空表。
  */
  const aliases = list(result.aliases_terms).map(str).filter((alias): alias is string => alias !== null);
  return joined([
    /*
      **`message` 不在这里印**：合并成 `read_card` 之后它由卡面那一截（`settingCardBody`）
      印一次——两截都印就会在同一段里重复一行（真重复过，判据当场红）。合并之前
      `read_aliases_terms` 是独立工具，那时只有它印，所以那一版是对的。
    */
    aliases.length > 0 ? `别名：${aliases.join("、")}` : null,
  ]);
}

/**
 * 搜索截断时那一行（2026-09-24）。后端给得出还有几条就说几条（`remaining`；`remaining_exact` 为假时是「至少」），给不出照旧
 * ~~「……还有更多命中」~~那句——那句只说了「有」，作者要知道的是「还有多少」。
 */
function moreHitsLine(result: Json): string | null {
  if (result.truncated !== true) return null;
  if (typeof result.remaining !== "number" || result.remaining <= 0) return "……还有更多命中";
  return `……还有${result.remaining_exact === false ? "至少 " : " "}${result.remaining} 条命中没返回`;
}

/**
 * 认得的读工具：各自挑几样写成人话。
 *
 * **合同里每一个读工具都该在这张表里**（读工具 = 合同上既不以 `propose_` 打头、也不是
 * `offer_directions` 的那些）。不在的话 `stepDescription` 会把后端返回的 JSON 原样印到屏幕上
 * ——不报错、不红，只是那一步从几行人话变成一坨花括号。这正是 T7 合并工具名时最容易踩的坑，
 * 所以补了一道遍历合同的守卫：`agent/tool-contract-coverage.test.ts`。
 */
export const READERS: Readonly<Record<string, (result: Json) => string | null>> = {
  /*
    照作者的话采纳 / 拒绝之前的提议（作者 2026-10-11）：逐条说结局，一条一行——「照你的话采纳了「卡名」」「照你的话拒绝了「卡名」」，
    没成的「没采纳「卡名」：<为什么>」，没动的「「卡名」：<为什么>」。卡名用工具回来的 `title`：后端给模型的「提议结局」那一段同一个名字。
    整次被打回（空的、超过 10 条）只有一句 `message`，原样。
  */
  decide_proposals(result) {
    const lines = list(result.results)
      .filter(isObject)
      .map((one) => {
        const title = str(one.title);
        const named = title === null ? "这一条" : `「${title}」`;
        const message = str(one.message) ?? "";
        if (one.outcome === "adopted") return `照你的话采纳了${named}`;
        if (one.outcome === "rejected") return `照你的话拒绝了${named}`;
        if (one.outcome === "not_adopted") return `没采纳${named}：${message.replace(/^没采纳成?：/, "")}`;
        return title === null ? message : `${named}：${message}`;
      });
    return lines.length === 0 ? str(result.message) : joined(lines);
  },
  read_chapter(result) {
    /*
      「章 id · 章名」（作者给的例子「c1 · 第一章 入司」，那时样书的 id 就是 `c1`）。**id 长得像编号就不印**（作者 10-15：「删除一切莫名其妙
      出现的编号、主键等uuid系乱码」）——真书里这一格是一串 ULID，只剩章名。
    */
    const head = [idAsName(str(result.chapter_id)), str(result.chapter_title)].filter((part) => part !== null).join(" · ");
    // 每一条行首的段号标记（`[N] `，给 AI 认位置的，单子 order-be-paragraph-markers）不给作者看；旧记录里没有，照旧。
    const paragraphs = list(result.paragraphs).map((one) => {
      const text = str(one);
      return text === null ? null : withoutMarker(text);
    });
    const total = typeof result.total === "number" ? result.total : null;
    return joined([
      head === "" ? null : head,
      ...paragraphs,
      result.truncated === true ? `……${total === null ? "" : `（全章共 ${total} 段）`}` : null,
    ]);
  },
  /*
    查名字（第 2a 步，作者 10-26）：一行「规范名（种类 · 有没有设定卡）：出现在 n 段（m 章）」，一行全部叫法，再一处一行「章名 · 第 p 段：那一段的开头」，
    给不全补一句。查不到印后端那句话（里面带着字面相近的几个）。章 id、卡 id 不印。
  */
  lookup_name(result) {
    if (str(result.error) !== null || result.found === false) return str(result.message);
    const name = isObject(result.name) ? result.name : null;
    if (name === null) return null;
    const canonical = str(name.canonical);
    if (canonical === null) return null;
    const facts = [str(name.kind), name.has_card === true ? "有设定卡" : "没有设定卡"].filter((one): one is string => one !== null);
    const count = typeof result.count === "number" ? result.count : null;
    const chapters = typeof result.chapter_count === "number" ? result.chapter_count : null;
    const head = `${canonical}（${facts.join(" · ")}）${count === null ? "" : `：出现在 ${count} 段${chapters === null ? "" : `（${chapters} 章）`}`}`;
    const aliases = list(name.aliases).map(str).filter((one): one is string => one !== null);
    const rows = list(result.occurrences).map((one) => {
      if (!isObject(one)) return null;
      const title = str(one.title);
      const paragraph = typeof one.paragraph_no === "number" ? one.paragraph_no : null;
      if (title === null || paragraph === null) return null;
      return `${title} · 第 ${paragraph} 段：${str(one.excerpt) ?? ""}`;
    });
    return joined([
      head,
      aliases.length > 1 ? `叫法：${aliases.join("、")}` : null,
      ...rows,
      result.truncated === true && count !== null ? `……一共 ${count} 段，这里列了前 ${rows.length} 段` : null,
      str(result.no_card_note),
    ]);
  },
  /*
    全书地图（第 2b 步，作者 10-26）：先一行「已做 n 段、过期 n 段、还没做 n 段」（只列不是 0 的几种），再一段一行「第 a–b 章 · 卷名：摘要」，
    过期的标「（过期）」，还没做的只到「（还没做）」为止；截短了、省了几段，补后端那一句。书里还没有正文，只有一句 `message`。
  */
  read_book_map(result) {
    if (str(result.error) !== null) return str(result.message);
    const words: Record<string, string> = { done: "已做", stale: "过期", pending: "还没做" };
    const counts = isObject(result.counts)
      ? Object.entries(words)
          .map(([state, word]) => {
            const count = isObject(result.counts) ? result.counts[state] : null;
            return typeof count === "number" && count > 0 ? `${word} ${count} 段` : null;
          })
          .filter((one): one is string => one !== null)
      : [];
    const rows = list(result.segments).map((segment) => {
      if (!isObject(segment)) return null;
      const from = typeof segment.from_chapter === "number" ? segment.from_chapter : null;
      const to = typeof segment.to_chapter === "number" ? segment.to_chapter : null;
      if (from === null || to === null) return null;
      const label = `${from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`} · ${str(segment.volume) ?? "没分卷"}`;
      const summary = str(segment.summary);
      if (segment.state === "pending" || summary === null) return `${label}（还没做）`;
      return `${label}${segment.state === "stale" ? "（过期）" : ""}：${summary}`;
    });
    return joined([
      counts.length === 0 ? str(result.message) : counts.join("、"),
      ...rows,
      str(result.truncation_note),
      str(result.omitted_note),
    ]);
  },
  /*
    未回收的事（第 2b 步，作者 10-26）：先后端那一句「账记到第 N 章……」，要的章过了账记到的那一章再补一句；一行「开着 n 件」，一件一行
    「那件事（章名 · 第 p 段埋下）」；给不全补一句；要了最近回收的，再一行「最近回收的：」一件一行「那件事（章名埋下，章名 · 第 p 段回收）」。
    事的 id（t12）、章 id 不印。参数不对（`error`）只有一句 `message`，原样。
  */
  read_open_threads(result) {
    if (str(result.error) !== null) return str(result.message);
    const where = (place: unknown): { title: string; paragraph: number } | null => {
      if (!isObject(place)) return null;
      const title = str(place.title);
      const paragraph = typeof place.paragraph_no === "number" ? place.paragraph_no : null;
      return title === null || paragraph === null ? null : { title, paragraph };
    };
    const open = list(result.open).map((one) => {
      if (!isObject(one)) return null;
      const text = str(one.text);
      const opened = where(one.opened);
      if (text === null || opened === null) return null;
      return `${text}（${opened.title} · 第 ${opened.paragraph} 段埋下）`;
    });
    const resolved = list(result.recently_resolved).map((one) => {
      if (!isObject(one)) return null;
      const text = str(one.text);
      const opened = where(one.opened);
      const closed = where(one.resolved);
      if (text === null || opened === null || closed === null) return null;
      return `${text}（${opened.title}埋下，${closed.title} · 第 ${closed.paragraph} 段回收）`;
    });
    const count = typeof result.open_count === "number" ? result.open_count : null;
    return joined([
      str(result.ledger_note),
      str(result.as_of_note),
      count === null ? null : `开着 ${count} 件`,
      ...open,
      str(result.truncation_note),
      resolved.length === 0 ? null : "最近回收的：",
      ...resolved,
    ]);
  },
  /*
    读章索引（第 1b 步，作者 10-26）：先一行「第 a–b 章：已索引 n 章、过期 n 章……」（只列不是 0 的几种），再一章一行「章名（状态）：摘要」，
    没有索引的那几章只到状态为止。一次最多 30 章、被截住了补一句「……后面的这一次没读」。章 id 不印（同 `read_chapter`）。
    章号不对（`error`）只有一句 `message`，原样。
  */
  read_chapter_index(result) {
    if (str(result.error) !== null) return str(result.message);
    const from = typeof result.from_chapter === "number" ? result.from_chapter : null;
    const to = typeof result.to_chapter === "number" ? result.to_chapter : null;
    const counts = isObject(result.counts)
      ? Object.entries(result.counts)
          .filter(([, count]) => typeof count === "number" && count > 0)
          .map(([word, count]) => `${word} ${count as number} 章`)
      : [];
    const head =
      from === null || to === null
        ? null
        : `${from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`}${counts.length === 0 ? "" : `：${counts.join("、")}`}`;
    const rows = list(result.chapters).map((row) => {
      if (!isObject(row)) return null;
      const title = str(row.title) ?? idAsName(str(row.chapter_id));
      if (title === null) return null;
      const state = str(row.state);
      const summary = str(row.summary);
      return `${title}${state === null ? "" : `（${state}）`}${summary === null ? "" : `：${summary}`}`;
    });
    return joined([head, ...rows, result.truncated === true ? "……后面的这一次没读" : null]);
  },
  /*
    ~~`search_text` / `semantic_search` 两个~~ **T7 R3 起是一个 `search_manuscript`**。~~关键词还是按意思由 `mode` 说~~：
    第 2f 步删了按意思那一档（作者 10-26），新记录只有关键词这一种（`paragraph`）。

    删之前那几轮的老记录还在书里，返回形状是另一套（一块一行 `excerpt`，另有一行模式说明），所以这一支**两种都认**：先按老那一套读，
    读不出来再按关键词那一套。认错了不会编——两边都挑不出字段就回 `null`，那一步只剩摘要行。
  */
  search_manuscript(result) {
    const retired = excerptHits(result);
    if (retired.length > 0) {
      return joined([retiredModeLine(result, false), ...retired, moreHitsLine(result)]);
    }
    const hits = list(result.hits).map((hit) =>
      isObject(hit) && str(hit.paragraph) !== null
        ? `${str(hit.chapter_title) ?? idAsName(str(hit.chapter_id)) ?? "某一章"}：${str(hit.paragraph)}`
        : null,
    );
    const keyword = joined([...hits, moreHitsLine(result)]);
    // 关键词那一套也没挑出东西：可能是老记录里那一档一条没命中，那一行说明仍然要说。
    return keyword ?? retiredModeLine(result, true);
  },
  /*
    ~~`read_setting_card` / `read_card_versions` / `read_appearances` /
    `read_aliases_terms` 四个~~ **T7 R3 起是一个 `read_card`**，读到哪几样由 `include` 说。

    所以这一支把四段**都跑一遍**，各段自己认自己那几个字段、没有就回 `null`（`joined`
    会把 `null` 丢掉）。**标题只印一次**：四段原来各自开头都带 `result.title`，直接拼会
    重复四遍，所以标题在这里印、四段只交自己那一截。
  */
  read_card(result) {
    return joined([
      str(result.title),
      settingCardBody(result),
      // 字段值（C2）：读的那一刻每一格的值（`fields`），带 versions 时再加各时间点的变化（`field_changes`，be c3aea27 起 `read_card` 才交出来，~~从前只抄 versions~~）。
      cardFieldsLine(result),
      versionLines(result),
      fieldChangeLines(result),
      sectionMissLine("历次改动", result.versions_note),
      appearanceLines(result),
      aliasesTermsBody(result),
      sectionMissLine("别名", result.aliases_terms_note),
    ]);
  },

  read_plan_node(result) {
    const children = typeof result.children_total === "number" ? result.children_total : list(result.children).length;
    return joined([
      str(result.title),
      str(result.body),
      // 字段值（C2 B 步，按所在那条线的节点模板）：「字段：方向：↘ 下行；作用：铺垫」，同读设定卡那一行；没填的不列，一格都没填不写。
      cardFieldsLine(result),
      children > 0 ? `子节点 ${children} 个` : null,
      str(result.message),
    ]);
  },
  read_material(result) {
    const useWhen = str(result.use_when);
    return joined([str(result.title), useWhen === null ? null : `用在：${useWhen}`, str(result.body)]);
  },
  /*
    读笔记（2026-10-05）：读一条是标题、在哪个文件夹、正文；不给参数是列出全部——先说一共几条，再一条一行（标题 · 文件夹）。
  */
  read_note(result) {
    if (Array.isArray(result.notes)) {
      const total = typeof result.notes_total === "number" ? result.notes_total : list(result.notes).length;
      const rows = list(result.notes).map((one) => {
        if (!isObject(one)) return null;
        const title = str(one.title);
        if (title === null) return null;
        const folder = str(one.folder);
        return folder === null ? title : `${title} · ${folder}`;
      });
      return joined([total === 0 ? "还没有笔记" : `共 ${total} 条笔记`, ...rows]);
    }
    const folder = str(result.folder);
    const title = str(result.title);
    return joined([title, folder === null ? null : `在：${folder}`, noteBodyAfterTitle(result.body, title)]);
  },
  /*
    同一处的每一版（作者 10-28，单子 order-be-ai-sees-versions）：先一行「改的是谁 · 共 N 版」，再一版一行「版本 N · 结局」，作者拒的带上他的理由。
    各版的正文不印：作者在卡上翻得到每一版，这一步只说 AI 看过了哪几版。提议的 id 不印。
  */
  read_proposal_versions(result) {
    const versions = list(result.versions).filter(isObject);
    const rows = versions.map((one) => {
      if (typeof one.version !== "number") return null;
      const outcome = str(one.outcome);
      const reason = str(one.author_reason);
      return `版本 ${one.version}${outcome === null ? "" : ` · ${outcome}`}${reason === null ? "" : `（${reason}）`}`;
    });
    const total = typeof result.total === "number" ? result.total : versions.length;
    const target = versions.map((one) => str(one.target)).find((one) => one !== null) ?? null;
    return joined([`${target === null ? "" : `${target} · `}共 ${total} 版`, ...rows]);
  },
  /*
    前面的对话（单 33 第二步）：先一行「第 3–5 轮 · 共 12 轮」，再一轮一行作者那一句（收成一行，长的截断）。AI 当时说的话、调过的工具不印：那几轮在协作栏里
    往上翻就看得到，这一步只说 AI 翻了哪几轮。轮号不对（后端回 `error`，「没有这几轮：……」）照印它那句话。
  */
  read_earlier_rounds(result) {
    const error = str(result.error);
    if (error !== null) return error;
    const rounds = list(result.rounds).filter(isObject);
    const numbers = rounds.map((one) => one.round).filter((one): one is number => typeof one === "number");
    if (numbers.length === 0) return null;
    const first = numbers[0];
    const last = numbers[numbers.length - 1];
    const total = typeof result.total_rounds === "number" ? ` · 共 ${result.total_rounds} 轮` : "";
    const rows = rounds.map((one) => {
      if (typeof one.round !== "number") return null;
      const said = oneLine(str(one.author));
      if (said === null) return null;
      return `第 ${one.round} 轮：${said.length > EARLIER_AUTHOR_CHARS ? `${said.slice(0, EARLIER_AUTHOR_CHARS)}…` : said}`;
    });
    return joined([`${first === last ? `第 ${first} 轮` : `第 ${first}–${last} 轮`}${total}`, ...rows]);
  },
  /*
    章节目录（2026-09-24）：先说一共几章，再一章一行（卷 · 章名 · 字数 · 有没有章纲），这一页之后还有的话说还有几章、下一页从第几章起
    ——作者问的正是「后面的章节还能看到、还能请求么」，这一行就是回答。参数坏了（后端回 `error`）照印它那句话。
  */
  list_chapters(result) {
    if (str(result.error) !== null) return str(result.message);
    const rows = list(result.items).map((item) => {
      if (!isObject(item)) return null;
      const title = str(item.title) ?? idAsName(str(item.id));
      if (title === null) return null;
      const facts = [
        typeof item.word_count === "number" ? `${item.word_count} 字` : null,
        item.has_outline === true ? "有章纲" : null,
      ].filter((fact): fact is string => fact !== null);
      const volume = str(item.volume_title);
      return `${volume === null ? "" : `${volume} · `}${title}${facts.length === 0 ? "" : `（${facts.join("，")}）`}`;
    });
    const total = typeof result.total === "number" ? result.total : null;
    const remaining = typeof result.remaining === "number" ? result.remaining : 0;
    const next = typeof result.next_offset === "number" ? result.next_offset : null;
    return joined([
      total === null ? null : `共 ${total} 章`,
      ...rows,
      remaining > 0 ? `……还有 ${remaining} 章没列出来${next === null ? "" : `（下一页从第 ${next + 1} 章起）`}` : null,
    ]);
  },
  /*
    故事线（2026-09-24）：先说一共几条，再一条一行（标题，挂着几个计划节点）。一条都没有就说没有——后端那句 `message`
    是说给模型听的（「……再让你提」），不印给作者。
  */
  list_story_lines(result) {
    /*
      C2 B 步起每条线还带作用描述和节点模板：写了描述的标「有作用描述」（全文说给模型听），有模板的列出字段名（「字段：方向、作用」）——
      作者在「过程」里看得出 AI 读到这条线的节点有哪几格，接下来它填的就是这几格。类型、选项文字不印（线的设置里有），同读分类那一行。
    */
    const rows = list(result.lines).map((line) => {
      if (!isObject(line)) return null;
      const title = str(line.title) ?? idAsName(str(line.id));
      if (title === null) return null;
      const fields = list(line.template)
        .map((field) => (isObject(field) ? str(field.name) : null))
        .filter((field): field is string => field !== null);
      const notes = [
        typeof line.plan_node_count === "number" ? `${line.plan_node_count} 个计划节点` : null,
        str(line.description) === null ? null : "有作用描述",
        fields.length === 0 ? null : `字段：${fields.join("、")}`,
      ].filter((note) => note !== null);
      return notes.length === 0 ? title : `${title}（${notes.join("，")}）`;
    });
    const total = typeof result.total === "number" ? result.total : null;
    if (total === 0) return "这本书还没有故事线";
    return joined([total === null ? null : `共 ${total} 条故事线`, ...rows]);
  },
  /*
    设定卡分类（作者 10-06）：概念卡、关系卡各一行，分类名后面跟几张卡、写了模板的标「有模板」，未分类的另说几张；那一类一个分类、
    一张未分类都没有，就说还没有分类。模板全文是说给模型听的，不印给作者。

    C2 起每个分类还带描述和字段表：写了描述的标「有描述」（描述全文同模板，说给模型听），有字段的列出字段名（「字段：阵营、境界」）——
    作者在「过程」里看得出 AI 读到这一类有哪几格，接下来它提的「改字段值」改的就是这几格。类型、选项文字不印（分类设置里有）。
  */
  list_card_categories(result) {
    const side = (label: string, value: unknown): string | null => {
      if (!isObject(value)) return null;
      const names = list(value.categories).map((one) => {
        if (!isObject(one)) return null;
        const name = str(one.name);
        if (name === null) return null;
        const fields = list(one.fields)
          .map((field) => (isObject(field) ? str(field.name) : null))
          .filter((field): field is string => field !== null);
        const notes = [
          typeof one.card_count === "number" ? `${one.card_count} 张` : null,
          str(one.description) === null ? null : "有描述",
          str(one.template) === null ? null : "有模板",
          fields.length === 0 ? null : `字段：${fields.join("、")}`,
        ].filter((note) => note !== null);
        return notes.length === 0 ? name : `${name}（${notes.join("，")}）`;
      });
      const uncategorized = typeof value.uncategorized === "number" && value.uncategorized > 0 ? `未分类 ${value.uncategorized} 张` : null;
      const parts = [...names, uncategorized].filter((part): part is string => part !== null);
      return `${label}：${parts.length === 0 ? "还没有分类" : parts.join("、")}`;
    };
    return joined([side("概念卡", result.concept), side("关系卡", result.relation)]);
  },
  read_timeline(result) {
    const now = titleOf(result.now);
    const nodes = list(result.timeline).map((node) => {
      const title = titleOf(node);
      if (title === null) return null;
      return isObject(node) && node.kind === "folder" ? `〔${title}〕` : title;
    });
    return joined([now === null ? null : `此刻：${now}`, ...nodes]);
  },
  read_context_list(result) {
    const sections = list(result.sections).map((section) => {
      if (!isObject(section)) return null;
      const entries = list(section.entries)
        .map(titleOf)
        .filter((title): title is string => title !== null);
      if (entries.length === 0) return null;
      return `${titleOf(section) ?? "材料"}：${entries.join("、")}`;
    });
    return joined(sections);
  },

  check_draft(result) {
    const rawIssues = list(result.issues);
    const issues = rawIssues.map((issue) => {
      if (!isObject(issue) || !isObject(issue.target) || !isObject(issue.evidence)) return null;
      const target = str(issue.target.name);
      const message = str(issue.message);
      const text = str(issue.evidence.text);
      return target === null || message === null || text === null ? null : `${target} · ${message}：「${text}」`;
    }).filter((line): line is string => line !== null);
    if (rawIssues.length === 0) return "自检没有查出问题";
    return joined(issues) ?? JSON.stringify(rawIssues, null, 2);
  },
  read_writing_rules(result) {
    const rules = list(result.rules).map((rule) => isObject(rule) ? str(rule.text) : null).filter((text): text is string => text !== null);
    return rules.length === 0 ? "还没有写作守则" : joined(rules);
  },
  // 读到的那一段原样（`SKILL.md` 去掉开头那段之后的正文，或者文件夹里那个文件的字）；长了由折叠件截住。
  read_skill(result) {
    return str(result.body);
  },
  find_style_examples(result) {
    const hits = excerptHits(result);
    return joined([retiredModeLine(result, hits.length === 0), ...hits]);
  },
};

/** 这一次调用底下写什么；`null` = 不写。 */
/**
 * 「过程」里每一步底下那一行。出门前把夹着的编号换成「…」（作者 2026-10-15：「删除一切莫名其妙出现的编号、主键等uuid系乱码」，
 * `withoutIds`）：后端「没找到」那几句会把 AI 传进去的那一格原样嵌进去，AI 传的是 ULID 时那句话就带着乱码。
 */
export function stepDescription(
  name: string,
  result: string | null,
  /** 那个编号是这条对话里还待处理的提议新铸的那一样：换成它的名字（单子 fe-pending-names，`RoundLookups.lookupPendingName`）。不给照旧「…」。 */
  pendingName?: (id: string) => string | undefined,
): string | null {
  const described = describeStep(name, result);
  if (described === null) return null;
  return pendingName === undefined ? withoutIds(described) : namingIds(described, pendingName);
}

/** 不是编号的 id 才当名字用（样书里的 `c3` 照旧；真书里的 ULID 不印）。 */
function idAsName(id: string | null): string | null {
  return id !== null && !looksLikeId(id) ? id : null;
}

function describeStep(name: string, result: string | null): string | null {
  if (result === null) return null;
  if (name.startsWith("propose_")) return null;
  // 外面的 AI 工具经 MCP 才有的那几个（MCP 第一步 1b，`toolNames.ts` 的 `MCP_ONLY_TOOL_NAMES`）：回包是这一轮的开场、写作要求那种大段文字，不是给作者看的，
  // 那一行的摘要句（`toolSummary`）已经说清做了什么。不进 `READERS`：那张表的名字要在网页那一路的工具合同上。
  if (Object.hasOwn(MCP_ONLY_TOOL_NAMES, name)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return str(result);
  }
  const reader = READERS[name];
  if (reader === undefined) {
    // 认不出的工具：缩进后的原文，不藏。
    return str(isObject(parsed) || Array.isArray(parsed) ? JSON.stringify(parsed, null, 2) : result);
  }
  if (!isObject(parsed)) return str(result);
  if (parsed.found === false) return MISSES[name]?.(parsed) ?? missedLines(parsed);
  return reader(parsed);
}
