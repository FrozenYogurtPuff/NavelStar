import { Fragment, useMemo, type ReactNode } from "react";
import {
  FIELD_CODE,
  FIELD_TABLE,
  fieldBlockGap,
  fieldInlinePlain,
  headingLook,
  markdownBlocks,
  QUOTE_CLASS,
  renderFieldBlock,
  renderFieldInline,
  TABLE_CELL,
  TABLE_CELL_BODY,
  type MarkdownBlock,
  type MarkdownListBlock,
} from "./agent/markdown";
import { diffText, markClass, type DiffPart } from "./diff";
import { markNewlines } from "./diffMarks";

/**
 * 两边都认得出是 Markdown 的那一格（参考资料正文、笔记正文、设定卡描述）按块比（MDFIELDS，作者 11-22：「提议卡的 diff 也按 Markdown 的样子显示」；
 * 单子 order-markdown-fields 口径 4）。
 *
 * - **单位是块**：段落、标题、列表项、表格行、代码块、引用（解析同画法那一份，`markdownBlocks`）。一块一字不差就原样画；整块加的标绿、整块
 *   删的标红划掉；改了的那一块照它的样子画，里面再逐字标。
 * - **对齐**：先按整块一字不差对上（LCS），对不上的那一截里同一种块按先后配成「改了」（`pairBlocks`）；配不上的就是整块增删。列表按项、
 *   表格按行再对一遍（同一套），**表格改了的那一行逐格比**：一样的格子原样画，改了的格子里逐字标。
 * - **逐字比的是画出来的字**（`fieldInlinePlain`：星号、反斜杠吃掉以后），作者看到的是字改了什么，不是一串记号；只改了记号（`**甲**` →
 *   `甲`、`##` → `###`）画出来的字一样，那时比原文，记号的增删照样看得见。
 * - **三档看法照旧**（显示对照 / 新版 / 旧版，作者 10-15）：增删一律挂 `markClass` 那一套（`DIFF_SIDE` 的记号），`diffView.css` 按记号藏
 *   另一侧，这里不另写。
 * - 只读：作者要改，点「编辑」换回能直接改的逐字对照（`variants/MarkdownField.tsx` 的 `LiveMarkdownDiff`）。
 */

/* ==========================================================================
 * 对齐（纯的）
 * ========================================================================== */

export type UnitOp<T> =
  | { readonly of: "same"; readonly before: T; readonly after: T }
  | { readonly of: "added"; readonly after: T }
  | { readonly of: "removed"; readonly before: T }
  | { readonly of: "changed"; readonly before: T; readonly after: T };

/**
 * 两串单位对齐：`key` 一样的按 LCS 对上（`same`）；两个对上的之间剩下的那一截，删掉的那几个按先后去找后面第一个 `pairs` 认得上的加上的，
 * 认上了是 `changed`（中间跳过的那几个加上的照先后是 `added`），认不上是 `removed`。
 *
 * 次序：一截里按改完之后的先后摆，整块删掉的摆在它原来后面那一个的前面——读下来同原文一样先后。
 */
export function alignUnits<T>(
  before: readonly T[],
  after: readonly T[],
  key: (unit: T) => string,
  pairs: (was: T, now: T) => boolean,
): UnitOp<T>[] {
  const a = before.map(key);
  const b = after.map(key);
  // table[i][j]：a[i:] 和 b[j:] 最长公共子序列的长度。资料、描述多半几十块，表小。
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: UnitOp<T>[] = [];
  let removed: T[] = [];
  let added: T[] = [];
  const flush = () => {
    out.push(...pairGap(removed, added, pairs));
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush();
      out.push({ of: "same", before: before[i], after: after[j] });
      i += 1;
      j += 1;
    } else if (j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])) {
      added.push(after[j]);
      j += 1;
    } else {
      removed.push(before[i]);
      i += 1;
    }
  }
  flush();
  return out;
}

function pairGap<T>(removed: readonly T[], added: readonly T[], pairs: (was: T, now: T) => boolean): UnitOp<T>[] {
  const out: UnitOp<T>[] = [];
  let next = 0;
  for (const was of removed) {
    let hit = -1;
    for (let k = next; k < added.length; k += 1) {
      if (pairs(was, added[k])) {
        hit = k;
        break;
      }
    }
    if (hit === -1) {
      out.push({ of: "removed", before: was });
      continue;
    }
    for (; next < hit; next += 1) out.push({ of: "added", after: added[next] });
    out.push({ of: "changed", before: was, after: added[hit] });
    next = hit + 1;
  }
  for (; next < added.length; next += 1) out.push({ of: "added", after: added[next] });
  return out;
}

/** 两段字有多像：逐字比下来没动的字占两边字数的比例（`2 × 没动 / (前 + 后)`）。 */
export function likeness(before: string, after: string): number {
  if (before === "" && after === "") return 1;
  const same = diffText(before, after)
    .filter((part) => part.kind === "same")
    .reduce((sum, part) => sum + [...part.text].length, 0);
  return (2 * same) / ([...before].length + [...after].length);
}

/**
 * 一段字像到这个份上才算「同一块改过」，不到就是整块删掉 + 整块加上。0.4：改了几个词、补了半句都还认得出；整段重写（新旧两段只剩「的」
 * 「了」几个常用字凑上）逐字交错起来一句都读不出（同 `diff.ts` 的 `cardLayout` 判「整段都碎」那一条的理由），不如整块一红一绿。
 */
export const PAIR_LIKENESS = 0.4;

/** 一块的原文（记号在内）：只改了记号时比它。 */
function blockSource(block: MarkdownBlock): string {
  switch (block.kind) {
    case "heading":
      return `${"#".repeat(block.level)} ${block.text}`;
    case "para":
    case "quote":
    case "code":
      return block.lines.join("\n");
    default:
      return "";
  }
}

/** 一块画出来的字（逐字标比的是它）。 */
function blockPlain(block: MarkdownBlock): string {
  switch (block.kind) {
    case "heading":
      return fieldInlinePlain(block.text, false);
    case "para":
    case "quote":
      return fieldInlinePlain(block.lines.join("\n"), false);
    case "code":
      return block.lines.join("\n");
    default:
      return "";
  }
}

/** 同一种块才配；表格配表格、列表配列表（里面再按行、按项对）；别的要像到 `PAIR_LIKENESS`。 */
function pairBlocks(was: MarkdownBlock, now: MarkdownBlock): boolean {
  if (was.kind !== now.kind) return false;
  if (was.kind === "table" || was.kind === "list") return true;
  if (was.kind === "rule") return false;
  return likeness(blockPlain(was), blockPlain(now)) >= PAIR_LIKENESS;
}

/** 改了的那一块里逐字标什么：画出来的字不一样就比画出来的字；一样（只改了记号）就比原文。 */
export function blockChars(was: string, now: string, wasSource: string, nowSource: string): DiffPart[] {
  return was !== now || wasSource === nowSource ? diffText(was, now) : diffText(wasSource, nowSource);
}

export type BlockOp = UnitOp<MarkdownBlock>;

/** 两份原文按块对齐（`MarkdownBlockDiff` 画的就是它；测试按它看哪几块是什么）。 */
export function diffMarkdownBlocks(before: string, after: string): BlockOp[] {
  return alignUnits(markdownBlocks(before), markdownBlocks(after), (block) => JSON.stringify(block), pairBlocks);
}

/* ---------- 列表：按项 ---------- */

/** 列表摊平成一项一行（套在里面的那几项跟在它后面、记着第几层）。 */
export type ListRow = {
  readonly depth: number;
  /** 画在前面的那个记号：「•」「◦」「▪」、「3.」、任务的「☐」「☑」。 */
  readonly mark: string;
  /** 这一项的原文（续行、另起的一段用换行接上）。 */
  readonly text: string;
  /** 对齐用：层、有序无序、任务，不含序号——前面插一项，后面每一项的序号都变，按序号比就全成了「改了」。 */
  readonly key: string;
};

const BULLET_MARK = ["•", "◦", "▪"] as const;

export function listRows(list: MarkdownListBlock, depth = 0): ListRow[] {
  return list.items.flatMap((item, index) => {
    const mark =
      item.task !== null ? (item.task ? "☑" : "☐") : list.ordered ? `${list.start + index}.` : BULLET_MARK[Math.min(depth, BULLET_MARK.length - 1)];
    const text = item.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
    const own: ListRow = { depth, mark, text, key: `${depth}|${list.ordered ? "o" : "u"}|${item.task ?? "-"}|${text}` };
    return [own, ...item.parts.flatMap((part) => (part.kind === "list" ? listRows(part.list, depth + 1) : []))];
  });
}

export function diffListRows(before: MarkdownListBlock, after: MarkdownListBlock): UnitOp<ListRow>[] {
  return alignUnits(listRows(before), listRows(after), (row) => row.key, (was, now) =>
    was.depth === now.depth && likeness(fieldInlinePlain(was.text, false), fieldInlinePlain(now.text, false)) >= PAIR_LIKENESS,
  );
}

/* ---------- 表格：按行，改了的行逐格 ---------- */

type TableBlock = Extract<MarkdownBlock, { kind: "table" }>;

/**
 * 两行算不算同一行改过：**有一格（不空的）原样没动**就算——表格改一格，同一行别的格子都还在，这是最常见的那种；一格都对不上时，整行连起来
 * 像到 `PAIR_LIKENESS` 也算。
 */
export function sameRow(was: readonly string[], now: readonly string[]): boolean {
  if (was.some((cell, column) => cell !== "" && now[column] === cell)) return true;
  return likeness(was.map((cell) => fieldInlinePlain(cell, true)).join(" "), now.map((cell) => fieldInlinePlain(cell, true)).join(" ")) >= PAIR_LIKENESS;
}

export function diffTableRows(before: TableBlock, after: TableBlock): UnitOp<readonly string[]>[] {
  return alignUnits<readonly string[]>(before.rows, after.rows, (row) => row.join("\u0001"), sameRow);
}

/* ==========================================================================
 * 画法
 * ========================================================================== */

/** 逐字标的那几截（增删挂 `data-diff`，测试、e2e 按它数）。 */
function charParts(parts: readonly DiffPart[], faint: boolean): ReactNode {
  return parts.map((part, at) =>
    part.kind === "same" ? (
      <Fragment key={at}>{part.text}</Fragment>
    ) : (
      <span key={at} data-diff={part.kind} className={markClass(part.kind, faint)}>
        {markNewlines(part.text, part.kind)}
      </span>
    ),
  );
}

/** 一块整块增 / 删：照它的样子画，外面一层标色（删的划掉）。 */
function WholeBlock({ block, kind, first, faint }: { block: MarkdownBlock; kind: "added" | "removed"; first: boolean; faint: boolean }) {
  return (
    <div data-md-block={block.kind} data-md-diff={kind} data-diff={kind} className={`${fieldBlockGap(block, first)} ${markClass(kind, faint)} px-0.5`}>
      {renderFieldBlock(block, 0)}
    </div>
  );
}

function ChangedText({ was, now, faint }: { was: MarkdownBlock; now: MarkdownBlock; faint: boolean }) {
  const parts = charParts(blockChars(blockPlain(was), blockPlain(now), blockSource(was), blockSource(now)), faint);
  if (now.kind === "heading") {
    const { tag: Tag, className } = headingLook(now.level);
    return <Tag className={className}>{parts}</Tag>;
  }
  if (now.kind === "quote") return <blockquote className={QUOTE_CLASS}>{parts}</blockquote>;
  if (now.kind === "code") return <pre className={FIELD_CODE}>{parts}</pre>;
  return <p className="whitespace-pre-wrap">{parts}</p>;
}

function ListRowView({ row, children, kind, faint }: { row: ListRow; children: ReactNode; kind: UnitOp<ListRow>["of"]; faint: boolean }) {
  const whole = kind === "added" || kind === "removed";
  return (
    <div
      data-md-list-row={kind}
      data-diff={whole ? kind : undefined}
      className={`flex gap-2 ${whole ? `${markClass(kind, faint)} px-0.5` : ""}`}
      style={{ paddingLeft: `${row.depth * 1.25}em` }}
    >
      <span aria-hidden="true" className="w-[1.25em] shrink-0 select-none text-right text-(color:--c-a0958a)">
        {row.mark}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap">{children}</span>
    </div>
  );
}

/** 改了的那一份列表：一项一行（记号照原文：有序的写序号，无序的按层「•◦▪」，同画法那一份的三层点）。 */
function ChangedList({ was, now, faint }: { was: MarkdownListBlock; now: MarkdownListBlock; faint: boolean }) {
  const ops = diffListRows(was, now);
  return (
    <div className="space-y-0.5">
      {ops.map((op, at) => {
        if (op.of === "same") {
          return (
            <ListRowView key={at} row={op.after} kind="same" faint={faint}>
              {renderFieldInline(op.after.text, false)}
            </ListRowView>
          );
        }
        if (op.of === "added" || op.of === "removed") {
          const row = op.of === "added" ? op.after : op.before;
          return (
            <ListRowView key={at} row={row} kind={op.of} faint={faint}>
              {renderFieldInline(row.text, false)}
            </ListRowView>
          );
        }
        const parts = blockChars(fieldInlinePlain(op.before.text, false), fieldInlinePlain(op.after.text, false), op.before.text, op.after.text);
        return (
          <ListRowView key={at} row={op.after} kind="changed" faint={faint}>
            {charParts(parts, faint)}
          </ListRowView>
        );
      })}
    </div>
  );
}

function CellBody({ children }: { children: ReactNode }) {
  return <div className={`${TABLE_CELL_BODY} whitespace-pre-wrap`}>{children}</div>;
}

/** 一行格子。`was`：改了的那一行原来那几格（逐格比）；整行增删时是 `null`。 */
function TableRow({
  cells,
  was,
  kind,
  columns,
  head,
  faint,
}: {
  cells: readonly string[];
  was: readonly string[] | null;
  kind: UnitOp<unknown>["of"];
  columns: number;
  head: boolean;
  faint: boolean;
}) {
  const Cell = head ? "th" : "td";
  const whole = kind === "added" || kind === "removed";
  const look = head ? "bg-(color:--c-f2ede6) text-left font-medium text-(color:--c-3f4844)" : "text-left";
  return (
    <tr data-md-row={kind} className={whole ? markClass(kind, faint) : undefined}>
      {Array.from({ length: columns }, (_, column) => {
        const now = cells[column] ?? "";
        const old = was?.[column] ?? "";
        const changed = was !== null && old !== now;
        return (
          <Cell
            key={column}
            data-md-cell={changed ? "changed" : undefined}
            data-diff={whole ? kind : undefined}
            className={`${TABLE_CELL} ${look} ${kind === "removed" ? "line-through" : ""}`}
          >
            <CellBody>
              {changed
                ? charParts(blockChars(fieldInlinePlain(old, true), fieldInlinePlain(now, true), old, now), faint)
                : renderFieldInline(now, true)}
            </CellBody>
          </Cell>
        );
      })}
    </tr>
  );
}

/** 改了的那一张表：表头一行、数据行按行对齐，改了的那一行逐格比。列数取两边宽的那一边（少的那一边补空格子，同画法）。 */
function ChangedTable({ was, now, faint }: { was: TableBlock; now: TableBlock; faint: boolean }) {
  const columns = Math.max(was.head.length, now.head.length);
  const headSame = was.head.join("\u0001") === now.head.join("\u0001");
  const ops = diffTableRows(was, now);
  return (
    <div className="overflow-x-auto">
      <table className={FIELD_TABLE}>
        <thead>
          <TableRow cells={now.head} was={headSame ? null : was.head} kind={headSame ? "same" : "changed"} columns={columns} head faint={faint} />
        </thead>
        <tbody>
          {ops.map((op, at) =>
            op.of === "same" ? (
              <TableRow key={at} cells={op.after} was={null} kind="same" columns={columns} head={false} faint={faint} />
            ) : op.of === "changed" ? (
              <TableRow key={at} cells={op.after} was={op.before} kind="changed" columns={columns} head={false} faint={faint} />
            ) : (
              <TableRow
                key={at}
                cells={op.of === "added" ? op.after : op.before}
                was={null}
                kind={op.of}
                columns={columns}
                head={false}
                faint={faint}
              />
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

function ChangedBlock({ was, now, first, faint }: { was: MarkdownBlock; now: MarkdownBlock; first: boolean; faint: boolean }) {
  return (
    <div data-md-block={now.kind} data-md-diff="changed" className={fieldBlockGap(now, first)}>
      {now.kind === "table" && was.kind === "table" ? (
        <ChangedTable was={was} now={now} faint={faint} />
      ) : now.kind === "list" && was.kind === "list" ? (
        <ChangedList was={was} now={now} faint={faint} />
      ) : (
        <ChangedText was={was} now={now} faint={faint} />
      )}
    </div>
  );
}

/**
 * 两份 Markdown 原文按块比画出来（见文件头）。只读、没有写入口。字号、行距、字体由外面那一格给（同 `MarkdownField`）。
 *
 * `faint`：已处理那张卡压暗着（同 `markClass` 的 `faint`）。
 */
export function MarkdownBlockDiff({ before, after, faint = false }: { before: string; after: string; faint?: boolean }) {
  const ops = useMemo(() => diffMarkdownBlocks(before, after), [before, after]);
  return (
    <div data-md-diff-root="">
      {ops.map((op, at) => {
        const first = at === 0;
        if (op.of === "same") {
          return (
            <div key={at} data-md-block={op.after.kind} data-md-diff="same" className={fieldBlockGap(op.after, first)}>
              {renderFieldBlock(op.after, 0)}
            </div>
          );
        }
        if (op.of === "added") return <WholeBlock key={at} block={op.after} kind="added" first={first} faint={faint} />;
        if (op.of === "removed") return <WholeBlock key={at} block={op.before} kind="removed" first={first} faint={faint} />;
        return <ChangedBlock key={at} was={op.before} now={op.after} first={first} faint={faint} />;
      })}
    </div>
  );
}

