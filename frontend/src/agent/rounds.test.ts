import { describe, expect, it } from "vitest";
import { WORK_FOCUS, type AgentFocus } from "./focus";
import {
  buildRounds,
  mergeRounds,
  parseStoredThread,
  showsFocusAt,
  type RoundMessage,
  type RoundSegment,
} from "./rounds";
import { parseRoundMeta } from "./roundUsage";

/**
 * `RoundMessagePart` 只声明 `type` —— 别的字段是靠类型守卫读出来的，真形状由
 * `contract.ts` 在编译期钉住。造测试数据时要绕开多余属性检查，这个工厂是那一
 * 处、也是唯一一处绕法。
 */
function part(value: object): RoundMessage["content"][number] {
  return value as RoundMessage["content"][number];
}

function text(value: string): RoundMessage["content"][number] {
  return part({ type: "text", text: value });
}

function user(value: string): RoundMessage {
  return { role: "user", content: [text(value)] };
}

function assistant(
  parts: RoundMessage["content"],
  status?: RoundMessage["status"],
): RoundMessage {
  return { role: "assistant", content: parts, status };
}

function reasoning(value: string): RoundMessage["content"][number] {
  return part({ type: "reasoning", text: value });
}

function toolCall(
  toolCallId: string,
  toolName: string,
  argsText: string,
  result?: unknown,
): RoundMessage["content"][number] {
  return part({ type: "tool-call", toolCallId, toolName, argsText, result });
}

/*
  读技能读到手的那一项叫什么（`ToolTrace.skillName`，作者 2026-10-14「读取技能的话，也要添加到 参考了 的那些小标记里」）：取回包里的 `name`，
  三条造段的路都取——活着的那一路（`buildRounds`）、库里读回来的 `toolCalls` 和 `segments`。少一处的症状是：本次会话里「参考了」有它，
  重开作品那一轮就没了。
*/
describe("读技能：回包里的技能名记在那一步上", () => {
  it("活着的那一路：读到了记名字；没读到的是 null、missed 为真；别的工具不记", () => {
    const rounds = buildRounds([
      user("q"),
      assistant([
        toolCall("t1", "read_skill", '{"skill":"review-pass"}', { found: true, name: "审稿", body: "……" }),
        toolCall("t2", "read_skill", '{"skill":"x"}', { found: false, message: "没有这一项技能" }),
        // 没读到、回包里却带着名字（今天后端不这么回，`_refuse` 只给 message）：照样不算读到。变异点：`skillNameOf` 不看 `found`，这里红。
        toolCall("t3", "read_skill", '{"skill":"审稿"}', { found: false, name: "审稿", message: "技能「审稿」作者关掉了" }),
        toolCall("t4", "read_chapter", "{}", { found: true, name: "不是技能" }),
      ]),
    ]);
    expect(rounds[0].tools.map((tool) => [tool.name, tool.skillName, tool.missed])).toEqual([
      ["read_skill", "审稿", false],
      ["read_skill", null, true],
      ["read_skill", null, true],
      ["read_chapter", null, false],
    ]);
  });

  it("库里读回来的：toolCalls 和 segments 两种都记名字", () => {
    const parsed = parseStoredThread({
      threadId: "chapter:c1",
      focus: { id: "c1", kind: "chapter" },
      rounds: [
        {
          id: "r1",
          createdAt: "2026-10-15T00:00:00+00:00",
          userMessage: "问",
          toolCalls: [{ name: "read_skill", args: { skill: "review-pass" }, result: { found: true, name: "审稿", body: "……" } }],
          assistantText: "答",
        },
        {
          id: "r2",
          createdAt: "2026-10-15T00:01:00+00:00",
          userMessage: "再问",
          segments: [
            { kind: "tool", name: "read_skill", args: { skill: "review-pass" }, result: { found: true, name: "审稿", body: "……" } },
          ],
          assistantText: "再答",
        },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds.map((round) => round.tools.map((tool) => tool.skillName))).toEqual([["审稿"], ["审稿"]]);
  });
});

describe("分轮", () => {
  it("一条 user 开一轮，之后的 assistant 都算这一轮", () => {
    const rounds = buildRounds([
      user("沈砚是谁？"),
      assistant([toolCall("t1", "read_setting_card", '{"title_or_id":"沈砚"}', { found: true })]),
      assistant([text("他是……")]),
      user("那青绫呢？"),
      assistant([text("青绫……")]),
    ]);

    expect(rounds).toHaveLength(2);
    expect(rounds[0].question).toBe("沈砚是谁？");
    expect(rounds[0].answer).toBe("他是……");
    expect(rounds[0].tools.map((tool) => tool.name)).toEqual(["read_setting_card"]);
    expect(rounds[1].question).toBe("那青绫呢？");
    expect(rounds[1].tools).toEqual([]);
  });

  it("一轮里调了五个工具，五个都要在", () => {
    // 「agent 还自己去看了什么」是按轮给作者的承诺，少画一个就是少说一件。
    const names = [
      "search_text",
      "read_chapter",
      "read_setting_card",
      "read_plan_node",
      "read_material",
    ];
    const rounds = buildRounds([
      user("这一章还缺什么？"),
      assistant(names.map((name, index) => toolCall(`t${index}`, name, "{}", { found: false }))),
    ]);
    expect(rounds[0].tools.map((tool) => tool.name)).toEqual(names);
  });

  it("工具返回是对象时展开成能读的文本；还没回来的那一次整段不在", () => {
    // **后半句是 71-FE 换的形状，问的还是同一句话**：「一次还没回来的调用，作者
    // 这一刻读到什么？」原来的答案是「读到一行，`result` 是 `null`（面板上印
    // 『（还没有返回）』）」，现在的答案是「什么都读不到」——那一段整段不进段流
    // （`hiddenFromAuthor`）。所以断言从「第二条的 result 是 null」换成「压根没
    // 有第二条」，不是把断言删了。
    const rounds = buildRounds([
      user("q"),
      assistant([
        toolCall("t1", "read_chapter", "{}", { 此刻: "初始", found: false }),
        toolCall("t2", "search_text", "{}"),
      ]),
    ]);
    expect(rounds[0].tools.map((tool) => tool.name)).toEqual(["read_chapter"]);
    expect(rounds[0].tools[0].result).toContain("此刻");
  });

  it("上下文清单按发送顺序配回每一轮", () => {
    const rounds = buildRounds(
      [user("一"), assistant([text("A")]), user("二"), assistant([])],
      ["清单甲", "清单乙"],
    );
    expect(rounds[0].contextText).toBe("清单甲");
    expect(rounds[1].contextText).toBe("清单乙");
  });

  it("没有清单的那一轮是 null，不是空串", () => {
    // 空串是「这一轮没带清单」，null 是「不知道带了什么」。画成同一个样子，作者
    // 会以为自己确认过的清单没送出去。
    const rounds = buildRounds([user("一"), assistant([])], []);
    expect(rounds[0].contextText).toBeNull();
  });

  it("正在跑的那一轮标出来", () => {
    const rounds = buildRounds([
      user("q"),
      assistant([text("")], { type: "running" }),
    ]);
    expect(rounds[0].running).toBe(true);
  });

  it("认不出的片段不影响别的片段", () => {
    // 原来这里拿 `{type:"reasoning"}` 当「认不出的片段」用。现在 reasoning 是认得
    // 的了（判据 4），拿它当反例就等于反过来钉住「思考必须被丢掉」——正是这个任务
    // 在修的那个失效。**改的是例子，不是断言**：守的还是「一个认不出的片段不能
    // 拖垮同轮别的片段」，只是换成一个我们今天真的不认的 `type`（`source` 是
    // assistant-ui 里确有、而这一层刻意整段跳过的一种）。
    const rounds = buildRounds([
      user("q"),
      assistant([
        part({ type: "source", sourceType: "url", id: "s1", url: "https://example.com" }),
        text("答"),
      ]),
    ]);
    expect(rounds[0].answer).toBe("答");
    expect(rounds[0].segments.map((segment) => segment.kind)).toEqual(["text"]);
  });

  it("assistant 消息里的 reasoning 片段产出思考段", () => {
    // 判据 4。今天这一支是**静默**丢的：`type === "reasoning"` 谁都不认，思考一路
    // 到了 message.content 里然后消失，一条报错都没有（prd §1.3）。
    const rounds = buildRounds([
      user("沈砚为什么要走？"),
      assistant([reasoning("先看看设定卡上写了什么"), text("因为……")]),
    ]);
    expect(rounds[0].segments).toEqual([
      { kind: "thinking", text: "先看看设定卡上写了什么" },
      { kind: "text", text: "因为……" },
    ]);
    // 思考段不许混进回答里 —— 那是作者的过程，不是给读者的话。
    expect(rounds[0].answer).toBe("因为……");
  });

  it("段按 content 的原序产出，不按种类归堆", () => {
    // 「先想了什么才去调工具、调完又想了什么」——`tools` 和 `answer` 各自拍平成一
    // 坨，丢掉的正好是这条信息。顺序这一侧不需要额外排序：RunAggregator 给的就是
    // 发生序，原序产段就是发生序。
    const rounds = buildRounds([
      user("q"),
      assistant([
        reasoning("想一"),
        toolCall("t1", "read_chapter", "{}", { found: true }),
        reasoning("想二"),
        text("答"),
      ]),
    ]);
    expect(rounds[0].segments.map((segment) => segment.kind)).toEqual([
      "thinking",
      "tool",
      "thinking",
      "text",
    ]);
  });

  it("一轮里两条 assistant 消息，两条的段都要在", () => {
    // `buildRounds` 按 user 消息切轮，一轮里 assistant 消息可能不止一条。段流每条
    // 只覆盖不追加的话，前面那条消息里的思考和工具全丢——而那正是「agent 先想了
    // 什么」最常落的地方。
    const rounds = buildRounds([
      user("q"),
      assistant([reasoning("第一条里的思考"), toolCall("t1", "read_chapter", "{}", {})]),
      assistant([reasoning("第二条里的思考"), text("答")]),
    ]);
    expect(rounds).toHaveLength(1);
    expect(rounds[0].segments.map((segment) => segment.kind)).toEqual([
      "thinking",
      "tool",
      "thinking",
      "text",
    ]);
    expect(rounds[0].segments[0]).toEqual({ kind: "thinking", text: "第一条里的思考" });
    expect(rounds[0].segments[2]).toEqual({ kind: "thinking", text: "第二条里的思考" });
    // 两个投影也得跟着跨消息，不能只剩最后一条消息里的那些。
    expect(rounds[0].tools).toHaveLength(1);
    expect(rounds[0].answer).toBe("答");
  });

  it("tools 与 answer 是段流的投影，不各算各的", () => {
    const rounds = buildRounds([
      user("q"),
      assistant([text("前"), toolCall("t1", "search_text", "{}", { found: false }), text("后")]),
    ]);
    const round = rounds[0];
    expect(round.answer).toBe("前后");
    // 同一个对象，不是长得一样的两份 —— 「段里的工具」和「tools 里的工具」讲不出
    // 两句话来。
    const toolSegments = round.segments.filter(
      (segment): segment is Extract<RoundSegment, { kind: "tool" }> => segment.kind === "tool",
    );
    expect(toolSegments).toHaveLength(1);
    expect(round.tools[0]).toBe(toolSegments[0].tool);
  });

  it("空脉络就是零轮", () => {
    expect(buildRounds([])).toEqual([]);
  });
});

describe("@ 点名的几样（作者 11-21，单子 order-mention-link）", () => {
  it("库里读回来的轮次从服务端那一轮的 mentions 认；老后端没有这一格是 []，认不出的那几项丢掉", () => {
    const named = { kind: "concept", targetId: "k4", label: "北衙", start: 2, end: 5 };
    const parsed = parseStoredThread({
      rounds: [
        { id: "r1", userMessage: "看看@北衙", mentions: [named, { ...named, kind: "timeNode" }] },
        { id: "r2", userMessage: "老轮" },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds.map((round) => round.mentions)).toEqual([[named], []]);
  });

  it("本次会话里的轮次按发送顺序配回发送那一刻交出去的那一份；少于轮数的是 []", () => {
    const named = { kind: "chapter" as const, targetId: "c3", label: "第3章", start: 0, end: 4 };
    const rounds = buildRounds(
      [user("@第3章"), assistant([text("好")]), user("再说")],
      [], [], [], [], [], [], [], [], [],
      [[named]],
    );
    expect(rounds.map((round) => round.mentions)).toEqual([[named], []]);
  });
});

describe("每一轮的时间", () => {
  it("库里读回来的轮次带着服务端给的 createdAt", () => {
    const parsed = parseStoredThread({
      rounds: [{ id: "r1", createdAt: "2026-09-14T00:05:00+00:00", userMessage: "问", assistantText: "答" }],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds[0].createdAt).toBe("2026-09-14T00:05:00+00:00");
  });

  it("服务端没给、或者给的不是字符串，就是 null——不编一个时间", () => {
    const parsed = parseStoredThread({
      rounds: [
        { id: "r1", userMessage: "问" },
        { id: "r2", createdAt: 1757808300, userMessage: "问" },
        { id: "r3", createdAt: "", userMessage: "问" },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds.map((round) => round.createdAt)).toEqual([null, null, null]);
  });

  it("本次会话里的轮次按发送顺序配回发送那一刻", () => {
    const rounds = buildRounds(
      [user("一"), assistant([text("甲")]), user("二"), assistant([text("乙")])],
      [],
      ["2026-09-15T01:00:00.000Z", "2026-09-15T01:05:00.000Z"],
    );
    expect(rounds.map((round) => round.createdAt)).toEqual([
      "2026-09-15T01:00:00.000Z",
      "2026-09-15T01:05:00.000Z",
    ]);
  });

  it("发送时刻比轮数少时，多出来的那些轮是 null；不传就全是 null", () => {
    const rounds = buildRounds([user("一"), user("二")], [], ["2026-09-15T01:00:00.000Z"]);
    expect(rounds.map((round) => round.createdAt)).toEqual(["2026-09-15T01:00:00.000Z", null]);
    expect(buildRounds([user("一")]).map((round) => round.createdAt)).toEqual([null]);
  });
});

describe("作者停掉的那一轮（「已停止」，作者 2026-10-15）", () => {
  it("库里读回来的：服务端 `ended` 是 \"stopped\" 才算停了；\"failed\"、没有这一格（旧轮）都不算", () => {
    const parsed = parseStoredThread({
      rounds: [
        { id: "r1", userMessage: "问", assistantText: "说到一半", ended: "stopped" },
        { id: "r2", userMessage: "问", assistantText: "出错了", ended: "failed" },
        { id: "r3", userMessage: "问", assistantText: "答完了", ended: null },
        { id: "r4", userMessage: "问", assistantText: "旧轮" },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds.map((round) => round.stopped)).toEqual([true, false, false, false]);
  });

  it("本次会话里的：按发送顺序配回作者按没按停止；少于轮数时多出来的那些轮是没停", () => {
    const rounds = buildRounds(
      [user("一"), assistant([text("说到一半")]), user("二"), assistant([text("乙")]), user("三")],
      [],
      [],
      [],
      [],
      [],
      [true, false],
    );
    expect(rounds.map((round) => round.stopped)).toEqual([true, false, false]);
  });
});

describe("每一轮用了多少、用的哪个模型（作者 2026-10-15）", () => {
  const USAGE = { requests: 1, inputTokens: 10, outputTokens: 2, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 900, firstTokenMs: 300, tps: 3.3 };
  const MODEL = { profileName: null, model: "model-a", reasoningEffort: "high", sentEfforts: ["high"], responded: [{ name: "served-x", requests: 1 }] };

  it("库里读回来的：照服务端那一轮的 `usage` / `model`；老轮次（没有这两格、`null`）是 `null`，不画", () => {
    const parsed = parseStoredThread({
      rounds: [
        { id: "r1", userMessage: "问", assistantText: "答", usage: USAGE, model: { ...MODEL, source: "request", profileName: "桩" } },
        { id: "r2", userMessage: "问", assistantText: "答", usage: null, model: null },
        { id: "r3", userMessage: "问", assistantText: "旧轮" },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds.map((round) => round.usage)).toEqual([USAGE, null, null]);
    // 档案名照收（换模型那一行比「档案 · 模型」用，单子 order-fe-model-change-line）。
    expect(parsed.rounds.map((round) => round.model)).toEqual([{ ...MODEL, profileName: "桩" }, null, null]);
  });

  it("库里读回来的老轮次（作者 10-16，后端从存档推的）：模型只有回包里说的、耗时 / TPS 是 `null`，照收", () => {
    const parsed = parseStoredThread({
      rounds: [{
        id: "r1", userMessage: "问", assistantText: "答",
        usage: { requests: 3, inputTokens: 2400, outputTokens: 55, cacheReadTokens: 1800, cacheWriteTokens: 500, elapsedMs: null, firstTokenMs: null, tps: null },
        model: { source: "archive", profileName: null, model: null, reasoningEffort: null, sentEfforts: [],
                 responded: [{ name: "deepseek-flash", requests: 2 }, { name: "claude-opus-5-5", requests: 1 }] },
      }],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    const [round] = parsed.rounds;
    expect(round.usage).toEqual({ requests: 3, inputTokens: 2400, outputTokens: 55, cacheReadTokens: 1800, cacheWriteTokens: 500, elapsedMs: null, firstTokenMs: null, tps: null });
    expect(round.model).toEqual({ profileName: null, model: null, reasoningEffort: null, sentEfforts: [],
                                  responded: [{ name: "deepseek-flash", requests: 2 }, { name: "claude-opus-5-5", requests: 1 }] });
  });

  it("进行中那一份（作者 10-16）：取这一轮里第几份最大的那一份，跨 assistant 消息也认；估的那一份后面来了真数就换成真数", () => {
    const liveData = (seq: number, outputTokens: number, outputEstimated: boolean) => part({
      type: "data",
      name: "navelstar.round_live",
      data: {
        seq,
        usage: { requests: 1, inputTokens: 1000, outputTokens, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 1000 * seq, firstTokenMs: 500, outputEstimated },
        model: { model: "model-a", reasoningEffort: null, sentEfforts: [], responded: [] },
      },
    });
    const rounds = buildRounds([
      user("一"),
      assistant([liveData(1, 5, true), text("甲")], { type: "complete" }),
      assistant([liveData(2, 12, false), text("乙")], { type: "running" }),
    ]);
    expect(rounds[0].live?.seq).toBe(2);
    expect(rounds[0].live?.usage.outputTokens).toBe(12);
    expect(rounds[0].live?.usage.outputEstimated).toBe(false);
    // 段流照旧：那几块 data 不进段流。
    expect(rounds[0].answer).toBe("甲乙");
  });

  it("本次会话里的：按发送顺序配回这一轮回完后要回来的那一份；还没要回来（`null`、少于轮数）是 `null`", () => {
    const rounds = buildRounds(
      [user("一"), assistant([text("甲")]), user("二"), assistant([text("乙")]), user("三")],
      [],
      [],
      [],
      [],
      [],
      [],
      [{ usage: USAGE, model: MODEL, writer: null, mode: null }, null],
    );
    expect(rounds.map((round) => round.usage)).toEqual([USAGE, null, null]);
    expect(rounds.map((round) => round.model)).toEqual([MODEL, null, null]);
  });

  /*
    交出去写正文那一份（正文模型第 1 步，be 单子「接口形状」）：一轮的回包、`…/runs/{runId}/meta` 都带 `writer`——没交出去写过是 `null`，写过是那十格
    （作者 10-26 改起多一格 `usesChatModel`）。
  */
  const WRITER = {
    profileName: "写字那一家", model: "prose-pro", reasoningEffort: "high", usesChatModel: false, calls: 2,
    inputTokens: 14_200, outputTokens: 3_100, cacheReadTokens: 9_000, cacheWriteTokens: null, elapsedMs: 22_000,
  };

  it("交出去写正文那一份：库里读回来的照服务端那一轮的 `writer`；`null`、老后端没这一格、形状不对（缺 `calls` / `usesChatModel` / 耗时）都是 `null`", () => {
    const parsed = parseStoredThread({
      rounds: [
        { id: "r1", userMessage: "问", assistantText: "答", usage: USAGE, model: MODEL, writer: WRITER },
        { id: "r2", userMessage: "问", assistantText: "答", usage: USAGE, model: MODEL, writer: null },
        { id: "r3", userMessage: "问", assistantText: "答", usage: USAGE, model: MODEL },
        { id: "r4", userMessage: "问", assistantText: "答", writer: { ...WRITER, calls: undefined } },
        { id: "r5", userMessage: "问", assistantText: "答", writer: { ...WRITER, usesChatModel: undefined } },
        { id: "r6", userMessage: "问", assistantText: "答", writer: { ...WRITER, elapsedMs: null } },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds.map((round) => round.writer)).toEqual([WRITER, null, null, null, null, null]);
  });

  it("交出去写正文那一份：本次会话里的照按 runId 要回来那一份（meta 也带 `writer`）；meta 缺这一格当 `null`", () => {
    const meta = parseRoundMeta({ usage: USAGE, model: MODEL, ended: null, writer: { ...WRITER, usesChatModel: true } });
    expect(meta?.writer).toEqual({ ...WRITER, usesChatModel: true });
    expect(parseRoundMeta({ usage: USAGE, model: MODEL, ended: null })?.writer).toBeNull();
    const rounds = buildRounds([user("一"), assistant([text("甲")]), user("二"), assistant([text("乙")])], [], [], [], [], [], [], [
      meta,
      { usage: USAGE, model: MODEL, writer: null, mode: null },
    ]);
    expect(rounds.map((round) => round.writer)).toEqual([{ ...WRITER, usesChatModel: true }, null]);
  });

  it("进行中那一份里的 `writer`：照收；形状不对（`writing` 不是布尔、`chars` 不是数）、缺这一格都当 `null`", () => {
    const writer = { profileName: "写字那一家", model: "prose-pro", usesChatModel: false, writing: true, chars: 640, outputTokens: 512, outputEstimated: true };
    const liveData = (seq: number, value: unknown) => part({
      type: "data",
      name: "navelstar.round_live",
      data: {
        seq,
        usage: { requests: 1, inputTokens: 1000, outputTokens: 5, cacheReadTokens: null, cacheWriteTokens: null, elapsedMs: 1000, firstTokenMs: 500, outputEstimated: false },
        model: null,
        writer: value,
      },
    });
    const pick = (value: unknown) => buildRounds([user("一"), assistant([liveData(1, value)], { type: "running" })])[0].live?.writer;
    expect(pick(writer)).toEqual(writer);
    expect(pick(null)).toBeNull();
    expect(pick(undefined)).toBeNull();
    expect(pick({ ...writer, writing: "yes" })).toBeNull();
    expect(pick({ ...writer, chars: "640" })).toBeNull();
  });
});

describe("库里读回来的轮次", () => {
  it("按协调端给定的形状解析", () => {
    const parsed = parseStoredThread({
      threadId: "chapter:c1",
      rounds: [
        {
          id: "r1",
          createdAt: "2026-08-29T00:00:00Z",
          userMessage: "沈砚是谁？",
          contextText: "【正在参考】\n- 设定卡 · 沈砚",
          toolCalls: [{ name: "read_setting_card", args: { title_or_id: "沈砚" }, result: { found: true } }],
          assistantText: "他是……",
        },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds).toHaveLength(1);
    expect(parsed.rounds[0].question).toBe("沈砚是谁？");
    expect(parsed.rounds[0].contextText).toContain("沈砚");
    expect(parsed.rounds[0].tools[0].name).toBe("read_setting_card");
    expect(parsed.rounds[0].source).toBe("stored");
  });

  it("真后端那一版原样喂进来，读得出每一项", () => {
    // 这一段是从跑起来的服务上抄下来的（`GET /agent/threads/chapter%3Ac1`），
    // 不是照文档手写的。手写的话，写的是我以为的形状。
    const parsed = parseStoredThread({
      threadId: "chapter:c1",
      focus: { id: "c1", kind: "chapter" },
      rounds: [
        {
          id: "27734e00-0baa-4eea-b80c-5a43c8e74a49",
          createdAt: "2026-08-28T17:39:18.410296+00:00",
          userMessage: "沈砚是谁？",
          contextText: "【正在参考】\n- 设定卡 · 沈砚",
          toolCalls: [
            {
              name: "search_text",
              args: { keyword: "a", chapter_ids: null },
              result: {
                now_time_id: null,
                now_time_title: "初始",
                此刻: "初始",
                found: false,
                message: "查不到：正文关键词「a」",
              },
            },
            {
              name: "read_chapter",
              args: { chapter_id: "a", paragraph_start: null, paragraph_end: null },
              result: { now_time_id: null, 此刻: "初始", found: false },
            },
          ],
          assistantText: "他是……",
        },
      ],
    });

    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    const round = parsed.rounds[0];
    expect(round.id).toBe("27734e00-0baa-4eea-b80c-5a43c8e74a49");
    expect(round.question).toBe("沈砚是谁？");
    expect(round.contextText).toBe("【正在参考】\n- 设定卡 · 沈砚");
    expect(round.answer).toBe("他是……");
    expect(round.tools.map((tool) => tool.name)).toEqual(["search_text", "read_chapter"]);
    // 参数与返回都要读得出来：少读一样，作者就少看见一件 agent 做过的事。
    expect(round.tools[0].args).toContain("keyword");
    expect(round.tools[0].result).toContain("查不到");
    expect(round.tools[1].result).toContain("此刻");
  });

  it("读不出来的那一轮标出来，而不是当成「他没说话」", () => {
    // design 1.0A：喂界面这条路遇到解不动的轮次要逐轮兜住。服务端给的 answer
    // 是空串，而空串与「agent 那轮什么都没说」在屏幕上长得一模一样。
    const parsed = parseStoredThread({
      rounds: [
        { userMessage: "问", assistantText: "", assistantTextUnavailable: true, toolCalls: [] },
        { userMessage: "另一问", assistantText: "答", assistantTextUnavailable: false, toolCalls: [] },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds[0].answerUnavailable).toBe(true);
    // 其余照显示 —— 一轮读不出来不该连累整条脉络。
    expect(parsed.rounds).toHaveLength(2);
    expect(parsed.rounds[1].answerUnavailable).toBe(false);
    expect(parsed.rounds[1].answer).toBe("答");
  });

  it("字段缺了按「读得出来」算，不按「读不出来」算", () => {
    // 把一段正常的回答标成读不出来，作者会去查一个根本不存在的损坏。
    const parsed = parseStoredThread({ rounds: [{ userMessage: "问", assistantText: "答" }] });
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds[0].answerUnavailable).toBe(false);
  });

  it("本次会话里发生的轮次永远不是「读不出来」", () => {
    const rounds = buildRounds([user("问"), assistant([text("答")])]);
    expect(rounds[0].answerUnavailable).toBe(false);
  });

  it("认不出的形状是 unsupported，不是空脉络", () => {
    // 空脉络会被画成「这条脉络还没说过话」——那是一句假话，而且作者没法从界面
    // 上分辨它和「记录丢了」。
    expect(parseStoredThread(null).kind).toBe("unsupported");
    expect(parseStoredThread({ detail: "Not Found" }).kind).toBe("unsupported");
    expect(parseStoredThread("nope").kind).toBe("unsupported");
  });

  it("rounds 是空数组时才是真的空脉络", () => {
    const parsed = parseStoredThread({ rounds: [] });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds).toEqual([]);
  });

  it("后端给了 segments 就以它为准，顺序照原样", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "沈砚为什么要走？",
          segments: [
            { kind: "thinking", text: "先翻设定卡" },
            { kind: "tool", name: "read_setting_card", args: { title_or_id: "沈砚" }, result: { found: true }, callId: "call_1" },
            { kind: "thinking", text: "再想一层" },
            { kind: "text", text: "因为……" },
          ],
          toolCalls: [{ name: "read_setting_card", args: {}, result: {} }],
          assistantText: "因为……",
        },
      ],
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    const round = parsed.rounds[0];
    expect(round.segments.map((segment) => segment.kind)).toEqual([
      "thinking",
      "tool",
      "thinking",
      "text",
    ]);
    expect(round.segments[0]).toEqual({ kind: "thinking", text: "先翻设定卡" });
    // 两个投影同样从段流来，不再各扫一遍。
    expect(round.tools.map((tool) => tool.name)).toEqual(["read_setting_card"]);
    expect(round.tools[0].args).toContain("沈砚");
    expect(round.answer).toBe("因为……");
  });

  it("段里认不出的 kind 整段跳过，同轮别的段照旧", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "问",
          segments: [
            { kind: "画外音", text: "?" },
            { kind: "thinking" },
            { kind: "tool", args: {} },
            { kind: "text", text: "答" },
          ],
        },
      ],
    });
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds[0].segments).toEqual([{ kind: "text", text: "答" }]);
  });

  it("没有 segments 的那一份回落到今天的行为", () => {
    // 不是为了旧包（`segments` 是后端读的时候算的，一升级旧包读出来照样有），是为
    // 了前端先落地、后端还没并进来的那个窗口：界面那时必须还能画。
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "问",
          toolCalls: [{ name: "search_text", args: { keyword: "沈砚" }, result: { found: false } }],
          assistantText: "答",
        },
      ],
    });
    if (parsed.kind !== "ok") return;
    const round = parsed.rounds[0];
    expect(round.segments.map((segment) => segment.kind)).toEqual(["tool", "text"]);
    expect(round.tools.map((tool) => tool.name)).toEqual(["search_text"]);
    expect(round.answer).toBe("答");
  });

  it("segments 是空数组时不回落 —— 那是「什么都没发生」，不是「字段没给」", () => {
    // 把后端明说的一句「没有」当成缺失去回落，等于前端自己拼另一句话出来。
    const parsed = parseStoredThread({
      rounds: [{ userMessage: "问", segments: [], toolCalls: [{ name: "search_text" }], assistantText: "答" }],
    });
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds[0].segments).toEqual([]);
    expect(parsed.rounds[0].tools).toEqual([]);
    expect(parsed.rounds[0].answer).toBe("");
  });

  it("缺字段的那一条也画得出来，不整批丢掉", () => {
    const parsed = parseStoredThread({ rounds: [{ userMessage: "只有问句" }] });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.rounds[0].question).toBe("只有问句");
    expect(parsed.rounds[0].contextText).toBeNull();
    expect(parsed.rounds[0].tools).toEqual([]);
  });
});

describe("库里的接在本次会话之前", () => {
  it("顺序是先旧后新", () => {
    const stored = parseStoredThread({ rounds: [{ userMessage: "旧" }] });
    if (stored.kind !== "ok") throw new Error("fixture broken");
    const live = buildRounds([user("新"), assistant([])]);
    expect(mergeRounds(stored.rounds, live).map((round) => round.question)).toEqual([
      "旧",
      "新",
    ]);
  });
});

/**
 * 失败的、还没回来的工具调用，一律不进段流（71-FE）。
 *
 * 三条造段的路（活的 `segmentsOf` / 后端给了 `segments` / 兜底的 `toolCalls`）**各有
 * 各的测试**：它们是三个独立的入口，一条测试冒充三条的话，只要有一条路上漏了那句
 * 判断，作者照样会在面板上读到一次被后端当场退回的提议。
 */
describe("失败与还没回来的工具调用不给作者看", () => {
  /** 后端 `agent.py` 那两处退回长这样，抄下来当夹具，不是照文档手写的。 */
  const rejected = { error: "invalid_target", message: "propose_description_change 缺少 at" };

  it("判据 1 · 活的那条：带 error 的那一次整段不进段流", () => {
    const rounds = buildRounds([
      user("把沈砚的设定改一下"),
      assistant([toolCall("t1", "propose_description_change", '{"target":{}}', rejected)]),
    ]);
    expect(rounds[0].tools).toEqual([]);
    expect(rounds[0].segments).toEqual([]);
  });

  it("判据 2 · 后端给了 segments 那条：带 error 的那一段整段不进段流", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "把沈砚的设定改一下",
          segments: [
            { kind: "tool", name: "propose_description_change", args: {}, result: rejected },
            { kind: "text", text: "我再提一次。" },
          ],
          assistantText: "我再提一次。",
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools).toEqual([]);
    // 同一轮里别的段照旧：丢的是这一段，不是这一轮。
    expect(parsed.rounds[0].segments).toEqual([{ kind: "text", text: "我再提一次。" }]);
  });

  it("判据 3 · 兜底那条（toolCalls 拼出来的）：带 error 的那一次整段不进段流", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "把沈砚的设定改一下",
          toolCalls: [
            { name: "propose_description_change", args: {}, result: rejected },
            { name: "read_timeline", args: {}, result: { found: true } },
          ],
          assistantText: "我再提一次。",
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools.map((tool) => tool.name)).toEqual(["read_timeline"]);
  });

  it("判据 4 · `{\"found\": false}` 照样要印出来 —— 那是「查了，没有」，不是失败", () => {
    // 口径**只认 `error` 这一条**。放宽成「有 error 或者 found 是 false」，作者就再也
    // 看不见模型查过一件他以为没查的事——而那正是他要从这一行里读到的。
    const live = buildRounds([
      user("有没有提过灯塔"),
      assistant([toolCall("t1", "search_text", "{}", { found: false, message: "查不到" })]),
    ]);
    expect(live[0].tools.map((tool) => tool.name)).toEqual(["search_text"]);

    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "有没有提过灯塔",
          segments: [{ kind: "tool", name: "search_text", args: {}, result: { found: false } }],
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools.map((tool) => tool.name)).toEqual(["search_text"]);
  });

  it("判据 5 · 结果还没回来的那一次也不印 —— 等它回来了再说", () => {
    // **这是写下来的决定，不是漏掉的分支**（见 `rounds.ts` 的 `hiddenFromAuthor`）：
    // 没回来就还不知道它成没成功，先印出来等于「先印、失败了再撤」，而面板上撤不掉。
    //
    // 「还没回来」两条路上写法不同，两条都得认：活的那条是 `undefined`（聚合器只在
    // 结果到了之后才写 `result`），存下来那条是 JSON `null`（后端配不上返回就落成
    // `null`）。只认一个，另一条上的半截调用照样会漏到作者眼前。
    const live = buildRounds([
      user("q"),
      assistant([toolCall("t1", "read_chapter", "{}")]),
    ]);
    expect(live[0].tools).toEqual([]);

    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "q",
          segments: [{ kind: "tool", name: "read_chapter", args: {}, result: null }],
          toolCalls: [{ name: "read_chapter", args: {}, result: null }],
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools).toEqual([]);
  });

  it("判据 6 · 一轮里有一次失败，同一轮别的照旧 —— 丢的是一段，不是一轮", () => {
    // 「整轮的工具段全丢」也能让上面判据 1 那条绿，但它会把模型那一轮**真的查过**
    // 的两件事一起抹掉，作者读到的是一个什么都没做过的 agent。
    const rounds = buildRounds([
      user("把沈砚的设定改一下"),
      assistant([
        toolCall("t1", "read_setting_card", "{}", { found: true }),
        toolCall("t2", "propose_description_change", "{}", rejected),
        toolCall("t3", "read_timeline", "{}", { found: true }),
        text("我重提了一次。"),
      ]),
    ]);
    expect(rounds[0].tools.map((tool) => tool.name)).toEqual([
      "read_setting_card",
      "read_timeline",
    ]);
    expect(rounds[0].segments.map((segment) => segment.kind)).toEqual([
      "tool",
      "tool",
      "text",
    ]);
    expect(rounds[0].answer).toBe("我重提了一次。");
  });

  /*
    交给正文模型写（`write_prose`，正文模型第 2 步）出错是**唯一照样进段流的一种**（单子第 2 条：「出错时显示那句人话（`message`）」）：说的是正文那一边的事
    （选的正文模型用不了、锁着、笔记没写……），作者要看得见。形状照 be 单子「回给对话模型」：`{error, message}`。三条造段的路各一条。
  */
  const proseRefused = { error: "model_unavailable", message: "正文模型“prose-pro”所在的档案“写字那一家”已停用，这一段没写。" };

  it("交给正文模型写出错：三条路上那一步都在（带着后端那句人话），别的工具同样形状的出错照旧不进", () => {
    const live = buildRounds([
      user("续写下一段"),
      assistant([
        toolCall("t1", "write_prose", '{"chapter_id":"c3"}', proseRefused),
        toolCall("t2", "propose_description_change", "{}", rejected),
      ]),
    ]);
    expect(live[0].tools.map((tool) => [tool.name, JSON.parse(tool.result ?? "null")])).toEqual([["write_prose", proseRefused]]);
    expect(live[0].tools[0].proposedItemId).toBeNull();

    const stored = parseStoredThread({
      rounds: [
        {
          userMessage: "续写下一段",
          segments: [
            { kind: "tool", name: "write_prose", args: { chapter_id: "c3" }, result: proseRefused },
            { kind: "tool", name: "propose_description_change", args: {}, result: rejected },
          ],
        },
        {
          userMessage: "再写一次",
          toolCalls: [
            { name: "write_prose", args: { chapter_id: "c3" }, result: proseRefused },
            { name: "propose_description_change", args: {}, result: rejected },
          ],
        },
      ],
    });
    if (stored.kind !== "ok") throw new Error("fixture broken");
    expect(stored.rounds.map((round) => round.tools.map((tool) => tool.name))).toEqual([["write_prose"], ["write_prose"]]);
  });

  it("交给正文模型写出错却没有那句人话（`message` 缺了 / 空的）：照旧不进——没有话可给作者看", () => {
    const rounds = buildRounds([
      user("q"),
      assistant([
        toolCall("t1", "write_prose", "{}", { error: "model_unavailable" }),
        toolCall("t2", "write_prose", "{}", { error: "model_unavailable", message: "  " }),
      ]),
    ]);
    expect(rounds[0].tools).toEqual([]);
  });

  it("`error` 不是字符串、结果是数组或一串字 —— 都不算失败，照旧印", () => {
    // 口径咬的是「有一个**值是字符串**的 `error` 键的**对象**」。放松成「有 error 这
    // 个键」，一次返回了 `{"error": null}`（「这次没出错」）的正经调用就会被吞掉。
    const rounds = buildRounds([
      user("q"),
      assistant([
        toolCall("t1", "search_text", "{}", { error: null, found: true }),
        toolCall("t2", "read_timeline", "{}", ["t1", "t2"]),
        toolCall("t3", "read_chapter", "{}", "整段正文"),
      ]),
    ]);
    expect(rounds[0].tools.map((tool) => tool.name)).toEqual([
      "search_text",
      "read_timeline",
      "read_chapter",
    ]);
  });
});

/**
 * `propose_*` 记下的那一条的 id，三条造段的路上都要取得到（C2）。
 *
 * 为什么三条各有各的测试：它们是三个独立的入口。少一处的症状**不是**报错，是
 * 「本次会话里卡片在，重开作品之后同一轮的卡片没了」——一个只有重开一次才看得见、
 * 而且看见了也说不清是不是自己记错了的洞。
 */
describe("提议记下的那一条的 id", () => {
  /**
   * 后端 `agent_tools.py` 那三处返回长这样，`item` 是 `change_set.py` 的
   * `append_item` 回的整条行。抄下来当夹具，不是照文档手写的。
   */
  const proposed = {
    message: "已记入清单第 1 条",
    item: {
      id: "9f1c0e6a-3f0b-4a1e-9d3b-6d2e0a5c7b41",
      setId: "set-1",
      position: 0,
      kind: "text.replace",
      target: { chapter_id: "ch1", anchor: "雨停了" },
      payload: { text: "雨还没停" },
      rationale: "上一段刚说雨大",
      base: { text: "雨停了" },
      // 后端 `append_item` 回的整条行（`_row` 转成驼峰）：同组那两格、作者改没改过，都在。
      variantGroup: "g-1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    },
  };

  it("判据 · 活的那条：取得到 id", () => {
    const rounds = buildRounds([
      user("把这一段改一下"),
      assistant([toolCall("t1", "propose_text_change", "{}", proposed)]),
    ]);
    expect(rounds[0].tools[0].proposedItemId).toBe(proposed.item.id);
    expect(rounds[0].tools[0].proposedKind).toBe("text.replace");
  });

  it("判据 · 后端给了 segments 那条：取得到同一个 id", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "把这一段改一下",
          segments: [
            { kind: "tool", name: "propose_text_change", args: {}, result: proposed },
          ],
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools[0].proposedItemId).toBe(proposed.item.id);
    expect(parsed.rounds[0].tools[0].proposedKind).toBe("text.replace");
  });

  it("判据 · 兜底那条（toolCalls 拼出来的）：取得到同一个 id", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "把这一段改一下",
          toolCalls: [{ name: "propose_text_change", args: {}, result: proposed }],
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools[0].proposedItemId).toBe(proposed.item.id);
    expect(parsed.rounds[0].tools[0].proposedKind).toBe("text.replace");
  });

  it("没往清单里记东西的调用是 null，不是空串", () => {
    // `null` 和 `""` 在 `if (id)` 那种写法下一样，但界面上不一样：空串会被当成一个
    // 真的 id 拿去清单上找，找不到，然后印出「这一条已经不在清单上了」——而它从来
    // 没有在过。
    const rounds = buildRounds([
      user("查一下"),
      assistant([
        toolCall("t1", "read_chapter", "{}", { found: true, text: "雨停了" }),
        toolCall("t2", "search_text", "{}", "一整段串字"),
        toolCall("t3", "read_timeline", "{}", ["a", "b"]),
        toolCall("t4", "read_material", "{}", { item: { id: "" } }),
        toolCall("t5", "read_setting_card", "{}", { item: "不是对象" }),
        toolCall("t6", "read_plan_node", "{}", { item: { id: 7 } }),
      ]),
    ]);
    expect(rounds[0].tools.map((tool) => tool.proposedItemId)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("认的是返回的形状，不是工具名 —— 后端加第十三个提议工具也不必回来改这里", () => {
    // 这一条钉的是「别在前端再抄一份 `propose_*` 名单」。抄了名单，后端加一个新的
    // 提议工具，这里不会红、不会报错，只是那一次调用底下从此不长卡片。
    const rounds = buildRounds([
      user("提一笔"),
      assistant([toolCall("t1", "propose_something_new_in_the_future", "{}", proposed)]),
    ]);
    expect(rounds[0].tools[0].proposedItemId).toBe(proposed.item.id);
  });

  it("id、kind 之外只带一份整条快照（`proposedItem`）——嵌进来那份是提议那一刻的样子", () => {
    // `append_item` 里 `status` 写死是 `"pending"`，采纳、放弃、被顶掉之后这一份
    // 一个字都不会变。卡片按 id 去**活的**清单上取；这一层只负责把 id 带过去。
    // `kind` 是例外：一条提议是哪一类从记下那一刻起就不会变（「回复」里同类合成一行要它）。
    // ~~`base` 单取一格~~：「回复」里「同一处连改几次」按段流算，还要 `target` / `payload`（AI 的原话）/ `variantGroup`，
    // 于是整条快照带上（`ToolTrace.proposedItem` 写了哪几格能信、`status` 一概不读）。
    const rounds = buildRounds([
      user("提一笔"),
      assistant([toolCall("t1", "propose_text_change", "{}", proposed)]),
    ]);
    const tool = rounds[0].tools[0];
    // `callId`（作者 10-11）是这一次调用自己的 id，不是快照里的一格：气泡上的引用块指一块方向时认它。
    expect(Object.keys(tool).sort()).toEqual([
      "args",
      "callId",
      // 写交接单那一次写的是哪一张（作者 10-26 再改，交接单卡按它去活的那一份上取）；不是写交接单的那一步是 `null`。
      "handoffId",
      "id",
      "missed",
      "name",
      "proposedItem",
      "proposedItemId",
      "proposedKind",
      "result",
      // 读技能读到手的那一项的名字（作者 10-14「参考了」要它）；不是读技能的那一步是 `null`。
      "skillName",
    ]);
    expect(tool.skillName).toBeNull();
    expect(tool.handoffId).toBeNull();
    expect(tool.proposedKind).toBe("text.replace");
    expect(tool.proposedItem?.base).toEqual({ text: "雨停了" });
    expect(tool.proposedItem?.target).toEqual({ chapter_id: "ch1", anchor: "雨停了" });
    expect(tool.proposedItem?.payload).toEqual({ text: "雨还没停" });
  });
});

describe("这一次什么都没读到（`missed`）", () => {
  /*
    `missed` 和 `hiddenFromAuthor` 是**两把不同的闸**，这一整个 describe 就是为了
    让这件事在测试里也分得开：

    - `hiddenFromAuthor`（上面那个 describe）管的是「这一次**不给作者看**」——只认
      `error` 和还没回来的。`{"found": false}` 不在里面，判据 4 钉着。
    - `missed` 管的是「这一次**不算读过**」——它照旧在工具列表里出现（作者该看见
      agent 试过查这张卡），但不进「根据：」那一块。查不到的东西不是根据。

    判据是**返回值本身的形状**：返回是个对象、且 `found === false`。收的是原样的
    返回值，不是 `renderToolValue` 之后那串字——那串字是给人看的，把它 `JSON.parse`
    回去等于把显示层当数据层用，显示层的措辞哪天一改，这一位就悄悄失灵。

    三条造段的路（活的 / 存下来的 segments / 存下来的 toolCalls）共用 `rounds.ts`
    里同一个 helper，所以这里一条路一条用例：哪天有人只给其中一条接上，另外两条
    必须红。
  */

  const notFound = { found: false, message: "没有这张卡" };
  const found = { found: true, text: "沈砚，字子昭。" };

  it("判据 1 · 活的那条", () => {
    const rounds = buildRounds([
      user("沈砚这张卡上写了什么"),
      assistant([
        toolCall("t1", "read_setting_card", '{"title_or_id":"老鸦"}', notFound),
        toolCall("t2", "read_setting_card", '{"title_or_id":"沈砚"}', found),
      ]),
    ]);
    // 两次都还在列表里 —— `missed` 不是第二把 `hiddenFromAuthor`。
    expect(rounds[0].tools.map((tool) => tool.name)).toEqual([
      "read_setting_card",
      "read_setting_card",
    ]);
    expect(rounds[0].tools.map((tool) => tool.missed)).toEqual([true, false]);
  });

  it("判据 2 · 后端给了 segments 那条", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "沈砚这张卡上写了什么",
          segments: [
            { kind: "tool", name: "read_setting_card", args: {}, result: notFound },
            { kind: "tool", name: "read_setting_card", args: {}, result: found },
          ],
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools.map((tool) => tool.missed)).toEqual([true, false]);
  });

  it("判据 3 · 兜底那条（toolCalls 拼出来的）", () => {
    const parsed = parseStoredThread({
      rounds: [
        {
          userMessage: "沈砚这张卡上写了什么",
          toolCalls: [
            { name: "read_setting_card", args: {}, result: notFound },
            { name: "read_setting_card", args: {}, result: found },
          ],
        },
      ],
    });
    if (parsed.kind !== "ok") throw new Error("fixture broken");
    expect(parsed.rounds[0].tools.map((tool) => tool.missed)).toEqual([true, false]);
  });

  it("认的是 `found === false` 这一个形状，别的一概算读到了", () => {
    /*
      这一条是拦「顺手放宽」的。把判据写松一点（比如 `!result.found`、或者认
      `found` 是假值），下面这几种返回就会被一起当成「没读到」，而它们其实都读到
      了东西：

      - 串字和数组没有 `found` 这个键 —— `search_text` 就回数组。
      - `found: 0` / `found: ""` 不是后端会回的形状，但 `!result.found` 认它们。
      - `found` 压根不在的对象（多数读工具正常返回就长这样）。
    */
    const rounds = buildRounds([
      user("查一圈"),
      assistant([
        toolCall("t1", "search_text", "{}", ["第三章 · 第 12 段"]),
        toolCall("t2", "read_chapter", "{}", "一整段串字"),
        toolCall("t3", "read_plan_node", "{}", { title: "入司", children: [] }),
        toolCall("t4", "read_timeline", "{}", { found: 0 }),
        toolCall("t5", "read_material", "{}", { found: "" }),
        toolCall("t6", "read_context_list", "{}", 7),
      ]),
    ]);
    expect(rounds[0].tools.map((tool) => tool.missed)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("提议那十二个没有 `found` 这个键，所以它们永远不是「没读到」", () => {
    // 写在这里免得下一个人以为这是一条没盖到的路：`append_item` 回的是
    // `{message, item}`，没有 `found`。提议本来也不该进「根据」——那一侧由
    // `basisLine` 对 `propose_*` 返回 `null` 挡着，和这一位无关，两道各管各的。
    const rounds = buildRounds([
      user("改一下"),
      assistant([
        toolCall("t1", "propose_text_change", "{}", {
          message: "已记入清单第 1 条",
          item: { id: "i1" },
        }),
      ]),
    ]);
    expect(rounds[0].tools[0].missed).toBe(false);
  });
});

describe("每一轮抬头上印不印「钉在哪」（CONTROL 2026-10-01 返修）", () => {
  const chapter = (id: string): AgentFocus => ({ kind: "chapter", id });
  const printedAt = (focuses: readonly (AgentFocus | null)[]) =>
    focuses.map((_, index) => showsFocusAt(focuses.map((focus) => ({ focus })), index));

  it("整本书、整本书、第1章、第1章、第2章：只印第 1、3、5 轮", () => {
    // 变异「每轮都印」红在第 2、4 格；「只看第一轮、换了焦点不印」红在第 3、5 格。
    expect(printedAt([WORK_FOCUS, WORK_FOCUS, chapter("c1"), chapter("c1"), chapter("c2")])).toEqual([
      true, false, true, false, true,
    ]);
  });

  it("一条一直在同一章的对话：只有第 1 轮印", () => {
    expect(printedAt([chapter("c3"), chapter("c3"), chapter("c3")])).toEqual([true, false, false]);
  });

  it("认不出（旧记录没写焦点）的那一轮不印；它后面那一轮认得出就印", () => {
    expect(printedAt([null, chapter("c1"), chapter("c1"), null, chapter("c1")])).toEqual([
      false, true, false, false, true,
    ]);
  });
});
