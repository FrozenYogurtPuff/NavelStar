import { useRef } from "react";
import { aiPayloadOf, editProposalText, textAt, useEditState, useProposal, type EditState } from "../agent/proposalEdits";
import type { ChangeItemView } from "../api/writes";
import { paragraphTarget } from "../changeList";
import type { DiffView } from "../diff";
import { useOptionalSession } from "../session";
import { useShownDiffView } from "./DiffViewPicker";

/**
 * 主界面上画 diff 的这一格，作者能不能直接在上面改、改的是哪一条提议 payload 的哪一格（作者 10-15 第 4 条）。
 *
 * **怎么认这一格**：live 正看着的那一条（`session.liveTarget`）、它的条目（各张卡读回来登记的那一份，`proposalEdits.ts`），在它 payload 的文字格里找
 * **值和这一格画的「改后」一字不差**的那一格——正好一格才给改。画在这一格上的「改后」本来就是从那一格来的（判定层原样往下递：节点摘要是
 * `description`、资料正文是 `after.body`、书名是 `title`……），所以不用每一处各写一份「我是哪个键」。认不出、认出两格（几格一模一样的字）就不给改，
 * 照旧只读——宁可改不了，也不改错一格。
 *
 * 不给改的几种：
 * - 显示旧版（读的是旧版原文，`useShownDiffView`）；
 * - 不是待处理的（已采纳 / 已拒，后端也会 409）；
 * - 后端不收的那 11 类（`NOT_EDITABLE_KINDS`，后端 422 `payload_not_editable`）；
 * - `before` 那一格（提议那一刻的快照，界面不许改，be 报告「留给 fe」）和编号、颜色那几样（不是作者读的字）。
 */
export type TextCellEdit = {
  itemId: string;
  path: readonly string[];
  /** 换一格就换一份手上的状态（同一条提议的两格、换了一条提议）。 */
  key: string;
  /** AI 原稿这一格（没改过就是现在这一份）：认出「哪几个字是作者自己改的」（那几截原位标红绿，不分开摆）。 */
  ai: string;
  /** 存到哪了（没有要存的是 `null`）。 */
  state: EditState | null;
  save: (next: string) => void;
};

/**
 * 后端不收改 payload 的那几类（`backend/change_set.py` 的 `STRUCTURE_PROPOSAL_KINDS`：章、节拍的增删挪拆合，回 422 `payload_not_editable`）。
 * 照抄那一份：两边差了，这里给改、后端不收，作者打的字存不上。~~改章名~~ 10-16 起能改新章名那一格（作者 10-16：「proposal 修改节拍标题或章名的
 * 情况下，它改了什么用户就也能在 diff 界面改什么」；后端 `PAYLOAD_EDITABLE_ONLY` 只许动 `title`，这里认格子本来就只认得出它，`chapterId` 是编号）。
 */
export const NOT_EDITABLE_KINDS: ReadonlySet<string> = new Set([
  "chapter.move",
  "chapter.add",
  "chapter.remove",
  "chapter.split",
  "chapter.merge",
  "beat.add",
  "beat.remove",
  "beat.move",
  "beat.range",
  "beat.split",
  "beat.merge",
]);

/**
 * 这一条此刻能不能在 diff 上改：待处理的（已采纳 / 已拒的后端也会 409）、不是后端不收的那 11 类、没选显示旧版（读的是旧版原文）。两个钩子共用这一句。
 */
export function canEditProposal(item: ChangeItemView | null, view: DiffView): item is ChangeItemView {
  return item !== null && view !== "old" && item.status === "pending" && !NOT_EDITABLE_KINDS.has(item.kind);
}

/** 不是作者读的字的那几格：编号、颜色、正文那两类的检查结果；`before` 是提议那一刻的快照。 */
const SKIPPED = new Set(["id", "before", "draftIssues", "color", "at"]);
const isIdKey = (key: string) => key === "id" || key.endsWith("Id") || key.endsWith("_id") || key.endsWith("Ids");

/** payload 里所有文字格的路径（往下认一层：`after.body` 那种）。 */
export function textPaths(payload: unknown): string[][] {
  const out: string[][] = [];
  const walk = (value: unknown, path: string[]) => {
    if (typeof value === "string") {
      out.push(path);
      return;
    }
    if (path.length >= 2 || typeof value !== "object" || value === null || Array.isArray(value)) return;
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (SKIPPED.has(key) || isIdKey(key)) continue;
      walk(inner, [...path, key]);
    }
  };
  walk(payload, []);
  return out.filter((path) => path.length > 0);
}

/**
 * 这一格（画的「改后」是 `after`）能改就给那一套，不能改是 `null`。
 *
 * **认过一次就记住**（同一条提议、那一格还在）：作者打了字存上之后，条目先换成新的一份（`proposalEdits.ts` 记下 PATCH 的回包），live 那一头要等
 * 卡重读、重报落点才换——中间那一拍「改后」和条目对不上，按字再认一遍就认不出了，这一格会掉回只读、光标丢掉。
 */
export function useTextCellEdit(after: string): TextCellEdit | null {
  const session = useOptionalSession();
  const view = useShownDiffView();
  const itemId = session?.liveTarget?.itemId ?? null;
  const item = useProposal(itemId);
  const state = useEditState(itemId);
  const held = useRef<{ itemId: string; path: readonly string[] } | null>(null);
  // 这一页只能看（单子 order-fix-readonly-import）：提议照看，不在 diff 上改（改了存不上——兜底那一道挡着改提议那一笔）。
  if (session === null || session.bookElsewhere || itemId === null || !canEditProposal(item, view)) return null;
  const kept = held.current !== null && held.current.itemId === itemId && textAt(item.payload, held.current.path) !== null ? held.current.path : null;
  const paths = kept !== null ? [kept] : textPaths(item.payload).filter((path) => textAt(item.payload, path) === after);
  if (paths.length !== 1) return null;
  const path = paths[0];
  held.current = { itemId, path };
  const ai = aiPayloadOf(item);
  return {
    itemId,
    path,
    key: `${itemId}:${path.join(".")}`,
    ai: (ai === null ? null : textAt(ai, path)) ?? after,
    state,
    save: (next) => editProposalText(itemId, path, next, session.noteChangeDecision),
  };
}

/**
 * 正文那两类（`text.replace` / `text.insert`）在正文预览上的那一截：正文预览画的是整章改完之后的样子（`PreviewManuscript` 的 `after`），这一条管的只是
 * 顶上去的那一截（payload 的 `text`）。作者只能改那一截：外面的字不归这一条管（改了也存不进这一条），光标进不去（`data-edit-locked`）。
 *
 * 那一截在「改后」里从哪到哪：落点（`paint.span.start`）起、顶上去的那一串（`paint.text`）。按段号插在某一段后面的那一种，那一串外面多套了一个
 * 换行（`changeList.ts` 的 `paragraphReplacement`：排第一段之前是「字 + 换行」，别的是「换行 + 字」）——那个换行锁着，只改字。删一整段的那一种
 * 没有字可改（payload 的字不进正文），不给改。全从落点和目标算，不拿 payload 的字去比：存上之后条目先换、落点后换，中间那一拍照样认得出。
 */
export type ManuscriptEdit = TextCellEdit & {
  /** 「改后」里这一截之前那几个字（锁着）。 */
  head: number;
  /** 「改后」里这一截之后那几个字（锁着）。 */
  tail: number;
};

export function useManuscriptEdit(after: string): ManuscriptEdit | null {
  const session = useOptionalSession();
  const view = useShownDiffView();
  const target = session?.liveTarget ?? null;
  const itemId = target?.itemId ?? null;
  const item = useProposal(itemId);
  const state = useEditState(itemId);
  if (session === null || session.bookElsewhere || target === null || itemId === null || !canEditProposal(item, view)) return null;
  const paint = target.paint;
  if (paint.of !== "manuscript") return null;
  if (item.kind !== "text.replace" && item.kind !== "text.insert") return null;
  const span = paragraphTarget(item.target as Record<string, unknown>);
  if (span?.of === "delete") return null;
  const lead = span?.of === "after" && span.index !== 0 ? 1 : 0;
  const trail = span?.of === "after" && span.index === 0 ? 1 : 0;
  const head = paint.span.start + lead;
  const end = paint.span.start + paint.text.length - trail;
  if (end < head || end > after.length) return null;
  const ai = aiPayloadOf(item);
  const path = ["text"];
  return {
    itemId,
    path,
    key: `${itemId}:text`,
    ai: (ai === null ? null : textAt(ai, path)) ?? paint.text.slice(lead, paint.text.length - trail),
    state,
    save: (next) => editProposalText(itemId, path, next, session.noteChangeDecision),
    head,
    tail: after.length - end,
  };
}
