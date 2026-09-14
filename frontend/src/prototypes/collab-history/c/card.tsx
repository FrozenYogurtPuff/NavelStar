import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { ChangeItemView } from "../../../api/writes";
import { Markdown } from "../../../agent/markdown";
import type { Round, RoundSegment, ToolTrace } from "../../../agent/rounds";
import { toolDisplayName } from "../../../agent/toolNames";
import { basisLines } from "../../../agent/toolSummary";
import { diffChars, markClass } from "../../../diff";
import {
  lookupBeatTitle,
  lookupCardLabel,
  lookupChapterName,
  lookupPlanNodeDescendantCount,
  lookupTimePointTitle,
  OUTCOME_LABEL,
  PROPOSAL_LABEL,
  PROTO_NOW_TIME_ID,
  relativeTime,
  roundOutcome,
  roundProposals,
  toolLine,
  type ProposalState,
  type ProtoRound,
  type RoundOutcomeState,
} from "../fixture";

/**
 * 方向 C 的一轮：一张结果卡（参照 Perplexity 的来源引用、Notion AI / Linear 的活动摘要）。
 *
 * 读的顺序是作者要的顺序：**问了什么 → 结果如何 → 参考了什么 → 回复和改动**。过程（思考 + 工具）
 * 整个收进卡里的「过程」页签，默认不显示；「参考了」那一排标签是过程留在外面的痕迹，点一个就切到
 * 「过程」、停在那一步。
 *
 * **卡的外壳、「参考了」、两个页签、滚到那一步单独导出**：方向 D（合体）拿它们和 A 的气泡、回复、
 * 步骤清单拼一轮。D 是 import，不是另抄一份。
 *
 * 这几个小函数（改的是哪儿、原文新文）在 `a/` 里另有一份，是故意的：作者挑中一个方向之后另外两个
 * 整个删掉，彼此 import 的话删一个会带坏另一个。
 */

export type Decisions = {
  readonly stateOf: (item: ChangeItemView) => ProposalState;
  readonly setState: (itemId: string, state: ProposalState) => void;
};

function field(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : null;
}

function whereOf(item: ChangeItemView): string | null {
  switch (item.kind) {
    case "text.replace": {
      const id = field(item.target, "chapter_id");
      return id === null ? null : lookupChapterName(id);
    }
    case "card.description": {
      const id = field(item.target, "id");
      const card = id === null ? null : (lookupCardLabel(id)?.label ?? null);
      const at = field(item.target, "at");
      const when = at === null ? null : lookupTimePointTitle(at);
      if (card === null) return null;
      return when === null ? card : `${card} · 在「${when}」`;
    }
    case "plan.node.body": {
      const id = field(item.target, "node_id");
      return id === null ? null : (lookupCardLabel(id)?.label ?? null);
    }
    case "plan.node.add": {
      const parent = field(item.target, "parent_id");
      const label = parent === null ? null : (lookupCardLabel(parent)?.label ?? null);
      return label === null ? "计划最外层" : `「${label}」下`;
    }
    default:
      return null;
  }
}

function beforeAfter(item: ChangeItemView): { before: string | null; after: string } {
  switch (item.kind) {
    case "text.replace":
      return {
        before: field(item.base, "text") ?? field(item.target, "anchor"),
        after: field(item.payload, "text") ?? "",
      };
    case "card.description":
    case "plan.node.body":
      return {
        before: field(item.base, "description"),
        after: field(item.payload, "description") ?? "",
      };
    case "plan.node.add": {
      const title = field(item.payload, "title") ?? "";
      const body = field(item.payload, "body");
      return { before: null, after: body === null ? title : `${title}：${body}` };
    }
    default:
      return { before: null, after: item.rationale };
  }
}

// ---------------------------------------------------------------------------
// 状态的颜色：一条提议三种，一轮五种（外加「无响应」）
// ---------------------------------------------------------------------------

export type Tone = RoundOutcomeState | "failed";

export const TONE: Readonly<Record<Tone, string>> = {
  pending: "bg-[#f6ead6] text-[#8b5716]",
  adopted: "bg-[#e3efe3] text-[#2f6b41]",
  rejected: "bg-[#eee8e0] text-[#8f8378]",
  partial: "bg-[#efe7cf] text-[#6f5d1f]",
  none: "bg-[#efebe5] text-[#8c8176]",
  failed: "bg-[#f6e0e0] text-[#9c4c4c]",
};

/** 小方块用的实色，和上面的底色同一族。 */
export const DOT: Readonly<Record<Tone, string>> = {
  pending: "bg-[#d08a2c]",
  adopted: "bg-[#5d9a6c]",
  rejected: "bg-[#c4b8aa]",
  partial: "bg-[#b59a3c]",
  none: "bg-[#ddd4c8]",
  failed: "bg-[#c9706a]",
};

export function Pill({ tone, children }: { tone: Tone; children: string }) {
  return (
    <span
      className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE[tone]}`}
    >
      {children}
    </span>
  );
}

export function toneOf(entry: ProtoRound, stateOf: Decisions["stateOf"]): Tone {
  return entry.failure !== null ? "failed" : roundOutcome(entry.round, stateOf).state;
}

// ---------------------------------------------------------------------------
// 参考了
// ---------------------------------------------------------------------------

export type Source = { readonly main: string; readonly kind: string | null; readonly toolId: string };

/**
 * 从这一轮的工具调用归纳出来的来源，一次调用一个，同名的只留第一次。口径是正式代码的「根据：」
 * （`basisLines`）：没读到的那次不算，提议不算。`toolId` 就是步骤清单上那一行的 `data-step`。
 */
export function sourcesOf(round: Round): Source[] {
  const seen = new Set<string>();
  const sources: Source[] = [];
  for (const tool of round.tools) {
    const [line] = basisLines(
      [tool],
      lookupChapterName,
      lookupTimePointTitle,
      lookupCardLabel,
      lookupBeatTitle,
      lookupPlanNodeDescendantCount,
      PROTO_NOW_TIME_ID,
    );
    if (line === undefined || seen.has(line)) continue;
    seen.add(line);
    // 「青绫纸（设定卡）」拆成名字和一个小小的类别，标签上名字是主角。
    const match = /^(.*)（(.+)）$/.exec(line);
    sources.push(
      match === null
        ? { main: line, kind: null, toolId: tool.id }
        : { main: match[1], kind: match[2], toolId: tool.id },
    );
  }
  return sources;
}

/** 标签一排先露几个。 */
const SOURCES_SHOWN = 4;

export function Sources({
  sources,
  onPick,
}: {
  sources: readonly Source[];
  onPick: (toolId: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (sources.length === 0) return null;
  const shown = all ? sources : sources.slice(0, SOURCES_SHOWN);
  const hidden = sources.length - shown.length;
  return (
    <div className="mt-2.5">
      <div className="mb-1 text-[11px] text-[#a79b8d]">参考了</div>
      <div className="flex flex-wrap gap-1">
        {shown.map((source) => (
          <button
            key={source.toolId}
            type="button"
            onClick={() => onPick(source.toolId)}
            title="看这一步"
            className="flex max-w-full items-baseline gap-1 rounded-md border border-[#e8dfd3] bg-[#faf7f2] px-1.5 py-0.5 text-left text-[11px] leading-4 text-[#5c554e] transition hover:border-[#d6c3a6] hover:bg-[#fbf3e6]"
          >
            <span className="min-w-0 truncate">{source.main}</span>
            {source.kind !== null && <span className="shrink-0 text-[#b3a89c]">{source.kind}</span>}
          </button>
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-[#a0958a] hover:text-[#75695f]"
          >
            +{hidden}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 回复：正文 + 改动
// ---------------------------------------------------------------------------

/** 回复超过这么多字就先收着，露个头。 */
const LONG_ANSWER = 150;

function Answer({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_ANSWER;
  return (
    <div>
      <div
        className={`relative text-[13px] leading-6 text-[#3f3934] ${
          long && !open ? "max-h-[7.5rem] overflow-hidden" : ""
        }`}
      >
        <Markdown text={text} />
        {long && !open && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-white to-transparent" />
        )}
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="mt-0.5 text-[12px] text-[#a0958a] underline underline-offset-2 hover:text-[#75695f]"
        >
          {open ? "收起" : "展开全文"}
        </button>
      )}
    </div>
  );
}

function ChangeRow({
  item,
  tool,
  decisions,
  readOnly,
}: {
  item: ChangeItemView;
  tool: ToolTrace | undefined;
  decisions: Decisions;
  readOnly: boolean;
}) {
  const [full, setFull] = useState(false);
  const state = decisions.stateOf(item);
  const { before, after } = beforeAfter(item);
  const where = whereOf(item);
  const title = tool === undefined ? item.kind : toolDisplayName(tool.name).replace(/^提议/, "");
  return (
    <li className="rounded-lg border border-[#ece5dc] bg-[#fdfbf8] px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[12px]">
          <span className="font-medium text-[#5c4a33]">{title}</span>
          {where !== null && <span className="text-[#a0958a]"> · {where}</span>}
        </span>
        <Pill tone={state}>{PROPOSAL_LABEL[state]}</Pill>
      </div>
      <button
        type="button"
        onClick={() => setFull(!full)}
        aria-expanded={full}
        title={full ? "收起" : "看全文"}
        className={`mt-1 w-full whitespace-pre-wrap break-words text-left text-[12px] leading-5 text-[#4d4640] ${
          full ? "" : "line-clamp-3"
        } ${state === "rejected" ? "opacity-60" : ""}`}
      >
        {before === null ? (
          <span className={markClass("added")}>{after}</span>
        ) : (
          diffChars(before, after).map((part, index) => (
            <span key={index} className={markClass(part.kind)}>
              {part.text}
            </span>
          ))
        )}
      </button>
      {!readOnly && (
        <div className="mt-1.5 flex justify-end gap-3 text-[12px]">
          {state === "pending" ? (
            <>
              <button
                type="button"
                onClick={() => decisions.setState(item.id, "rejected")}
                className="text-[#8c8176] hover:text-[#5c554e]"
              >
                拒绝
              </button>
              <button
                type="button"
                onClick={() => decisions.setState(item.id, "adopted")}
                className="font-medium text-[#8b5716] hover:text-[#6a410f]"
              >
                采纳
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => decisions.setState(item.id, "pending")}
              className="text-[#a0958a] hover:text-[#75695f]"
            >
              撤回
            </button>
          )}
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// 过程
// ---------------------------------------------------------------------------

type ProcessSegment = Exclude<RoundSegment, { kind: "text" }>;

function ProcessStep({
  index,
  step,
  focused,
}: {
  index: number;
  step: ProcessSegment;
  focused: boolean;
}) {
  const [open, setOpen] = useState(false);
  const base = `flex items-start gap-2 rounded-md px-1.5 py-1 transition ${
    focused ? "bg-[#fbf1dc] ring-1 ring-[#e8cf9f]" : ""
  }`;
  const number = (
    <span className="mt-[1px] w-4 shrink-0 text-right text-[11px] tabular-nums text-[#c7bcb0]">
      {index}
    </span>
  );
  if (step.kind === "thinking") {
    return (
      <li className={base}>
        {number}
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="min-w-0 flex-1 text-left text-[12px] leading-5 text-[#a0958a] hover:text-[#8c8176]"
        >
          <span className="text-[#8c8176]">思考</span>
          {open ? (
            <div className="mt-0.5 space-y-1">
              <Markdown text={step.text} />
            </div>
          ) : (
            <div className="truncate">{step.text}</div>
          )}
        </button>
      </li>
    );
  }
  const line = toolLine(step.tool);
  return (
    <li className={base} data-step={step.tool.id}>
      {number}
      <span className="min-w-0 flex-1 text-[12px] leading-5">
        <span className="text-[#8c8176]">{line.name}</span>
        {line.summary !== null && (
          <span className="block break-words text-[#5c554e]">
            {line.summary.startsWith(line.name) ? line.summary.slice(line.name.length).replace(/^ · /, "") : line.summary}
          </span>
        )}
        {step.tool.missed && <span className="block text-[#b3a89c]">没找到</span>}
        {step.tool.proposedItemId !== null && <span className="block text-[#b3a89c]">记入清单</span>}
      </span>
    </li>
  );
}

/**
 * 滚的是离它最近的那个纵向滚动的祖先，不用 `scrollIntoView`（它会把每一层可滚的祖先都滚一遍）。
 *
 * 直接写 `scrollTop`，不用 `behavior: "smooth"`：平滑滚动靠逐帧推进，窗口不在前台时那几帧不来，
 * 实测停在原地一动不动——点了标签、页签切了、那一步却在屏幕外，等于没定位。
 */
export function scrollIntoPane(element: HTMLElement) {
  let pane = element.parentElement;
  while (pane !== null && getComputedStyle(pane).overflowY !== "auto") pane = pane.parentElement;
  if (pane === null) return;
  const top = element.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
  pane.scrollTop = Math.max(0, top - 80);
}

// ---------------------------------------------------------------------------
// 卡的外壳与页签
// ---------------------------------------------------------------------------

/**
 * 一轮一张白卡，头上一行「第 N 轮 · 时间」。卡与卡之间的空隙就是轮与轮的分隔。
 *
 * `highlight`：D 的快速跳转落到这一轮时闪一下底色，让眼睛找到落点。写成行内样式带过渡：
 * 关掉时底色从暖黄退回白，不是一下子跳回去。
 */
export function RoundShell({
  ordinal,
  createdAt,
  innerRef,
  highlight = false,
  children,
}: {
  ordinal: number;
  createdAt: string;
  innerRef?: Ref<HTMLElement>;
  highlight?: boolean;
  children: ReactNode;
}) {
  return (
    <article
      ref={innerRef}
      style={{
        backgroundColor: highlight ? "#fbf0d9" : undefined,
        transition: "background-color 700ms ease",
      }}
      className="rounded-xl border border-[#e6ddd1] bg-white px-3.5 pb-3 pt-2.5 shadow-[0_1px_2px_rgba(60,40,20,0.04)]"
    >
      <div className="text-[11px] text-[#b3a89c]">
        第 {ordinal} 轮 · {relativeTime(createdAt)}
      </div>
      {children}
    </article>
  );
}

export type RoundTab = "reply" | "process";

/** 「回复 | 过程 · N 步」两个页签。 */
export function RoundTabs({
  tab,
  steps,
  onTab,
}: {
  tab: RoundTab;
  steps: number;
  onTab: (tab: RoundTab) => void;
}) {
  return (
    <div role="tablist" className="mt-3 flex gap-4 border-b border-[#efe8de] text-[12px]">
      <TabButton active={tab === "reply"} onClick={() => onTab("reply")}>
        回复
      </TabButton>
      <TabButton active={tab === "process"} onClick={() => onTab("process")}>
        {`过程 · ${steps} 步`}
      </TabButton>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px border-b-2 pb-1.5 transition ${
        active
          ? "border-[#8b5716] font-medium text-[#3f4844]"
          : "border-transparent text-[#a0958a] hover:text-[#75695f]"
      }`}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 一张卡
// ---------------------------------------------------------------------------

export function DossierCard({
  entry,
  ordinal,
  decisions,
  readOnly,
}: {
  entry: ProtoRound;
  /** 这一条里的第几轮。 */
  ordinal: number;
  decisions: Decisions;
  readOnly: boolean;
}) {
  const { round, failure, createdAt } = entry;
  const [tab, setTab] = useState<RoundTab>("reply");
  const [focusedTool, setFocusedTool] = useState<string | null>(null);
  const [questionOpen, setQuestionOpen] = useState(false);
  const cardRef = useRef<HTMLElement>(null);

  const outcome = roundOutcome(round, decisions.stateOf);
  const proposals = roundProposals(round);
  const sources = sourcesOf(round);
  const steps = round.segments.filter((segment): segment is ProcessSegment => segment.kind !== "text");
  const answer = round.answer.trim();

  useEffect(() => {
    if (tab !== "process" || focusedTool === null) return;
    const step = cardRef.current?.querySelector<HTMLElement>(`[data-step="${focusedTool}"]`);
    if (step !== null && step !== undefined) scrollIntoPane(step);
  }, [tab, focusedTool]);

  const pickSource = (toolId: string) => {
    setTab("process");
    setFocusedTool(toolId);
  };

  return (
    <RoundShell ordinal={ordinal} createdAt={createdAt} innerRef={cardRef}>
      <button
        type="button"
        onClick={() => setQuestionOpen(!questionOpen)}
        className={`mt-1 block w-full break-words text-left font-serif text-[15px] font-semibold leading-6 text-[#2f3a37] ${
          questionOpen ? "" : "line-clamp-3"
        }`}
      >
        {round.question}
      </button>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {failure !== null ? (
          <Pill tone="failed">无响应</Pill>
        ) : outcome.state === "none" ? (
          <span className="text-[12px] text-[#8c8176]">只讨论，未提议</span>
        ) : (
          <>
            <Pill tone={outcome.state}>{OUTCOME_LABEL[outcome.state]}</Pill>
            <span className="text-[12px] text-[#75695f]">提议 {proposals.length} 处改动</span>
          </>
        )}
      </div>

      <Sources sources={sources} onPick={pickSource} />

      {failure !== null ? (
        <div className="mt-3 rounded-lg bg-[#fbf1ee] px-2.5 py-2 text-[12px] leading-5">
          <div className="text-[#8a5a52]">{failure.message}</div>
          {failure.remedy !== null && <div className="text-[#a0958a]">{failure.remedy}</div>}
          {!readOnly && (
            <button
              type="button"
              className="mt-1.5 rounded-md border border-[#e3c4bd] bg-white px-2.5 py-0.5 text-[12px] text-[#8a5a52] transition hover:bg-[#fff8f6]"
            >
              重试
            </button>
          )}
        </div>
      ) : (
        <>
          {steps.length > 0 && <RoundTabs tab={tab} steps={steps.length} onTab={setTab} />}
          {tab === "reply" || steps.length === 0 ? (
            <div className="mt-2.5 space-y-2.5">
              {answer !== "" && <Answer text={answer} />}
              {proposals.length > 0 && (
                <ul className="space-y-1.5">
                  {proposals.map((item) => (
                    <ChangeRow
                      key={item.id}
                      item={item}
                      tool={round.tools.find((tool) => tool.proposedItemId === item.id)}
                      decisions={decisions}
                      readOnly={readOnly}
                    />
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <ol className="mt-2 space-y-0.5">
              {steps.map((step, index) => (
                <ProcessStep
                  key={index}
                  index={index + 1}
                  step={step}
                  focused={step.kind === "tool" && step.tool.id === focusedTool}
                />
              ))}
            </ol>
          )}
        </>
      )}
    </RoundShell>
  );
}
