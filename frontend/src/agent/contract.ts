import type { ThreadMessage, ToolCallMessagePart } from "@assistant-ui/react";
import type { components } from "../api/schema";
import type { RoundMessage } from "./rounds";

/**
 * `rounds.ts` 用的是结构性的形状，不是 assistant-ui 的类型——那一层要能在没有
 * 组件、没有 runtime 的情况下测。
 *
 * 代价是分轮那段代码认字段靠 `part.type === "tool-call"` 和 `toolName`：上游把
 * 字段改个名，那些判断会**一条都不匹配**，于是每一轮的工具列表静默地空掉，
 * 一个报错都没有——正是 `can-this-check-fail.md` 里那个形状。
 *
 * 所以这里在编译期把两边钉住。上游改名，`npm run typecheck` 红；不改名，这个
 * 文件不产生任何运行时代码（只有 type import）。
 *
 * 能证伪：把 `ToolCallLike` 的 `toolName` 改成 `toolname`，typecheck 必须红。
 */
type Assert<T extends true> = T;

/** `rounds.ts` 的 `isToolCallPart` 认的那几个字段。 */
type ToolCallLike = {
  readonly type: "tool-call";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly argsText: string;
};

type TextLike = {
  readonly type: "text";
  readonly text: string;
};

/**
 * `rounds.ts` 的 `isReasoningPart` 认的那两个字段。
 *
 * 这一条比上面两条更要紧。`@assistant-ui/react-ag-ui` 把 `REASONING_*` 事件转成
 * `{type:"reasoning", text}` 是**它的**实现细节（`run-aggregator.js:487-489`）：
 * 它哪天改个名，我们这边不会报错，只会**又开始静默地丢思考**——正是这个任务在
 * 修的那个失效，一模一样地回来一次。钉住之后，那天是 `npm run typecheck` 红。
 *
 * `[…] extends [never]` 那一层不是绕远路，是这条守卫**唯一守得住的地方**：
 * 上游把 `"reasoning"` 改名之后 `Extract` 出来是 `never`，而 `never extends
 * ReasoningLike` 恒为 `true` —— 不先把 `never` 挡掉，这条断言在它该红的那一天
 * 正好是绿的。
 *
 * 能证伪：把下面的 `"reasoning"` 改成 `"reasoning_"`，typecheck 必须红。
 */
type ReasoningLike = {
  readonly type: "reasoning";
  readonly text: string;
};

type ReasoningPart = Extract<ThreadMessage["content"][number], { type: "reasoning" }>;

export type _ReasoningPartFits = Assert<
  [ReasoningPart] extends [never] ? false : ReasoningPart extends ReasoningLike ? true : false
>;

export type _ToolCallPartFits = Assert<ToolCallMessagePart extends ToolCallLike ? true : false>;

export type _TextPartFits = Assert<
  Extract<ThreadMessage["content"][number], { type: "text" }> extends TextLike ? true : false
>;

/** 整条消息也要能原样喂进 `buildRounds`，不用先转一道。 */
export type _ThreadMessageFits = Assert<ThreadMessage extends RoundMessage ? true : false>;

/**
 * `GET /agent/threads/{threadId}` 的响应形状。
 *
 * `parseStoredThread` 是按键名从 `unknown` 里挑字段的——挑不到就静默地少画一轮
 * 或者少画一次工具调用，一条报错都没有。所以那几个键名在这里对着**生成的
 * DTO**（`api:check` 保证它与后端的 OpenAPI 一致）钉一次。
 *
 * 后端把 `toolCalls` 改成 `tool_calls`、或者把 `args` 改回 `arguments`，
 * `npm run api:check` 重新生成 `schema.ts` 之后 `typecheck` 就红，
 * 而不是等到界面上「工具那一栏空了」才有人发现。
 *
 * 能证伪：把下面的 `contextText` 改成 `context_text`，typecheck 必须红。
 */
type StoredThreadShape = {
  readonly rounds: readonly {
    readonly id: string;
    readonly createdAt: string;
    /**
     * 那一轮自己的焦点。接续规则拿它判「这一句还是不是同一件事」；后端把它改名或者撤掉，
     * 表现是**跨章判定从此永远判成同章**——一条静默失效的路，所以在编译期钉住。
     *
     * 能证伪：把下面的 `focus` 改成 `focus_`，typecheck 必须红。
     */
    readonly focus: { readonly [key: string]: unknown };
    readonly userMessage: string;
    readonly contextText: string;
    readonly assistantText: string;
    readonly assistantTextUnavailable: boolean;
    readonly segments: readonly Partial<StoredSegmentShape>[];
    readonly toolCalls: readonly {
      readonly name: string;
      readonly args: unknown;
      readonly result: unknown;
    }[];
    /**
     * 那一轮当时是哪一档（三个模式，作者 10-26）：气泡上标它。后端改名，表现是**气泡上再也不标档**，一条报错都没有。
     *
     * 能证伪：把下面的 `mode` 改成 `aiMode`，typecheck 必须红。
     */
    readonly mode: "readonly" | "review" | "continuous" | "auto" | null;
  }[];
  /** 换档那几行（三个模式，作者 10-26）：后端改名，对话里那一行「从 A 换到 B」就再也不出来。能证伪：把 `modeChanges` 改成 `mode_changes`，typecheck 必须红。 */
  readonly modeChanges: readonly { readonly at: string; readonly from: string; readonly to: string }[];
};

/** `parseStoredThread` 的 `storedSegment` 从每一段里挑的那几个键。 */
type StoredSegmentShape = {
  readonly kind: "thinking" | "tool" | "text";
  readonly text: string | null;
  readonly name: string | null;
  readonly args: { readonly [key: string]: unknown } | null;
  readonly result: unknown;
};

export type _StoredThreadFits = Assert<
  components["schemas"]["AgentThread"] extends StoredThreadShape ? true : false
>;

/**
 * 段里那几个键单拎出来钉一次。这里有两处刻意的不对称，都是为了让它**咬得动**：
 *
 * 1. `StoredSegmentShape` 里的键写成**必填**。DTO 里 `text` / `name` / `args` /
 *    `result` 全是可选的（不同 kind 填不同字段），而**可选的靶子是不设防的**：
 *    照着 DTO 的可选性写，后端把 `name` 改名成 `toolName` 时源类型只是「少了一个
 *    可选字段」，照样可赋值，断言在它该红的那天绿着（试过：exit 0），界面上则是
 *    工具段全被 `storedSegment` 跳过。写成必填，改名就是「缺一个必填字段」，红。
 * 2. 源那边套一层 `Required<…>`。上一条的代价是可选性本身也会被算成不匹配，
 *    健康时也红；`Required` 只抹掉可选性，不抹掉键名——正好留下我们要查的那一半。
 *
 * 能证伪：把下面的 `name` 改成 `toolName`，typecheck 必须红。
 */
export type _StoredSegmentFits = Assert<
  Required<components["schemas"]["AgentSegment"]> extends StoredSegmentShape ? true : false
>;

/**
 * `GET /agent/threads`（协作历史那份目录）的一行。
 *
 * 和上面同一个毛病：`parseThreadList` 也是按键名从 `unknown` 里挑的，后端把
 * `firstMessage` 改成 `first_message`，界面上的表现是**每一行的首句都空着**，
 * 一条报错都没有；`roundCount` 改名则是每一行都写「0 轮」。钉在这里，那天是
 * `npm run typecheck` 红。
 *
 * `focus` 在 DTO 里是自由字典，钉不出 `kind`/`id` 来——那两个只能在
 * `parseThreadList` 里运行时认，守卫在 `collab-history.test.tsx` 那一侧。
 *
 * 能证伪：把下面的 `firstMessage` 改成 `first_message`，typecheck 必须红。
 */
type ThreadSummaryShape = {
  readonly threadId: string;
  readonly focus: { readonly [key: string]: unknown };
  readonly updatedAt: string;
  readonly roundCount: number;
  readonly firstMessage: string | null;
  // AI 起的标题（作者 11-18）：DTO 里是真可选（老前端不认也读得动），所以源那边套 `Required<…>`（同上面 `_StoredSegmentFits` 第 2 条），只查键名。
  readonly title: string | null;
  readonly titleAt: string | null;
};

export type _ThreadSummaryFits = Assert<
  Required<components["schemas"]["AgentThreadSummary"]> extends ThreadSummaryShape ? true : false
>;
