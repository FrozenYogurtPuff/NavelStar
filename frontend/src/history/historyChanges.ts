import type {
  Fetched,
  HistoryChange,
  HistoryChangeDetail,
  HistoryComparison,
  HistoryCurrent,
  HistoryDiffPart,
  HistoryFieldDetail,
  HistoryFieldName,
  HistoryFieldValue,
  HistoryKind,
  HistorySpan,
  HistorySpanEnd,
  HistorySummary,
} from "../api/writes";
import { manuscriptCharacterCount } from "../manuscript";
import { reasonOf } from "./versions";

/**
 * 「改了什么」那一半的全部判断（H2b，后端 H1 的摘要 / 对照），一条 React 都不含——和 `versions.ts` 同一个分法、同一个
 * 理由：界面点得动、判断验不动。`versions.ts` 管列表长什么样（排法、时钟、来源小签、存 / 还原的话），这里管每一份
 * **改了什么**：列表行上那一行摘要、「当前」那一行、详情里按类分的块、点开一条之后每一格的前后怎么说。
 *
 * **方向**（H1 合同）：`added` 是 `to` 有、`from` 没有的。这一份相比上一份是 `from=上一份 → to=这一份`；「和当前比」是
 * `from=current → to=这一份`，读成「还原到这一份会改掉什么」——同一张清单，换一套动词（`CHANGE_VERBS`），不换数据。
 *
 * **逐字对照只画后端给的 `diff`**，这里不算：前端的 `diffChars` 过 4000² 就整段标删整段标加，长章不能这样；而且清单上的
 * 加 / 删字数和对照出自后端同一个函数，前端另算一遍就是第二把尺。
 */

// ---------------------------------------------------------------------------
// 类名、格名
// ---------------------------------------------------------------------------

/**
 * 每一类对作者叫什么。用词照应用里别处（浮窗卡片的类名 `cardTemplates.ts` 的 `typeLabel`、目录的组名、笔记那一组的
 * 「新建文件夹」），对照表在 H2b 报告里。
 *
 * 写成 `Record<HistoryKind, string>`：后端往清单里加一类、`schema.ts` 重新生成，这里当场类型红——而不是给新来的那一类
 * 悄悄画一个空的类名。正文那一类在摘要里另写成「N 章 · +a / −b 字」（`summaryLine`），这里的「正文」是详情里那一块的抬头。
 */
export const KIND_WORD: Record<HistoryKind, string> = {
  work: "书名",
  chapter: "正文",
  volume: "卷",
  chapterOutline: "章纲",
  beat: "节拍",
  storyLine: "故事线",
  planNode: "计划节点",
  timeNode: "时间点",
  concept: "设定卡",
  relation: "关系卡",
  // 世界观页左栏那一串分类（设定卡、关系卡各一串），同分类编辑那一块的叫法（EXP-BATCH3 单 12 · T7）。
  cardCategory: "分类",
  material: "参考资料",
  note: "笔记",
  noteFolder: "文件夹",
  writingRule: "写作守则",
};

/**
 * 每一格叫什么（「改了」那一条后面淡色写的那几个词、点开之后每一格的抬头）。用词照浮窗卡片上那一格的名字；几格按类
 * 另说的在 `fieldWord` 里。同样写成 `Record`：后端加一格这里要红。
 */
const FIELD_WORD: Record<HistoryFieldName, string> = {
  title: "名字",
  text: "正文",
  outline: "纲",
  timePointId: "时间",
  color: "颜色",
  range: "圈住的正文",
  body: "正文",
  description: "描述",
  // 作者 10-06：设定卡、关系卡上 `type` 是**分类**（卡上的小标签），关系的 `value` 是线上的字——同卡片编辑里那两格的名字。
  // ~~「类型」~~；~~`addressForms`「称谓」~~（作者 10-06 删了，后端历史对照不再发这一格）。
  type: "分类",
  value: "值",
  aliases: "别名",
  existsFrom: "登场",
  existsUntil: "退场",
  snapshots: "描述",
  aId: "两端",
  bId: "两端",
  directed: "方向",
  useWhen: "用于",
  enabled: "启用",
  textRefs: "对应正文",
  location: "位置",
  order: "顺序",
  // EXP-BATCH3 单 12 · T7：同分类编辑那一块（名字、描述、正文模板、字段）、故事线设置（作用描述、节点模板）、写作守则那一排小签的名字。
  // 字段值一格一行（「境界：金丹」「境界 · 青绫抵司：元婴」），字是后端换好的。
  fieldValues: "字段",
  fields: "字段",
  template: "正文模板",
  scope: "适用范围",
  // 章节状态（CHAPTERSTATE）：值是后端换好的那个字（草稿 / 定稿 / 已发布）。
  status: "状态",
};

/**
 * 一格在这一类里叫什么：纲分卷纲 / 章纲，时间点的「描述」卡片上叫「说明」，章的时间叫「故事时间」；故事线的描述、字段表在线的设置里
 * 叫「作用描述」「节点模板」。
 */
export function fieldWord(kind: HistoryKind, field: HistoryFieldName): string {
  if (field === "outline") return kind === "volume" ? "卷纲" : "章纲";
  if (field === "description" && kind === "timeNode") return "说明";
  if (field === "timePointId" && kind === "chapter") return "故事时间";
  if (kind === "storyLine" && field === "description") return "作用描述";
  if (kind === "storyLine" && field === "fields") return "节点模板";
  return FIELD_WORD[field];
}

// ---------------------------------------------------------------------------
// 数字
// ---------------------------------------------------------------------------

const GROUPED = new Intl.NumberFormat("en-US");

/** 千分位：「1,240」。 */
export function grouped(value: number): string {
  return GROUPED.format(value);
}

/** 减号用 U+2212「−」，不用连字符——和加号一样宽，一列数字才对得齐。 */
const MINUS = "−";

/** 「+1,240 / −86 字」。字数是后端逐字对照里数的（`manuscript_character_count`，同界面「N 字」那一把尺）。 */
export function characterDelta(plus: number, minus: number): string {
  return `+${grouped(plus)} / ${MINUS}${grouped(minus)} 字`;
}

// ---------------------------------------------------------------------------
// 摘要那一行
// ---------------------------------------------------------------------------

/** 列表行上名字下面那一行。`faint` 的再淡一档（「和上一份没有差别」「和「X」一样」）。 */
export type SummaryLine = { text: string; faint: boolean };

/**
 * 比不出来的那三种各说什么。写成 `Record`：后端加一种状态这里要红。**`missing` 和 `base-missing` 是两句话**：前者是
 * 这一份自己的文件没了（还原它也会失败），后者是它下面那一份没了——说成「前一份不在了」是句假话（H1 报告第 8 节）。
 */
const STATUS_SENTENCE: Record<Exclude<HistorySummary["status"], "ok">, string> = {
  first: "最早的版本",
  "base-missing": "上一版本已不存在，无法比较",
  missing: "此版本的文件已不存在",
};

/** `ok` 但一样都没变。 */
export const NOTHING_CHANGED = "与上一版本没有差别";

/**
 * 一份的摘要写成一行：「3 章 · +1,240 / −86 字 · 设定卡 2 · 计划节点 1」。
 *
 *  - 先后照 `counts` 给的（后端固定的类序），不在这里重排；
 *  - 正文那一类写「N 章」加字数；字数一加一减都是 0（只改了章名、换了卷）时不写「+0 / −0 字」那一截——那是一句什么都
 *    没说的话；
 *  - 别的每一类只写「类名 条数」，新增 / 删掉 / 改了加起来；
 *  - 数字千分位（样式那头配 `tabular-nums`）。
 */
export function summaryLine(summary: HistorySummary): SummaryLine {
  if (summary.status !== "ok") return { text: STATUS_SENTENCE[summary.status], faint: false };
  if (summary.counts.length === 0) return { text: NOTHING_CHANGED, faint: true };
  const parts = summary.counts.map((count) => {
    const total = count.added + count.deleted + count.changed;
    if (count.kind !== "chapter") return `${KIND_WORD[count.kind]} ${grouped(total)}`;
    const touched = summary.plus !== 0 || summary.minus !== 0;
    return touched
      ? `${grouped(total)} 章 · ${characterDelta(summary.plus, summary.minus)}`
      : `${grouped(total)} 章`;
  });
  return { text: parts.join(" · "), faint: false };
}

/**
 * 「当前」那一行的摘要：「比最近一份多了什么」，同一种写法。`identical` 为真写「和「<最近那一份的名字>」一样」（详情里的
 * 「手动保存」这时灰掉）；一份都没存过写「还没有存下任何一份」；`base-missing` 照常说（按钮照常可按——说不准，不拦）。
 *
 * `latestTitle` 是最近那一份在列表里叫什么（`versionTitle`），列表还没回来时是 `null`，退回「最近一份」。
 */
export function currentSummaryLine(
  load: Fetched<HistoryCurrent> | null,
  latestTitle: string | null,
): SummaryLine | null {
  if (load === null) return null;
  if (!load.ok) return { text: `与最近的版本比较失败：${reasonOf(load.failure)}`, faint: true };
  const current = load.value;
  if (current.identical) {
    return { text: latestTitle === null ? "与最近的版本相同" : `与「${latestTitle}」相同`, faint: true };
  }
  if (current.summary.status === "first") return { text: "还没有保存任何版本", faint: true };
  return summaryLine(current.summary);
}

// ---------------------------------------------------------------------------
// 详情：按类分块
// ---------------------------------------------------------------------------

/** 「这一份相比上一份」读成新增 / 删掉 / 改了；「和当前比」读成还原之后会怎样。 */
export type ChangeDirection = "since" | "restore";

const CHANGE_VERBS: Record<ChangeDirection, Record<HistoryChange["change"], string>> = {
  // 单 copy-pass B 段：比对筛选、每一条前面的动词统一成「新增 / 修改 / 删除」（~~新增 / 删掉 / 改了~~）。
  since: { added: "新增", deleted: "删除", changed: "修改" },
  // from=current → to=这一份：`added` 是这一份有、现在没有的——还原之后它会回来。~~还原后会多出 / 还原后会没了 / 会改回~~
  restore: { added: "还原后新增", deleted: "还原后删除", changed: "还原后修改" },
};

/** 详情里那一节的抬头。 */
export const SECTION_TITLE: Record<ChangeDirection, string> = {
  since: "此版本相比上一版本的修改",
  restore: "还原到此版本后的变化",
};

export type ChangeRow = {
  /** `kind:id`，React 的 key，也是「点开了哪一条」的键。 */
  key: string;
  change: HistoryChange;
  /** 行首那个动词；正文里「改了」的那几章不写（「第3章 青绫纸 · +120 / −5 字」本身就是改了）。 */
  verb: string | null;
  label: string;
  /** 淡色的那一截：正文是字数（+ 别的格），「改了」的别的类是改了哪几格。 */
  meta: string | null;
};

export type ChangeBlock = { kind: HistoryKind; heading: string; rows: ChangeRow[] };

/** 章那一类（正文、章纲）的名字带号：「第3章 青绫纸」，同 `model.ts` 的 `chapterLabel`。号是后端按那一边的书编的。 */
export function chapterName(number: number | null, name: string): string {
  const title = name === "" ? "未命名" : name;
  return number === null ? title : `第${number}章 ${title}`;
}

/** 一条叫什么。空名字补一个说法，不留一截空白（笔记没有名字，界面别处叫它「新笔记」）。 */
export function entryName(kind: HistoryKind, number: number | null, name: string): string {
  if (kind === "chapter" || kind === "chapterOutline") return chapterName(number, name);
  if (name !== "") return name;
  return kind === "note" ? "新笔记" : "未命名";
}

/** 改了哪几格，淡色写在后面：「名字、位置」。同一个词只写一次（关系卡两端各一格，读起来都是「两端」）。 */
function fieldList(kind: HistoryKind, fields: readonly HistoryFieldName[]): string {
  return [...new Set(fields.map((field) => fieldWord(kind, field)))].join("、");
}

/**
 * 一张清单按类分块，块内一条一行、全部摊开。先后照后端给的（先按类，类里按那一边的书里的先后）——这里不重排。
 */
export function changeBlocks(
  comparison: HistoryComparison,
  direction: ChangeDirection,
): ChangeBlock[] {
  const blocks: ChangeBlock[] = [];
  for (const change of comparison.changes) {
    const last = blocks[blocks.length - 1];
    const block =
      last !== undefined && last.kind === change.kind
        ? last
        : (() => {
            const fresh: ChangeBlock = { kind: change.kind, heading: KIND_WORD[change.kind], rows: [] };
            blocks.push(fresh);
            return fresh;
          })();
    block.rows.push(changeRow(change, direction));
  }
  return blocks;
}

function changeRow(change: HistoryChange, direction: ChangeDirection): ChangeRow {
  const verb = CHANGE_VERBS[direction][change.change];
  const label = entryName(change.kind, change.number, change.name);
  if (change.kind === "chapter") {
    const others = change.fields.filter((field) => field !== "text");
    const meta = [
      characterDelta(change.plus ?? 0, change.minus ?? 0),
      ...(change.change === "changed" && others.length > 0 ? [fieldList("chapter", others)] : []),
    ].join(" · ");
    return {
      key: `${change.kind}:${change.id}`,
      change,
      verb: change.change === "changed" && direction === "since" ? null : verb,
      label,
      meta,
    };
  }
  return {
    key: `${change.kind}:${change.id}`,
    change,
    verb,
    label,
    meta: change.change === "changed" && change.fields.length > 0 ? fieldList(change.kind, change.fields) : null,
  };
}

/** 两份之间一样都没变。 */
export const NO_CHANGES = "与上一版本没有差别。";
/** 「和当前比」一样都没变：还原到这一份什么都不会变。 */
export const NO_CHANGES_TO_RESTORE = "与当前内容相同，还原到此版本不会有任何变化。";

/**
 * 详情那一节比不出来时说什么（这一份的摘要不是 `ok`）：照列表那一行的话说，不报错。`first` 那一份没有「上一份」，
 * 要说清是没得比，不是出了错。
 */
export function sectionStatusSentence(status: Exclude<HistorySummary["status"], "ok">): string {
  if (status === "first") return "这是最早的版本，没有更早的版本可比较。";
  return `${STATUS_SENTENCE[status]}。`;
}

// ---------------------------------------------------------------------------
// 点开一条：每一格的前后
// ---------------------------------------------------------------------------

export type FieldView =
  | {
      key: string;
      label: string;
      /** 长文字格：画后端给的逐字对照（`markClass` 那两种底色）。 */
      shape: "diff";
      parts: HistoryDiffPart[];
      delta: string | null;
    }
  | {
      key: string;
      label: string;
      /** 短格子：「改前 → 改后」。一边是 `null` = 那一边没有这一条。 */
      shape: "pair";
      before: string | null;
      after: string | null;
    };

/**
 * 一格右上角那颗「复制」复制什么（单子 order-fe-copy-everywhere 第 6 条：「复制那一版改完以后的内容」）：对照里 `to` 那一侧——这一份相比上一份、「当前」自最近
 * 一份以来是改完以后那一份，「和当前比」是这一份（`from` 是现在的书）。长文字格把逐字对照里删掉的那几截拿掉、剩下的接起来；短格子是箭头右边那一个。
 * 那一侧是空的（整条删掉的、一格清空了的）给另一侧，同提议卡「删的给要删掉的那一段」。
 */
export function fieldCopyText(view: FieldView): string {
  if (view.shape === "pair") return view.after ?? view.before ?? "";
  const after = view.parts.filter((part) => part.kind !== "removed").map((part) => part.text).join("");
  return after !== "" ? after : view.parts.filter((part) => part.kind !== "added").map((part) => part.text).join("");
}

/** 这一条两边一样（`unchanged`）。 */
export const ENTRY_UNCHANGED = "这一条两边一样。";

/**
 * 一条的前后，按格子排成几块。**只画变了的那几格**（`changed`，和清单那一条的 `fields` 是后端同一个判断）；新增 / 删掉
 * 的那一条每一格都只有一边，画有值的那几格。
 *
 * 随时间点变的描述一个时间点一格，抬头带上是哪个时间点（「描述 · 青绫抵司」）——这是卡片自己的内容，不是历史版本
 * 这一侧的时间（这一侧只用真实时钟，防混第 2 条说的是行和时间那一格）。
 */
export function fieldViews(detail: HistoryChangeDetail): FieldView[] {
  const shown =
    detail.change === "changed"
      ? detail.fields.filter((field) => field.changed)
      : // 新增 / 删掉的那一条：每一格都只有一边。没写的那几格（空描述、没设的时间）不画，画出来是一行「（空）」；
        // 「顺序」也不画——一条新来的东西排第几，不是作者要看的那件事。
        detail.fields.filter((field) => {
          const side = field.after ?? field.before;
          return side !== null && field.field !== "order" && hasValue(field.field, side);
        });
  return shown.map((field, index) => fieldView(detail.kind, field, index));
}

/** 一格在这一边有没有东西。按格子的种类看它装值的那一样（同 `valueText`）。 */
function hasValue(field: HistoryFieldName, value: HistoryFieldValue): boolean {
  switch (field) {
    case "enabled":
    case "directed":
      return value.flag !== null;
    case "aliases":
      return value.items !== null && value.items.length > 0;
    case "textRefs":
      return value.spans !== null && value.spans.length > 0;
    case "order":
      return value.number !== null;
    case "range":
      return value.range !== null;
    case "location":
    case "timePointId":
    case "existsFrom":
    case "existsUntil":
    case "aId":
    case "bId":
      return value.ref !== null || (value.text !== null && value.text !== "");
    default:
      return value.text !== null && value.text !== "";
  }
}

function fieldView(kind: HistoryKind, field: HistoryFieldDetail, index: number): FieldView {
  const word = fieldWord(kind, field.field);
  // 卡在某一刻那一版：照单 copy-pass B 段「设定卡「{卡}」（时间点：{时间点}）」的写法，格名后面括号写时间点（~~描述 · 青绫抵司~~）。
  const label =
    field.field === "snapshots" ? (field.timePointName === null ? `${word}（初始）` : `${word}（时间点：${field.timePointName}）`) : word;
  const key = `${field.field}:${field.timePointId ?? ""}:${index}`;
  if (field.long && field.diff !== null) {
    return {
      key,
      label,
      shape: "diff",
      parts: field.diff,
      delta:
        field.plus === null || field.minus === null ? null : characterDelta(field.plus, field.minus),
    };
  }
  return {
    key,
    label,
    shape: "pair",
    before: field.before === null ? null : valueText(field.field, field.before, kind),
    after: field.after === null ? null : valueText(field.field, field.after, kind),
  };
}

// ---------------------------------------------------------------------------
// 逐字对照：没变的长段折起来
// ---------------------------------------------------------------------------

/** 画出来的一截：带底色的字（或不带），或者折起来的那一段「这里 N 字没变」。 */
export type DiffPiece =
  | { shape: "text"; text: string; kind: HistoryDiffPart["kind"] }
  | { shape: "gap"; characters: number };

/** 没变的一段长过这么多（UTF-16 码元）才折；折的时候改动两边各留这么多，读得出改在哪一句里。 */
const FOLD_OVER = 400;
const KEEP_AROUND = 120;

/** 切口别落在一对代理项中间（emoji 这类字占两格，切开就是两个乱码）。 */
function safeCut(text: string, at: number): number {
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at + 1 : at;
}

/**
 * 长章的逐字对照：**改动不动，没变的长段折起来**——三万字的一章只改了一个字，作者要找的就是那一个字，不是从头滚到尾。
 * 折起来的那段写「这里 N 字没变」（`manuscriptCharacterCount` 那一把尺，同界面「N 字」），面板上一颗「展开全文」摊开。
 *
 * 只折 `same`：底色（加 / 删）一个字都不藏。第一段没变的只留尾巴（紧挨着第一处改动的那一截），最后一段只留开头；中间的
 * 两头都留。数据还是后端给的那一份 `diff`，这里只决定哪一截先不画。
 */
export function foldDiff(parts: readonly HistoryDiffPart[]): {
  pieces: DiffPiece[];
  folded: boolean;
} {
  const pieces: DiffPiece[] = [];
  let folded = false;
  parts.forEach((part, index) => {
    if (part.kind !== "same" || part.text.length <= FOLD_OVER) {
      pieces.push({ shape: "text", text: part.text, kind: part.kind });
      return;
    }
    const headEnd = index === 0 ? 0 : safeCut(part.text, KEEP_AROUND);
    const tailStart =
      index === parts.length - 1 ? part.text.length : safeCut(part.text, part.text.length - KEEP_AROUND);
    const middle = part.text.slice(headEnd, tailStart);
    const hidden = manuscriptCharacterCount(middle, 0, middle.length);
    if (tailStart <= headEnd || hidden === 0) {
      pieces.push({ shape: "text", text: part.text, kind: "same" });
      return;
    }
    folded = true;
    if (headEnd > 0) pieces.push({ shape: "text", text: part.text.slice(0, headEnd), kind: "same" });
    pieces.push({ shape: "gap", characters: hidden });
    if (tailStart < part.text.length) {
      pieces.push({ shape: "text", text: part.text.slice(tailStart), kind: "same" });
    }
  });
  return { pieces, folded };
}

/** 折起来的那一段写什么。 */
export function gapText(characters: number): string {
  return `⋯ 此处 ${grouped(characters)} 字未修改 ⋯`;
}

const EMPTY = "（空）";

function spanEnd(end: HistorySpanEnd): string {
  const chapter =
    end.chapterName === null && end.chapterNumber === null
      ? "（找不到的章）"
      : chapterName(end.chapterNumber, end.chapterName ?? "");
  return end.beatName === null ? chapter : `${chapter} · ${end.beatName}`;
}

function spanText(span: HistorySpan): string {
  const from = spanEnd(span.from);
  const to = spanEnd(span.to);
  const range = from === to ? from : `${from} → ${to}`;
  return span.timePointName === null ? range : `${range}（${span.timePointName}）`;
}

/**
 * 一格在一边的值写成一句话。按格子的种类取不同的那一样（H1 合同：文字格 `text`；指着别处的 `ref` + `text` 名字；是 / 否
 * `flag`；别名 `items`；~~称谓 `forms`~~；顺序 `number`；节拍范围 `range` + 它圈住的正文；对应正文 `spans`）。位置写成名字
 * （「卷一 → 卷二」），顺序写成「第 3 个 → 第 1 个」。没设的那几种照卡片上那一格的空话说（「一开始就在」「一直在」
 * 「没有指定」）。
 */
export function valueText(
  field: HistoryFieldName,
  value: HistoryFieldValue,
  kind: HistoryKind = "work",
): string {
  switch (field) {
    case "enabled":
      return value.flag === true ? "启用" : "停用";
    case "directed":
      return value.flag === true ? "有向 →" : "无向 —";
    case "aliases":
      return value.items !== null && value.items.length > 0 ? value.items.join("、") : "没有别名";
    case "textRefs":
      return value.spans !== null && value.spans.length > 0
        ? value.spans.map(spanText).join("；")
        : "没有对应正文";
    case "order":
      return value.number === null ? EMPTY : `第 ${grouped(value.number)} 个`;
    case "range":
      return value.range === null ? "未定位到正文" : `「${value.text ?? ""}」`;
    case "location":
      if (value.text !== null && value.text !== "") return value.text;
      return value.ref === null ? (kind === "chapter" ? "未分卷" : "最外层") : "（找不到）";
    case "timePointId":
      return value.text !== null && value.text !== "" ? value.text : "未指定";
    case "existsFrom":
      return value.text !== null && value.text !== "" ? value.text : "一开始就在";
    case "existsUntil":
      return value.text !== null && value.text !== "" ? value.text : "一直在";
    case "aId":
    case "bId":
      return value.text !== null && value.text !== "" ? value.text : "（找不到的卡）";
    default:
      return value.text === null || value.text === "" ? EMPTY : value.text;
  }
}
