import { describe, expect, it } from "vitest";
import { debugFixture } from "./debugFixtures.testkit";
import {
  contextText,
  historyText,
  NO_THINKING_NOTE,
  overviewRows,
  pickRound,
  pickThread,
  recordedNote,
  rowMarks,
  sizeLine,
  systemPromptText,
  thisRoundText,
  threadOption,
  toolsText,
} from "./format";
import { rawFileName } from "./DebugSections";

describe("调试页的写法（format.ts）", () => {
  it("字数行：千分位、「约 N token」", () => {
    expect(sizeLine({ chars: 1497, tokens: 1225 })).toBe("1,497 字 · 约 1,225 token");
  });

  it("列表栏的小签：停了、出错、已压进摘要、记录之前（没发出 / 没记下）、已删除，按这个先后；什么都不是就没有", () => {
    expect(rowMarks({ ended: "stopped", compressed: true, recorded: "before", deleted: true }).map((one) => one.text)).toEqual(["停了", "已压进摘要", "记录之前", "已删除"]);
    expect(rowMarks({ ended: "failed", compressed: false, recorded: "not_sent", deleted: false }).map((one) => one.text)).toEqual(["出错", "没发出"]);
    expect(rowMarks({ ended: null, compressed: false, recorded: "unrecorded", deleted: false }).map((one) => one.text)).toEqual(["没记下"]);
    expect(rowMarks({ ended: null, compressed: false, recorded: "recorded", deleted: false })).toEqual([]);
  });

  it("缺省看哪条对话：自己选过的还在就是它 → 看得见的那个协作标签开着的那一条 → 最近一条；列表里没有的不算", () => {
    const threads = [{ threadId: "t-new" }, { threadId: "t-mid" }, { threadId: "t-old" }];
    expect(pickThread(threads, "t-old", "t-mid")).toBe("t-old");
    expect(pickThread(threads, null, "t-mid")).toBe("t-mid");
    expect(pickThread(threads, "gone", "t-mid")).toBe("t-mid");
    expect(pickThread(threads, null, null)).toBe("t-new");
    expect(pickThread(threads, null, "not-in-list")).toBe("t-new");
    expect(pickThread([], null, "t-mid")).toBeNull();
  });

  it("缺省看哪一轮：自己点过的还在就是它，不然最新那一轮（最后一条）", () => {
    const rows = [{ roundId: "r1" }, { roundId: "r2" }, { roundId: "r3" }];
    expect(pickRound(rows, "r1")).toBe("r1");
    expect(pickRound(rows, null)).toBe("r3");
    expect(pickRound(rows, "gone")).toBe("r3");
    expect(pickRound([], null)).toBeNull();
  });

  it("没记下发出去那一份的几种：照后端那一句；后端没给句子时用同样的话", () => {
    expect(recordedNote("recorded", null)).toBeNull();
    expect(recordedNote("before", "这一轮在记录之前，只有上下文和消息")).toBe("这一轮在记录之前，只有上下文和消息");
    expect(recordedNote("before", null)).toBe("这一轮在记录之前，只有上下文和消息");
    expect(recordedNote("not_sent", null)).toBe("这一轮没有向模型发出请求");
    expect(recordedNote("unrecorded", null)).toBe("这一轮发出了请求，但当时没有记下来");
  });

  it("下拉框一项：第一句（截短）· 几轮 · 状态（显示中不写）", () => {
    expect(threadOption({ firstMessage: "旧的一轮", roundCount: 5, status: "shown" })).toBe("旧的一轮 · 5 轮");
    expect(threadOption({ firstMessage: null, roundCount: 0, status: "archived" })).toBe("（还没有说过话） · 0 轮 · 已归档");
    expect(threadOption({ firstMessage: "一".repeat(40), roundCount: 1, status: "deleted" })).toBe(`${"一".repeat(28)}… · 1 轮 · 已删除`);
  });

  it("概览（带工具调用的那一轮）：时间、模型（档案 · 模型 · 思考深度）、实发的思考深度、服务商回复的模型名、模式、用量、第一次请求多大、结束、记下了", () => {
    const round = debugFixture("round-tools.json");
    const rows = Object.fromEntries(overviewRows(round.overview, round).map((row) => [row.key, row.value]));
    expect(rows.model).toBe("假档案 · fake-model-1 · 思考深度 mid");
    expect(rows["sent-effort"]).toBe("mid");
    expect(rows.responded).toBe("fake-model-1（3 次请求）");
    expect(rows.mode).toBe("允许修改·复核");
    expect(rows.requests).toBe("3 次");
    expect(rows.io).toBe("未知 / 未知");
    expect(rows["first-token"]).toBe("0.1 s");
    expect(rows["first-request"]).toBe("约 29,371 token（固定部分约 29,321、历史约 16）");
    expect(rows.ended).toBe("正常结束");
    expect(rows.recorded).toBe("已记下");
    expect(rows.time).toMatch(/^2026-11-1[56] \d\d:\d\d:\d\d$/);
  });

  it("概览（交接写正文、人设改写、全自动、服务商报了用量的一轮）：几格都画出来，数照后端", () => {
    const round = debugFixture("round-tools.json");
    const overview = {
      ...round.overview,
      usage: { requests: 2, inputTokens: 12000, outputTokens: 800, cacheReadTokens: 9000, cacheWriteTokens: null, elapsedMs: 12400, firstTokenMs: 900, tps: 41.2 },
      writer: { profileName: "正文档", model: "writer-1", reasoningEffort: "high", usesChatModel: false, calls: 2, inputTokens: 5000, outputTokens: 2400, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 30500 },
      persona: { personaId: "p1", name: "老编辑", status: "quote_changed" as const, text: "", originalText: "", message: null, usage: null },
      auto: { runId: "run-1", step: 3 },
      firstRequest: { estimatedTokens: 30000, historyTokens: 600, fixedTokens: 29000, inputTokens: 12000, outputTokens: 800 },
    };
    const rows = Object.fromEntries(overviewRows(overview, round).map((row) => [row.key, row.value]));
    expect(rows.io).toBe("12,000 token / 800 token");
    expect(rows.cache).toBe("9,000 token / 未知");
    expect(rows["first-token"]).toBe("0.9 s");
    expect(rows.elapsed).toBe("12 s");
    expect(rows.tps).toBe("41 tok/s");
    expect(rows["first-request"]).toBe("约 30,000 token（固定部分约 29,000、历史约 600）；服务商报的输入 12,000 token、输出 800 token");
    expect(rows.writer).toBe("正文档 · writer-1 · 思考深度 high · 2 次 · 输入 5,000 token / 输出 2,400 token · 缓存读 未知 / 写 未知 · 31 s");
    expect(rows.persona).toBe("老编辑 · 改写动了引文，显示原回复");
    expect(rows.auto).toBe("这一次全自动的第 3 步");
  });

  it("这一轮里有交接写正文：单列一块（交给谁写、几次、用量）；有思考的一步就不说「没有思考内容」", () => {
    const round = debugFixture("round-tools.json");
    const writer = { profileName: null, model: null, reasoningEffort: null, usesChatModel: true, calls: 1, inputTokens: null, outputTokens: 300, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 4200 };
    const text = thisRoundText({ ...round.thisRound, writer, segments: [{ kind: "thinking", text: "先想想第三章" }, ...round.thisRound.segments] });
    expect(text).toContain("【交接写正文】\n用这一轮的对话模型 · 1 次 · 输入 未知 / 输出 300 token · 缓存读 未知 / 写 未知 · 4.2 s");
    expect(text).toContain("【第 1 步 · 思考】\n先想想第三章");
    expect(text).not.toContain(NO_THINKING_NOTE);
  });

  it("概览（旧的一轮）：模式、用量未知，照实说记录之前", () => {
    const round = debugFixture("round-before.json");
    const rows = Object.fromEntries(overviewRows(round.overview, round).map((row) => [row.key, row.value]));
    expect(rows.mode).toBe("未知");
    expect(rows["first-request"]).toBe("未知");
    expect(rows.recorded).toBe("这一轮在记录之前，只有上下文和消息");
  });

  it("系统提示词的「复制」：三组分开，各带抬头、原文逐字", () => {
    const round = debugFixture("round-tools.json");
    const text = systemPromptText(round.systemPrompt!);
    expect(text).toContain("【系统提示（固定） 1】\n");
    expect(text).toContain("【系统提示（固定） 2】\n");
    expect(text).toContain(`【说明（固定）】\n${round.systemPrompt!.instructions[0].text}`);
    expect(text).toContain(`【这一轮的说明】\n${round.systemPrompt!.roundInstructions[0].text}`);
    for (const block of round.systemPrompt!.fixed) expect(text).toContain(block.text);
  });

  it("工具的「复制」：名字、说明、参数原样（JSON）", () => {
    const round = debugFixture("round-tools.json");
    const parsed = JSON.parse(toolsText(round.tools!)) as { name: string; description: string; parameters: unknown }[];
    expect(parsed.map((one) => one.name)).toEqual(round.tools!.map((one) => one.name));
    expect(parsed[0].parameters).toEqual(round.tools![0].parameters);
  });

  it("上下文的「复制」：清单原文在前（发出去的那一份），后面是这一轮说明里其余几块、各带抬头", () => {
    const round = debugFixture("round-tools.json");
    const text = contextText(round.context);
    expect(text.startsWith(round.context.text)).toBe(true);
    for (const part of round.context.roundParts) expect(text).toContain(`【${part.title}】\n${part.text}`);
  });

  it("历史（压缩过的）：「第 1–3 轮已换成摘要」+ 程序写的、模型归纳的，再是重发的第 4 轮；摘要发出去的那一段只在第 4 轮前面那一块里出现一次", () => {
    const round = debugFixture("round-compressed.json");
    const text = historyText(round.history!);
    expect(text).toContain("【第 1–3 轮已换成摘要 · 程序写的】");
    expect(text).toContain("【第 1–3 轮已换成摘要 · 模型归纳的】");
    expect(text).toContain(round.history!.summary!.programBlock.text);
    expect(text).toContain("==== 第 4 轮 ====");
    expect(text).toContain("【系统附上的开场内容】");
    expect(text).not.toContain("【摘要 · 发出去的那一段】");
    expect(text.split(round.history!.summary!.sent!.text)).toHaveLength(2);
  });

  it("历史（分不出开场那一块时）：开场盘点、摘要发出去的那一段单列", () => {
    const round = debugFixture("round-compressed.json");
    const history = round.history!;
    const flat = { ...history, opening: { text: "开场盘点：两卷八章", chars: 9, tokens: 9 }, rounds: history.rounds.map((one) => ({ ...one, messages: one.messages.map((message) => ({ ...message, parts: message.parts.map((part) => ({ ...part, lead: null })) })) })) };
    const text = historyText(flat);
    expect(text).toContain("【开场盘点】\n开场盘点：两卷八章");
    expect(text).toContain(`【摘要 · 发出去的那一段】\n${history.summary!.sent!.text}`);
  });

  it("这一轮：作者的话、点名的技能、发给模型的那一条、没有思考就说没有、每一步（调用工具那一步有参数和返回）、提议", () => {
    const round = debugFixture("round-tools.json");
    const text = thisRoundText(round.thisRound);
    expect(text).toContain("【作者的话】\n我的 key 是 〔密钥已隐去〕，帮我看看第三章、改一下 k1");
    expect(text).toContain("【点名的技能】\n起名");
    expect(text).toContain("【这一轮发给模型的那一条】");
    expect(text).toContain(NO_THINKING_NOTE);
    expect(text).toContain("【第 1 步 · 调用工具 read_chapter】\n参数：\n{\n  \"chapter_id\": \"c3\"\n}\n返回：\n");
    expect(text).toContain("青绫纸");
    expect(text).toContain("【第 3 步 · 回复】\n读过了，提了一条。");
    expect(text).toContain("【提议】\npropose_card · card.description · 已记入清单第 1 条");
  });

  it("存成文件的名字：「调试-书名-第N轮.json」；单删的那一轮写 id 头几位", () => {
    expect(rawFileName("巡夜录.navelstar", { number: 2, roundId: "a7a4197c-8b94" })).toBe("调试-巡夜录-第2轮.json");
    expect(rawFileName("a/b.navelstar", { number: null, roundId: "a7a4197c-8b94" })).toBe("调试-a_b-已删除的一轮-a7a4197c.json");
  });
});
