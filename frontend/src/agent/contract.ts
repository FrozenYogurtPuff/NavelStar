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
    readonly userMessage: string;
    readonly contextText: string;
    readonly assistantText: string;
    readonly assistantTextUnavailable: boolean;
    readonly toolCalls: readonly {
      readonly name: string;
      readonly args: unknown;
      readonly result: unknown;
    }[];
  }[];
};

export type _StoredThreadFits = Assert<
  components["schemas"]["AgentThread"] extends StoredThreadShape ? true : false
>;
