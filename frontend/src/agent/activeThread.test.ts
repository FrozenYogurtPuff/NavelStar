import { describe, expect, it } from "vitest";
import { newThreadId } from "./activeThread";
import { threadIdForFocus, type AgentFocus } from "./focus";

const C3: AgentFocus = { kind: "chapter", id: "c3" };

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

/*
  ~~`describe("打开一章接着哪一条")` 三条（目录里这一章最后说过话的那条 / 一条都没有退回旧形状 /
  目录读不回来退回旧形状）~~ —— **删**，连同它们测的 `resolveThreadId`（⑤-3c，2026-09-17）。

  **不是为了变绿抹掉的**：这三条问的都是「开页自动认哪一条」，而作者 2026-09-16 说的是「停在历史
  列表上，你自己点」，2026-09-17 又说了一遍「打开后默认显示协作消息列表」——自动认这件事整个没了
  （`design.md` §14 表最后一行）。开页改成钉一条当场 mint 的空对话、停在目录，守卫在
  `continuation-flow.test.tsx`「后端记着的是目录……第一句不落进目录里任何一行」（~~「重开之后停在目录、什么都没钉，第一句开了一条新的」~~：单 32 作者 11-10 推翻了「重开停在目录」，重开回到上次开着的那一条，那一条改写成「后端记着的是目录」那一半）。单 32 以后开页回的是**后端记着的那一条**（`api/openThread.ts`），不是按章去认——「按章自动认」照旧没了。

  `summary()` 那个夹具跟着它们一起删：上面「新对话的 id」三条不用目录。
*/

/*
  ~~`describe("钉子只管一次到访")`（`activeThreadFor`：钉的是这一章才作数、换到别的章就不作数）~~
  —— **删**，连同它测的那个函数（⑤-3b，2026-09-17）。

  **不是为了变绿抹掉的**：对话不再属于任何章之后，那个函数的全部内容就是一次恒真的比较；而
  「换到别的章就不作数」这件事本身被作者的接续规则第三条推翻了——「换了章、但离上一句没超过
  超时时间，还是这一条」，钉子要是按章失效，换一章光标一落对话就已经换掉了，规则连判的机会
  都没有。换章之后接着哪一条，现在由 `continuation.ts` 在**发问那一刻**判，守卫在
  `continuation.test.ts` 与 `continuation-flow.test.tsx`。单 32（作者 11-10）以后连「跨章 + 超时」那一条也删了：开着哪一条就进哪一条，
  换章、隔多久都不换——钉子按章失效更站不住。
*/
