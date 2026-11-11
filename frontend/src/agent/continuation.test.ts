import { describe, expect, it } from "vitest";
import * as continuation from "./continuation";
import { continuationFor } from "./continuation";

/**
 * ⑤ 的接续规则（`continuation.ts`），单 32（作者 11-10）以后只剩一条：**眼下开着哪一条，就进哪一条**；只有停在对话目录上、或者开着一条还没说过话
 * 的新对话时另起。判定层一条 React 都不含，所以这些用例一个都不用渲染。
 *
 * 「整条路真的按它走了没有」是另一族，在 `continuation-flow.test.tsx`，判据落在真的出到线上的 `x-agent-thread-id` 上——界面上「换了条对话」和
 * 「发给了别处」长得一模一样。
 *
 * ~~跨章、超时、开关那一族（规则三到五、「恰好等于超时」「超时填 0」「时刻在未来」「时刻读不出来」、设置里读回来的分钟数）~~——单 32 把「跨章 + 超时
 * 另开」整条删了，那几条断言的就是被删的行为，连同测试名一起拿掉，不留碰巧绿的旧名字。
 */

describe("这一句进哪条对话", () => {
  it("开着一条说过话的对话：接着这一条", () => {
    expect(continuationFor({ inThread: true })).toBe("continue");
  });

  it("停在对话目录上（或者开着一条还没说过话的新对话）：另起一条", () => {
    expect(continuationFor({ inThread: false })).toBe("new");
  });

  it("判定只收「在不在一条对话里」：不再收上一轮的章、时刻和设置（单 32 删了「跨章 + 超时另开」）", () => {
    // 塞进旧那几格也一样判：换了章、隔了一年，开着这一条就还是这一条。类型上那几格已经没有了，这里绕过类型塞进去，问的是实现也不读它们。
    const stale = { inThread: true, lastChapterId: "c2", chapterId: "c1", lastAskedAt: "2025-01-01T00:00:00.000Z", now: new Date("2026-11-10T12:00:00.000Z"), settings: { timeoutMinutes: 0, newThreadOnCrossChapterTimeout: true } };
    expect(continuationFor(stale as Parameters<typeof continuationFor>[0])).toBe("continue");
    // 设置那一族（默认值、夹分钟数）从这个模块里拿掉了。
    expect(Object.keys(continuation).sort()).toEqual(["continuationFor"]);
  });
});
