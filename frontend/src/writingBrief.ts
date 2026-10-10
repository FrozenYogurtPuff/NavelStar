import { manuscriptParagraphRanges } from "./manuscript";
import { beatsInTextOrder, fieldValuesAt, project } from "./model";
import type { ContextEntry, ContextSection } from "./contextList";
import { fieldSummaryLine, fieldsOfCategory } from "./fieldTemplates";
import type { Beat, Chapter, Concept, Work } from "./types";

/**
 * 写作简报：开场清单里新加的四块（T5 / P5，作者 09-18 选的「一次给齐」）。
 *
 * 今天 AI 动笔前要自己调好几个工具去凑：读光标前后几段、看这一章节拍写到哪、查此刻
 * 在场的人和称呼、找一段作者自己的笔调。作者裁的是**一次给齐**，而且**仍然由他勾选**
 * ——不是强塞。这四块就是那四样：
 *
 * | 块 | 给什么 | 默认 |
 * |---|---|---|
 * | 选区邻近（~~光标前后原文~~，09-30 改名） | 光标那一段，前后各几段（**按段，不按整章**） | 勾 |
 * | 节拍进度 | 这一章每个节拍写没写、写了多少字 | 勾 |
 * | 此刻在场（~~与称谓~~，作者 10-06 删了称谓） | 此刻站得住的设定卡 | 勾 |
 * | ~~前情提要~~ | ~~前面几章的摘要~~——2026-09-23 面板上撤了，照旧送（`includeRecap` 恒为 `true`） | — |
 *
 * ~~| 文风样例 | 作者自己写过的两段 | **不勾** |~~ **2026-09-19 作者整块取消了**
 * （「文风样例 取消掉吧」）。`find_style_examples` 那个工具没动——那是 AI 自己要用时调的。
 *
 * 三块**全部默认勾上**：加起来只有几行。原来那句「文风样例默认不勾，因为它最占字数」随那一块一起作废。
 *
 * ## 为什么不写进 `buildContextList`
 *
 * 那个函数被 `contracts/context-list-golden.json` 用 `toEqual` **整份钉着**（12 条用例
 * 比的是整个返回值），而那份合同是跨层的：后端要照它把同一份清单移植过去。往里加四段
 * 就是把那 12 条一起判红，而合同这一单不许碰。
 *
 * 所以这一块单独一个构建器，交出**同样形状**的 `ContextSection[]`，由调用方按送出顺序
 * 插进去（`VariantAWrite` 的 `useContextList`）。面板和 `renderContextList` 一个字都不用改
 * ——它们本来就只认 `list.sections`。
 *
 * **代价说清**：那份黄金合同从此只钉住六段里的六段，不包括这四段。要把它们也钉进合同，
 * 得由合同的主人（CONTROL / be）扩那份 JSON——已在 L11 之后的收尾里报上去。
 */

/** 光标前后各带几段。 */
export const PASSAGE_RADIUS = 2;

/**
 * ~~「同类场面」怎么挑——离落点最近的两段已写正文。~~ **随「文风样例」那一块一起作废**
 * （2026-09-19）：那段口径是给它挑样例用的，块没了，口径也就没有了落点。
 *
 * 留一句它当初的理由，免得下次有人再想「按同类场面挑」：**书里没有「场面类型」这一格**
 * （节拍只有标题、颜色、区间），要按「同一类」挑就得现编一个相似度，而谁也说不清它为什么
 * 挑中那两段，作者也没法纠正它。
 */
export type BriefOptions = {
  /** 光标落在当前章正文的哪个 UTF-16 下标。给不出就当在开头。 */
  caret?: number;
  /** 四块一共能花多少字（不含前三块那几行短文本，见 `briefWords`）。 */
  wordBudget?: number;
};

const DEFAULT_BRIEF_BUDGET = 1200;

/** 这四块的送出顺序位置：插在哪一段**后面**。 */
export const BRIEF_ORDER: { id: BriefSectionId; after: string }[] = [
  { id: "passage", after: "selection" },
  { id: "beats", after: "plan" },
  { id: "cast", after: "setting" },
  // ~~`{ id: "recap", after: "beats" }`~~：前情提要那一格 2026-09-23 从面板上撤了，见下面 `buildWritingBrief`。
];

export type BriefSectionId = "passage" | "beats" | "cast";

const TITLES: Record<BriefSectionId, string> = {
  // ~~「光标前后原文」~~：作者 09-30「改成选区邻近」。
  passage: "选区邻近",
  beats: "节拍进度",
  // ~~「此刻在场与称谓」~~：作者 10-06「彻底删除称谓字段」，这一块只剩名单。
  cast: "此刻在场",
};

/** 每一块默认勾不勾。 */
const DEFAULT_ON: Record<BriefSectionId, boolean> = {
  passage: true,
  beats: true,
  cast: true,
};

/**
 * 四块，按 `BRIEF_ORDER` 里的 id 顺序交出去（插进哪里由调用方按 `after` 决定）。
 *
 * 当前章找不到（空包、还没建章）时~~四块~~三块都空着（「此刻在场」2026-10-01 起也空着）——空的那一段 `renderContextList` 自己会
 * 跳过，面板上也不占地方。
 */
export function buildWritingBrief(
  work: Work,
  at: { chapterId: string; beatId: string | null },
  nowId: string | null,
  options: BriefOptions = {},
): ContextSection[] {
  const chapter = work.chapters.find((item) => item.id === at.chapterId);
  const caret = options.caret ?? 0;
  const budget = options.wordBudget ?? DEFAULT_BRIEF_BUDGET;
  return [
    passageSection(chapter, caret, budget),
    beatsSection(chapter),
    /*
      **找不到当前章时「此刻在场」也空着**（CONTROL 2026-10-01：依赖「这一章」的那几段——正文 / 选区邻近 / 节拍进度 /
      本章章纲 / 此刻在场……——没有就留空）。「此刻」是从光标所在那一处读出来的（`session.tsx` 的 `nowTimeId`：没有章
      就没有落点，退回「初始」），没有章就没有「台上」可言——这时候列一份「此刻在场」，是替作者编了一场戏。
      ~~「此刻在场」不跟着章走，它只问此刻，作者还没建章的时候「书里此刻有谁」仍然成立~~——那是这一块原来的说法
      （`writingBrief.test.ts`「空包与没有章的时候」），被上面那一句推翻。设定卡照常在「关联设定与关系」那一段里。
    */
    chapter === undefined ? emptySection("cast") : castSection(work, nowId),
    /*
      ~~`recapSection()`：「前情提要 1 项 / 前情提要 · 前面几章的摘要」那一格~~——作者 2026-09-23：「上下文中『前情提要 1 项 /
      前情提要 · 前面几章的摘要』删除」。**只删面板上这一格**：那一块的正文本来就不进送出去的文字（后端按预算拼），作者也没说不要
      前情提要，所以 `forwardedProps.includeRecap` 恒为 `true`（`VariantAWrite.tsx` 接线处），后端照旧带。从前那一格的勾是作者
      关掉它的唯一入口，今天没有入口了。
    */
  ];
}

function emptySection(id: BriefSectionId, hint = "0 项"): ContextSection {
  return { id, title: TITLES[id], hint, more: 0, entries: [] };
}

function entryOf(
  id: BriefSectionId,
  key: string,
  parts: {
    title: string;
    sendTitle: string;
    badge: string;
    reason: string;
    text: string;
    included?: boolean;
    /** 光标 / 选区落在这一段（只有「选区邻近」给）。 */
    here?: boolean;
  },
): ContextEntry {
  return {
    id: `${id}:${key}`,
    section: id,
    title: parts.title,
    sendTitle: parts.sendTitle,
    badge: parts.badge,
    included: parts.included ?? DEFAULT_ON[id],
    available: true,
    pinned: false,
    note: "",
    reason: parts.reason,
    detail: { kind: "brief", briefId: id, text: parts.text, ...(parts.here === true ? { here: true } : {}) },
  };
}

/**
 * ①选区邻近（~~光标前后原文~~，作者 09-30 改名）——**按段给，不是整章**（P5 原话）。
 *
 * 一条一段，各自勾得掉：作者要是只想给前一段，勾掉别的就行。整段整段地给，而不是按
 * 字数截断——截在半句话上，模型读到的是一句没头没尾的话，那比不给更坏。
 *
 * 段的切法用 `manuscriptParagraphRanges`（正文编辑器排版那一刀，一个回车一段），和
 * 屏幕上作者数的段是同一刀。
 */
function passageSection(
  chapter: Chapter | undefined,
  caret: number,
  budget: number,
): ContextSection {
  if (!chapter) return emptySection("passage");
  const ranges = manuscriptParagraphRanges(chapter.text);
  if (ranges.length === 0) return emptySection("passage");

  const here = Math.max(
    0,
    ranges.findIndex((range) => caret >= range.from && caret < range.to),
  );
  const from = Math.max(0, here - PASSAGE_RADIUS);
  const to = Math.min(ranges.length - 1, here + PASSAGE_RADIUS);

  const entries: ContextEntry[] = [];
  let spent = 0;
  for (let index = from; index <= to; index += 1) {
    const range = ranges[index];
    const text = chapter.text.slice(range.from, range.to).trim();
    if (text === "") continue;
    const words = [...text].length;
    /*
      **光标那一段永远在**，哪怕它自己就超了预算：这一块的全部意义就是「作者正写在
      这儿」，把它挤掉之后剩下的几段反而说不清落点在哪。
    */
    const mine = index === here;
    const fits = mine || spent + words <= budget;
    if (fits) spent += words;
    entries.push(
      entryOf("passage", String(index), {
        title: `第 ${index + 1} 段${mine ? "（光标在这里）" : ""}`,
        sendTitle: `第 ${index + 1} 段${mine ? "（光标在这里）" : ""}`,
        badge: `${words} 字`,
        reason: mine ? "光标就在这一段" : "光标前后",
        text,
        included: fits && DEFAULT_ON.passage,
        here: mine,
      }),
    );
  }
  return {
    id: "passage",
    title: TITLES.passage,
    hint: `${entries.filter((entry) => entry.included).length} 段`,
    more: 0,
    entries,
  };
}

/**
 * ②节拍进度——这一章每个节拍写没写、写了多少字。
 *
 * **一拍一条**（作者 2026-09-19 原话：「这节拍进度能不能老老实实写正常一点，这是个卡片！
 * XX 节拍（多少字）不好么」）。~~原来整章打成一条，标题是「这一章 2 拍，写了 1 拍」。~~
 * 那条汇总行一起去掉了：**写没写由字数自己说话**，0 字就是没写，不再另说一句。
 *
 * 拆开之后作者能逐拍勾——他要接着写第三拍时，前两拍的字数对模型没用，勾掉就是。
 *
 * 「写了多少字」认的是 `range`：节拍命名之后还没落笔时 `range` 是 `null`（那是一种真状态，
 * 不是缺值），这时候是 0 字。
 */
function beatsSection(chapter: Chapter | undefined): ContextSection {
  if (!chapter || chapter.beats.length === 0) return emptySection("beats");
  // 按正文里的次序（作者 2026-09-27：「章节下的节拍显示顺序……永远按照正文中的顺序显示」）。~~按 `position`~~。
  const ordered = beatsInTextOrder(chapter.beats);
  return {
    id: "beats",
    title: TITLES.beats,
    hint: `${ordered.length} 拍`,
    // 抬头那个数按**当前还勾着的**算，不是这一刻造出来的死数（见 `session.tsx` 的 `hintFor`）。
    hintUnit: "拍",
    more: 0,
    entries: ordered.map((beat) => {
      const words = beatWords(chapter, beat);
      /*
        `title` 与 `sendTitle` **必须是同一句话**。屏幕上勾着的那几行标题，逐行都要能在
        送出去的那一段里找得到——「作者确认的就是送出的」有一条判据是这么钉的
        （`margin-panel.test.tsx`「送出去的清单和屏幕上那一段，一个字不差」）。两边写两句
        话，那一条当场红（拆开之前那一版就是这么写的，真红了）。
      */
      const title = `${beat.title}（${words} 字）`;
      return entryOf("beats", beat.id, {
        title,
        sendTitle: title,
        badge: `${words} 字`,
        reason: "这一章的节拍",
        // 正文不进这一条：这一块回答的是「写到哪儿了」，正文由「光标前后原文」那一块给。
        text: title,
      });
    }),
  };
}

/** 这一拍此刻有多少字。没落笔（`range` 是 `null`）就是 0。 */
function beatWords(chapter: Chapter, beat: Beat): number {
  if (beat.range === null) return 0;
  return [...chapter.text.slice(beat.range.start, beat.range.end)].length;
}


/**
 * ③此刻在场（~~与称谓~~，10-06 删了）——**此刻那一版**，不是初始那一版。
 *
 * 「在场」按时间投影算（`project` 在 `nowId` 上的 `state === "active"`），和后端草稿检查
 * （`check_draft`）判「此刻尚未登场 / 已经退场」用的是同一条规矩。拿初始那一版当在场
 * 名单，作者把此刻拨到第三卷时，送过去的还会是第一卷那批人——而屏幕上看不出来。
 *
 * ~~称谓（`addressForms`）跟着人物走：谁称呼谁作什么……~~——作者 10-06「彻底删除称谓字段」，卡上没有这一格了，这一块只说谁在场
 * （C2 起每人那一条底下多一行此刻的字段值，`castFieldLine`；没有字段的书不变）。
 *
 * 和「关联设定与关系」那一段重叠是**有意的**，两段回答的不是同一个问题：那一段是「和
 * 这一段文字相关的卡」（按相关度打分挑，可能挑中不在场的，也可能漏掉在场但不相关的），
 * 这一段是「此刻台上有谁」（按时间投影，全量）。作者勾得掉其中任意一边。
 */
function castSection(work: Work, nowId: string | null): ContextSection {
  const onStage = work.concepts.filter(
    (card) => project(work, card, nowId).state === "active",
  );
  if (onStage.length === 0) return emptySection("cast");

  /*
    **整块一条，不是一人一条**（同「节拍进度」）。一人一条试过，当场撞上两件事：

    1. 面板上会出现**两个「沈砚」**——「关联设定与关系」那一段本来就按相关度带出了同一张卡，
       两段各摆一行同名的，作者分不清该勾哪个（既有判据里按名字找那一行的，也当场全红）；
    2. 逐人勾选对一份「简报」没有意义：作者要的是「此刻台上有谁」这一整件事，不是挑着要
       其中三个人。

    所以这一块只出**一条**：名单 + 每个人此刻那一版的一句话（~~+ 称谓~~，10-06 删了）。要单独调某一张卡的
    版本，那是「关联设定与关系」那一段的事，两段各司其职。
  */
  /*
    **只出名单（~~和称谓~~），不出每个人的描述。** 描述归「关联设定与关系」那一段——它本来就把
    卡按此刻那一版发出去。

    这不是省字数，是**不架空作者的取舍**：那一段里每一张卡都勾得掉，而作者勾掉「北衙」
    的意思是「这一轮别把北衙那段话发出去」。这一块要是也带一份描述，勾掉之后那几个字
    照样从这儿出去了——既有判据「leaves out anything unticked」当场红（第一版就是这么
    写的，真红了）。

    名单本身照旧有用：模型至少知道此刻台上站着谁、他们互相怎么称呼；要那个人的细节，
    「关联设定与关系」那一段里有，作者也可以自己把那张卡勾上。
  */
  return {
    id: "cast",
    title: TITLES.cast,
    hint: `${onStage.length} 张`,
    /*
      抬头那个数按**当前还勾着的**算（见 `session.tsx` 的 `hintFor`）。

      **量词是「张」，不是「人」**（CONTROL 2026-09-19 裁决）。这一块收的是此刻站得住的
      **设定卡**，而卡不只有人物：样例书里四张就是北衙（地点）、巡夜司（势力）、青绫纸
      （物件）、沈砚（人物）——拆成一卡一条之后，管地点叫「人」在屏幕上很扎眼。

      **改的是量词，不是这一块收什么**：只收人物卡的话，AI 从此拿不到地点、势力、物件的
      在场信息，那是拿真正有用的上下文去换一个措辞。~~块名（「此刻在场与称谓」）也不动。~~ 块名 10-06 改成「此刻在场」（称谓删了）。
      「张」是卡自己的量词，类型中性——四张卡，不管它们各是什么。
    */
    hintUnit: "张",
    more: 0,
    /*
      **一人一条**（作者 2026-09-19 看了面板：「此刻在场与称谓 / 1 项 / 此刻在场 4 人
      这是什么奇葩东西」，他选的是「拆开，每人一条」）。~~原来四个人打成一条，标题是
      「此刻在场 4 人」，条目 id 写死成 `cast:now`。~~

      拆开之后每个人都勾得掉：这一轮只写沈砚和青绫的对手戏，把另外两个勾掉，送出去的
      名单就只剩这两个人——而原来那一坨要么全给要么全不给。

      标题就是卡名，内容是这张卡自己那几条称呼（`addressLines` 本来就是按卡分的）。
      id 用卡 id，不再写死 `now`：勾选状态按 id 记（`overrides`），写死的话四个人共用
      一个开关。
    */
    entries: onStage.map((card) =>
      entryOf("cast", card.id, {
        // 屏幕上那一行标题要能在送出去的那一段里原样找得到（同「节拍进度」那一条判据）。
        title: card.title,
        sendTitle: card.title,
        badge: "此刻在场",
        reason: "此刻在场",
        /*
          ~~这张卡自己那几条称呼（`addressLines`）~~：称谓 10-06 删了。只剩标题——「他此刻在场」本身就是这一条要说的事（原来没有称呼的
          那张卡本来就是这样）。

          **字段值那一行**（C2，作者 10-10：「此刻在场」按此刻显示字段值）：标题底下一行「阵营：反派；境界：金丹」，见 `castFieldLine`。
        */
        text: castFieldLine(work, card, nowId),
      }),
    ),
  };
}

/**
 * 「此刻在场」一人一条里的字段值那一行（C2）：**此刻那一刻**的值（`fieldValuesAt`，每个字段各自取最近一次，同卡片、浮窗），拼法同
 * 上下文清单卡条目那一行（`fieldSummaryLine`）。分类没有字段、或一格都没填，是空串——`renderEntry` 的 `brief` 那一支见空不印，
 * **没有字段的书送出去的字一个都不变**（`writingBrief.test.ts` 把样例书那一段原样写死了）。
 *
 * 和上面「不带描述」那一段不冲突：描述是一整段话，归「关联设定与关系」那一段按版本发；这一行是此刻的状态（阵营、境界），和「谁在台上」
 * 是一回事，而且跟着这个人那一条走——勾掉这个人，这一行也不出去。
 */
function castFieldLine(work: Work, card: Concept, nowId: string | null): string {
  const fields = fieldsOfCategory(work.cardCategories ?? [], "concept", card.type);
  if (fields.length === 0) return "";
  return fieldSummaryLine(fields, fieldValuesAt(work, card, fields, nowId));
}

// ~~`addressLines`：「他称呼 X 作「Y」」~~——称谓 10-06 删了。


/** 书里排在这一章前面、写过字的那几章，**从近到远**。 */
function earlierChapters(work: Work, chapter: Chapter): Chapter[] {
  const at = work.chapters.findIndex((item) => item.id === chapter.id);
  if (at <= 0) return [];
  return work.chapters
    .slice(0, at)
    .filter((item) => item.text.trim() !== "")
    .reverse();
}

/**
 * 这四块一共要发多少字——界面上那个预算数要把它们算进去（派工第 4 条）。
 *
 * 只数**真的会发出去**的（`included && available`），口径同 `sendableCount`。
 */
export function briefWords(sections: readonly ContextSection[]): number {
  return sections.reduce(
    (sum, section) =>
      sum +
      section.entries.reduce(
        (inner, entry) =>
          inner +
          (entry.included && entry.available && entry.detail.kind === "brief"
            ? [...entry.detail.text].length
            : 0),
        0,
      ),
    0,
  );
}
