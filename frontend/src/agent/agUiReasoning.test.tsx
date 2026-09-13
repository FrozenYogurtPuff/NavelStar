/**
 * 波 0：把 PRD §1.3「思考今天已经到了前端，是我们自己扔掉的」从静态论证变成事实。
 *
 * 这里测的**不是我们的代码**，是我们脚下的第三方转换。为什么值得留一个测试：
 * §1.3 的结论决定了整个任务的形状（`design.md` §8）——若第三方哪天不再把
 * `reasoning` 送到 `message.content` 里，`rounds.ts` 那边认 `type === "reasoning"`
 * 的判断就变成一段永远不成立的死代码，而**那种失效是静默的**：界面上只是思考块
 * 不再出现，没有任何东西会红。这个文件就是让它红的地方。
 *
 * 所以断言钉的是形状（`{ type: "reasoning", text }` 落在 assistant 消息的
 * `content` 里），不是「函数存在」。升级 `@assistant-ui/react-ag-ui` 后它红了，
 * 是它该红——去看形状变成了什么，然后同时改这里和 `rounds.ts`。
 *
 * 版本（`npm ci` 于 2026-09-02 装出来的）：
 *   @assistant-ui/react-ag-ui 0.0.57
 *   @ag-ui/core / @ag-ui/client 0.0.58
 */
import { AbstractAgent } from "@ag-ui/client";
import { EventType } from "@ag-ui/core";
import { fromAgUiMessages, useAgUiRuntime } from "@assistant-ui/react-ag-ui";
import { act, render } from "@testing-library/react";
import { Observable } from "rxjs";
import { describe, expect, it } from "vitest";
import { buildRounds, type RoundMessage } from "./rounds";

/* ------------------------------------------------------------------ L2 */

describe("L2 · 协议这一层认 reasoning", () => {
  /**
   * `pydantic_ai.ui.ag_ui` 过了 `REASONING_VERSION = (0, 1, 13)` 之后发的是
   * `REASONING_*`（PRD §1.3）。两侧对不上的话，后端发出来的事件在前端会被当成
   * 未知事件丢掉——那正是「思考到不了前端」的第一种死法。
   */
  it("EventType 里 REASONING_* 一族齐全", () => {
    expect(EventType.REASONING_START).toBe("REASONING_START");
    expect(EventType.REASONING_MESSAGE_START).toBe("REASONING_MESSAGE_START");
    expect(EventType.REASONING_MESSAGE_CONTENT).toBe("REASONING_MESSAGE_CONTENT");
    expect(EventType.REASONING_MESSAGE_END).toBe("REASONING_MESSAGE_END");
    expect(EventType.REASONING_END).toBe("REASONING_END");
  });
});

/* ------------------------------------------------------------------ L3 */

describe("L3 · 快照路：fromAgUiMessages 把 reasoning 转成片段", () => {
  /**
   * 这条**只覆盖 `MESSAGES_SNAPSHOT` 那条路**：`fromAgUiMessages` 在
   * `@assistant-ui/react-ag-ui@0.0.57` 里只有一个调用点，
   * `runtime/AgUiThreadRuntimeCore.js:1075`，在 `importMessagesSnapshot()` 里，
   * 而那个函数只由 `MESSAGES_SNAPSHOT` 事件触发（同文件 :965）。
   *
   * 我们后端走的是流式事件，不是快照——流式那条路见下面的 L3/L4。
   */
  it("一条 role: reasoning 的消息出来是 { type: 'reasoning', text }", () => {
    const converted = fromAgUiMessages([
      { id: "r1", role: "reasoning", content: "先看第三章写了什么" },
    ]);

    expect(converted).toHaveLength(1);
    expect(converted[0].role).toBe("assistant");
    expect(converted[0].content).toEqual([
      { type: "reasoning", text: "先看第三章写了什么" },
    ]);
  });

  /**
   * `showThinking` 默认 `true` 是 PRD §1.3 的一环。只断言「不传就出来了」证不了
   * 默认值——一个把 reasoning 无条件透传的实现也会绿。传 `false` 让它消失，才说明
   * 那个开关真的在管这件事、而默认值站在我们这边。
   */
  it("showThinking 默认 true；显式关掉才丢", () => {
    const message = { id: "r1", role: "reasoning", content: "想了想" };

    expect(fromAgUiMessages([message], { showThinking: false })).toEqual([]);
    expect(fromAgUiMessages([message], { showThinking: true })).toHaveLength(1);
    expect(fromAgUiMessages([message])).toHaveLength(1);
  });
});

/* --------------------------------------------------------------- L3/L4 */

/** 按脚本发事件的假 agent：不连网络、不连模型，只把给定的事件按序推出去。 */
class ScriptedAgent extends AbstractAgent {
  constructor(private readonly script: readonly Record<string, unknown>[]) {
    super();
  }

  run(input: { threadId: string; runId: string }): Observable<never> {
    return new Observable((subscriber) => {
      subscriber.next({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      } as never);
      for (const event of this.script) subscriber.next(event as never);
      subscriber.next({
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      } as never);
      subscriber.complete();
    }) as Observable<never>;
  }
}

/**
 * 一轮里先想、再答。`REASONING_*` 与 `TEXT_MESSAGE_*` 的先后就是「作者要看的那条
 * 信息」（PRD §2）——顺序在这里是被测的东西，不是布景。
 *
 * 事件序列**照抄我们后端真发的那一串**，不是自己编的：
 * `pydantic_ai/ui/ag_ui/_thinking_0_13.py:38-41`（start / message-start / content）
 * 与 `:78-88`（message-end / end）。编一串「看起来像」的事件测出来的绿，证不了
 * 我们这条链——真序列里少一个 `REASONING_MESSAGE_START`，思考就到不了。
 */
const REASONING_MESSAGE_ID = "r1";

const THINK_THEN_ANSWER = [
  { type: EventType.REASONING_START, messageId: REASONING_MESSAGE_ID },
  {
    type: EventType.REASONING_MESSAGE_START,
    messageId: REASONING_MESSAGE_ID,
    role: "reasoning",
  },
  {
    type: EventType.REASONING_MESSAGE_CONTENT,
    messageId: REASONING_MESSAGE_ID,
    delta: "先看第三章",
  },
  { type: EventType.REASONING_MESSAGE_END, messageId: REASONING_MESSAGE_ID },
  { type: EventType.REASONING_END, messageId: REASONING_MESSAGE_ID },
  { type: EventType.TEXT_MESSAGE_START, messageId: "m1", role: "assistant" },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "第三章讲的是" },
  { type: EventType.TEXT_MESSAGE_END, messageId: "m1" },
] as const;

/** 跑一轮，把 runtime 手里的消息原样交出来。 */
async function runOneTurn(
  script: readonly Record<string, unknown>[],
): Promise<readonly RoundMessage[]> {
  let runtime: ReturnType<typeof useAgUiRuntime> | null = null;

  function Harness() {
    runtime = useAgUiRuntime({ agent: new ScriptedAgent(script) });
    return null;
  }

  render(<Harness />);
  const active = runtime as unknown as ReturnType<typeof useAgUiRuntime>;

  await act(async () => {
    await active.thread.append({
      role: "user",
      content: [{ type: "text", text: "第三章讲什么？" }],
    });
  });

  return active.thread.getState().messages as unknown as readonly RoundMessage[];
}

describe("L3/L4 · 流式路：REASONING_* 事件走到 message.content", () => {
  /**
   * 这是**活的那条路**（PRD §1.3 表里的「活的」）：事件流 → `RunAggregator` →
   * assistant 消息。断言的形状是「思考段和文本段在同一条 assistant 消息的
   * `content` 里、按发生序」——波 2 的 `segmentsOf` 要照着它写，波 4 的交错渲染
   * 靠的就是这个序。
   */
  it("思考段与文本段同处一条 assistant 消息，且按发生序", async () => {
    const messages = await runOneTurn([...THINK_THEN_ANSWER]);

    const assistant = messages.find((message) => message.role === "assistant");
    expect(assistant).toBeDefined();

    const kinds = assistant!.content.map((part) => part.type);
    expect(kinds).toEqual(["reasoning", "text"]);

    const [reasoning, text] = assistant!.content as readonly {
      type: string;
      text: string;
    }[];
    expect(reasoning.text).toBe("先看第三章");
    expect(text.text).toBe("第三章讲的是");
  });

  /**
   * L4 的下半截，也是这一波要坐实的那句话：**东西到了，是我们自己扔的。**
   *
   * 同一条消息交给今天的 `buildRounds`，思考不在 `answer` 里、也不在 `tools` 里。
   * 这条测试钉的是**今天的行为**——波 2 认了 `reasoning` 之后它要跟着改，
   * 改的理由就是这段注释（和 `rounds.test.ts` 里那条一样，见 PRD §4 判据 4）。
   */
  it("到了前端，然后被 buildRounds 扔掉", async () => {
    const messages = await runOneTurn([...THINK_THEN_ANSWER]);

    // 先钉住「它确实在手上」。少了这一句，下面那三条断言在思考**根本没到**的
    // 情况下也会绿——那时它证的是「没有的东西找不到」，不是「我们扔了」。
    const assistant = messages.find((message) => message.role === "assistant");
    expect(assistant!.content.map((part) => part.type)).toContain("reasoning");

    const rounds = buildRounds(messages);

    expect(rounds).toHaveLength(1);
    expect(rounds[0].answer).toBe("第三章讲的是");
    expect(rounds[0].answer).not.toContain("先看第三章");
    expect(rounds[0].tools).toEqual([]);
  });
});
