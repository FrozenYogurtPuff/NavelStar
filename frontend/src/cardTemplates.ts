import { CARD_KINDS, refKey, type CardKind, type CardRef } from "./cardRef";
import { manuscriptCharacterCount, manuscriptParagraphRanges } from "./manuscript";
import {
  beatsInTextOrder,
  chapterLabel,
  conceptTitle,
  relationLabel,
  noteTitle,
  timeOrder,
  UNNAMED_CHAPTER,
  UNVOLUMED_TITLE,
  volumeBuckets,
} from "./model";
import type { LivePlace } from "./liveTarget";
import { noteFolderTitle } from "./noteFolders";
import type { Session } from "./session";
import type {
  Beat,
  Chapter,
  Concept,
  ContextAddition,
  Material,
  NarrativePoint,
  Note,
  PlanNode,
  Relation,
  StoryLine,
  Tensed,
  TimeNode,
  Volume,
  Work,
  WritingRule,
} from "./types";

/**
 * 浮窗里的**卡片**：一张模板表 + 每类一个适配器（设计 `docs/float-cards-design.md` §2，作者 2026-09-29：「把浮窗中所有的这些内容都
 * 简化成卡片类型，卡片可以有一些 section 和 field，可以双向链接，这样就把 item 转化成了一个卡片模板和渲染问题」）。
 *
 * 纯 TS、不带 React。渲染器在 `variants/FloatCard.tsx`，它只认这里交出去的 `ResolvedCard`——**哪一格读自哪里只写在这张表里**，
 * 渲染器不碰 `Work`。
 *
 * ## 只有正文那一格能改（F3′）
 *
 * 每一格都有 `read`。作者 09-29 拍板（设计 §12）：浮窗以只显示为主，**只有每张卡最核心的那一格正文能改**（章正文、章纲、卷纲、节点正文、
 * 时间点说明、资料正文、守则正文；设定 / 关系卡的描述按时间变化，不改）——那几格多一个 `write`，接的是 `Session` 上**和主界面同一个**
 * 写入函数（`CardWriters`），不另造存储、不留本地副本：改一个字调一次，值下一拍从 session 读回来。只有 `longText` 和 `manuscript`
 * 两种格子收 `write`（`f.longText` / `f.manuscript` 的 `Editable`），别的类型从类型上就给不了。其余格子一直只读，画成文字。
 *
 * ## 读自哪里
 *
 * - **目录、标题、父级、链接只看 `work`**（`session.planWork`）。反向链接索引按 `work` 的身份记一份（`backlinks`），这几样要是读了
 *   草稿，草稿一变索引就是旧的——所以类型上就不给它们草稿。
 * - **格子的值**读 `CardSource` 整份：正文、节拍那一截读草稿（屏幕上的字是 `drafts[id] ?? chapter.text`，`planWork.chapters[].text`
 *   不含草稿）；设定 / 关系卡的描述带上「此刻」（`nowTimeId`，跟着正文光标走的那一个），卡自己的版本轴从那里起步。
 *
 * ## 新增一类条目
 *
 * `cardRef.ts` 的 `CARD_KINDS` 里加一个类名，这里写一份模板（`all / get / title / parent / sections / links / context`）填进三张按类名铺开的表
 * （`Entities`、`CARD_TEMPLATES`、`ERASED`——少填一张编译不过）。目录、标签页、链接、反向链接、渲染全从表里来（设计 §2.5）。
 */

// 卡是谁（类名、ref、比较）在 `cardRef.ts`，这里一并交出去：用卡片的地方只引这一个文件。
export { CARD_KINDS, isCardKind, refKey, sameRef, type CardKind, type CardRef } from "./cardRef";

export type CardSource = {
  readonly work: Work;
  /** 正文草稿，章 id → 屏幕上此刻的字（`session.drafts`）。 */
  readonly drafts: Readonly<Record<string, string>>;
  /** 此刻（`session.nowTimeId`）。 */
  readonly nowTimeId: string | null;
};

/** 一条推导出来的链接：说法（小签上印的词）+ 到哪张卡。 */
export type CardLink = { readonly rel: string; readonly to: CardRef };
/** 反过来的那一条：谁用哪个说法链到了这张卡。 */
export type Backlink = { readonly rel: string; readonly from: CardRef };

export type RefItem = { readonly label: string; readonly to: CardRef | null };

/**
 * 一类卡自己的文件夹（笔记，作者 09-29：「笔记支持文件夹……可以多层次嵌套」）。**不是卡**：目录里是一种行（能折、能摊、能往里拖，
 * 点它不开标签页），不进标签页、不进上下文。`title` 是画出来的名字（空名已经兜好底）。
 */
export type CardFolder = { readonly id: string; readonly parentId: string | null; readonly title: string };

/** 目录里挂在谁底下：一张卡（同一类的上一层、别的类的那一张），或者这一类自己的一个文件夹（`CardTemplate.folders`）。 */
export type DirectoryParent = CardRef | { readonly folder: string };

export function isFolderParent(parent: DirectoryParent): parent is { readonly folder: string } {
  return "folder" in parent;
}

/**
 * 卡上那一格正文往哪写：`Session` 上主界面在用的那几个写入函数，原样挑出来（设计 §2.1：`CardWriters` 不是新接口，适配器只是把「这一格」
 * 接到「那个函数」上）。
 */
export type CardWriters = Pick<
  Session,
  | "setDraftText"
  | "setOutlineText"
  | "updateNode"
  | "updateTimeNode"
  | "updateMaterial"
  | "updateWritingRule"
  | "updateNote"
  | "deleteNote"
>;

/** 一格正文怎么写回去：拿到 session 的写入函数、这一条、新的整段字。 */
export type FieldWrite<E> = (writers: CardWriters, entity: E, text: string) => void;
export type EnumOption = { readonly value: string; readonly label: string };

/**
 * 一格的值，按类型分（设计 §2.2）。渲染器只按 `type` 分支，值里带着它画这一格要的全部东西。
 *
 * - `excerpt` 的 `null`：节拍还没落在正文里（`range` 是 null，这是一种真实的状态）。
 * - `tensed` 带着「此刻」：卡自己的版本轴从这里起步，**不读、不改世界观页全局的 `worldTimeId`**。
 * - `time` 的 `id` 是时间点 / 文件夹的 id，渲染成一条能点开那张时间轴卡的链接；`null` 印 `empty`。
 * - `manuscript` 带着章 id 和这一章的节拍：浮窗里的正文编辑器按章认「这一章谁在写」、画节拍标签（只读）。
 */
export type FieldValue =
  | { readonly type: "title"; readonly text: string }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "longText"; readonly text: string }
  | { readonly type: "readonly"; readonly text: string }
  | { readonly type: "manuscript"; readonly chapterId: string; readonly text: string; readonly beats: readonly Beat[] }
  | { readonly type: "excerpt"; readonly text: string | null }
  | { readonly type: "tensed"; readonly card: Tensed; readonly now: string | null }
  | { readonly type: "enum"; readonly value: string; readonly options: readonly EnumOption[] }
  | { readonly type: "toggle"; readonly on: boolean; readonly onLabel: string; readonly offLabel: string }
  | { readonly type: "color"; readonly color: string }
  | { readonly type: "time"; readonly id: string | null; readonly empty: string }
  | { readonly type: "refs"; readonly items: readonly RefItem[] };

export type FieldType = FieldValue["type"];

export type FieldSpec<E> = {
  readonly key: string;
  readonly label: string;
  readonly type: FieldType;
  readonly read: (entity: E, src: CardSource) => FieldValue;
  /** 值是空的时候印什么（「还没写」）。不给就印一道淡色的「—」。 */
  readonly empty?: string;
  /** 这一格能在浮窗里改：写回 session 的哪个函数。没有 = 只读（绝大多数格子）。 */
  readonly write?: FieldWrite<E>;
};

export type SectionSpec<E> = {
  readonly key: string;
  readonly title?: string;
  readonly fields: readonly FieldSpec<E>[];
};

export type CardTemplate<E extends { readonly id: string }> = {
  readonly kind: CardKind;
  /**
   * 「章」「章纲」「卷纲」「设定卡」……卡上的类型小签、「最近打开的」那一行、链接小签的提示都印它；目录里那一组也叫它，除非另给
   * `groupLabel`。
   */
  readonly typeLabel: string;
  /**
   * 目录里这一组叫什么，不给就是 `typeLabel`。只有章给：那一组里装着卷（抬头）和章，组名再叫「章」就和里面的东西混了（作者 09-29：
   * 「章改名为正文（因为里面已经有卷和章）」）。卡上的小签照旧是「章」——一张卡就是一章。
   */
  readonly groupLabel?: string;
  /**
   * 目录里这一组排在最上面，和底下书里的那些组之间隔一条淡分割线（笔记：它不是书里哪一处的东西，是作者自己的草稿本；作者 09-29：
   * 「笔记移动到侧边栏的第一条，并且笔记和下面的内容有个简单的淡分割线」）。不给 = 书里的东西，照 `CARD_KINDS` 的先后排在线下面。
   */
  readonly topOfDirectory?: boolean;
  /** `ui.tsx` 里已有的记号名。 */
  readonly glyph: string;
  /**
   * 浮窗侧栏那一排类型筛选小签上归哪一格（「正文」「大纲」「计划」……）。小签就是按目录里各组的先后从这一格收出来的：
   * 新加一类、给一个新的词（笔记卡的「笔记」），那一排自己多一枚。
   */
  readonly family: string;
  readonly all: (work: Work) => readonly E[];
  /** 卡被删了 → `undefined` → 标签页显示占位。 */
  readonly get: (work: Work, id: string) => E | undefined;
  /** 标签名、链接小签、清单行名。空名在这里兜底，不留一段空白。 */
  readonly title: (entity: E, work: Work) => string;
  /**
   * 这张卡跟着哪一章冻结（`session.frozenChapters`：拆 / 合在路上，正文、章纲改不动）。只有章、章纲两类有；冻着时卡上能改的那一格变只读。
   */
  readonly frozenWith?: (entity: E) => string;
  /** 目录里挂在谁底下（F2 的侧栏用）：一张卡，或这一类自己的一个文件夹（`folders`，笔记）。 */
  readonly parent: (entity: E, work: Work) => DirectoryParent | null;
  /**
   * 这一类自己的文件夹（笔记）：目录里在这一组底下一层层套，卡的 `parent` 交回 `{ folder }` 就挂进去。先后照这里给的（`GET /work` 那样：
   * 先上层后下层、同一层已经按名字排好）；**同一层文件夹在前、卡在后**。没有 = 这一类没有文件夹。
   */
  readonly folders?: (work: Work) => readonly CardFolder[];
  readonly sections: readonly SectionSpec<E>[];
  /** 从现有数据推出来的「我链到谁」（设计 §2.4 那张表）。指向不存在的卡的不算。 */
  readonly links: (entity: E, work: Work) => readonly CardLink[];
  /**
   * 「在主界面打开 ↗」落在哪（设计 §4）：`session.revealCard` 照它走 `landAt` / `openOutlineAt`。**没有 = 主界面没有这一类的页面**
   * （笔记：「目前只显示在浮窗里」）——卡上不出 ↗，也不出那句「想改去完整页面」。
   */
  readonly reveal?: (entity: E, work: Work) => CardReveal;
  /**
   * 整张卡就是一段正文（笔记，同 Apple Notes）：卡上只画那一格正文——不另印抬头（标题就是正文第一行，印了第一行字就出现两遍）、不印
   * 小标题、不印「链到 / 被链到」（笔记没有推导链接，也没有谁链到它，那两段永远是「没有」）。
   */
  readonly bodyOnly?: boolean;
  /**
   * 卡上能删（笔记：「卡上可删（和其他条目一样的删除 / 撤回）」，设计 §12.1）：确认那句话 + 写回 session 的哪个函数。没有 = 卡上不删
   * （别的类删在主界面）。
   */
  readonly remove?: { readonly confirm: (entity: E) => string; readonly write: (writers: CardWriters, entity: E) => void };
  /** 目录里除了名字还按这几个词搜得到（设定 / 关系卡的别名）。 */
  readonly keywords?: (entity: E) => readonly string[];
  /** 目录里没有上一层（`parent` 是 `null`）的那几张，按什么分成几格（设定卡按类型，设计 §3）。 */
  readonly shelf?: (entity: E) => string;
  /**
   * 这张卡开在浮窗里（那个窗口当前的标签页）时，进协作上下文的哪一条：条目 id + 落在哪一段（F5，设计 §7）。条目怎么建在
   * `session.tsx` 的 `manualEntry`（同手动「＋ 添加」那几支；节拍 / 故事线 / 时间点 / 笔记是 `contextList.ts` 的 `build*Entry`），
   * 送的是这张卡「最核心的正文」的全文（作者 09-29：「发给AI的是正文」）。`null` = 不进（写作守则：启用的本来全在「写作守则」
   * 那一段，停用的是作者说「先别管」）。**必填**：新加一类要自己说进不进。
   *
   * 手动「＋ 添加」挑节拍 / 故事线 / 时间点 / 笔记时也问这里（09-30，`VariantAWrite.tsx` 的 `AddPicker`）：手动加的和浮窗开着的是同一个
   * 条目 id、落在同一段，清单上才并得成一行。
   */
  readonly context: (entity: E) => ContextAddition | null;
};

/**
 * 在主界面哪一处打开。大多数是一个 `LivePlace`（live 的跳转也是它，`session.tsx` 的 `landAt`）；章纲、卷纲走「大纲」那一格的
 * `openOutlineAt`——它会滚到那一行、把光标放进那一格，`landAt` 落到「大纲」只切过去不选中。
 */
export type CardReveal =
  | { readonly to: "place"; readonly place: LivePlace }
  | { readonly to: "outline"; readonly scope: "chapter" | "volume"; readonly id: string };

/* ———————————————————————————— 小工具 ———————————————————————————— */

/** 按 section → field 那张表写模板用：每个构造器保证 spec 上的 `type` 和它读出来的值是同一种。 */
const f = {
  title: <E>(key: string, label: string, read: (e: E, src: CardSource) => string, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "title",
    read: (e, src) => ({ type: "title", text: read(e, src) }),
    ...more,
  }),
  text: <E>(key: string, label: string, read: (e: E, src: CardSource) => string, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "text",
    read: (e, src) => ({ type: "text", text: read(e, src) }),
    ...more,
  }),
  longText: <E>(key: string, label: string, read: (e: E, src: CardSource) => string, more?: Editable<E>): FieldSpec<E> => ({
    key,
    label,
    type: "longText",
    read: (e, src) => ({ type: "longText", text: read(e, src) }),
    ...more,
  }),
  readonly: <E>(key: string, label: string, read: (e: E, src: CardSource) => string, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "readonly",
    read: (e, src) => ({ type: "readonly", text: read(e, src) }),
    ...more,
  }),
  manuscript: <E>(
    key: string,
    label: string,
    read: (e: E, src: CardSource) => { chapterId: string; text: string; beats: readonly Beat[] },
    more?: Editable<E>,
  ): FieldSpec<E> => ({
    key,
    label,
    type: "manuscript",
    read: (e, src) => ({ type: "manuscript", ...read(e, src) }),
    ...more,
  }),
  excerpt: <E>(key: string, label: string, read: (e: E, src: CardSource) => string | null, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "excerpt",
    read: (e, src) => ({ type: "excerpt", text: read(e, src) }),
    ...more,
  }),
  tensed: <E>(key: string, label: string, read: (e: E) => Tensed, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "tensed",
    read: (e, src) => ({ type: "tensed", card: read(e), now: src.nowTimeId }),
    ...more,
  }),
  enum: <E>(
    key: string,
    label: string,
    options: readonly EnumOption[],
    read: (e: E) => string,
    more?: Extra,
  ): FieldSpec<E> => ({
    key,
    label,
    type: "enum",
    read: (e) => ({ type: "enum", value: read(e), options }),
    ...more,
  }),
  toggle: <E>(
    key: string,
    label: string,
    words: { onLabel: string; offLabel: string },
    read: (e: E) => boolean,
    more?: Extra,
  ): FieldSpec<E> => ({
    key,
    label,
    type: "toggle",
    read: (e) => ({ type: "toggle", on: read(e), ...words }),
    ...more,
  }),
  color: <E>(key: string, label: string, read: (e: E) => string, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "color",
    read: (e) => ({ type: "color", color: read(e) }),
    ...more,
  }),
  time: <E>(key: string, label: string, empty: string, read: (e: E) => string | null, more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "time",
    read: (e) => ({ type: "time", id: read(e), empty }),
    ...more,
  }),
  refs: <E>(key: string, label: string, read: (e: E, src: CardSource) => readonly RefItem[], more?: Extra): FieldSpec<E> => ({
    key,
    label,
    type: "refs",
    read: (e, src) => ({ type: "refs", items: read(e, src) }),
    ...more,
  }),
};

/**
 * ~~逐格一句「在哪改」~~——作者 09-29（设计 §12）：浮窗以只显示为主，只读的那些格子**整张卡说一句**「去完整页面改」+「在主界面打开 ↗」
 * （F2 挂上那颗按钮时一起做），不逐格印。
 */
type Extra = { readonly empty?: string };

/** 能改的那两种格子（`longText`、`manuscript`）多收一个 `write`。 */
type Editable<E> = Extra & { readonly write?: FieldWrite<E> };

const ref = (kind: CardKind, id: string): CardRef => ({ kind, id });

/** 同一个说法、同一张卡只留一条（计划节点的几处对应正文落在同一章，「链到」里那一章只出一次）。 */
function dedupe(links: readonly CardLink[]): CardLink[] {
  const seen = new Set<string>();
  const out: CardLink[] = [];
  for (const link of links) {
    const key = `${link.rel}\u0000${refKey(link.to)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

/**
 * 「这个 id 在不在书里」按 work 记一份集合。推导链接每一条都要问一次，反向索引又要对全书每张卡推一遍；作者在主界面打字时
 * `planWork` 每一拍都换一份（节拍范围跟着挪），开着卡的浮窗就重建一次——线性扫的话大书上一拍就是几十万次比较。
 */
type Present = {
  readonly chapters: ReadonlyMap<string, Chapter>;
  readonly volumes: ReadonlySet<string>;
  readonly lines: ReadonlySet<string>;
  readonly nodes: ReadonlySet<string>;
  readonly timeNodes: ReadonlySet<string>;
  readonly concepts: ReadonlySet<string>;
};

const presentByWork = new WeakMap<Work, Present>();

function present(work: Work): Present {
  const cached = presentByWork.get(work);
  if (cached !== undefined) return cached;
  const ids = (list: readonly { id: string }[]) => new Set(list.map((one) => one.id));
  const made: Present = {
    chapters: new Map(work.chapters.map((chapter) => [chapter.id, chapter])),
    volumes: ids(work.volumes),
    lines: ids(work.lines),
    nodes: ids(work.nodes),
    timeNodes: ids(work.timeNodes),
    concepts: ids(work.concepts),
  };
  presentByWork.set(work, made);
  return made;
}

const hasTimeNode = (work: Work, id: string | null): id is string => id !== null && present(work).timeNodes.has(id);

const hasConcept = (work: Work, id: string | null): id is string => id !== null && present(work).concepts.has(id);

const hasVolume = (work: Work, id: string | null): id is string => id !== null && present(work).volumes.has(id);

/** 章正文此刻在屏幕上的字：草稿优先（`session.tsx` 的 `drafts[id] ?? chapter.text`）。 */
function screenText(chapter: Chapter, src: CardSource): string {
  return src.drafts[chapter.id] ?? chapter.text;
}

function countChars(text: string): number {
  return manuscriptCharacterCount(text, 0, text.length);
}

/** 对应正文的一端落在哪张卡：有节拍就是那一拍，没有就是那一章。那一拍 / 那一章已经不在了 → `null`。 */
function pointCard(work: Work, point: NarrativePoint): CardRef | null {
  const chapter = present(work).chapters.get(point.chapterId);
  if (chapter === undefined) return null;
  if (point.beatId === null) return ref("chapter", chapter.id);
  return chapter.beats.some((beat) => beat.id === point.beatId) ? ref("beat", point.beatId) : null;
}

/** 设定卡、关系卡共有的那几条：登场 / 退场 / 描述有更新（`snapshots` 的键）。 */
function tensedLinks(card: Tensed, work: Work): CardLink[] {
  const links: CardLink[] = [];
  if (hasTimeNode(work, card.existsFrom)) links.push({ rel: "登场", to: ref("timeNode", card.existsFrom) });
  if (hasTimeNode(work, card.existsUntil)) links.push({ rel: "退场", to: ref("timeNode", card.existsUntil) });
  for (const id of snapshotMoments(card, work)) links.push({ rel: "描述有更新", to: ref("timeNode", id) });
  return links;
}

/** 有快照的那几个时刻，按故事先后。指着已删时间点的快照读不到（`versionAt` 同样跳过它），这里也不算。 */
function snapshotMoments(card: Tensed, work: Work): string[] {
  const { rankOf } = timeOrder(work);
  return Object.keys(card.snapshots)
    .filter((id) => rankOf.has(id))
    .sort((a, b) => rankOf.get(a)! - rankOf.get(b)!);
}

/** 在场区间那两格（设定卡、关系卡同一份）。改它要过「收窄登场区间」那道门，v1 不在卡上开（设计 §2.3）。 */
function existenceFields<E extends Tensed>(): FieldSpec<E>[] {
  return [
    f.time<E>("existsFrom", "登场", "一开始就在", (card) => card.existsFrom),
    f.time<E>("existsUntil", "退场", "一直在", (card) => card.existsUntil),
  ];
}

/* ———————————————————————————— 十二类 ———————————————————————————— */

function chaptersInOrder(work: Work): Chapter[] {
  return volumeBuckets(work).flatMap((bucket) => bucket.chapters);
}

function volumeTitleOf(work: Work, chapter: Chapter): string {
  const volume = work.volumes.find((one) => one.id === chapter.volumeId);
  if (volume === undefined) return UNVOLUMED_TITLE;
  return volume.title === "" ? "未命名卷" : volume.title;
}

/** 「第 3 章」：号是它在全书里排第几（`chapterHeading` 那一套），不是卷内。 */
function chapterNumberOf(work: Work, chapter: Chapter): string {
  const label = chapterLabel(work, chapter.id);
  const match = /^第(\d+)章/.exec(label);
  return match === null ? "" : `第 ${match[1]} 章`;
}

const chapterTemplate: CardTemplate<Chapter> = {
  kind: "chapter",
  typeLabel: "章",
  groupLabel: "正文",
  glyph: "write",
  family: "正文",
  reveal: (chapter) => ({ to: "place", place: { page: "write", chapterId: chapter.id, beatId: null } }),
  all: chaptersInOrder,
  get: (work, id) => work.chapters.find((chapter) => chapter.id === id),
  title: (chapter, work) => chapterLabel(work, chapter.id),
  frozenWith: (chapter) => chapter.id,
  parent: (chapter, work) => (hasVolume(work, chapter.volumeId) ? ref("volume", chapter.volumeId) : null),
  sections: [
    {
      key: "head",
      fields: [
        f.title<Chapter>("title", "章名", (chapter) => chapter.title, { empty: UNNAMED_CHAPTER }),
        f.readonly<Chapter>("where", "位置", (chapter, { work }) =>
          [volumeTitleOf(work, chapter), chapterNumberOf(work, chapter)].filter((part) => part !== "").join(" · "),
        ),
        f.readonly<Chapter>("count", "字数", (chapter, src) => `${countChars(screenText(chapter, src))} 字`),
        f.time<Chapter>("time", "故事时间", "没有指定", (chapter) => chapter.timePointId),
      ],
    },
    {
      key: "body",
      title: "正文",
      fields: [
        f.manuscript<Chapter>(
          "text",
          "正文",
          (chapter, src) => ({ chapterId: chapter.id, text: screenText(chapter, src), beats: chapter.beats }),
          { empty: "这一章还没有正文。", write: (writers, chapter, text) => writers.setDraftText(chapter.id, text) },
        ),
      ],
    },
  ],
  links: (chapter, work) => {
    const links: CardLink[] = [];
    if (hasVolume(work, chapter.volumeId)) links.push({ rel: "在卷", to: ref("volume", chapter.volumeId) });
    links.push({ rel: "章纲", to: ref("chapterOutline", chapter.id) });
    for (const beat of beatsInTextOrder(chapter.beats)) links.push({ rel: "节拍", to: ref("beat", beat.id) });
    if (hasTimeNode(work, chapter.timePointId)) links.push({ rel: "故事时间", to: ref("timeNode", chapter.timePointId) });
    return links;
  },
  // 整章正文，草稿优先（同手动「＋ 添加正文」那一条；前面几章自动只带结尾几段，浮窗开着就换成全文）。
  context: (chapter) => ({ id: `text:${chapter.id}`, section: "text" }),
};

const chapterOutlineTemplate: CardTemplate<Chapter> = {
  kind: "chapterOutline",
  typeLabel: "章纲",
  glyph: "outline",
  family: "大纲",
  reveal: (chapter) => ({ to: "outline", scope: "chapter", id: chapter.id }),
  all: chaptersInOrder,
  get: chapterTemplate.get,
  title: (chapter, work) => chapterLabel(work, chapter.id),
  frozenWith: (chapter) => chapter.id,
  // 大纲那一组：卷纲 → 章纲。
  parent: chapterTemplate.parent,
  sections: [
    {
      key: "body",
      fields: [
        f.longText<Chapter>("outline", "章纲", (chapter) => chapter.outline, {
          empty: "还没写章纲。",
          write: (writers, chapter, text) => writers.setOutlineText("chapter", chapter.id, text),
        }),
      ],
    },
  ],
  links: () => [],
  context: (chapter) => ({ id: `plan:outline:chapter:${chapter.id}`, section: "plan" }),
};

const volumeTemplate: CardTemplate<Volume> = {
  kind: "volume",
  // ~~「卷」~~：作者 09-29「最外层的卷改名为卷纲」——目录「正文」那一组里已经有卷（抬头），这一组给的是卷纲（卷名只读、卷纲能改）。
  // 小签跟着叫「卷纲」，同章纲那张卡叫「章纲」；上下文里这一条本来就叫「卷纲 · 卷名」。
  typeLabel: "卷纲",
  glyph: "outline",
  family: "大纲",
  reveal: (volume) => ({ to: "outline", scope: "volume", id: volume.id }),
  all: (work) => [...work.volumes].sort((a, b) => a.position - b.position),
  get: (work, id) => work.volumes.find((volume) => volume.id === id),
  title: (volume) => (volume.title === "" ? "未命名卷" : volume.title),
  parent: () => null,
  sections: [
    {
      key: "body",
      fields: [
        f.title<Volume>("title", "卷名", (volume) => volume.title, { empty: "未命名卷" }),
        f.longText<Volume>("outline", "卷纲", (volume) => volume.outline, {
          empty: "还没写卷纲。",
          write: (writers, volume, text) => writers.setOutlineText("volume", volume.id, text),
        }),
      ],
    },
  ],
  links: () => [],
  context: (volume) => ({ id: `plan:outline:volume:${volume.id}`, section: "plan" }),
};

/** 节拍自己没有正文，它的「内容」是所在章正文 `range` 那一截——所以这一类的实体连着它的章。 */
type BeatCard = { readonly id: string; readonly beat: Beat; readonly chapter: Chapter };

function beatExcerpt(card: BeatCard, src: CardSource): string | null {
  const range = card.beat.range;
  if (range === null) return null;
  return screenText(card.chapter, src).slice(range.start, range.end);
}

const beatTemplate: CardTemplate<BeatCard> = {
  kind: "beat",
  typeLabel: "节拍",
  glyph: "beat",
  family: "正文",
  reveal: ({ beat, chapter }) => ({ to: "place", place: { page: "write", chapterId: chapter.id, beatId: beat.id } }),
  all: (work) =>
    chaptersInOrder(work).flatMap((chapter) =>
      beatsInTextOrder(chapter.beats).map((beat) => ({ id: beat.id, beat, chapter })),
    ),
  get: (work, id) => {
    for (const chapter of work.chapters) {
      const beat = chapter.beats.find((one) => one.id === id);
      if (beat !== undefined) return { id, beat, chapter };
    }
    return undefined;
  },
  title: ({ beat }) => (beat.title === "" ? "未命名节拍" : beat.title),
  parent: ({ chapter }) => ref("chapter", chapter.id),
  sections: [
    {
      key: "head",
      fields: [
        f.title<BeatCard>("title", "节拍名", ({ beat }) => beat.title, { empty: "未命名节拍" }),
        f.readonly<BeatCard>("chapter", "所在章", ({ chapter }, { work }) => chapterLabel(work, chapter.id)),
        f.color<BeatCard>("color", "颜色", ({ beat }) => beat.color),
        f.readonly<BeatCard>("size", "篇幅", (card, src) => {
          const excerpt = beatExcerpt(card, src);
          if (excerpt === null) return "还没落在正文里";
          return `${manuscriptParagraphRanges(excerpt).length} 段 · ${countChars(excerpt)} 字`;
        }),
      ],
    },
    {
      key: "body",
      title: "这一拍的正文",
      fields: [
        f.excerpt<BeatCard>("excerpt", "这一拍的正文", beatExcerpt, { empty: "这一拍还没落在正文里。" }),
      ],
    },
  ],
  links: ({ chapter }) => [{ rel: "在章", to: ref("chapter", chapter.id) }],
  // 这一拍那一截正文（草稿优先）。一拍要章、拍两个 id 才指得准。
  context: ({ beat, chapter }) => ({ id: `beat:${chapter.id}:${beat.id}`, section: "text" }),
};

const lineTemplate: CardTemplate<StoryLine> = {
  kind: "line",
  typeLabel: "故事线",
  glyph: "storyline",
  family: "计划",
  reveal: (line) => ({ to: "place", place: { page: "plan", planPane: "tree", lineId: line.id, nodeId: null } }),
  all: (work) => [...work.lines].sort((a, b) => a.position - b.position),
  get: (work, id) => work.lines.find((line) => line.id === id),
  title: (line) => (line.title === "" ? "未命名故事线" : line.title),
  parent: () => null,
  sections: [
    {
      key: "head",
      fields: [
        f.title<StoryLine>("title", "线名", (line) => line.title, { empty: "未命名故事线" }),
        f.color<StoryLine>("color", "颜色", (line) => line.color),
        f.readonly<StoryLine>("count", "节点", (line, { work }) =>
          `${work.nodes.filter((node) => node.lineId === line.id).length} 个`,
        ),
      ],
    },
  ],
  links: () => [],
  // 计划线没有正文：送线名 + 各节点的标题。
  context: (line) => ({ id: `line:${line.id}`, section: "plan" }),
};

const planNodeTemplate: CardTemplate<PlanNode> = {
  kind: "planNode",
  typeLabel: "计划节点",
  glyph: "plan",
  family: "计划",
  reveal: (node) => ({ to: "place", place: { page: "plan", planPane: "tree", lineId: node.lineId, nodeId: node.id } }),
  all: (work) => work.nodes,
  get: (work, id) => work.nodes.find((node) => node.id === id),
  title: (node) => (node.title === "" ? "未命名节点" : node.title),
  parent: (node, work) =>
    node.parentId !== null && present(work).nodes.has(node.parentId)
      ? ref("planNode", node.parentId)
      : present(work).lines.has(node.lineId)
        ? ref("line", node.lineId)
        : null,
  sections: [
    {
      key: "head",
      fields: [
        f.title<PlanNode>("title", "标题", (node) => node.title, { empty: "未命名节点" }),
        f.time<PlanNode>("time", "时间", "没有指定", (node) => node.timePointId),
      ],
    },
    {
      key: "body",
      fields: [
        f.longText<PlanNode>("body", "正文", (node) => node.body, {
          empty: "还没写。",
          write: (writers, node, text) => writers.updateNode(node.id, { body: text }),
        }),
      ],
    },
    {
      key: "refs",
      fields: [
        f.refs<PlanNode>(
          "textRefs",
          "对应正文",
          (node, { work }) =>
            [...node.textRefs]
              .sort((a, b) => a.position - b.position)
              .map((one) => ({ label: spanText(work, one.from, one.to), to: pointCard(work, one.from) })),
          { empty: "还没有对应正文" },
        ),
      ],
    },
  ],
  links: (node, work) => {
    const links: CardLink[] = [];
    if (present(work).lines.has(node.lineId)) links.push({ rel: "在线", to: ref("line", node.lineId) });
    if (node.parentId !== null && present(work).nodes.has(node.parentId)) {
      links.push({ rel: "上一层", to: ref("planNode", node.parentId) });
    }
    const refs = [...node.textRefs].sort((a, b) => a.position - b.position);
    for (const one of refs) {
      for (const point of [one.from, one.to]) {
        const to = pointCard(work, point);
        if (to !== null) links.push({ rel: "对应正文", to });
      }
    }
    for (const id of [node.timePointId, ...refs.map((one) => one.timePointId)]) {
      if (hasTimeNode(work, id)) links.push({ rel: "时间", to: ref("timeNode", id) });
    }
    return dedupe(links);
  },
  context: (node) => ({ id: `plan:${node.id}`, section: "plan" }),
};

/** 「第3章 青绫纸 · 未拆的信」/「第3章 青绫纸 – 第4章 南市」。同 `spanLabel`，只是那一拍 / 那一章不在了也不抛。 */
function spanText(work: Work, from: NarrativePoint, to: NarrativePoint): string {
  const one = (point: NarrativePoint) => {
    const heading = chapterLabel(work, point.chapterId);
    if (point.beatId === null) return heading;
    const beat = work.chapters.find((chapter) => chapter.id === point.chapterId)?.beats.find((b) => b.id === point.beatId);
    return beat === undefined ? heading : `${heading} · ${beat.title === "" ? "未命名节拍" : beat.title}`;
  };
  const same = from.chapterId === to.chapterId && from.beatId === to.beatId;
  return same ? one(from) : `${one(from)} – ${one(to)}`;
}

const timeNodeTemplate: CardTemplate<TimeNode> = {
  kind: "timeNode",
  typeLabel: "时间轴",
  glyph: "clock",
  family: "时间轴",
  reveal: (node) => ({ to: "place", place: { page: "plan", planPane: "timeline", timeNodeId: node.id } }),
  all: (work) => timeOrder(work).flat.map(({ node }) => node),
  get: (work, id) => work.timeNodes.find((node) => node.id === id),
  title: (node) => (node.title === "" ? (node.kind === "folder" ? "未命名文件夹" : "未命名时间点") : node.title),
  parent: (node, work) => (hasTimeNode(work, node.parentId) ? ref("timeNode", node.parentId) : null),
  sections: [
    {
      key: "head",
      fields: [
        f.title<TimeNode>("title", "标题", (node) => node.title, { empty: "未命名" }),
        f.readonly<TimeNode>("kind", "种类", (node) => (node.kind === "folder" ? "文件夹（一段时间）" : "时间点")),
      ],
    },
    {
      key: "body",
      fields: [
        f.longText<TimeNode>("description", "说明", (node) => node.description, {
          empty: "还没写说明。",
          write: (writers, node, text) => writers.updateTimeNode(node.id, { description: text }),
        }),
      ],
    },
  ],
  links: (node, work) => (hasTimeNode(work, node.parentId) ? [{ rel: "在文件夹", to: ref("timeNode", node.parentId) }] : []),
  // 名 + 说明 + 「这一刻」的反向链接摘要（哪几章、哪几个节点、谁登场 / 退场）。
  context: (node) => ({ id: `time:${node.id}`, section: "plan" }),
};

const conceptTemplate: CardTemplate<Concept> = {
  kind: "concept",
  typeLabel: "设定卡",
  glyph: "card",
  family: "设定",
  reveal: (card) => ({
    to: "place",
    place: { page: "world", worldPane: "setting", settingView: "concept", conceptId: card.id, relationId: null },
  }),
  keywords: (card) => card.aliases,
  shelf: (card) => (card.type.trim() === "" ? "未分类" : card.type),
  all: (work) => work.concepts,
  get: (work, id) => work.concepts.find((card) => card.id === id),
  title: (card) => (card.title === "" ? "未命名设定卡" : card.title),
  parent: () => null,
  sections: [
    {
      key: "head",
      fields: [
        f.title<Concept>("title", "标题", (card) => card.title, { empty: "未命名设定卡" }),
        f.text<Concept>("type", "类型", (card) => card.type, { empty: "没有分类" }),
        f.refs<Concept>("aliases", "别名", (card) => card.aliases.map((alias) => ({ label: alias, to: null })), {
          empty: "没有别名",
        }),
      ],
    },
    {
      key: "description",
      title: "描述",
      fields: [f.tensed<Concept>("description", "描述", (card) => card)],
    },
    {
      key: "existence",
      fields: [
        ...existenceFields<Concept>(),
        f.refs<Concept>(
          "addressForms",
          "称谓",
          (card, { work }) =>
            card.addressForms.map((form) => {
              const name = (id: string | null) => (id === null ? "任何人" : conceptTitle(work, id));
              return {
                label: `${name(form.speakerCardId)} 叫 ${name(form.addresseeCardId)}：${form.form === "" ? "（还没写）" : form.form}`,
                to: null,
              };
            }),
          { empty: "没有称谓" },
        ),
      ],
    },
  ],
  links: (card, work) => {
    const links = tensedLinks(card, work);
    for (const form of card.addressForms) {
      for (const id of [form.speakerCardId, form.addresseeCardId]) {
        if (id !== card.id && hasConcept(work, id)) links.push({ rel: "称谓涉及", to: ref("concept", id) });
      }
    }
    return dedupe(links);
  },
  // 取「此刻」那一版描述，同手动「＋ 添加设定」。
  context: (card) => ({ id: `card:${card.id}`, section: "setting" }),
};

const DIRECTED_OPTIONS: readonly EnumOption[] = [
  { value: "directed", label: "有向 →" },
  { value: "undirected", label: "无向 —" },
];

const relationTemplate: CardTemplate<Relation> = {
  kind: "relation",
  typeLabel: "关系卡",
  glyph: "card",
  family: "关系",
  reveal: (relation) => ({
    to: "place",
    place: { page: "world", worldPane: "setting", settingView: "relation", conceptId: null, relationId: relation.id },
  }),
  keywords: (relation) => relation.aliases,
  all: (work) => work.relations,
  get: (work, id) => work.relations.find((relation) => relation.id === id),
  title: (relation, work) => relationLabel(work, relation),
  parent: () => null,
  sections: [
    {
      key: "head",
      fields: [
        f.refs<Relation>("ends", "两端", (relation, { work }) =>
          [relation.aId, relation.bId].map((id) => ({
            label: conceptTitle(work, id),
            to: hasConcept(work, id) ? ref("concept", id) : null,
          })),
        ),
        f.text<Relation>("type", "类型", (relation) => relation.type, { empty: "没有写是什么关系" }),
        f.enum<Relation>("directed", "方向", DIRECTED_OPTIONS, (relation) => (relation.directed ? "directed" : "undirected")),
      ],
    },
    {
      key: "description",
      title: "描述",
      fields: [f.tensed<Relation>("description", "描述", (relation) => relation)],
    },
    { key: "existence", fields: existenceFields<Relation>() },
  ],
  links: (relation, work) => {
    const links: CardLink[] = [];
    for (const id of [relation.aId, relation.bId]) {
      if (hasConcept(work, id)) links.push({ rel: "连着", to: ref("concept", id) });
    }
    return dedupe([...links, ...tensedLinks(relation, work)]);
  },
  context: (relation) => ({ id: `card:${relation.id}`, section: "setting" }),
};

const materialTemplate: CardTemplate<Material> = {
  kind: "material",
  typeLabel: "参考资料",
  glyph: "book",
  family: "资料",
  reveal: (material) => ({ to: "place", place: { page: "world", worldPane: "material", materialId: material.id } }),
  all: (work) => [...work.materials].sort((a, b) => a.position - b.position),
  get: (work, id) => work.materials.find((material) => material.id === id),
  title: (material) => (material.title === "" ? "未命名参考资料" : material.title),
  parent: () => null,
  sections: [
    {
      key: "head",
      fields: [
        f.title<Material>("title", "标题", (material) => material.title, { empty: "未命名参考资料" }),
        f.text<Material>("useWhen", "用于…", (material) => material.useWhen, { empty: "没写什么时候用" }),
      ],
    },
    {
      key: "body",
      fields: [
        f.longText<Material>("body", "正文", (material) => material.body, {
          empty: "还没写。",
          write: (writers, material, text) => writers.updateMaterial(material.id, { body: text }),
        }),
      ],
    },
  ],
  links: () => [],
  context: (material) => ({ id: `material:${material.id}`, section: "material" }),
};

function firstLine(text: string): string {
  return text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
}

const writingRuleTemplate: CardTemplate<WritingRule> = {
  kind: "writingRule",
  typeLabel: "写作守则",
  glyph: "rule",
  family: "守则",
  reveal: () => ({ to: "place", place: { page: "settings", category: "rules" } }),
  all: (work) => work.writingRules,
  get: (work, id) => work.writingRules.find((rule) => rule.id === id),
  title: (rule, work) => {
    const line = firstLine(rule.text);
    if (line !== "") return `守则 · ${line}`;
    return `第 ${work.writingRules.findIndex((one) => one.id === rule.id) + 1} 条写作守则`;
  },
  parent: () => null,
  sections: [
    {
      key: "body",
      fields: [
        f.longText<WritingRule>("text", "正文", (rule) => rule.text, {
          empty: "还没写。",
          write: (writers, rule, text) => writers.updateWritingRule(rule.id, { text }),
        }),
        f.toggle<WritingRule>("enabled", "启用", { onLabel: "启用中", offLabel: "停用了" }, (rule) => rule.enabled),
      ],
    },
  ],
  links: () => [],
  // 启用的守则本来全在「写作守则」那一段，浮窗开着它不再加一条；停用的是作者说「先别管」，开着也不送。
  context: () => null,
};

/**
 * 笔记（N2，设计 §12.1；作者 09-29：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，参考 Apple Notes，目前只显示在
 * 浮窗里」）。整张卡就是一段正文，**整张都能改**（它「最核心的正文」就是全部）；首行非空的字当标题（`noteTitle`），空笔记叫「新笔记」。
 * 按最后修改时间倒序（`GET /work` 已经排好；本地一改就挪到最前、`updatedAt` 记成此刻——`session.updateNote`）。没有主界面落点（没有
 * `reveal`），没有推导链接；卡上能删（同资料：先确认）。进上下文是「笔记」那一段的 `note:<id>`（作者 09-30 给笔记单开的
 * 一段；~~从前在「参考资料」那一段~~）。
 * 目录里这一组排最上面，底下一条淡分割线再接书里的那些组（`topOfDirectory`）。
 *
 * **挂在文件夹里**（作者 09-29：「笔记支持文件夹……可以多层次嵌套，可以拖动文件进行组织」）：`parent` 是它所在的文件夹（`folderId`，
 * 最外层是 `null`），`folders` 是整本书的笔记文件夹。同一层文件夹在前（按名字）、笔记在后（按最后修改时间）——拖进一个文件夹只改
 * 「在哪」，它在那一层照修改时间落位。卡上不印在哪个文件夹（这一版）。
 */
const noteTemplate: CardTemplate<Note> = {
  kind: "note",
  typeLabel: "笔记",
  topOfDirectory: true,
  glyph: "note",
  family: "笔记",
  all: (work) =>
    // 稳定排序：同一刻改的两张保持 `GET /work` / 本地挪动之后的先后。
    [...work.notes].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  get: (work, id) => work.notes.find((note) => note.id === id),
  title: (note) => noteTitle(note.body),
  bodyOnly: true,
  parent: (note) => (note.folderId === null ? null : { folder: note.folderId }),
  folders: (work) =>
    work.noteFolders.map((folder) => ({ id: folder.id, parentId: folder.parentId, title: noteFolderTitle(folder) })),
  sections: [
    {
      key: "body",
      title: "正文",
      fields: [
        f.longText<Note>("body", "正文", (note) => note.body, {
          empty: "第一行就是标题，想写什么都行……",
          write: (writers, note, text) => writers.updateNote(note.id, text),
        }),
      ],
    },
  ],
  links: () => [],
  context: (note) => ({ id: `note:${note.id}`, section: "note" }),
  remove: {
    confirm: (note) => `删除笔记「${noteTitle(note.body)}」？`,
    write: (writers, note) => writers.deleteNote(note.id),
  },
};

/* ———————————————————————————— 表 ———————————————————————————— */

type Entities = {
  chapter: Chapter;
  chapterOutline: Chapter;
  volume: Volume;
  beat: BeatCard;
  line: StoryLine;
  planNode: PlanNode;
  timeNode: TimeNode;
  concept: Concept;
  relation: Relation;
  material: Material;
  writingRule: WritingRule;
  note: Note;
};

/** 模板表本身（F2 的侧栏按 `all` / `parent` 挂树）。 */
export const CARD_TEMPLATES: { readonly [K in CardKind]: CardTemplate<Entities[K]> } = {
  chapter: chapterTemplate,
  chapterOutline: chapterOutlineTemplate,
  volume: volumeTemplate,
  beat: beatTemplate,
  line: lineTemplate,
  planNode: planNodeTemplate,
  timeNode: timeNodeTemplate,
  concept: conceptTemplate,
  relation: relationTemplate,
  material: materialTemplate,
  writingRule: writingRuleTemplate,
  note: noteTemplate,
};

export type ResolvedField = {
  readonly key: string;
  readonly label: string;
  readonly value: FieldValue;
  readonly empty?: string;
  /** 这一格能改：把新的整段字写回 session（已经对上了这一条）。没有 = 只读。 */
  readonly write?: (writers: CardWriters, text: string) => void;
};

export type ResolvedSection = { readonly key: string; readonly title?: string; readonly fields: readonly ResolvedField[] };

/** 一张卡此刻的样子：渲染器只画它，不再回头读 `Work`。 */
export type ResolvedCard = {
  readonly ref: CardRef;
  readonly typeLabel: string;
  readonly glyph: string;
  readonly title: string;
  readonly sections: readonly ResolvedSection[];
  readonly links: readonly CardLink[];
  /** 跟着哪一章冻结（`CardTemplate.frozenWith`）；不跟任何一章是 `null`。 */
  readonly frozenWith: string | null;
  /** 主界面有没有这一类的页面（`CardTemplate.reveal` 给没给）：没有就不出 ↗、不出「去完整页面改」那句。 */
  readonly revealable: boolean;
  /** 整张卡就是一段正文（`CardTemplate.bodyOnly`）。 */
  readonly bodyOnly: boolean;
  /** 卡上能删：确认那句话、删法（已经对上了这一条）。 */
  readonly remove: { readonly confirm: string; readonly write: (writers: CardWriters) => void } | null;
};

/**
 * 按 ref 用的那一面：十二类各不相同的实体类型在这里抹平。每一类过一次 `erase`，泛型在那一刻对上，往外只交 ref 进、字串 / ref
 * 出——所以这里一个类型断言都不用。
 */
type ErasedTemplate = {
  readonly refs: (work: Work) => CardRef[];
  readonly exists: (work: Work, id: string) => boolean;
  readonly title: (work: Work, id: string) => string | undefined;
  readonly parent: (work: Work, id: string) => DirectoryParent | null;
  readonly folders: (work: Work) => readonly CardFolder[];
  readonly links: (work: Work, id: string) => readonly CardLink[];
  readonly reveal: (work: Work, id: string) => CardReveal | null;
  readonly keywords: (work: Work, id: string) => readonly string[];
  readonly shelf: (work: Work, id: string) => string | null;
  /** 这一类每一张卡和它的链接——直接走实体，不按 id 回头再找一遍（反向索引要对全书跑，按 id 找是平方级）。 */
  readonly eachLinks: (work: Work, visit: (from: CardRef, links: readonly CardLink[]) => void) => void;
  readonly resolve: (src: CardSource, id: string) => ResolvedCard | undefined;
  /** 卡不在了是 `null`（浮窗那一页显示占位，上下文里不出这一行）。 */
  readonly context: (work: Work, id: string) => ContextAddition | null;
};

function erase<E extends { readonly id: string }>(template: CardTemplate<E>): ErasedTemplate {
  return {
    refs: (work) => template.all(work).map((entity) => ref(template.kind, entity.id)),
    exists: (work, id) => template.get(work, id) !== undefined,
    title: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined ? undefined : template.title(entity, work);
    },
    parent: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined ? null : template.parent(entity, work);
    },
    folders: (work) => template.folders?.(work) ?? [],
    links: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined ? [] : template.links(entity, work);
    },
    reveal: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined || template.reveal === undefined ? null : template.reveal(entity, work);
    },
    keywords: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined || template.keywords === undefined ? [] : template.keywords(entity);
    },
    shelf: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined || template.shelf === undefined ? null : template.shelf(entity);
    },
    eachLinks: (work, visit) => {
      for (const entity of template.all(work)) visit(ref(template.kind, entity.id), template.links(entity, work));
    },
    resolve: (src, id) => {
      const entity = template.get(src.work, id);
      if (entity === undefined) return undefined;
      const remove = template.remove;
      return {
        ref: ref(template.kind, id),
        typeLabel: template.typeLabel,
        glyph: template.glyph,
        title: template.title(entity, src.work),
        sections: template.sections.map((section) => ({
          key: section.key,
          title: section.title,
          fields: section.fields.map((field) => {
            const write = field.write;
            return {
              key: field.key,
              label: field.label,
              value: field.read(entity, src),
              empty: field.empty,
              write: write === undefined ? undefined : (writers: CardWriters, text: string) => write(writers, entity, text),
            };
          }),
        })),
        links: template.links(entity, src.work),
        frozenWith: template.frozenWith?.(entity) ?? null,
        revealable: template.reveal !== undefined,
        bodyOnly: template.bodyOnly === true,
        remove: remove === undefined ? null : { confirm: remove.confirm(entity), write: (writers) => remove.write(writers, entity) },
      };
    },
    context: (work, id) => {
      const entity = template.get(work, id);
      return entity === undefined ? null : template.context(entity);
    },
  };
}

const ERASED: { readonly [K in CardKind]: ErasedTemplate } = {
  chapter: erase(chapterTemplate),
  chapterOutline: erase(chapterOutlineTemplate),
  volume: erase(volumeTemplate),
  beat: erase(beatTemplate),
  line: erase(lineTemplate),
  planNode: erase(planNodeTemplate),
  timeNode: erase(timeNodeTemplate),
  concept: erase(conceptTemplate),
  relation: erase(relationTemplate),
  material: erase(materialTemplate),
  writingRule: erase(writingRuleTemplate),
  note: erase(noteTemplate),
};

export function cardTypeLabel(kind: CardKind): string {
  return CARD_TEMPLATES[kind].typeLabel;
}

/** 目录里这一类那一组的组名（`groupLabel`，不给就是 `typeLabel`）。 */
export function cardGroupLabel(kind: CardKind): string {
  return CARD_TEMPLATES[kind].groupLabel ?? CARD_TEMPLATES[kind].typeLabel;
}

/** 目录里这一组排在最上面、分割线上面（`topOfDirectory`）。 */
export function cardOnTopOfDirectory(kind: CardKind): boolean {
  return CARD_TEMPLATES[kind].topOfDirectory === true;
}

export function cardFamily(kind: CardKind): string {
  return CARD_TEMPLATES[kind].family;
}

export function cardGlyph(kind: CardKind): string {
  return CARD_TEMPLATES[kind].glyph;
}

/** 这一类此刻有哪几张（按清单里的先后）。 */
export function cardsOfKind(work: Work, kind: CardKind): CardRef[] {
  return ERASED[kind].refs(work);
}

/** 全书所有的卡，十二类按 `CARD_KINDS` 的先后。 */
export function allCards(work: Work): CardRef[] {
  return CARD_KINDS.flatMap((kind) => ERASED[kind].refs(work));
}

export function cardExists(work: Work, one: CardRef): boolean {
  return ERASED[one.kind].exists(work, one.id);
}

/** 卡的名字；卡不在了是 `undefined`（标签页那时候拿它最后一次看到的名字来说「原来是哪一张」）。 */
export function cardTitle(work: Work, one: CardRef): string | undefined {
  return ERASED[one.kind].title(work, one.id);
}

export function cardParent(work: Work, one: CardRef): DirectoryParent | null {
  return ERASED[one.kind].parent(work, one.id);
}

/** 这一类自己的文件夹（`CardTemplate.folders`）；没有文件夹的类是空的。 */
export function cardFolders(work: Work, kind: CardKind): readonly CardFolder[] {
  return ERASED[kind].folders(work);
}

export function cardLinks(work: Work, one: CardRef): readonly CardLink[] {
  return ERASED[one.kind].links(work, one.id);
}

/** 「在主界面打开 ↗」落在哪；卡不在了是 `null`。 */
export function cardReveal(work: Work, one: CardRef): CardReveal | null {
  return ERASED[one.kind].reveal(work, one.id);
}

export function cardKeywords(work: Work, one: CardRef): readonly string[] {
  return ERASED[one.kind].keywords(work, one.id);
}

export function cardShelf(work: Work, one: CardRef): string | null {
  return ERASED[one.kind].shelf(work, one.id);
}

export function resolveCard(src: CardSource, one: CardRef): ResolvedCard | null {
  return ERASED[one.kind].resolve(src, one.id) ?? null;
}

/**
 * 反向链接索引：对全书每一张卡跑一遍 `links()`，倒过来建。**按 `work` 的身份记一份**（`session.planWork` 是 `useMemo` 出来的，
 * 书一变它就换一个对象，索引跟着重建；没变就一直是同一份，不必每画一次都扫全书）。
 *
 * 只从 `links()` 来，不另写一份推导：「A 链到 B」和「B 被 A 链到」是同一条事实的两个读法，两处各推一遍迟早说不一样的话。
 */
const backlinkIndexes = new WeakMap<Work, Map<string, Backlink[]>>();

function backlinkIndex(work: Work): Map<string, Backlink[]> {
  const cached = backlinkIndexes.get(work);
  if (cached !== undefined) return cached;
  const index = new Map<string, Backlink[]>();
  for (const kind of CARD_KINDS) {
    ERASED[kind].eachLinks(work, (from, links) => {
      for (const link of links) {
        const key = refKey(link.to);
        const list = index.get(key);
        if (list === undefined) index.set(key, [{ rel: link.rel, from }]);
        else list.push({ rel: link.rel, from });
      }
    });
  }
  backlinkIndexes.set(work, index);
  return index;
}

export function backlinks(work: Work, one: CardRef): readonly Backlink[] {
  return backlinkIndex(work).get(refKey(one)) ?? [];
}

/** 这张卡开在浮窗里时进协作上下文的哪一条（模板的 `context`）；不进、或卡不在了是 `null`。 */
export function cardContext(work: Work, one: CardRef): ContextAddition | null {
  return ERASED[one.kind].context(work, one.id);
}
