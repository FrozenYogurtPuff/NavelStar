/**
 * 把一条脉络摊成「轮」——作者问的一句、本轮的上下文清单、agent 这一轮调过的
 * 工具、以及回答。
 *
 * 为什么不直接照着 assistant-ui 的消息列表画：`08-14` PRD:242-243 承诺的是
 * 「作者事后能完整看到 agent 还自己去看了什么」，那是**按轮**给的承诺，而消息
 * 列表里一轮会散成 1 条 user + 1 条 assistant + n 条 tool。分轮这件事本身要能
 * 单独验，所以它是这里的纯函数，不是组件里的一段 JSX。
 *
 * 上下文清单不在消息里：它走请求体的 `forwardedProps.contextText`，模型看得见、
 * 库里存了一份，但不会作为一条消息回到客户端。所以清单按**位置**配进来——第 n
 * 次发送对应第 n 轮，一次发送就是一轮。
 */

/**
 * 消息与消息片段的结构性形状。
 *
 * 刻意不 import assistant-ui 的类型：这一层要能在没有组件、没有 runtime 的情况
 * 下测。真类型对不对得上由 `contract.ts` 在编译期盯着——那边一改名，`npm run
 * typecheck` 就红，而不是这里静默地少画几个工具。
 */
export type RoundMessagePart = { readonly type: string };

export type RoundMessage = {
  readonly role: string;
  readonly content: readonly RoundMessagePart[];
  readonly status?: { readonly type: string } | undefined;
};

export type ToolTrace = {
  readonly id: string;
  readonly name: string;
  /** 模型送进去的参数，原样的 JSON 文本。 */
  readonly args: string;
  /** 工具返回；`null` 表示这一次还没回来。 */
  readonly result: string | null;
};

export type Round = {
  readonly id: string;
  /** 作者这一轮说的话。 */
  readonly question: string;
  /**
   * 本轮开场上下文清单的原文；`null` 表示这一轮的清单不在手上（重开之后从库
   * 里读回来的轮次，若服务端没给这一项）。**`null` 和空串不是一回事**：空串是
   * 「这一轮没带清单」，`null` 是「不知道带了什么」。
   */
  readonly contextText: string | null;
  readonly tools: readonly ToolTrace[];
  readonly answer: string;
  /**
   * 这一轮的回答**读不出来**（不是「agent 没说话」）。
   *
   * 只可能出现在从作品包里读回来的轮次上：那一轮的消息是用更新 schema 写下的，
   * 这一版解不动。服务端此时给的 `answer` 是空串——**空串在界面上和「他那轮什么
   * 都没说」长得一模一样**，而这两件事对作者的意义完全相反。所以要有这一位，
   * 让界面能把话说明白。
   *
   * 本次会话里发生的轮次永远是 `false`：那些消息是刚刚流过来的，没有解不动的余地。
   */
  readonly answerUnavailable: boolean;
  /** 这一轮还在跑。 */
  readonly running: boolean;
  /** 本次会话里发生的，还是重开之后从作品包里读回来的。 */
  readonly source: "live" | "stored";
};

function isTextPart(part: RoundMessagePart): part is RoundMessagePart & { text: string } {
  return part.type === "text" && typeof (part as { text?: unknown }).text === "string";
}

function isToolCallPart(
  part: RoundMessagePart,
): part is RoundMessagePart & {
  toolCallId: string;
  toolName: string;
  argsText?: unknown;
  result?: unknown;
} {
  const candidate = part as { toolCallId?: unknown; toolName?: unknown };
  return (
    part.type === "tool-call" &&
    typeof candidate.toolCallId === "string" &&
    typeof candidate.toolName === "string"
  );
}

/** 工具返回可能是对象也可能已经是字符串；两种都要能读出来给作者看。 */
function renderToolValue(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function textOf(message: RoundMessage): string {
  return message.content
    .filter(isTextPart)
    .map((part) => part.text)
    .join("");
}

function toolsOf(message: RoundMessage): ToolTrace[] {
  return message.content.filter(isToolCallPart).map((part) => ({
    id: part.toolCallId,
    name: part.toolName,
    args: typeof part.argsText === "string" ? part.argsText : "",
    result: renderToolValue(part.result),
  }));
}

/**
 * @param messages     当前脉络的消息，按发生顺序。
 * @param contextTexts 第 n 次发送时送出的清单原文，按发送顺序。少于轮数时，
 *                     多出来的那些轮的 `contextText` 是 `null`（不知道），不是
 *                     空串（没带）。
 */
export function buildRounds(
  messages: readonly RoundMessage[],
  contextTexts: readonly string[] = [],
): Round[] {
  const rounds: Round[] = [];
  let question = "";
  let answer = "";
  let tools: ToolTrace[] = [];
  let running = false;
  let open = false;

  const close = () => {
    if (!open) return;
    const index = rounds.length;
    rounds.push({
      id: `live-${index}`,
      question,
      contextText: index < contextTexts.length ? contextTexts[index] : null,
      tools,
      answer,
      answerUnavailable: false,
      running,
      source: "live",
    });
    question = "";
    answer = "";
    tools = [];
    running = false;
    open = false;
  };

  for (const message of messages) {
    if (message.role === "user") {
      close();
      open = true;
      question = textOf(message);
      continue;
    }
    if (message.role !== "assistant") continue;
    // 一条没有 user 打头的 assistant 消息也要能显示出来：宁可画一轮没有问句的，
    // 也不要把 agent 说过的话吞掉。
    open = true;
    tools = [...tools, ...toolsOf(message)];
    answer += textOf(message);
    running = message.status?.type === "running";
  }
  close();

  return rounds;
}

/** 重开之后从作品包里读回来的那一段，接在本次会话产生的那些轮之前。 */
export function mergeRounds(stored: readonly Round[], live: readonly Round[]): Round[] {
  return [...stored, ...live];
}

/**
 * `GET /agent/threads/{threadId}` 的四种结果。
 *
 * `unsupported` 是**读回来的东西不认识**：响应不是 2xx / 不是 JSON / 没有
 * `rounds`。它和 `absent`（404，服务端明确说这条脉络没有过一轮）是两件事，
 * 而且**不能画成同一个样子**——一次读失败画成空脉络，作者看到的是「我上次说的
 * 话没了」，然后他会去找记录。所以这一支要在界面上说出来。
 */
export type StoredThread =
  | { readonly kind: "ok"; readonly rounds: Round[] }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly message: string }
  | { readonly kind: "unsupported" };

type StoredToolCall = { name?: unknown; args?: unknown; result?: unknown };

function storedToolTrace(value: unknown, index: number): ToolTrace | null {
  if (typeof value !== "object" || value === null) return null;
  const call = value as StoredToolCall;
  if (typeof call.name !== "string") return null;
  return {
    id: `stored-tool-${index}`,
    name: call.name,
    args: renderToolValue(call.args) ?? "",
    result: renderToolValue(call.result),
  };
}

/**
 * 解析查询点的 200 响应。
 *
 * 真实顶层是 `{threadId, focus, rounds}`（`components["schemas"]["AgentThread"]`），
 * 这里**只读 `rounds`**：焦点这一侧本来就知道——它就是我们发出去的那个——从响应
 * 里再读一遍只会多出一处可以不一致的地方，而且不一致时没有任何人有权威。
 * 键名对不对由 `contract.ts` 顶着生成的 DTO 在编译期查。
 *
 * 认不出形状返回 `unsupported` 而不是空脉络：空脉络会被画成「这条脉络还没说过
 * 话」，那是一句假话。
 */
export function parseStoredThread(payload: unknown): StoredThread {
  if (typeof payload !== "object" || payload === null) return { kind: "unsupported" };
  const rounds = (payload as { rounds?: unknown }).rounds;
  if (!Array.isArray(rounds)) return { kind: "unsupported" };
  return {
    kind: "ok",
    rounds: rounds.map((entry, index): Round => {
      const record = (typeof entry === "object" && entry !== null ? entry : {}) as {
        id?: unknown;
        userMessage?: unknown;
        contextText?: unknown;
        assistantText?: unknown;
        assistantTextUnavailable?: unknown;
        toolCalls?: unknown;
      };
      const toolCalls = Array.isArray(record.toolCalls) ? record.toolCalls : [];
      return {
        id: typeof record.id === "string" ? record.id : `stored-${index}`,
        question: typeof record.userMessage === "string" ? record.userMessage : "",
        contextText: typeof record.contextText === "string" ? record.contextText : null,
        tools: toolCalls
          .map((call, callIndex) => storedToolTrace(call, callIndex))
          .filter((trace): trace is ToolTrace => trace !== null),
        answer: typeof record.assistantText === "string" ? record.assistantText : "",
        // 只有服务端明说读不出来才是读不出来。字段缺了（旧包、或者哪天形状变
        // 了）按「读得出来」算——把一段正常的回答标成「读不出来」，作者会去查一
        // 个根本不存在的损坏。
        answerUnavailable: record.assistantTextUnavailable === true,
        running: false,
        source: "stored",
      };
    }),
  };
}
