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
 * `{概念标题}` / `{关系标签}` / `{节点标题}` 走 `lookupCardLabel`，代价都是同一条。
 *
 * `args` 是**解析之后**的东西：`ToolTrace.args`（`rounds.ts:34`）存的是原样
 * JSON 文本，调用方 `JSON.parse` 之后再递进来。解不开、或解出来不是 dict，
 * 照样走 `null` 那一支。
 */

/** 拿 `chapter_id` 到已加载的作品树里换章节名；换不到给 `null`。 */
export type LookupChapterName = (chapterId: string) => string | null;

/**
 * 拿 `beat_id` 到已加载的作品树里换节拍标题；换不到给 `null`。
 *
 * 节拍是章的下一级（`types.ts` 的 `Beat`）。`read_context_list` 的焦点在合同里是
 * **摊平的一对** `chapter_id` / `beat_id`（`NarrativePoint`，`beatId: null` 就是
 * 章级焦点），所以这一个总是和 `lookupChapterName` 一起用。
 */
export type LookupBeatTitle = (beatId: string) => string | null;

/** 拿时刻 id 到已加载的时间轴里换标题；换不到给 `null`。 */
export type LookupTimePointTitle = (timePointId: string) => string | null;

/**
 * 拿一个卡片 / 计划节点 id 到已加载的作品树里反查。查不到给 `null`。
 *
 * `kind` 是**查到的东西实际是什么**，不是调用方猜的。提议里 AI 自己报的那个
 * `target.kind` 会错，而且后端已经不再信它（波 B：卡的 `concept`/`relation` 改成
 * 由 id 反查——id 已经唯一确定了这张卡，让 AI 再报一遍只是白送一个错误来源）。
 * 这一侧跟着它走：**查得到就以查到的为准，查不到才退回 AI 报的那个词。**
 *
 * 撞名（同一个 id 既是概念又是关系）在这里不报错、也不「不敢替你选」：那是后端
 * 提议路径上的事。这里只是印一行字，为了印一行字把整句话吞掉是赔本的。
 */
export type LookupCardLabel = (
  id: string,
) => { kind: "concept" | "relation" | "plan.node"; label: string } | null;

/**
 * 四个查表都是**必填**参数，没有缺省值。
 *
 * 给缺省值（`() => null` 之类）会让「上面某一层忘了接线」这件事悄无声息：句子照样
 * 出得来，只是从此永远印 id。少一个参数编译不过，比印了半年 id 才被发现便宜。
 *
 * `lookupBeatTitle` 排在**最后**，不挨着 `lookupChapterName`——虽然那两个语义上是
 * 一对。理由是类型：四个里有三个的类型一模一样（`(id: string) => string | null`），
 * 插在中间的话，调用处顺序传反了**编译器一声不吭**，句子照样出得来，只是章名和
 * 节拍名对调。加在末尾，原来那五个参数一个都不动，没有传反的余地。
 */
export function toolSummary(
  name: string,
  args: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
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
      return echoSummary(args, "title_or_id", "读取计划节点 · ");
    case "read_material":
      return echoSummary(args, "title_or_id", "读取资料卡 · ");
    case "read_timeline":
      return readTimelineSummary(args, lookupTimePointTitle);
    case "read_card_versions":
      return readCardVersionsSummary(args);
    case "read_context_list":
      return readContextListSummary(
        args,
        lookupChapterName,
        lookupBeatTitle,
        lookupTimePointTitle,
      );
    case "propose_text_change":
      return proposeTextChangeSummary(args, lookupChapterName);
    case "propose_description_change":
      return proposeDescriptionChangeSummary(args, lookupTimePointTitle, lookupCardLabel);
    case "propose_time_point_add":
      return proposeTimePointAddSummary(args, lookupTimePointTitle);
    case "propose_time_point_move":
      return proposeTimePointMoveSummary(args, lookupTimePointTitle);
    case "propose_time_point_rename":
      return echoTimePointSummary(args, lookupTimePointTitle, "提议改时刻 · ");
    case "propose_time_point_remove":
      return echoTimePointSummary(args, lookupTimePointTitle, "提议删时刻 · ");
    case "propose_card_existence":
      return proposeCardExistenceSummary(args, lookupCardLabel);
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

/** 同上，第三份：换不到就原样显示 id，空串算换不到。 */
function beatTitle(beatId: string, lookupBeatTitle: LookupBeatTitle): string {
  const looked = lookupBeatTitle(beatId);
  return looked === null || looked === "" ? beatId : looked;
}

/**
 * 按若干时间点取一张卡的多版本。
 *
 * `at_ids` 缺省不是残缺的 args，是另一件事：不给就是「这张卡自己真的变过的那几
 * 刻」，不是「全部时刻」。空数组折进同一支，抄的是 `searchTextSummary` 的
 * `chapter_ids`——两种写法后端读回来是同一批版本，界面上说成两句话，作者会以为
 * 发生了两件事。
 *
 * 印的是**个数**，不是把时刻标题逐个列出来：一轮里 `at_ids` 常常有五六个，逐个印
 * 会把一行撑成一段（同 `PARAM_NOT_IN_SENTENCE` 那条界线）。个数本身就是定位——
 * 它说的是「这一次翻了几刻」。
 *
 * 前缀写「设定卡版本」而不是「卡版本」：分版本的只有概念卡和关系卡，界面上这两样
 * 一直合称「设定卡」（同 `proposeDescriptionChangeSummary` 的前缀）。
 */
function readCardVersionsSummary(args: Dict): string | null {
  const titleOrId = requiredString(args, "title_or_id");
  if (titleOrId === null) return null;
  const head = `读取设定卡版本 · ${titleOrId}`;

  const atIds = args["at_ids"];
  if (atIds === null || atIds === undefined) return `${head} · 变过的每一刻`;
  if (!Array.isArray(atIds)) return null;
  if (atIds.length === 0) return `${head} · 变过的每一刻`;
  return `${head} · ${atIds.length} 个时刻`;
}

/**
 * `read_context_list` 的三个可缺省槽共用的形状。**和 `placementClause` 的差别只在
 * 缺省那一支**，别把那边的照搬过来：
 *
 * - 缺省或 `null` —— 返回**空字符串**，这一节整个不出现。那边缺省是「另一件事」
 *   （挂在顶层 / 排在最前），有话可说；这边缺省是「没有这一节」——焦点就是整章、
 *   没有选中字、没有指定此刻。硬编一句「整章」是替 args 说话。
 * - 是个非空字符串 —— 出 `clause` 那一节。
 * - 在场、但不是字符串或是空串 —— 返回 `null`，整句话跟着退回工具名。同别处。
 *
 * 空串和 `null` 都是假值，所以调用处每一处都写成 `=== null` / `!== ""`，
 * 不写 `if (clause)`——那会把「这一节不出」和「说不出话」混成一件事。
 */
function optionalClause(
  args: Dict,
  key: string,
  clause: (value: string) => string,
): string | null {
  const raw = args[key];
  if (raw === null || raw === undefined) return "";
  const value = requiredString(args, key);
  if (value === null) return null;
  return clause(value);
}

/**
 * 重算本轮上下文清单(焦点, 此刻)。四个参数全是定位，四个都在句子里说话。
 *
 * 焦点在合同里是**摊平的一对** `chapter_id` / `beat_id`（`types.ts` 的
 * `NarrativePoint`）。章是必填——没有章这句话没有主语；另外三个各自可缺省，缺了
 * 那一节整个不出现，见 `optionalClause`。
 *
 * 「「{节拍标题}」这一节拍」这个措辞不是这里新发明的，抄的是 `contextList.ts` 里
 * `selectionSection` 那一处：同一件东西在两处各写一遍，迟早长歪。
 *
 * **`at` 缺省这一支和 `proposalTimePoint` 不一样，别照搬。** 那边缺省归「初始」，
 * 是因为后端那一行明写着 `at_id = None if at in (None, "origin") else at`；这个
 * 工具的后端还没写，缺省归到哪一刻这一侧**不知道**。不知道就不说：印一句
 * 「在「初始」」而后端其实按最新时刻算，那就是编一句看起来像知道的话（文件头
 * 那条）。`"origin"` 在场是另一回事——那是后端定死的记号，走 `timePointLabel`。
 */
function readContextListSummary(
  args: Dict,
  lookupChapterName: LookupChapterName,
  lookupBeatTitle: LookupBeatTitle,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  const parts = [chapterName(chapterId, lookupChapterName)];

  const beat = optionalClause(
    args,
    "beat_id",
    (id) => `「${beatTitle(id, lookupBeatTitle)}」这一节拍`,
  );
  if (beat === null) return null;
  if (beat !== "") parts.push(beat);

  // 选区和 `anchored_text` 同一套：压掉空白、截到 12 个字。选中的往往是整段。
  const selection = optionalClause(args, "selection", (text) => `「${clipAnchor(text)}」`);
  if (selection === null) return null;
  if (selection !== "") parts.push(selection);

  const at = optionalClause(
    args,
    "at",
    (id) => `在「${timePointLabel(id, lookupTimePointTitle)}」`,
  );
  if (at === null) return null;
  if (at !== "") parts.push(at);

  return `重算上下文清单 · ${parts.join(" · ")}`;
}

/**
 * 提议那两个工具的句子说的是**这一笔提在哪儿**（定位），不是**它提成什么**（内容）。
 *
 * 内容那一侧由变更清单那一格完整显示。作者一轮里会连着看见好几笔提议
 * （`Merged(T, A1, …, An)` 就是这么一回事），把新正文、把理由塞进摘要行，三笔提议
 * 就是三行长文，一行也读不下去。这条界线在 `toolSummary.test.ts` 的
 * `PARAM_NOT_IN_SENTENCE` 上写死：那四个参数**故意**不进句子。
 */
function proposeTextChangeSummary(
  args: Dict,
  lookupChapterName: LookupChapterName,
): string | null {
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  // 印锚点而不是只印章节名：只印章节名的话，同一章的三笔提议在屏幕上是三行一模
  // 一样的字。锚点是「这一笔提在哪儿」的唯一线索。
  const anchor = requiredString(args, "anchored_text");
  if (anchor === null) return null;
  return `提议改 ${chapterName(chapterId, lookupChapterName)} · 「${clipAnchor(anchor)}」`;
}

/** 锚点最多印几个字。 */
const ANCHOR_LIMIT = 12;

/**
 * 截断到 `ANCHOR_LIMIT` 个字，末尾补一个 `…`（U+2026，**一个字符**，不是三个点）。
 *
 * **按 `Array.from(s).length` 数，不按 `s.length`。** 中文在 UTF-16 里多数是一个
 * code unit，但表情和一部分生僻字是两个——按 `.length` 截会把一个字劈成两半，
 * 屏幕上出现半个乱码方块。
 *
 * 换行、制表符先压成一个空格再截：这一行是单行布局，塞进一个真换行会把整块排版
 * 撞坏。连续空白压成一个，理由同上。
 */
function clipAnchor(anchor: string): string {
  const flat = anchor.replace(/\s+/g, " ");
  const chars = Array.from(flat);
  return chars.length <= ANCHOR_LIMIT ? flat : `${chars.slice(0, ANCHOR_LIMIT).join("")}…`;
}

/**
 * 前缀（设定卡 / 计划节点）由**反查到的是什么**决定，不由 AI 报的 `kind` 决定——
 * 见 `LookupCardLabel`。反查落空才退回 AI 报的那个词；两边都说不上来就只留工具名。
 */
function proposeDescriptionChangeSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
): string | null {
  const target = args["target"];
  if (!isDict(target)) return null;
  const id = requiredString(target, "id");
  if (id === null) return null;

  // `label` 是空串按「查不到」算：空串就是留空，和 `chapterName` 同一条规矩。
  const looked = lookupCardLabel(id);
  const found = looked !== null && looked.label !== "" ? looked : null;
  const kind = found?.kind ?? claimedKind(target);
  if (kind === null) return null;
  // 查不到就**原样显示 id**，不写「未知卡片」——「未知」是一句比 id 信息量更少的
  // 话，而 id 至少还能被搜索。同 `chapterName` / `timePointTitle`。
  const label = found?.label ?? id;

  // 计划节点那一支**不说时刻**：后端 `propose_description_change` 只在卡片那一支
  // 读 `at`（`clean_target["at"]` 就写在那个 if 里），计划节点的描述不随时间分版。
  // 印一句「在「雨夜之后」」等于替它说了一件不会发生的事。
  if (kind === "plan.node") return `提议改计划节点描述 · ${label}`;

  const when = proposalTimePoint(args, lookupTimePointTitle);
  if (when === null) return null;
  return `提议改设定卡描述 · ${label} · 在「${when}」`;
}

/**
 * AI 自己报的那个词。**只在反查落空时才轮到它**，而且只够挑一个前缀：
 * `concept`/`relation` 都归「设定卡」，`plan.node` 归「计划节点」，别的一律认不得。
 */
function claimedKind(target: Dict): "concept" | "relation" | "plan.node" | null {
  if (target["type"] === "plan.node") return "plan.node";
  const kind = target["kind"];
  return kind === "concept" || kind === "relation" ? kind : null;
}

/**
 * `at` 是「改哪一刻的这张卡」。**缺省和 `"origin"` 是同一件事，都是「初始」**——
 * 规矩不是这里新发明的，抄的是后端那一行：`agent_tools.py` 的
 * `propose_description_change` 里 `at_id = None if at in (None, "origin") else at`。
 *
 * 这一点和 `read_timeline` **不一样**：那边缺省是「列出整条时间轴」，是另一句话。
 * 同一个参数名在两个工具上语义不同，别把那边的分支照搬过来。
 *
 * 在场但不是字符串、或是空串：和别处同一条规矩——说不出后半句就只显示工具名。
 */
function proposalTimePoint(args: Dict, lookupTimePointTitle: LookupTimePointTitle): string | null {
  const at = args["at"];
  if (at === null || at === undefined) return "初始";
  const timePointId = requiredString(args, "at");
  if (timePointId === null) return null;
  if (timePointId === ORIGIN_TIME_POINT_ID) return "初始";
  return timePointTitle(timePointId, lookupTimePointTitle);
}

/**
 * 结构族那五个提议工具的句子，走的还是那条同一界线：说的是**这一笔提在哪儿**
 * （定位），不是**它提成什么**（内容）。
 *
 * 这一族比 `propose_text_change` 更需要定位：作者一轮里可能连着看见「加时刻」
 * 「挪时刻」「改时刻」三笔，句子里要是只有工具名，面板上就是三行一模一样的字——
 * 那正是当初把两个 `propose_*` 从 `NO_SENTENCE_ON_PURPOSE` 上拿掉的理由。
 *
 * 新描述、理由、`exists_from` / `exists_until` 都是内容，不进这一行；它们由变更
 * 清单那一格完整显示。这条界线由 `toolSummary.test.ts` 的 `PARAM_NOT_IN_SENTENCE`
 * 钉住。
 */

/**
 * 一个时刻 id 在句子里印成什么。
 *
 * `"origin"` 印「初始」——作者在时间轴上看见的就是那两个字，界面上冒出三个英文
 * 字母只会让他去猜那是什么（同 `readTimelineSummary` / `proposalTimePoint`）。
 * 别的走查表，换不到就**原样显示 id**（同 `chapterName` / `timePointTitle`）。
 *
 * 时刻 id 可能落在 `id`、`parent_id`、`after_id` 三个槽的任何一个上，三个槽的
 * 规矩是同一条，所以只写这一份。
 */
function timePointLabel(timePointId: string, lookupTimePointTitle: LookupTimePointTitle): string {
  if (timePointId === ORIGIN_TIME_POINT_ID) return "初始";
  return timePointTitle(timePointId, lookupTimePointTitle);
}

/**
 * `parent_id` / `after_id` 这两个**可缺省**的槽共用的形状：
 *
 * - 缺省或 `null` —— 那不是残缺的 args，是另一件事（挂在顶层 / 排在最前），
 *   出 `whenAbsent` 那句话。同 `read_timeline` 的 `at`。
 * - 是个非空字符串 —— 换标题，出 `whenPresent` 那句话。
 * - 在场、但不是字符串或是空串 —— 返回 `null`，整句话跟着退回工具名。和别处
 *   同一条规矩：退回「在顶层」等于替它说了一件不会发生的事——那一笔其实是提在
 *   某个父时刻下、args 没存住。
 *
 * 两句话都非空，所以 `null` 只可能是最后那一种，不会和前两种混起来。
 */
function placementClause(
  args: Dict,
  key: string,
  lookupTimePointTitle: LookupTimePointTitle,
  whenAbsent: string,
  whenPresent: (title: string) => string,
): string | null {
  const raw = args[key];
  if (raw === null || raw === undefined) return whenAbsent;
  const timePointId = requiredString(args, key);
  if (timePointId === null) return null;
  return whenPresent(timePointLabel(timePointId, lookupTimePointTitle));
}

/**
 * 新加的那一刻还没有 id，所以定位靠的是 `title` 加上它挂在哪儿——`title` 缺了
 * 这一句就没有主语，整句退回工具名。
 */
function proposeTimePointAddSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const title = requiredString(args, "title");
  if (title === null) return null;
  const under = placementClause(args, "parent_id", lookupTimePointTitle, "在顶层", (t) => `在「${t}」下`);
  if (under === null) return null;
  const after = placementClause(args, "after_id", lookupTimePointTitle, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `提议加时刻 · ${title} · ${under} · ${after}`;
}

/**
 * 挪的是已经存在的一刻，所以主语是**旧标题**（`id` 换来的），不是 `title`——这个
 * 工具压根没有 `title` 参数。目的地那两句用「到」不用「在」：这一笔说的是往哪儿去。
 */
function proposeTimePointMoveSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const timePointId = requiredString(args, "id");
  if (timePointId === null) return null;
  const under = placementClause(args, "parent_id", lookupTimePointTitle, "到顶层", (t) => `到「${t}」下`);
  if (under === null) return null;
  const after = placementClause(args, "after_id", lookupTimePointTitle, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `提议挪时刻 · ${timePointLabel(timePointId, lookupTimePointTitle)} · ${under} · ${after}`;
}

/**
 * 改名和删除都只说**动的是哪一刻**：改成什么名字（`title` / `description`）是内容。
 *
 * 尤其是改名——印**新**名字会让面板和时间轴对不上：作者眼前的时间轴上还是旧名字
 * （提议还没落地），摘要行却已经在说新的了，他找不到那一刻在哪儿。
 */
function echoTimePointSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
  prefix: string,
): string | null {
  const timePointId = requiredString(args, "id");
  if (timePointId === null) return null;
  return `${prefix}${timePointLabel(timePointId, lookupTimePointTitle)}`;
}

/**
 * 卡片在场区间。**按 id 反查，不按 kind 分支**——这个工具是按 id 寻址的，
 * `LookupCardLabel` 那条规矩（查得到以查到的为准）在这里没有第二种情况可分。
 *
 * 区间本身（`exists_from` / `exists_until`）不进这一行：那是内容，而且是两个时刻
 * id，印出来就是一行 id。变更清单那一格会把它完整显示。
 */
function proposeCardExistenceSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  // `label` 是空串按「查不到」算，同 `proposeDescriptionChangeSummary`：空串就是留空。
  const looked = lookupCardLabel(id);
  const label = looked !== null && looked.label !== "" ? looked.label : id;
  return `提议改卡片在场区间 · ${label}`;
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
