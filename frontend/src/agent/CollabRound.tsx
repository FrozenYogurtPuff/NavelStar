import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Glyph } from "../ui";
import { relativeTime } from "./collabOutcome";
import type { ChatFailure } from "./errors";
import { useFoldAnchor } from "./foldAnchor";
import { Markdown } from "./markdown";
import type { Round, RoundSegment, ToolTrace } from "./rounds";
import { toolDisplayName } from "./toolNames";
import {
  basisSources,
  toolSummary,
  type BasisSource,
  type LookupBeatTitle,
  type LookupCardLabel,
  type LookupChapterName,
  type LookupPlanNodeDescendantCount,
  type LookupTimePointTitle,
} from "./toolSummary";

/**
 * 一轮 —— 协作栏换成原型 D 之后的样子（`design.md` §3）。
 *
 * 活对话（`CollabThread`）和只读历史（`CollabHistory`）画的都是这一个组件：一轮长什么样，两处本来就该是
 * 同一张卡，各画一遍迟早会长歪。它不认识 runtime、不发任何请求，也不知道自己挂在哪一处——会动作品或会发话
 * 的只有外面递进来的两样：`renderProposedItem`（提议卡）和 `onRetry`（重试），历史那一处两样都不传。
 *
 * 从上往下：
 *
 * - 抬头「第 N 轮 · 时间」；卡与卡之间的空隙就是轮与轮的分隔（C 的分隔）。
 * - 作者那句话：靠右的气泡，**原样**，不过 markdown——那是他打进去的字，不是我们的输出。
 * - 「参考了」：这一轮真读到手的东西（`basisSources`），一行都没有就整排不出（D11、D12）。
 * - 「回复 | 过程 · N 步」两个页签，默认在回复；这一轮没有过程（纯讨论）就不出页签。
 *
 * ~~整张卡也能收起（39-D）~~——作者 2026-09-14 确认去掉（D10）：在一堆轮里找某一轮，交给导航条。
 */

/** 摘要句要的那五个查表，收成一个对象往下递。各自的规矩（没有缺省值、显示的是现在的名字）见 `CollabThreadProps`。 */
export type RoundLookups = {
  readonly lookupChapterName: LookupChapterName;
  readonly lookupTimePointTitle: LookupTimePointTitle;
  readonly lookupCardLabel: LookupCardLabel;
  readonly lookupBeatTitle: LookupBeatTitle;
  readonly lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
};

export type CollabRoundProps = {
  round: Round;
  /** 第几轮，从 1 数：库里读回来的和本次的合在一起数（D31）。导航条上是同一个号。 */
  ordinal: number;
  /**
   * 已经确认还活着的时间点 id；「初始」是 `null`。摘要句拿它把模型写的 `at: "now"` 换成这一刻。
   *
   * 必填，没有缺省——理由和那五个查表一样：给个 `null` 缺省，忘了接线就再也不会被发现。
   */
  nowTimeId: string | null;
  lookups: RoundLookups;
  /**
   * 一次 `propose_*` 记下的那一条长什么样。不传 = 不画（历史那一处不传）。见 `CollabThreadProps.renderProposedItem`：
   * 这一格只知道「这里该有一张、它的 id 是这个」。
   */
  renderProposedItem?: (itemId: string) => ReactNode;
  /** 这一轮没回上来。只有活对话的最后一轮可能有（D15）。 */
  failure?: ChatFailure | null;
  /** 「重试」按下去调的东西。不传 = 不画「重试」（历史那一处）。 */
  onRetry?: () => void;
  /** 导航条跳到这一轮时闪一下底色，让眼睛找到落点。 */
  flashing?: boolean;
  /**
   * 导航条要这一轮切到「过程」的一次性令牌：每点一次换一个新数，同一轮连点两次也切得动。`null` = 没要过。
   */
  processRequest?: number | null;
};

/** 「过程」页签里的一步：相邻的几段思考算一步（D14），工具一次一步。 */
export type ProcessStep =
  | { readonly kind: "thinking"; readonly texts: readonly string[] }
  | { readonly kind: "tool"; readonly tool: ToolTrace };

/**
 * 段流 → 「过程」里的步骤，按发生序。
 *
 * **相邻才并**：模型连着吐出来的几小段思考本来就是一次想，拆成几步只是几次同样的阅读；中间隔着一件别的事
 * （一次工具、一句正文）的那一段是另一次想，并进去就把「调工具之前想的」和「调完之后想的」抹成了一件事
 * （判据 2-bis）。所以看的是**段流里紧挨着的上一段**，不是步骤表里的上一步——正文不进「过程」，可它照样隔断。
 *
 * 导航条小卡上的「过程 · N 步」也数这个，所以导出。
 */
export function processSteps(segments: readonly RoundSegment[]): ProcessStep[] {
  const steps: ProcessStep[] = [];
  let previous: RoundSegment["kind"] | null = null;
  for (const segment of segments) {
    if (segment.kind === "thinking") {
      const last = steps[steps.length - 1];
      if (previous === "thinking" && last !== undefined && last.kind === "thinking") {
        steps[steps.length - 1] = { kind: "thinking", texts: [...last.texts, segment.text] };
      } else {
        steps.push({ kind: "thinking", texts: [segment.text] });
      }
    } else if (segment.kind === "tool") {
      steps.push({ kind: "tool", tool: segment.tool });
    }
    previous = segment.kind;
  }
  return steps;
}

type RoundTab = "reply" | "process";

export function CollabRound({
  round,
  ordinal,
  nowTimeId,
  lookups,
  renderProposedItem,
  failure = null,
  onRetry,
  flashing = false,
  processRequest = null,
}: CollabRoundProps) {
  const [tab, setTab] = useState<RoundTab>("reply");
  /** 「参考了」点中的那一步（工具调用 id）。切到「过程」、滚到它、高亮它。 */
  const [focusedTool, setFocusedTool] = useState<string | null>(null);
  const shellRef = useRef<HTMLElement>(null);

  const steps = processSteps(round.segments);
  const hasProcess = steps.length > 0;
  const sources = basisSources(
    round.tools,
    lookups.lookupChapterName,
    lookups.lookupTimePointTitle,
    lookups.lookupCardLabel,
    lookups.lookupBeatTitle,
    lookups.lookupPlanNodeDescendantCount,
    nowTimeId,
  );
  const time = round.createdAt === null ? null : relativeTime(round.createdAt, new Date());

  useEffect(() => {
    if (processRequest !== null && hasProcess) setTab("process");
  }, [processRequest, hasProcess]);

  // 步骤的 id 只在一轮里唯一（库里读回来的轮次是按段的位置编的），所以只在这张卡里找。
  useEffect(() => {
    if (tab !== "process" || focusedTool === null) return;
    const shell = shellRef.current;
    if (shell === null) return;
    const step = [...shell.querySelectorAll<HTMLElement>("[data-step]")].find(
      (element) => element.dataset.step === focusedTool,
    );
    if (step === undefined) return;
    scrollIntoPane(step);
    /*
      切到「过程」的这一拍，思考步还没量完、没截成 5 行（它们在自己的 layout effect 里量，量完再渲染一遍）：这一步上面的
      思考一截短，它就跟着往上窜，停在视口外面（真浏览器上量到差 90 多 px）。下一帧排版定了再校一次。不用定时器（D19）；
      点「参考了」的那一下窗口一定在前台，下一帧一定来。
    */
    if (typeof requestAnimationFrame !== "function") return;
    const frame = requestAnimationFrame(() => scrollIntoPane(step));
    return () => cancelAnimationFrame(frame);
  }, [tab, focusedTool]);

  const showProcess = hasProcess && tab === "process";

  return (
    <article
      ref={shellRef}
      data-round-index={ordinal - 1}
      style={{
        backgroundColor: flashing ? "#fbf0d9" : undefined,
        transition: "background-color 700ms ease",
      }}
      className="rounded-xl border border-[#e6ddd1] bg-white px-3.5 pb-3 pt-2.5 shadow-[0_1px_2px_rgba(60,40,20,0.04)]"
    >
      {/* 时间读不出来（旧记录、本次会话里还没配上发送时刻）就只写第几轮，不印一个猜的时间。 */}
      <div className="text-[11px] text-[#b3a89c]">
        {time === null ? `第 ${ordinal} 轮` : `第 ${ordinal} 轮 · ${time}`}
      </div>
      <UserBubble text={round.question} />
      <Sources
        sources={sources}
        onPick={(toolId) => {
          if (!hasProcess) return;
          setTab("process");
          setFocusedTool(toolId);
        }}
      />
      {hasProcess && <RoundTabs tab={tab} steps={steps.length} onTab={setTab} />}
      <div className="mt-2.5">
        {showProcess ? (
          <>
            <ProcessList steps={steps} focusedToolId={focusedTool} nowTimeId={nowTimeId} lookups={lookups} />
            <RoundDetail round={round} />
          </>
        ) : (
          <>
            <Reply round={round} renderProposedItem={renderProposedItem} failure={failure} onRetry={onRetry} />
            {/*
              「本轮明细」挪到了「过程」页签底部（D13）。没有过程的一轮不出页签，明细就留在回复底下——不然纯讨论
              那一轮送出去的清单原文就没有地方看了，而「每一轮可展开」是 08-14 PRD 的承诺。
            */}
            {!hasProcess && <RoundDetail round={round} />}
          </>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// 作者的话
// ---------------------------------------------------------------------------

function UserBubble({ text }: { text: string }) {
  return (
    <div className="mt-1.5 flex justify-end">
      <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[#ebe2d4] px-3 py-2 text-[13px] leading-5 text-[#3a332d]">
        {text}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 参考了
// ---------------------------------------------------------------------------

/** 标签一排先露几个，其余收成「+N」。 */
const SOURCES_SHOWN = 4;

/**
 * 「参考了」那一排。~~「根据：」一列~~——D11 换了名字和长相，口径不变：没读到的那次不算、提议不算、同一样
 * 东西读两遍只算一次（`basisSources`）。**缺省就看得见**，不是点开才有的：一句「这一章和前面对不上」要作者
 * 再点一下才知道照着哪几段说的，那句话在被点开之前就只是个断言（作者 2026-09-11）。
 *
 * **一行都没有就整排不出**，不画一个空的「参考了」：空抬头是在说「这一轮有出处，只是没列出来」，而事实是这一轮
 * 什么都没读到。
 */
function Sources({
  sources,
  onPick,
}: {
  sources: readonly BasisSource[];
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
            // `key` 用行本身：`basisSources` 已经按行去过重。
            key={source.line}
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
// 页签
// ---------------------------------------------------------------------------

function RoundTabs({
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
// 回复：正文 + 嵌在里面的提议卡 + 失败
// ---------------------------------------------------------------------------

/**
 * 「回复」页签：`text` 段按原序画成 markdown；工具段若记下了一条提议，就在它出现的那个位置画那张卡。思考和
 * 读工具不在这里（它们在「过程」里）。
 *
 * **按 `segments` 原序**，不在这里排序：`RunAggregator` 已经按事件到达序排好，原序就是发生序。
 */
function Reply({
  round,
  renderProposedItem,
  failure,
  onRetry,
}: {
  round: Round;
  renderProposedItem: ((itemId: string) => ReactNode) | undefined;
  failure: ChatFailure | null;
  onRetry: (() => void) | undefined;
}) {
  return (
    <div>
      {/*
        读不出来的那一轮**必须明说**。服务端此时给的回答是空串，直接画出来就是一片空白——而空白在作者眼里等于
        「agent 那一轮什么都没说」，与「他说了，但这一版读不出来」意思完全相反。
      */}
      {round.answerUnavailable && (
        <p className="rounded-lg bg-[#f7f4ef] px-2 py-1.5 text-[13px] leading-5 text-[#8b5716]">
          这一轮的回答读不出来 —— 记录是更新的版本写下的。本轮的上下文清单与工具调用仍在「本轮明细」里。
        </p>
      )}
      {round.segments.map((segment, index) =>
        segment.kind === "text" ? (
          // 位置本身就是唯一的，`key` 用下标。
          <div key={index} className="mt-1 text-[13px] leading-6 text-[#3f3934]">
            <Markdown text={segment.text} />
          </div>
        ) : segment.kind === "tool" &&
          segment.tool.proposedItemId !== null &&
          renderProposedItem !== undefined ? (
          /*
            作者 2026-09-09 实测第 12 条：「当工具使用了 propose* 后，直接在下方渲染卡片」。卡挂在回复里它提出的
            那个位置，不点任何东西就看得见；一轮里提了几次就画几张。
          */
          <div key={segment.tool.id} className="my-2.5">
            {renderProposedItem(segment.tool.proposedItemId)}
          </div>
        ) : null,
      )}
      {round.running && <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">正在读作品…</p>}
      {failure !== null && <FailedReply failure={failure} onRetry={onRetry} />}
    </div>
  );
}

/**
 * 这一轮没回上来（D15）：「无响应」、服务端给的那句话、能做的事，旁边一颗「重试」。只有不停用这一格的那种失败
 * 走到这里；停用的那种（没配模型、这本书那个本机没启用）照旧是对话区上方的告示，不挂在哪一轮上。
 */
function FailedReply({ failure, onRetry }: { failure: ChatFailure; onRetry: (() => void) | undefined }) {
  return (
    <div className="mt-2 rounded-xl border border-[#ecd2cc] bg-[#fbf1ee] px-3 py-2 text-[12px] leading-5">
      <div className="font-medium text-[#9c4c4c]">无响应</div>
      <div className="text-[#8a5a52]">{failure.message}</div>
      {failure.remedy !== null && <div className="text-[#a0958a]">{failure.remedy}</div>}
      {onRetry !== undefined && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1.5 rounded-md border border-[#e3c4bd] bg-white px-2.5 py-0.5 text-[12px] text-[#8a5a52] transition hover:bg-[#fff8f6]"
        >
          重试
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 过程
// ---------------------------------------------------------------------------

/**
 * 按发生序的步骤清单：思考一步「想了想」，工具一次一行（记号 + 人话摘要）。工具那一行带 `data-step`（工具调用
 * 的 id）；「参考了」点中的那一行高亮，并标 `aria-current="step"`。
 */
function ProcessList({
  steps,
  focusedToolId,
  nowTimeId,
  lookups,
}: {
  steps: readonly ProcessStep[];
  focusedToolId: string | null;
  nowTimeId: string | null;
  lookups: RoundLookups;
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
            aria-current={focused ? "step" : undefined}
            className={`flex items-start gap-2 rounded-md px-1 py-0.5 transition ${
              focused ? "bg-[#fbf1dc] ring-1 ring-[#e8cf9f]" : ""
            }`}
          >
            <span className="mt-[2px] w-4 shrink-0 text-right text-[11px] tabular-nums text-[#c7bcb0]">
              {index + 1}
            </span>
            {step.kind === "thinking" ? (
              <ThinkingStep texts={step.texts} />
            ) : (
              <ToolStep tool={step.tool} nowTimeId={nowTimeId} lookups={lookups} />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** 思考正文收着的时候最多露几行。 */
const THINKING_LINES = 5;

/**
 * 一步思考（作者 2026-09-14）：「「想了想」三个字单起一行，思考内容从下面开始。思考内容显示 5 行。5 行内的直接
 * 不提供展开收缩选项。5 行以上的可以点击展开、再点击收缩。」
 *
 * **「5 行」是屏幕上实际排出来的行数**，不是原文里的换行数：同一段在不同宽度下行数不同，有没有展开入口也跟着变。
 * 所以量的是正文排出来的高度（`scrollHeight`，收着的时候也是全文的高）对比 5 倍行高，宽度一变就重判。
 *
 * 超过 5 行：截在第 5 行，末尾一道渐隐（遮罩，不是盖一层底色——这一步有时在白卡里、有时在纸色上）；点正文本身
 * 展开 / 收回，键盘聚焦后 Enter / 空格也行；底下一个很轻的「展开 / 收起」只是提示。不超过 5 行：原样全显示，
 * 没有任何入口。
 *
 * 思考正文也走 markdown：模型在思考里列点、打粗体和在回答里一样多，那边渲染这边不渲染，同一段文字换个位置就换了
 * 个长相。
 */
function ThinkingStep({ texts }: { texts: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [lineHeight, setLineHeight] = useState(20);
  const bodyRef = useRef<HTMLDivElement>(null);
  const joined = texts.join("\n\n");

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(body).lineHeight) || 20;
      setLineHeight(line);
      setOverflows(body.scrollHeight > line * THINKING_LINES + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [joined]);

  const clamped = overflows && !open;
  // 读到底点收起，这一步的顶端早在视口上方：回到它开头（D59，作者 2026-09-15 第 1 条）。
  const { ref: foldRef, willCollapse } = useFoldAnchor<HTMLDivElement>(open);
  const toggle = () => {
    if (open) willCollapse();
    setOpen(!open);
  };

  return (
    <div ref={foldRef} data-fold-block="" className="min-w-0 flex-1 text-[12px] leading-5">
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
          {texts.map((text, index) => (
            <Markdown key={index} text={text} />
          ))}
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

/** 一次调用在步骤清单里用哪个记号。只是认得快一点，摘要仍在旁边。 */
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

function parseToolArgs(args: string): unknown {
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

/**
 * 一次工具调用：人话摘要一行（`toolSummary`）。摘要认不出来时**只显示工具名**（`toolDisplayName`），不编一句通用话
 * ——编出来的比留空更糟，它看起来像知道（判据 6）。查表用的仍是**原始英文名**：`toolSummary` 认的是后端那套函数名。
 */
function ToolStep({
  tool,
  nowTimeId,
  lookups,
}: {
  tool: ToolTrace;
  nowTimeId: string | null;
  lookups: RoundLookups;
}) {
  const summary = toolSummary(
    tool.name,
    parseToolArgs(tool.args),
    lookups.lookupChapterName,
    lookups.lookupTimePointTitle,
    lookups.lookupCardLabel,
    lookups.lookupBeatTitle,
    lookups.lookupPlanNodeDescendantCount,
    nowTimeId,
  );
  return (
    <>
      <Glyph
        name={glyphFor(tool.name)}
        className="mt-[3px] w-3.5 shrink-0 justify-center text-[12px] text-[#b08a55]"
      />
      <span className="min-w-0 flex-1 break-words text-[12px] leading-5 text-[#75695f]">
        {summary ?? toolDisplayName(tool.name)}
        {tool.missed && <span className="text-[#b3a89c]"> · 没找到</span>}
        {tool.proposedItemId !== null && <span className="text-[#b3a89c]"> · 记入清单</span>}
      </span>
    </>
  );
}

/**
 * 「本轮明细」：本轮上下文清单原文 + 每次工具调用的原样参数与结果。默认收着（D13）。
 *
 * 它和「参考了」列的是**同一批调用的两件事**：这里按调用逐条列，一次读不到东西的调用也在（作者要看见 agent 试过
 * 什么）；「参考了」列的是读到手的东西。两处条数经常对不上，那是对的。
 */
function RoundDetail({ round }: { round: Round }) {
  const [open, setOpen] = useState(false);
  const detailId = `round-detail-${round.id}`;
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={detailId}
        className="text-[12px] text-[#8b5716] underline underline-offset-2"
      >
        {open ? "收起本轮明细" : `展开本轮明细 · 工具 ${round.tools.length}`}
      </button>
      {open && (
        <div id={detailId} className="mt-2 space-y-2 border-t border-[#ece5dc] pt-2">
          <section>
            <h4 className="text-[12px] font-medium text-[#75695f]">本轮上下文清单</h4>
            {round.contextText === null ? (
              <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">这一轮的清单不在手上。</p>
            ) : (
              <pre className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-5 text-[#81766d]">
                {round.contextText}
              </pre>
            )}
          </section>
          <section>
            <h4 className="text-[12px] font-medium text-[#75695f]">agent 调过的工具 · {round.tools.length}</h4>
            {round.tools.length === 0 ? (
              <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">这一轮没有调用工具。</p>
            ) : (
              <ul className="mt-1 space-y-1.5">
                {round.tools.map((tool) => (
                  <li key={tool.id} className="rounded-lg bg-[#f7f4ef] p-2">
                    {/*
                      这一块是**凭据**：中文名打头，**英文原名跟在后面**，两个都留。底下两个 `<pre>` 印的是原样的
                      args / result，那份 JSON 里出现的是后端的英文函数名；把英文换掉，作者就没有东西能把这一行和
                      底下那坨原文对上。认不出的名字 `toolDisplayName` 原样退回英文，于是会印两遍——留着，要的是
                      「原名一定在」。
                    */}
                    <div className="text-[12px] font-medium text-[#3f4844]">
                      {toolDisplayName(tool.name)}{" "}
                      <span className="text-[11px] font-normal text-[#a0958a]">{tool.name}</span>
                    </div>
                    <pre className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-4 text-[#a0958a]">
                      {tool.args}
                    </pre>
                    {/*
                      `（还没有返回）` 现在走不到：三条造段的路都不放「结果还没回来」的工具段进段流（`rounds.ts` 的
                      `hiddenFromAuthor`）。留着是因为 `ToolTrace.result` 的类型仍旧允许 `null`。
                    */}
                    <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-[#81766d]">
                      {tool.result ?? "（还没有返回）"}
                    </pre>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/**
 * 滚的是离它最近的那个纵向滚动的祖先（侧栏那一个滚动容器，`UnifiedSidebar`），不用 `scrollIntoView`——它会把每一层
 * 可滚的祖先都滚一遍。直接写 `scrollTop`，不用平滑滚动：平滑滚动靠逐帧推进，窗口不在前台时那几帧不来，实测停在
 * 原地（原型上量到的）。
 */
function scrollIntoPane(element: HTMLElement) {
  let pane = element.parentElement;
  while (pane !== null) {
    const overflowY = getComputedStyle(pane).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") break;
    pane = pane.parentElement;
  }
  if (pane === null) return;
  const top = element.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
  pane.scrollTop = Math.max(0, top - 80);
}
