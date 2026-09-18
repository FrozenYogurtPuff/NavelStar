import { manuscriptParagraphRanges } from "./manuscript";
import { project } from "./model";
import type { ContextEntry, ContextSection } from "./contextList";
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
 * | 光标前后原文 | 光标那一段，前后各几段（**按段，不按整章**） | 勾 |
 * | 节拍进度 | 这一章每个节拍写没写、写了多少字 | 勾 |
 * | 此刻在场与称谓 | 此刻站得住的人物卡 + 他们互相怎么称呼 | 勾 |
 * | 文风样例 | 作者自己写过的两段 | **不勾** |
 *
 * 文风样例默认不勾，因为它最占字数（两整段正文），而前三块加起来只有几行。作者要它
 * 的时候勾一下就有——反过来（默认勾上）是每一轮都替他花掉一大块预算。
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

/** 文风样例带几段。 */
export const VOICE_SAMPLES = 2;

/**
 * 「同类场面」怎么挑——**离落点最近的两段已写正文**（CONTROL 让我定一个口径并说明）。
 *
 * 选它不是因为它最聪明，是因为它**说得清**：书里没有「场面类型」这一格（节拍只有
 * 标题、颜色、区间），要按「同一类场面」挑就得现编一个相似度，而那正是派工里点名不要
 * 的东西——谁也说不清它为什么挑中这两段，作者也没法纠正它。
 *
 * 「最近」还有一层理由：文风样例要的是作者**当下**的笔调。半年前那一章可能已经不是他
 * 现在的写法了，照着它学反而是往回带。
 *
 * 顺序：当前章里排在光标之前的已写节拍，从近到远；不够就往前一章的结尾找。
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
  { id: "voice", after: "material" },
];

export type BriefSectionId = "passage" | "beats" | "cast" | "voice";

const TITLES: Record<BriefSectionId, string> = {
  passage: "光标前后原文",
  beats: "节拍进度",
  cast: "此刻在场与称谓",
  voice: "文风样例",
};

/** 每一块默认勾不勾。 */
const DEFAULT_ON: Record<BriefSectionId, boolean> = {
  passage: true,
  beats: true,
  cast: true,
  // 两整段正文，是四块里唯一按「段」计费的一块。见文件头那张表。
  voice: false,
};

/**
 * 四块，按 `BRIEF_ORDER` 里的 id 顺序交出去（插进哪里由调用方按 `after` 决定）。
 *
 * 当前章找不到（空包、还没建章）时四块都空着——空的那一段 `renderContextList` 自己会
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
    castSection(work, nowId),
    voiceSection(work, chapter, caret, budget),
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
    detail: { kind: "brief", briefId: id, text: parts.text },
  };
}

/**
 * ①光标前后原文——**按段给，不是整章**（P5 原话）。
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
  const ordered = [...chapter.beats].sort((a, b) => a.position - b.position);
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
 * ③此刻在场与称谓——**此刻那一版**，不是初始那一版。
 *
 * 「在场」按时间投影算（`project` 在 `nowId` 上的 `state === "active"`），和后端草稿检查
 * （`check_draft`）判「此刻尚未登场 / 已经退场」用的是同一条规矩。拿初始那一版当在场
 * 名单，作者把此刻拨到第三卷时，送过去的还会是第一卷那批人——而屏幕上看不出来。
 *
 * 称谓（`addressForms`）跟着人物走：谁称呼谁作什么。这是 AI 最容易写错、而作者一眼看得
 * 出的一处（后端那套检查里 `address_mismatch` 就是它）。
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

    所以这一块只出**一条**：名单 + 每个人此刻那一版的一句话 + 称谓。要单独调某一张卡的
    版本，那是「关联设定与关系」那一段的事，两段各司其职。
  */
  /*
    **只出名单和称谓，不出每个人的描述。** 描述归「关联设定与关系」那一段——它本来就把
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
    hint: `${onStage.length} 人`,
    // 抬头那个数按**当前还勾着的**算（见 `session.tsx` 的 `hintFor`）。
    hintUnit: "人",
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
          称呼**不带卡名那一行**：卡名已经是标题了，`renderEntry` 会把标题印在前面，
          正文里再来一遍就是同一句话说两遍。没有称呼的那张卡只剩标题，那也对——
          「他此刻在场」本身就是这一条要说的事。
        */
        text: addressLines(work, card).join("\n"),
      }),
    ),
  };
}

/** 「他称呼 X 作「Y」」——只列这张卡自己作为说话人的那几条。 */
function addressLines(work: Work, card: Concept): string[] {
  const nameOf = (id: string | null): string | null => {
    if (id === null) return null;
    const found = work.concepts.find((item) => item.id === id);
    return found?.title ?? null;
  };
  return card.addressForms.flatMap((form) => {
    if (form.speakerCardId !== card.id) return [];
    const to = nameOf(form.addresseeCardId);
    if (to === null || form.form.trim() === "") return [];
    const note = form.note.trim() === "" ? "" : `（${form.note.trim()}）`;
    return [`称呼${to}作「${form.form}」${note}`];
  });
}

/**
 * ④文风样例——离落点最近的两段已写正文（口径与理由见 `BriefOptions` 上面那一段）。
 *
 * **默认不勾**：它是四块里唯一按整段计费的一块。
 *
 * 「已写」认的是节拍的 `range`，取那一段区间里的正文；当前章不够两段就往前一章的结尾
 * 找。挑不出来就空着——宁可这一块不出现，也不拿一段跟笔调无关的字充数。
 */
function voiceSection(
  work: Work,
  chapter: Chapter | undefined,
  caret: number,
  budget: number,
): ContextSection {
  if (!chapter) return emptySection("voice");

  const mine = [...chapter.beats]
    .filter((beat) => beat.range !== null && beat.range.end <= caret)
    .sort((a, b) => (b.range?.end ?? 0) - (a.range?.end ?? 0))
    .map((beat) => ({
      chapter,
      beat,
      text: chapter.text.slice(beat.range?.start ?? 0, beat.range?.end ?? 0).trim(),
    }));

  /*
    **一直往前找，直到凑够两段**（不是只看前一章）。前一章可能只写了一拍——那时候只给
    一段，等于这一块说话说了一半；而「两段」是这一块的定义（`VOICE_SAMPLES`）。
  */
  const fromEarlier = earlierChapters(work, chapter).flatMap((item) =>
    [...item.beats]
      .filter((beat) => beat.range !== null)
      .sort((a, b) => (b.range?.end ?? 0) - (a.range?.end ?? 0))
      .map((beat) => ({
        chapter: item,
        beat,
        text: item.text.slice(beat.range?.start ?? 0, beat.range?.end ?? 0).trim(),
      })),
  );

  const picked = [...mine, ...fromEarlier]
    .filter((one) => one.text !== "")
    .slice(0, VOICE_SAMPLES);
  if (picked.length === 0) return emptySection("voice");

  let spent = 0;
  const entries = picked.map((one) => {
    const words = [...one.text].length;
    const fits = spent + words <= budget;
    if (fits) spent += words;
    return entryOf("voice", `${one.chapter.id}:${one.beat.id}`, {
      title: `${one.chapter.title} · ${one.beat.title}`,
      sendTitle: `${one.chapter.title} · ${one.beat.title}`,
      badge: `${words} 字`,
      reason: "离这里最近的已写正文",
      text: one.text,
      // 默认不勾；超预算的那几段**连勾都不预勾**，理由同上。
      included: DEFAULT_ON.voice && fits,
    });
  });

  return {
    id: "voice",
    title: TITLES.voice,
    hint: `${entries.length} 段`,
    more: 0,
    entries,
  };
}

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
