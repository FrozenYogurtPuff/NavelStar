import { Fragment, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ancestorsOf,
  childrenOf,
  conceptText,
  conceptTitle,
  derivedTextRefs,
  derivedTimeRange,
  nodeById,
  nodeMention,
  nodeNumber,
  planNodeAtCaret,
  planNodeNumberLabel,
  pointRank,
  project,
  relationLabel,
  relationsOf,
  rootNodesOf,
  spanLabel,
  spanMention,
  subtreeOutsideOwn,
  subtreeTimeOutsideOwn,
  timeAt,
  timeNodeById,
  timePointsOf,
  timeTitle,
} from "../model";
import { useSession } from "../session";
import type { Concept, Material, NarrativePoint, NarrativeSpan, PlanNode, PlanPane, Relation, SettingView, Surface, Work } from "../types";
import { Caret, Chevron, Glyph, Kicker, Rule, Tag, TinyButton } from "../ui";
import { ChronologySurface } from "./ChronologyWorkbench";
import { PickerHost, usePicker } from "./PickerHost";
import { RelationSection } from "./RelationSection";
import { TensedEditor } from "./TensedEditor";
import { TimelineSurface } from "./TimelineWorkbench";
import { WriteSurface } from "./VariantAWrite";
import { useProto } from "../prototypes/proto";
import {
  SidebarHeader,
  UnifiedSidebar,
  type SidebarSection,
} from "../prototypes/UnifiedSidebar";

export const variantName = "工作台";

/**
 * 此刻 — the moment the manuscript is at, derived from the caret and shown
 * here read-only. Nothing anywhere writes it back: what moves is each page's
 * own viewing time, and when the world page has been dialed off 此刻 this strip
 * is where the author finds that out, and the way back.
 */
type NowDrift = { page: string; title: string; back: () => void };

/**
 * 标注 5 的范围，写成一个判断。
 *
 * 作者确认「时间观」是「世界观」的笔误后，这条只管 世界观 与 故事计划 两页。
 * 时间轴是故事计划下面的一个 pane 而不是第四个 surface，所以「时间轴页不在
 * 范围内」在这里只能写成对 pane 的排除 —— 少了这一句，撤出去的那一页会跟着
 * 一起改。创作页由标注 2 管，也不走这条。
 */
function nowBelongsInSidebar(surface: Surface, planPane: PlanPane): boolean {
  if (surface === "world") return true;
  if (surface === "plan") return planPane !== "timeline";
  return false;
}

/**
 * 哪些页面此刻正看着别的时刻。
 *
 * 横栏和侧边栏两种形态都要问这件事，而它们必须给出同一个答案 —— 一个说漂了、
 * 一个说没漂，作者没有第三处可以去查。所以判断只写一遍。
 */
function useNowDrifts(): NowDrift[] {
  const session = useSession();
  const selectedMoment = session.timeNodeId
    ? timeNodeById(session.planWork, session.timeNodeId)
    : undefined;

  const drifts: NowDrift[] = [];
  if (session.worldTimeId !== session.nowTimeId) {
    drifts.push({
      page: "世界观页",
      title: timeTitle(session.planWork, session.worldTimeId),
      back: () => session.setWorldTimeId(session.nowTimeId),
    });
  }
  // A folder is a stretch of time rather than a moment, so having one selected
  // is not the timeline page reading at another time — there is nothing to
  // warn about, and 「未知时点」 is what naming it would produce.
  if (
    selectedMoment?.kind === "point" &&
    selectedMoment.id !== session.nowTimeId
  ) {
    drifts.push({
      page: "时间轴页",
      title: selectedMoment.title,
      back: () => session.setTimeNodeId(session.nowTimeId),
    });
  }
  return drifts;
}

function NowStrip() {
  const session = useSession();
  const drifts = useNowDrifts();

  return (
    <div
      role="group"
      aria-label="此刻"
      className="flex h-9 shrink-0 items-center gap-4 overflow-x-auto border-t border-[#ece5db] px-6 text-[13px]"
    >
      <span className="flex shrink-0 items-center gap-2 text-[#8d8277]">
        <Glyph name="clock" className="text-[14px] text-[#a0958a]" />
        此刻
        <span className="font-medium text-[#4a4139]">
          {timeTitle(session.planWork, session.nowTimeId)}
        </span>
      </span>
      {drifts.map((drift) => (
        <span key={drift.page} className="flex shrink-0 items-center gap-1">
          <span className="text-[#9a5a00]">
            ⚠ {drift.page}正在查看「{drift.title}」
          </span>
          <button
            type="button"
            aria-label={`${drift.page}回到当前时刻`}
            onClick={drift.back}
            className="rounded-md px-2 py-0.5 text-[#9a5a00] transition hover:bg-white"
          >
            ⟳ 回到当前时刻
          </button>
        </span>
      ))}
    </div>
  );
}

/**
 * 此刻，竖过来 —— 标注 5 要的那个「单独的侧边栏」的芯子。
 *
 * 和横栏是同一份内容、同一个 `useNowDrifts`，区别只在横栏把漂移挤在一行里滚，
 * 这里一条一占一行。世界观与故事计划两页走这个；创作页与时间轴页不在这条标注
 * 的范围内，仍旧用顶上的横栏。
 */
function NowSidebarBlock() {
  const session = useSession();
  const drifts = useNowDrifts();

  return (
    <div>
      <div className="flex items-center gap-2 text-[14px]">
        <Glyph name="clock" className="text-[15px] text-[#a0958a]" />
        <span className="font-medium text-[#4a4139]">
          {timeTitle(session.planWork, session.nowTimeId)}
        </span>
      </div>
      {drifts.length === 0 ? (
        <p className="mt-2 text-[12px] leading-4 text-[#a1968b]">
          各页都停在此刻。
        </p>
      ) : (
        <div className="mt-2 space-y-1.5">
          {drifts.map((drift) => (
            <div
              key={drift.page}
              className="rounded-xl border border-[#ecd8bd] bg-[#fff8e8] p-2.5"
            >
              <div className="text-[12px] leading-4 text-[#9a5a00]">
                ⚠ {drift.page}正在查看「{drift.title}」
              </div>
              <button
                type="button"
                aria-label={`${drift.page}回到当前时刻`}
                onClick={drift.back}
                className="mt-1.5 w-full rounded-lg bg-white px-2 py-1.5 text-[12px] text-[#9a5a00] ring-1 ring-[#e4ddd5] transition hover:ring-[#d7c4a8]"
              >
                ⟳ 回到当前时刻
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 侧边栏里那种占满一行的按钮。计划页的视图切换和世界观页的增删都用它。 */
function SidebarRowButton({
  label,
  active = false,
  tone = "plain",
  icon,
  onClick,
}: {
  label: string;
  active?: boolean;
  tone?: "plain" | "primary" | "danger";
  icon?: string;
  onClick: () => void;
}) {
  const skin = active
    ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm"
    : tone === "primary"
      ? "bg-[#172c2a] text-[#f6e7b0]"
      : tone === "danger"
        ? "bg-white text-[#a66060] ring-1 ring-[#e6cccc] hover:ring-[#d7a8a8]"
        : "bg-white text-[#756b62] ring-1 ring-[#e4ddd5] hover:ring-[#c8b9a8]";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition ${skin}`}
    >
      {icon !== undefined && <Glyph name={icon} className="text-[15px]" />}
      {label}
    </button>
  );
}

function TopBar() {
  const session = useSession();
  const proto = useProto();
  const [menuOpen, setMenuOpen] = useState(false);
  const nowLivesInSidebar = proto !== "none" && nowBelongsInSidebar(session.surface, session.planPane);
  const nav: { id: Surface; label: string; icon: string }[] = [
    { id: "write", label: "创作", icon: "write" },
    { id: "plan", label: "故事计划", icon: "plan" },
    { id: "world", label: "世界观", icon: "world" },
  ];
  return (
    <header className="shrink-0 border-b border-[#d8cfc4] bg-[#fbfaf7]">
      <div className="flex h-[68px] items-center justify-between px-6">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-[#172c2a] text-[20px] text-[#f6e7b0] shadow-sm">
            <Glyph name="book" />
          </div>
          <div>
            <div className="font-serif text-[19px] font-semibold tracking-tight text-[#273331]">{session.planWork.title}</div>
            <div className="mt-0.5 text-[12px] text-[#8d8277]">本机项目 · {session.planWork.packageName}</div>
          </div>
        </div>
        <nav className="flex items-center gap-1 rounded-xl bg-[#f0ece6] p-1">
          {nav.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => session.setSurface(item.id)}
              className={`flex items-center gap-2 rounded-lg px-4 py-2 text-[14px] font-medium transition ${
                session.surface === item.id
                  ? "bg-white text-[#172c2a] shadow-sm"
                  : "text-[#887e74] hover:text-[#384540]"
              }`}
            >
              <Glyph name={item.icon} className="text-[16px]" />
              {item.label}
            </button>
          ))}
        </nav>
        <div className="flex items-center gap-3 text-[13px] text-[#8d8277]">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />已保存</span>
          <div className="relative">
            <TinyButton className="border border-[#d8cfc4] bg-white text-[#5c554e]" onClick={() => setMenuOpen(!menuOpen)}>
              <Glyph name="more" />
            </TinyButton>
            {menuOpen && (
              <div className="absolute right-0 top-9 z-30 w-36 rounded-xl border border-[#d8cfc4] bg-white p-1.5 text-[#4d4742] shadow-xl">
                <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"><Glyph name="import" />导入 TXT</button>
                <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"><Glyph name="export" />导出整书</button>
                <Rule className="my-1" />
                <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[#f5f1eb]"><Glyph name="settings" />项目设置</button>
              </div>
            )}
          </div>
        </div>
      </div>
      {/* 标注 5 只收走 世界观 与 故事计划 两页的此刻；创作页(标注 2 走的是
          当前故事时间)和时间轴页不在范围内，横栏原样留着。 */}
      {!nowLivesInSidebar && <NowStrip />}
    </header>
  );
}

function WriteWorkbench() {
  return <WriteSurface />;
}

function PlanHeader() {
  const session = useSession();
  return (
    <div className="flex shrink-0 items-end justify-between border-b border-[#d8cfc4] bg-[#fbfaf7] px-7 pb-4 pt-5">
      <div>
        <Kicker className="text-[#a0958a]">还没有写进正文的安排</Kicker>
        <h1 className="mt-2 font-serif text-[28px] font-semibold tracking-tight text-[#2d3733]">故事计划</h1>
        <p className="mt-1 text-[13px] text-[#958a80]">用线和节点安排将要发生的事；时间轴只记录故事世界里的先后。</p>
      </div>
      <div className="flex items-center gap-1 rounded-xl bg-[#eee9e2] p-1">
        <button type="button" onClick={() => session.setPlanPane("tree")} className={`rounded-lg px-3 py-2 text-[13px] transition ${session.planPane === "tree" ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm" : "text-[#756b62] hover:bg-white/75"}`}>节点树</button>
        <button type="button" onClick={() => session.setPlanPane("chronology")} className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] transition ${session.planPane === "chronology" ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm" : "text-[#756b62] hover:bg-white/75"}`}>时序图</button>
        <button type="button" onClick={() => session.setPlanPane("timeline")} className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] transition ${session.planPane === "timeline" ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm" : "text-[#756b62] hover:bg-white/75"}`}><Glyph name="clock" />时间轴</button>
      </div>
    </div>
  );
}

function outlineTimeLabel(currentWork: Work, node: PlanNode): string {
  const range = derivedTimeRange(currentWork, node.id);
  if (!range) return "未指定";
  return range.from === range.to
    ? timeTitle(currentWork, range.from)
    : `${timeTitle(currentWork, range.from)} – ${timeTitle(currentWork, range.to)}`;
}

function NodeTree({
  node,
  depth = 0,
  onSelect,
}: {
  node: PlanNode;
  depth?: number;
  onSelect: (node: PlanNode) => void;
}) {
  const session = useSession();
  const currentWork = session.planWork;
  const children = childrenOf(currentWork, node);
  const refs = derivedTextRefs(currentWork, node.id);
  return (
    <div className="relative" style={{ marginLeft: Math.min(depth, 3) * 16 }}>
      <button
        type="button"
        onClick={() => onSelect(node)}
        className={`group mb-2.5 flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition ${session.nodeId === node.id ? "border-[#d7ad5c] bg-[#fff8e8] shadow-[0_5px_16px_rgba(142,100,35,0.1)]" : "border-[#e4ddd5] bg-[#fffdf9] hover:border-[#cabba9] hover:shadow-sm"}`}
      >
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: currentWork.lines.find((line) => line.id === node.lineId)?.color ?? "#999" }} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-[#403a35]"><span className="mr-1.5 text-[#a29487]">{nodeNumber(currentWork, node.id)}</span>{node.title}</span>
          <span className="mt-1 block line-clamp-1 text-[13px] text-[#978c82]">{node.body || "未写正文"}</span>
          <span className="mt-2 flex items-center gap-2 text-[12px] text-[#a0958a]"><Tag tone="paper" className={derivedTimeRange(currentWork, node.id)?.derived ? "opacity-55" : ""}>{outlineTimeLabel(currentWork, node)}</Tag>{refs.spans.length > 0 ? <span className={refs.derived ? "opacity-55" : ""}>{refs.spans.map((span) => spanLabel(currentWork, span)).join("、")}</span> : <span className="opacity-55">尚未对应正文</span>}</span>
        </span>
        {children.length > 0 && <span className="mt-1 text-[13px] text-[#a0958a]">↓</span>}
      </button>
      {children.map((child) => <NodeTree key={child.id} node={child} depth={depth + 1} onSelect={onSelect} />)}
    </div>
  );
}

function PlanBreadcrumb({
  currentWork,
  lineId,
  focusNode,
  onLine,
  onNode,
}: {
  currentWork: Work;
  lineId: string;
  focusNode?: PlanNode;
  onLine: () => void;
  onNode: (node: PlanNode) => void;
}) {
  const line = currentWork.lines.find((item) => item.id === lineId);
  const ancestors = focusNode ? [...ancestorsOf(currentWork, focusNode).reverse(), focusNode] : [];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1 text-[13px] text-[#8f8479]">
      <button type="button" onClick={onLine} className="font-medium text-[#655a51] hover:text-[#9a5a00]">{line?.title ?? "故事线"}</button>
      {ancestors.map((ancestor) => <span key={ancestor.id} className="flex items-center gap-1"><span className="text-[#c1b5a9]">/</span><button type="button" onClick={() => onNode(ancestor)} className="hover:text-[#9a5a00]">{nodeNumber(currentWork, ancestor.id)} {ancestor.title}</button></span>)}
    </div>
  );
}

/**
 * Every layer the author drilled through on the way here, root-most first,
 * each paired with the card they opened to reach the next one.
 *
 * The current layer is not in this list: it is the one that can be edited, and
 * it is rendered on its own. These are kept only so the path down stays on
 * screen — showing one ancestor row meant that from 1.1.1 you could no longer
 * see that you came in through 1.
 */
function ancestorLayers(
  currentWork: Work,
  focusNode: PlanNode | undefined,
  lineId: string,
): { id: string; title: string; nodes: PlanNode[] }[] {
  if (!focusNode) return [];
  const lineTitle =
    currentWork.lines.find((line) => line.id === lineId)?.title ?? "故事线";
  const path = [...ancestorsOf(currentWork, focusNode).reverse(), focusNode];
  return path.map((node, index) => {
    const above = path[index - 1];
    return {
      id: node.id,
      title: above ? `${above.title}的拆解` : `${lineTitle} · 根层`,
      nodes: above
        ? childrenOf(currentWork, above)
        : rootNodesOf(currentWork, focusNode.lineId),
    };
  });
}

function InsertSlot({
  position,
  active,
  edge = false,
  onInsert,
  onDragOver,
  onDrop,
}: {
  position: number;
  active: boolean;
  edge?: boolean;
  onInsert: () => void;
  onDragOver: () => void;
  onDrop: (nodeId: string) => void;
}) {
  return (
    <div className={`group relative flex ${edge ? "w-10 min-w-10 flex-none" : "w-[88px] min-w-[88px] flex-none"} items-center justify-center self-stretch`} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; onDragOver(); }} onDrop={(event) => { event.preventDefault(); const nodeId = event.dataTransfer.getData("text/plain"); if (nodeId) onDrop(nodeId); }}>
      <span className={`absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8] transition ${active ? "bg-[#b87819] animate-[outline-drop-pulse_900ms_ease-in-out_infinite]" : "group-hover:bg-[#b87819]"}`} />
      <button type="button" aria-label={`在第 ${position + 1} 个位置插入节点`} onClick={onInsert} className={`relative z-10 grid h-6 w-6 place-items-center rounded-full border text-[17px] transition ${active ? "border-[#b87819] bg-[#fff8e8] text-[#9a5a00] opacity-100" : "border-[#d8cfc4] bg-[#f7f3ee] text-[#b8aa9c] opacity-0 group-hover:opacity-100"}`}>+</button>
    </div>
  );
}

function ChainConnector() {
  return (
    <div aria-hidden="true" className="relative w-[88px] min-w-[88px] flex-none self-stretch">
      <span className="absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />
    </div>
  );
}

function NodeCard({
  currentWork,
  node,
  context,
  ownerId,
  selected,
  dragging = false,
  onSelect,
  onDrill,
  onDelete,
  onDragStart,
  onDragEnd,
}: {
  currentWork: Work;
  node: PlanNode;
  context?: boolean;
  ownerId?: string | null;
  selected: boolean;
  dragging?: boolean;
  onSelect: () => void;
  onDrill: () => void;
  onDelete?: () => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
}) {
  const hasChildren = childrenOf(currentWork, node).length > 0;
  const owner = context && ownerId === node.id;
  // A reference card carries only what you navigate by — number, title, and the
  // way back. Every layer above stays on screen now, so at four levels deep the
  // full card would be a wall of text nobody is reading. The details are one
  // click away in the panel.
  return (
    <article onClick={onSelect} className={`group relative flex ${context ? "w-[176px] min-w-[176px] p-3" : "min-h-[214px] w-[220px] min-w-[220px] p-4"} flex-none cursor-pointer flex-col rounded-[20px] border bg-[#fffdf9] shadow-[0_5px_18px_rgba(73,58,43,0.06)] transition ${selected ? "border-[#c99745] bg-[#fffaf0] shadow-[0_9px_24px_rgba(142,100,35,0.14)] ring-2 ring-[#e6c98e]/35" : "border-[#e4ddd5] hover:border-[#cbbcae] hover:shadow-[0_8px_22px_rgba(73,58,43,0.1)]"} ${context ? "scale-[.96] opacity-85" : ""} ${dragging ? "scale-[.98] opacity-60 ring-2 ring-[#d5a35c]/45" : ""}`}>
      {!context && onDelete && <button type="button" aria-label={`删除节点：${node.title}`} onClick={(event) => { event.stopPropagation(); onDelete(); }} className="absolute right-3 top-3 z-10 text-lg leading-none text-[#a79b90] opacity-0 transition hover:text-[#5f554c] focus-visible:opacity-100 group-hover:opacity-100">×</button>}
      <div className="flex items-start gap-2 pr-6">
        {!context && <span role="button" tabIndex={0} draggable onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", node.id);
          if (typeof event.dataTransfer.setDragImage === "function") {
            const transparentImage = document.createElement("div");
            transparentImage.style.width = "1px";
            transparentImage.style.height = "1px";
            transparentImage.style.opacity = "0";
            transparentImage.style.position = "fixed";
            transparentImage.style.left = "-9999px";
            document.body.appendChild(transparentImage);
            event.dataTransfer.setDragImage(transparentImage, 0, 0);
            window.setTimeout(() => transparentImage.remove(), 0);
          }
          onDragStart?.();
        }} onDragEnd={onDragEnd} className={`cursor-grab select-none pt-0.5 text-[15px] text-[#b8aa9c] outline-none transition active:cursor-grabbing focus-visible:text-[#9a5a00] ${dragging ? "text-[#9a5a00]" : ""}`} aria-label={`拖拽排序：${node.title}`}>⠿</span>}
        <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
          <span className="block text-[12px] font-semibold tracking-[0.08em] text-[#a29487]">{nodeNumber(currentWork, node.id)}</span>
          <span className="mt-1 block line-clamp-2 text-[16px] font-medium leading-5 text-[#403a35]">{node.title}</span>
          {!context && <span className="mt-1 block line-clamp-3 text-[12px] leading-4 text-[#988c81]">{node.body || "未写正文"}</span>}
        </button>
      </div>
      {!context && <div className="mt-3 flex items-center gap-2 text-[12px] text-[#a0958a]">
        <Tag tone="paper" className={derivedTimeRange(currentWork, node.id)?.derived ? "opacity-55" : ""}>{outlineTimeLabel(currentWork, node)}</Tag>
        <span className={derivedTextRefs(currentWork, node.id).derived ? "opacity-55" : ""}>{derivedTextRefs(currentWork, node.id).spans.length > 0 ? derivedTextRefs(currentWork, node.id).spans.map((span) => spanLabel(currentWork, span)).join("、") : "尚未对应正文"}</span>
      </div>}
      <button type="button" aria-label={owner ? `回到${node.title}所在层` : hasChildren ? `下钻到${node.title}` : `为${node.title}添加子节点`} onClick={(event) => { event.stopPropagation(); onDrill(); }} className={`mx-auto grid h-7 w-9 place-items-center rounded-full border text-[17px] transition ${context ? "mt-2" : "mt-auto"} ${owner ? "border-[#b87819] bg-[#fff0c8] text-[#9a5a00]" : "border-[#ded2c5] bg-white text-[#a0958a] hover:border-[#b87819] hover:bg-[#fff7e8] hover:text-[#9a5a00]"}`}>{owner ? "↑" : hasChildren ? "↓" : "+"}</button>
    </article>
  );
}

function NodeChain({
  currentWork,
  nodes,
  context = false,
  ownerId = null,
  selectedId,
  onSelect,
  onDrill,
  onDelete,
  onInsert,
  draggingId,
  dragSlot,
  onDragSlot,
  onDrop,
  onDragStart,
  onDragEnd,
}: {
  currentWork: Work;
  nodes: PlanNode[];
  context?: boolean;
  ownerId?: string | null;
  selectedId: string | null;
  onSelect: (node: PlanNode) => void;
  onDrill: (node: PlanNode) => void;
  onDelete?: (node: PlanNode) => void;
  onInsert?: (position: number) => void;
  draggingId?: string | null;
  dragSlot?: number | null;
  onDragSlot?: (position: number) => void;
  onDrop?: (nodeId: string, position: number) => void;
  onDragStart?: (node: PlanNode) => void;
  onDragEnd?: () => void;
}) {
  if (context) {
    return <div className="min-w-0 overflow-x-auto px-1 pb-2 pt-3"><div className="relative flex w-max min-w-full items-stretch justify-center"><span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />{nodes.map((node, index) => <Fragment key={node.id}>{index > 0 && <ChainConnector />}<NodeCard currentWork={currentWork} node={node} context ownerId={ownerId} selected={ownerId === node.id} onSelect={() => onSelect(node)} onDrill={() => onDrill(node)} /></Fragment>)}</div></div>;
  }
  return (
    <div className="min-h-[232px] min-w-0 overflow-x-auto px-1 pb-3 pt-3"><div className="relative flex w-max min-w-full items-stretch justify-center"><span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-[#d4c6b8]" />
      <InsertSlot edge position={0} active={dragSlot === 0} onInsert={() => onInsert?.(0)} onDragOver={() => onDragSlot?.(0)} onDrop={(nodeId) => onDrop?.(nodeId, 0)} />
      {nodes.map((node, index) => <Fragment key={node.id}><NodeCard currentWork={currentWork} node={node} dragging={draggingId === node.id} selected={selectedId === node.id} onSelect={() => onSelect(node)} onDrill={() => onDrill(node)} onDelete={onDelete ? () => onDelete(node) : undefined} onDragStart={() => onDragStart?.(node)} onDragEnd={onDragEnd} /><InsertSlot edge={index === nodes.length - 1} position={index + 1} active={dragSlot === index + 1 && draggingId !== null} onInsert={() => onInsert?.(index + 1)} onDragOver={() => onDragSlot?.(index + 1)} onDrop={(nodeId) => onDrop?.(nodeId, index + 1)} /></Fragment>)}
      {nodes.length === 0 && <div className="flex min-w-[240px] flex-1 items-center justify-center rounded-2xl border border-dashed border-[#d8cfc4] bg-white/45 text-[13px] text-[#a0958a]">从这里开始添加节点</div>}
    </div></div>
  );
}

function PlanDetails({ currentWork, node, onDelete }: { currentWork: Work; node: PlanNode; onDelete: (node: PlanNode) => void }) {
  const session = useSession();
  const openPicker = usePicker();
  const [refEditorOpen, setRefEditorOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState<NarrativePoint | null>(null);
  const [draftTo, setDraftTo] = useState<NarrativePoint | null>(null);
  const [rangeMode, setRangeMode] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  useEffect(() => {
    setDraftFrom(null);
    setDraftTo(null);
    setRangeMode(false);
    setRefEditorOpen(false);
    // 展开是对这一个节点说的；换了节点还摊着，读到的就是另一份东西。
    setChecksOpen(false);
  }, [node.id]);
  const refs = derivedTextRefs(currentWork, node.id);
  const resolvedTime = derivedTimeRange(currentWork, node.id);
  // 这几条叫「计划检查」，不叫「冲突」。它们不阻止任何操作，说的是计划树内部
  // 对不齐；而「冲突」这个词在本项目已经被 StoryTimeConflict 占住了——同一处
  // 正文被两个计划节点指到不同时间点，那件事会挡住「此刻是哪一刻」的推导。
  // 两个概念共用一个词，作者会以为保存出了问题。所以这一片的命名一律用 check。
  //
  // 每条都要说出「谁越界、越了什么」，所以句子里填的是实际持有那处引用 / 那个
  // 时间的后代节点，哪怕它是孙节点——指向直接子节点，作者点进去会发现那一层
  // 什么都没有，还得自己再往下找。节点自己各处对应正文之间的时间不一致没有
  // 子节点可指，所以那种情况单说一句。
  //
  // 句子里点名一律走 nodeMention：编号在外、名字加「」。「」本身就是边界，
  // 所以原先靠空格把名字和后面的动词隔开的地方，空格一并去掉。折叠条已经说明
  // 了这些是什么，所以每条不再重复「提示：」。
  const planChecks = [
    ...subtreeOutsideOwn(currentWork, node.id).map(
      (entry) =>
        `子节点 ${nodeMention(currentWork, entry.node.id)}范围包含正文${entry.spans.map((span) => spanMention(currentWork, span)).join("、")}，超出当前节点范围`,
    ),
    // 两边都点出来：只说落在哪里，作者不知道该改的是节点自己的对应时间，
    // 还是那一处 / 那个子节点。节点的对应时间是一个点，不是范围，所以说的是
    // 「不等于」，不是「超出」。
    ...subtreeTimeOutsideOwn(currentWork, node.id).map((entry) =>
      entry.kind === "self"
        ? `本节点对应时间是「${timeTitle(currentWork, node.timePointId)}」，但第 ${entry.place} 处对应正文落在「${timeTitle(currentWork, entry.timePointId)}」`
        : `本节点对应时间是「${timeTitle(currentWork, node.timePointId)}」，但子节点 ${nodeMention(currentWork, entry.node.id)}落在「${timeTitle(currentWork, entry.timePointId)}」`,
    ),
  ];
  const selectedPoint = node.timePointId ? timeNodeById(currentWork, node.timePointId) : null;
  const jumpToReference = (span: NarrativeSpan) => session.openWritingAt(span.from);
  const toggleRefEditor = () => {
    if (!refEditorOpen) {
      setDraftFrom(null);
      setDraftTo(null);
      setRangeMode(false);
    }
    setRefEditorOpen((open) => !open);
  };
  const pickChapter = (
    title: string,
    current: NarrativePoint | null,
    onPick: (point: NarrativePoint) => void,
  ) => openPicker({ kind: "chapter", title, current, onPick });
  const pickTime = (
    title: string,
    current: string | null,
    onPick: (id: string | null) => void,
  ) => openPicker({ kind: "time", title, current, onPick });
  return (
    <aside className="rounded-2xl border border-[#dfd5ca] bg-[#fffdf9] p-5 shadow-[0_5px_18px_rgba(73,58,43,0.06)]">
      <div className="flex items-center justify-between"><Kicker className="text-[#a0958a]">节点详情</Kicker><TinyButton onClick={() => onDelete(node)} className="h-7 rounded-lg border border-[#e9caca] px-2 text-[#a66060]">删除</TinyButton></div>
      <input aria-label="节点标题" value={node.title} onChange={(event) => session.updateNode(node.id, { title: event.target.value })} className="mt-3 w-full rounded-lg border border-transparent bg-transparent p-0 font-serif text-[25px] leading-tight text-[#2d3733] outline-none focus:border-[#d4b277]" />
      <textarea aria-label="节点正文" value={node.body} onChange={(event) => session.updateNode(node.id, { body: event.target.value })} className="mt-4 h-28 w-full resize-none rounded-lg border border-[#e4ddd5] bg-[#faf8f4] p-3 text-[14px] leading-5 text-[#5f554c] outline-none focus:border-[#c69745]" placeholder="补充这个节点要表达的安排……" />
      <Rule className="my-5 text-[#d8cfc4]" />
      <div className="space-y-4 text-[13px]">
        {/* 0 条就整条不渲染：一个写着「计划检查 · 0」的空壳，是让作者每次都
            确认一遍没事，那不是提示，那是噪音。折起来和摊开是同一样东西的两个
            状态，所以共用提示卡那套琥珀色。 */}
        {planChecks.length > 0 && (
          <div className="rounded-xl border border-[#ecd8bd] bg-[#fff8e8]">
            <button
              type="button"
              aria-expanded={checksOpen}
              onClick={() => setChecksOpen((open) => !open)}
              className="flex w-full items-center justify-between px-3 py-2 text-left text-[12px] text-[#8b6c42]"
            >
              <span>计划检查 · {planChecks.length}</span>
              {/* 「可以展开」不另写字：箭头加 aria-expanded 已经说完了。 */}
              <Chevron open={checksOpen} className="text-[#aa9a89]" />
            </button>
            {checksOpen && <div className="space-y-2 px-3 pb-3">{planChecks.map((check, index) => <p key={`${index}-${check}`} data-testid="plan-check" className="text-[12px] leading-4 text-[#8b6c42]">{check}</p>)}</div>}
          </div>
        )}
        <div><div className="mb-1 text-[#a0958a]">所属线</div><div className="font-medium text-[#504840]">{currentWork.lines.find((line) => line.id === node.lineId)?.title}</div></div>
        <div><div className="mb-1 text-[#a0958a]">{node.textRefs.length >= 2 ? "默认对应时间" : "对应时间"}</div><button type="button" aria-label="对应时间" onClick={() => pickTime("选择对应时间", node.timePointId, (id) => session.updateNode(node.id, { timePointId: id }))} className="flex w-full items-center gap-2 rounded-lg border border-[#e4ddd5] bg-white px-2.5 py-2 text-left text-[13px] text-[#504840] transition hover:border-[#c69745]"><span className="min-w-0 flex-1 truncate">{node.timePointId ? timeTitle(currentWork, node.timePointId) : "未指定 · 初始"}</span><Chevron className="text-[#a79b8d]" /></button>{!node.timePointId && resolvedTime?.derived && <div className="mt-1 text-[12px] text-[#a0958a]">拆解时间范围：{outlineTimeLabel(currentWork, node)}</div>}</div>
        <div>
          <div className="mb-1 flex items-center justify-between"><div className="text-[#a0958a]">对应正文{refs.derived && <span className="ml-1 text-[12px] opacity-70">· 来自拆解</span>}</div><button type="button" onClick={toggleRefEditor} className="text-[#9a5a00]">＋ 添加</button></div>
          <div className="flex flex-col gap-2">{refs.spans.map((span, index) => <div key={`${span.from.chapterId}-${span.from.beatId}-${index}`} className={`flex items-center gap-2 rounded-xl border border-[#eee6dd] bg-[#fcfaf6] px-2.5 py-2 ${refs.derived ? "opacity-60" : ""}`}><Tag tone="paper" className="min-w-0 flex-1 truncate"><span className="mr-1 opacity-60">{index + 1}.</span>{spanLabel(currentWork, span)}</Tag><button type="button" aria-label={`跳转到第 ${index + 1} 处对应正文`} onClick={() => jumpToReference(span)} className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-[#e4ddd5] bg-white text-[#9a5a00] transition hover:border-[#c69745] hover:bg-[#fff6e7]"><Glyph name="arrow" /></button><span className="flex shrink-0 items-center gap-1">{node.textRefs.length >= 2 && node.textRefs[index] && <button type="button" aria-label={`第 ${index + 1} 处对应时间`} onClick={() => pickTime(`选择第 ${index + 1} 处的对应时间`, node.textRefs[index].timePointId, (id) => session.updateTextRef(node.id, node.textRefs[index].id, { timePointId: id }))} className="max-w-[128px] truncate rounded border border-[#e4ddd5] bg-white px-1.5 py-1 text-[12px] text-[#8d8176] transition hover:border-[#c69745]">{node.textRefs[index].timePointId ? timeTitle(currentWork, node.textRefs[index].timePointId) : `${timeTitle(currentWork, timeAt(currentWork, node, node.textRefs[index]))}（继承）`}</button>}{!refs.derived && node.textRefs[index] && <button type="button" aria-label={`删除第 ${index + 1} 处对应正文`} onClick={() => session.removeTextRef(node.id, node.textRefs[index].id)} className="grid h-7 w-7 place-items-center rounded-lg text-[#a66060] hover:bg-[#f8e8e8]">×</button>}</span></div>)}{refs.spans.length === 0 && <span className="text-[#a0958a]">尚未对应正文</span>}</div>
          {refEditorOpen && (
            <div className="mt-3 space-y-2 rounded-xl border border-[#e4ddd5] bg-[#faf8f4] p-3">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[#a0958a]">新增一处对应正文</span>
                {/* 绝大多数对应正文落在一处，所以单点是默认；跨段落是要
                    主动说出口的例外。 */}
                <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[#8d8176]">
                  <input
                    type="checkbox"
                    checked={rangeMode}
                    onChange={(event) => {
                      const on = event.target.checked;
                      setRangeMode(on);
                      // 打开范围时终点先跟随起点；收起时把终点丢掉，
                      // 免得一个看不见的旧值悄悄决定了结果。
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
              ).map(([label, value, onPick]) => (
                <button
                  type="button"
                  key={label}
                  aria-label={`选择对应正文${label}`}
                  onClick={() => pickChapter(`选择对应正文${label}`, value, onPick)}
                  className="flex w-full items-center gap-2 rounded-lg border border-[#e4ddd5] bg-white px-3 py-2 text-left text-[13px] transition hover:border-[#c69745]"
                >
                  <span className="shrink-0 text-[#a0958a]">{label}</span>
                  <span className={`min-w-0 flex-1 truncate ${value ? "text-[#504840]" : "text-[#b0a498]"}`}>
                    {value ? spanLabel(currentWork, { from: value, to: value }) : "选择章节或节拍"}
                  </span>
                  <Chevron className="text-[#a79b8d]" />
                </button>
              ))}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={toggleRefEditor}
                  className="rounded-lg border border-[#ded4c9] bg-white px-3 py-2 text-[12px] text-[#756b62] transition hover:border-[#c69745]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!draftFrom || (rangeMode && !draftTo)}
                  onClick={() => {
                    if (!draftFrom) return;
                    session.addTextRef(node.id, {
                      from: draftFrom,
                      to: rangeMode ? draftTo ?? draftFrom : draftFrom,
                    });
                    setRefEditorOpen(false);
                  }}
                  className="flex-1 rounded-lg bg-[#172c2a] py-2 text-[12px] text-[#f6e7b0] disabled:opacity-40"
                >
                  添加对应正文
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {selectedPoint && <div className="mt-5 rounded-xl bg-[#f6f0e4] p-3"><div className="flex items-center gap-2 text-[13px] font-medium text-[#76552a]"><Glyph name="clock" />{selectedPoint.title}</div><p className="mt-1 text-[12px] leading-4 text-[#8d7962]">{selectedPoint.description}</p></div>}
    </aside>
  );
}

const PLAN_PANES: { id: PlanPane; label: string; icon?: string }[] = [
  { id: "tree", label: "节点树" },
  { id: "chronology", label: "时序图" },
  { id: "timeline", label: "时间轴", icon: "clock" },
];

function PlanWorkbench() {
  const session = useSession();
  const proto = useProto();
  const openPicker = usePicker();
  const currentWork = session.planWork;
  const [lineFilter, setLineFilter] = useState(session.lineId);
  /**
   * What ⟳此刻 found when it could not simply drill: either nothing in the
   * whole book covers the caret, or what does is on another line. Held rather
   * than flashed — a notice nobody can read is not an answer.
   *
   * The line is recorded rather than read back live: it is the line the author
   * pressed the button on, and switching lines afterwards would otherwise
   * rewrite the sentence into one that is no longer true.
   */
  const [nowMiss, setNowMiss] = useState<{
    nodeId: string | null;
    lineTitle: string;
  } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragSlot, setDragSlot] = useState<number | null>(null);
  const [dragPreview, setDragPreview] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  const focusNode = session.planFocusId ? nodeById(currentWork, session.planFocusId) : undefined;
  const activeLineId = focusNode?.lineId ?? lineFilter;
  const currentNodes = focusNode ? childrenOf(currentWork, focusNode) : rootNodesOf(currentWork, activeLineId);
  const layers = ancestorLayers(currentWork, focusNode, activeLineId);
  const selectedNode = nodeById(currentWork, session.nodeId ?? "") ?? currentNodes[0] ?? focusNode;
  const confirmDelete = (node: PlanNode) => {
    if (window.confirm(`删除「${node.title}」及其全部子节点？`)) session.deletePlanNode(node.id);
  };
  const selectNode = (node: PlanNode) => session.setNodeId(node.id);
  const goToLayer = (node?: PlanNode) => {
    if (node) {
      session.setPlanFocus(node.parentId);
      session.setNodeId(node.id);
      return;
    }
    const roots = rootNodesOf(currentWork, activeLineId);
    session.setPlanFocus(null);
    session.setNodeId(roots[0]?.id ?? null);
  };
  const drill = (node: PlanNode) => { if (session.planFocusId !== null && node.id === session.planFocusId) { goToLayer(node); return; } session.ensureChildAndDrill(node.id); };
  const insert = (position: number) => session.insertPlanNode(activeLineId, focusNode?.id ?? null, position);
  const handleDrop = (nodeId: string, position: number) => { session.reorderPlanNode(nodeId, position); setDraggingId(null); setDragSlot(null); setDragPreview(null); };
  useEffect(() => {
    if (!draggingId) return;
    const handleDragOver = (event: DragEvent) => {
      setDragPreview({ nodeId: draggingId, x: event.clientX, y: event.clientY });
    };
    document.addEventListener("dragover", handleDragOver);
    return () => document.removeEventListener("dragover", handleDragOver);
  }, [draggingId]);
  const dragNode = dragPreview ? nodeById(currentWork, dragPreview.nodeId) : undefined;
  const selectFromTree = (node: PlanNode) => {
    setLineFilter(node.lineId);
    session.setLineId(node.lineId);
    session.setPlanFocus(node.parentId);
    session.setNodeId(node.id);
  };

  /**
   * 「我正写的这一段，对应哪个计划节点」.
   *
   * The app already decided this when it worked out 此刻, so this reads that
   * decision rather than taking a second one. Three answers, three different
   * things to do: drill to it; say this line has nothing here and offer the
   * way to what does; or, when two nodes cover the passage and disagree about
   * when it happens, ask — there is no answer to jump to, only a question.
   */
  const goToNowNode = () => {
    // With no chapter there is no 这一段 to find a node for; the answer is
    // 「没有」, which the miss note below already knows how to say.
    const answer = planNodeAtCaret(currentWork, {
      chapterId: session.chapterId ?? "",
      beatId: session.beatId,
    });

    if (answer.kind === "several") {
      setNowMiss(null);
      openPicker({
        kind: "planNode",
        title: "这一段对应到哪个计划节点？",
        choices: answer.choices,
        current: session.nodeId,
        onPick: (nodeId) => {
          const picked = nodeById(currentWork, nodeId);
          if (picked) selectFromTree(picked);
        },
      });
      return;
    }

    const lineTitle =
      currentWork.lines.find((line) => line.id === activeLineId)?.title ??
      "本线";
    const found =
      answer.kind === "one" ? nodeById(currentWork, answer.nodeId) : undefined;
    if (!found) {
      setNowMiss({ nodeId: null, lineTitle });
      return;
    }
    if (found.lineId !== activeLineId) {
      setNowMiss({ nodeId: found.id, lineTitle });
      return;
    }
    setNowMiss(null);
    selectFromTree(found);
  };

  const missNode = nowMiss?.nodeId
    ? nodeById(currentWork, nowMiss.nodeId)
    : undefined;
  return (
    <>
      <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#f7f3ee]">{proto === "none" && <PlanHeader />}{session.planPane === "timeline" ? <TimelineSurface /> : session.planPane === "chronology" ? <ChronologySurface /> : <><div className="grid min-h-0 flex-1 grid-cols-[272px_minmax(420px,1fr)_348px] overflow-x-auto">
      <aside className="min-h-0 overflow-y-auto border-r border-[#ded5cb] bg-[#f4f0ea] px-4 py-5"><div className="mb-4 flex flex-wrap items-center gap-2"><Kicker className="mr-1 text-[#a0958a]">线</Kicker>{currentWork.lines.map((line) => <button key={line.id} type="button" onClick={() => { setNowMiss(null); setLineFilter(line.id); session.setLineId(line.id); session.setPlanFocus(null); session.setNodeId(rootNodesOf(currentWork, line.id)[0]?.id ?? null); }} className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] transition ${activeLineId === line.id ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm" : "bg-white text-[#756b62] ring-1 ring-[#e4ddd5] hover:ring-[#c8b9a8]"}`}><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: line.color }} />{line.title}</button>)}</div>
      <div className="mb-4">
        <button
          type="button"
          aria-label="跳到此刻对应的计划节点"
          onClick={goToNowNode}
          className="rounded-lg bg-white px-3 py-1.5 text-[12px] text-[#9a5a00] shadow-sm ring-1 ring-[#e4ddd5] transition hover:ring-[#d7c4a8]"
        >
          ⟳ 此刻
        </button>
        {nowMiss && (
          <div
            role="status"
            className="mt-2 rounded-xl border border-[#ecd8bd] bg-[#fff8e8] p-3 text-[12px] leading-4 text-[#8b6c42]"
          >
            {missNode ? (
              <>
                <span>「{nowMiss.lineTitle}」上没有节点对应到这里。</span>
                {/* 来源节点在别的线上，所以给的是入口而不是直接跳——换线是
                    作者的决定，不该由一个按钮替他做。 */}
                <button
                  type="button"
                  onClick={() => {
                    setNowMiss(null);
                    selectFromTree(missNode);
                  }}
                  className="mt-1.5 flex w-full items-center gap-1.5 rounded-lg bg-white px-2 py-1.5 text-left text-[12px] text-[#9a5a00] ring-1 ring-[#e4ddd5] transition hover:ring-[#d7c4a8]"
                >
                  <span className="min-w-0 flex-1 truncate">
                    跳到 {planNodeNumberLabel(currentWork, missNode.id)} {missNode.title}
                  </span>
                  <Glyph name="arrow" />
                </button>
              </>
            ) : (
              <span>没有任何计划节点对应到这里。</span>
            )}
          </div>
        )}
      </div>
      <div className="mb-5 rounded-2xl border border-[#e4ddd5] bg-[#fffdf9]/80 px-3.5 py-3 text-[12px] leading-5 text-[#80756b] shadow-[0_3px_12px_rgba(73,58,43,0.03)]">最深的一层在线上编辑；上面每一层都留着，只用于参考和导航。</div>{currentWork.lines.map((line) => <section key={line.id} className="mb-7"><div className="mb-2.5 flex items-center gap-2 px-1 text-[13px] font-semibold text-[#504840]"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: line.color }} />{line.title}<span className="text-[11px] font-normal text-[#aaa095]">{currentWork.nodes.filter((node) => node.lineId === line.id).length}</span></div>{rootNodesOf(currentWork, line.id).map((node) => <NodeTree key={node.id} node={node} onSelect={selectFromTree} />)}</section>)}</aside>
      <main className="min-h-0 min-w-0 overflow-y-auto border-r border-[#e0d7ce] bg-[#f8f5f0] px-6 py-5"><PlanBreadcrumb currentWork={currentWork} lineId={activeLineId} focusNode={focusNode} onLine={() => goToLayer()} onNode={(node) => goToLayer(node)} />{layers.map((layer) => <div key={layer.id} data-testid="ancestor-layer" className="mb-3 rounded-2xl border border-[#e6ddd3] bg-[#f1ece6] px-4 pb-1 pt-3 shadow-[0_3px_12px_rgba(73,58,43,0.03)]"><div className="flex items-center justify-between"><div className="text-[13px] text-[#8a7f74]">{layer.title}</div><span className="rounded-full bg-[#e8e0d7] px-2 py-1 text-[11px] text-[#a29589]">参考与导航</span></div><NodeChain currentWork={currentWork} nodes={layer.nodes} context ownerId={layer.id} selectedId={layer.id} onSelect={(node) => goToLayer(node)} onDrill={(node) => { if (node.id === layer.id) goToLayer(node); else session.ensureChildAndDrill(node.id); }} /></div>)}<section className="rounded-2xl border border-[#e5ddd4] bg-[#fffdf9] p-4 shadow-[0_5px_18px_rgba(73,58,43,0.05)]"><div className="mb-2 flex items-end justify-between"><div><Kicker className="text-[#a0958a]">当前层</Kicker><div className="mt-1 text-[14px] font-medium text-[#4f4842]">{focusNode ? `${focusNode.title}的拆解` : `${currentWork.lines.find((line) => line.id === activeLineId)?.title ?? "故事线"} · 根层`}</div></div><div className="rounded-full bg-[#f3eee7] px-2.5 py-1 text-[12px] text-[#aa9e93]">{currentNodes.length} 个节点</div></div><NodeChain currentWork={currentWork} nodes={currentNodes} selectedId={session.nodeId} onSelect={selectNode} onDrill={drill} onDelete={confirmDelete} onInsert={insert} draggingId={draggingId} dragSlot={dragSlot} onDragSlot={setDragSlot} onDrop={handleDrop} onDragStart={(node) => { setDraggingId(node.id); setDragSlot(null); }} onDragEnd={() => { setDraggingId(null); setDragSlot(null); setDragPreview(null); }} /></section></main>
      <div className="min-h-0 overflow-y-auto bg-[#f3eee8] px-5 py-5">{selectedNode ? <PlanDetails currentWork={currentWork} node={selectedNode} onDelete={confirmDelete} /> : <div className="rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 p-6 text-[13px] text-[#a0958a]">先在线上添加一个节点。</div>}</div>
      </div></>}</div>
      {proto !== "none" && (
        <UnifiedSidebar
          proto={proto}
          header={
            /* 标注 5：时间轴 pane 撤出了范围，所以那一支不给抬头。 */
            nowBelongsInSidebar("plan", session.planPane) ? (
              <SidebarHeader kicker="此刻">
                <NowSidebarBlock />
              </SidebarHeader>
            ) : undefined
          }
          sections={[
            {
              id: "plan-pane",
              title: "视图",
              hint: "原来在页顶那条横栏右边的三个按钮。",
              body: (
                <div className="space-y-1.5">
                  {PLAN_PANES.map((pane) => (
                    <SidebarRowButton
                      key={pane.id}
                      label={pane.label}
                      icon={pane.icon}
                      active={session.planPane === pane.id}
                      onClick={() => session.setPlanPane(pane.id)}
                    />
                  ))}
                </div>
              ),
            },
          ]}
        />
      )}
      </div>
      {dragPreview && dragNode && createPortal(
        <div
          aria-hidden="true"
          data-testid="outline-drag-preview"
          className="pointer-events-none fixed z-[100] w-[188px] rounded-xl border border-[#d2a25b]/70 bg-[#fffaf0]/85 px-3 py-2.5 shadow-[0_10px_26px_rgba(73,58,43,0.16)] backdrop-blur-sm"
          style={{ left: dragPreview.x + 16, top: dragPreview.y + 16 }}
        >
          <div className="animate-[outline-drag-float_700ms_ease-in-out_infinite_alternate]">
            <div className="text-[12px] font-semibold tracking-[0.08em] text-[#a29487]">{nodeNumber(currentWork, dragNode.id)}</div>
            <div className="mt-0.5 truncate text-[14px] font-medium text-[#403a35]">{dragNode.title || "未命名节点"}</div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * The one place a concept's deletion is put to the author. Deleting a concept
 * takes its relations with it, so the count has to be said out loud wherever
 * the author can trigger it — the card and the list must not be able to drift
 * into telling different stories about the same cascade.
 */
function confirmDeleteConcept(currentWork: Work, concept: Concept): boolean {
  const related = relationsOf(currentWork, concept.id);
  const also = related.length > 0 ? `将同时失效 ${related.length} 条关系。` : "";
  return window.confirm(`删除「${concept.title}」？${also}`);
}

/**
 * A concept, and everything hanging off it. The heading is the only part that
 * is specific to a concept — from the moment strip down it is the same
 * `TensedEditor` a relation card renders.
 */
function ConceptCard({
  currentWork,
  concept,
}: {
  currentWork: Work;
  concept: Concept;
}) {
  const session = useSession();
  const proto = useProto();

  return (
    <>
      <TensedEditor
        currentWork={currentWork}
        kind="concept"
        id={concept.id}
        card={concept}
        viewingId={session.worldTimeId}
        nowId={session.nowTimeId}
        onView={(id) => session.setWorldTimeId(id)}
        heading={
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <input
                aria-label="设定类型"
                value={concept.type}
                onChange={(event) =>
                  session.updateConcept(concept.id, { type: event.target.value })
                }
                className="w-28 rounded-full bg-emerald-700/10 px-3 py-1 text-center text-[12px] font-medium text-emerald-800 outline-none focus:bg-emerald-700/15"
              />
              <input
                aria-label="设定标题"
                value={concept.title}
                onChange={(event) =>
                  session.updateConcept(concept.id, { title: event.target.value })
                }
                className="mt-3 w-full rounded-lg border border-transparent bg-transparent p-0 font-serif text-[38px] font-semibold text-[#2d3733] outline-none focus:border-[#d4b277]"
              />
            </div>
          </div>
        }
      />

      {/* 标注 6：关系区搬进侧边栏。开着原型时这里不再画，否则同一份关系会在
          卡片和侧边栏里各出现一次。 */}
      {proto === "none" && (
        <RelationSection
          currentWork={currentWork}
          concept={concept}
          viewingId={session.worldTimeId}
        />
      )}
    </>
  );
}

/**
 * A relation, and its two ends. Everything below the heading is the same
 * `TensedEditor` a concept renders — the author learns it once.
 */
const SETTING_VIEWS: { id: SettingView; label: string }[] = [
  { id: "concept", label: "概念" },
  { id: "relation", label: "关系" },
  { id: "now", label: "此刻" },
];

const NOW_GROUPS = [
  { state: "active" as const, label: "成立" },
  { state: "not-yet" as const, label: "尚未出现" },
  { state: "ended" as const, label: "已不成立" },
];

/**
 * The setting list, in whichever of three ways the author asked for it.
 *
 * 「此刻」 is the one that could not be had before: it answers "what does the
 * model see when I write here", which today can only be guessed at by opening
 * cards one at a time.
 */
function SettingList({ currentWork, query }: { currentWork: Work; query: string }) {
  const session = useSession();
  const at = session.worldTimeId;
  const [sortBy, setSortBy] = useState<"title" | "type" | "entrance">("title");
  const byType = sortBy === "type";
  const [shut, setShut] = useState<Set<string>>(new Set());
  const toggleType = (type: string) =>
    setShut((held) => {
      const next = new Set(held);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });

  const hit = (text: string) => text.includes(query);
  const concepts = currentWork.concepts.filter((card) =>
    hit(`${card.title}${card.type}${card.description}`),
  );
  const relations = currentWork.relations.filter((card) =>
    hit(`${relationLabel(currentWork, card)}${card.description}`),
  );

  const openConcept = (id: string) => {
    session.setConceptId(id);
    session.setSettingView("concept");
  };
  const openRelation = (id: string) => {
    session.setRelationId(id);
    session.setSettingView("relation");
  };

  const removeConcept = (card: Concept) => {
    if (confirmDeleteConcept(currentWork, card)) session.deleteConcept(card.id);
  };
  // No cascade to warn about: a relation is the thing that goes, and nothing
  // else goes with it.
  const removeRelation = (card: Relation) => {
    if (window.confirm(`删除「${relationLabel(currentWork, card)}」？`))
      session.deleteRelation(card.id);
  };

  // 登场时间 orders by when a card comes on stage; 初始 sorts first, which is
  // what an unset 登场时间 means.
  const byEntrance = <T extends { existsFrom: string | null }>(cards: T[]) =>
    [...cards].sort(
      (a, b) => pointRank(currentWork, a.existsFrom) - pointRank(currentWork, b.existsFrom),
    );

  const sortToggle = (session.settingView === "concept" ||
    session.settingView === "relation") && (
    <div className="mb-2 flex items-center justify-end gap-2 px-1 text-[12px] text-[#a0958a]">
      {(
        [
          { id: "title", label: "按标题" },
          { id: "type", label: "按分类" },
          { id: "entrance", label: "按登场时间" },
        ] as const
      )
        .filter(
          (option) =>
            option.id !== "type" || session.settingView === "concept",
        )
        .map((option) => (
        <button
          key={option.id}
          type="button"
          onClick={() => setSortBy(option.id)}
          className={`rounded px-1.5 py-0.5 transition ${sortBy === option.id ? "bg-white font-medium text-[#5a5149] shadow-sm" : "hover:text-[#5a5149]"}`}
        >
          {option.label}
        </button>
        ))}
    </div>
  );

  /**
   * One card in the list. The row itself is the jump, marked ↗ in the corner
   * it goes to; the way out sits in the opposite corner, far enough from ↗
   * that a slip on the way to opening a card cannot land on deleting it.
   *
   * The delete has to be a sibling of the row rather than a child of it — a
   * button inside a button is not a thing the DOM has.
   */
  const row = (
    key: string,
    label: string,
    hint: string,
    selected: boolean,
    dot: string,
    onClick: () => void,
    remove: () => void,
  ) => (
    <div key={key} className="group relative">
      <button
        type="button"
        onClick={onClick}
        /* group-hover, not hover: the two corner marks sit outside this button,
           and the row should not go dark under the pointer that reached them. */
        className={`flex min-h-[56px] w-full items-start gap-3 rounded-xl py-3 pl-3 pr-9 text-left ${selected ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "group-hover:bg-white/60"}`}
      >
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium text-[#4d4540]">{label}</span>
          {hint && <span className="mt-1 block text-[12px] text-[#a2978d]">{hint}</span>}
        </span>
      </button>
      <Glyph
        name="arrow"
        className="pointer-events-none absolute right-3 top-2.5 text-[#bdb1a5] opacity-0 transition group-hover:opacity-100"
      />
      <button
        type="button"
        aria-label={`删除 ${label}`}
        onClick={remove}
        className="absolute bottom-2 right-2.5 text-[16px] leading-none text-[#a79b90] opacity-0 transition hover:text-[#a66060] focus-visible:opacity-100 group-hover:opacity-100"
      >
        ×
      </button>
    </div>
  );

  if (session.settingView === "relation") {
    return (
      <>
        {sortToggle}
        {(sortBy === "entrance"
          ? byEntrance(relations)
          : [...relations].sort((a, b) =>
              relationLabel(currentWork, a).localeCompare(
                relationLabel(currentWork, b),
                "zh",
              ),
            )
        ).map((card) =>
          row(
            card.id,
            relationLabel(currentWork, card),
            card.type,
            card.id === session.relationId,
            "bg-[#c59a62]",
            () => openRelation(card.id),
            () => removeRelation(card),
          ),
        )}
        {relations.length === 0 && (
          <p className="px-3 py-6 text-[13px] text-[#b0a498]">还没有关系。</p>
        )}
      </>
    );
  }

  if (session.settingView === "now") {
    const cards = [
      ...concepts.map((card) => ({
        id: card.id,
        label: card.title,
        kind: "concept" as const,
        state: project(currentWork, card, at).state,
        range: card,
      })),
      ...relations.map((card) => ({
        id: card.id,
        label: relationLabel(currentWork, card),
        kind: "relation" as const,
        state: project(currentWork, card, at).state,
        range: card,
      })),
    ];
    return (
      <>
        {NOW_GROUPS.map((group) => {
          const inGroup = cards.filter((card) => card.state === group.state);
          return (
            <div key={group.state} className="mb-4">
              <div className="mb-1 flex items-center gap-2 px-3 text-[12px] font-semibold text-[#a0958a]">
                {group.label}
                <span className="font-normal">{inGroup.length}</span>
              </div>
              {inGroup.length === 0 ? (
                <p className="px-3 py-1 text-[12px] text-[#c2b6a9]">（无）</p>
              ) : (
                inGroup.map((card) =>
                  row(
                    `${group.state}-${card.id}`,
                    card.label,
                    group.state === "not-yet" && card.range.existsFrom
                      ? `自「${timeTitle(currentWork, card.range.existsFrom)}」起`
                      : group.state === "ended" && card.range.existsUntil
                        ? `至「${timeTitle(currentWork, card.range.existsUntil)}」止`
                        : "",
                    false,
                    group.state === "active" ? "bg-[#7aa28f]" : "bg-[#c2b6a9]",
                    () =>
                      card.kind === "concept"
                        ? openConcept(card.id)
                        : openRelation(card.id),
                    () =>
                      card.kind === "concept"
                        ? removeConcept(card.range)
                        : removeRelation(card.range),
                  ),
                )
              )}
            </div>
          );
        })}
      </>
    );
  }

  if (byType) {
    const groups = new Map<string, typeof concepts>();
    concepts.forEach((card) => {
      const held = groups.get(card.type) ?? [];
      held.push(card);
      groups.set(card.type, held);
    });
    return (
      <>
        {sortToggle}
        {[...groups.entries()].map(([type, cards]) => (
          <div key={type} className="mb-2">
            <button
              type="button"
              aria-label={`${shut.has(type) ? "展开" : "收起"}分类 ${type}`}
              onClick={() => toggleType(type)}
              className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[13px] font-semibold text-[#8b8177] transition hover:bg-white/60"
            >
              <Caret open={!shut.has(type)} className="text-[#a79b8d]" />
              <span className="min-w-0 flex-1 truncate">{type}</span>
              <span className="text-[12px] font-normal text-[#b0a498]">
                {cards.length}
              </span>
            </button>
            {/* Indented under the type that owns them: this is the only view
                with a heading above the cards, and left-aligning the two made
                the heading read as one more card. */}
            {!shut.has(type) && (
              <div role="group" aria-label={`${type} 条目`} className="pl-4">
                {cards.map((card) =>
                  row(
                    card.id,
                    card.title,
                    "",
                    card.id === session.conceptId &&
                      session.settingView === "concept",
                    "bg-[#7aa28f]",
                    () => openConcept(card.id),
                    () => removeConcept(card),
                  ),
                )}
              </div>
            )}
          </div>
        ))}
      </>
    );
  }

  return (
    <>
      {sortToggle}
      {(sortBy === "entrance"
        ? byEntrance(concepts)
        : [...concepts].sort((a, b) => a.title.localeCompare(b.title, "zh"))
      ).map((card) =>
          row(
            card.id,
            card.title,
            card.type,
            card.id === session.conceptId && session.settingView === "concept",
            "bg-[#7aa28f]",
            () => openConcept(card.id),
            () => removeConcept(card),
          ),
        )}
    </>
  );
}

function RelationCard({
  currentWork,
  relation,
}: {
  currentWork: Work;
  relation: Relation;
}) {
  const session = useSession();

  return (
    <TensedEditor
      currentWork={currentWork}
      kind="relation"
      id={relation.id}
      card={relation}
      viewingId={session.worldTimeId}
      nowId={session.nowTimeId}
      onView={(id) => session.setWorldTimeId(id)}
      heading={
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <input
                  aria-label="关系类型"
                  value={relation.type}
                  onChange={(event) =>
                    session.updateRelation(relation.id, { type: event.target.value })
                  }
                  className="w-28 rounded-full bg-[#f4b942]/20 px-3 py-1 text-center text-[12px] font-medium text-[#9a5a00] outline-none focus:bg-[#f4b942]/30"
                />
                <button
                  type="button"
                  aria-label="关系方向"
                  onClick={() =>
                    session.updateRelation(relation.id, {
                      directed: !relation.directed,
                    })
                  }
                  className="rounded-full border border-[#ded4c9] bg-white px-3 py-1 text-[12px] text-[#756b62] transition hover:border-[#c69745]"
                >
                  {relation.directed ? "有向" : "无向"}
                </button>
              </div>
              <h2 className="mt-3 flex flex-wrap items-baseline gap-2 font-serif text-[30px] font-semibold text-[#2d3733]">
                <button
                  type="button"
                  onClick={() => {
                    session.setConceptId(relation.aId);
                    session.setSettingView("concept");
                  }}
                  className="hover:text-[#9a5a00]"
                >
                  {conceptTitle(currentWork, relation.aId)}
                </button>
                <span className="text-[22px] text-[#a79b8d]">
                  {relation.directed ? "→" : "—"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    session.setConceptId(relation.bId);
                    session.setSettingView("concept");
                  }}
                  className="hover:text-[#9a5a00]"
                >
                  {conceptTitle(currentWork, relation.bId)}
                </button>
              </h2>
            </div>
          </div>
      }
    />
  );
}

function EmptySettingPane() {
  return (
    <div className="rounded-xl border border-dashed border-[#d8cfc4] px-8 py-14 text-center">
      <div className="text-[15px] font-medium text-[#6b6058]">还没有设定</div>
      <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-6 text-[#a0958a]">
        设定是故事世界里成立的概念。用右上角的「新建设定」加第一张。
      </p>
    </div>
  );
}

function EmptyMaterialPane() {
  return (
    <div className="rounded-xl border border-dashed border-[#d8cfc4] px-8 py-14 text-center">
      <div className="text-[15px] font-medium text-[#6b6058]">还没有资料</div>
      <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-6 text-[#a0958a]">
        资料是作者保留的外部材料。用右上角的「新建资料」加第一份。
      </p>
    </div>
  );
}

/**
 * What a failed write looks like. It is here rather than in the top bar
 * because 资料 is the only slice that writes at all (parent design 3.4 stage
 * 1): a whole-app indicator would be claiming something about the surfaces
 * that still keep everything in memory. When the rest of stage 1 lands, this
 * moves up to the shell and the top bar's green dot stops being a decoration.
 */
function WriteErrorNotice() {
  const session = useSession();
  if (session.writeError === null) return null;
  return (
    <div
      role="alert"
      className="mb-6 flex items-start gap-3 rounded-xl border border-[#e0c0b6] bg-[#fbf0ec] px-4 py-3"
    >
      <span className="flex-1 text-[13px] leading-6 text-[#8f4a3c]">
        {session.writeError}
      </span>
      <button
        type="button"
        onClick={session.dismissWriteError}
        className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#a4685c] transition hover:bg-[#f2e0da]"
      >
        知道了
      </button>
    </div>
  );
}

/**
 * 资料 · the detail pane. Every field is controlled and every change is sent:
 * before this, the body was a `defaultValue` with no `onChange`, so the
 * author could type into it and lose the lot on the next reload.
 */
function MaterialCard({ material }: { material: Material }) {
  const session = useSession();
  const commit = () => session.flushMaterialWrites();

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <Tag tone="accent">参考资料</Tag>
          <input
            aria-label="资料标题"
            value={material.title}
            onChange={(event) =>
              session.updateMaterial(material.id, { title: event.target.value })
            }
            onBlur={commit}
            className="mt-3 w-full rounded-lg bg-transparent font-serif text-[38px] font-semibold text-[#2d3733] outline-none focus:bg-white/70"
          />
        </div>
      </div>
      <div className="mt-8 rounded-xl bg-[#f6f0e4] p-4">
        <label
          htmlFor={`material-use-when-${material.id}`}
          className="text-[12px] text-[#a0958a]"
        >
          何时参考
        </label>
        <input
          id={`material-use-when-${material.id}`}
          value={material.useWhen}
          onChange={(event) =>
            session.updateMaterial(material.id, { useWhen: event.target.value })
          }
          onBlur={commit}
          placeholder="写清楚什么时候该翻出这份材料。"
          className="mt-1 w-full rounded-md bg-transparent text-[14px] text-[#675b50] outline-none focus:bg-white/70"
        />
      </div>
      <textarea
        aria-label="资料正文"
        value={material.body}
        onChange={(event) =>
          session.updateMaterial(material.id, { body: event.target.value })
        }
        onBlur={commit}
        className="mt-6 h-64 w-full resize-none rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[19px] leading-9 text-[#3b3631] outline-none focus:border-[#c69745]"
      />
      <div className="mt-3 text-[12px] text-[#a0958a]">
        资料参与检索与阅读，不会自动变成设定或故事事实。
      </div>
    </>
  );
}

function WorldWorkbench() {
  const session = useSession();
  const proto = useProto();
  const openPicker = usePicker();
  const currentWork = session.planWork;
  const [query, setQuery] = useState("");
  // `.find() ?? [0]` is undefined once the last card is gone — reachable by
  // deleting them all, and the state a package with no cards in it starts in.
  const concept: Concept | undefined = currentWork.concepts.find((item) => item.id === session.conceptId) ?? currentWork.concepts[0];
  const material: Material | undefined = currentWork.materials.find((item) => item.id === session.materialId) ?? currentWork.materials[0];
  const relation = currentWork.relations.find((item) => item.id === session.relationId);
  const settingMatches = currentWork.concepts.filter((item) => `${item.title}${item.type}${item.description}`.includes(query));
  const settingCount = settingMatches.length + currentWork.relations.length;
  const materialMatches = currentWork.materials.filter((item) => `${item.title}${item.body}${item.useWhen}`.includes(query));

  /**
   * Whichever card the right-hand pane is showing. The delete used to live in
   * the card's own heading, where its subject was never in doubt; up here next
   * to 新建设定 the pair reads as 加 and 减 on the same list, so this has to
   * resolve the subject the same way the pane below does.
   */
  const removeOpenCard = () => {
    if (session.settingView === "relation" && relation) {
      if (window.confirm(`删除「${relationLabel(currentWork, relation)}」？`))
        session.deleteRelation(relation.id);
      return;
    }
    if (concept && confirmDeleteConcept(currentWork, concept))
      session.deleteConcept(concept.id);
  };

  const removeOpenMaterial = () => {
    if (material === undefined) return;
    if (window.confirm(`删除资料「${material.title}」？`))
      session.deleteMaterial(material.id);
  };

  // 右边那一栏正开着一张概念卡时，关系区才有主语。这个判断必须和下面决定画
  // `ConceptCard` 的那个三元一致 —— 不一致就会出现「侧边栏在讲某张卡的关系，
  // 而那张卡并不在屏幕上」。
  const showingConcept =
    session.worldPane === "setting" &&
    !(session.settingView === "relation" && relation !== undefined) &&
    concept !== undefined;

  const worldSections: SidebarSection[] = [
    {
      id: "world-actions",
      title: "条目",
      hint:
        session.worldPane === "setting"
          ? "原来在页顶横栏右边的增删。删除针对右边正开着的那一条。"
          : "原来在页顶横栏右边的增删。删除针对右边正开着的那一份资料。",
      body:
        session.worldPane === "setting" ? (
          <div className="space-y-1.5">
            <SidebarRowButton
              label="＋ 新建设定"
              tone="primary"
              onClick={() => {
                session.setWorldPane("setting");
                session.setConceptId(session.insertConcept());
              }}
            />
            <SidebarRowButton
              label="删除条目"
              tone="danger"
              onClick={removeOpenCard}
            />
          </div>
        ) : (
          <div className="space-y-1.5">
            <SidebarRowButton
              label="＋ 新建资料"
              tone="primary"
              onClick={() => session.setMaterialId(session.insertMaterial())}
            />
            {material !== undefined && (
              <SidebarRowButton
                label="删除资料"
                tone="danger"
                onClick={removeOpenMaterial}
              />
            )}
          </div>
        ),
    },
  ];

  // 标注 6：关系区从概念卡里搬到这里。没有概念卡时整段不出现 —— 一个空的
  // 「关系 0」会让作者以为这张卡没有关系，而实际上根本没有「这张卡」。
  if (showingConcept && concept !== undefined) {
    worldSections.push({
      id: "world-relations",
      title: "关系",
      badge: relationsOf(currentWork, concept.id).length,
      body: (
        <RelationSection
          currentWork={currentWork}
          concept={concept}
          viewingId={session.worldTimeId}
        />
      ),
    });
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-[#f7f3ee]">
        {/* 标注 4：这条横栏整条删掉 —— 说明文字不要，两个操作按钮改到侧边栏。
            「世界之内 · 世界之外」是这条栏上的静态 Kicker，不是切换器；真正
            的 设定/资料 切换在左边列表顶上，没有动。 */}
        {proto === "none" && (
          <div className="flex items-end justify-between border-b border-[#d8cfc4] bg-[#fbfaf7] px-8 pb-4 pt-7"><div><Kicker className="text-[#a0958a]">世界之内 · 世界之外</Kicker><h1 className="mt-2 font-serif text-[30px] font-semibold text-[#2d3733]">世界观</h1><p className="mt-1 text-[13px] text-[#958a80]">设定是故事世界里成立的概念；资料是作者保留的外部材料。</p></div><div className="flex shrink-0 items-center gap-2">{session.worldPane === "setting" ? <><button type="button" onClick={removeOpenCard} className="rounded-lg bg-[#a66060] px-3 py-2 text-[13px] text-white transition hover:bg-[#8f5252]">删除条目</button><button type="button" onClick={() => { session.setWorldPane("setting"); session.setConceptId(session.insertConcept()); }} className="rounded-lg bg-[#172c2a] px-3 py-2 text-[13px] text-[#f6e7b0]">＋ 新建设定</button></> : <>{material !== undefined && <button type="button" onClick={removeOpenMaterial} className="rounded-lg bg-[#a66060] px-3 py-2 text-[13px] text-white transition hover:bg-[#8f5252]">删除资料</button>}<button type="button" onClick={() => session.setMaterialId(session.insertMaterial())} className="rounded-lg bg-[#172c2a] px-3 py-2 text-[13px] text-[#f6e7b0]">＋ 新建资料</button></>}</div></div>
        )}
        <div className="grid flex-1 grid-cols-[340px_minmax(0,1fr)] gap-0"><aside className="border-r border-[#d8cfc4] p-6"><div className="flex items-center gap-2 rounded-lg border border-[#ded4c9] bg-white px-3 py-2"><Glyph name="search" className="text-[#a0958a]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索设定与资料" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" /><span className="text-[12px] text-[#b2a79c]">⌘ K</span></div><div className="mt-7 flex items-center justify-between"><div className="flex gap-1 rounded-lg bg-[#ece7e0] p-1"><button type="button" onClick={() => session.setWorldPane("setting")} className={`rounded-md px-3 py-1.5 text-[13px] ${session.worldPane === "setting" ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278]"}`}>设定 <span className="ml-1 text-[12px]">{settingCount}</span></button><button type="button" onClick={() => session.setWorldPane("material")} className={`rounded-md px-3 py-1.5 text-[13px] ${session.worldPane === "material" ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278]"}`}>资料 <span className="ml-1 text-[12px]">{materialMatches.length}</span></button></div><TinyButton className="h-7 w-7 rounded-lg p-0 text-[#927044]"><Glyph name="filter" /></TinyButton></div>{session.worldPane === "setting" && <div className="mt-3 flex gap-1 rounded-lg bg-[#f2eee8] p-1">{SETTING_VIEWS.map((view) => <button key={view.id} type="button" onClick={() => session.setSettingView(view.id)} className={`flex-1 rounded-md px-2 py-1 text-[12px] transition ${session.settingView === view.id ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278] hover:text-[#5a5149]"}`}>{view.label}</button>)}</div>}<div className="mt-5 space-y-1">{session.worldPane === "setting" ? <SettingList currentWork={currentWork} query={query} /> : materialMatches.map((item) => <button type="button" key={item.id} onClick={() => session.setMaterialId(item.id)} className={`group flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left ${item.id === material?.id ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "hover:bg-white/60"}`}><span className="mt-1.5 h-2 w-2 rounded-full bg-[#c59a62]" /><span className="min-w-0 flex-1"><span className="block text-[14px] font-medium text-[#4d4540]">{item.title}</span><span className="mt-1 block line-clamp-1 text-[12px] text-[#a2978d]">{item.useWhen}</span></span><Glyph name="arrow" className="text-[#bdb1a5] opacity-0 group-hover:opacity-100" /></button>)}</div></aside><section className="bg-[#fffdf9] px-12 py-9"><div className="mx-auto max-w-[760px]">{session.worldPane === "setting" ? (session.settingView === "relation" && relation ? <RelationCard currentWork={currentWork} relation={relation} /> : concept === undefined ? <EmptySettingPane /> : <ConceptCard currentWork={currentWork} concept={concept} />) : <><WriteErrorNotice />{material === undefined ? <EmptyMaterialPane /> : <MaterialCard material={material} />}</>}</div></section></div>
      </div>
      {proto !== "none" && (
        <UnifiedSidebar
          proto={proto}
          header={
            <SidebarHeader kicker="此刻">
              <NowSidebarBlock />
            </SidebarHeader>
          }
          sections={worldSections}
        />
      )}
    </div>
  );
}

export function VariantA() {
  return (
    // The pickers belong to the workbench rather than the app shell: anything
    // that renders a surface needs them, including tests.
    <PickerHost>
      <Workbench />
    </PickerHost>
  );
}

function Workbench() {
  const session = useSession();
  return <div className="flex h-full flex-col bg-[#f7f3ee] text-[#38332e]"><TopBar />{session.surface === "write" && <WriteWorkbench />}{session.surface === "plan" && <PlanWorkbench />}{session.surface === "world" && <WorldWorkbench />}</div>;
}
