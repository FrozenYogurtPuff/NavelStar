import type { Round } from "./rounds";

/**
 * 外部对话（外面的 AI 工具经 MCP 开的那几条：Claude Code / Codex / Gemini CLI）在协作栏里的几样（MCP 第一步 1b，单子第 3 条；设计 docs/ai-decide/design-mcp.md 4.3）。
 *
 * 后台 `GET /agent/threads` 每一行、`GET /agent/threads/{id}` 带 `source`（`thread_source` 那一行：客户端自报的名字和版本，只拿来显示）：有这一格的就是
 * 外部对话。它的前后文在外面的工具里，网页这边接不上，所以**网页上只能看**（作者 11-26 定第 9 条）；里面的交接单例外，网页上能改、能批准（设计第五节）。
 */

export type ThreadSource = { clientName: string | null; clientVersion: string | null };

/** 认 `source` 那一格：对象才算外部对话；`null`、缺了、形状不对都当网页里的对话。 */
export function parseThreadSource(value: unknown): ThreadSource | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { clientName, clientVersion } = value as { clientName?: unknown; clientVersion?: unknown };
  return {
    clientName: typeof clientName === "string" && clientName.trim() !== "" ? clientName.trim() : null,
    clientVersion: typeof clientVersion === "string" && clientVersion.trim() !== "" ? clientVersion.trim() : null,
  };
}

/** 外面那个工具叫什么（「Claude Code」）；没报名字写「外部 AI 工具」。 */
export function clientLabel(source: ThreadSource): string {
  return source.clientName ?? "外部 AI 工具";
}

/** 目录那一行、对话抬头的来源标签。 */
export function sourceLabel(source: ThreadSource): string {
  return `来自 ${clientLabel(source)}`;
}

/** 输入框那一格换成的这一句（作者 11-26 定第 9 条：只读）。 */
export function readOnlyText(source: ThreadSource): string {
  return `这条对话在 ${clientLabel(source)} 里进行，网页上只能查看。要在网页上聊，请新建对话。`;
}

/** 外面那一路一轮多久没调用后台自己收尾（`backend/mcp_server.py` 的 `IDLE_SECONDS`）。 */
export const EXTERNAL_IDLE_MS = 30 * 60 * 1000;

/**
 * 外部对话最后那一轮是不是还开着（「进行中」）。库里不单记这一格：一轮收尾时（`end_turn`、30 分钟没调用）后台把它最后那一份模型消息补上一段文字
 * （留的话，没留是「（外面的工具没留话）」），还开着的那一轮最后是一次调用、或者什么都还没有。所以认的是**末尾那一段不是文字**。
 * 另加一道：对话 30 分钟没动过就不算（后台中途重启过，那一轮在库里永远停在没收尾的样子）。
 */
export function externalRoundOpen(round: Pick<Round, "segments">, updatedAt: string | null, now: number = Date.now()): boolean {
  const last = round.segments[round.segments.length - 1];
  if (last !== undefined && last.kind === "text") return false;
  if (updatedAt === null) return false;
  const at = Date.parse(updatedAt);
  return Number.isFinite(at) && now - at < EXTERNAL_IDLE_MS;
}
