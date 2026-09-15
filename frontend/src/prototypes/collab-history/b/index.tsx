import { useMemo, useState, type ReactNode } from "react";
import type { ChangeItemView } from "../../../api/writes";
import { Markdown } from "../../../agent/markdown";
import type { Round, ToolTrace } from "../../../agent/rounds";
import {
  OUTCOME_LABEL,
  PROPOSAL_LABEL,
  PROTO_CURRENT_THREAD_ID,
  PROTO_THREADS,
  basisOf,
  chapterName,
  relativeTime,
  roundOutcome,
  roundProposals,
  timeBucket,
  toolLine,
  useProposalStates,
  type ProposalState,
  type ProtoRound,
  type ProtoThread,
  type RoundOutcomeState,
  type TimeBucket,
} from "../fixture";
import { PrototypeFrame } from "../frame";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8b5716]/45 focus-visible:ring-offset-2 focus-visible:ring-offset-[#f7f4ef]";

const OUTCOME_STYLE: Readonly<Record<RoundOutcomeState, string>> = {
  none: "border-[#ded6cc] bg-[#f3eee8] text-[#75695f]",
  pending: "border-[#dfb7a8] bg-[#f8e9e2] text-[#9a4838]",
  adopted: "border-[#b9cbbd] bg-[#e9f0e9] text-[#54705d]",
  rejected: "border-[#d3cbc1] bg-[#eeeae5] text-[#756e67]",
  partial: "border-[#ddc18e] bg-[#f5ecd9] text-[#8b5716]",
};

const NODE_MARK: Readonly<Record<TraceNodeKind, string>> = {
  author: "border-[#b87819] bg-[#fbf3e5] text-[#8b5716]",
  thinking: "border-[#cbbfb3] bg-[#f7f4ef] text-[#81766d]",
  tool: "border-[#9fb6ad] bg-[#edf3ef] text-[#4f6f63]",
  answer: "border-[#7f9d91] bg-[#e9f0ed] text-[#365f52]",
  proposal: "border-[#c79955] bg-[#f8eddc] text-[#8b5716]",
  failure: "border-[#cf9c93] bg-[#f7e8e5] text-[#9c4c4c]",
};

type TraceNodeKind = "author" | "thinking" | "tool" | "answer" | "proposal" | "failure";

type TraceNode =
  | { readonly kind: "author"; readonly text: string }
  | { readonly kind: "thinking"; readonly text: string }
  | { readonly kind: "tool"; readonly tool: ToolTrace }
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "proposal"; readonly item: ChangeItemView }
  | { readonly kind: "failure"; readonly round: ProtoRound };

type ProposalFace = {
  readonly title: string;
  readonly before: string;
  readonly after: string;
};

type ThreadTotals = {
  readonly tools: number;
  readonly pending: number;
  readonly adopted: number;
  readonly rejected: number;
};

const BUCKETS: readonly TimeBucket[] = ["今天", "昨天", "更早"];

function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function field(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function printable(value: unknown): string {
  if (value === null) return "无";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function sentenceHead(text: string, limit = 34): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : flat;
}

function proposalFace(item: ChangeItemView): ProposalFace {
  const target = asRecord(item.target);
  const payload = asRecord(item.payload);
  const base = asRecord(item.base);

  if (item.kind === "text.replace") {
    return {
      title: "改正文",
      before: field(base, "text") ?? field(target, "anchor") ?? "（原文不在手上）",
      after: field(payload, "text") ?? "（提议文本不在手上）",
    };
  }
  if (item.kind === "plan.node.body") {
    return {
      title: "改计划节点描述",
      before: field(base, "description") ?? "（原描述不在手上）",
      after: field(payload, "description") ?? "（提议描述不在手上）",
    };
  }
  if (item.kind === "card.description") {
    return {
      title: "改设定卡描述",
      before: field(base, "description") ?? "（原描述不在手上）",
      after: field(payload, "description") ?? "（提议描述不在手上）",
    };
  }
  if (item.kind === "plan.node.add") {
    const title = field(payload, "title") ?? "未命名节点";
    const body = field(payload, "body");
    return {
      title: "新建计划节点",
      before: "（无）",
      after: body === null ? title : `${title}\n${body}`,
    };
  }
  return {
    title: item.kind,
    before: printable(item.base),
    after: printable(item.payload),
  };
}

function outcomeBadge(state: RoundOutcomeState) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium leading-4 ${OUTCOME_STYLE[state]}`}
    >
      {OUTCOME_LABEL[state]}
    </span>
  );
}

function StepHeader({
  number,
  kind,
  label,
  name,
  expandable = false,
}: {
  number: number;
  kind: TraceNodeKind;
  label: string;
  name?: string;
  expandable?: boolean;
}) {
  return (
    <span className="relative z-[1] grid min-w-0 grid-cols-[10px_21px_max-content_minmax(0,1fr)] items-center gap-x-1.5">
      <span
        aria-hidden="true"
        className="inline-block w-2.5 origin-center text-center text-[9px] leading-none text-[#8b5716] transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none"
      >
        {expandable ? "▶" : ""}
      </span>
      <span
        className={`relative z-[1] grid h-[21px] w-[21px] place-items-center rounded-full border text-[9px] font-semibold leading-none tabular-nums ${NODE_MARK[kind]}`}
      >
        {String(number).padStart(2, "0")}
      </span>
      <span className="whitespace-nowrap text-[10px] font-medium leading-4 tracking-[0.08em] text-[#91867c]">
        {label}
      </span>
      {name === undefined ? null : (
        <span className="min-w-0 truncate text-[12px] font-semibold leading-5 text-[#4f685f]">
          {name}
        </span>
      )}
    </span>
  );
}

function TraceStep({ children }: { children: ReactNode }) {
  return (
    <li className="relative min-w-0 pb-4 after:absolute after:-bottom-px after:left-[26px] after:top-[21px] after:z-0 after:w-px after:bg-[#d7cec3] after:content-[''] last:pb-1 last:after:hidden">
      {children}
    </li>
  );
}

function ValueRows({ value }: { value: unknown }) {
  const record = asRecord(value);
  const entries = Object.entries(record);
  if (entries.length === 0) {
    return <p className="break-words text-[11px] leading-5 text-[#81766d]">{printable(value)}</p>;
  }
  return (
    <dl className="space-y-1">
      {entries.map(([key, one]) => (
        <div key={key} className="grid min-w-0 grid-cols-[minmax(54px,0.34fr)_minmax(0,1fr)] gap-2">
          <dt className="break-all font-mono text-[10px] leading-5 text-[#a0958a]">{key}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-all text-[11px] leading-5 text-[#6f665e]">
            {printable(one)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function RawJson({ tool }: { tool: ToolTrace }) {
  return (
    <details className="mt-2 border-t border-[#e7ded4] pt-2">
      <summary
        className={`cursor-pointer text-[11px] text-[#8b5716] underline decoration-[#cdb58f] underline-offset-2 ${FOCUS_RING}`}
      >
        原始 JSON
      </summary>
      <div className="mt-2 space-y-2">
        <div>
          <div className="mb-0.5 text-[10px] text-[#a0958a]">args</div>
          <pre className="whitespace-pre-wrap break-all rounded-md bg-[#eee9e2] p-2 font-mono text-[10px] leading-4 text-[#75695f]">
            {tool.args}
          </pre>
        </div>
        <div>
          <div className="mb-0.5 text-[10px] text-[#a0958a]">result</div>
          <pre className="whitespace-pre-wrap break-all rounded-md bg-[#eee9e2] p-2 font-mono text-[10px] leading-4 text-[#75695f]">
            {tool.result ?? "null"}
          </pre>
        </div>
      </div>
    </details>
  );
}

function ThinkingNode({ text, number }: { text: string; number: number }) {
  return (
    <details className="group min-w-0">
      <summary
        className={`block min-w-0 cursor-pointer list-none [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
      >
        <StepHeader number={number} kind="thinking" label="思考" name="分析过程" expandable />
        <span className="ml-[43px] mt-1 block min-w-0 break-words text-[11px] leading-4 text-[#81766d]">
          {sentenceHead(text)}
        </span>
      </summary>
      <div className="ml-[43px] mt-2 min-w-0 border-l border-[#ddd4c9] pl-2.5 text-[12px] leading-5 text-[#81766d]">
        <Markdown text={text} />
      </div>
    </details>
  );
}

function ToolNode({ tool, number }: { tool: ToolTrace; number: number }) {
  const line = toolLine(tool);
  const args = parseJson(tool.args);
  const result = parseJson(tool.result);
  return (
    <details className="group min-w-0">
      <summary
        className={`block min-w-0 cursor-pointer list-none [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
      >
        <StepHeader number={number} kind="tool" label="工具" name={line.name} expandable />
        {line.summary === null ? null : (
          <span className="ml-[43px] mt-1 block min-w-0 break-words text-[11px] leading-4 text-[#81766d]">
            {line.summary}
          </span>
        )}
      </summary>
      <div className="ml-[43px] mt-2 min-w-0 rounded-lg border border-[#ddd8d0] bg-[#fbfaf7] p-2.5">
        <section>
          <h5 className="mb-1 text-[10px] font-medium text-[#91867c]">参数</h5>
          <ValueRows value={args} />
        </section>
        <section className="mt-2 border-t border-[#ece5dc] pt-2">
          <h5 className="mb-1 flex items-center gap-1.5 text-[10px] font-medium text-[#91867c]">
            结果
            {tool.missed && (
              <span className="rounded-full bg-[#f3e8e4] px-1.5 text-[9px] text-[#9c4c4c]">未找到</span>
            )}
          </h5>
          <ValueRows value={result} />
        </section>
        <RawJson tool={tool} />
      </div>
    </details>
  );
}

function ProposalNode({
  item,
  state,
  onState,
}: {
  item: ChangeItemView;
  state: ProposalState;
  onState: (state: ProposalState) => void;
}) {
  const face = proposalFace(item);
  return (
    <div className="rounded-lg border border-[#dfcfba] bg-[#fcf8f0] p-2.5">
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium leading-5 text-[#5d5044]">{face.title}</div>
          <p className="mt-0.5 text-[11px] leading-4 text-[#81766d]">{item.rationale}</p>
        </div>
        <span
          className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${
            state === "pending"
              ? "border-[#dfb7a8] bg-[#f8e9e2] text-[#9a4838]"
              : state === "adopted"
                ? "border-[#b9cbbd] bg-[#e9f0e9] text-[#54705d]"
                : "border-[#d3cbc1] bg-[#eeeae5] text-[#756e67]"
          }`}
        >
          {PROPOSAL_LABEL[state]}
        </span>
      </div>
      <details className="mt-2">
        <summary className={`cursor-pointer text-[11px] text-[#8b5716] ${FOCUS_RING}`}>
          查看前后
        </summary>
        <div className="mt-2 space-y-2 border-t border-[#e7ded4] pt-2">
          <div>
            <div className="mb-0.5 text-[10px] text-[#a0958a]">原来</div>
            <p className="whitespace-pre-wrap break-words font-serif text-[12px] leading-5 text-[#8b8177]">
              {face.before}
            </p>
          </div>
          <div>
            <div className="mb-0.5 text-[10px] text-[#a0958a]">提议</div>
            <p className="whitespace-pre-wrap break-words font-serif text-[12px] leading-5 text-[#5a5149]">
              {face.after}
            </p>
          </div>
        </div>
      </details>
      <div className="mt-2 grid grid-cols-2 gap-1.5" aria-label="处理提议">
        <button
          type="button"
          aria-pressed={state === "adopted"}
          onClick={() => onState("adopted")}
          className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition ${FOCUS_RING} ${
            state === "adopted"
              ? "border-[#779081] bg-[#607c6b] text-white"
              : "border-[#c9d4ca] bg-white text-[#54705d] hover:bg-[#edf3ee]"
          }`}
        >
          采纳
        </button>
        <button
          type="button"
          aria-pressed={state === "rejected"}
          onClick={() => onState("rejected")}
          className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition ${FOCUS_RING} ${
            state === "rejected"
              ? "border-[#9a8e84] bg-[#81766d] text-white"
              : "border-[#d6cec5] bg-white text-[#75695f] hover:bg-[#f1ece7]"
          }`}
        >
          拒绝
        </button>
      </div>
    </div>
  );
}

function nodesOf(entry: ProtoRound): TraceNode[] {
  const nodes: TraceNode[] = [{ kind: "author", text: entry.round.question }];
  for (const segment of entry.round.segments) {
    if (segment.kind === "thinking") nodes.push({ kind: "thinking", text: segment.text });
    if (segment.kind === "tool") {
      nodes.push({ kind: "tool", tool: segment.tool });
      if (segment.tool.proposedItemId !== null) {
        const proposal = roundProposals(entry.round).find(
          (item) => item.id === segment.tool.proposedItemId,
        );
        if (proposal !== undefined) nodes.push({ kind: "proposal", item: proposal });
      }
    }
    if (segment.kind === "text") nodes.push({ kind: "answer", text: segment.text });
  }
  if (entry.round.answerUnavailable) {
    nodes.push({ kind: "failure", round: entry });
  } else if (entry.failure !== null) {
    nodes.push({ kind: "failure", round: entry });
  }
  return nodes;
}

function RoundTrace({
  entry,
  roundNumber,
  stateOf,
  setState,
}: {
  entry: ProtoRound;
  roundNumber: number;
  stateOf: (item: ChangeItemView) => ProposalState;
  setState: (itemId: string, state: ProposalState) => void;
}) {
  const nodes = nodesOf(entry);
  const basis = basisOf(entry.round);
  const outcome = roundOutcome(entry.round, stateOf);
  return (
    <article className="border-t border-[#ddd4c9] px-3.5 py-4 first:border-t-0">
      <header className="mb-4">
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold text-[#3f4844]">第 {roundNumber} 轮</h3>
          <span className="text-[10px] tabular-nums text-[#a0958a]">
            {relativeTime(entry.createdAt)}
          </span>
          <span className="ml-auto">{outcomeBadge(outcome.state)}</span>
        </div>
        <div className="mt-1.5 text-[10px] tabular-nums text-[#81766d]">
          {nodes.length} 步 · {entry.round.tools.length} 次工具 · {outcome.proposals.length} 条提议
        </div>
        {basis.length > 0 && (
          <details className="mt-2">
            <summary className={`cursor-pointer text-[11px] leading-4 text-[#8b5716] ${FOCUS_RING}`}>
              读了 {basis.length} 处材料
            </summary>
            <ul className="mt-1.5 space-y-1 border-l border-[#d9c8ad] pl-2.5 text-[10px] leading-4 text-[#81766d]">
              {basis.map((line, index) => (
                <li key={`${line}-${index}`} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
          </details>
        )}
      </header>
      <ol className="m-0 min-w-0 list-none p-0">
        {nodes.map((node, index) => {
          const number = index + 1;
          if (node.kind === "author") {
            return (
              <TraceStep key={`${number}-author`}>
                <StepHeader number={number} kind="author" label="作者" />
                <div className="ml-[43px] mt-1 min-w-0">
                  <p className="whitespace-pre-wrap break-words text-[12px] font-medium leading-5 text-[#4a433d]">
                    {node.text}
                  </p>
                </div>
              </TraceStep>
            );
          }
          if (node.kind === "thinking") {
            return (
              <TraceStep key={`${number}-thinking`}>
                <ThinkingNode text={node.text} number={number} />
              </TraceStep>
            );
          }
          if (node.kind === "tool") {
            return (
              <TraceStep key={`${number}-${node.tool.id}`}>
                <ToolNode tool={node.tool} number={number} />
              </TraceStep>
            );
          }
          if (node.kind === "answer") {
            return (
              <TraceStep key={`${number}-answer`}>
                <StepHeader number={number} kind="answer" label="回复" />
                <div className="ml-[43px] mt-1 min-w-0 break-words text-[12px] leading-5 text-[#655d56]">
                  <Markdown text={node.text} />
                </div>
              </TraceStep>
            );
          }
          if (node.kind === "proposal") {
            return (
              <TraceStep key={`${number}-${node.item.id}`}>
                <StepHeader number={number} kind="proposal" label="提议" />
                <div className="ml-[43px] mt-1 min-w-0">
                  <ProposalNode
                    item={node.item}
                    state={stateOf(node.item)}
                    onState={(state) => setState(node.item.id, state)}
                  />
                </div>
              </TraceStep>
            );
          }
          const failure = node.round.failure;
          return (
            <TraceStep key={`${number}-failure`}>
              <StepHeader number={number} kind="failure" label="失败" />
              <div className="ml-[43px] mt-1 min-w-0 rounded-lg border border-[#e2c6c0] bg-[#f9eeeb] p-2.5">
                <p className="text-[12px] leading-5 text-[#8f463f]">
                  {node.round.round.answerUnavailable
                    ? "这一轮的回答由更新版本写下，当前版本读不出来。"
                    : failure?.message}
                </p>
                {failure?.remedy !== null && failure?.remedy !== undefined && (
                  <p className="mt-1 text-[11px] leading-4 text-[#81766d]">{failure.remedy}</p>
                )}
              </div>
            </TraceStep>
          );
        })}
      </ol>
    </article>
  );
}

function totalsOf(
  thread: ProtoThread,
  stateOf: (item: ChangeItemView) => ProposalState,
): ThreadTotals {
  let tools = 0;
  let pending = 0;
  let adopted = 0;
  let rejected = 0;
  for (const entry of thread.rounds) {
    tools += entry.round.tools.length;
    for (const item of roundProposals(entry.round)) {
      const state = stateOf(item);
      if (state === "pending") pending += 1;
      if (state === "adopted") adopted += 1;
      if (state === "rejected") rejected += 1;
    }
  }
  return { tools, pending, adopted, rejected };
}

function TotalsLine({ totals, rounds }: { totals: ThreadTotals; rounds: number }) {
  const statuses: string[] = [];
  if (totals.pending > 0) statuses.push(`${totals.pending} 待处理`);
  if (totals.adopted > 0) statuses.push(`${totals.adopted} 已采纳`);
  if (totals.rejected > 0) statuses.push(`${totals.rejected} 已拒绝`);
  const proposalStatus = statuses.length === 0 ? "无提议" : statuses.join(" · ");
  return (
    <div className="mt-1 text-[10px] tabular-nums text-[#8d8278]">
      {rounds} 轮 · {totals.tools} 次工具 · {proposalStatus}
    </div>
  );
}

function RunDirectory({
  pendingOnly,
  onPendingOnly,
  onOpen,
  stateOf,
}: {
  pendingOnly: boolean;
  onPendingOnly: (value: boolean) => void;
  onOpen: (threadId: string) => void;
  stateOf: (item: ChangeItemView) => ProposalState;
}) {
  const totals = useMemo(
    () => new Map(PROTO_THREADS.map((thread) => [thread.summary.threadId, totalsOf(thread, stateOf)])),
    [stateOf],
  );
  const visible = pendingOnly
    ? PROTO_THREADS.filter((thread) => (totals.get(thread.summary.threadId)?.pending ?? 0) > 0)
    : PROTO_THREADS;

  return (
    <div className="min-h-full bg-[#f7f4ef]">
      <header className="sticky top-0 z-10 border-b border-[#d8cfc4] bg-[#fbfaf7]/95 px-3.5 py-3">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold text-[#3f4844]">协作运行</h2>
            <p className="text-[10px] text-[#91867c]">{PROTO_THREADS.length} 条脉络 · 只读目录</p>
          </div>
          <div className="flex shrink-0 rounded-lg border border-[#ddd4c9] bg-[#f1ece6] p-0.5">
            <button
              type="button"
              aria-pressed={!pendingOnly}
              onClick={() => onPendingOnly(false)}
              className={`rounded-md px-2 py-1 text-[10px] transition ${FOCUS_RING} ${
                pendingOnly ? "text-[#81766d]" : "bg-white font-medium text-[#4e5d57] shadow-sm"
              }`}
            >
              全部
            </button>
            <button
              type="button"
              aria-pressed={pendingOnly}
              onClick={() => onPendingOnly(true)}
              className={`rounded-md px-2 py-1 text-[10px] transition ${FOCUS_RING} ${
                pendingOnly ? "bg-[#9a4d3e] font-medium text-white shadow-sm" : "text-[#81766d]"
              }`}
            >
              待处理
            </button>
          </div>
        </div>
      </header>
      <div className="px-2.5 py-3">
        {visible.length === 0 ? (
          <div className="mx-1 rounded-lg border border-dashed border-[#d8cfc4] px-3 py-5 text-center">
            <p className="text-[12px] text-[#75695f]">没有待处理的提议</p>
            <button
              type="button"
              onClick={() => onPendingOnly(false)}
              className={`mt-2 text-[11px] text-[#8b5716] underline underline-offset-2 ${FOCUS_RING}`}
            >
              查看全部运行
            </button>
          </div>
        ) : (
          BUCKETS.map((bucket) => {
            const threads = visible.filter((thread) => timeBucket(thread.summary.updatedAt) === bucket);
            if (threads.length === 0) return null;
            return (
              <section key={bucket} className="mb-4 last:mb-0">
                <h3 className="mb-1.5 px-1 text-[10px] font-medium tracking-[0.08em] text-[#a0958a]">
                  {bucket}
                </h3>
                <div className="space-y-1">
                  {threads.map((thread) => {
                    const threadTotals = totals.get(thread.summary.threadId) ?? {
                      tools: 0,
                      pending: 0,
                      adopted: 0,
                      rejected: 0,
                    };
                    const current = thread.summary.threadId === PROTO_CURRENT_THREAD_ID;
                    return (
                      <button
                        key={thread.summary.threadId}
                        type="button"
                        onClick={() => onOpen(thread.summary.threadId)}
                        className={`block w-full min-w-0 rounded-lg border px-2.5 py-2.5 text-left transition ${FOCUS_RING} ${
                          current
                            ? "border-[#c8b58f] bg-[#fdf9f0] hover:bg-[#fbf3e4]"
                            : "border-transparent bg-white/60 hover:border-[#ded5ca] hover:bg-white"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="min-w-0 truncate text-[11px] font-medium text-[#4b554f]">
                            {chapterName(thread.chapterId)}
                          </span>
                          {current && (
                            <span className="shrink-0 rounded-full bg-[#e8efe9] px-1.5 py-0.5 text-[9px] text-[#54705d]">
                              当前
                            </span>
                          )}
                          {threadTotals.pending > 0 && (
                            <span className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-[#a95040] px-1 text-[9px] font-semibold text-white">
                              {threadTotals.pending}
                              <span className="sr-only"> 条待处理</span>
                            </span>
                          )}
                          <span className="ml-auto shrink-0 text-[9px] tabular-nums text-[#a0958a]">
                            {relativeTime(thread.summary.updatedAt)}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 break-words text-[11px] leading-4 text-[#75695f]">
                          {thread.summary.firstMessage ?? "当前无协作记录"}
                        </p>
                        <TotalsLine totals={threadTotals} rounds={thread.rounds.length} />
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

function ThreadTrace({
  thread,
  onDirectory,
  stateOf,
  setState,
  continued,
  onContinue,
}: {
  thread: ProtoThread;
  onDirectory: () => void;
  stateOf: (item: ChangeItemView) => ProposalState;
  setState: (itemId: string, state: ProposalState) => void;
  continued: boolean;
  onContinue: () => void;
}) {
  const totals = totalsOf(thread, stateOf);
  const allOutcomes = thread.rounds.map((entry) => roundOutcome(entry.round, stateOf).state);
  const overall: RoundOutcomeState = allOutcomes.includes("pending")
    ? "pending"
    : allOutcomes.includes("partial")
      ? "partial"
      : allOutcomes.includes("adopted")
        ? "adopted"
        : allOutcomes.length > 0 && allOutcomes.every((state) => state === "rejected")
          ? "rejected"
          : "none";
  const current = thread.summary.threadId === PROTO_CURRENT_THREAD_ID;

  return (
    <div className="min-h-full bg-[#f7f4ef]">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-[#d8cfc4] bg-[#fbfaf7]/95 px-3 py-2.5">
        <button
          type="button"
          onClick={onDirectory}
          className={`rounded-md border border-[#ddd4c9] bg-white px-2 py-1 text-[10px] font-medium text-[#75695f] transition hover:bg-[#f3eee8] ${FOCUS_RING}`}
        >
          运行目录
        </button>
        <span className="h-4 w-px bg-[#ddd4c9]" />
        <span className="min-w-0 truncate text-[11px] text-[#81766d]">只读轨迹</span>
        <span className="ml-auto shrink-0">{outcomeBadge(overall)}</span>
      </header>

      <section className="border-b border-[#d8cfc4] bg-[#f3eee7] px-3.5 py-3.5">
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-[14px] font-semibold text-[#3f4844]">{chapterName(thread.chapterId)}</h2>
              {current && (
                <span className="rounded-full bg-[#e4ede7] px-1.5 py-0.5 text-[9px] font-medium text-[#54705d]">
                  当前脉络
                </span>
              )}
            </div>
            <p className="mt-1 line-clamp-2 break-words font-serif text-[12px] leading-5 text-[#655d56]">
              {thread.summary.firstMessage ?? "当前无协作记录"}
            </p>
          </div>
          <span className="shrink-0 pt-0.5 text-[9px] tabular-nums text-[#a0958a]">
            {relativeTime(thread.summary.updatedAt)}
          </span>
        </div>
        <div className="mt-2 text-[10px] tabular-nums text-[#81766d]">
          {thread.rounds.length} 轮 · {totals.tools} 次工具 · {totals.pending + totals.adopted + totals.rejected} 条提议
        </div>
        <button
          type="button"
          onClick={onContinue}
          className={`mt-3 w-full rounded-lg bg-[#8b5716] px-3 py-2 text-[11px] font-medium text-white transition hover:bg-[#74470f] ${FOCUS_RING}`}
        >
          接着这条说
        </button>
        {continued && (
          <p role="status" className="mt-2 text-[10px] leading-4 text-[#54705d]">
            原型演示：将切到这一章，并接续这条脉络。
          </p>
        )}
      </section>

      {thread.rounds.length === 0 ? (
        <div className="px-4 py-8">
          <div className="ml-2.5 border-l border-dashed border-[#d7cec3] pl-5">
            <div className="relative">
              <span className="absolute -left-[31px] top-0 h-[21px] w-[21px] rounded-full border border-dashed border-[#bcb1a6] bg-[#f7f4ef]" />
              <h3 className="text-[12px] font-medium text-[#655d56]">当前无协作记录</h3>
              <p className="mt-1 text-[11px] leading-4 text-[#91867c]">这条脉络已经建立，还没有开始第一轮。</p>
            </div>
          </div>
        </div>
      ) : (
        thread.rounds.map((entry, index) => (
          <RoundTrace
            key={entry.round.id}
            entry={entry}
            roundNumber={index + 1}
            stateOf={stateOf}
            setState={setState}
          />
        ))
      )}
    </div>
  );
}

export default function DirectionB() {
  const [view, setView] = useState<"directory" | "trace">("trace");
  const [selectedId, setSelectedId] = useState(PROTO_CURRENT_THREAD_ID);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [continuedId, setContinuedId] = useState<string | null>(null);
  const { stateOf, setState } = useProposalStates();
  const selected = PROTO_THREADS.find((thread) => thread.summary.threadId === selectedId);

  return (
    <PrototypeFrame direction="b">
      <div className="min-h-full min-w-0 bg-[#f7f4ef] text-[#38332e] selection:bg-[#ead8b9] selection:text-[#3f3122]">
        {view === "directory" ? (
          <RunDirectory
            pendingOnly={pendingOnly}
            onPendingOnly={setPendingOnly}
            stateOf={stateOf}
            onOpen={(threadId) => {
              setSelectedId(threadId);
              setContinuedId(null);
              setView("trace");
            }}
          />
        ) : selected === undefined ? null : (
          <ThreadTrace
            thread={selected}
            stateOf={stateOf}
            setState={setState}
            continued={continuedId === selected.summary.threadId}
            onContinue={() => setContinuedId(selected.summary.threadId)}
            onDirectory={() => setView("directory")}
          />
        )}
      </div>
    </PrototypeFrame>
  );
}
