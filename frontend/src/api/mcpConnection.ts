import type { components } from "./schema";
import { request, type Fetched } from "./writes";

/**
 * 外面的 AI 工具经 MCP 连进来要的那几样（MCP 第一步 1b，设置「在 AI 工具里连接」那一页；后台 `GET /settings/mcp`、`POST /settings/mcp/key`，1a-1 加、1b 补了
 * `url` / `dataDir`）：连接钥匙、入口路径、整条地址（后台照自己的监听地址拼：开发版页面在 5174、MCP 要直连 8000）、设置（连服务商 API Key）所在的文件夹。
 * 这两条都要页面钥匙（会交出连接钥匙），页面带着 cookie，照常读得到。
 */
export type McpConnectionInfo = Readonly<components["schemas"]["McpConnectionResponse"]>;

export function isConnection(value: unknown): value is McpConnectionInfo {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { key, path, url, dataDir, confirmElicit } = value as Record<string, unknown>;
  return (
    typeof key === "string" &&
    typeof path === "string" &&
    (url === undefined || url === null || typeof url === "string") &&
    (dataDir === undefined || dataDir === null || typeof dataDir === "string") &&
    (confirmElicit === undefined || typeof confirmElicit === "boolean")
  );
}

function shaped(answered: Awaited<ReturnType<typeof request>>): Fetched<McpConnectionInfo> {
  if (!answered.ok) return answered;
  if (!isConnection(answered.payload)) return { ok: false, failure: { kind: "invalid_response", detail: "连接钥匙的响应形状不对。" } };
  return { ok: true, value: answered.payload };
}

export async function fetchMcpConnection(): Promise<Fetched<McpConnectionInfo>> {
  return shaped(await request("/settings/mcp", "GET"));
}

/** 换一把新钥匙：旧的当场作废，已经连着的 AI 工具下一次调用就连不上。 */
export async function rotateMcpKey(): Promise<Fetched<McpConnectionInfo>> {
  return shaped(await request("/settings/mcp/key", "POST"));
}

/** 切换「采纳和批准交接单前要求外部 AI 工具弹框确认」开关；实时生效，无需重启或重连 MCP。 */
export async function setMcpConfirmElicit(enabled: boolean): Promise<Fetched<McpConnectionInfo>> {
  return shaped(await request("/settings/mcp/confirm", "PUT", { confirmElicit: enabled }));
}

/** 整条地址：后台给了就用它；老后端没给，照页面开着的那个地址拼（便携版同一个端口，开发版这一支会拼成 5174——老后端才会走到）。 */
export function connectionUrl(info: McpConnectionInfo, origin: string = window.location.origin): string {
  return info.url ?? `${origin}${info.path}`;
}
