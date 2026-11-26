import { describe, expect, it } from "vitest";
import {
  claudeCommand,
  claudeRulePath,
  claudeSettingsJson,
  codexPermissionsToml,
  codexServerToml,
  geminiCommand,
  geminiPolicyToml,
  guardedFolders,
  regexLiteral,
} from "./mcpConnect";

/** 设置「在 AI 工具里连接」那一页照抄的命令和配置（`mcpConnect.ts`）：照真实路径拼，写法照各家官方文档（`worker-out/mcp-design/research-clients.md`）。 */
const conn = { url: "http://127.0.0.1:8000/mcp", key: "k3y-abc" };
const DATA = "/Volumes/YumePower/Projects/NavelStarReload/data";

describe("在 AI 工具里连接：各家的命令", () => {
  it("Claude Code、Gemini CLI 各一条命令，地址和钥匙填好", () => {
    expect(claudeCommand(conn)).toBe('claude mcp add --transport http navelstar http://127.0.0.1:8000/mcp --header "Authorization: Bearer k3y-abc"');
    expect(geminiCommand(conn)).toBe('gemini mcp add --transport http --header "Authorization: Bearer k3y-abc" navelstar http://127.0.0.1:8000/mcp');
  });

  it("Codex 那一段：工具超时放到 600 秒（作者在弹框里点的那一会儿算进超时），采纳每次都问", () => {
    expect(codexServerToml(conn)).toBe(
      [
        "[mcp_servers.navelstar]",
        "url = 'http://127.0.0.1:8000/mcp'",
        `http_headers = { "Authorization" = 'Bearer k3y-abc' }`,
        "tool_timeout_sec = 600",
        "",
        "# 采纳每次都问（另有程序自己的确认框）",
        "[mcp_servers.navelstar.tools.decide_proposals]",
        'approval_mode = "prompt"',
      ].join("\n"),
    );
  });
});

describe("在 AI 工具里连接：不许读写书和设置的权限配置", () => {
  it("要挡的文件夹：设置所在的那一个；作品文件夹不在它里面才另列", () => {
    expect(guardedFolders(DATA, DATA)).toEqual([DATA]);
    expect(guardedFolders(`${DATA}/`, `${DATA}/books`)).toEqual([DATA]);
    expect(guardedFolders(DATA, "/Users/me/写作")).toEqual([DATA, "/Users/me/写作"]);
    expect(guardedFolders(DATA, null)).toEqual([DATA]);
  });

  it("Claude Code：权限规则的绝对路径两个斜杠开头，沙箱里是普通绝对路径，命令不许跑到沙箱外面", () => {
    expect(claudeRulePath(DATA)).toBe("//Volumes/YumePower/Projects/NavelStarReload/data");
    expect(claudeRulePath("C:\\NavelStar\\data")).toBe("//C:/NavelStar/data");
    expect(JSON.parse(claudeSettingsJson([DATA, "/Users/me/写作"]))).toEqual({
      permissions: {
        deny: [
          "Read(//Volumes/YumePower/Projects/NavelStarReload/data/**)",
          "Edit(//Volumes/YumePower/Projects/NavelStarReload/data/**)",
          "Read(//Users/me/写作/**)",
          "Edit(//Users/me/写作/**)",
        ],
      },
      sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyRead: [DATA, "/Users/me/写作"], denyWrite: [DATA, "/Users/me/写作"] } },
    });
  });

  it("Codex：一个权限档，每个文件夹读写都拒；Windows 路径的反斜杠用单引号字串照原样", () => {
    expect(codexPermissionsToml([DATA])).toBe(
      ['default_permissions = "navelstar"', "", "[permissions.navelstar]", 'extends = ":workspace"', "", "[permissions.navelstar.filesystem]", `'${DATA}' = "deny"`].join("\n"),
    );
    expect(codexPermissionsToml(["C:\\NavelStar\\data"])).toContain(`'C:\\NavelStar\\data' = "deny"`);
  });

  it("Gemini CLI：读写文件那几个工具按参数、跑命令按命令行，路径里的特殊字符转义成字面", () => {
    expect(regexLiteral("/a/b.navelstar (1)")).toBe("/a/b\\.navelstar \\(1\\)");
    const policy = geminiPolicyToml([DATA, "/Users/me/写作"]);
    expect(policy).toContain(`argsPattern = '/Volumes/YumePower/Projects/NavelStarReload/data|/Users/me/写作'`);
    expect(policy).toContain(`commandRegex = '.*(/Volumes/YumePower/Projects/NavelStarReload/data|/Users/me/写作)'`);
    expect(policy).toContain('toolName = "run_shell_command"');
    expect(policy.match(/decision = "deny"/g)).toHaveLength(2);
  });

  it("Gemini CLI：采纳、照交接单开写每次都问（它不弹 NavelStar 的确认框，这两下只剩它自己的许可框）", () => {
    const rules = geminiPolicyToml([DATA]).split("[[rule]]").slice(1);
    const asks = rules.filter((rule) => rule.includes('decision = "ask_user"'));
    expect(asks.map((rule) => rule.match(/toolName = "([^"]+)"/)?.[1])).toEqual(["decide_proposals", "start_writing"]);
    for (const rule of asks) expect(rule).toContain('mcpName = "navelstar"');
  });
});
