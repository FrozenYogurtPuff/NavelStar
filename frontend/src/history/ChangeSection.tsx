import { useEffect, useState } from "react";
import { ITEM_HISTORY, TAKE_BACK_ITEM } from "./itemTakeBack";
import {
  compareHistory,
  fetchHistoryChange,
  type Fetched,
  type HistoryChange,
  type HistoryChangeDetail,
  type HistoryComparison,
  type HistoryDiffPart,
} from "../api/writes";
import { markClass } from "../diff";
import { markNewlines } from "../diffMarks";
import { Caret } from "../ui";
import { CopyButton } from "../CopyButton";
import {
  changeBlocks,
  ENTRY_UNCHANGED,
  entryName,
  fieldCopyText,
  fieldViews,
  foldDiff,
  gapText,
  type ChangeDirection,
} from "./historyChanges";
import { failedLine, reasonOf } from "./versions";

/**
 * 详情里「改了什么」那一节（H2b）：取两份之间的清单（`GET /history/compare`），按类分块、块内一条一行全部摊开；点一行
 * 就地展开，取那一条的前后（`GET /history/compare/entry`）。
 *
 * **判断不在这里**，在 `historyChanges.ts`（分块、动词、每一格怎么说、长段怎么折）。这个文件只取数、把答案画出来。
 *
 * 逐字对照**只画后端给的 `diff`**（`markClass` 那两种底色），这里不 import `diffChars`：前端那一份过 4000² 就整段标删
 * 整段标加（H2b 判据里那一条「两边都过 4000 字、只改了一个字」守的就是它）。
 */

/** 读取中的几条灰条，同列表那一块骨架的颜色。 */
function Bars({ count }: { count: number }) {
  const widths = ["w-56", "w-40", "w-48", "w-32"];
  return (
    <div aria-hidden="true" data-change-skeleton className="mt-3 space-y-2.5">
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className={`h-3 ${widths[index % widths.length]} rounded bg-(color:--c-ece5dc) motion-safe:animate-pulse`}
        />
      ))}
    </div>
  );
}

/** 一格长文字的逐字对照。没变的长段先折起来（`foldDiff`），「展开全文」摊开。 */
function DiffText({ parts }: { parts: HistoryDiffPart[] }) {
  const [whole, setWhole] = useState(false);
  const { pieces, folded } = foldDiff(parts);
  const shown = whole
    ? parts.map((part) => ({ shape: "text" as const, text: part.text, kind: part.kind }))
    : pieces;
  return (
    <div className="mt-1">
      <p
        data-entry-diff
        className="whitespace-pre-wrap break-words font-serif text-[15px] leading-7 text-(color:--c-5a5149)"
      >
        {shown.map((piece, index) =>
          piece.shape === "gap" ? (
            <span key={index} data-diff-gap className="mx-1 text-[12px] text-(color:--c-b3a89c)">
              {gapText(piece.characters)}
            </span>
          ) : (
            <span key={index} className={markClass(piece.kind)}>
              {markNewlines(piece.text, piece.kind)}
            </span>
          ),
        )}
      </p>
      {folded && (
        <button
          type="button"
          onClick={() => setWhole(!whole)}
          className="mt-1 rounded-md px-1.5 py-0.5 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-f5f1eb)"
        >
          {whole ? "只看修改的部分" : "展开全文"}
        </button>
      )}
    </div>
  );
}

/** 一条的每一格前后（比对点开的那一条、「只拿回这一样」确认框里会变什么，`fieldViews`）。 */
export function DetailFields({ detail }: { detail: HistoryChangeDetail }) {
  return (
    <>
      {fieldViews(detail).map((view) => (
          <div key={view.key} data-field-view className="py-1.5">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 text-[11px] text-(color:--c-978c82)">
                {view.label}
                {view.shape === "diff" && view.delta !== null && (
                  <span className="tabular-nums"> · {view.delta}</span>
                )}
              </div>
              <CopyButton text={() => fieldCopyText(view)} label={`复制${view.label}`} className="-my-1.5 -mr-1.5" />
            </div>
            {view.shape === "diff" ? (
              <DiffText parts={view.parts} />
            ) : (
              <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-6 text-(color:--c-3f3934)">
                {view.before === null ? (
                  <span className="text-(color:--c-978c82)">（没有）</span>
                ) : (
                  <span className={view.after === null ? "" : "text-(color:--c-8d8277)"}>{view.before}</span>
                )}
                <span className="mx-1.5 text-(color:--c-978c82)">→</span>
                {view.after === null ? (
                  <span className="text-(color:--c-978c82)">（没有）</span>
                ) : (
                  <span>{view.after}</span>
                )}
              </p>
            )}
          </div>
        ))}
    </>
  );
}

/**
 * 点开的那一条：每一格的前后。每一格抬头那一行右边一颗「复制」，复制这一格改完以后的样子（`fieldCopyText`，单子 order-fe-copy-everywhere 第 6 条）。
 * 历史页「单项」那一半每一格的逐字对照也是它（`ItemHistoryPage.tsx`，那一份和整串里紧挨着的上一份比）——~~只收一条 `HistoryChange`~~，收类和 id 就够。
 */
export function EntryDetail({ from, to, kind, id }: { from: string; to: string; kind: HistoryChange["kind"]; id: string }) {
  const [load, setLoad] = useState<Fetched<HistoryChangeDetail> | null>(null);
  useEffect(() => {
    let live = true;
    void fetchHistoryChange(from, to, kind, id).then((answer) => {
      if (live) setLoad(answer);
    });
    return () => {
      live = false;
    };
  }, [from, to, kind, id]);

  return (
    <div
      data-entry-detail={`${kind}:${id}`}
      className="mb-2 ml-1 rounded-lg border border-(color:--c-ece5dc) bg-white/70 px-3 py-2"
    >
      {load === null && <Bars count={2} />}
      {load !== null && !load.ok && (
        <p className="py-1 text-[13px] leading-6 text-(color:--c-9a5a00)">
          {failedLine("读取修改内容失败：", reasonOf(load.failure))}
        </p>
      )}
      {load !== null && load.ok && load.value.change === "unchanged" && (
        <p className="py-1 text-[13px] text-(color:--c-a1968b)">{ENTRY_UNCHANGED}</p>
      )}
      {load !== null && load.ok && load.value.change !== "unchanged" && <DetailFields detail={load.value} />}
    </div>
  );
}

/**
 * 一节「改了什么」。`from` / `to` 由调用点定（这一份相比上一份、「当前」自最近一份以来、「和当前比」三种），方向只决定
 * 动词。`onChapterOpened`：点开了一章正文——面板底部的「只拿回这一章」跟着它走（只在看一份存下的东西时给）。
 */
export function ChangeSection({
  from,
  to,
  direction,
  title,
  emptySentence,
  onChapterOpened,
  filter = null,
  onTakeBack,
  onItemHistory,
}: {
  from: string;
  to: string;
  direction: ChangeDirection;
  title: string;
  emptySentence: string;
  onChapterOpened?: (chapter: { id: string; label: string } | null) => void;
  /** 比对清单的筛选（单 31 第二步 ③，后端筛）；`null` = 不筛。 */
  filter?: { readonly q: string; readonly change: readonly string[]; readonly kinds: readonly string[] } | null;
  /** 点开的那一条「只拿回这一样」（单 31 第二步 ②，只在看一份存下的东西时给）。 */
  onTakeBack?: (change: HistoryChange) => void;
  /** 点开的那一条「这一样的历史」（单 31 第二步 ③）。 */
  onItemHistory?: (change: HistoryChange) => void;
}) {
  const [load, setLoad] = useState<Fetched<HistoryComparison> | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let live = true;
    setLoad(null);
    setOpen(new Set());
    void compareHistory(from, to, filter ?? {}).then((answer) => {
      if (live) setLoad(answer);
    });
    return () => {
      live = false;
    };
    // 筛选按内容认（每次渲染一个新对象）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, filter?.q, filter?.change.join(","), filter?.kinds.join(",")]);

  const toggle = (key: string, change: HistoryChange) => {
    const next = new Set(open);
    const opening = !next.has(key);
    if (opening) next.add(key);
    else next.delete(key);
    setOpen(next);
    if (change.kind !== "chapter" || onChapterOpened === undefined) return;
    if (opening) {
      onChapterOpened({ id: change.id, label: entryName(change.kind, change.number, change.name) });
      return;
    }
    // 收起的是跟着底部那颗按钮的那一章：换成还开着的另一章，没有就交回去。
    const stillOpen = load?.ok === true
      ? load.value.changes.find(
          (item) => item.kind === "chapter" && next.has(`${item.kind}:${item.id}`),
        )
      : undefined;
    onChapterOpened(
      stillOpen === undefined
        ? null
        : { id: stillOpen.id, label: entryName(stillOpen.kind, stillOpen.number, stillOpen.name) },
    );
  };

  return (
    <section aria-label={title} data-change-section={direction} className="mt-6">
      <h4 className="text-[12px] font-semibold text-(color:--c-766b60)">{title}</h4>
      {load === null && <Bars count={4} />}
      {load !== null && !load.ok && (
        <p className="mt-3 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
          {failedLine("比较失败：", reasonOf(load.failure))}
        </p>
      )}
      {load !== null && load.ok && load.value.changes.length === 0 && (
        <p className="mt-3 text-[13px] text-(color:--c-a1968b)">{emptySentence}</p>
      )}
      {load !== null &&
        load.ok &&
        changeBlocks(load.value, direction).map((block) => (
          <div key={block.kind} data-change-block={block.kind} className="mt-4">
            <div className="flex items-baseline gap-2 border-b border-(color:--c-ece5dc) pb-1.5">
              <span className="text-[12px] font-semibold text-(color:--c-5c554e)">{block.heading}</span>
              <span className="text-[11px] tabular-nums text-(color:--c-978c82)">{block.rows.length}</span>
            </div>
            <ul>
              {block.rows.map((row) => {
                const expanded = open.has(row.key);
                return (
                  <li key={row.key}>
                    {/*
                      那一行：点开 / 收起，右边一颗「此项历史 ›」（作者 11-15 批的历史页：切到单项、选中那一样）——~~点开以后才有「此项历史」~~，不点开也看得见。
                      两颗是兄弟，不套：按钮里不能套按钮。
                    */}
                    <div className="flex items-baseline gap-2">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      data-change-row={row.key}
                      onClick={() => toggle(row.key, row.change)}
                      className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-1 py-1.5 text-left text-[13px] transition hover:bg-(color:--c-f5f1eb)"
                    >
                      <span className="shrink-0 self-center text-(color:--c-b3a89c)">
                        <Caret open={expanded} />
                      </span>
                      {row.verb !== null && (
                        <span className="shrink-0 text-[12px] text-(color:--c-8d8277)">{row.verb}</span>
                      )}
                      <span className="min-w-0 truncate text-(color:--c-3f3934)">{row.label}</span>
                      {row.meta !== null && (
                        <span className="min-w-0 shrink truncate text-[12px] tabular-nums text-(color:--c-978c82)">
                          · {row.meta}
                        </span>
                      )}
                    </button>
                    {onItemHistory !== undefined && (
                      <button
                        type="button"
                        data-item-history={row.key}
                        onClick={() => onItemHistory(row.change)}
                        className="shrink-0 rounded-md px-1.5 py-1 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-f7f3ec)"
                      >
                        {ITEM_HISTORY} ›
                      </button>
                    )}
                    </div>
                    {expanded && <EntryDetail from={from} to={to} kind={row.change.kind} id={row.change.id} />}
                    {expanded && onTakeBack !== undefined && (
                      <div className="mb-2 ml-1 flex flex-wrap gap-2">
                        <button
                          type="button"
                          data-take-back-item={row.key}
                          onClick={() => onTakeBack(row.change)}
                          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
                        >
                          {TAKE_BACK_ITEM}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
    </section>
  );
}
