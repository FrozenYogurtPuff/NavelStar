import type {
  Fetched,
  HistoryRestoreImpact,
  HistoryRestoreResponse,
  HistorySource,
  HistorySummary,
  HistoryVersion,
  WriteFailure,
} from "../api/writes";
import { endSentence, failedLine, failureReason, GENERIC_FAILURE_SENTENCE, isAscii } from "../failureReason";

/**
 * 历史版本面板背后的全部判断，一条 React 都不含。
 *
 * 分出来的理由是这棵树被同一个形状咬过七次（`docs/spec/guides/can-this-check-fail.md`）：
 * 「哪些排在上面」「这一条显示成什么时间」「确认框该说什么」都是能有答案对错的判断，
 * 埋在组件里就只能靠点一遍界面去验，而那种测试问的是渲染、答的是渲染。
 * 放在这里，每一条判断都能被单独喂一个输入、单独看它出什么。
 *
 * ## 措辞：防混五条（`08-25-the-agent-proposes/design.md` 第 6 节）
 *
 * 「历史版本」和设定卡 / 关系卡右栏的「版本轴」是两样东西，界面上不能被并排误读。
 * 这个文件产出的每一句话都受这五条约束，其中三条落在措辞上：
 *
 *  - **每一条用真实时钟**（`clockLabel`），版本轴用的是时间点名（「青绫抵司」）。
 *    读者靠词形就能分开，所以这里一个时间点名都不许出现——`packageTitle` 也不显示，
 *    见 `versionTitle`。
 *  - **「还原」这个动词只属于历史版本。** 版本轴那边是「选取时间节点」。
 *  - ~~不许单独用「版本」二字。要么「历史版本」，要么按份数说「这一份」。行级文案一律用「份」。~~——作者 11-12 采纳文案统一叫法
 *    （单 copy-pass B 段）：存下来的一份就叫**版本**（删除此版本 / 还原到此版本 / 此版本有修改……），「一份 / 这一份 / 存档」不再上屏。
 *    和版本轴分得开靠的是上面两条（真实时钟、「还原」只属于这里），不靠躲开这两个字。
 */

// ---------------------------------------------------------------------------
// 措辞
// ---------------------------------------------------------------------------

/** 面板与入口共用的那个词。**只有这一份**，改名字只改这里。 */
export const HISTORY_TITLE = "历史版本";

/**
 * 这一版认得的那几种 `source`。
 *
 * 回包里的 `source` 从 be 533c1ee 起放宽成 `string`（单 be-history-downgrade-safe：退回旧版本时，更新的版本建的种类照样列出来），`schema.ts` 里不再是
 * 一张枚举，`Record<HistorySource, …>` 那道「一种不少」的编译期检查跟着没了（CONTROL 11-12）。补回来分两层：
 * - 编译期：下面两张表写成 `Record<KnownSource, …>`，这里多列一种、两张表少写一句当场类型红。
 * - 和后端对：后端那张清单（`backend/history.py` 的 `HistorySource`）拼进了 `schema.ts` 里 `source` 那一句说明，`versions.test.ts` 拿那一句比这一张——
 *   后端加一种、`schema.ts` 重新生成（`api:check` 守着），这里没跟上就红。
 */
export const KNOWN_SOURCES = [
  "manual",
  "before-apply",
  "before-import",
  "before-restore",
  "before-revert",
  "session",
  "before-auto",
  "before-delete",
  "hourly",
] as const satisfies readonly HistorySource[];
export type KnownSource = (typeof KNOWN_SOURCES)[number];

/** 运行时这一格是不是这一版认得的那几种之一（回包放行任意字符串，见 `api/writes.ts` 的 `isSourceString`）。只比清单里的字，原型链上的 `toString` 之类不算。 */
export function isKnownSource(source: string): source is KnownSource {
  return (KNOWN_SOURCES as readonly string[]).includes(source);
}

/**
 * 自动存下的那几种，为什么存。
 *
 * 写成 `Record<自动的那几种, string>` 而不是 `switch`：`KNOWN_SOURCES` 里加一
 * 种，这里会红。`switch` 加 `default` 的话不会红，界面会悄悄给新来的那种显示一句
 * 兜底的话，而没有任何东西会告诉你。
 */
const AUTOMATIC_REASON: Record<Exclude<KnownSource, "manual">, string> = {
  "before-apply": "应用变更前",
  "before-import": "导入前",
  "before-restore": "还原前",
  // 撤回一条已采纳的提议之前打的那一份（D47；CONTROL 2026-09-15 定走服务端定标签的 source，不走 label）。
  "before-revert": "撤回变更前",
  session: "当天第一次改动前",
  // 删一个非空的笔记文件夹之前（2026-09-29）。屏幕上印的是后端那句标签（带着文件夹名，见 `versionTitle`），这一句只在标签空着时兜底。
  "before-delete": "删除文件夹前",
  // 全自动模式开跑之前（作者 10-21；10-28 跟着模式改名，~~自动模式开始前~~）：后端那句标签就是这一句。这一种按 source 印这一句，旧书里存着旧字的那几份屏幕上也是新名。
  "before-auto": "全自动模式开始前",
  // 写作中隔一小时自动存的那一份（单 31 ④，合同 contracts/history-timeline.json 的 `autosave`）。名字照常见软件的说法（preamble）。
  hourly: "每小时自动保存",
};

/**
 * 这一版不认识的 `source`（更新的版本建的种类，退回旧版本之后读到的：local-40 的 `hourly` 退回 local-39 那种）叫什么、签上写什么。
 * 单 be-history-downgrade-safe（CONTROL 11-12）：照样列出来，名字「自动保存」、签「自动」，不报错——后端只会自己打手动以外的那几种，
 * 不认识的一定是程序自动存的。
 *
 * 和上面 `AUTOMATIC_REASON` 那段「不写 `default`」不打架：认得的那几种照旧靠 `Record<KnownSource, …>` 穷尽（`KNOWN_SOURCES` 那一段）；
 * 这两句只接**运行时**才出现、这一版不认得的那几种。
 */
const UNKNOWN_SOURCE_TITLE = "自动保存";
const UNKNOWN_SOURCE_TAG = "自动";


/**
 * 手动那条没名字时显示什么。后端拒收空名，所以这是给历史数据兜底的。
 *
 * **全仓只有这一处，而且不导出。** 一行叫什么只走 `versionTitle` 一个函数（~~作品级和「本章历史」两张面板共用~~——
 * 「本章历史」H2b 并进了这张面板），所以这句兜底没有第二个地方可以漂。曾经导出过一次，是给章级那份自己的标题函数用
 * 的——那份已经删了。
 */
const UNNAMED = "未命名版本";

/** 名字里带着事实（删的是哪个文件夹、应用 / 撤回的是哪几条提议）的那几种：印后端那句标签，空的才退回 `AUTOMATIC_REASON`。 */
const SERVER_LABELLED = ["before-delete", "before-apply", "before-revert"] as const;

function printsServerLabel(source: HistorySource): source is (typeof SERVER_LABELLED)[number] {
  return (SERVER_LABELLED as readonly HistorySource[]).includes(source);
}

/**
 * 全书替换留下的那一份（FINDWRITE 第 5 节，作者 12-22：「历史里那一份叫「还原前」，看不出是替换留下的」）：source 同整本还原（`before-restore`），
 * 后端起的名字以这一截开头（`backend/book_replace.py` 的 `HISTORY_LABEL_PREFIX`）——「全书替换前：「北衙」→「南衙」」。带这一截的印后端那句名字、签写「替换前」；
 * 不带的照旧叫「还原前」：**已有的旧记录名字不改**（之前存的那几份后端写的是「全书替换前」四个字，没有冒号，照旧是「还原前」）。
 */
export const BOOK_REPLACE_LABEL_PREFIX = "全书替换前：";

function isBookReplace(version: { source: HistorySource; label: string }): boolean {
  return version.source === "before-restore" && version.label.startsWith(BOOK_REPLACE_LABEL_PREFIX);
}

/**
 * 一条在列表里叫什么。
 *
 * **不显示 `packageTitle`**，两个理由各自成立：
 *  - 它是存快照当时记下的作品名，包被串过之后是旧值、会骗人（交接第 1 条）。
 *    真话只在快照文件里，由 `GET /history/{id}/restore-impact` 读出来，那是确认框
 *    的事，不是列表的事。
 *  - `package_title` 是后来加的列，此前建的快照这里是空串（交接第 6 条）。空串是
 *    正常的历史数据，不是错误——不显示，也就没有「有的行有名字、有的行没有」这种
 *    看起来像坏了的列表。
 *
 * 只收 `{source, label}` 而不是整条 `HistoryVersion`：当年是为了让「本章历史」那一条（回的是 `versionId`、没有
 * `packageTitle`）不补假字段就能直接调这一个，**这是一次纯类型放宽**，运行时一个字节没动。那张抽屉 H2b 拆了，放宽
 * 留着——TXT 导入和作品包那两处也是当场写一个字面量来算标题的（下一段）。
 *
 * **翻译 `source`，不印后端存下来的 `label`**（从 `chapterVersions.ts` 搬过来的那段理由，三件事各自成立）——名字里带着事实的
 * 那三种除外（`SERVER_LABELLED`：删的是哪个文件夹、应用 / 撤回的是哪几条提议，见函数体里那一段）：
 *  1. 两边只有一种对不上：`before-apply` / `before-import` / `before-restore` / `before-revert` 后端写的和
 *     `AUTOMATIC_REASON` 一字不差；只有 `session` 分岔（作者书里那几条存的是「会话开始前」，这边「当天第一次改动前」）。
 *  2. 分岔的那一种，后端那句是错的：一天一份，不是一次会话一份。
 *  3. 翻译 `source` 修得了已经存下来的行，显示 `label` 修不了——后端哪天改对那句，同一张列表里会永远并排两句话。
 *
 * **写成泛型约束而不是 `version: {source, label}`，是必须的，别顺手改简单。** 后者
 * 会触发 TypeScript 对**新鲜对象字面量**的多余属性检查：`txtImport.ts` 和
 * `packages/transfer.test.ts` 都是当场写一个字面量传进来算标题的，一改就
 * `TS2353: Object literal may only specify known properties, and 'id' does not
 * exist in type …`。`VersionLike` 那次没出这个问题，正因为它自始至终只出现在泛型的约束位上
 * （从前是 ~~`groupVersions`~~，现在是 `historyTimeline<V extends VersionLike>`）。
 */
export function versionTitle<V extends { source: HistorySource; label: string }>(
  version: V,
): string {
  if (version.source === "manual") {
    const named = version.label.trim();
    return named === "" ? UNNAMED : named;
  }
  /*
    「删除文件夹「X」前」印**后端那句标签**，不翻译 source：别的几种自动存档一种原因一句话，这一种要说清删的是**哪个**文件夹
    （同一天删过两个，分得清哪一份是哪一个），而文件夹名只在标签里。上面「翻译 source、不印 label」的理由
    说的是措辞会漂的那几种；这一句的名字部分不是措辞，是事实，由后端 `history.before_delete_folder` 一处写。

    「应用变更前」「撤回变更前」同一个印法（CONTROL 2026-09-30，设计第 3 节「应用变更前 · <那一条提议的摘要>」）：后端按前端给的
    条目 id 去协作记录里查，拼成「应用变更前 · 第3章 正文」「……等 3 条」——动的是**哪几条**同样只在标签里。改之前存下的那些，
    后端写的就是「应用变更前」「撤回变更前」本身（和 `AUTOMATIC_REASON` 一字不差，作者三本书的索引核过），印出来和从前一样。
  */
  if (printsServerLabel(version.source)) {
    const named = version.label.trim();
    return named === "" ? AUTOMATIC_REASON[version.source] : named;
  }
  if (isBookReplace(version)) return version.label.trim();
  // `source` 是 `string`（be 533c1ee）：上面 `=== "manual"` 那一支收窄不掉它，这里再说一遍（手动的早就交回了，这一句只给类型看）。
  return isKnownSource(version.source) && version.source !== "manual" ? AUTOMATIC_REASON[version.source] : UNKNOWN_SOURCE_TITLE;
}

/** 手动的是作者存的，自动的是程序存的。筛选「手动保存」、小签上那枚别针、只有手动的能改名 / 删除，都按这一条分。 */
export function isManual(version: { source: HistorySource }): boolean {
  return version.source === "manual";
}

// ---------------------------------------------------------------------------
// 来源小签
// ---------------------------------------------------------------------------

/**
 * 每一行名字后面那枚淡色小签：这一份是怎么来的。
 *
 * 作者 2026-09-30：「用户并不关心按照「自动存下的」等等进行分类，这个字段可以写在历史记录条目上，但不应该用于第一层分类，
 * 更不应该折叠。」——分组拆了（列表只按日期分段），来源落到每一行上，就是这一张表。
 *
 * 写成 `Record<KnownSource, string>`，理由同 `AUTOMATIC_REASON`：`KNOWN_SOURCES` 里加一种，这里当场类型红（`npm run verify` 的 typecheck 那一步），
 * 而不是给新来的那种悄悄画一枚兜底的签；后端加一种、这里没跟上，`versions.test.ts` 比 `schema.ts` 那一句说明时红（见 `KNOWN_SOURCES`）。
 *
 * 用词对齐应用里别处对作者说的：协作栏提议卡上那两颗按钮是「应用」「撤回」，行名「应用变更前」「撤回变更前」也是这两个词，
 * 所以是「应用前」「撤回前」（~~「采纳前」~~：CONTROL 2026-09-30 改——作者点的那颗按钮上写的是「应用」，和行名同一个词）；
 * 「导入前」「还原前」和 `AUTOMATIC_REASON`、TXT 导入那句回执（`txtImport.ts`）一字不差；删的是笔记文件夹，行上的名字
 * 已经写明是哪个文件夹，签上只说「删除前」。
 */
/** 全书替换那一份的签（`isBookReplace`）：同行名的说法，「替换前」。 */
const BOOK_REPLACE_TAG = "替换前";

export const SOURCE_TAG: Record<KnownSource, string> = {
  manual: "手动",
  session: "自动",
  "before-apply": "应用前",
  "before-import": "导入前",
  "before-restore": "还原前",
  "before-revert": "撤回前",
  "before-delete": "删除前",
  // 模式改名（作者 10-26：只读锁定 / 允许修改 / 全自动模式）以后跟着叫（10-28，~~自动模式前~~），同行名「全自动模式开始前」。
  "before-auto": "全自动模式前",
  // 每小时自动保存（单 31 ④）：行名已经说了「自动保存」，签只说多久一次。
  hourly: "每小时",
};

/**
 * 这一行名字后面画什么签；`null` 是不画。
 *
 * **名字本身就是那个词时不画第二遍**（「导入前」「还原前」那两种自动的，还有一份碰巧起名叫「手动」的）：同一行印两遍
 * 「还原前」读起来像出了错，而签要说的那件事名字已经说了。名字里多出东西的那天（设计第 3 节「<提议摘要>」那一截），
 * 两者不再相等，签自己就回来——不用谁记得来这里改。
 */
export function sourceTag<V extends { source: HistorySource; label: string }>(
  version: V,
): string | null {
  const tag = isBookReplace(version) ? BOOK_REPLACE_TAG : isKnownSource(version.source) ? SOURCE_TAG[version.source] : UNKNOWN_SOURCE_TAG;
  return tag === versionTitle(version) ? null : tag;
}

// ---------------------------------------------------------------------------
// 真实时钟
// ---------------------------------------------------------------------------

const pad = (value: number) => String(value).padStart(2, "0");

/** 同一个自然日算「今天」，不是「24 小时以内」——作者看的是墙上的日历。 */
function daysApart(from: Date, to: Date): number {
  const startOf = (at: Date) =>
    new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  return Math.round((startOf(to) - startOf(from)) / 86_400_000);
}

/** 时间戳读不出来时显示什么。索引里的时间损坏过一次就会走到这里。 */
const UNKNOWN_CLOCK = "时间不详";

/**
 * 一条存下来的时刻，写成真实时钟：「今天 14:02」「昨天 21:14」「8月20日 09:31」。
 *
 * `now` 是参数不是 `new Date()`：一个读系统时钟的函数，测试只能跟着系统时钟写断言，
 * 而那种断言在跨过午夜的那一次运行里会自己变成另一个答案。
 *
 * 后端给的是带 `Z` 的 UTC，这里一律按**本机时区**显示——作者记得的是自己那块表。
 */
export function clockLabel(createdAt: string, now: Date): string {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return UNKNOWN_CLOCK;

  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const days = daysApart(at, now);
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;

  const date = `${at.getMonth() + 1}月${at.getDate()}日`;
  // 跨年的才写年份。同一年里写出来只是噪音，而列表最长的那一段全是同一年。
  return at.getFullYear() === now.getFullYear()
    ? `${date} ${time}`
    : `${at.getFullYear()}年${date} ${time}`;
}

/**
 * 列表行左边那一格：只写时分「01:20」。日期在这一行所在那一段的抬头上（`historyTimeline`），行里再写一遍就是每一行都在
 * 重复它头顶那一句。读不出时间的那几行归在「时间不详」那一段里，这一格只画一道横线。
 */
export function rowClock(createdAt: string): string {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return "—";
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/**
 * 详情抬头上的完整时间「2026-09-30 01:20」。列表里靠段抬头知道是哪天，详情里没有段抬头，所以年月日都写全；本机时区，
 * 理由同 `clockLabel`。
 */
export function fullClock(createdAt: string): string {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return UNKNOWN_CLOCK;
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/**
 * 一个日期段的抬头：「今天」「昨天」「9月27日 周日」，跨年的带年份。和 `clockLabel` 同一把尺——按墙上的日历算，不按
 * 隔了多少小时算；`now` 是参数，理由也同它。往前翻的那几天带星期，作者记得的常常是「周末那两天」而不是几号。
 */
export function dayHeading(createdAt: string, now: Date): string {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return UNKNOWN_CLOCK;
  const days = daysApart(at, now);
  if (days === 0) return "今天";
  if (days === 1) return "昨天";
  const date = `${at.getMonth() + 1}月${at.getDate()}日 ${WEEKDAYS[at.getDay()]}`;
  return at.getFullYear() === now.getFullYear() ? date : `${at.getFullYear()}年${date}`;
}

/** 分段用的键：本机日历上的哪一天。读不出时间的那几份共用一个键，排在最后成一段。 */
export function dayKey(createdAt: string): string {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return "unknown";
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

// ---------------------------------------------------------------------------
// 排序与分段
// ---------------------------------------------------------------------------

/**
 * 排序与分段只认这三样（再加「本章」那一档要看的摘要，见 `HistoryRow`）。
 *
 * ~~收窄到这个形状是为了「本章历史」能复用分组~~——2026-09-30（H2b）「本章历史」那具抽屉拆了，它的本事并进了这张面板
 * （「本章」筛选、只拿回这一章），`groupVersions` / `VersionGroups` 跟着删了。形状留着：测试里造一行不必补齐五格。
 */
export type VersionLike = {
  id: string;
  createdAt: string;
  source: HistorySource;
};

/**
 * 列表里的一行：存下的那一份，加它的摘要（相比紧挨在它下面那一份改了什么，后端 H1 算的）。
 *
 * `summary` 是 `null` 的只有一种：刚按「手动保存」存好、当场插进列表的那一行——`POST /history` 回的那一行没有摘要，
 * 随后那一次重读才带回来。不编一个：编一个「没有差别」就是一句假话。
 */
export type HistoryRow = HistoryVersion & { summary: HistorySummary | null };

/**
 * 时间戳读不出来的排到最后，而不是排到最前。
 *
 * `Date.parse` 给 `NaN`，拿它去比大小会让那一行的位置**取决于比较顺序**，也就是
 * 取决于排序算法怎么两两取元素——那不是一个答案，那是一个偶然。
 */
function timeKey(version: { createdAt: string }): number {
  const at = Date.parse(version.createdAt);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/**
 * 新的在前。
 *
 * 后端的 `list_versions` 已经按 `created_at DESC` 回了，这里仍然自己排一遍：用它的
 * 函数对「新的在前」有自己的承诺，靠上游的 `ORDER BY` 是把承诺寄存在别人身上，
 * 而那个 `ORDER BY` 改掉的那天，这里不会红。
 */
function newestFirst(a: VersionLike, b: VersionLike): number {
  const gap = timeKey(b) - timeKey(a);
  // 同一秒里存的两份（自动 + 手动挨着）靠 id 定序。id 带时间前缀，所以这不是
  // 随便挑一个稳定的键，它和时间同向。
  return gap !== 0 && !Number.isNaN(gap) ? gap : b.id.localeCompare(a.id);
}

/*
  ~~`groupVersions`：手动的在上、自动的在下~~——作品级那一面 2026-09-30（H2a）起不按来源分组、不折叠；最后一个用它的
  「本章历史」（`chapterVersions.ts`）H2b 拆了，它连同 `VersionGroups` 一起删。
*/

/**
 * 列表上面那一排分段按钮：「全部 ｜ 手动保存 ｜ 本章 · 第3章 青绫纸」。
 *
 * 「本章」只留这一章改过的那几份：摘要里的 `chapterIds`（后端只数正文那一类——章名、正文、故事时间、位置、顺序；章纲和
 * 节拍改了不算进去，H1 报告第 8 节）。是哪一章由调用点给（`historyTimeline` 的 `chapterId`）。
 */
export type HistoryFilter = "all" | "manual" | "chapter";

/** 这一份改没改过那一章。摘要还没回来（刚存的那一行）或者比不出来（`first` / `base-missing` / `missing`）都答不上「改过」。 */
function touchesChapter(row: { summary?: HistorySummary | null }, chapterId: string): boolean {
  const summary = row.summary ?? null;
  return summary !== null && summary.status === "ok" && summary.chapterIds.includes(chapterId);
}

function keptBy<V extends VersionLike & { summary?: HistorySummary | null }>(
  versions: readonly V[],
  filter: HistoryFilter,
  chapterId: string | null,
): V[] {
  if (filter === "manual") return versions.filter(isManual);
  if (filter === "chapter") {
    return chapterId === null ? [] : versions.filter((row) => touchesChapter(row, chapterId));
  }
  return [...versions];
}

/** 列表里的一段：一个日期抬头，底下是那一天存下的那几份，新的在前。 */
export type DaySection<V extends VersionLike = HistoryRow> = {
  /** 本机日历上的那一天（`2026-09-30`）；读不出时间的那一段是 `"unknown"`。React 的 key 也用它。 */
  key: string;
  heading: string;
  rows: V[];
};

/**
 * 列表的全部排法：**不按来源分组、不折叠**，整张按时间倒序，按本机日历上的日期切段。
 *
 * 作者 2026-09-30 拆掉的就是「你自己存的 / 自动存下的（折着）」那两组：一份自动的比手动的新，它就排在手动的上面——同一个
 * 日期段里也一样。来源只落在每一行的小签上（`sourceTag`）。
 *
 * 读不出时间的那几份排在最后（`timeKey`），自成「时间不详」一段；排序之后同一天的必然挨着，所以一趟扫下来就切得完。
 * 「当前」那一行不在这里：它不是存下来的一份，是面板自己钉在第一行的（`HistoryPanel.tsx`）。
 */
export function historyTimeline<V extends VersionLike & { summary?: HistorySummary | null }>(
  versions: readonly V[],
  now: Date,
  filter: HistoryFilter,
  chapterId: string | null = null,
): DaySection<V>[] {
  const kept = keptBy(versions, filter, chapterId).sort(newestFirst);
  const sections: DaySection<V>[] = [];
  for (const version of kept) {
    const key = dayKey(version.createdAt);
    const last = sections[sections.length - 1];
    if (last !== undefined && last.key === key) {
      last.rows.push(version);
    } else {
      sections.push({ key, heading: dayHeading(version.createdAt, now), rows: [version] });
    }
  }
  return sections;
}

// ---------------------------------------------------------------------------
// 失败怎么说
// ---------------------------------------------------------------------------

/**
 * 一次失败的「为什么」。
 *
 * 不复用 `writeQueue.ts` 的 `failureSentence`：那一句组装的是**写入**失败——它带
 * 「刚才的改动已经还原」这半句，而历史面这几次请求失败时本地什么都没回滚，那半句
 * 是假的。同一个函数说两件不同的事，比两句话更贵。
 *
 * 导出是给「只拿回这一章」（`chapterVersions.ts`）和「改了什么」（`historyChanges.ts`）用的：同一族失败——
 * 同一批路由、同样什么都没回滚。再写一份「连不上本机服务」就是两句会各自漂的话。
 */
export function reasonOf(failure: WriteFailure): string {
  // 没有 `write_busy` 这一支，而且不该加：历史版本的四条路由一条都不经过
  // `backend/plan.py` 的 `_write_package`（`history_write_guard` 也明确排除了
  // `/history` 前缀），而且就算后端回了它，`writes.ts` 的 `request()` 把 502-504
  // 一律判成 `unreachable`，这个 kind 根本走不到这里。**留一支到不了的分支，
  // 下一个人会以为它是活的**，而拿它当测试输入就是拿一个不可能的状态当验过。
  // 原因写成正常句子、带句号（单 copy-pass B 段「出错」那一行：「{操作}失败：{原因}」，原因是一句完整的话）。
  switch (failure.kind) {
    case "not_found":
      return "内容已不存在。";
    case "invalid_snapshot":
      return "版本文件无法读取，可能已损坏。";
    default:
      /*
        连不上、认不出的那几种走共用那一份（`failureReason.ts`，单 copy-pass A 段补 2：导出 / 搜索 / 导入 / 迁移 / 作品包 / 写入队列同一个函数）：
        中文 detail 原样；纯 ASCII（`invalid_request` / `invalid_package` 那几句英文、空的）说通用一句，有状态码带上码。
        ~~「服务返回了错误：{detail}」「服务返回了 {码}：{detail}」~~（A 段补 1）。
      */
      return failureReason(failure);
  }
}

// 共用那一份搬去了 `failureReason.ts`（单 copy-pass A 段补 2），这里照旧导出，原来从这里引的不用改。
export { endSentence, failedLine, GENERIC_FAILURE_SENTENCE, isAscii };

/**
 * 拿回删掉的东西 / 撤回删除 / 只拿回这一样失败时的原因（单 copy-pass A 段第 1 条：三处走同一个函数）：后端那一句原样，
 * **不叠「服务返回了错误：」**——那三处的 409（`already_modified`、`cannot_take_back`……）detail 本来就是一句给作者看的话。
 * 后端没给中文的（英文、空的）不原样摆，退到 `reasonOf` 那几句通用的。
 */
export function actionFailureReason(failure: WriteFailure): string {
  // 后端给了中文就是它（404「这条删除记录已经不在了。」也算，不换成「它已经不在了」）；别的照 `reasonOf`（英文、空的那几支已经是通用一句）。
  if (failure.kind !== "unreachable" && !isAscii(failure.detail)) return failure.detail;
  return reasonOf(failure);
}

/** 那三处的失败句：「{前缀}{后端那一句}。」前缀照各处的动作（「撤回删除失败：」「恢复失败：」）。 */
export function actionFailedLine(prefix: string, failure: WriteFailure): string {
  return failedLine(prefix, actionFailureReason(failure));
}

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

export type HistoryListView =
  | { state: "loading" }
  | { state: "unavailable"; message: string }
  /** 这一档筛选下一份都没有。「当前」那一行照样在（它不是存下来的），这一句画在它下面。 */
  | { state: "empty"; message: string }
  | { state: "ready"; sections: DaySection<HistoryRow>[] };

/**
 * 「本章」那一档一份都没有时说什么。**「一份都没存过」和「存过、但没有一份改过这一章」是两屏**（原「本章历史」
 * `chapterHistoryView` 守的那一条，搬过来了）：后者要说清存档是有的；有的份比不出改了什么（下面那一份没了、自己的文件
 * 没了、刚存还没读回摘要），那几份挑不出来，数目分开说，不吞成「没改过」。
 */
function chapterEmptyMessage(rows: readonly HistoryRow[]): string {
  if (rows.length === 0) return NO_VERSIONS;
  const unknown = rows.filter(
    (row) =>
      row.summary === null ||
      row.summary.status === "base-missing" ||
      row.summary.status === "missing",
  ).length;
  if (unknown === 0) return "没有修改过这一章的版本。";
  if (unknown === rows.length) {
    return `这 ${unknown} 个版本都无法比较修改内容，找不到修改过这一章的版本。`;
  }
  return `没有修改过这一章的版本；另有 ${unknown} 个版本无法比较修改内容。`;
}

/** 一个版本都还没保存过（「全部」「本章」两档空着时同一句）。 */
const NO_VERSIONS = "还没有保存任何版本。";

/**
 * 列表这一屏该显示什么。`null` 表示还没回来。
 *
 * `history/` 读不出来时后端整个历史面 500（交接第 7 条）。**那不是卡点**——
 * `PUT /chapters/...` 照常 200，作者照常写字，这是这一格最贵的不变量。所以这里
 * 要说的是「历史版本暂时不可用」，并且明说写字不受影响，而不是白屏、也不是一句
 * 让作者以为自己刚写的东西没了的话。
 *
 * ~~`automaticSummary`（折叠条上那句「自动存下的（N 份）」）~~——2026-09-30 自动的不再折叠，那一条连同那句话一起删了。
 */
export function historyListView(
  load: Fetched<HistoryRow[]> | null,
  now: Date,
  filter: HistoryFilter,
  chapterId: string | null = null,
): HistoryListView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    return {
      state: "unavailable",
      message: `${failedLine(`读取${HISTORY_TITLE}失败：`, reasonOf(load.failure))}不影响继续写作和保存。`,
    };
  }
  const sections = historyTimeline(load.value, now, filter, chapterId);
  if (sections.length === 0) {
    const message =
      filter === "manual"
        ? "还没有手动保存的版本。"
        : filter === "chapter"
          ? chapterEmptyMessage(load.value)
          : NO_VERSIONS;
    return { state: "empty", message };
  }
  return { state: "ready", sections };
}

/**
 * 列表底部那一行小字：存下来的会留多久。
 *
 * 数字是后端 `history.py` 的 `_cleanup` 定的（7 天内全留、之后每天最晚那一份、30 天后每周一份；手动的不清；删除文件夹前
 * 那一份 30 天内不清）。作者翻到底发现上个月只剩一周一份时，这一句就是回答。
 */
export const RETENTION_NOTE =
  "自动保存的版本：7 天内全部保留，之后每天保留一个，一个月后每周保留一个。手动保存的版本一直保留。删除文件夹前的版本保留 30 天。";

// ---------------------------------------------------------------------------
// 手动保存
// ---------------------------------------------------------------------------

/**
 * 按下「手动保存」时输入框里预先填好的名字：「手动保存 · 9月30日 01:20」。
 *
 * 作者多半不想起名，直接回车就存——所以默认名得自己站得住：说清是手动存的、什么时候存的，翻到半年后也认得出。时间取
 * **按下那一刻**的本机时钟（调用点传），不是面板打开那一刻：面板可能开了半小时。`now` 是参数，理由同 `clockLabel`。
 */
export function defaultSaveLabel(now: Date): string {
  return `手动保存 · ${now.getMonth() + 1}月${now.getDate()}日 ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 后端拒收空名（`manual history label is required`），所以按钮先拦一道。 */
export function canSave(label: string): boolean {
  return label.trim() !== "";
}

/**
 * 存完说什么。成功就一句「存好了」：新的那一份这时已经在「当前」下面、选中着，名字就在眼前，不用再念一遍。失败的那句
 * 要说为什么——输入框还开着、名字还在，作者改一改或者再按一次就是。
 */
export function saveOutcomeMessage(result: Fetched<HistoryVersion>): string {
  return result.ok ? "已保存。" : failedLine("保存失败：", reasonOf(result.failure));
}

// ---------------------------------------------------------------------------
// 还原：确认框
// ---------------------------------------------------------------------------

export type RestoreConfirmView =
  | { state: "loading" }
  /** 打开确认框的这中间，这一份被保留策略清掉了。 */
  | { state: "gone"; message: string }
  | { state: "unavailable"; message: string }
  | {
      state: "ready";
      /** **从快照里读出来的**作品名，不是列表行上那个。 */
      workTitle: string;
      clock: string;
      prompt: string;
      canRestore: boolean;
      /** 不能还原时那一句；能还原时是 `null`。 */
      warning: string | null;
    };

const UNNAMED_WORK = "未命名作品";

/**
 * 确认框该显示什么。**输入只有预检的结果**，列表行进不来——这是交接第 1 条落地的
 * 地方：确认框里「你要还原的是哪本书」只有快照文件说了算。
 *
 * 三条硬要求都在这个函数里，所以三条都测得动：
 *  - 作品名与时间来自 `impact`（交接 1）；
 *  - `integrityOk === false` 时 `canRestore` 为假（交接 4）。后端仍会在替换之前
 *    拦住（422，`work.sqlite3` 一个字节不动），所以这道闸失效不会丢数据；它防的是
 *    让作者点一个必然失败的按钮；
 *  - 404 是「刚被自动清理掉了」，不是笼统的失败（交接 5）。
 */
export function restoreConfirmView(
  load: Fetched<HistoryRestoreImpact> | null,
  now: Date,
): RestoreConfirmView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    if (load.failure.kind === "not_found") {
      return {
        state: "gone",
        message: "此版本刚被自动清理，无法还原。列表即将刷新。",
      };
    }
    return {
      state: "unavailable",
      message: `${failedLine("检查此版本失败：", reasonOf(load.failure))}没有还原，作品未改动。`,
    };
  }

  const impact = load.value;
  const clock = clockLabel(impact.createdAt, now);
  const named = impact.packageTitle.trim();
  const workTitle = named === "" ? UNNAMED_WORK : named;
  if (!impact.integrityOk) {
    return {
      state: "ready",
      workTitle,
      clock,
      prompt: `无法读取${clock}保存的版本。`,
      canRestore: false,
      warning: "版本文件可能已损坏，无法用它还原。作品未改动。",
    };
  }
  return {
    state: "ready",
    workTitle,
    clock,
    prompt: `要将《${workTitle}》整体还原为${clock}保存的版本吗？`,
    canRestore: true,
    warning: null,
  };
}

/** 确认框里那句「不会是单向门」。设计第 5.4 节的第 1 步就是为了这句话成立。 */
export const RESTORE_REASSURANCE =
  "还原前会先将当前内容保存为版本「还原前」，之后可以再还原回来。";

// ---------------------------------------------------------------------------
// 还原：结果
// ---------------------------------------------------------------------------

/**
 * 刚存下的那一份在列表里叫什么，连书名号一起：`「还原前 · 01:22」`——名字和时间都照那一行上画的写（`versionTitle` + `rowClock`），作者
 * 拿回执里这一截去列表里对得上。整本还原、只拿回这一章两句回执共用这一处（`chapterVersions.ts`），不各写一份。
 *
 * 一般是今天（刚存的），行上只写时分；面板开着跨过了午夜的那一次才会不是，那时带上日期，免得指错那一天。
 */
export function listedAs(
  row: { createdAt: string; source: HistorySource; label: string },
  now: Date,
): string {
  const at = new Date(row.createdAt);
  const clock =
    !Number.isNaN(at.getTime()) && daysApart(at, now) === 0 ? rowClock(row.createdAt) : clockLabel(row.createdAt, now);
  return `「${versionTitle(row)} · ${clock}」`;
}

/**
 * 还原之后跟作者说什么。
 *
 * 成功那句必须让作者知道**还能撤销回去、从哪儿撤**：那正是 `beforeRestoreId` 这个字段存在的意义，而作者看不见字段。
 * 2026-09-30 起面板还原之后不关，「还原前」那一份就在列表里「当前」下面——所以直接说出它在列表里叫什么：
 * 「已还原到「X」，还原前的样子存在「还原前 · 01:22」。」名字和时间都照那一行上画的写（`versionTitle` + `rowClock`），
 * 作者拿这句话去列表里对得上。
 *
 * `beforeRestore` 是还原之后重读列表时按 `beforeRestoreId` 找回来的那一行。找不回来（重读那一下失败了）就退回不点名的那
 * 一句——话照样是真的，只是不能指给他看。
 *
 * 失败的几句不变：没有还原，就没有「还原前」那一份可说。
 */
export function restoreOutcomeMessage(
  result: Fetched<HistoryRestoreResponse>,
  restored: { source: HistorySource; label: string },
  beforeRestore: { createdAt: string; source: HistorySource; label: string } | null,
  now: Date,
): string {
  if (result.ok) {
    const target = `已还原到「${versionTitle(restored)}」`;
    if (beforeRestore === null) {
      return `${target}。还原前的内容已保存为版本，可以再还原回来。`;
    }
    return `${target}。还原前的内容已保存为版本${listedAs(beforeRestore, now)}。`;
  }
  if (result.failure.kind === "not_found") {
    return "还原失败：此版本刚被自动清理。作品未改动。";
  }
  return `${failedLine("还原失败：", reasonOf(result.failure))}作品未改动。`;
}
