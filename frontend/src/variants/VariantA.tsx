import { useState } from "react";
import { work } from "../fixture";
import {
  childrenOf,
  conceptText,
  derivedTextRefs,
  derivedTimeRange,
  nodeNumber,
  rootNodesOf,
  spanLabel,
  timeAt,
  timeTitle,
} from "../model";
import { useSession } from "../session";
import type { PlanNode, Surface } from "../types";
import { Glyph, Kicker, Rule, Tag, TinyButton } from "../ui";
import { WriteSurface } from "./VariantAWrite";

export const variantName = "工作台";

function TopBar() {
  const session = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const nav: { id: Surface; label: string; icon: string }[] = [
    { id: "write", label: "创作", icon: "write" },
    { id: "plan", label: "故事计划", icon: "plan" },
    { id: "world", label: "世界观", icon: "world" },
  ];
  return (
    <header className="flex h-[68px] shrink-0 items-center justify-between border-b border-[#d8cfc4] bg-[#fbfaf7] px-6">
      <div className="flex items-center gap-3">
        <div className="grid h-9 w-9 place-items-center rounded-xl bg-[#172c2a] text-[18px] text-[#f6e7b0] shadow-sm">
          <Glyph name="book" />
        </div>
        <div>
          <div className="font-serif text-[17px] font-semibold tracking-tight text-[#273331]">{work.title}</div>
          <div className="mt-0.5 text-[10px] text-[#8d8277]">本机项目 · {work.packageName}</div>
        </div>
      </div>
      <nav className="flex items-center gap-1 rounded-xl bg-[#f0ece6] p-1">
        {nav.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => session.setSurface(item.id)}
            className={`flex items-center gap-2 rounded-lg px-4 py-2 text-[12px] font-medium transition ${
              session.surface === item.id
                ? "bg-white text-[#172c2a] shadow-sm"
                : "text-[#887e74] hover:text-[#384540]"
            }`}
          >
            <Glyph name={item.icon} className="text-[14px]" />
            {item.label}
          </button>
        ))}
      </nav>
      <div className="flex items-center gap-3 text-[11px] text-[#8d8277]">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />已保存</span>
        <div className="relative">
          <TinyButton className="border border-[#d8cfc4] bg-white text-[#5c554e]" onClick={() => setMenuOpen(!menuOpen)}>
            <Glyph name="more" />
          </TinyButton>
          {menuOpen && (
            <div className="absolute right-0 top-9 z-30 w-36 rounded-xl border border-[#d8cfc4] bg-white p-1.5 text-[#4d4742] shadow-xl">
              <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#f5f1eb]"><Glyph name="import" />导入 TXT</button>
              <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#f5f1eb]"><Glyph name="export" />导出整书</button>
              <Rule className="my-1" />
              <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#f5f1eb]"><Glyph name="settings" />项目设置</button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function WriteWorkbench() {
  return <WriteSurface />;
}

function PlanHeader() {
  const session = useSession();
  return <div className="flex items-end justify-between border-b border-[#d8cfc4] bg-[#fbfaf7] px-8 pb-4 pt-7"><div><Kicker className="text-[#a0958a]">还没有写进正文的安排</Kicker><h1 className="mt-2 font-serif text-[30px] font-semibold text-[#2d3733]">故事计划</h1><p className="mt-1 text-[11px] text-[#958a80]">用线和节点安排将要发生的事；时间轴只记录故事世界里的先后。</p></div><div className="flex items-center gap-2"><button type="button" onClick={() => session.setPlanPane("tree")} className={`rounded-lg px-3 py-2 text-[11px] ${session.planPane === "tree" ? "bg-[#172c2a] text-[#f6e7b0]" : "border border-[#d8cfc4] bg-white text-[#756b62]"}`}>节点树</button><button type="button" onClick={() => session.setPlanPane("timeline")} className={`rounded-lg px-3 py-2 text-[11px] ${session.planPane === "timeline" ? "bg-[#172c2a] text-[#f6e7b0]" : "border border-[#d8cfc4] bg-white text-[#756b62]"}`}><Glyph name="clock" />时间轴</button><button type="button" className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[11px] text-[#756b62]"><Glyph name="plus" />新建节点</button></div></div>;
}

function NodeTree({ node, depth = 0 }: { node: PlanNode; depth?: number }) {
  const session = useSession();
  const children = childrenOf(work, node);
  const refs = derivedTextRefs(work, node.id);
  const range = derivedTimeRange(work, node.id);
  const timeLabel = range
    ? range.from === range.to
      ? timeTitle(work, range.from)
      : `${timeTitle(work, range.from)} – ${timeTitle(work, range.to)}`
    : "未指定";
  return <div className="relative" style={{ marginLeft: depth * 22 }}><button type="button" onClick={() => session.setNodeId(node.id)} className={`group mb-2 flex w-full items-start gap-3 rounded-xl border p-3 text-left ${session.nodeId === node.id ? "border-[#dcb668] bg-[#fff8e8] shadow-sm" : "border-[#e4ddd5] bg-white hover:border-[#cabba9]"}`}><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: work.lines.find((line) => line.id === node.lineId)?.color ?? "#999" }} /><span className="min-w-0 flex-1"><span className="block text-[13px] font-medium text-[#403a35]"><span className="mr-1.5 text-[#a29487]">{nodeNumber(work, node.id)}</span>{node.title}</span><span className="mt-1 block line-clamp-1 text-[11px] text-[#978c82]">{node.body}</span><span className="mt-2 flex items-center gap-2 text-[10px] text-[#a29487]"><Tag tone="paper" className={range?.derived ? "opacity-55" : ""}>{timeLabel}</Tag>{refs.spans.length > 0 && <span className={refs.derived ? "opacity-55" : ""}>{refs.spans.map((span) => spanLabel(work, span)).join("、")}</span>}{refs.spans.length === 0 && <span className="opacity-55">尚未对应正文</span>}</span></span><Glyph name="more" className="text-[#b6aa9f]" /></button>{children.map((child) => <NodeTree key={child.id} node={child} depth={depth + 1} />)}</div>;
}

function PlanWorkbench() {
  const session = useSession();
  const [lineFilter, setLineFilter] = useState("l1");
  const node = work.nodes.find((item) => item.id === session.nodeId) ?? work.nodes[0];
  const selectedPoint = node.timePointId ? work.timePoints.find((point) => point.id === node.timePointId) : null;
  const refs = derivedTextRefs(work, node.id);
  const firstChapter = refs.spans[0]?.from.chapterId ?? null;
  return <div className="min-h-0 flex-1 overflow-y-auto bg-[#f7f3ee]"><PlanHeader /><div className="grid grid-cols-[minmax(0,1fr)_330px] gap-6 p-8"><main className="min-w-0"><div className="mb-5 flex items-center gap-2"><Kicker className="mr-2 text-[#a0958a]">线</Kicker>{work.lines.map((line) => <button key={line.id} type="button" onClick={() => setLineFilter(line.id)} className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] ${lineFilter === line.id ? "bg-[#172c2a] text-[#f6e7b0]" : "bg-white text-[#756b62] ring-1 ring-[#e4ddd5]"}`}><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: line.color }} />{line.title}</button>)}<button type="button" onClick={() => setLineFilter("all")} className={`rounded-full px-3 py-1.5 text-[11px] ${lineFilter === "all" ? "bg-[#172c2a] text-[#f6e7b0]" : "text-[#9c9187]"}`}>全部</button></div><div className="mb-6 rounded-xl border border-[#e4ddd5] bg-white px-4 py-3 text-[11px] text-[#80756b]"><span className="font-medium text-[#4b433b]">计划规则</span><span className="mx-2 text-[#c1b5a9]">·</span>每个节点只属于一条线，可继续分解成子线；对应正文可以有多处且互不相邻，每处可各自指定对应时间。</div><div className="space-y-3">{work.lines.filter((line) => lineFilter === "all" || line.id === lineFilter).map((line) => <section key={line.id}><div className="mb-3 flex items-center gap-2 text-[12px] font-semibold text-[#504840]"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: line.color }} />{line.title}<span className="text-[10px] font-normal text-[#aaa095]">{work.nodes.filter((node) => node.lineId === line.id).length} 个节点</span></div>{rootNodesOf(work, line.id).map((node) => <NodeTree key={node.id} node={node} />)}</section>)}</div></main><aside className="h-fit rounded-2xl border border-[#ddd4ca] bg-[#fffdf9] p-5 shadow-sm"><div className="flex items-center justify-between"><Kicker className="text-[#a0958a]">节点详情</Kicker><TinyButton className="h-7 w-7 rounded-lg p-0 text-[#958a80]"><Glyph name="more" /></TinyButton></div><h2 className="mt-3 font-serif text-[25px] leading-tight text-[#2d3733]">{node.title}</h2><textarea defaultValue={node.body} className="mt-4 h-28 w-full resize-none rounded-lg border border-[#e4ddd5] bg-[#faf8f4] p-3 text-[12px] leading-5 text-[#5f554c] outline-none focus:border-[#c69745]" /><Rule className="my-5 text-[#d8cfc4]" /><div className="space-y-4 text-[11px]"><div><div className="mb-1 text-[#a0958a]">所属线</div><div className="font-medium text-[#504840]">{work.lines.find((line) => line.id === node.lineId)?.title}</div></div><div><div className="mb-1 text-[#a0958a]">{node.textRefs.length >= 2 ? "默认对应时间" : "对应时间"}</div><select className="w-full rounded-lg border border-[#e4ddd5] bg-white px-2 py-2 text-[11px] text-[#504840]" defaultValue={node.timePointId ?? "none"}><option value="none">未指定 · 初始</option>{[...work.timePoints].sort((a, b) => a.sequence - b.sequence).map((point) => <option key={point.id} value={point.id}>{point.title}</option>)}</select></div><div><div className="mb-1 text-[#a0958a]">对应正文{refs.derived && <span className="ml-1 text-[10px] opacity-70">· 来自子线</span>}</div><div className="flex flex-col gap-1.5">{refs.spans.map((span, index) => <div key={`${span.from.chapterId}-${span.from.beatId}-${index}`} className={`flex items-center justify-between gap-2 ${refs.derived ? "opacity-55" : ""}`}><Tag tone="paper">{refs.spans.length > 1 && <span className="mr-1 opacity-60">{index + 1}</span>}{spanLabel(work, span)}</Tag>{node.textRefs.length >= 2 && node.textRefs[index] && <span className="shrink-0 text-[10px] text-[#a0958a]">{node.textRefs[index].timePointId ? timeTitle(work, node.textRefs[index].timePointId) : `${timeTitle(work, timeAt(work, node, node.textRefs[index]))} ⟨继承⟩`}</span>}</div>)}{refs.spans.length === 0 && <span className="text-[#a0958a]">尚未对应正文</span>}</div></div></div>{selectedPoint && <div className="mt-5 rounded-xl bg-[#f6f0e4] p-3"><div className="flex items-center gap-2 text-[11px] font-medium text-[#76552a]"><Glyph name="clock" />{selectedPoint.title}</div><p className="mt-1 text-[10px] leading-4 text-[#8d7962]">{selectedPoint.description}</p></div>}<button type="button" className="mt-5 w-full rounded-lg bg-[#172c2a] py-2.5 text-[11px] text-[#f6e7b0]" disabled={!firstChapter} onClick={() => { if (firstChapter) { session.setChapterId(firstChapter); session.setSurface("write"); } }}>去写对应正文 <Glyph name="arrow" /></button></aside></div></div>;
}

function WorldWorkbench() {
  const session = useSession();
  const [query, setQuery] = useState("");
  const concept = work.concepts.find((item) => item.id === session.conceptId) ?? work.concepts[0];
  const material = work.materials.find((item) => item.id === session.materialId) ?? work.materials[0];
  const settingMatches = work.concepts.filter((item) => `${item.title}${item.type}${item.description}`.includes(query));
  const materialMatches = work.materials.filter((item) => `${item.title}${item.body}${item.useWhen}`.includes(query));
  return <div className="min-h-0 flex-1 overflow-y-auto bg-[#f7f3ee]"><div className="flex items-end justify-between border-b border-[#d8cfc4] bg-[#fbfaf7] px-8 pb-4 pt-7"><div><Kicker className="text-[#a0958a]">世界之内 · 世界之外</Kicker><h1 className="mt-2 font-serif text-[30px] font-semibold text-[#2d3733]">世界观</h1><p className="mt-1 text-[11px] text-[#958a80]">设定是故事世界里成立的概念；资料是作者保留的外部材料。</p></div><button type="button" className="rounded-lg bg-[#172c2a] px-3 py-2 text-[11px] text-[#f6e7b0]"><Glyph name="plus" />新建条目</button></div><div className="grid grid-cols-[340px_minmax(0,1fr)] gap-0"><aside className="border-r border-[#d8cfc4] p-6"><div className="flex items-center gap-2 rounded-lg border border-[#ded4c9] bg-white px-3 py-2"><Glyph name="search" className="text-[#a0958a]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索设定与资料" className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" /><span className="text-[10px] text-[#b2a79c]">⌘ K</span></div><div className="mt-7 flex items-center justify-between"><div className="flex gap-1 rounded-lg bg-[#ece7e0] p-1"><button type="button" onClick={() => session.setWorldPane("setting")} className={`rounded-md px-3 py-1.5 text-[11px] ${session.worldPane === "setting" ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278]"}`}>设定 <span className="ml-1 text-[10px]">{settingMatches.length}</span></button><button type="button" onClick={() => session.setWorldPane("material")} className={`rounded-md px-3 py-1.5 text-[11px] ${session.worldPane === "material" ? "bg-white font-medium text-[#36423e] shadow-sm" : "text-[#8d8278]"}`}>资料 <span className="ml-1 text-[10px]">{materialMatches.length}</span></button></div><TinyButton className="h-7 w-7 rounded-lg p-0 text-[#927044]"><Glyph name="filter" /></TinyButton></div><div className="mt-5 space-y-1">{session.worldPane === "setting" ? settingMatches.map((item) => <button type="button" key={item.id} onClick={() => session.setConceptId(item.id)} className={`group flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left ${item.id === concept.id ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "hover:bg-white/60"}`}><span className="mt-1.5 h-2 w-2 rounded-full bg-[#7aa28f]" /><span className="min-w-0 flex-1"><span className="block text-[12px] font-medium text-[#4d4540]">{item.title}</span><span className="mt-1 block text-[10px] text-[#a2978d]">{item.type}</span></span><Glyph name="arrow" className="text-[#bdb1a5] opacity-0 group-hover:opacity-100" /></button>) : materialMatches.map((item) => <button type="button" key={item.id} onClick={() => session.setMaterialId(item.id)} className={`group flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left ${item.id === material.id ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "hover:bg-white/60"}`}><span className="mt-1.5 h-2 w-2 rounded-full bg-[#c59a62]" /><span className="min-w-0 flex-1"><span className="block text-[12px] font-medium text-[#4d4540]">{item.title}</span><span className="mt-1 block line-clamp-1 text-[10px] text-[#a2978d]">{item.useWhen}</span></span><Glyph name="arrow" className="text-[#bdb1a5] opacity-0 group-hover:opacity-100" /></button>)}</div></aside><section className="min-h-[calc(100vh-155px)] bg-[#fffdf9] px-12 py-9"><div className="mx-auto max-w-[760px]">{session.worldPane === "setting" ? <><div className="flex items-center justify-between"><div><Tag tone="green">{concept.type}</Tag><h2 className="mt-3 font-serif text-[38px] font-semibold text-[#2d3733]">{concept.title}</h2></div><TinyButton className="border border-[#d8cfc4] bg-white text-[#71675e]"><Glyph name="more" /></TinyButton></div><div className="mt-8 flex items-center justify-between rounded-xl border border-[#e0d6c9] bg-[#faf7f1] px-4 py-3"><div><div className="text-[10px] text-[#a0958a]">正在查看的描述</div><div className="mt-1 text-[12px] font-medium text-[#504840]">{timeTitle(work, session.worldTimeId)}</div></div><select className="rounded-lg border border-[#d8cfc4] bg-white px-2 py-1.5 text-[11px] text-[#6d6258]" value={session.worldTimeId ?? ""} onChange={(event) => session.setWorldTimeId(event.target.value || null)}><option value="">初始</option>{[...work.timePoints].sort((a, b) => a.sequence - b.sequence).map((point) => <option key={point.id} value={point.id}>{point.title}</option>)}</select></div><textarea defaultValue={conceptText(concept, session.worldTimeId, work.timePoints)} className="mt-6 h-64 w-full resize-none rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[17px] leading-9 text-[#3b3631] outline-none focus:border-[#c69745]" /><div className="mt-3 flex items-center justify-between text-[10px] text-[#a0958a]"><span>描述按故事时间保存；没有时间点的版本写入初始。</span><button type="button" className="text-[#9a5a00]">查看修改记录 <Glyph name="arrow" /></button></div></> : <><div className="flex items-center justify-between"><div><Tag tone="accent">参考资料</Tag><h2 className="mt-3 font-serif text-[38px] font-semibold text-[#2d3733]">{material.title}</h2></div><TinyButton className="border border-[#d8cfc4] bg-white text-[#71675e]"><Glyph name="more" /></TinyButton></div><div className="mt-8 rounded-xl bg-[#f6f0e4] p-4"><div className="text-[10px] text-[#a0958a]">何时参考</div><div className="mt-1 text-[12px] text-[#675b50]">{material.useWhen}</div></div><textarea defaultValue={material.body} className="mt-6 h-64 w-full resize-none rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[17px] leading-9 text-[#3b3631] outline-none focus:border-[#c69745]" /><div className="mt-3 text-[10px] text-[#a0958a]">资料参与检索与阅读，不会自动变成设定或故事事实。</div></>}</div></section></div></div>;
}

export function VariantA() {
  const session = useSession();
  return <div className="flex h-full flex-col bg-[#f7f3ee] text-[#38332e]"><TopBar />{session.surface === "write" && <WriteWorkbench />}{session.surface === "plan" && <PlanWorkbench />}{session.surface === "world" && <WorldWorkbench />}</div>;
}
