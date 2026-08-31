import { describe, expect, it } from "vitest";
import { buildRounds, mergeRounds, parseStoredThread, type RoundMessage } from "./rounds";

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

function toolCall(
  toolCallId: string,
  toolName: string,
  argsText: string,
  result?: unknown,
): RoundMessage["content"][number] {
  return part({ type: "tool-call", toolCallId, toolName, argsText, result });
}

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

  it("工具返回是对象时展开成能读的文本，还没回来时是 null", () => {
    const rounds = buildRounds([
      user("q"),
      assistant([
        toolCall("t1", "read_chapter", "{}", { 此刻: "初始", found: false }),
        toolCall("t2", "search_text", "{}"),
      ]),
    ]);
    expect(rounds[0].tools[0].result).toContain("此刻");
    expect(rounds[0].tools[1].result).toBeNull();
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
    const rounds = buildRounds([
      user("q"),
      assistant([part({ type: "reasoning", text: "..." }), text("答")]),
    ]);
    expect(rounds[0].answer).toBe("答");
  });

  it("空脉络就是零轮", () => {
    expect(buildRounds([])).toEqual([]);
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
