import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChangeItemView } from "../../../api/writes";
import type { ChatFailure } from "../../../agent/errors";
import { Markdown } from "../../../agent/markdown";
import type { RoundSegment, ToolTrace } from "../../../agent/rounds";
import { toolDisplayName } from "../../../agent/toolNames";
import { diffChars, markClass, type DiffPart } from "../../../diff";
import { Chevron, Glyph } from "../../../ui";
import { diffLayout, diffShape, type DiffLayout } from "../diffLayout";
import { changeSummary, CLAMP_SHOW_LINES, foldUnchanged, isLongChange, type DiffPiece } from "../longChange";
import {
  changeItem,
  lookupCardLabel,
  lookupChapterName,
  lookupTimePointTitle,
  PROPOSAL_LABEL,
  relativeTime,
  toolLine,
  type ProposalState,
  type ProtoRound,
} from "../fixture";

/**
 * 方向 A 的一轮：像 ChatGPT / Claude.ai 那样读。
 *
 * - 作者的话是右边一个气泡；
 * - agent 的思考和查材料**合成一行**（「已思考 · 查了 10 处材料」），点开才是按先后排的步骤；
 * - 回复是左边的连续正文，提议就嵌在回复里它出现的那个位置，是一张「改动卡」。
 *
 * 活脉络和历史里画的都是这一个组件，历史那边只是 `readOnly`（改动卡上没有采纳 / 拒绝）。
 *
 * **气泡、步骤清单、回复三块单独导出**：方向 D（合体）把它们拆开摆——气泡照旧，步骤清单挪进
 * 「过程」页签，回复进「回复」页签。D 是 import 这三块，不是另抄一份。
 *
 * 这几个小函数（改的是哪儿、原文新文）在 `c/` 里另有一份，是故意的：作者挑中一个方向之后另外两个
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

/** 这一条改的是哪儿：哪一章、哪张卡、哪个计划节点。 */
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

/** 原文 → 新文。新建的东西没有原文。 */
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

const BADGE: Readonly<Record<ProposalState, string>> = {
  pending: "bg-[#f6ead6] text-[#8b5716]",
  adopted: "bg-[#e3efe3] text-[#2f6b41]",
  rejected: "bg-[#eee8e0] text-[#8f8378]",
};

function StatusBadge({ state }: { state: ProposalState }) {
  return (
    <span
      className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${BADGE[state]}`}
    >
      {PROPOSAL_LABEL[state]}
    </span>
  );
}

/** 一次调用在步骤清单里用哪个记号。只是认得快一点，名字和摘要仍在旁边。 */
function glyphFor(name: string): string {
  if (name.startsWith("propose_")) return "spark";
  switch (name) {
    case "search_text":
      return "search";
    case "read_chapter":
      return "file";
    case "read_timeline":
      return "clock";
    case "read_context_list":
      return "filter";
    case "read_plan_node":
      return "plan";
    default:
      return "note";
  }
}

// ---------------------------------------------------------------------------
// 作者的话
// ---------------------------------------------------------------------------

/** `time` 不给就不印——D 把时间写在这一轮的抬头上，气泡底下再印一遍是重复。 */
export function UserBubble({ text, time }: { text: string; time?: string }) {
  return (
    <div className="flex flex-col items-end">
      <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[#ebe2d4] px-3 py-2 text-[13px] leading-5 text-[#3a332d]">
        {text}
      </div>
      {time !== undefined && <span className="mt-1 pr-1 text-[11px] text-[#b3a89c]">{time}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 过程：一行摘要，点开是步骤
// ---------------------------------------------------------------------------

export type ProcessSegment = Exclude<RoundSegment, { kind: "text" }>;

function processLabel(steps: readonly ProcessSegment[]): string {
  const thought = steps.some((step) => step.kind === "thinking");
  const reads = steps.flatMap((step) =>
    step.kind === "tool" && step.tool.proposedItemId === null ? [step.tool] : [],
  );
  const missed = reads.filter((tool) => tool.missed).length;
  return [
    thought ? "已思考" : null,
    reads.length > 0 ? `查了 ${reads.length} 处材料` : null,
    missed > 0 ? `${missed} 处没找到` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/** 思考正文收着的时候最多露几行。 */
const THINKING_LINES = 5;

/**
 * 一段思考（BRIEF「D ·「过程」里的思考步」，作者 2026-09-14）。
 *
 * ~~一行「想了想 · 正文……」截断，点开看全文。~~ 作者：「「想了想」三个字单起一行，思考内容从下面
 * 开始。思考内容显示 5 行。5 行内的直接不提供展开收缩选项。5 行以上的可以点击展开、再点击收缩。」
 *
 * **「5 行」是屏幕上实际排出来的行数**，不是原文里的换行数：同一段在 316px 和 420px 下行数不同，
 * 有没有展开入口也跟着变。所以量的是正文排出来的高度（`scrollHeight`，收着的时候也是全文的高）
 * 对比 5 倍行高，宽度一变（`ResizeObserver`）就重判。
 *
 * 超过 5 行：截在第 5 行，末尾用一道渐隐告诉作者「还有」（遮罩，不是盖一层底色——这一步有时在白卡里、
 * 有时在侧栏的纸色上）；点正文本身展开 / 收回，键盘聚焦后 Enter / 空格也行；底下一个很轻的「展开 /
 * 收起」只是提示。不超过 5 行：原样全显示，没有任何入口。
 */
function ThinkingStep({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [lineHeight, setLineHeight] = useState(20);
  const bodyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(body).lineHeight) || 20;
      setLineHeight(line);
      setOverflows(body.scrollHeight > line * THINKING_LINES + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [text]);

  const clamped = overflows && !open;
  const toggle = () => setOpen((was) => !was);

  return (
    <div className="min-w-0 flex-1 text-[12px] leading-5">
      <div className="text-[#8c8176]">想了想</div>
      <div
        ref={bodyRef}
        role={overflows ? "button" : undefined}
        tabIndex={overflows ? 0 : undefined}
        aria-expanded={overflows ? open : undefined}
        onClick={overflows ? toggle : undefined}
        onKeyDown={
          overflows
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  toggle();
                }
              }
            : undefined
        }
        className={`break-words text-[#a0958a] ${overflows ? "cursor-pointer hover:text-[#8c8176]" : ""}`}
        style={
          clamped
            ? {
                maxHeight: lineHeight * THINKING_LINES,
                overflow: "hidden",
                WebkitMaskImage: "linear-gradient(to bottom, black 62%, transparent)",
                maskImage: "linear-gradient(to bottom, black 62%, transparent)",
              }
            : undefined
        }
      >
        <div className="space-y-1">
          <Markdown text={text} />
        </div>
      </div>
      {overflows && (
        <button
          type="button"
          tabIndex={-1}
          onClick={toggle}
          className="text-[11px] text-[#b3a89c] hover:text-[#8c8176]"
        >
          {open ? "收起" : "展开"}
        </button>
      )}
    </div>
  );
}

function ToolStep({ tool }: { tool: ToolTrace }) {
  const line = toolLine(tool);
  return (
    <>
      <Glyph
        name={glyphFor(tool.name)}
        className="mt-[3px] w-3.5 shrink-0 justify-center text-[12px] text-[#b08a55]"
      />
      <span className="min-w-0 flex-1 break-words text-[12px] leading-5 text-[#75695f]">
        {line.summary ?? line.name}
        {tool.missed && <span className="text-[#b3a89c]"> · 没找到</span>}
        {tool.proposedItemId !== null && <span className="text-[#b3a89c]"> · 记入清单</span>}
      </span>
    </>
  );
}

/**
 * 按先后排的步骤清单：思考一段一行（点开看全文），工具一次一行（记号 + 人话摘要）。
 *
 * 工具那一行带 `data-step`（工具调用的 id），`focusedToolId` 对上的那一行高亮——D 的「参考了」
 * 标签点下去就是停在这里。A 自己不传 `focusedToolId`，什么都不高亮。
 */
export function ProcessSteps({
  steps,
  focusedToolId = null,
}: {
  steps: readonly ProcessSegment[];
  focusedToolId?: string | null;
}) {
  return (
    <ol className="space-y-1 border-l border-[#e4dbd0] pb-1 pl-2">
      {steps.map((step, index) => {
        const toolId = step.kind === "tool" ? step.tool.id : undefined;
        const focused = toolId !== undefined && toolId === focusedToolId;
        return (
          <li
            key={index}
            data-step={toolId}
            className={`flex items-start gap-2 rounded-md px-1 py-0.5 transition ${
              focused ? "bg-[#fbf1dc] ring-1 ring-[#e8cf9f]" : ""
            }`}
          >
            <span className="mt-[2px] w-4 shrink-0 text-right text-[11px] tabular-nums text-[#c7bcb0]">
              {index + 1}
            </span>
            {step.kind === "thinking" ? <ThinkingStep text={step.text} /> : <ToolStep tool={step.tool} />}
          </li>
        );
      })}
    </ol>
  );
}

function ProcessLine({ steps }: { steps: readonly ProcessSegment[] }) {
  const [open, setOpen] = useState(false);
  const label = processLabel(steps);
  if (label === "") return null;
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-left text-[12px] text-[#8c8176] transition hover:text-[#5c554e]"
      >
        <Glyph name="spark" className="text-[10px] text-[#c09a62]" />
        <span className="min-w-0 truncate">{label}</span>
        <Chevron open={open} className="text-[#b3a89c]" />
      </button>
      {open && (
        <div className="mt-1.5">
          <ProcessSteps steps={steps} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 改动卡
// ---------------------------------------------------------------------------

/**
 * 作者手动切过「逐字 / 对照」的那几张卡（按变更条目 id）。记在这一页上，不在卡自己的状态里：D 切页签、
 * 快速跳转都会让卡卸掉重挂，状态跟着没了，作者切过的就又被判据翻回去。刷新页面才清。
 */
const chosenLayout = new Map<string, DiffLayout>();

const PARAGRAPH = "whitespace-pre-wrap break-words text-[13px] leading-6 text-[#3f3934]";
const FADE = "linear-gradient(to bottom, black 55%, transparent)";

/**
 * 一段正文，收着的时候最多露 `lines` 行、末尾渐隐（BRIEF「D · 长改动怎么显示」第 1 条）；`lines` 是
 * `null`，或正文本来就不到那么多行，就原样、不渐隐。量的是排出来的高度，宽度一变、内容一变（点开了
 * 「…未改 N 字…」）就重判，同 `ThinkingStep`。
 */
function Clamped({ lines, children }: { lines: number | null; children: ReactNode }) {
  const innerRef = useRef<HTMLParagraphElement>(null);
  /** 收着时的高度（px）；`null` = 不用收。 */
  const [maxHeight, setMaxHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (inner === null || lines === null) {
      setMaxHeight(null);
      return;
    }
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(inner).lineHeight) || 24;
      const max = lineHeight * lines;
      setMaxHeight(inner.offsetHeight > max + 1 ? max : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [lines]);

  return (
    <div
      style={
        maxHeight === null
          ? undefined
          : { maxHeight, overflow: "hidden", WebkitMaskImage: FADE, maskImage: FADE }
      }
    >
      <p ref={innerRef} className={PARAGRAPH}>
        {children}
      </p>
    </div>
  );
}

/**
 * 这张卡的正文**全部摊开**排出来一共几行——判是不是长改动（`isLongChange`）用的。量的是一份看不见的副本：卡上
 * 那份收起来、折起来之后就矮了，拿它量会在「长 → 收起 → 不长 → 摊开 → 长」之间来回跳。
 */
function LineMeter({
  paragraphs,
  onLines,
}: {
  paragraphs: readonly string[];
  onLines: (lines: number) => void;
}) {
  const meterRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const meter = meterRef.current;
    if (meter === null) return;
    const measure = () => {
      let lines = 0;
      for (const paragraph of meter.children) {
        const lineHeight = Number.parseFloat(getComputedStyle(paragraph).lineHeight) || 24;
        lines += Math.round((paragraph as HTMLElement).offsetHeight / lineHeight);
      }
      onLines(lines);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(meter);
    return () => observer.disconnect();
  }, [paragraphs, onLines]);

  return (
    <div
      ref={meterRef}
      aria-hidden="true"
      style={{ position: "absolute", left: 0, right: 0, top: 0, visibility: "hidden", pointerEvents: "none" }}
    >
      {paragraphs.map((text, index) => (
        <p key={index} className={PARAGRAPH}>
          {text}
        </p>
      ))}
    </div>
  );
}

/**
 * 逐字交错。限高时没改的长段收成「…未改 N 字…」（`foldUnchanged`，第 2 条），点一下原地放回去。
 */
function InlineDiff({ pieces, clampLines }: { pieces: readonly DiffPiece[]; clampLines: number | null }) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  return (
    <Clamped lines={clampLines}>
      {pieces.map((piece, index) =>
        piece.kind === "folded" && !opened.has(index) ? (
          <button
            key={index}
            type="button"
            onClick={() => setOpened(new Set(opened).add(index))}
            aria-label={`展开没改的 ${piece.chars} 字`}
            className="mx-0.5 rounded bg-[#f1ebe2] px-1 text-[12px] text-[#8c8176] transition hover:bg-[#ece5dc]"
          >
            …未改 {piece.chars} 字…
          </button>
        ) : (
          <span key={index} className={piece.kind === "folded" ? "" : markClass(piece.kind)}>
            {piece.text}
          </span>
        ),
      )}
    </Clamped>
  );
}

/** 上下对照：小字「原文」一段、小字「修改后」一段，上下排，字号行距和逐字显示一样。 */
function StackedDiff({
  parts,
  clampLines,
}: {
  parts: readonly DiffPart[];
  /** 限高时每段露几行；`null` = 全显示。 */
  clampLines: number | null;
}) {
  // 上下对照里不画删除线（BRIEF：交错看不懂正是因为删除线和新字挤在一起），只淡红 / 淡绿底。
  const side = (keep: "removed" | "added") =>
    parts
      .filter((part) => part.kind === "same" || part.kind === keep)
      .map((part, index) => (
        <span
          key={index}
          className={
            part.kind === "removed" ? "rounded bg-[#f6e0e0]" : part.kind === "added" ? "rounded bg-[#dff0e2]" : ""
          }
        >
          {part.text}
        </span>
      ));
  return (
    <div className="space-y-1.5">
      <div>
        <div className="text-[11px] text-[#a0958a]">原文</div>
        <Clamped lines={clampLines}>{side("removed")}</Clamped>
      </div>
      <div>
        <div className="text-[11px] text-[#a0958a]">修改后</div>
        <Clamped lines={clampLines}>{side("added")}</Clamped>
      </div>
    </div>
  );
}

function ChangeCard({
  tool,
  item,
  decisions,
  readOnly,
}: {
  tool: ToolTrace;
  item: ChangeItemView;
  decisions: Decisions;
  readOnly: boolean;
}) {
  const [full, setFull] = useState(false);
  const state = decisions.stateOf(item);
  const { before, after } = beforeAfter(item);
  const where = whereOf(item);
  /*
   * 逐字还是上下对照：默认照判据自动选（`diffLayout`，BRIEF「D · 改动卡太碎就改成上下对照」）；作者在
   * 卡角上切过就用作者选的。没有原文的（新建）只有一种摆法，不给切换。
   */
  const parts = useMemo(() => (before === null ? null : diffChars(before, after)), [before, after]);
  const automatic: DiffLayout = parts === null ? "inline" : diffLayout(parts);
  const [manual, setManual] = useState<DiffLayout | null>(() => chosenLayout.get(item.id) ?? null);
  const layout = manual ?? automatic;
  const choose = (next: DiffLayout) => {
    chosenLayout.set(item.id, next);
    setManual(next);
  };
  /*
   * 多长（BRIEF「D · 长改动怎么显示」）：改了多少字是算出来的，排出来几行要量——量的是看不见的那份
   * 全部摊开的副本（`LineMeter`），当前是逐字就量逐字，是对照就量原文 + 修改后。
   */
  const changed = useMemo(() => (parts === null ? [...after].length : diffShape(parts).changed), [parts, after]);
  const [lines, setLines] = useState(0);
  const meterText = useMemo(
    () =>
      parts !== null && layout === "stacked"
        ? [before ?? "", after]
        : [parts === null ? after : parts.map((part) => part.text).join("")],
    [parts, layout, before, after],
  );
  // 不是长改动就整张显示、什么都不加；是长改动才限高、加摘要和两个按钮、折起没改的长段。
  const long = isLongChange({ changed, lines });
  const clampLines = long && !full ? CLAMP_SHOW_LINES : null;
  const pieces: readonly DiffPiece[] = useMemo(
    () => (parts === null ? [{ kind: "added", text: after }] : long && !full ? foldUnchanged(parts) : parts),
    [parts, after, long, full],
  );
  /** 原型不接正文区：点「在正文里看」只摊开一句说明它将来去哪儿。 */
  const [previewNote, setPreviewNote] = useState(false);
  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-[#e2d7c8] bg-white">
      <div className="flex items-center gap-2 border-b border-[#f0e9df] px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[12px] text-[#75695f]">
          <span className="font-medium text-[#5c4a33]">{toolDisplayName(tool.name).replace(/^提议/, "")}</span>
          {where !== null && <span className="text-[#a0958a]"> · {where}</span>}
        </span>
        {parts !== null && (
          <span role="group" aria-label="显示方式" className="flex shrink-0 items-center gap-1 text-[11px]">
            {(["inline", "stacked"] as const).map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={layout === one}
                onClick={() => choose(one)}
                className={
                  layout === one ? "font-medium text-[#5c4a33]" : "text-[#b3a89c] transition hover:text-[#75695f]"
                }
              >
                {one === "inline" ? "逐字" : "对照"}
              </button>
            ))}
          </span>
        )}
        <StatusBadge state={state} />
      </div>
      <div className={`px-3 py-2 ${state === "rejected" ? "opacity-60" : ""}`}>
        {long && (
          <div className="mb-1 text-[11px] text-[#a0958a]">{changeSummary(before, after, changed)}</div>
        )}
        <div className="relative">
          <LineMeter paragraphs={meterText} onLines={setLines} />
          {parts !== null && layout === "stacked" ? (
            <StackedDiff parts={parts} clampLines={clampLines} />
          ) : (
            <InlineDiff pieces={pieces} clampLines={clampLines} />
          )}
        </div>
        {long && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              aria-expanded={previewNote}
              onClick={() => setPreviewNote(!previewNote)}
              className="rounded-md border border-[#e2d7c8] px-2 py-0.5 text-[12px] font-medium text-[#8b5716] transition hover:bg-[#f1ebe2]"
            >
              在正文里看
            </button>
            <button
              type="button"
              aria-expanded={full}
              onClick={() => setFull(!full)}
              className="text-[12px] text-[#a0958a] underline underline-offset-2 hover:text-[#75695f]"
            >
              {full ? "收回" : "展开全文"}
            </button>
          </div>
        )}
        {previewNote && (
          <p className="mt-1.5 rounded-md bg-[#f7f3ee] px-2 py-1 text-[11px] leading-5 text-[#8c8176]">
            原型占位：正式版这里会跳到正文区的变更预览，整章全宽对照着看完这一处，再回来采纳或拒绝。
          </p>
        )}
      </div>
      {!readOnly && (
        <div className="flex items-center justify-end gap-2 border-t border-[#f0e9df] bg-[#fcfaf6] px-3 py-1.5">
          {state === "pending" ? (
            <>
              <button
                type="button"
                onClick={() => decisions.setState(item.id, "rejected")}
                className="rounded-md px-2.5 py-1 text-[12px] text-[#75695f] transition hover:bg-[#f1ebe2]"
              >
                拒绝
              </button>
              <button
                type="button"
                onClick={() => decisions.setState(item.id, "adopted")}
                className="rounded-md bg-[#8b5716] px-2.5 py-1 text-[12px] font-medium text-white transition hover:bg-[#744711]"
              >
                采纳
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => decisions.setState(item.id, "pending")}
              className="rounded-md px-2 py-1 text-[12px] text-[#a0958a] transition hover:bg-[#f1ebe2] hover:text-[#75695f]"
            >
              撤回
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 失败
// ---------------------------------------------------------------------------

function FailedReply({ failure, readOnly }: { failure: ChatFailure; readOnly: boolean }) {
  return (
    <div className="rounded-xl border border-[#ecd2cc] bg-[#fbf1ee] px-3 py-2 text-[12px] leading-5">
      <div className="font-medium text-[#9c4c4c]">无响应</div>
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
  );
}

// ---------------------------------------------------------------------------
// 回复：正文 + 改动卡 + 失败
// ---------------------------------------------------------------------------

type ReplyBlock =
  | { kind: "text"; text: string }
  | { kind: "change"; tool: ToolTrace; item: ChangeItemView };

/** 回复那一侧：正文段和提议按发生先后排，相邻的正文并成一段。思考和读工具不在这里。 */
function replyBlocks(segments: readonly RoundSegment[]): ReplyBlock[] {
  const blocks: ReplyBlock[] = [];
  for (const segment of segments) {
    if (segment.kind === "text") {
      const last = blocks[blocks.length - 1];
      if (last !== undefined && last.kind === "text") last.text += segment.text;
      else blocks.push({ kind: "text", text: segment.text });
    } else if (segment.kind === "tool" && segment.tool.proposedItemId !== null) {
      const item = changeItem(segment.tool.proposedItemId);
      if (item !== null) blocks.push({ kind: "change", tool: segment.tool, item });
    }
  }
  return blocks
    .map((block) => (block.kind === "text" ? { ...block, text: block.text.trim() } : block))
    .filter((block) => block.kind !== "text" || block.text !== "");
}

/** 一轮的回复：正文、嵌在里面的改动卡、失败了就是那张失败卡。A 摆在气泡下面，D 摆在「回复」页签里。 */
export function RoundReply({
  entry,
  decisions,
  readOnly,
}: {
  entry: ProtoRound;
  decisions: Decisions;
  readOnly: boolean;
}) {
  const blocks = replyBlocks(entry.round.segments);
  return (
    <div>
      {blocks.map((block, index) =>
        block.kind === "text" ? (
          <div key={index} className="text-[13px] leading-6 text-[#3f3934]">
            <Markdown text={block.text} />
          </div>
        ) : (
          <ChangeCard
            key={block.item.id}
            tool={block.tool}
            item={block.item}
            decisions={decisions}
            readOnly={readOnly}
          />
        ),
      )}
      {entry.failure !== null && <FailedReply failure={entry.failure} readOnly={readOnly} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 一轮
// ---------------------------------------------------------------------------

export function RoundView({
  entry,
  decisions,
  readOnly,
}: {
  entry: ProtoRound;
  decisions: Decisions;
  readOnly: boolean;
}) {
  const { round, createdAt } = entry;
  const steps = round.segments.filter((segment): segment is ProcessSegment => segment.kind !== "text");
  return (
    <section className="space-y-2">
      <UserBubble text={round.question} time={relativeTime(createdAt)} />
      <div>
        {steps.length > 0 && <ProcessLine steps={steps} />}
        <RoundReply entry={entry} decisions={decisions} readOnly={readOnly} />
      </div>
    </section>
  );
}
