import { MODE_LABEL } from "../api/aiMode";
import type {
  DebugContext,
  DebugHistory,
  DebugMessage,
  DebugOverview,
  DebugPart,
  DebugRecorded,
  DebugRound,
  DebugRoundRow,
  DebugSystemPrompt,
  DebugThisRound,
  DebugThreadSummary,
  DebugTool,
} from "../api/debug";
import { formatDuration, formatTps } from "../agent/roundUsage";
import { EFFORT_LABELS } from "../settings/panel";

/**
 * 调试页的写法（单子 order-debug-mode 第 2 节）：一条 React 都不含——每一段画什么、「复制」复制什么都从这里出，同一份字，画的和复制的不会对不上。
 * 字照常见软件的说法（preamble：编辑 / 保存 / 未识别那一类，不写行话）。
 */

const NUMBER = new Intl.NumberFormat("en-US");
export const formatCount = (value: number): string => NUMBER.format(value);

/** 一块字有多大：「1,497 字 · 约 1,225 token」（token 是后端按字估的，`context_length.estimate_tokens`）。 */
export function sizeLine(size: { readonly chars: number; readonly tokens: number }): string {
  return `${formatCount(size.chars)} 字 · 约 ${formatCount(size.tokens)} token`;
}

/** 几块加在一起。 */
export function totalSize(blocks: readonly { readonly chars: number; readonly tokens: number }[]): { chars: number; tokens: number } {
  return blocks.reduce((sum, block) => ({ chars: sum.chars + block.chars, tokens: sum.tokens + block.tokens }), { chars: 0, tokens: 0 });
}

const pad = (value: number) => String(value).padStart(2, "0");

/** 列表栏那一行的时间：「11-15 16:50」（本机时区）。读不出来照原样。 */
export function shortTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** 概览里的时间：「2026-11-15 16:50:08」（本机时区）。 */
export function fullTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

/** 「第 N 轮」；单删的那一轮没有号（后端回 `null`）。 */
export const roundName = (number: number | null): string => (number === null ? "已删除的一轮" : `第 ${number} 轮`);

/** 这一轮有没有记下发出去的那一份：记下了是 `null`（不用说），别的照后端那一句（「这一轮在记录之前，只有上下文和消息」……）。 */
export function recordedNote(recorded: DebugRecorded, note: string | null): string | null {
  if (recorded === "recorded") return null;
  if (note !== null && note.trim() !== "") return note;
  if (recorded === "before") return "这一轮在记录之前，只有上下文和消息";
  if (recorded === "not_sent") return "这一轮没有向模型发出请求";
  return "这一轮发出了请求，但当时没有记下来";
}

/** 列表栏那一行右边的几枚小签：停了、出错、已压进摘要、记录之前（没发出 / 没记下）、已删除。 */
export type RowMark = { readonly key: "stopped" | "failed" | "compressed" | "before" | "not_sent" | "unrecorded" | "deleted"; readonly text: string };

export function rowMarks(row: Pick<DebugRoundRow, "ended" | "compressed" | "recorded" | "deleted">): RowMark[] {
  const marks: RowMark[] = [];
  if (row.ended === "stopped") marks.push({ key: "stopped", text: "停了" });
  if (row.ended === "failed") marks.push({ key: "failed", text: "出错" });
  if (row.compressed) marks.push({ key: "compressed", text: "已压进摘要" });
  if (row.recorded === "before") marks.push({ key: "before", text: "记录之前" });
  if (row.recorded === "not_sent") marks.push({ key: "not_sent", text: "没发出" });
  if (row.recorded === "unrecorded") marks.push({ key: "unrecorded", text: "没记下" });
  if (row.deleted) marks.push({ key: "deleted", text: "已删除" });
  return marks;
}

/** 选对话那个下拉框里一项写什么：AI 起的标题（作者 11-18，没有就第一句，截短）· 几轮 · 状态（显示中不写）。 */
export function threadOption(thread: Pick<DebugThreadSummary, "firstMessage" | "roundCount" | "status" | "title">): string {
  const named = thread.title !== undefined && thread.title !== null && thread.title.trim() !== "" ? thread.title : thread.firstMessage;
  const first = named === null || named.trim() === "" ? "（还没有说过话）" : truncate(named.trim(), 28);
  const status = thread.status === "archived" ? " · 已归档" : thread.status === "deleted" ? " · 已删除" : "";
  return `${first} · ${thread.roundCount} 轮${status}`;
}

export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ");
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

/**
 * 缺省看哪一条对话（单子第 2 节：「缺省 = 当前看得见的那个协作标签的对话，没有就最近一条」）：作者在这一页上自己选过的那一条还在就是它；不然看得见的那个协作标签开着的
 * 那一条（列表里有的话）；都没有就最近说过的那一条（后端按最近排好，第一条）。一条对话都没有是 `null`。
 */
export function pickThread(threads: readonly Pick<DebugThreadSummary, "threadId">[], picked: string | null, visible: string | null): string | null {
  if (picked !== null && threads.some((thread) => thread.threadId === picked)) return picked;
  if (visible !== null && threads.some((thread) => thread.threadId === visible)) return visible;
  return threads[0]?.threadId ?? null;
}

/** 缺省看哪一轮：自己点过的那一轮还在就是它，不然最新那一轮（列表按先后，最后一条）。 */
export function pickRound(rows: readonly Pick<DebugRoundRow, "roundId">[], picked: string | null): string | null {
  if (picked !== null && rows.some((row) => row.roundId === picked)) return picked;
  return rows.at(-1)?.roundId ?? null;
}

// ---------------------------------------------------------------------------
// 1 概览
// ---------------------------------------------------------------------------

export type OverviewRow = { readonly key: string; readonly label: string; readonly value: string };

const tokens = (value: number | null): string => (value === null ? "未知" : `${formatCount(value)} token`);
const effortWord = (effort: string | null): string => (effort === null ? "不发" : ((EFFORT_LABELS as Record<string, string>)[effort] ?? effort));

/** 概览那几行（屏幕上一行一项，「复制」照这几行拼）。不知道的格子写「未知」，整格没有的（没交接写正文、没开人设）不画那一行。 */
export function overviewRows(overview: DebugOverview, round: Pick<DebugRound, "recorded" | "recordNote">): OverviewRow[] {
  const rows: OverviewRow[] = [{ key: "time", label: "时间", value: fullTime(overview.createdAt) }];
  const model = overview.model;
  if (model === null) rows.push({ key: "model", label: "模型", value: "未知" });
  else {
    const chosen = [model.profileName, model.model].filter((one): one is string => one !== null).join(" · ");
    const effort = model.reasoningEffort === null ? "" : ` · 思考深度 ${effortWord(model.reasoningEffort)}`;
    rows.push({ key: "model", label: "模型", value: `${chosen === "" ? "未知" : chosen}${effort}${model.source === "archive" ? "（旧的一轮，从存档推出来的）" : ""}` });
    const sent = [...new Set(model.sentEfforts)];
    if (sent.length > 0) rows.push({ key: "sent-effort", label: "实际发出的思考深度", value: sent.map(effortWord).join("、") });
    if (model.responded.length > 0) {
      rows.push({ key: "responded", label: "服务商回复的模型名", value: model.responded.map((one) => `${one.name}（${one.requests} 次请求）`).join("、") });
    }
  }
  rows.push({ key: "mode", label: "模式", value: overview.mode === null ? "未知" : MODE_LABEL[overview.mode] });
  if (overview.auto !== null) rows.push({ key: "auto", label: "全自动", value: `这一次全自动的第 ${overview.auto.step} 步` });
  const usage = overview.usage;
  if (usage === null) rows.push({ key: "usage", label: "用量", value: "未知" });
  else {
    rows.push({ key: "requests", label: "请求次数", value: `${usage.requests} 次` });
    rows.push({ key: "io", label: "输入 / 输出", value: `${tokens(usage.inputTokens)} / ${tokens(usage.outputTokens)}` });
    rows.push({ key: "cache", label: "缓存读 / 写", value: `${tokens(usage.cacheReadTokens)} / ${tokens(usage.cacheWriteTokens)}` });
    rows.push({ key: "first-token", label: "首字耗时", value: usage.firstTokenMs === null ? "未知" : formatDuration(usage.firstTokenMs) });
    rows.push({ key: "elapsed", label: "总耗时", value: usage.elapsedMs === null ? "未知" : formatDuration(usage.elapsedMs) });
    if (usage.tps !== null) rows.push({ key: "tps", label: "输出速度", value: formatTps(usage.tps) });
  }
  const first = overview.firstRequest;
  rows.push({
    key: "first-request",
    label: "第一次请求",
    value:
      first === null
        ? "未知"
        : `约 ${formatCount(first.estimatedTokens)} token（固定部分约 ${formatCount(first.fixedTokens)}、历史约 ${formatCount(first.historyTokens)}）` +
          (first.inputTokens === null && first.outputTokens === null ? "" : `；服务商报的输入 ${tokens(first.inputTokens)}、输出 ${tokens(first.outputTokens)}`),
  });
  const writer = overview.writer;
  if (writer !== null) rows.push({ key: "writer", label: "交接写正文", value: writerLine(writer) });
  const persona = overview.persona;
  if (persona !== null) {
    const status = persona.status === "ok" ? "改写成了" : persona.status === "quote_changed" ? "改写动了引文，显示原回复" : "没改写出来，显示原回复";
    rows.push({ key: "persona", label: "人设改写", value: `${persona.name} · ${status}` });
  }
  rows.push({ key: "ended", label: "结束", value: overview.ended === "stopped" ? "停了（作者点了停止）" : overview.ended === "failed" ? "出错" : "正常结束" });
  const note = recordedNote(round.recorded, round.recordNote);
  rows.push({ key: "recorded", label: "发出去的内容", value: note ?? "已记下" });
  return rows;
}

/** 交接写正文那一格：交给谁写（档案 · 模型 · 思考深度；没选正文模型写「用这一轮的对话模型」）· 交了几次 · 用量 · 耗时。 */
export function writerLine(writer: NonNullable<DebugOverview["writer"]>): string {
  const who = [writer.profileName, writer.model].filter((one): one is string => one !== null).join(" · ");
  const effort = writer.reasoningEffort === null ? "" : ` · 思考深度 ${effortWord(writer.reasoningEffort)}`;
  const target = writer.usesChatModel ? "用这一轮的对话模型" : `${who === "" ? "正文模型" : who}${effort}`;
  return (
    `${target} · ${writer.calls} 次 · 输入 ${tokens(writer.inputTokens)} / 输出 ${tokens(writer.outputTokens)}` +
    ` · 缓存读 ${tokens(writer.cacheReadTokens)} / 写 ${tokens(writer.cacheWriteTokens)} · ${formatDuration(writer.elapsedMs)}`
  );
}

export const overviewText = (rows: readonly OverviewRow[]): string => rows.map((row) => `${row.label}：${row.value}`).join("\n");

// ---------------------------------------------------------------------------
// 2 系统提示词 / 3 工具 / 4 上下文
// ---------------------------------------------------------------------------

/** 系统提示词那三组（屏幕上分开列，「复制」照这几块拼）。 */
export function systemPromptGroups(prompt: DebugSystemPrompt): { key: string; title: string; blocks: DebugSystemPrompt["fixed"] }[] {
  return [
    { key: "fixed", title: "系统提示（固定）", blocks: prompt.fixed },
    { key: "instructions", title: "说明（固定）", blocks: prompt.instructions },
    { key: "round", title: "这一轮的说明", blocks: prompt.roundInstructions },
  ];
}

export function systemPromptText(prompt: DebugSystemPrompt): string {
  return systemPromptGroups(prompt)
    .flatMap((group) => group.blocks.map((block, index) => `【${group.title}${group.blocks.length > 1 ? ` ${index + 1}` : ""}】\n${block.text}`))
    .join("\n\n");
}

/** 工具说明的头一行（列表里一项一行）。 */
export const toolSummary = (tool: Pick<DebugTool, "description">): string => tool.description.split("\n")[0] ?? "";

export const toolsText = (tools: readonly DebugTool[]): string =>
  JSON.stringify(
    tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters, ...(tool.strict === undefined || tool.strict === null ? {} : { strict: tool.strict }) })),
    null,
    2,
  );

/** 上下文那一段的「复制」：上下文清单原文（发出去的那一份），后面接这一轮说明里别的那几块，各带抬头。 */
export function contextText(context: DebugContext): string {
  const parts = context.roundParts.map((part) => `【${part.title}】\n${part.text}`);
  return [context.text, ...parts].filter((one) => one !== "").join("\n\n");
}

// ---------------------------------------------------------------------------
// 5 历史 / 6 这一轮
// ---------------------------------------------------------------------------

/** 一块的内容：字原样，别的（参数、工具回包）排成 JSON。 */
export function contentText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

/** 一条消息里一块的抬头。 */
export function partLabel(part: Pick<DebugPart, "kind" | "toolName" | "lead">, from: DebugMessage["kind"]): string {
  switch (part.kind) {
    case "user-prompt":
      return part.lead === true ? "系统附上的开场内容" : "作者";
    case "system-prompt":
      return "系统提示";
    case "text":
      return "回复";
    case "thinking":
      return "思考";
    case "tool-call":
      return `调用工具 ${part.toolName ?? ""}`.trim();
    case "builtin-tool-call":
      return `调用内置工具 ${part.toolName ?? ""}`.trim();
    case "tool-return":
      return `工具返回 ${part.toolName ?? ""}`.trim();
    case "builtin-tool-return":
      return `内置工具返回 ${part.toolName ?? ""}`.trim();
    case "retry-prompt":
      return "要求重试";
    default:
      return from === "response" ? `模型 · ${part.kind}` : part.kind;
  }
}

/** 一块要画的字：调用工具的是参数，别的是内容。 */
export const partBody = (part: Pick<DebugPart, "kind" | "content" | "args">): string =>
  contentText(part.kind === "tool-call" || part.kind === "builtin-tool-call" ? part.args : part.content);

export const messageSpeaker = (message: Pick<DebugMessage, "kind">): string => (message.kind === "response" ? "模型" : "发给模型");

function messagesText(messages: readonly DebugMessage[]): string {
  return messages
    .map((message) => `〔${messageSpeaker(message)}〕\n${message.parts.map((part) => `【${partLabel(part, message.kind)}】\n${partBody(part)}`).join("\n\n")}`)
    .join("\n\n");
}

/** 历史里的思考块发不发给模型（be 报：OpenAI 兼容那条路看模型档案，记录分不出来）。单子第 4 节要这一句。 */
export const HISTORY_THINKING_NOTE = "历史里的思考内容是否发给模型，取决于模型档案的设置；记录里分不出当时发没发。";

/**
 * 开场盘点、摘要发出去的那一段是不是已经在重发的第一轮里（作者那句话前面那一块，`lead`）：在的话就只在那里画一次（发出去的就是那个位置），不在上面再单列一遍——
 * 同一段字画两遍，作者会以为发了两次。
 */
export const historyHasLead = (history: DebugHistory): boolean =>
  history.rounds.some((round) => round.messages.some((message) => message.parts.some((part) => part.lead === true)));

/** 开场盘点 / 摘要放在哪儿发出去的那一句（`historyHasLead` 时画在摘要那一块底下 / 历史段开头）。 */
export const LEAD_NOTE = "开场盘点和摘要是放在下面第一轮作者那句话前面一起发出去的，见「系统附上的开场内容」。";

export function historyText(history: DebugHistory): string {
  const parts: string[] = [];
  const lead = historyHasLead(history);
  if (history.opening !== null && !lead) parts.push(`【开场盘点】\n${history.opening.text}`);
  const summary = history.summary;
  if (summary !== null) {
    parts.push(`【第 ${summary.firstRound}–${summary.lastRound} 轮已换成摘要 · 程序写的】\n${summary.programBlock.text}`);
    parts.push(`【第 ${summary.firstRound}–${summary.lastRound} 轮已换成摘要 · 模型归纳的】\n${summary.aiBlock.text}`);
    if (summary.sent !== null && !lead) parts.push(`【摘要 · 发出去的那一段】\n${summary.sent.text}`);
  }
  for (const round of history.rounds) parts.push(`==== ${round.number === null ? "分不出轮次的一段" : `第 ${round.number} 轮`} ====\n${messagesText(round.messages)}`);
  return parts.join("\n\n");
}

/** 「这一轮」里模型那几步有没有思考：一块都没有就写这一句（单子：「中转没回传就写没有」）。 */
export const NO_THINKING_NOTE = "没有思考内容（模型没给，或中转没有回传）。";

export function thisRoundText(round: DebugThisRound): string {
  const parts: string[] = [`【作者的话】\n${round.userMessage}`];
  if (round.quote !== null) parts.push(`【引用】\n${round.quote.label}`);
  if (round.forcedSkills.length > 0) parts.push(`【点名的技能】\n${round.forcedSkills.map((skill) => skill.name).join("、")}`);
  if (round.request !== null) parts.push(`【这一轮发给模型的那一条】\n${messagesText(round.request)}`);
  if (!round.segments.some((segment) => segment.kind === "thinking")) parts.push(`【思考】\n${NO_THINKING_NOTE}`);
  round.segments.forEach((segment, index) => {
    const step = `第 ${index + 1} 步`;
    if (segment.kind === "thinking") parts.push(`【${step} · 思考】\n${segment.text ?? ""}`);
    else if (segment.kind === "text") parts.push(`【${step} · 回复】\n${segment.text ?? ""}`);
    else parts.push(`【${step} · 调用工具 ${segment.name ?? ""}】\n参数：\n${contentText(segment.args)}\n返回：\n${contentText(segment.result)}`);
  });
  if (round.writer !== null) parts.push(`【交接写正文】\n${writerLine(round.writer)}`);
  if (round.proposals.length > 0) parts.push(`【提议】\n${round.proposals.map(proposalLine).join("\n")}`);
  return parts.join("\n\n");
}

export const proposalLine = (proposal: { readonly tool: string; readonly kind: string | null; readonly message: string | null }): string =>
  [proposal.tool, proposal.kind, proposal.message].filter((one): one is string => one !== null && one !== "").join(" · ");

// ---------------------------------------------------------------------------
// 标题（作者 11-18，单子 order-ai-thread-title fe 第 4 条）
// ---------------------------------------------------------------------------

export type DebugTitleRequest = NonNullable<DebugRound["titleRequest"]>;

const TITLE_OUTCOME: Readonly<Record<DebugTitleRequest["outcome"], string>> = { changed: "已更换", kept: "保持不变", failed: "失败" };
const TITLE_FAILURE: Readonly<Record<NonNullable<DebugTitleRequest["failure"]>, string>> = { timeout: "超时", error: "出错", bad_format: "返回格式不对" };
const NO_TITLE = "（没有标题）";

/** 这一次的结果一句话：「已更换」「保持不变」「失败：超时」。 */
export function titleOutcome(request: Pick<DebugTitleRequest, "outcome" | "failure">): string {
  const word = TITLE_OUTCOME[request.outcome];
  return request.outcome === "failed" && request.failure !== null ? `${word}：${TITLE_FAILURE[request.failure]}` : word;
}

/** 「标题」那一段抬头上那一行：结果 · 耗时。 */
export const titleMeta = (request: DebugTitleRequest): string => `${titleOutcome(request)} · ${formatDuration(request.usage.elapsedMs)}`;

/**
 * 「标题」那一段的几行（这一轮结束以后另问的那一次：发了什么、回了什么、用时、用量；出错照实写）。用量是这一次自己的，**不算进概览里的用量**（后端单记）。
 */
export function titleRows(request: DebugTitleRequest): OverviewRow[] {
  const usage = request.usage;
  const chosen = [usage.profileName, usage.model].filter((one): one is string => one !== null).join(" · ");
  /*
    思考深度是**真发出去的那一档**（be 521cf6e：起标题固定最浅的 low；服务商不认这一格、去掉重发的是 `null`）：一律写出来，`null` 写「不发」（同概览「实际发出的思考深度」）。
    ~~`null` 就不写~~：那时它是「同这一轮」，现在空着是「这一次没发」，不写就看不出来。
  */
  const effort = ` · 思考深度 ${effortWord(usage.reasoningEffort)}`;
  const rows: OverviewRow[] = [
    { key: "outcome", label: "结果", value: titleOutcome(request) },
    { key: "previous", label: "原来的标题", value: request.previousTitle ?? NO_TITLE },
    { key: "new", label: "现在的标题", value: request.newTitle ?? NO_TITLE },
    { key: "time", label: "时间", value: fullTime(request.at) },
    { key: "model", label: "模型", value: `${chosen === "" ? "未知" : chosen}${effort}` },
    { key: "io", label: "输入 / 输出", value: `${tokens(usage.inputTokens)} / ${tokens(usage.outputTokens)}` },
    { key: "cache", label: "缓存读 / 写", value: `${tokens(usage.cacheReadTokens)} / ${tokens(usage.cacheWriteTokens)}` },
    { key: "elapsed", label: "耗时", value: formatDuration(usage.elapsedMs) },
  ];
  if (request.error !== null && request.error !== "") rows.push({ key: "error", label: "错误", value: request.error });
  return rows;
}

/** 「复制」那一段：几行 + 发出去的两段 + 模型回的原文。 */
export function titleText(request: DebugTitleRequest): string {
  return [
    overviewText(titleRows(request)),
    `【发给模型的说明】\n${request.instructions}`,
    `【发给模型的内容】\n${request.prompt}`,
    `【模型返回的原文】\n${request.response ?? "（没有返回）"}`,
  ].join("\n\n");
}

/** 原始数据：这一轮整份（存下的各行原样）。 */
export const rawText = (raw: DebugRound["raw"]): string => JSON.stringify(raw, null, 2);
