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

/** 历次改动那一截（include 里带 versions 时）：一刻一行。 */
function versionLines(result: Json): string | null {
  return joined(
    list(result.versions).map((version) => {
      if (!isObject(version)) return null;
      const at = titleOf(version.at) ?? "初始";
      const projection = isObject(version.projection) ? version.projection : {};
      const body = str(projection.text) ?? str(projection.state);
      return body === null ? null : `${at}：${body}`;
    }),
  );
}

/** 出场那一截（include 里带 appearances 时）：一处一行，带最早 / 最近 / 此刻之后的记号。 */
function appearanceLines(result: Json): string | null {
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
    return joined(hits);
}

/** 别名与称谓那一截（include 里带 aliases_terms 时）。标题由调用方印。 */
function aliasesTermsBody(result: Json): string | null {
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
    /*
      **`message` 不在这里印**：合并成 `read_card` 之后它由卡面那一截（`settingCardBody`）
      印一次——两截都印就会在同一段里重复一行（真重复过，判据当场红）。合并之前
      `read_aliases_terms` 是独立工具，那时只有它印，所以那一版是对的。
    */
    aliases.length > 0 ? `别名：${aliases.join("、")}` : null,
    ...terms,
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
  /*
    ~~`search_text` / `semantic_search` 两个~~ **T7 R3 起是一个 `search_manuscript`**，
    关键词还是按意思由 `mode` 说。

    后端两种模式的返回形状不一样（关键词那一支给 `paragraph`，语义那一支另有分数和一行
    模式说明），所以这一支**两种都认**：先按语义那一套读，读不出来再按关键词那一套。
    认错了不会编——两边都挑不出字段就回 `null`，那一步只剩摘要行。
  */
  search_manuscript(result) {
    const semantic = semanticHits(result);
    if (semantic.length > 0) {
      return joined([semanticModeLine(result, false), ...semantic, moreHitsLine(result)]);
    }
    const hits = list(result.hits).map((hit) =>
      isObject(hit) && str(hit.paragraph) !== null
        ? `${str(hit.chapter_title) ?? str(hit.chapter_id) ?? "某一章"}：${str(hit.paragraph)}`
        : null,
    );
    const keyword = joined([...hits, moreHitsLine(result)]);
    // 关键词那一套也没挑出东西：可能是语义那一支一条没命中，那一行模式说明仍然要说。
    return keyword ?? semanticModeLine(result, true);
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
      versionLines(result),
      appearanceLines(result),
      aliasesTermsBody(result),
    ]);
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
    return joined([str(result.title), folder === null ? null : `在：${folder}`, str(result.body)]);
  },
  /*
    章节目录（2026-09-24）：先说一共几章，再一章一行（卷 · 章名 · 字数 · 有没有章纲），这一页之后还有的话说还有几章、下一页从第几章起
    ——作者问的正是「后面的章节还能看到、还能请求么」，这一行就是回答。参数坏了（后端回 `error`）照印它那句话。
  */
  list_chapters(result) {
    if (str(result.error) !== null) return str(result.message);
    const rows = list(result.items).map((item) => {
      if (!isObject(item)) return null;
      const title = str(item.title) ?? str(item.id);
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
    const rows = list(result.lines).map((line) => {
      if (!isObject(line)) return null;
      const title = str(line.title) ?? str(line.id);
      if (title === null) return null;
      return typeof line.plan_node_count === "number" ? `${title}（${line.plan_node_count} 个计划节点）` : title;
    });
    const total = typeof result.total === "number" ? result.total : null;
    if (total === 0) return "这本书还没有故事线";
    return joined([total === null ? null : `共 ${total} 条故事线`, ...rows]);
  },
  /*
    设定卡分类（作者 10-06）：概念卡、关系卡各一行，分类名后面跟几张卡、写了模板的标「有模板」，未分类的另说几张；那一类一个分类、
    一张未分类都没有，就说还没有分类。模板全文是说给模型听的，不印给作者。
  */
  list_card_categories(result) {
    const side = (label: string, value: unknown): string | null => {
      if (!isObject(value)) return null;
      const names = list(value.categories).map((one) => {
        if (!isObject(one)) return null;
        const name = str(one.name);
        if (name === null) return null;
        const notes = [
          typeof one.card_count === "number" ? `${one.card_count} 张` : null,
          str(one.template) === null ? null : "有模板",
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
