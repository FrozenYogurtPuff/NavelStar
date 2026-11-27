import { Fragment, useEffect, useState } from "react";
import { useDataColor } from "../theme/dataColor";
import { DIFF_SIDE, markClass } from "../diff";
import { isEmptyValue } from "../fieldTemplates";
import { PLAN_NODE_HISTORY, requestItemHistory } from "../history/itemHistoryRequest";
import { ghostsAfter, liveFieldsOf, liveValueOf } from "../liveShadow";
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
import type { FieldDef, FieldValue, NarrativePoint, PlanNode, Work } from "../types";
import { Chevron, Glyph } from "../ui";
import { liveAddedWord, LiveCell, liveChangedLabel, LiveCharDiff, liveGhostTone, LiveHit, liveMarkClass, liveMarkLabel, useLiveRecalled } from "../variants/liveShadowUi";
import { OptionPicker, usesOptionPicker } from "../variants/OptionPicker";
import { usePicker } from "../variants/PickerHost";
import { refShadowOf, type LiveNodeAdd } from "./liveOutline";
import { DERIVED, REFS_TAG, TIME_TAG } from "./look";
import { NodeFieldTags } from "./NodeFieldTags";
import type { DetailsEdit } from "./OutlineWorkbench";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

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
 * live mode（正式版第二步，从原来那一栏搬回来）：这一栏画它显示的那几格的全文对比——摘要那一框整段 diff（`plan.node.body`），对应正文
 * 那几枚加的绿影、删的罩红、改的那一枚原地逐字（`plan.node.ref.*`）；标题那一格逐字、对应时间那枚小签旧的划掉新的绿（`plan.node.fields`，
 * 作者 10-07）。写入走 `edit`（中间过一道撤回记账和 live 只读）。
 *
 * **字段**（C2 B 步，作者 10-10）：节点所在那条线有节点模板时，一格一行改值（`NodeFieldValues`，写入走 `edit.setFieldValues`）；没有模板
 * 说一句「这条线还没有节点模板」、旁边一颗打开故事线设置（`onLineSettings`）。
 */
export function OutlineDetails({
  work,
  node,
  number,
  edit,
  onDelete,
  onLineSettings,
}: {
  work: Work;
  node: PlanNode;
  /** 大纲上那一行的编号（1.1.2）。 */
  number: string;
  edit: DetailsEdit;
  onDelete: (node: PlanNode) => void;
  /** 打开这条线的设置（作用描述、节点模板，`StoryLineSettings`）。 */
  onLineSettings: (lineId: string) => void;
}) {
  // 这一页只能看（单子 order-fix-readonly-import）：判锁的那几颗按钮灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const session = useSession();
  // 线色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`）。
  const shownData = useDataColor();
  const locked = session.writeLocked;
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

  /** live 正看着的那一条要是改这个节点的摘要，它的前后；画在摘要那一框里。 */
  const liveBody = liveValueOf(session.liveLayers, node.id);
  /** 改标题 / 改时间（`plan.node.fields`）：这两格原地画。 */
  const liveFields = liveFieldsOf(session.liveLayers, node.id);
  const liveTitle = liveFields.find((one) => one.key === "title");
  const liveTime = liveFields.find((one) => one.key === "timePointId");
  /** live 正看着的那一条在这个节点的对应正文那一组上画什么。只画节点**自己**的那几段：「取自子节点」那几段是下层节点的。 */
  const refShadow = refShadowOf(work, node, session.liveLayers);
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
  const label = "text-[12px] tracking-[0.04em] text-(color:--c-8d8277)";

  return (
    <aside aria-label="节点详情" className="flex flex-col">
      <header className="flex items-center gap-1.5 text-[12px] text-(color:--c-8d8277)">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: shownData(line?.color ?? "#9a8f84") }} />
        <span className="min-w-0 truncate">{line?.title ?? "故事线"}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">{number}</span>
        {/* 这个节点在各份历史存档里的样子（单 31 第二步 ③）：打开历史面板、右边直接摆它的历史，从那里「只拿回这一版」。 */}
        <button
          type="button"
          data-item-history-entry={`planNode:${node.id}`}
          onClick={() => requestItemHistory("planNode", node.id)}
          className="ml-auto inline-flex h-7 shrink-0 items-center rounded-lg px-2 text-[12.5px] text-(color:--c-8b5716) transition hover:bg-(color:--c-f7f3ec)"
        >
          {PLAN_NODE_HISTORY}
        </button>
        <button disabled={elsewhere} title={elsewhere ? elsewhereStep("删除这个节点") : undefined}
          type="button"
          onClick={() => onDelete(node)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[12.5px] text-(color:--c-a0524a) transition hover:bg-(color:--c-f6e3df)"
        >
          删除
        </button>
      </header>

      {/*
        改标题（`plan.node.fields`，作者 10-07）：标题那一格整格换成只读的逐字 diff（红删绿增，同大纲那一行）。不是框——画着影子时本来就打不
        进字，而且输入框里的字画不了删除线。
      */}
      {liveTitle !== undefined ? (
        <LiveHit className="mt-1.5 block w-full">
          <div data-live-node-title="" className="w-full whitespace-pre-wrap break-words border-b border-transparent pb-1 font-serif text-[24px] leading-tight text-(color:--c-2d3733)">
            <LiveCharDiff before={liveTitle.before} after={liveTitle.after} oneLine editable />
          </div>
        </LiveHit>
      ) : (
      <input
        aria-label="节点标题"
        readOnly={locked}
        value={node.title}
        placeholder="新节点"
        onChange={(event) => {
          if (locked) return;
          edit.updateNode(node.id, { title: event.target.value });
        }}
        className="mt-1.5 w-full border-b border-transparent bg-transparent pb-1 font-serif text-[24px] leading-tight text-(color:--c-2d3733) outline-none transition placeholder:text-(color:--c-c7bbae) hover:border-(color:--c-e6ddd2) focus:border-(color:--c-d2ad6b)"
      />
      )}

      <label className="mt-4 block">
        <span className={label}>摘要</span>
        {/*
          改摘要（`plan.node.body`，整格换一份）：这一框整块换成只读的红删绿增（同原来那一栏的正文框、资料卡正文），打不进字。按 `subject`
          认这个节点（`liveValueOf`）。
        */}
        {liveBody !== null ? (
          <LiveHit className="mt-1.5 block w-full">
            <div data-live-node-body="" className="min-h-[76px] w-full whitespace-pre-wrap break-words rounded-xl bg-(color:--c-faf6ef) px-3 py-2 text-[14px] leading-6 text-(color:--c-5a5048) ring-1 ring-(color:--c-ebe2d6)">
              <LiveCharDiff before={liveBody.before} after={liveBody.after} editable />
            </div>
          </LiveHit>
        ) : (
        <textarea
          aria-label="摘要"
          readOnly={locked}
          value={node.body}
          placeholder="写几句摘要……"
          onChange={(event) => {
            if (locked) return;
            edit.updateNode(node.id, { body: event.target.value });
          }}
          className="mt-1.5 block min-h-[76px] w-full resize-none rounded-xl bg-(color:--c-faf6ef) px-3 py-2 text-[14px] leading-6 text-(color:--c-5a5048) outline-none ring-1 ring-(color:--c-ebe2d6) transition [field-sizing:content] placeholder:text-(color:--c-c2b5a7) focus:bg-white focus:ring-(color:--c-d2ad6b)"
        />
        )}
      </label>

      {checks.length > 0 && (
        <div className="mt-4 rounded-xl bg-(color:--c-fbf0d9) ring-1 ring-(color:--c-ecd8bd)">
          <button
            type="button"
            aria-expanded={checksOpen}
            onClick={() => setChecksOpen((open) => !open)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-[12px] text-(color:--c-8b6c42)"
          >
            <span>计划检查 · {checks.length}</span>
            <Chevron open={checksOpen} className="text-(color:--c-978c82)" />
          </button>
          {checksOpen && (
            <div className="space-y-2 px-3 pb-3">
              {checks.map((check, index) => (
                <p key={`${index}-${check}`} data-testid="plan-check" className="text-[12px] leading-4 text-(color:--c-8b6c42)">
                  {check}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mt-5 space-y-5 border-t border-(color:--c-ece4d9) pt-4">
        {line !== undefined && (
          <section data-node-fields="">
            {/*
              有模板时抬头右边一颗「编辑模板」（作者 10-21：「模板还有字段在前端无法修改，只能ai改吗？」——入口找不到），点开同线抬头那颗齿轮
              同一个框（`onLineSettings`）。没模板的那一种照旧在底下那句话旁边（「设置节点模板」）。
            */}
            <div className="flex items-center justify-between gap-2">
              <div className={label}>字段</div>
              {line.fields.length > 0 && (
                <button
                  type="button"
                  onClick={() => onLineSettings(line.id)}
                  className="text-[12.5px] text-(color:--c-9a5a00) transition hover:text-(color:--c-7a4700)"
                >
                  编辑模板
                </button>
              )}
            </div>
            {line.fields.length === 0 ? (
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-(color:--c-8d8277)">
                这条线还没有节点模板
                <button
                  type="button"
                  onClick={() => onLineSettings(line.id)}
                  className="text-[12.5px] text-(color:--c-9a5a00) transition hover:text-(color:--c-7a4700)"
                >
                  设置节点模板
                </button>
              </p>
            ) : (
              <FieldValueRows fields={line.fields} values={node.fieldValues} locked={locked} onChange={(changes) => edit.setFieldValues(node.id, changes)} />
            )}
          </section>
        )}

        <section>
          <div className={label}>{node.textRefs.length >= 2 ? "默认对应时间" : "对应时间"}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改这个节点") : undefined}
              type="button"
              aria-label="对应时间"
              onClick={pickTime}
              className={`${TIME_TAG} h-7 gap-1.5 px-2 text-[13px] ring-1 ring-transparent transition hover:ring-(color:--c-d9b77a) ${node.timePointId === null && range !== null ? DERIVED : ""}`}
            >
              <Glyph name="clock" className="text-[11px]" />
              {liveTime !== undefined ? (
                // 改时间（`plan.node.fields`）：旧的划掉（红）、新的绿；清掉就只有旧的划掉，原来没有就只有新的。
                <LiveHit>
                  <span data-live-time="" className="flex items-center gap-1">
                    {liveTime.before !== "" && <span data-diff="removed" className={markClass("removed")}>{liveTime.before}</span>}
                    {liveTime.after !== "" && <span data-diff="added" className={markClass("added")}>{liveTime.after}</span>}
                  </span>
                </LiveHit>
              ) : (
                <span className="truncate">{node.timePointId !== null ? timeTitle(work, node.timePointId) : "未指定"}</span>
              )}
              <Chevron className="!h-3 !w-3 opacity-60" />
            </button>
            {node.timePointId === null && range !== null && timeText !== null && (
              <span className="text-[12px] text-(color:--c-a0958a)">取自子节点：{timeText}</span>
            )}
          </div>
          {point?.description ? <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-8d8277)">{point.description}</p> : null}
        </section>

        <section>
          <div className="flex items-center justify-between">
            <span className={label}>
              对应正文{refs.derived && refs.spans.length > 0 && <span className="ml-1 opacity-80">· 取自子节点</span>}
            </span>
            <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改这个节点") : undefined} type="button" onClick={toggleRefEditor} className="text-[12.5px] text-(color:--c-9a5a00) transition hover:text-(color:--c-7a4700)">
              {refEditorOpen ? "收起" : "＋ 添加"}
            </button>
          </div>
          {/*
            live 正看着的那一条要是改这个节点的对应正文（`plan.node.ref.*`）：加的那一段在它排到的位置画一枚绿影（加的都排在最后）；删的那一枚
            罩红、说「要删掉」；改的那一枚，起止那一格原地画前 → 后的逐字 diff，改的格不在这一枚上（只有一段时不摆对应时间）就补一句「改动」。
          */}
          <div data-text-refs="" className="mt-1.5 flex flex-wrap gap-1.5">
            {ghostsAfter(refShadow, null).map((ghost, at) => (
              <RefGhost key={`ref-head-${at}`} title={ghost.title} faint={ghost.faint} />
            ))}
            {refs.spans.map((span, index) => {
              const own = refs.derived ? undefined : node.textRefs[index];
              const mark = own === undefined ? undefined : refShadow.rows[own.id];
              const markLabel = liveMarkLabel(mark, session.liveRecalled !== null) ?? liveChangedLabel(mark, node.textRefs.length >= 2 ? ["span", "timePointId"] : ["span"]);
              const changed = mark?.of === "changed";
              const where = spanLabel(work, span);
              const jump = (
                <button
                  type="button"
                  aria-label={`跳转到第 ${index + 1} 处对应正文`}
                  // 字截了，鼠标停上去看全文：头一行是这一处的全称，第二行是原来那句「点了去哪」。
                  title={`${where}\n到正文里看这一处`}
                  onClick={() => session.openWritingAt(span.from)}
                  className={`min-w-0 text-left hover:underline ${changed ? "whitespace-normal" : "truncate"} ${mark?.of === "removed" ? "line-through decoration-(color:--c-b98686)" : ""}`}
                >
                  <LiveCell mark={mark} field="span">
                    {where}
                  </LiveCell>
                </button>
              );
              const when = own === undefined || node.textRefs.length < 2 ? null : own.timePointId ? timeTitle(work, own.timePointId) : `${timeTitle(work, timeAt(work, node, own))}（继承）`;
              const time = own !== undefined && when !== null && (
                <button disabled={elsewhere}
                  type="button"
                  aria-label={`第 ${index + 1} 处对应时间`}
                  // 放不下截了字时，鼠标停上去看全文。
                  title={elsewhere ? `${when}。${elsewhereStep("改对应时间")}` : when}
                  onClick={() => {
                    if (locked) return;
                    openPicker({
                      kind: "time",
                      title: `选择第 ${index + 1} 处的对应时间`,
                      current: own.timePointId,
                      onPick: (id) => edit.updateTextRef(node.id, own.id, { timePointId: id }),
                    });
                  }}
                  className={`rounded bg-white/70 px-1 text-[11.5px] text-(color:--c-7d8f8a) hover:text-(color:--c-3f5752) ${changed ? "" : "truncate"}`}
                >
                  <LiveCell mark={mark} field="timePointId">
                    {when}
                  </LiveCell>
                </button>
              );
              return (
                <Fragment key={`${span.from.chapterId}-${span.from.beatId}-${index}`}>
                <span
                  data-text-ref={own?.id}
                  data-live-mark={mark?.of}
                  // 浅的那几层：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`）。
                  data-live-faint={mark?.faint ? "" : undefined}
                  className={`${REFS_TAG} group gap-1.5 pl-2 pr-1 text-[13px] ${changed ? "min-h-7 py-0.5" : "h-7"} ${mark !== undefined ? liveMarkClass(mark) : ""} ${refs.derived ? DERIVED : ""}`}
                >
                  <Glyph name="file" className="text-[11px]" />
                  {/* 第几处（「第 N 处对应时间」「删除第 N 处」说的就是这个数），只有一处也印。 */}
                  <span className="tabular-nums opacity-60">{index + 1}.</span>
                  {/*
                    跳转、对应时间两颗放不下时谁先让（作者 10-13 交 CONTROL 定）：对应时间**永远一行**，先截跳转那颗的字，截到还露出头两个字
                    加「…」（`3em`：两个整字宽 + 一个省略号）；再不够才截对应时间。~~对应时间不截、放不下就折成两行~~（原来：34.5 高的字伸出
                    28 高的签、压到下一枚上）。

                    排法是一层两列的网格：对应时间那一列 `minmax(0, max-content)`、跳转那一列 `minmax(3em, 1fr)`——网格先把余下的宽给固定
                    上限的那一列（对应时间长到原样为止），`fr` 那一列只拿剩下的，所以两颗不会一起缩；挤到跳转只剩 `3em` 时，再缩的就只有对应
                    时间。flex 做不到这个先后（`flex-shrink` 按比例一起缩：跳转还没截到两个字，对应时间已经缩了、出了「…」）。

                    live 改了的那一枚照旧（两颗都能折行，改前改后要露全）。
                  */}
                  {time !== false && !changed ? (
                    <span className="grid grid-cols-[minmax(3em,1fr)_minmax(0,max-content)] items-center gap-1.5">
                      {jump}
                      {time}
                    </span>
                  ) : (
                    <>
                      {jump}
                      {time}
                    </>
                  )}
                  {markLabel !== undefined && <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px] text-(color:--c-7c6f63)">{markLabel}</span>}
                  {own !== undefined && (
                    <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改这个节点") : undefined}
                      type="button"
                      aria-label={`删除第 ${index + 1} 处对应正文`}
                      onClick={() => {
                        if (locked) return;
                        edit.removeTextRef(node.id, own.id);
                      }}
                      className="grid h-5 w-5 shrink-0 place-items-center rounded text-(color:--c-9a6a62) opacity-0 transition hover:bg-white focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      ×
                    </button>
                  )}
                </span>
                {own !== undefined &&
                  ghostsAfter(refShadow, own.id).map((ghost, at) => <RefGhost key={`ref-${own.id}-${at}`} title={ghost.title} faint={ghost.faint} />)}
                </Fragment>
              );
            })}
            {refs.spans.length === 0 && refShadow.ghosts.length === 0 && <span className="text-[13px] text-(color:--c-b3a89c)">还没有对应正文</span>}
          </div>
          {refEditorOpen && (
            <div className="mt-3 space-y-2 rounded-xl bg-(color:--c-faf6ef) p-3 ring-1 ring-(color:--c-ebe2d6)">
              <div className="flex items-center justify-between">
                <span className={label}>新增一处对应正文</span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-(color:--c-8d8176)">
                  <input
                    type="checkbox"
                    checked={rangeMode}
                    onChange={(event) => {
                      const on = event.target.checked;
                      setRangeMode(on);
                      setDraftTo(on ? draftTo ?? draftFrom : null);
                    }}
                    className="accent-(color:--c-b87819)"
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
                  className="flex w-full items-center gap-2 rounded-lg bg-white px-3 py-2 text-left text-[13px] ring-1 ring-(color:--c-e4ddd5) transition hover:ring-(color:--c-c69745)"
                >
                  <span className="shrink-0 text-(color:--c-a0958a)">{which}</span>
                  <span className={`min-w-0 flex-1 truncate ${value ? "text-(color:--c-504840)" : "text-(color:--c-b0a498)"}`}>
                    {value ? spanLabel(work, { from: value, to: value }) : "选择章节或节拍"}
                  </span>
                  <Chevron className="text-(color:--c-a79b8d)" />
                </button>
              ))}
              <div className="flex gap-2">
              <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改这个节点") : undefined}
                type="button"
                onClick={toggleRefEditor}
                className="rounded-lg bg-white px-3 py-2 text-[12.5px] text-(color:--c-756b62) ring-1 ring-(color:--c-e4ddd5) transition hover:ring-(color:--c-c69745)"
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
                className="flex-1 rounded-lg bg-(color:--c-172c2a) py-2 text-[12.5px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c) disabled:opacity-40"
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

/**
 * live 正看着「计划节点新增」那一条时的节点详情（作者 10-15：「故事线的节点详情仍然不会显示这个新增节点的内容」）：新节点还不在书里，照提议画
 * 一份（`liveNodeAddOf`），格子的排法照上面那一栏，**整份只读**——没有框、没有删除、没有「＋ 添加」，采纳了才算数（同大纲那一行绿影）。
 *
 * - 抬头：线（颜色、线名；同一轮里新添的线写那条提议里的名字）· 「提议新增」，不印编号（它还没排进书里）。
 * - 标题、摘要：从空到有的逐字 diff，整格绿（同改标题 / 改摘要那两格的画法，`data-live-node-title` / `data-live-node-body`）。摘要提议里是空的，
 *   就照新节点真建出来时那样摆一个空框。
 * - 上级：挂在谁底下（顶层说「顶层」）。同一轮里先新添、还没应用的那一个写「甲（还没应用）」（`pendingNames.ts` 的说法）。
 * - 字段：照它那条线的节点模板一格一行；填了的单选 / 多选画成绿的小标签（同大纲那一行，`NodeFieldTags`），任意值整段绿字，没填的「未填」。
 * - 对应时间、对应正文：提议里没有（`propose_plan_node` 的 add 不收），照新节点的样子空着。
 */
export function ProposedNodeDetails({ add }: { add: LiveNodeAdd }) {
  const label = "text-[12px] tracking-[0.04em] text-(color:--c-8d8277)";
  const recalled = useLiveRecalled();
  const shownData = useDataColor();
  return (
    // 整份是新版那一侧（这个节点还不在书里，`DIFF_SIDE.after`）：显示旧版时不画——旧版里没有这个节点。
    <aside aria-label="节点详情" data-live-node-add={add.id} className={`${DIFF_SIDE.after} flex flex-col`}>
      <header className="flex items-center gap-1.5 text-[12px] text-(color:--c-8d8277)">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: shownData(add.line.color ?? "#9a8f84") }} />
        <span className="min-w-0 truncate">{add.line.title}</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0 rounded bg-(color:--c-dff0e2) px-1.5 text-[11px] leading-[18px] text-(color:--c-2f6b41)">{liveAddedWord(recalled)}</span>
      </header>

      <LiveHit className="mt-1.5 block w-full">
        <div data-live-node-title="" className="w-full whitespace-pre-wrap break-words border-b border-transparent pb-1 font-serif text-[24px] leading-tight text-(color:--c-2d3733)">
          <LiveCharDiff before="" after={add.title} oneLine editable />
        </div>
      </LiveHit>

      <div className="mt-4 block">
        <span className={label}>摘要</span>
        {add.body !== "" ? (
          <LiveHit className="mt-1.5 block w-full">
            <div data-live-node-body="" className="min-h-[76px] w-full whitespace-pre-wrap break-words rounded-xl bg-(color:--c-faf6ef) px-3 py-2 text-[14px] leading-6 text-(color:--c-5a5048) ring-1 ring-(color:--c-ebe2d6)">
              <LiveCharDiff before="" after={add.body} editable />
            </div>
          </LiveHit>
        ) : (
          <textarea
            aria-label="摘要"
            readOnly
            value=""
            placeholder="写几句摘要……"
            className="mt-1.5 block min-h-[76px] w-full resize-none rounded-xl bg-(color:--c-faf6ef) px-3 py-2 text-[14px] leading-6 text-(color:--c-5a5048) outline-none ring-1 ring-(color:--c-ebe2d6) placeholder:text-(color:--c-c2b5a7)"
          />
        )}
      </div>

      <div className="mt-5 space-y-5 border-t border-(color:--c-ece4d9) pt-4">
        <section data-live-node-parent="">
          <div className={label}>上级</div>
          <p className="mt-1.5 text-[13px] text-(color:--c-5a5048)">{add.parent ?? "顶层"}</p>
        </section>

        <section data-node-fields="">
          <div className={label}>字段</div>
          {add.line.fields.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-(color:--c-b3a89c)">这条线还没有节点模板</p>
          ) : (
            <div className="mt-1.5 space-y-3">
              {add.line.fields.map((field) => {
                const value = add.values[field.id];
                return (
                  <div key={field.id} data-node-field={field.id}>
                    <div className="text-[12.5px] text-(color:--c-7d7268)">{field.name}</div>
                    {value === undefined || isEmptyValue(value) ? (
                      <p className="mt-1 text-[13px] text-(color:--c-b3a89c)">未填</p>
                    ) : field.type === "text" ? (
                      // 任意值那一格：整段绿字，不截（大纲那一行的小签截到 9 个字，详情要看全）。
                      <LiveHit className="mt-1 block">
                        <span data-live-field={field.name} className="whitespace-pre-wrap break-words text-[13.5px] text-(color:--c-5a5048)">
                          <LiveCharDiff before="" after={typeof value === "string" ? value : ""} oneLine editable />
                        </span>
                      </LiveHit>
                    ) : (
                      <NodeFieldTags
                        fields={[field]}
                        values={{}}
                        change={{ before: {}, after: { [field.id]: value }, faint: false }}
                        className="mt-1 flex-wrap"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section>
          <div className={label}>对应时间</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span aria-label="对应时间" className={`${TIME_TAG} h-7 gap-1.5 px-2 text-[13px]`}>
              <Glyph name="clock" className="text-[11px]" />
              <span className="truncate">未指定</span>
            </span>
          </div>
        </section>

        <section>
          <span className={label}>对应正文</span>
          <div data-text-refs="" className="mt-1.5 flex flex-wrap gap-1.5">
            <span className="text-[13px] text-(color:--c-b3a89c)">还没有对应正文</span>
          </div>
        </section>
      </div>
    </aside>
  );
}

/**
 * 节点详情里「字段」那一块（C2 B 步）：按这条线的节点模板次序，一格一行，名字在上、能改的在下。
 *
 * - **单选**：一排可点的选项，末尾一颗「未填」；点一个发 `{字段 id: 选项 id}`，点「未填」发 `null`（清掉那一格）。点已经选着的那一个不发。
 * - **多选**：一排可勾的选项（按选项表次序）；勾 / 取消发整格新数组——按选项表次序排好、只留选项表里有的（认不出的 id 发出去会被挡下）。
 * - **任意值**：单行输入，每一下都发（会话那一头是合并器，同标题、摘要）；清空 = 那一格没了。
 * - 读屏 / e2e 认它们：单选、多选那一组都是 `group`，名字是「字段 {字段名}」（单选不用 `radiogroup`：e2e 按 `group` 找，两种一个找法），
 *   里面每一颗按选项文字叫（单选 `radio`、多选 `checkbox`，`aria-checked`）；任意值那一格就叫字段名。用按钮不用藏起来的原生单选框：
 *   整颗看得见、点得到，浏览器自查不用绕。
 * - 值按字段 id 存、选项按 id 存。**不在模板里的格子（挪过线留下的）不摆**——只照模板走。
 * - 选中的那一颗和大纲那一行的选项小标签同一个紫（`NodeFieldTags`）：选上就是大纲上会出现的那一枚。
 * - 画着影子（`locked`）：照样摆，点不动、打不进（写入那一头 `edit.setFieldValues` 还有一道闸）。
 * - **选项多过 12 个**（期待卡 85、故事卡一百多）：单选、多选换成能搜的下拉框（`OptionPicker`，作者 10-21「选项多的单选、多选改成能搜的
 *   下拉框，这对所有字段都生效」），同设定卡那一格走同一个。外面那一层照旧是 `group`「字段 {字段名}」。门槛以内照旧一排按钮。
 */
function FieldValueRows({
  fields,
  values,
  locked,
  onChange,
}: {
  fields: readonly FieldDef[];
  values: Record<string, FieldValue>;
  locked: boolean;
  onChange: (changes: Record<string, FieldValue>) => void;
}) {
  return (
    <div className="mt-1.5 space-y-3">
      {fields.map((field) => (
        <div key={field.id} data-node-field={field.id}>
          <div className="text-[12.5px] text-(color:--c-7d7268)">{field.name}</div>
          <FieldValueControl field={field} value={values[field.id]} locked={locked} onChange={onChange} />
        </div>
      ))}
    </div>
  );
}

const CHOICE = "inline-flex min-h-7 items-center rounded-md px-2 py-0.5 text-[12.5px] ring-1 transition disabled:cursor-default";
const CHOICE_ON = "bg-(color:--c-ece5f1) text-(color:--c-5d4d72) ring-(color:--c-cbbbd9)";
const CHOICE_OFF = "bg-white text-(color:--c-6d635a) ring-(color:--c-e4ddd5) enabled:hover:ring-(color:--c-c9b9d6)";
/** 「未填」选着时是灰的：它不是一个值，不该和选项一个颜色。 */
const CHOICE_EMPTY = "bg-(color:--c-f3efea) text-(color:--c-8d8176) ring-(color:--c-e0d6c9)";

function FieldValueControl({
  field,
  value,
  locked,
  onChange,
}: {
  field: FieldDef;
  value: FieldValue | undefined;
  locked: boolean;
  onChange: (changes: Record<string, FieldValue>) => void;
}) {
  if (field.type === "text") {
    return (
      <input
        aria-label={field.name}
        readOnly={locked}
        value={typeof value === "string" ? value : ""}
        placeholder="未填"
        onChange={(event) => {
          if (locked) return;
          onChange({ [field.id]: event.target.value });
        }}
        className="mt-1 block w-full rounded-lg bg-(color:--c-faf6ef) px-2.5 py-1.5 text-[13.5px] text-(color:--c-5a5048) outline-none ring-1 ring-(color:--c-ebe2d6) transition placeholder:text-(color:--c-c2b5a7) focus:bg-white focus:ring-(color:--c-d2ad6b)"
      />
    );
  }
  if (usesOptionPicker(field)) {
    return (
      <div role="group" aria-label={`字段 ${field.name}`} className="mt-1">
        <OptionPicker
          field={field}
          value={value}
          locked={locked}
          label={field.name}
          look="node"
          onChange={(next) => {
            if (locked) return;
            onChange({ [field.id]: next });
          }}
        />
      </div>
    );
  }
  const known = new Set(field.options.map((option) => option.id));
  if (field.type === "single") {
    // 认不出的 id（不该有：删选项时值跟着清）当没填，同 `valueLabels`。
    const chosen = typeof value === "string" && known.has(value) ? value : null;
    const pick = (next: string | null) => {
      if (locked || next === chosen) return;
      onChange({ [field.id]: next });
    };
    return (
      <div role="group" aria-label={`字段 ${field.name}`} className="mt-1 flex flex-wrap gap-1.5">
        {field.options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={chosen === option.id}
            disabled={locked}
            onClick={() => pick(option.id)}
            className={`${CHOICE} ${chosen === option.id ? CHOICE_ON : CHOICE_OFF}`}
          >
            {option.label}
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={chosen === null}
          disabled={locked}
          onClick={() => pick(null)}
          className={`${CHOICE} ${chosen === null ? CHOICE_EMPTY : CHOICE_OFF}`}
        >
          未填
        </button>
      </div>
    );
  }
  const chosen = new Set(Array.isArray(value) ? value.filter((id) => known.has(id)) : []);
  const toggle = (id: string) => {
    if (locked) return;
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ [field.id]: field.options.map((option) => option.id).filter((one) => next.has(one)) });
  };
  return (
    <div role="group" aria-label={`字段 ${field.name}`} className="mt-1 flex flex-wrap gap-1.5">
      {field.options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="checkbox"
          aria-checked={chosen.has(option.id)}
          disabled={locked}
          onClick={() => toggle(option.id)}
          className={`${CHOICE} ${chosen.has(option.id) ? CHOICE_ON : CHOICE_OFF}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * 对应正文那一枚的绿影（加的那一段，采纳了才算数）：同一枚小签的形状，绿色虚线框、「提议新增」（看历史修改时「新增」，`liveAddedWord`）。不可点、
 * 没有写入口（同 `LiveGhostRow`）。
 */
function RefGhost({ title, faint }: { title: string; faint: boolean }) {
  const tone = liveGhostTone(faint);
  const recalled = useLiveRecalled();
  return (
    <LiveHit ghost={title} className={`inline-flex min-h-7 items-center gap-1.5 rounded-md border border-dashed ${tone} px-2 py-0.5 text-[13px] text-(color:--c-2f6b41)`}>
      <span className="min-w-0">{title}</span>
      <span className="shrink-0 rounded bg-white/70 px-1 text-[11px]">{liveAddedWord(recalled)}</span>
    </LiveHit>
  );
}
