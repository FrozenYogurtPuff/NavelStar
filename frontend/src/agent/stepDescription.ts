/**
 * 「过程」里每一步底下那一行描述：这一次工具调用**读到了什么**（B8-2，D61；作者 2026-09-15 第 2 条）。
 *
 * 作者：「展开本轮明细部分删除，对应读取的描述……合并到现在的过程的对应步骤中。现在过程很多读取只有一行，下面可以
 * 再开一行开始写对应的描述。」原来那块「本轮明细」印的是原样的 JSON；这里按工具挑出作者要读的那几样，写成几行字。
 * 每个工具的结果长什么样见 `research/b8-step-descriptions.md`。
 *
 * - 结果不是 JSON：原样。
 * - `found: false`：后端那一句原因（「查不到：……」「有多条同名：……」），有候选再一行候选。
 * - 认得的读工具：挑字段写几行；一个字段都挑不出来就不写（不印空壳）。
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
  return joined([str(result.message) ?? "没找到", titles.length > 0 ? `候选：${titles.join("、")}` : null]);
}

const READERS: Readonly<Record<string, (result: Json) => string | null>> = {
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
  if (parsed.found === false) return missedLines(parsed);
  return reader(parsed);
}
