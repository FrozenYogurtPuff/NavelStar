/**
 * `· 工具：{name}` 后面那半句 —— 逐个工具写死的句式。
 *
 * 句式表是作者定的文案，原表在 `prd.md` §3，**这里不复述也不改写**：改文案改
 * 那张表，不改这个文件里的字符串。设计上的两条边界在 `design.md` §5。
 *
 * 为什么不许有兜底文案（`design.md` §5、判据 6）：不认识的工具编一句通用话
 * （「调用了工具」之类）**比留空更糟，它看起来像知道**。留空是诚实的「我不认识
 * 这个工具」，兜底是假装认识。所以这个函数认不出来时返回 `null`，调用方拿到
 * `null` 就只显示工具名。
 *
 * 纯函数、不进组件、不依赖 React。`{章节名}` 也不在这里查——由调用方传
 * `lookupChapterName` 进来（`design.md` §4.3 记着这么做的代价：章节改名后回看
 * 历史轮次显示的是**现在**的名字）。`{时刻标题}` 同理，走 `lookupTimePointTitle`，
 * 代价是同一条。
 *
 * `args` 是**解析之后**的东西：`ToolTrace.args`（`rounds.ts:34`）存的是原样
 * JSON 文本，调用方 `JSON.parse` 之后再递进来。解不开、或解出来不是 dict，
 * 照样走 `null` 那一支。
 */

/** 拿 `chapter_id` 到已加载的作品树里换章节名；换不到给 `null`。 */
export type LookupChapterName = (chapterId: string) => string | null;

/** 拿时刻 id 到已加载的时间轴里换标题；换不到给 `null`。 */
export type LookupTimePointTitle = (timePointId: string) => string | null;

/**
 * 两个查表都是**必填**参数，没有缺省值。
 *
 * 给缺省值（`() => null` 之类）会让「上面某一层忘了接线」这件事悄无声息：句子照样
 * 出得来，只是从此永远印 id。少一个参数编译不过，比印了半年 id 才被发现便宜。
 */
export function toolSummary(
  name: string,
  args: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  if (!isDict(args)) return null;

  switch (name) {
    case "search_text":
      return searchTextSummary(args);
    case "read_chapter":
      return readChapterSummary(args, lookupChapterName);
    case "read_setting_card":
      return echoSummary(args, "title_or_id", "读取设定卡 · ");
    case "read_plan_node":
      return echoSummary(args, "id_or_keyword", "读取计划节点 · ");
    case "read_material":
      return echoSummary(args, "id_or_keyword", "读取资料卡 · ");
    case "read_timeline":
      return readTimelineSummary(args, lookupTimePointTitle);
    default:
      // 未登记的工具。**这一支永远只返回 null**——见文件头。
      return null;
  }
}

function searchTextSummary(args: Dict): string | null {
  const keyword = requiredString(args, "keyword");
  if (keyword === null) return null;

  const chapterIds = args["chapter_ids"];
  if (chapterIds === null || chapterIds === undefined) return `搜索「${keyword}」`;
  if (!Array.isArray(chapterIds)) return null;
  if (chapterIds.length === 0) return `搜索「${keyword}」`;
  return `在 ${chapterIds.length} 章里搜索「${keyword}」`;
}

/**
 * 存的是 **0 起半开** `[start, end)`（`agent.py` 里的 `read_chapter_tool`），显示是
 * **1 起闭区间**。
 *
 * 换算只在这里做一次（`design.md` §5）：两处换算迟早差一，而差一在这里不是
 * 显示瑕疵——`第 5–105 段` 和 `第 6–105 段` 说的是**两组不同的段落**，印错就是
 * 把作者读过的那一批说成另一批。
 */
function readChapterSummary(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  const name = chapterName(chapterId, lookupChapterName);

  const start = paragraphIndex(args["paragraph_start"]);
  const end = paragraphIndex(args["paragraph_end"]);
  if (start === MALFORMED || end === MALFORMED) return null;

  if (start === null) {
    // 两端都是 null：整章（后端的上限 100 段是它的事，句子里不提）
    if (end === null) return `读取 ${name}`;
    // [0, e)
    return `读取 ${name} 前 ${end} 段`;
  }
  // [s, s+100)
  if (end === null) return `读取 ${name} 第 ${start + 1} 段起`;
  // [s, e)
  return `读取 ${name} 第 ${start + 1}–${end} 段`;
}

/**
 * 换不到就**原样显示 id**（`design.md` §4.3）：不留空、不写「未知章节」——
 * 「未知」是一句比 id 信息量更少的话，而 id 至少还能被搜索。
 *
 * 空串按「换不到」处理，理由同上：空串就是留空。
 */
function chapterName(chapterId: string, lookupChapterName: LookupChapterName): string {
  const looked = lookupChapterName(chapterId);
  return looked === null || looked === "" ? chapterId : looked;
}

/**
 * 后端起点那个虚拟时刻的 id（`agent_tools.py` 里 `origin_point` 出的
 * `{"id": "origin", "title": "初始"}`）。
 *
 * **和真实时刻 id 撞不上，靠的是字母表不是运气**：真 id 是 ULID，字母表在
 * `ids.ts` —— Crockford base32，全大写，一个小写字母都没有。
 */
const ORIGIN_TIME_POINT_ID = "origin";

/**
 * `at` 缺省就是「列出整条时间轴」（`agent.py` 里 `read_timeline_tool` 的
 * `at: str | None = None`），所以没有 `at` 不是残缺的 args，是另一件事。
 *
 * 起点那一支写「初始」不写「origin」：作者在时间轴上看见的就是「初始」两个字，
 * 界面上冒出三个英文字母只会让他去猜那是什么。
 */
function readTimelineSummary(args: Dict, lookupTimePointTitle: LookupTimePointTitle): string | null {
  const at = args["at"];
  if (at === null || at === undefined) return "读取时间轴";

  // 在场、但不是字符串或是空串：和别处同一条规矩——说不出后半句就只显示工具名。
  const timePointId = requiredString(args, "at");
  if (timePointId === null) return null;

  if (timePointId === ORIGIN_TIME_POINT_ID) return "读取时刻 · 初始";
  return `读取时刻 · ${timePointTitle(timePointId, lookupTimePointTitle)}`;
}

/** 和 `chapterName` 同一条规矩、同一个理由：换不到就原样显示 id，空串算换不到。 */
function timePointTitle(timePointId: string, lookupTimePointTitle: LookupTimePointTitle): string {
  const looked = lookupTimePointTitle(timePointId);
  return looked === null || looked === "" ? timePointId : looked;
}

function echoSummary(args: Dict, key: string, prefix: string): string | null {
  const value = requiredString(args, key);
  return value === null ? null : `${prefix}${value}`;
}

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 句式里要原样填进去的那个字段。缺了、不是字符串、或是空串，一律 `null`。
 *
 * 这不是给未登记工具开的兜底口子，是同一条规矩的另一面：`读取设定卡 · ` 后面
 * 空着，和编一句话一样是在假装知道。宁可只显示工具名。
 */
function requiredString(args: Dict, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** 段号解不出来时的哨兵——和「这一端本来就是 `null`」不是一回事。 */
const MALFORMED = Symbol("malformed-paragraph-index");

function paragraphIndex(value: unknown): number | null | typeof MALFORMED {
  if (value === null || value === undefined) return null;
  // 非整数、负数都算解不出来：印一个 `第 0 段` 这种不存在的段号，比不印更糟。
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return MALFORMED;
  return value;
}
