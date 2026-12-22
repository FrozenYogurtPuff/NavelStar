import type { components } from "./api/schema";
import { hitFieldLabel, hitKindLabel, hitMomentTitle } from "./search";
import type { Work } from "./types";

/**
 * 全书替换（EXP-BATCH11 单 30，作者 11-10「做，替换里面可以选择都替换哪些部分」；单子 `orders/order-fe-book-replace.md`）这一格说的话和怎么选。
 * **一条 React 都不含**（同 `search.ts`）。后端那一半（预览 / 替换 / 撤回一步）在 be-replace（REPLACE IFACE f31aba2，合同
 * `contracts/book-replace.json`）；回包的形状照 `schema.ts`。
 *
 * 规矩：
 * - **缺省只勾正文**（单子）。
 * - **先预览、再换**：每一行是一样东西的一格（一章的正文、一张卡的别名……），几处、前后几个字；作者能把某一行勾掉。
 * - **锁着的那几行单列、缺省不勾**：作者自己勾才换。
 * - **换完不合规矩的**（章名、别名）后端列出来、不换：这里只照它说的原因摆，不能勾。
 * - 单选 / 多选字段的选项文字不在这里换（存的是选项 id），命中了说一句、去分类里改。
 * 文案照 preamble「界面文案用常见软件的说法」。
 */

/** 替换那几类（合同 `parts.keys`，八类照 fe 11-11 的提议）。 */
export type ReplaceCategory = components["schemas"]["BookReplaceQuery"]["parts"][number];

export const REPLACE_CATEGORIES: readonly { readonly key: ReplaceCategory; readonly label: string }[] = [
  { key: "text", label: "正文" },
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
  text: true,
  chapterTitle: false,
  chapterOutline: false,
  volume: false,
  planNode: false,
  concept: false,
  relation: false,
  material: false,
};

export const pickedCategories = (pick: ReplacePick): ReplaceCategory[] => REPLACE_CATEGORIES.map((one) => one.key).filter((key) => pick[key]);

/**
 * 预览里的一行（合同 `preview.row`）：一样东西的一格（一章的正文、一张卡的别名、某一刻的说明、某一格任意值的某一刻……）。`key` 不透明，替换时照抄回去；
 * `snippets` 最多 5 段、前后各 12 个字（后端截好的，前端不再截）；`locked` 缺省不勾；`skipReason` 换完不合规矩、这一行不会换。
 */
export type ReplaceRow = Readonly<components["schemas"]["ReplaceRow"]>;
export type ReplacePreview = Readonly<components["schemas"]["BookReplacePreview"]>;
type ReplaceRowRef = Readonly<components["schemas"]["ReplaceRowRef"]>;

/** 不会换的原因（合同 `skipReason`），照 preamble 文案规矩。 */
const SKIP_REASONS: Readonly<Record<NonNullable<ReplaceRow["skipReason"]>, string>> = {
  chapter_title_invalid: "替换后章名为空或成了「第 N 章」这种编号，不会替换。",
  // be 869e59a：卷名、计划节点名、设定卡名、资料标题换完是空的，不换。
  title_blank: "替换后名称为空，不会替换。",
  alias_blank: "替换后有别名为空，这一行不会替换。",
  alias_duplicate: "替换后有两个别名相同，这一行不会替换。",
};
export const skipReasonText = (row: ReplaceRow): string | null => (row.skipReason === null ? null : SKIP_REASONS[row.skipReason]);

/** 这一行在作者眼里叫什么：「章「入司」」「设定「沈砚」」（同全书搜索那一格，`search.ts`）。 */
export const rowTitle = (row: Pick<ReplaceRow, "kind" | "title">): string => `${hitKindLabel(row.kind)}「${row.title}」`;

/** 这一行是哪一格：「正文」「别名」「说明 · 青绫抵司」「驻地 · 初始」（字段名、那一刻，同全书搜索那一格）。 */
export function rowField(work: Work, row: Pick<ReplaceRow, "kind" | "field" | "timePointId" | "title" | "id"> & { slotName?: string | null }): string {
  const shown = { kind: row.kind, id: row.id, title: row.title, field: row.field, timePointId: row.timePointId, path: "", excerpt: "", match: "", fieldName: row.slotName ?? null };
  const label = hitFieldLabel(shown);
  const moment = hitMomentTitle(work, shown);
  return moment === null ? label : `${label} · ${moment}`;
}

/** 撤回时没撤的那几样叫什么（`alreadyModified`）：「设定「沈砚」别名」。 */
export const refName = (work: Work, ref: ReplaceRowRef): string => `${rowTitle(ref)}${rowField(work, ref)}`;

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

/** 替换那一下回传的（合同 `replace.body`）：取消勾的没锁的那几行、勾上的锁着的那几行。不换的那几行怎么都不换，不回传。 */
export function replaceSelection(preview: ReplacePreview, checked: ReadonlySet<string>): { excluded: string[]; lockedIncluded: string[] } {
  const usable = preview.rows.filter((row) => row.skipReason === null);
  return {
    excluded: usable.filter((row) => !row.locked && !checked.has(row.key)).map((row) => row.key),
    lockedIncluded: usable.filter((row) => row.locked && checked.has(row.key)).map((row) => row.key),
  };
}

/** 单选 / 多选字段一共命中几处（不换，只报数）。 */
export const choiceHitCount = (preview: ReplacePreview): number => preview.choiceHits.reduce((sum, hit) => sum + hit.count, 0);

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
export const CHOICE_NOTE = "单选 / 多选字段的选项文字不在这里替换，请前往分类设置修改。";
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
/** 一行里后端只给前几处的前后几个字，多出来的那几处（合同 `snippets` 最多 5 段）。 */
export const moreSnippets = (count: number): string => `另有 ${count} 处`;
export const replacedMessage = (counts: Readonly<Record<string, number>>): string => `已替换 ${Object.values(counts).reduce((sum, one) => sum + one, 0)} 处。`;
export const choiceHitsNote = (count: number): string => `单选 / 多选字段里有 ${count} 处。${CHOICE_NOTE}`;

/** 撤回的结果：全撤了；有几样替换之后又改过、没撤（后端照实列出来的名字）。 */
export function undoneMessage(notUndone: readonly string[]): string {
  return notUndone.length === 0 ? "已撤回替换。" : `已撤回替换。以下 ${notUndone.length} 项替换后又修改过，没有撤回：${notUndone.join("、")}`;
}

export const replaceFailedMessage = (reason: string): string => `替换失败：${reason}`;
export const undoFailedMessage = (reason: string): string => `撤回失败：${reason}`;
export const previewFailedMessage = (reason: string): string => `预览失败：${reason}`;

/** 重开替换那一格时「撤回替换」旁边那一句（FINDWRITE 第 5 节）：撤的是哪一次。 */
export const lastReplaceLine = (find: string, replace: string): string => `上一次全书替换：「${find}」→「${replace}」`;
