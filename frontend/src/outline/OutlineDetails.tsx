import { useEffect, useState } from "react";
import {
  derivedTextRefs,
  derivedTimeRange,
  nodeMention,
  spanLabel,
  spanMention,
  subtreeOutsideOwn,
  subtreeTimeOutsideOwn,
  timeAt,
  timeNodeById,
  timeTitle,
} from "../model";
import { useSession } from "../session";
import type { NarrativePoint, PlanNode, Work } from "../types";
import { Chevron, Glyph } from "../ui";
import { usePicker } from "../variants/PickerHost";
import { DERIVED, REFS_TAG, TIME_TAG } from "./look";
import type { DetailsEdit } from "./OutlineWorkbench";

/**
 * 大纲右边的节点详情（第二版，作者 10-06：「适当优化节点详情部分，使其适配现在的UI设计」）。
 *
 * 和原来那一栏（`VariantA` 的 `PlanDetails`）比：
 *
 * - **头上一行「线 · 编号」代替「所属线」那一格**：大纲里本来就分着线，单独占一格说一遍是重复；编号和大纲那一行对得上。
 * - **标题直接改**，衬线、不带框，悬停 / 聚焦才见一道下划线——和大纲里点进标题就改是一个手感。
 * - **那一框叫「摘要」**（作者定的词；原来叫「节点正文」，屏幕上一样东西两个名字）。框随字长高。
 * - **对应时间、对应正文是和大纲同一种小签**（`look.ts`）：琥珀底的时间、灰青底的正文；取自子节点的压淡。点时间那枚换时间点，点正文
 *   那枚跳到正文；删一处在小签上悬停才露出 ×。
 * - 时间点的说明从一张大卡收成小签底下一行小字。
 * - 计划检查照旧（有才出现，折着）。
 *
 * 没搬：live mode 那几处画 diff 的分支（原型不做 live，正式版接回来）。写入走 `edit`（原型里是页面内存那一份）。
 */
export function OutlineDetails({
  work,
  node,
  number,
  edit,
  onDelete,
}: {
  work: Work;
  node: PlanNode;
  /** 大纲上那一行的编号（1.1.2）。 */
  number: string;
  edit: DetailsEdit;
  onDelete: (node: PlanNode) => void;
}) {
  const session = useSession();
  const locked = session.liveLocked;
  const openPicker = usePicker();
  const [refEditorOpen, setRefEditorOpen] = useState(false);
  const [rangeMode, setRangeMode] = useState(false);
  const [draftFrom, setDraftFrom] = useState<NarrativePoint | null>(null);
  const [draftTo, setDraftTo] = useState<NarrativePoint | null>(null);
  const [checksOpen, setChecksOpen] = useState(false);
  useEffect(() => {
    setRefEditorOpen(false);
    setRangeMode(false);
    setDraftFrom(null);
    setDraftTo(null);
    setChecksOpen(false);
  }, [node.id]);

  const line = work.lines.find((one) => one.id === node.lineId);
  const refs = derivedTextRefs(work, node.id);
  const range = derivedTimeRange(work, node.id);
  const point = node.timePointId === null ? undefined : timeNodeById(work, node.timePointId);
  const timeText =
    range === null ? null : range.from === range.to ? timeTitle(work, range.from) : `${timeTitle(work, range.from)} – ${timeTitle(work, range.to)}`;
  // 同原来那一栏：「计划检查」不叫冲突，每条点名谁越了界（理由写在 `PlanDetails` 那一段）。
  const checks = [
    ...subtreeOutsideOwn(work, node.id).map(
      (entry) =>
        `子节点 ${nodeMention(work, entry.node.id)}范围包含正文${entry.spans.map((span) => spanMention(work, span)).join("、")}，超出当前节点范围`,
    ),
    ...subtreeTimeOutsideOwn(work, node.id).map((entry) =>
      entry.kind === "self"
        ? `本节点对应时间是「${timeTitle(work, node.timePointId)}」，但第 ${entry.place} 处对应正文落在「${timeTitle(work, entry.timePointId)}」`
        : `本节点对应时间是「${timeTitle(work, node.timePointId)}」，但子节点 ${nodeMention(work, entry.node.id)}落在「${timeTitle(work, entry.timePointId)}」`,
    ),
  ];
  const pickTime = () => {
    if (locked) return;
    openPicker({ kind: "time", title: "选择对应时间", current: node.timePointId, onPick: (id) => edit.updateNode(node.id, { timePointId: id }) });
  };
  const pickChapter = (title: string, current: NarrativePoint | null, onPick: (point: NarrativePoint) => void) =>
    openPicker({ kind: "chapter", title, current, onPick });
  const toggleRefEditor = () => {
    setDraftFrom(null);
    setDraftTo(null);
    setRangeMode(false);
    setRefEditorOpen((open) => !open);
  };
  const label = "text-[12px] tracking-[0.04em] text-[#a0958a]";

  return (
    <aside aria-label="节点详情" className="flex flex-col">
      <header className="flex items-center gap-1.5 text-[12px] text-[#a0958a]">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: line?.color ?? "#9a8f84" }} />
        <span className="min-w-0 truncate">{line?.title ?? "故事线"}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">{number}</span>
        <button
          type="button"
          onClick={() => onDelete(node)}
          className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12.5px] text-[#a0524a] transition hover:bg-[#f6e3df]"
        >
          删除
        </button>
      </header>

      <input
        aria-label="节点标题"
        readOnly={locked}
        value={node.title}
        placeholder="新节点"
        onChange={(event) => {
          if (locked) return;
          edit.updateNode(node.id, { title: event.target.value });
        }}
        className="mt-1.5 w-full border-b border-transparent bg-transparent pb-1 font-serif text-[24px] leading-tight text-[#2d3733] outline-none transition placeholder:text-[#c7bbae] hover:border-[#e6ddd2] focus:border-[#d2ad6b]"
      />

      <label className="mt-4 block">
        <span className={label}>摘要</span>
        <textarea
          aria-label="摘要"
          readOnly={locked}
          value={node.body}
          placeholder="写几句摘要……"
          onChange={(event) => {
            if (locked) return;
            edit.updateNode(node.id, { body: event.target.value });
          }}
          className="mt-1.5 block min-h-[76px] w-full resize-none rounded-xl bg-[#faf6ef] px-3 py-2 text-[14px] leading-6 text-[#5a5048] outline-none ring-1 ring-[#ebe2d6] transition [field-sizing:content] placeholder:text-[#c2b5a7] focus:bg-white focus:ring-[#d2ad6b]"
        />
      </label>

      {checks.length > 0 && (
        <div className="mt-4 rounded-xl bg-[#fbf0d9] ring-1 ring-[#ecd8bd]">
          <button
            type="button"
            aria-expanded={checksOpen}
            onClick={() => setChecksOpen((open) => !open)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-[12px] text-[#8b6c42]"
          >
            <span>计划检查 · {checks.length}</span>
            <Chevron open={checksOpen} className="text-[#aa9a89]" />
          </button>
          {checksOpen && (
            <div className="space-y-2 px-3 pb-3">
              {checks.map((check, index) => (
                <p key={`${index}-${check}`} data-testid="plan-check" className="text-[12px] leading-4 text-[#8b6c42]">
                  {check}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mt-5 space-y-5 border-t border-[#ece4d9] pt-4">
        <section>
          <div className={label}>{node.textRefs.length >= 2 ? "默认对应时间" : "对应时间"}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label="对应时间"
              onClick={pickTime}
              className={`${TIME_TAG} h-7 gap-1.5 px-2 text-[13px] ring-1 ring-transparent transition hover:ring-[#d9b77a] ${node.timePointId === null && range !== null ? DERIVED : ""}`}
            >
              <Glyph name="clock" className="text-[11px]" />
              <span className="truncate">{node.timePointId !== null ? timeTitle(work, node.timePointId) : "未指定"}</span>
              <Chevron className="!h-3 !w-3 opacity-60" />
            </button>
            {node.timePointId === null && range !== null && timeText !== null && (
              <span className="text-[12px] text-[#a0958a]">取自子节点：{timeText}</span>
            )}
          </div>
          {point?.description ? <p className="mt-1.5 text-[12px] leading-5 text-[#9b8f84]">{point.description}</p> : null}
        </section>

        <section>
          <div className="flex items-center justify-between">
            <span className={label}>
              对应正文{refs.derived && refs.spans.length > 0 && <span className="ml-1 opacity-80">· 取自子节点</span>}
            </span>
            <button type="button" onClick={toggleRefEditor} className="text-[12.5px] text-[#9a5a00] transition hover:text-[#7a4700]">
              {refEditorOpen ? "收起" : "＋ 添加"}
            </button>
          </div>
          <div data-text-refs="" className="mt-1.5 flex flex-wrap gap-1.5">
            {refs.spans.map((span, index) => {
              const own = refs.derived ? undefined : node.textRefs[index];
              return (
                <span
                  key={`${span.from.chapterId}-${span.from.beatId}-${index}`}
                  data-text-ref={own?.id}
                  className={`${REFS_TAG} group h-7 gap-1.5 pl-2 pr-1 text-[13px] ${refs.derived ? DERIVED : ""}`}
                >
                  <Glyph name="file" className="text-[11px]" />
                  {/* 第几处（「第 N 处对应时间」「删除第 N 处」说的就是这个数），只有一处也印。 */}
                  <span className="tabular-nums opacity-60">{index + 1}.</span>
                  <button
                    type="button"
                    aria-label={`跳转到第 ${index + 1} 处对应正文`}
                    title="到正文里看这一处"
                    onClick={() => session.openWritingAt(span.from)}
                    className="min-w-0 truncate text-left hover:underline"
                  >
                    {spanLabel(work, span)}
                  </button>
                  {own !== undefined && node.textRefs.length >= 2 && (
                    <button
                      type="button"
                      aria-label={`第 ${index + 1} 处对应时间`}
                      onClick={() => {
                        if (locked) return;
                        openPicker({
                          kind: "time",
                          title: `选择第 ${index + 1} 处的对应时间`,
                          current: own.timePointId,
                          onPick: (id) => edit.updateTextRef(node.id, own.id, { timePointId: id }),
                        });
                      }}
                      className="rounded bg-white/70 px-1 text-[11.5px] text-[#7d8f8a] hover:text-[#3f5752]"
                    >
                      {own.timePointId ? timeTitle(work, own.timePointId) : `${timeTitle(work, timeAt(work, node, own))}（继承）`}
                    </button>
                  )}
                  {own !== undefined && (
                    <button
                      type="button"
                      aria-label={`删除第 ${index + 1} 处对应正文`}
                      onClick={() => {
                        if (locked) return;
                        edit.removeTextRef(node.id, own.id);
                      }}
                      className="grid h-5 w-5 place-items-center rounded text-[#9a6a62] opacity-0 transition hover:bg-white focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
            {refs.spans.length === 0 && <span className="text-[13px] text-[#b3a89c]">还没有对应正文</span>}
          </div>
          {refEditorOpen && (
            <div className="mt-3 space-y-2 rounded-xl bg-[#faf6ef] p-3 ring-1 ring-[#ebe2d6]">
              <div className="flex items-center justify-between">
                <span className={label}>新增一处对应正文</span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[#8d8176]">
                  <input
                    type="checkbox"
                    checked={rangeMode}
                    onChange={(event) => {
                      const on = event.target.checked;
                      setRangeMode(on);
                      setDraftTo(on ? draftTo ?? draftFrom : null);
                    }}
                    className="accent-[#b87819]"
                  />
                  选取范围
                </label>
              </div>
              {(rangeMode
                ? ([
                    ["起点", draftFrom, (point: NarrativePoint) => { setDraftFrom(point); if (!draftTo) setDraftTo(point); }],
                    ["终点", draftTo, (point: NarrativePoint) => setDraftTo(point)],
                  ] as const)
                : ([["位置", draftFrom, (point: NarrativePoint) => setDraftFrom(point)]] as const)
              ).map(([which, value, onPick]) => (
                <button
                  type="button"
                  key={which}
                  aria-label={`选择对应正文${which}`}
                  onClick={() => pickChapter(`选择对应正文${which}`, value, onPick)}
                  className="flex w-full items-center gap-2 rounded-lg bg-white px-3 py-2 text-left text-[13px] ring-1 ring-[#e4ddd5] transition hover:ring-[#c69745]"
                >
                  <span className="shrink-0 text-[#a0958a]">{which}</span>
                  <span className={`min-w-0 flex-1 truncate ${value ? "text-[#504840]" : "text-[#b0a498]"}`}>
                    {value ? spanLabel(work, { from: value, to: value }) : "选择章节或节拍"}
                  </span>
                  <Chevron className="text-[#a79b8d]" />
                </button>
              ))}
              <div className="flex gap-2">
              <button
                type="button"
                onClick={toggleRefEditor}
                className="rounded-lg bg-white px-3 py-2 text-[12.5px] text-[#756b62] ring-1 ring-[#e4ddd5] transition hover:ring-[#c69745]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!draftFrom || (rangeMode && !draftTo)}
                onClick={() => {
                  if (locked || !draftFrom) return;
                  edit.addTextRef(node.id, { from: draftFrom, to: rangeMode ? draftTo ?? draftFrom : draftFrom });
                  setRefEditorOpen(false);
                }}
                className="flex-1 rounded-lg bg-[#172c2a] py-2 text-[12.5px] text-[#f6e7b0] transition hover:bg-[#22403c] disabled:opacity-40"
              >
                添加对应正文
              </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
