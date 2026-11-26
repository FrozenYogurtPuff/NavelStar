import { parseRoundMode, type RoundMode } from "../api/aiMode";
import type { components } from "../api/schema";
import { EFFORT_LABELS } from "../settings/panel";

/**
 * 每一轮用了多少、用的哪个模型（作者 2026-10-15：「在 ai 对话每一轮的回复气泡中，右上侧标注使用的模型。气泡最下侧显示使用的↑ ↓ token 数量、
 * 缓存、耗时、TPS等信息。」）。数是后端记的（`collab.round_usage` / `round_model`），这里只认格子、定写法。
 *
 * **不知道就是 `null`，不画那一格，不写 0**：服务商 / 中转没回的格子后端就记成 `null`（`agent.round_usage`）。这一单之前的老轮次后端读的时候
 * 从存档推（作者 10-16，`collab._archived_usage_view` / `_archived_model_view`）：token 和回包里说的模型名有，耗时、首字、TPS 是 `null`（存档里没有
 * 首字、起点），那几格不画；存档里也推不出来的两样都是 `null`，整行不画、模型那一格不画。
 */

/** 这一轮用了多少（`AgentRoundUsage`）。`tps` 后端算好：输出 token ÷ 出字那一段（首字到结束），不是 ÷ 总耗时。`elapsedMs` 只有从存档推的老轮次是 `null`。 */
export type RoundUsage = {
  readonly requests: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly elapsedMs: number | null;
  readonly firstTokenMs: number | null;
  readonly tps: number | null;
};

/** 这一轮选的哪个模型、真用的哪个（`AgentRoundModel`）。`responded` 按用了几次排；`sentEfforts` 每一次请求真发出去的那一档，不发是 `null`。 */
export type RoundModelInfo = {
  /** 作者选的那个档案叫什么（后端 `round_model.profile_name`；老轮次推不出来是 `null`）。换模型那一行比「档案 · 模型」用（模型名一样、档案换了也看得出）。 */
  readonly profileName: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly sentEfforts: readonly (string | null)[];
  readonly responded: readonly { readonly name: string; readonly requests: number }[];
};

/**
 * 这一轮交出去写正文那几次用了多少（正文模型第 1 步，be 单子「接口形状」：一轮的回包、`…/runs/{runId}/meta` 都带 `writer`；作者 10-26 起长段新正文一律
 * 走交接）。几次交接加总；四样 token 的 `null` = 不知道，同 `usage` 的口径。`usesChatModel` = 没选正文模型，交给的是这一轮的对话模型（作者 10-26 改）。
 * 这一轮没交出去写过是 `null`——**那时气泡底下一个字都不变**。
 *
 * `usage` 那一份照旧只算对话模型自己的（be 单子第 4 条：TPS 混两个模型没意义），所以底下分两份写，不加在一起。
 *
 * **生成的类型**（`schema.ts` 的 `AgentRoundWriter`，be 6551b39）：~~这一侧照单子手写的那一份~~后端落地后换成它。耗时那一格后端一定给（不像 `usage` 那样有从存档推的老轮次）。
 */
export type RoundWriter = Readonly<components["schemas"]["AgentRoundWriter"]>;

/**
 * 本次会话里刚回完的那一轮按 runId 要回来的那一份（`GET /agent/threads/{threadId}/runs/{runId}/meta`）。`mode`：这一轮当时是哪一档（三个模式，作者 10-26；
 * 老后端没有这一格，是 `null`）。
 */
export type RoundMeta = {
  readonly usage: RoundUsage | null;
  readonly model: RoundModelInfo | null;
  readonly writer: RoundWriter | null;
  readonly mode: RoundMode | null;
};

/**
 * 一轮进行中，后端在事件流里插的那一份（作者 10-16：「加载的时候，「↑ 1.1M · ↓ 1.1k · 缓存 读 1.1M · 1 min 45 s · 25 tok/s」能不能一直更新呢」；
 * `agent.LIVE_USAGE_EVENT`，AG-UI 的 CUSTOM 事件，落进这一轮 assistant 消息里是一块 `data`）。开跑一份、每一步结束一份（真数）、出字时最多一秒
 * 一份。`elapsedMs` 是后端发这一份那一刻的耗时，画的时候按收到之后又过了多久往前走（`liveUsageAt`）；`outputEstimated` = ↓ 里有这一步还没结束、
 * 按收到的字估的那一截（`agent.ESTIMATE_TOKENS_PER_CHAR`），↓ 和 TPS 前面写「约」。不写库，一轮结束照旧以按 runId 要回来的那一份为准。
 */
export const LIVE_USAGE_EVENT = "navelstar.round_live";

export type RoundLive = {
  /** 第几份（同一轮里一份比一份大）：画的那一层按它认「新来了一份」、重新起算往前走的那一截。 */
  readonly seq: number;
  readonly usage: RoundUsage & { readonly elapsedMs: number; readonly outputEstimated: boolean };
  readonly model: RoundModelInfo | null;
  /** 交出去写正文那一份（见 `LiveWriter`）。没在写、这一轮也没写过是 `null`；缺这一格（老后端）同 `null`。 */
  readonly writer: LiveWriter | null;
};

/**
 * 进行中那一行里交出去写正文那一份（be 单子「接口形状」：`LIVE_USAGE_EVENT` 的 snapshot 加 `writer`）。**手写**：这一份走事件流（AG-UI 的 CUSTOM 事件），不在 OpenAPI 里，
 * 没有生成的类型可换。`writing` = 这一刻正文那边在出字；`chars` 是这一次
 * 已经收到的字；`outputTokens` 服务商给了就是真数，没给按字估（`outputEstimated`）。**和对话模型那一份分开画**，不并进 ↑ ↓（单子第 3 条）。
 */
export type LiveWriter = {
  readonly profileName: string | null;
  readonly model: string | null;
  readonly usesChatModel: boolean;
  readonly writing: boolean;
  readonly chars: number;
  readonly outputTokens: number | null;
  readonly outputEstimated: boolean;
};

const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * 服务端那一份 `usage`。形状不对（缺了 `requests`、不是对象）当没有：整行不画，不画一行编出来的数。耗时不知道（从存档推的老轮次）照收、那一格不画；
 * 耗时、四样 token 一样都不知道就没有可画的，也当没有。
 */
export function parseRoundUsage(value: unknown): RoundUsage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const requests = count(record.requests);
  if (requests === null) return null;
  const usage: RoundUsage = {
    requests,
    inputTokens: count(record.inputTokens),
    outputTokens: count(record.outputTokens),
    cacheReadTokens: count(record.cacheReadTokens),
    cacheWriteTokens: count(record.cacheWriteTokens),
    elapsedMs: count(record.elapsedMs),
    firstTokenMs: count(record.firstTokenMs),
    tps: count(record.tps),
  };
  const known = [usage.elapsedMs, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens];
  return known.every((one) => one === null) ? null : usage;
}

/** 服务端那一份 `model`。形状不对当没有：模型那一格不画。 */
export function parseRoundModel(value: unknown): RoundModelInfo | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const text = (one: unknown): string | null => (typeof one === "string" && one !== "" ? one : null);
  const responded = Array.isArray(record.responded)
    ? record.responded.flatMap((one) => {
        const entry = one as { name?: unknown; requests?: unknown };
        const name = text(entry?.name);
        return name === null ? [] : [{ name, requests: count(entry.requests) ?? 1 }];
      })
    : [];
  return {
    profileName: text(record.profileName),
    model: text(record.model),
    reasoningEffort: text(record.reasoningEffort),
    sentEfforts: Array.isArray(record.sentEfforts) ? record.sentEfforts.map((one) => text(one)) : [],
    responded,
  };
}

const name = (one: unknown): string | null => (typeof one === "string" && one !== "" ? one : null);

/**
 * 服务端那一份 `writer`（一轮的、meta 的）。`null`、形状不对（缺了 `calls` / 耗时、`usesChatModel` 不是布尔）都当没有：底下照没交接那样画，不编一份。
 * 缺 `usesChatModel` 也当没有：猜成 `false` 就是替后端说「交给了选的那个正文模型」，而它可能是对话模型写的（作者 10-15：「看似生效实则还在用之前模型」）。
 */
export function parseRoundWriter(value: unknown): RoundWriter | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const calls = count(record.calls);
  const elapsedMs = count(record.elapsedMs);
  if (calls === null || elapsedMs === null || typeof record.usesChatModel !== "boolean") return null;
  return {
    profileName: name(record.profileName),
    model: name(record.model),
    reasoningEffort: name(record.reasoningEffort),
    usesChatModel: record.usesChatModel,
    calls,
    inputTokens: count(record.inputTokens),
    outputTokens: count(record.outputTokens),
    cacheReadTokens: count(record.cacheReadTokens),
    cacheWriteTokens: count(record.cacheWriteTokens),
    elapsedMs,
  };
}

/** 进行中那一份里的 `writer`（`LiveWriter`）。形状不对（`writing` / `usesChatModel` 不是布尔、`chars` 不是数）当没有：那一行不画，不编数。 */
export function parseLiveWriter(value: unknown): LiveWriter | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const chars = count(record.chars);
  if (chars === null || typeof record.writing !== "boolean" || typeof record.usesChatModel !== "boolean") return null;
  return {
    profileName: name(record.profileName),
    model: name(record.model),
    usesChatModel: record.usesChatModel,
    writing: record.writing,
    chars,
    outputTokens: count(record.outputTokens),
    outputEstimated: record.outputEstimated === true,
  };
}

/** 回包那一份（按 runId 要的）。`writer` 缺这一格（老后端）当 `null`。 */
export function parseRoundMeta(value: unknown): RoundMeta | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  return {
    usage: parseRoundUsage(record.usage),
    model: parseRoundModel(record.model),
    writer: parseRoundWriter(record.writer),
    mode: parseRoundMode(record.mode),
  };
}

/** 进行中那一份（`RoundLive`）。形状不对（缺了第几份、耗时）当没有：那一行不画，不编数。 */
export function parseRoundLive(value: unknown): RoundLive | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const seq = count(record.seq);
  const usage = typeof record.usage === "object" && record.usage !== null ? (record.usage as Record<string, unknown>) : null;
  const elapsedMs = usage === null ? null : count(usage.elapsedMs);
  if (seq === null || usage === null || elapsedMs === null) return null;
  return {
    seq,
    usage: {
      requests: count(usage.requests) ?? 0,
      inputTokens: count(usage.inputTokens),
      outputTokens: count(usage.outputTokens),
      cacheReadTokens: count(usage.cacheReadTokens),
      cacheWriteTokens: count(usage.cacheWriteTokens),
      elapsedMs,
      firstTokenMs: count(usage.firstTokenMs),
      tps: null,
      outputEstimated: usage.outputEstimated === true,
    },
    model: parseRoundModel(record.model),
    writer: parseLiveWriter(record.writer),
  };
}

/**
 * 进行中那一行这一刻的数：耗时 = 后端发那一份时的耗时 + 收到之后又过了多久（`sinceMs`，停掉 / 出错之后画的那一层不再往前走）；TPS 和结束后那一格
 * 一个口径——输出 ÷ 出字那一段（首字到这一刻），不是 ÷ 总耗时；还没出字、输出不知道是 `null`。
 */
export function liveUsageAt(live: RoundLive["usage"], sinceMs: number): RoundUsage {
  const elapsedMs = live.elapsedMs + Math.max(0, sinceMs);
  const speaking = live.firstTokenMs === null ? null : elapsedMs - live.firstTokenMs;
  const tps =
    live.outputTokens !== null && speaking !== null && speaking > 0 ? Math.round((live.outputTokens / (speaking / 1000)) * 10) / 10 : null;
  return { ...live, elapsedMs, tps };
}

/** token 数：不到一千写整数（`856`），往上一位小数加 k / M（`12.3k`、`1.2M`）。 */
export function formatTokens(value: number): string {
  if (value < 1000) return String(Math.round(value));
  if (value < 999_950) return `${(value / 1000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

/** 时长：不到 10 秒一位小数（`4.2 s`），往上整秒（`38 s`），一分钟以上分秒（`2 min 5 s`）。 */
export function formatDuration(ms: number): string {
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** 每秒出几个 token：不到 10 一位小数（`7.5 tok/s`），往上整数（`38 tok/s`）。 */
export function formatTps(value: number): string {
  return `${value < 9.95 ? value.toFixed(1) : String(Math.round(value))} tok/s`;
}

/** 底下那一行的一格。`title` 是指上去才看得见的那一句（全数、首字）。`calls` / `chars` 只在正文那一行有（`writerCells` / `liveWriterCells`）。 */
export type UsageCell = {
  readonly key: "input" | "output" | "cache" | "elapsed" | "tps" | "calls" | "chars";
  readonly text: string;
  readonly title: string;
};

/**
 * 底下那一行：↑ 输入 · ↓ 输出 · 缓存（读 / 写）· 耗时 · TPS。不知道的格子不画（耗时也是：从存档推的老轮次没有）；缓存读写都不知道就整格不画。
 * `estimated`：↓ 里有按字估的那一截（进行中那一行，`RoundLive`），↓ 和 TPS 前面写「约」。
 */
export function usageCells(usage: RoundUsage, { estimated = false }: { readonly estimated?: boolean } = {}): UsageCell[] {
  const about = estimated ? "约 " : "";
  const cells: UsageCell[] = [];
  if (usage.inputTokens !== null) {
    cells.push({ key: "input", text: `↑ ${formatTokens(usage.inputTokens)}`, title: `输入 ${usage.inputTokens} token` });
  }
  if (usage.outputTokens !== null) {
    cells.push({
      key: "output",
      text: `↓ ${about}${formatTokens(usage.outputTokens)}`,
      title: estimated ? `输出约 ${usage.outputTokens} token（这一步还没结束，按收到的字估的）` : `输出 ${usage.outputTokens} token`,
    });
  }
  const cache = cacheCell(usage.cacheReadTokens, usage.cacheWriteTokens);
  if (cache !== null) cells.push(cache);
  if (usage.elapsedMs !== null) {
    cells.push({
      key: "elapsed",
      text: formatDuration(usage.elapsedMs),
      title:
        usage.firstTokenMs === null
          ? `这一轮从发出到结束 ${formatDuration(usage.elapsedMs)}`
          : `这一轮从发出到结束 ${formatDuration(usage.elapsedMs)}，首字 ${formatDuration(usage.firstTokenMs)}`,
    });
  }
  if (usage.tps !== null) {
    cells.push({
      key: "tps",
      text: `${about}${formatTps(usage.tps)}`,
      title: estimated ? "输出 token（约）÷ 从首字到现在的时间" : "输出 token ÷ 从首字到结束的时间",
    });
  }
  return cells;
}

/**
 * 分两份写时每一行打头那几个字（作者 10-26，单子第 4 条：「要一眼看得出用了两个模型」）：对话那一行「对话」，正文那一行「正文 · 模型名」；没选正文模型、交给的是
 * 这一轮的对话模型，写「正文（用对话模型）」——同一个模型用了两回，也照样分两份（作者 10-26 改）。模型名回包里没有就退到档案名，都没有只写「正文」。
 */
export const CHAT_SHARE_LABEL = "对话";

export function writerLabel(writer: Pick<RoundWriter, "model" | "profileName" | "usesChatModel">): string {
  if (writer.usesChatModel) return "正文（用对话模型）";
  const named = writer.model ?? writer.profileName;
  return named === null ? "正文" : `正文 · ${named}`;
}

/** 指上去那一句：哪一档的哪个模型写的正文。 */
export function writerTitle(writer: Pick<RoundWriter, "model" | "profileName" | "usesChatModel">): string {
  const which = [writer.profileName, writer.model].filter((one): one is string => one !== null).join(" · ");
  const who = writer.usesChatModel ? "没选正文模型，正文交给这一轮的对话模型写" : "正文交给正文模型写";
  return which === "" ? who : `${who}（${which}）`;
}

/** 缓存那一格，对话那一行和正文那一行同一种写法（读 / 写，不知道的不写；两样都不知道整格不画）。 */
function cacheCell(read: number | null, write: number | null): UsageCell | null {
  const parts = [read === null ? null : `读 ${formatTokens(read)}`, write === null ? null : `写 ${formatTokens(write)}`].filter(
    (one): one is string => one !== null,
  );
  if (parts.length === 0) return null;
  const titles = [read === null ? null : `缓存读到 ${read} token`, write === null ? null : `缓存新写 ${write} token`].filter(
    (one): one is string => one !== null,
  );
  return { key: "cache", text: `缓存 ${parts.join(" / ")}`, title: titles.join("，") };
}

/**
 * 正文那一行（跑完、要回来 / 库里读回来的那一份 `RoundWriter`）：↑ · ↓ · 缓存 · 耗时，交了不止一次再写「交了 N 次」。没有 TPS：后端没给正文那一边的首字。
 * 不知道的 token 格子不画，同 `usageCells`；耗时后端一定给。
 */
export function writerCells(writer: RoundWriter): UsageCell[] {
  const cells: UsageCell[] = [];
  if (writer.inputTokens !== null) cells.push({ key: "input", text: `↑ ${formatTokens(writer.inputTokens)}`, title: `正文那边输入 ${writer.inputTokens} token` });
  if (writer.outputTokens !== null) cells.push({ key: "output", text: `↓ ${formatTokens(writer.outputTokens)}`, title: `正文那边输出 ${writer.outputTokens} token` });
  const cache = cacheCell(writer.cacheReadTokens, writer.cacheWriteTokens);
  if (cache !== null) cells.push(cache);
  cells.push({ key: "elapsed", text: formatDuration(writer.elapsedMs), title: `交出去写正文${writer.calls > 1 ? "那几次一共" : ""}用了 ${formatDuration(writer.elapsedMs)}` });
  if (writer.calls > 1) cells.push({ key: "calls", text: `交了 ${writer.calls} 次`, title: `这一轮交出去写了 ${writer.calls} 次，上面是加在一起的数` });
  return cells;
}

/**
 * 进行中那一行里正文那一份（`LiveWriter`）：在写是「在写 · 已写 N 字 · ↓ 约 …」，写完了是「写完 · N 字 · ↓ …」。↓ 里有按字估的那一截写「约」，同对话那一行。
 */
export function liveWriterCells(writer: LiveWriter): UsageCell[] {
  const cells: UsageCell[] = [
    writer.writing
      ? { key: "chars", text: `在写 · 已写 ${writer.chars} 字`, title: `正文那边这一次已经写回来 ${writer.chars} 字` }
      : { key: "chars", text: `写完 · ${writer.chars} 字`, title: `正文那边这一次写回来 ${writer.chars} 字` },
  ];
  if (writer.outputTokens !== null) {
    const about = writer.outputEstimated ? "约 " : "";
    cells.push({
      key: "output",
      text: `↓ ${about}${formatTokens(writer.outputTokens)}`,
      title: writer.outputEstimated ? `正文那边输出约 ${writer.outputTokens} token（还没写完，按收到的字估的）` : `正文那边输出 ${writer.outputTokens} token`,
    });
  }
  return cells;
}

const effortWord = (effort: string | null): string =>
  effort === null ? "不发" : (EFFORT_LABELS as Record<string, string>)[effort] ?? effort;

/**
 * 模型那一格（抬头「第 N 轮 · 时间」那一行右边，作者 10-16；~~气泡右上角~~）：用的模型名。回包里说的和选的不一样时两个都写（「选的 X · 实际 Y」）；一轮里用到不止一个按用了几次排（「Y、Z」）。思考深度
 * **真发出去的和选的不一样**（服务商只认到 high、被退了档；或者整格没发）也写出来（「选 xhigh · 实发 high」）——model-switch 那一单查出来
 * 退档全进程记着，以后都发低一档，界面上原来一直看不出来。回包没说模型名（桩、老服务商）就写选的那一个。什么都没有回 `null`，不画。
 */
/**
 * 外面那一路的那几轮（外部对话，MCP 第一步 1b）：后台记的模型名是 `mcp:<客户端>`（`backend/mcp_record.py` 的 `MODEL_NAME_PREFIX`），那是后台自己认的记法，
 * 抬头写「来自 Claude Code」。别的名字原样。
 */
export function shownModelName(name: string): string {
  if (!name.startsWith(EXTERNAL_MODEL_PREFIX)) return name;
  const client = name.slice(EXTERNAL_MODEL_PREFIX.length).trim();
  return `来自 ${client === "" || client === "unknown" ? "外部 AI 工具" : client}`;
}
const EXTERNAL_MODEL_PREFIX = "mcp:";

export function modelLabel(model: RoundModelInfo): string | null {
  const served = model.responded.map((one) => shownModelName(one.name));
  const parts: string[] = [];
  if (served.length === 0) {
    if (model.model !== null) parts.push(shownModelName(model.model));
  } else if (model.model === null || (served.length === 1 && served[0] === shownModelName(model.model))) {
    parts.push(served.join("、"));
  } else {
    parts.push(`选的 ${model.model} · 实际 ${served.join("、")}`);
  }
  const sent = [...new Set(model.sentEfforts)];
  if (model.reasoningEffort !== null && sent.some((one) => one !== model.reasoningEffort)) {
    parts.push(`选 ${effortWord(model.reasoningEffort)} · 实发 ${sent.map(effortWord).join("、")}`);
  }
  return parts.length === 0 ? null : parts.join(" · ");
}
