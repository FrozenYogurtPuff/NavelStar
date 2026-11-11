/**
 * 全书替换（EXP-BATCH11 单 30，作者 11-10「做，替换里面可以选择都替换哪些部分」；单子 `orders/order-fe-book-replace.md`）这一格说的话和怎么选。
 * **一条 React 都不含**（同 `search.ts`）。后端那一半（预览 / 替换 / 撤回一步）在 be-replace；REPLACE IFACE 到了以后，回包的形状以合同为准
 * （`api/replace.ts` 那一层对上），这里只认「一样一行」。
 *
 * 规矩：
 * - **缺省只勾正文**（单子）。
 * - **先预览、再换**：每一行是一样东西的一格（一章的正文、一张卡的别名……），几处、前后几个字；作者能把某一行勾掉。
 * - **锁着的那几行单列、缺省不勾**：作者自己勾才换。
 * - **换完不合规矩的**（章名、别名）后端列出来、不换：这里只照它说的原因摆，不能勾。
 * - 单选 / 多选字段的选项文字不在这里换（存的是选项 id），命中了说一句、去分类里改。
 * 文案照 preamble「界面文案用常见软件的说法」。
 */

/** 替换那几类（单子：照 `backend/search.py` `SEARCH_FIELDS` 分；分多细和 be 定，合同里写死——到了照合同改这张表的键）。 */
export type ReplaceCategory =
  | "chapterText"
  | "chapterTitle"
  | "chapterOutline"
  | "volume"
  | "planNode"
  | "concept"
  | "relation"
  | "material";

export const REPLACE_CATEGORIES: readonly { readonly key: ReplaceCategory; readonly label: string }[] = [
  { key: "chapterText", label: "正文" },
  { key: "chapterTitle", label: "章名" },
  { key: "chapterOutline", label: "章纲" },
  { key: "volume", label: "卷名与卷纲" },
  { key: "planNode", label: "计划节点" },
  { key: "concept", label: "设定卡" },
  { key: "relation", label: "关系" },
  { key: "material", label: "参考资料" },
];

export type ReplacePick = Readonly<Record<ReplaceCategory, boolean>>;

/** 缺省只勾正文（单子）。 */
export const DEFAULT_REPLACE_PICK: ReplacePick = {
  chapterText: true,
  chapterTitle: false,
  chapterOutline: false,
  volume: false,
  planNode: false,
  concept: false,
  relation: false,
  material: false,
};

export const pickedCategories = (pick: ReplacePick): ReplaceCategory[] => REPLACE_CATEGORIES.map((one) => one.key).filter((key) => pick[key]);

/** 一处命中的前后几个字（后端截好的；前端不再截）。 */
export type ReplaceExcerpt = { readonly before: string; readonly match: string; readonly after: string };

/** 预览里的一行：一样东西的一格。`key` 是替换时回传的那一格（勾掉 / 勾上的认它）。 */
export type ReplaceRow = {
  readonly key: string;
  readonly category: ReplaceCategory;
  /** 章名 / 卡名 / 资料标题……（作者认得出的名字）。 */
  readonly title: string;
  /** 这一样里的哪一格（「正文」「别名」「说明 · 青绫抵司」「驻地」……）；后端给的字，原样摆。 */
  readonly field: string;
  readonly count: number;
  readonly excerpts: readonly ReplaceExcerpt[];
  /** 这一章 / 这一样锁着：单列、缺省不勾。 */
  readonly locked: boolean;
  /** 换完不合规矩、后端说不换的原因（章名、别名）；能换是 `null`。 */
  readonly skipReason: string | null;
};

export type ReplacePreview = {
  readonly revision: number;
  readonly rows: readonly ReplaceRow[];
  /** 单选 / 多选字段命中了几处（不换，只报数）。 */
  readonly choiceHits: number;
};

/** 预览分三段：能换的、锁着的、不换的。顺序照后端给的。 */
export function previewSections(preview: ReplacePreview): { open: ReplaceRow[]; locked: ReplaceRow[]; skipped: ReplaceRow[] } {
  const skipped = preview.rows.filter((row) => row.skipReason !== null);
  const usable = preview.rows.filter((row) => row.skipReason === null);
  return { open: usable.filter((row) => !row.locked), locked: usable.filter((row) => row.locked), skipped };
}

/** 刚预览出来时勾着哪几行：能换的、没锁的全勾；锁着的、不换的不勾。 */
export function initialChecked(preview: ReplacePreview): ReadonlySet<string> {
  return new Set(preview.rows.filter((row) => row.skipReason === null && !row.locked).map((row) => row.key));
}

/** 勾着的那几行一共几处（「替换所选（N 处）」）。 */
export function checkedCount(preview: ReplacePreview, checked: ReadonlySet<string>): number {
  return preview.rows.reduce((sum, row) => (checked.has(row.key) && row.skipReason === null ? sum + row.count : sum), 0);
}

export const REPLACE_TOGGLE = "替换";
export const REPLACE_WITH_LABEL = "替换为";
export const MATCH_CASE_LABEL = "区分大小写";
export const REPLACE_SCOPE_LABEL = "替换范围";
export const PREVIEW_LABEL = "预览";
export const PREVIEW_LOADING = "正在预览…";
export const LOCKED_SECTION = "已锁定（默认不替换）";
export const SKIPPED_SECTION = "替换后不符合规则，不会替换";
export const CHOICE_NOTE = "单选 / 多选字段的选项文字不在这里替换，请到分类设置中修改。";
export const REPLACING = "正在替换…";
export const UNDO_REPLACE = "撤回替换";
export const UNDOING = "正在撤回…";
export const REPLACE_EMPTY_FIND = "先在上面输入要查找的内容。";
/** 预览之后书变了（替换回 409）：已经重新预览，请作者再看一遍。 */
export const REPLACE_STALE = "预览之后作品有改动，已重新预览，请确认后再替换。";

export function previewSummary(preview: ReplacePreview): string {
  const total = preview.rows.reduce((sum, row) => sum + row.count, 0);
  return total === 0 ? "没有可替换的内容。" : `共 ${total} 处，${preview.rows.length} 项`;
}

export const replaceButtonLabel = (count: number): string => `替换所选（${count} 处）`;
export const replacedMessage = (count: number): string => `已替换 ${count} 处。`;
export const choiceHitsNote = (count: number): string => `单选 / 多选字段里有 ${count} 处。${CHOICE_NOTE}`;

/** 撤回的结果：全撤了；有几样替换之后又改过、没撤（后端照实列出来的名字）。 */
export function undoneMessage(notUndone: readonly string[]): string {
  return notUndone.length === 0 ? "已撤回替换。" : `已撤回替换。以下 ${notUndone.length} 项替换后又修改过，没有撤回：${notUndone.join("、")}`;
}

export const replaceFailedMessage = (reason: string): string => `替换失败：${reason}`;
export const undoFailedMessage = (reason: string): string => `撤回失败：${reason}`;
export const previewFailedMessage = (reason: string): string => `预览失败：${reason}`;
