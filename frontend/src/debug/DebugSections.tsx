import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { DebugMessage, DebugRound, DebugSegment } from "../api/debug";
import { CopyButton, QUIET_TEXT_BUTTON } from "../CopyButton";
import { saveBlob } from "../packages/download";
import { useRemembered } from "../pageMemory";
import { Caret } from "../ui";
import {
  contentText,
  contextText,
  formatCount,
  HISTORY_THINKING_NOTE,
  historyHasLead,
  historyText,
  LEAD_NOTE,
  messageSpeaker,
  NO_THINKING_NOTE,
  overviewRows,
  overviewText,
  partBody,
  partLabel,
  proposalLine,
  rawText,
  recordedNote,
  sizeLine,
  systemPromptGroups,
  systemPromptText,
  thisRoundText,
  titleMeta,
  titleRows,
  titleText,
  toolsText,
  toolSummary,
  totalSize,
  writerLine,
} from "./format";

/**
 * 选中那一轮分成七段（单子 order-debug-mode 第 2 节「中间」）：概览、系统提示词、工具、上下文、历史、这一轮、原始数据；这一轮结束以后问过起标题的，「这一轮」后面多一段「标题」（作者 11-18）。每段能收起 / 展开（记在这个标签的页记忆里，换一轮照旧），
 * 抬头上写字数和估的 token 数，带「复制」；原始数据还能存成文件。**分段是后端做好的**（`GET /agent/debug/round`），这里只画；画的字和「复制」复制的字出自同一处（`format.ts`）。
 *
 * 旧的一轮（这一层之前存的）、没发出 / 没记下的一轮：系统提示词、工具、历史三段照实说那一句（`recordedNote`），不拿现在的代码补拼。
 */

/*
  「标题」（作者 11-18，单子 order-ai-thread-title fe 第 4 条）：这一轮结束以后另问的那一次起标题，单独一段、不和这一轮的主请求混在一起（用量也不算进概览）。
  只在后端有这一条时画（`titleRequest`）——停掉的、出错的、只换一张卡的、连着几轮时跳过的中间那几轮，和这一段出现之前的旧轮都没有，不画。
*/
export const SECTION_KEYS = ["overview", "system", "tools", "context", "history", "thisRound", "title", "raw"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export const SECTION_TITLES: Readonly<Record<SectionKey, string>> = {
  overview: "概览",
  system: "系统提示词",
  tools: "工具",
  context: "上下文",
  history: "历史",
  thisRound: "这一轮",
  title: "标题",
  raw: "原始数据",
};

/** 缺省展开哪几段：概览（一眼看这一轮用了什么、多大）。别的点开看。 */
const DEFAULT_OPEN: readonly SectionKey[] = ["overview"];

/** 一块字长过这么多，先只露一截（框里自己滚），「展开全文」才摊开。 */
const LONG_TEXT = 1500;

/** 存成文件的名字：「调试-巡夜录-第2轮.json」。 */
export function rawFileName(book: string, round: Pick<DebugRound, "number" | "roundId">): string {
  const stem = book.replace(/\.navelstar$/i, "").replace(/[\\/:*?"<>|]/g, "_");
  const which = round.number === null ? `已删除的一轮-${round.roundId.slice(0, 8)}` : `第${round.number}轮`;
  return `调试-${stem === "" ? "书" : stem}-${which}.json`;
}

export function DebugSections({ round, book }: { round: DebugRound; book: string }) {
  const [open, setOpen] = useRemembered<readonly SectionKey[]>("debug:open", DEFAULT_OPEN);
  const toggle = (key: SectionKey) => setOpen(open.includes(key) ? open.filter((one) => one !== key) : [...open, key]);
  const missing = recordedNote(round.recorded, round.recordNote);
  const raw = useMemo(() => rawText(round.raw), [round.raw]);

  const overview = overviewRows(round.overview, round);
  const first = round.overview.firstRequest;
  const system = round.systemPrompt;
  const systemSize = system === null ? null : totalSize([...system.fixed, ...system.instructions, ...system.roundInstructions]);
  const tools = round.tools;
  const toolSize = tools === null ? null : totalSize(tools);
  const context = round.context;
  const history = round.history;
  const lead = history !== null && historyHasLead(history);
  const here = round.thisRound;
  const requestSize = here.request === null ? null : totalSize(here.request);
  const titled = round.titleRequest ?? null;

  const section = (key: SectionKey, meta: string, copy: () => string, body: ReactNode, extra?: ReactNode) => (
    <Section key={key} id={key} title={SECTION_TITLES[key]} meta={meta} open={open.includes(key)} onToggle={() => toggle(key)} copy={copy} extra={extra}>
      {body}
    </Section>
  );

  return (
    <div data-debug-sections="" className="flex flex-col">
      {section(
        "overview",
        first === null ? "第一次请求大小未知" : `第一次请求约 ${formatCount(first.estimatedTokens)} token`,
        () => overviewText(overview),
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-[13px] leading-5">
          {overview.map((row) => (
            <Fragment key={row.key}>
              <dt className="text-(color:--c-a1968b)">{row.label}</dt>
              <dd data-debug-overview={row.key} className="min-w-0 break-words text-(color:--c-38332e)">
                {row.value}
              </dd>
            </Fragment>
          ))}
        </dl>,
      )}
      {section(
        "system",
        systemSize === null ? "未记录" : sizeLine(systemSize),
        () => (system === null ? (missing ?? "") : systemPromptText(system)),
        system === null ? (
          <Missing text={missing} />
        ) : (
          systemPromptGroups(system).map((group) => (
            <div key={group.key} data-debug-group={group.key} className="mt-3 first:mt-0">
              {group.blocks.length === 0 ? (
                <Note>{group.title}：这一轮没有。</Note>
              ) : (
                group.blocks.map((block, index) => (
                  <TextBlock key={index} title={`${group.title}${group.blocks.length > 1 ? ` ${index + 1}` : ""}`} size={block} text={block.text} />
                ))
              )}
            </div>
          ))
        ),
      )}
      {section(
        "tools",
        tools === null || toolSize === null ? "未记录" : `${tools.length} 个 · ${sizeLine(toolSize)}`,
        () => (tools === null ? (missing ?? "") : toolsText(tools)),
        tools === null ? (
          <Missing text={missing} />
        ) : (
          <ul data-debug-tools="" className="flex flex-col overflow-hidden rounded-lg border border-(color:--c-ece5db) bg-white">
            {tools.map((tool) => (
              <li key={tool.name} data-debug-tool={tool.name} className="border-b border-(color:--c-f1ebe3) last:border-b-0">
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-[12.5px] hover:bg-(color:--c-fbf8f3) [&::-webkit-details-marker]:hidden">
                    <span className="shrink-0 text-(color:--c-a1968b) group-open:hidden">
                      <Caret open={false} />
                    </span>
                    <span className="hidden shrink-0 text-(color:--c-a1968b) group-open:inline">
                      <Caret open />
                    </span>
                    <code className="shrink-0 font-mono text-[12px] font-semibold text-(color:--c-38332e)">{tool.name}</code>
                    <span className="min-w-0 flex-1 truncate text-(color:--c-6b6058)">{toolSummary(tool)}</span>
                    <span className="shrink-0 text-[11.5px] text-(color:--c-a1968b)">{sizeLine(tool)}</span>
                  </summary>
                  <div className="px-3 pb-3">
                    <TextBlock title="说明" text={tool.description} />
                    <TextBlock title="参数" text={contentText(tool.parameters)} mono />
                    {tool.strict !== undefined && tool.strict !== null && <Note>strict：{tool.strict ? "是" : "否"}</Note>}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        ),
      )}
      {section(
        "context",
        `${context.sections.length} 段 · ${sizeLine(context)}`,
        () => contextText(context),
        <>
          {context.text === "" ? (
            <Note>这一轮没有上下文清单。</Note>
          ) : context.sections.length === 0 ? (
            <TextBlock title="上下文清单" size={context} text={context.text} />
          ) : (
            context.sections.map((part, index) => <TextBlock key={`${part.id}-${index}`} title={part.title} size={part} text={part.text} dataId={part.id} />)
          )}
          {context.roundParts.length > 0 && (
            <div data-debug-group="round-parts" className="mt-5">
              <h3 className="text-[13px] font-semibold text-(color:--c-4d4540)">这一轮说明里的其余几块</h3>
              <Note>上面的上下文清单和这几块一起，就是「系统提示词 → 这一轮的说明」那一段，这里按段分开列出。</Note>
              {context.roundParts.map((part, index) => (
                <TextBlock key={`${part.id}-${index}`} title={part.title} size={part} text={part.text} dataId={part.id} />
              ))}
            </div>
          )}
        </>,
      )}
      {section(
        "history",
        history === null ? "未记录" : `${history.rounds.length} 轮${history.summary === null ? "" : " · 含摘要"} · ${sizeLine(history)}`,
        () => (history === null ? (missing ?? "") : historyText(history)),
        history === null ? (
          <Missing text={missing} />
        ) : (
          <>
            <Note>{HISTORY_THINKING_NOTE}</Note>
            {lead && (history.opening !== null || history.summary !== null) && <Note>{LEAD_NOTE}</Note>}
            {history.opening !== null && !lead && <TextBlock title="开场盘点" size={history.opening} text={history.opening.text} />}
            {history.summary !== null && (
              <div data-debug-summary="" className="mt-4 rounded-lg bg-(color:--c-f7f3ee) px-3 py-2.5">
                <h3 className="text-[13px] font-semibold text-(color:--c-4d4540)">
                  第 {history.summary.firstRound}–{history.summary.lastRound} 轮已换成摘要
                </h3>
                <Note>这几轮的原话不再发给模型，发的是由下面两块拼成的摘要。</Note>
                <TextBlock title="程序写的" size={history.summary.programBlock} text={history.summary.programBlock.text} />
                <TextBlock title="模型归纳的" size={history.summary.aiBlock} text={history.summary.aiBlock.text} />
                {history.summary.sent !== null && !lead && <TextBlock title="发出去的那一段" size={history.summary.sent} text={history.summary.sent.text} />}
              </div>
            )}
            {history.rounds.length === 0 && <Note>没有重发前面的轮次（这是这条对话的第一轮，或前面都换成了摘要）。</Note>}
            {history.rounds.map((one, index) => (
              <div key={one.roundId ?? `part-${index}`} data-debug-history-round={one.number ?? ""} className="mt-4">
                <h3 className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-semibold text-(color:--c-4d4540)">
                  {one.number === null ? "分不出轮次的一段" : `第 ${one.number} 轮`}
                  <span className="text-[11.5px] font-normal text-(color:--c-a1968b)">{sizeLine(one)}</span>
                </h3>
                <Messages messages={one.messages} />
              </div>
            ))}
          </>
        ),
      )}
      {section(
        "thisRound",
        `${here.segments.length} 步${requestSize === null ? "" : ` · 发出去的那一条 ${sizeLine(requestSize)}`}${here.proposals.length === 0 ? "" : ` · ${here.proposals.length} 条提议`}`,
        () => thisRoundText(here),
        <>
          <TextBlock title="作者的话" text={here.userMessage} />
          {here.quote !== null && <Note>引用：{here.quote.label}</Note>}
          {here.forcedSkills.length > 0 && <Note>点名的技能：{here.forcedSkills.map((skill) => skill.name).join("、")}</Note>}
          <h3 className="mt-5 text-[13px] font-semibold text-(color:--c-4d4540)">这一轮发给模型的那一条</h3>
          {here.request === null ? <Missing text={missing ?? "没有记下。"} /> : <Messages messages={here.request} />}
          <h3 className="mt-5 text-[13px] font-semibold text-(color:--c-4d4540)">模型的每一步</h3>
          {!here.segments.some((segment) => segment.kind === "thinking") && <Note>{NO_THINKING_NOTE}</Note>}
          {here.segments.length === 0 && <Note>模型这一轮什么都没有返回。</Note>}
          <ol data-debug-steps="" className="flex flex-col">
            {here.segments.map((segment, index) => (
              <Step key={index} index={index} segment={segment} />
            ))}
          </ol>
          {here.writer !== null && (
            <>
              <h3 className="mt-5 text-[13px] font-semibold text-(color:--c-4d4540)">交接写正文</h3>
              <p data-debug-writer="" className="mt-1 text-[13px] leading-5 text-(color:--c-38332e)">
                {writerLine(here.writer)}
              </p>
            </>
          )}
          {here.proposals.length > 0 && (
            <>
              <h3 className="mt-5 text-[13px] font-semibold text-(color:--c-4d4540)">提议</h3>
              <ul data-debug-proposals="" className="mt-1 flex flex-col gap-1 text-[13px] leading-5 text-(color:--c-38332e)">
                {here.proposals.map((proposal, index) => (
                  <li key={proposal.itemId ?? index}>{proposalLine(proposal)}</li>
                ))}
              </ul>
            </>
          )}
        </>,
      )}
      {titled !== null &&
        section(
          "title",
          titleMeta(titled),
          () => titleText(titled),
          <>
            <dl data-debug-title="" className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-[13px] leading-5">
              {titleRows(titled).map((row) => (
                <Fragment key={row.key}>
                  <dt className="text-(color:--c-a1968b)">{row.label}</dt>
                  <dd data-debug-title-row={row.key} className="min-w-0 break-words text-(color:--c-38332e)">
                    {row.value}
                  </dd>
                </Fragment>
              ))}
            </dl>
            <Note>这一次的用量单独记，不算进上面概览里的用量。</Note>
            <TextBlock title="发给模型的说明" text={titled.instructions} />
            <TextBlock title="发给模型的内容" text={titled.prompt} />
            {titled.response === null ? (
              <Missing text="模型没有返回（超时或出错）。" />
            ) : (
              <TextBlock title="模型返回的原文" text={titled.response} mono />
            )}
          </>,
        )}
      {section(
        "raw",
        `${formatCount(raw.length)} 字（JSON）`,
        () => raw,
        <TextBlock title="这一轮存下的全部内容" text={raw} mono />,
        <button
          type="button"
          data-debug-save=""
          onClick={() => saveBlob(new Blob([raw], { type: "application/json" }), rawFileName(book, round))}
          className={`${QUIET_TEXT_BUTTON} text-[12px]`}
        >
          存成文件
        </button>,
      )}
    </div>
  );
}

/** 一段：抬头（收起 / 展开、字数、复制，原始数据多一颗「存成文件」）+ 展开时的内容。抬头是标题里一颗按钮（同常见的手风琴写法）。 */
function Section({
  id,
  title,
  meta,
  open,
  onToggle,
  copy,
  extra,
  children,
}: {
  id: string;
  title: string;
  meta: string;
  open: boolean;
  onToggle: () => void;
  copy: () => string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} data-debug-section={id} className="border-t border-(color:--c-ece5db) first:border-t-0">
      <div className="flex min-h-[44px] items-center gap-1">
        <h2 className="min-w-0 flex-1">
          <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full min-w-0 items-center gap-2 rounded-md py-2.5 pr-2 text-left hover:text-(color:--c-8b5716)">
            <span className="shrink-0 text-(color:--c-a1968b)">
              <Caret open={open} />
            </span>
            <span className="shrink-0 text-[15px] font-semibold text-(color:--c-38332e)">{title}</span>
            <span data-debug-size="" className="min-w-0 truncate text-[12px] font-normal text-(color:--c-a1968b)">
              {meta}
            </span>
          </button>
        </h2>
        {extra}
        <CopyButton label={`复制${title}`} text={copy} />
      </div>
      {open && (
        <div data-debug-body="" className="pb-5 pl-5">
          {children}
        </div>
      )}
    </section>
  );
}

/** 一块字：抬头（名字、字数、复制，长的多一颗「展开全文」）+ 原文。 */
function TextBlock({ title, size, text, mono = false, dataId }: { title: string; size?: { chars: number; tokens: number }; text: string; mono?: boolean; dataId?: string }) {
  const [whole, setWhole] = useState(false);
  const long = text.length > LONG_TEXT;
  return (
    <div data-debug-block={dataId ?? ""} className="mt-3 min-w-0 overflow-hidden rounded-lg border border-(color:--c-ece5db) bg-white first:mt-0">
      <div className="flex min-h-[32px] items-center gap-2 border-b border-(color:--c-f1ebe3) pl-3 pr-1">
        <span data-debug-block-title="" className="min-w-0 truncate text-[12.5px] font-semibold text-(color:--c-4d4540)">
          {title}
        </span>
        {size !== undefined && <span className="shrink-0 text-[11.5px] text-(color:--c-a1968b)">{sizeLine(size)}</span>}
        <span className="flex-1" />
        {long && (
          <button type="button" aria-expanded={whole} onClick={() => setWhole((was) => !was)} className={`${QUIET_TEXT_BUTTON} text-[12px]`}>
            {whole ? "收起" : "展开全文"}
          </button>
        )}
        <CopyButton label={`复制${title}`} text={() => text} />
      </div>
      <pre
        data-debug-text=""
        className={`${long && !whole ? "max-h-[320px] overflow-y-auto" : ""} m-0 whitespace-pre-wrap break-words px-3 py-2 leading-[1.65] text-(color:--c-38332e) ${mono ? "font-mono text-[12px]" : "font-sans text-[13px]"}`}
      >
        {text === "" ? "（空）" : text}
      </pre>
    </div>
  );
}

/** 一串消息（历史里的一轮、这一轮发出去的那一条）：每条写谁发的，里面一块一块按先后。 */
function Messages({ messages }: { messages: readonly DebugMessage[] }) {
  return (
    <div className="mt-1 flex flex-col gap-2">
      {messages.map((message, index) => (
        <div key={index} data-debug-message={message.kind ?? ""} className={`border-l-2 pl-3 ${message.kind === "response" ? "border-(color:--c-d9c7ac)" : "border-(color:--c-e1d8ce)"}`}>
          <div className="text-[11.5px] text-(color:--c-a1968b)">
            {messageSpeaker(message)} · {sizeLine(message)}
          </div>
          {message.parts.map((part, at) => (
            <TextBlock key={at} title={partLabel(part, message.kind)} size={part} text={partBody(part)} mono={typeof (part.kind === "tool-call" ? part.args : part.content) !== "string"} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** 模型的一步：思考 / 回复是一块字；调用工具是名字 + 参数 + 返回。 */
function Step({ index, segment }: { index: number; segment: DebugSegment }) {
  const step = `第 ${index + 1} 步`;
  if (segment.kind === "tool") {
    return (
      <li data-debug-step="tool" data-debug-tool-name={segment.name ?? ""} className="mt-3 rounded-lg bg-(color:--c-f7f3ee) px-3 py-2.5">
        <h4 className="text-[12.5px] font-semibold text-(color:--c-4d4540)">
          {step} · 调用工具 <code className="font-mono">{segment.name ?? "（没有名字）"}</code>
        </h4>
        <TextBlock title="参数" text={contentText(segment.args)} mono />
        <TextBlock title="返回" text={contentText(segment.result)} mono={typeof segment.result !== "string"} />
      </li>
    );
  }
  return (
    <li data-debug-step={segment.kind} className="mt-3">
      <TextBlock title={`${step} · ${segment.kind === "thinking" ? "思考" : "回复"}`} text={segment.text ?? ""} />
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-[12px] leading-5 text-(color:--c-8d8277)">{children}</p>;
}

/** 这一段没有记下（旧的一轮、没发出、没记下）：照实说。 */
function Missing({ text }: { text: string | null }) {
  return (
    <p data-debug-missing="" className="rounded-lg bg-(color:--c-f5f1eb) px-3 py-2 text-[12.5px] leading-5 text-(color:--c-6b6058)">
      {text ?? "没有记下。"}
    </p>
  );
}
