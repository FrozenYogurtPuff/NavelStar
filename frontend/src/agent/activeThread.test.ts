import { describe, expect, it } from "vitest";
import { newThreadId, resolveThreadId } from "./activeThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import type { ThreadSummary } from "./transport";

const C3: AgentFocus = { kind: "chapter", id: "c3" };

function summary(threadId: string, chapterId: string | null): ThreadSummary {
  return { threadId, chapterId, updatedAt: "", roundCount: 1, firstMessage: null };
}

/**
 * 「＋ 新对话」那条 id 的三条硬约束（`activeThread.ts` 的 `newThreadId`）。
 *
 * - ASCII：它进 `x-agent-thread-id` header，`fetch` 只收 ByteString。
 * - 没有 `/`：`GET /agent/threads/{thread_id}` 不是 `:path` 参数，`%2F` 解码之后路由对
 *   不上。
 * - 同一章两次不撞。
 *
 * `[\x21-\x7e]` 是「可见的 ASCII，不含空格」——header 值里混一个空白也是麻烦。
 */
describe("新对话的 id", () => {
  it("旧形状打头，全是可见 ASCII，没有 `/`", () => {
    const id = newThreadId(C3);
    expect(id.startsWith(`${threadIdForFocus(C3)}~`)).toBe(true);
    expect(id).toMatch(/^[\x21-\x7e]+$/);
    expect(id).not.toContain("/");
  });

  it("章 id 自己带 `/` 和中文也一样——前半截早被 `encodeURIComponent` 编过", () => {
    const id = newThreadId({ kind: "chapter", id: "卷一/第三章" });
    expect(id).toMatch(/^[\x21-\x7e]+$/);
    expect(id).not.toContain("/");
  });

  it("同一章连着两次不撞", () => {
    expect(newThreadId(C3)).not.toBe(newThreadId(C3));
  });
});

describe("打开一章接着哪一条", () => {
  it("目录里这一章的第一条——服务端已经按最后说话时间倒着排好了", () => {
    const list = {
      kind: "ok" as const,
      threads: [
        summary("chapter:c1", "c1"),
        summary("chapter:c3~b", "c3"),
        summary("chapter:c3", "c3"),
      ],
    };
    expect(resolveThreadId(list, C3)).toBe("chapter:c3~b");
  });

  it("这一章一条都没有：旧形状那一条", () => {
    const list = { kind: "ok" as const, threads: [summary("chapter:c1", "c1")] };
    expect(resolveThreadId(list, C3)).toBe("chapter:c3");
  });

  it("目录读不回来：旧形状那一条，不是「不知道」", () => {
    expect(resolveThreadId({ kind: "unsupported" }, C3)).toBe("chapter:c3");
  });
});

/*
  ~~`describe("钉子只管一次到访")`（`activeThreadFor`：钉的是这一章才作数、换到别的章就不作数）~~
  —— **删**，连同它测的那个函数（⑤-3b，2026-09-17）。

  **不是为了变绿抹掉的**：对话不再属于任何章之后，那个函数的全部内容就是一次恒真的比较；而
  「换到别的章就不作数」这件事本身被作者的接续规则第三条推翻了——「换了章、但离上一句没超过
  超时时间，还是这一条」，钉子要是按章失效，换一章光标一落对话就已经换掉了，规则连判的机会
  都没有。换章之后接着哪一条，现在由 `continuation.ts` 在**发问那一刻**判，守卫在
  `continuation.test.ts` 与 `continuation-flow.test.tsx`。
*/
