/**
 * 设置「在 AI 工具里连接」那一页要照抄的东西（MCP 第一步 1b，单子第 4 条；设计 docs/ai-decide/design-mcp.md 第一节、原则 P2、第十三节第 5 条）：
 * 各家 AI 工具连进来的命令、权限配置，**照这台电脑的真实路径**拼（后台 `GET /settings/mcp` 给整条地址和设置所在的文件夹，书所在的文件夹看作品文件夹那一格）。
 *
 * 写法出处：`worker-out/mcp-design/research-clients.md`（各家官方文档 11-26 的原文，带链接）：
 * - **Claude Code**：`claude mcp add --transport http …`（默认只在当前文件夹生效）；工作区 `.claude/settings.json` 里 `permissions.deny` 的路径规则，
 *   **绝对路径要两个斜杠开头**（一个斜杠是相对设置文件的），沙箱 `filesystem.denyRead / denyWrite` 用普通绝对路径。
 * - **Codex**：`~/.codex/config.toml` 的 `[mcp_servers.navelstar]`，`http_headers` 带钥匙；`tool_timeout_sec` 放长到 600——采纳要作者在弹框里点，
 *   Codex 走老一代协议，作者想的那一会儿算进工具超时（默认 60 秒；MCP1A1 报告第四节）。权限档 `[permissions.<名字>.filesystem]` 里 `"<路径>" = "deny"`（读写都拒）。
 * - **Gemini CLI**：`gemini mcp add --transport http --header …`；拒绝规则只能放用户那一层 `~/.gemini/policies/*.toml`（项目那一层现在不生效，
 *   官方 issue #18186），文件工具按参数（`argsPattern`）、跑命令按命令行（`commandRegex`），都是 RE2 正则、匹配字面。
 * 服务名用 `navelstar`：不带下划线（Gemini 拿第一个下划线切服务名和工具名）。
 */

export const SERVER_NAME = "navelstar";

/** Codex 的工具超时：作者在弹框里点确认那一会儿要算进去（默认 60 秒，一分钟内没点这一次采纳就算失败）。 */
export const CODEX_TOOL_TIMEOUT_SEC = 600;

export type McpConnection = { url: string; key: string };

const header = (key: string) => `Authorization: Bearer ${key}`;

export function claudeCommand({ url, key }: McpConnection): string {
  return `claude mcp add --transport http ${SERVER_NAME} ${url} --header "${header(key)}"`;
}

export function geminiCommand({ url, key }: McpConnection): string {
  return `gemini mcp add --transport http --header "${header(key)}" ${SERVER_NAME} ${url}`;
}

/** TOML 的字面量字串（单引号，里面不转义）：Windows 路径的反斜杠照原样。里面本身有单引号的退回带转义的双引号写法。 */
const tomlString = (value: string): string => (value.includes("'") ? JSON.stringify(value) : `'${value}'`);

export function codexServerToml({ url, key }: McpConnection): string {
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `url = ${tomlString(url)}`,
    `http_headers = { "Authorization" = ${tomlString(`Bearer ${key}`)} }`,
    `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}`,
    "",
    `# 采纳每次都问（另有程序自己的确认框）`,
    `[mcp_servers.${SERVER_NAME}.tools.decide_proposals]`,
    `approval_mode = "prompt"`,
  ].join("\n");
}

/**
 * 要挡住的那几个文件夹：设置（连服务商 API Key）所在的那一个，加书所在的作品文件夹（不在前者里面才另列）。去掉末尾的斜杠、去重。
 */
export function guardedFolders(dataDir: string, worksRoot: string | null): string[] {
  const clean = (path: string) => path.replace(/[\\/]+$/, "") || path;
  const folders = [clean(dataDir)];
  if (worksRoot !== null && worksRoot.trim() !== "") {
    const works = clean(worksRoot);
    const inside = works === folders[0] || works.startsWith(`${folders[0]}/`) || works.startsWith(`${folders[0]}\\`);
    if (!inside) folders.push(works);
  }
  return folders;
}

/** Claude Code 权限规则里的绝对路径：两个斜杠开头、一律正斜杠（`//Volumes/…`；Windows 的 `C:\…` 写成 `//C:/…`，这一种没在 Windows 上核过）。 */
export function claudeRulePath(folder: string): string {
  const forward = folder.replace(/\\/g, "/");
  return `//${forward.replace(/^\/+/, "")}`;
}

export function claudeSettingsJson(folders: readonly string[]): string {
  const settings = {
    permissions: {
      deny: folders.flatMap((folder) => [`Read(${claudeRulePath(folder)}/**)`, `Edit(${claudeRulePath(folder)}/**)`]),
    },
    sandbox: {
      enabled: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyRead: [...folders], denyWrite: [...folders] },
    },
  };
  return JSON.stringify(settings, null, 2);
}

export function codexPermissionsToml(folders: readonly string[]): string {
  return [
    `default_permissions = "${SERVER_NAME}"`,
    "",
    `[permissions.${SERVER_NAME}]`,
    `extends = ":workspace"`,
    "",
    `[permissions.${SERVER_NAME}.filesystem]`,
    ...folders.map((folder) => `${tomlString(folder)} = "deny"`),
  ].join("\n");
}

/** RE2 里有特殊意思的字符都转义（路径里的 `.`、`(`、`+`…），匹配的就是这一串字面。 */
export function regexLiteral(text: string): string {
  return text.replace(/[\\^$.|?*+()[\]{}]/g, (one) => `\\${one}`);
}

/** Gemini CLI 读写文件那几个工具的名字（`research-clients.md`：`read_many_files` 那一个文档里没核到名字，列着不碍事）。 */
export const GEMINI_FILE_TOOLS = ["read_file", "write_file", "replace", "list_directory", "glob", "grep_search", "read_many_files"] as const;

/**
 * Gemini CLI 每次调都要问作者的那两个工具（设计第 6 节，作者 11-26 定 B）：采纳、照交接单开写。Gemini CLI 不弹 NavelStar 的确认框（不支持后台弹框），
 * 这两下真人看得见的只有它自己那个「是否允许调用这个工具」；规则写死 `ask_user`，作者点过「总是允许」的那种默认放行盖不过它
 * （`research-clients.md` Gemini 那一节：`mcpName` + `toolName` + `decision = "ask_user"`）。MCP 第一步 1b 漏了，1c 补上。
 */
export const GEMINI_ALWAYS_ASK = ["decide_proposals", "start_writing"] as const;

export function geminiPolicyToml(folders: readonly string[]): string {
  const pattern = folders.map(regexLiteral).join("|");
  const ask = GEMINI_ALWAYS_ASK.flatMap((tool) => ["", "[[rule]]", `mcpName = "${SERVER_NAME}"`, `toolName = "${tool}"`, `decision = "ask_user"`, `priority = 900`]);
  return [
    "[[rule]]",
    `toolName = [${GEMINI_FILE_TOOLS.map((one) => `"${one}"`).join(", ")}]`,
    `argsPattern = ${tomlString(pattern)}`,
    `decision = "deny"`,
    `priority = 900`,
    `denyMessage = "请用 ${SERVER_NAME} 的工具读写这本书，不要直接打开书和设置所在的文件夹。"`,
    "",
    "[[rule]]",
    `toolName = "run_shell_command"`,
    `commandRegex = ${tomlString(`.*(${pattern})`)}`,
    `decision = "deny"`,
    `priority = 900`,
    ...ask,
  ].join("\n");
}
