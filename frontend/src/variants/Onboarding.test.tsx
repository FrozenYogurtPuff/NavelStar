import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { emptyWork } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import type { Surface } from "../types";
import { VariantA } from "./VariantA";

/**
 * 起名（AC2）与建线（AC3）。
 *
 * 两条判据放在一个文件里，是因为它们问的是**同一件事的两个面**——一个刚建出来
 * 的空包，作者按下去有没有东西真的发生。AC1（插入位一个请求都不发）留在
 * `VariantA.test.tsx`：那条问的是计划页那个插入位的写入边界，不是开工引导。
 */

/** 写入排在队列里发，所以断言之前要把队列跑完。同 `session.test.tsx:380`。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

/** 默认写入桩本身就是一个 `vi.fn`（`test-setup.ts`），发过什么直接从它身上读。 */
function requestsTo(path: string) {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.map(([input, init]) => ({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    }))
    .filter((sent) => sent.url.includes(path));
}

/**
 * 打开一个空包。
 *
 * 会话按引用取：`useSession()` 每次渲染换一个新对象，交互之后要读的是**当时**
 * 那一个，不是第一次渲染留下的快照。
 */
function openEmpty(surface: Surface) {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  render(
    <SessionProvider work={emptyWork} initialSurface={surface}>
      <Capture />
      <VariantA />
    </SessionProvider>,
  );
  return () => {
    if (seen.current === null) throw new Error("session missing");
    return seen.current;
  };
}

describe("空包开工引导", () => {
  /**
   * AC2。盯的是**发出去的那一发**：只改本地 state 的实现在屏幕上和这个一模一样，
   * 区别只在有没有一个 `PATCH /work` 出去过。
   */
  it("renames the work over the wire, not just on screen", async () => {
    const session = openEmpty("plan");

    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    fireEvent.change(screen.getByRole("textbox", { name: "作品名" }), {
      target: { value: "青绫记" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "作品名" }), {
      key: "Enter",
    });
    await settleWrites();

    expect(requestsTo("/work")).toEqual([
      { url: "/api/work", method: "PATCH", body: { title: "青绫记" } },
    ]);
    expect(session().planWork.title).toBe("青绫记");
  });

  /**
   * AC3。两半缺一不可：建出来的线要发得出去，**并且当场就是选中的那一条**。
   * 不切过去的话，作者建完一条线，屏幕上什么都没变——和没建是同一个样子。
   */
  it("creates a story line and selects it", async () => {
    const session = openEmpty("plan");

    fireEvent.change(screen.getByRole("textbox", { name: "新建故事线" }), {
      target: { value: "主线" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "新建故事线" }), {
      key: "Enter",
    });
    await settleWrites();

    const sent = requestsTo("/story-lines");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].body).toEqual({
      id: expect.any(String),
      position: 0,
      title: "主线",
      color: expect.any(String),
    });
    // 建完切过去。这一句红了就说明「新建」只做了一半。
    expect(session().lineId).toBe(sent[0].body.id);
  });
});
