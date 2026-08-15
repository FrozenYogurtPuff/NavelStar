import { useState } from "react";
import { work } from "../fixture";
import {
  chapterTitle,
  childrenOf,
  conceptText,
  derivedTextRefs,
  derivedTimeRange,
  effectiveTime,
  nodeNumber,
  rootNodesOf,
  spanLabel,
  timeAt,
  timeTitle,
} from "../model";
import { beatForParagraph, paragraphs } from "../manuscript";
import { useChapter, useSession } from "../session";
import type { PlanNode, Surface } from "../types";
import { Glyph, Kicker, Meter, Rule, Tag, TinyButton } from "../ui";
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

function ChapterRail() {
  const session = useSession();
  const { chapter } = useChapter();
  return (
    <aside className="flex min-h-0 w-[230px] shrink-0 flex-col border-r border-[#d8cfc4] bg-[#f4f0ea]">
      <div className="flex items-center justify-between px-4 pb-3 pt-5">
        <div>
          <Kicker className="text-[#988d82]">作品结构</Kicker>
          <div className="mt-1 text-[12px] font-medium text-[#4f4842]">卷与章</div>
        </div>
        <TinyButton className="h-7 w-7 rounded-lg bg-white p-0 text-[#977044] shadow-sm ring-1 ring-[#ded4c9]" aria-label="新建"><Glyph name="plus" /></TinyButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        {work.volumes.map((volume) => (
          <div key={volume.id} className="mb-5">
            <div className="flex items-center gap-2 px-2 pb-2 text-[11px] font-semibold text-[#766b60]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#d79a35]" />{volume.title}
            </div>
            {work.chapters.filter((item) => item.volumeId === volume.id).map((item) => (
              <div key={item.id}>
                <button
                  type="button"
                  onClick={() => { session.setChapterId(item.id); session.setParagraph(null); }}
                  className={`group mb-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition ${item.id === chapter.id ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "hover:bg-white/60"}`}
                >
                  <span className={`text-[11px] ${item.id === chapter.id ? "text-[#b87819]" : "text-[#a79b8d]"}`}>{item.id === chapter.id ? "▾" : "·"}</span>
                  <span className={`min-w-0 flex-1 truncate text-[12px] ${item.id === chapter.id ? "font-semibold text-[#2c3734]" : "text-[#645b53]"}`}>{item.title.replace(/^第.+章\s/, "")}</span>
                  <span className="text-[10px] text-[#aaa095]">{item.wordCount || "—"}</span>
                </button>
                {item.id === chapter.id && item.beats.length > 0 && (
                  <div className="mb-2 ml-5 border-l border-[#d8cfc4] pl-2">
                    {item.beats.map((beat) => (
                      <button
                        type="button"
                        key={beat.id}
                        onClick={() => session.setBeatId(beat.id)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] ${session.beatId === beat.id ? "bg-[#f8e8e6] text-[#97433b]" : "text-[#958a7f] hover:text-[#5a5149]"}`}
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full bg-[#c69745]" />
                        <span className="truncate">{beat.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
        <button type="button" className="flex w-full items-center gap-2 rounded-lg border border-dashed border-[#cfc4b8] px-3 py-2 text-left text-[11px] text-[#a09284] hover:bg-white/50"><Glyph name="plus" />新建章</button>
      </div>
      <div className="border-t border-[#d8cfc4] p-3">
        <button type="button" onClick={() => session.setSearchOpen(true)} className="flex w-full items-center gap-2 rounded-lg bg-white px-3 py-2 text-left text-[11px] text-[#756b62] shadow-sm ring-1 ring-[#e3dbd2]"><Glyph name="search" className="text-[16px]" />搜索全书 <span className="ml-auto text-[10px] text-[#b4a99e]">⌘ K</span></button>
      </div>
    </aside>
  );
}

function TimeBadge() {
  const { session, chapter, derived, time } = useChapter();
  return (
    <div className="flex items-center gap-2 rounded-lg border border-[#ded4c9] bg-[#faf7f1] px-3 py-2 text-[11px] text-[#62584e]">
      <Glyph name="clock" className="text-[14px] text-[#b87819]" />
      <span>有效时点</span>
      <strong className="font-medium text-[#332f2b]">{time.title}</strong>
      <span className="text-[#a79b8d]">· {time.source}</span>
      <select
        aria-label="本轮覆盖时点"
        className="ml-1 max-w-[100px] border-0 bg-transparent text-[10px] text-[#9a5a00] outline-none"
        value={session.timeOverride ?? "auto"}
        onChange={(event) => session.setTimeOverride(event.target.value === "auto" ? null : event.target.value)}
      >
        <option value="auto">按规则</option>
        <option value="">本轮用基线</option>
        {work.timePoints.map((point) => <option key={point.id} value={point.id}>本轮用 {point.title}</option>)}
      </select>
      <span className="hidden">{chapter.id}{derived.id}</span>
    </div>
  );
}

function ManuscriptCanvas() {
  const { session, chapter } = useChapter();
  const lines = paragraphs(chapter.text);
  const selected = session.paragraph;
  return (
    <section className="min-h-0 flex-1 overflow-y-auto bg-[#fffdf9]">
      <div className="mx-auto max-w-[760px] px-14 pb-36 pt-9">
        <div className="mb-9 flex items-end justify-between border-b border-[#e4ddd5] pb-5">
          <div>
            <Kicker className="text-[#a0958a]">{work.volumes.find((volume) => volume.id === chapter.volumeId)?.title}</Kicker>
            <h1 className="mt-2 font-serif text-[31px] font-semibold tracking-tight text-[#2b3432]">{chapter.title}</h1>
            <div className="mt-2 text-[11px] text-[#9b9086]">{chapter.wordCount} 字 · 最近编辑 今天 14:02</div>
          </div>
          <div className="flex flex-col items-end gap-2"><TimeBadge /><button type="button" onClick={() => session.setHistoryOpen(true)} className="flex items-center gap-1 text-[11px] text-[#897d72] hover:text-[#9a5a00]"><Glyph name="history" />修订历史</button></div>
        </div>
        <div className="space-y-1">
          {lines.map((line, index) => {
            const beat = beatForParagraph(index);
            const active = selected === index;
            return (
              <div key={index} className={`group relative rounded-xl px-5 py-3 transition ${active ? "bg-[#fff8eb] shadow-[0_2px_12px_rgba(151,111,45,0.08)] ring-1 ring-[#efd9a7]" : "hover:bg-[#faf7f1]"}`}>
                <div className={`mb-2 flex items-center gap-2 text-[10px] font-medium tracking-[0.12em] ${active ? "text-[#b87819]" : "text-[#b4aaa0]"}`}>
                  <span className="h-1.5 w-1.5 rounded-full bg-[#e4b65d]" />{beat.title}
                  {active && <Tag tone="accent" className="tracking-normal">当前焦点</Tag>}
                </div>
                <button type="button" onClick={() => { session.setParagraph(index); session.setBeatId(beat.id); }} className="block w-full text-left font-serif text-[18px] leading-[2.05] text-[#302d2a] outline-none">{line}</button>
                {active && <div className="mt-3 flex items-center gap-2 border-t border-[#eddcb9] pt-2 text-[10px] text-[#a58c69]"><Glyph name="target" />已选中这段 · 右侧可发起协作</div>}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function CollaborationRail() {
  const { session, chapter, time } = useChapter();
  const lines = paragraphs(chapter.text);
  const [mode, setMode] = useState<"ask" | "context" | "result">("ask");
  const included = session.context.filter((item) => item.included).length;
  const candidate = work.candidates.find((item) => item.id === session.candidateId)!;
  return (
    <aside className="flex min-h-0 w-[348px] shrink-0 flex-col border-l border-[#d8cfc4] bg-[#f7f4ef]">
      <div className="border-b border-[#ded6cd] px-5 pb-3 pt-5">
        <div className="flex items-start justify-between"><div><Kicker className="text-[#a0958a]">协作焦点</Kicker><div className="mt-1 text-[12px] font-medium text-[#3f4844]">{session.paragraph === null ? "选一段正文开始" : "第三章 · 未拆的信"}</div></div><Tag tone="green">{time.title}</Tag></div>
        <p className="mt-3 line-clamp-3 text-[12px] leading-5 text-[#716860]">{session.paragraph === null ? "选中正文后，这里会显示焦点、有效时点与可用的作品知识。" : lines[session.paragraph]}</p>
      </div>
      <div className="flex border-b border-[#ded6cd] px-3 pt-2">
        {([ ["ask", "提问"], ["context", `上下文 ${included}`], ["result", "结果"] ] as const).map(([id, label]) => <button type="button" key={id} onClick={() => setMode(id)} className={`flex-1 border-b-2 px-2 pb-2 text-[11px] ${mode === id ? "border-[#b87819] font-semibold text-[#8b5716]" : "border-transparent text-[#9d9389]"}`}>{label}</button>)}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {mode === "ask" && <>
          <div className="mb-4 rounded-xl border border-[#e1d8ce] bg-white p-3"><div className="mb-2 flex items-center justify-between"><Kicker className="text-[#9e9388]">本轮要求</Kicker><Tag tone="pink">草稿</Tag></div><textarea value={session.compose} onChange={(event) => session.setCompose(event.target.value)} rows={4} className="w-full resize-none border-0 bg-transparent p-0 text-[13px] leading-6 text-[#403a35] outline-none" /></div>
          <button type="button" onClick={() => setMode("context")} className="mb-3 flex w-full items-center justify-between rounded-xl border border-[#e4d9cb] bg-[#fffaf1] px-3 py-3 text-left"><span className="flex items-center gap-2 text-[11px] font-medium text-[#6e5a3e]"><Glyph name="link" />发送前检查上下文</span><span className="text-[10px] text-[#a68f6e]">{included} 项 <Glyph name="arrow" /></span></button>
          <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setMode("result")} className="rounded-lg bg-[#172c2a] px-3 py-2.5 text-[12px] font-medium text-[#f6e7b0] shadow-sm">要一版正文 <Glyph name="arrow" /></button><button type="button" onClick={() => setMode("result")} className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-2.5 text-[12px] text-[#5f554c]">只要分析</button></div>
          <div className="mt-6"><Kicker className="mb-3 text-[#a0958a]">最近脉络</Kicker>{work.thread.map((entry) => <div key={entry.id} className="mb-3 flex gap-2 text-[11px] leading-5 text-[#766d65]"><span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${entry.role === "author" ? "bg-[#b87819]" : "bg-[#a7beb5]"}`} /><span>{entry.text}</span></div>)}</div>
        </>}
        {mode === "context" && <>
          <div className="mb-3 flex items-center justify-between"><div className="text-[12px] font-medium text-[#3f4844]">实际送出的内容</div><button type="button" onClick={() => setMode("ask")} className="text-[11px] text-[#99734a]">返回提问</button></div>
          <p className="mb-4 text-[11px] leading-5 text-[#93887d]">自动提出的内容只是建议。你可以剔除任何一项，实际清单会随本轮保存。</p>
          {session.context.map((item) => <label key={item.id} className={`mb-2 flex cursor-pointer gap-2 rounded-xl border p-3 ${item.included ? "border-[#e1d4c3] bg-white" : "border-transparent bg-[#eeeae5] opacity-60"}`}><input type="checkbox" checked={item.included} onChange={() => session.toggleContext(item.id)} className="mt-0.5 accent-[#b87819]" /><span><div className="text-[11px] font-medium text-[#514840]">{item.title}</div><div className="mt-1 text-[10px] leading-4 text-[#958a80]">{item.excerpt}</div></span></label>)}
          <button type="button" onClick={() => setMode("result")} className="mt-3 w-full rounded-lg bg-[#172c2a] py-2.5 text-[12px] text-[#f6e7b0]">确认清单并继续</button>
        </>}
        {mode === "result" && <>
          <div className="mb-4 flex items-center justify-between"><div><Kicker className="text-[#a0958a]">候选与分析</Kicker><div className="mt-1 text-[12px] text-[#5d554e]">来自本轮 · 上下文 {included} 项</div></div><button type="button" onClick={() => setMode("ask")} className="text-[11px] text-[#99734a]">继续讨论</button></div>
          <div className="rounded-xl border border-[#e1d6c8] bg-white p-4"><div className="flex items-center justify-between"><Tag tone="accent">{candidate.label} · 纯正文</Tag><span className="text-[10px] text-[#a49a90]">可编辑</span></div><p className="mt-3 font-serif text-[15px] leading-7 text-[#39332e]">{candidate.text}</p><div className="mt-4 flex gap-2"><TinyButton className="bg-[#172c2a] text-[#f6e7b0]">预览差异</TinyButton><TinyButton className="border border-[#d8cfc4] bg-white text-[#655a51]">再要一版</TinyButton></div></div>
          <div className="mt-3 space-y-2">{work.analysis.map((item) => <div key={item.id} className="rounded-xl bg-[#efebe5] p-3"><div className="flex items-center gap-2 text-[12px] font-medium text-[#474039]"><Glyph name="spark" className="text-[#b87819]" />{item.title}</div><p className="mt-1 text-[11px] leading-5 text-[#776e65]">{item.body}</p><div className="mt-2 text-[10px] text-[#a1988d]">依据 · {item.evidence}</div></div>)}</div>
        </>}
      </div>
      <div className="border-t border-[#ded6cd] px-5 py-3 text-[10px] text-[#9b9086]">有效时点来自 {time.source}。本轮覆盖不会写回作品。</div>
    </aside>
  );
}

function HistorySheet() {
  const session = useSession();
  return <div className="absolute inset-0 z-40 bg-[#172c2a]/20" onClick={() => session.setHistoryOpen(false)}><div className="absolute right-0 top-0 h-full w-[410px] overflow-y-auto border-l border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl" onClick={(event) => event.stopPropagation()}><div className="flex items-start justify-between"><div><Kicker className="text-[#9c9187]">版本与恢复</Kicker><h2 className="mt-2 font-serif text-2xl text-[#2d3733]">第三章的修订</h2></div><button type="button" onClick={() => session.setHistoryOpen(false)} className="text-xl text-[#a3988e]">×</button></div><p className="mt-3 text-[11px] leading-5 text-[#8b8076]">自动保存形成不可变修订。恢复会生成新修订，历史不会被抹掉。</p><div className="mt-6 space-y-2">{work.revisions.map((item, index) => <div key={item.id} className={`rounded-xl border p-3 ${index === work.revisions.length - 1 ? "border-[#e8c982] bg-[#fff8e8]" : "border-[#e4ddd5] bg-white"}`}><div className="flex items-start gap-3"><span className="mt-1 h-2 w-2 rounded-full bg-[#b87819]" /><div className="min-w-0 flex-1"><div className="flex items-center justify-between text-[12px] font-medium text-[#484039]"><span>{item.summary}</span><span className="text-[10px] font-normal text-[#a59b91]">{item.at}</span></div><div className="mt-1 text-[10px] text-[#a1988e]">{item.source}{item.bookmark ? ` · 书签「${item.bookmark}」` : ""}</div></div></div><div className="mt-3 flex gap-2 pl-5"><TinyButton className="border border-[#d8cfc4] bg-white text-[#665b52]">查看差异</TinyButton>{index !== work.revisions.length - 1 && <TinyButton className="text-[#9a5a00]">恢复这一版</TinyButton>}</div></div>)}</div><div className="mt-5 rounded-xl border border-dashed border-[#d8cfc4] p-4 text-center text-[11px] text-[#998e84]"><Glyph name="plus" /> 给某一版加书签</div></div></div>;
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
