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

type Json = Record<string, unknown>;

const MAX_CANDIDATES = 8;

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
  read_appearances(result) {
    const reason = str(result.reason);
    if (reason !== null) return reason;
    const title = str(result.title);
    return title === null ? null : `「${title}」在正文里一次都没有出现`;
  },
};

function semanticModeLine(result: Json, includeSemanticReason: boolean): string | null {
  const mode = str(result.mode);
  if (mode === "stale") return "索引过期，下面是旧索引里的结果";
  if (mode === "keyword_fallback") return "按意思找不可用，改用了关键词搜索";
  if (mode === "unavailable") return "按意思找不可用";
  return includeSemanticReason && mode === "semantic" ? str(result.reason) : null;
}

function semanticHits(result: Json): string[] {
  return list(result.hits)
    .map((hit) => {
      if (!isObject(hit)) return null;
      const chapter = str(hit.chapter_title) ?? str(hit.chapter_id) ?? "某一章";
      const excerpt = str(hit.excerpt);
      if (excerpt === null) return null;
          return `${chapter}：${excerpt}${hit.position === "changed" ? "（这一段之后改过）" : ""}`;
    })
    .filter((line): line is string => line !== null);
}

function readAliasesTerms(result: Json): string | null {
  const terms = list(result.terms)
    .map((term) => {
      if (!isObject(term) || str(term.form) === null) return null;
      const speaker = isObject(term.speaker) ? str(term.speaker.title) : null;
      const addressee = isObject(term.addressee) ? str(term.addressee.title) : null;
      const note = str(term.note);
      return `${speaker ?? "任何人"} 叫 ${addressee ?? "任何人"}：${str(term.form)}${note === null ? "" : `（${note}）`}`;
    })
    .filter((line): line is string => line !== null);
  const aliases = list(result.aliases).map(str).filter((alias): alias is string => alias !== null);
  return joined([
    str(result.title),
    str(result.message),
    aliases.length > 0 ? `别名：${aliases.join("、")}` : null,
    ...terms,
  ]);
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
  read_chapter(result) {
    const head = [str(result.chapter_id), str(result.chapter_title)].filter((part) => part !== null).join(" · ");
    const paragraphs = list(result.paragraphs).map(str);
    const total = typeof result.total === "number" ? result.total : null;
    return joined([
      head === "" ? null : head,
      ...paragraphs,
      result.truncated === true ? `……${total === null ? "" : `（全章共 ${total} 段）`}` : null,
    ]);
  },
  search_text(result) {
    const hits = list(result.hits).map((hit) =>
      isObject(hit) && str(hit.paragraph) !== null
        ? `${str(hit.chapter_title) ?? str(hit.chapter_id) ?? "某一章"}：${str(hit.paragraph)}`
        : null,
    );
    return joined([...hits, result.truncated === true ? "……还有更多命中" : null]);
  },
  read_setting_card(result) {
    const relations = list(result.relations)
      .map(titleOf)
      .filter((title): title is string => title !== null);
    return joined([
      str(result.title),
      str(result.message),
      str(result.text),
      relations.length > 0 ? `关系：${relations.join("、")}` : null,
    ]);
  },
  read_card_versions(result) {
    const versions = list(result.versions).map((version) => {
      if (!isObject(version)) return null;
      const at = titleOf(version.at) ?? "初始";
      const projection = isObject(version.projection) ? version.projection : {};
      const body = str(projection.text) ?? str(projection.state);
      return body === null ? null : `${at}：${body}`;
    });
    return joined([str(result.title), ...versions]);
  },
  read_plan_node(result) {
    const children = typeof result.children_total === "number" ? result.children_total : list(result.children).length;
    return joined([
      str(result.title),
      str(result.body),
      children > 0 ? `子节点 ${children} 个` : null,
      str(result.message),
    ]);
  },
  read_material(result) {
    const useWhen = str(result.use_when);
    return joined([str(result.title), useWhen === null ? null : `用在：${useWhen}`, str(result.body)]);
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
  semantic_search(result) {
    const hits = semanticHits(result);
    return joined([semanticModeLine(result, hits.length === 0), ...hits, result.truncated === true ? "……还有更多命中" : null]);
  },
  read_appearances(result) {
    const hits = list(result.hits).map((hit) => {
      if (!isObject(hit)) return null;
      const chapter = str(hit.chapter_title) ?? str(hit.chapter_id) ?? "某一章";
      const excerpt = str(hit.excerpt);
      if (excerpt === null) return null;
      const markers = [
        hit.status === "after_now" ? "（此刻之后）" : null,
        hit.first === true ? "最早 · " : null,
        hit.latest === true ? "最近 · " : null,
      ].filter((marker): marker is string => marker !== null).join("");
      return `${markers}${chapter}：${excerpt}`;
    }).filter((line): line is string => line !== null);
    return joined([str(result.title), ...hits]);
  },
  read_aliases_terms: readAliasesTerms,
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
  find_style_examples(result) {
    const hits = semanticHits(result);
    return joined([semanticModeLine(result, hits.length === 0), ...hits]);
  },
};

/** 这一次调用底下写什么；`null` = 不写。 */
export function stepDescription(name: string, result: string | null): string | null {
  if (result === null) return null;
  if (name.startsWith("propose_")) return null;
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
