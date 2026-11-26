import { describe, expect, it } from "vitest";
import { EXTERNAL_IDLE_MS, clientLabel, externalRoundOpen, parseThreadSource, readOnlyText, sourceLabel } from "./externalThread";
import { parseStoredThread } from "./rounds";
import { modelLabel } from "./roundUsage";
import { stepDescription } from "./stepDescription";
import { MCP_ONLY_TOOL_NAMES, TOOL_NAMES_IN_CHINESE, toolDisplayName } from "./toolNames";
import { toolSummary } from "./toolSummary";
import { parseThreadList } from "./transport";

/**
 * 外部对话（外面的 AI 工具经 MCP 开的，MCP 第一步 1b）在协作栏里的几样：来源、只读那一句、「进行中」怎么认、被后台退回的那一次照样一行、
 * `start_turn` / `end_turn` 那几个工具的摘要句。
 */
const none = () => null;
const summary = (name: string, args: unknown) => toolSummary(name, args, none, none, none, none, () => 0, null);

describe("外部对话的来源", () => {
  it("认 source：对象才是外部对话；名字没报写「外部 AI 工具」", () => {
    expect(parseThreadSource({ clientName: "Claude Code", clientVersion: "2.1" })).toEqual({ clientName: "Claude Code", clientVersion: "2.1" });
    expect(parseThreadSource({ clientName: "  ", clientVersion: null })).toEqual({ clientName: null, clientVersion: null });
    expect(parseThreadSource(null)).toBeNull();
    expect(parseThreadSource("Claude Code")).toBeNull();
    const claude = { clientName: "Claude Code", clientVersion: null };
    expect(sourceLabel(claude)).toBe("来自 Claude Code");
    expect(clientLabel({ clientName: null, clientVersion: null })).toBe("外部 AI 工具");
    expect(readOnlyText(claude)).toBe("这条对话在 Claude Code 里进行，网页上只能查看。要在网页上聊，请新建对话。");
  });

  it("目录那一行、读回来的那一条都带上来源；老后端没有这一格是 undefined（当网页里的对话）", () => {
    const [external, web, old] = parseThreadList([
      { threadId: "work~A", focus: {}, updatedAt: "2026-11-26T10:00:00Z", roundCount: 1, firstMessage: "收一收", source: { clientName: "Codex", clientVersion: "0.9" } },
      { threadId: "work~B", focus: {}, updatedAt: "2026-11-26T10:00:00Z", roundCount: 1, firstMessage: "网页", source: null },
      { threadId: "work~C", focus: {}, updatedAt: "2026-11-26T10:00:00Z", roundCount: 1, firstMessage: "老" },
    ]);
    expect(external.source).toEqual({ clientName: "Codex", clientVersion: "0.9" });
    expect(web.source).toBeNull();
    expect(old.source).toBeUndefined();
    const stored = parseStoredThread({ rounds: [], source: { clientName: "Gemini CLI", clientVersion: null } });
    expect(stored.kind === "ok" && stored.external).toEqual({ clientName: "Gemini CLI", clientVersion: null });
    const plain = parseStoredThread({ rounds: [] });
    expect(plain.kind === "ok" && plain.external).toBeUndefined();
  });
});

describe("被后台退回的那一次", () => {
  const rounds = [
    {
      id: "r1",
      userMessage: "把第3章收一收",
      segments: [
        { kind: "tool", name: "read_chapter", args: { chapter_id: "c3" }, result: { found: true, chapter_id: "c3", paragraphs: [] }, callId: "c1" },
        { kind: "tool", name: "propose_text_change", args: { chapter_id: "c3" }, result: { error: "not_read", message: "第 5 段这一轮没读过，先读再改。" }, callId: "c2" },
        { kind: "tool", name: "propose_text_change", args: {}, result: { error: "invalid_arguments" }, callId: "c3" },
      ],
    },
  ];

  it("外部对话里留着，带后台退回的那一句；没有那一句的照旧不画", () => {
    const stored = parseStoredThread({ rounds, source: { clientName: "Claude Code", clientVersion: null } });
    if (stored.kind !== "ok") throw new Error(stored.kind);
    const tools = stored.rounds[0].tools;
    expect(tools.map((one) => [one.name, one.refused ?? null])).toEqual([
      ["read_chapter", null],
      ["propose_text_change", "第 5 段这一轮没读过，先读再改。"],
    ]);
  });

  it("网页里自己的对话照旧不画退回的那一次（模型漏填一格那种失败作者不用看）", () => {
    const stored = parseStoredThread({ rounds, source: null });
    if (stored.kind !== "ok") throw new Error(stored.kind);
    expect(stored.rounds[0].tools.map((one) => one.name)).toEqual(["read_chapter"]);
  });
});

describe("「进行中」", () => {
  const now = Date.parse("2026-11-26T10:30:00Z");
  const call = { kind: "tool" as const, tool: {} as never };
  it("最后那一段不是文字（还没收尾）、30 分钟内动过：进行中", () => {
    expect(externalRoundOpen({ segments: [call] }, "2026-11-26T10:20:00Z", now)).toBe(true);
    expect(externalRoundOpen({ segments: [] }, "2026-11-26T10:29:00Z", now)).toBe(true);
  });
  it("收了尾（末尾一段留的话）、30 分钟没动过、时间认不出：不算", () => {
    expect(externalRoundOpen({ segments: [call, { kind: "text", text: "改好了。" }] }, "2026-11-26T10:29:00Z", now)).toBe(false);
    expect(externalRoundOpen({ segments: [call] }, new Date(now - EXTERNAL_IDLE_MS - 1).toISOString(), now)).toBe(false);
    expect(externalRoundOpen({ segments: [call] }, null, now)).toBe(false);
    expect(externalRoundOpen({ segments: [call] }, "不是时间", now)).toBe(false);
  });
});

describe("外面那一路才有的工具", () => {
  it("摘要句说做了什么；回包（开场、写作要求）不摊开", () => {
    expect(summary("start_turn", { author_message: "收一收" })).toBe("开始这一轮，读了开场（模式、写作守则、待处理的提议）");
    expect(summary("end_turn", { turn: "t1", reply: "改好了" })).toBe("结束这一轮");
    expect(summary("start_writing", { turn: "t1", handoff_id: "h1", version: 1 })).toBe("拿到写作要求，开始照交接单写");
    expect(summary("submit_prose", { turn: "t1", handoff_id: "h1", prose: "……" })).toBe("交回写好的正文，记成一条提议");
    for (const name of Object.keys(MCP_ONLY_TOOL_NAMES)) {
      expect(stepDescription(name, JSON.stringify({ opening: "很长的一段开场", requirements: { system: "…" } }))).toBeNull();
    }
  });

  it("中文名另记一张表，不进网页那一路的工具合同那张；两张不重名", () => {
    expect(toolDisplayName("start_turn")).toBe("开始一轮");
    expect(toolDisplayName("submit_prose")).toBe("交回正文");
    for (const name of Object.keys(MCP_ONLY_TOOL_NAMES)) expect(name in TOOL_NAMES_IN_CHINESE).toBe(false);
    const names = [...Object.values(TOOL_NAMES_IN_CHINESE), ...Object.values(MCP_ONLY_TOOL_NAMES)];
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("外部对话那几轮抬头上的模型名", () => {
  it("后台记的 mcp:<客户端> 写成「来自 …」；没报名字写「外部 AI 工具」；网页那一路的名字原样", () => {
    const of = (name: string) => modelLabel({ profileName: null, model: null, reasoningEffort: null, sentEfforts: [], responded: [{ name, requests: 1 }] });
    expect(of("mcp:Claude Code")).toBe("来自 Claude Code");
    expect(of("mcp:unknown")).toBe("来自 外部 AI 工具");
    expect(of("deepseek-chat")).toBe("deepseek-chat");
  });
});
