import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WriteResult } from "./api/writes";
import type { LockRef } from "./types";

/**
 * 全局锁定（只读模式）（作者 10-21，单子 order-be-review-only-mode 末尾那一节）的会话那一格：写走会话写入槽（`PUT /global-lock`），先乐观改、
 * 失败放回去、照写入失败那一套报；开 / 关都不碰各条锁（`planWork.locks` 一把不多一把不少）。
 *
 * 桩的是 `putGlobalLock` 这一个（e2e README 第 1 条不许在 e2e 里拦请求）；回包由测试攥着，在途那一拍问得到。界面上那颗开关、模型手上的工具、提议
 * 上「应用」灰不灰在 `e2e/global-lock.spec.ts` 里走真后端。
 */
const put = vi.hoisted(() => vi.fn<(body: { on: boolean }) => Promise<WriteResult>>());
vi.mock("./api/writes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/writes")>()),
  putGlobalLock: put,
}));

import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";

function held() {
  let answer: (result: WriteResult) => void = () => {};
  put.mockImplementationOnce(() => new Promise<WriteResult>((resolve) => (answer = resolve)));
  return (result: WriteResult) => act(() => answer(result));
}

const chapterLock: LockRef = { kind: "chapter", id: "c3", versionKey: null };

function open(globalLock: boolean): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={{ ...work, locks: [chapterLock] }} globalLock={globalLock}>
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

describe("全局锁定那一格", () => {
  it("开：乐观先亮，写成了就亮着；各条锁一把不动", async () => {
    put.mockReset();
    const answer = held();
    const session = open(false);
    expect(session().globalLock).toBe(false);
    act(() => session().setGlobalLock(true));
    expect(session().globalLock).toBe(true);
    await waitFor(() => expect(put).toHaveBeenCalledWith({ on: true }));
    answer({ ok: true, revision: work.revision });
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    expect(session().globalLock).toBe(true);
    expect(session().writeError).toBeNull();
    expect(session().planWork.locks).toEqual([chapterLock]);
  });

  it("没写成（回 500）：放回关着，照写入失败那一套报出来；各条锁一把不动", async () => {
    put.mockReset();
    const answer = held();
    const session = open(false);
    act(() => session().setGlobalLock(true));
    expect(session().globalLock).toBe(true);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    answer({ ok: false, failure: { kind: "internal_error", detail: "服务端 500" } });
    await waitFor(() => expect(session().globalLock).toBe(false));
    expect(session().writeError).not.toBeNull();
    expect(session().writeError).toContain("全局锁定");
    expect(session().planWork.locks).toEqual([chapterLock]);
  });

  it("载入时就开着的书：一开始就是开着；关掉写 on: false", async () => {
    put.mockReset();
    const answer = held();
    const session = open(true);
    expect(session().globalLock).toBe(true);
    act(() => session().setGlobalLock(false));
    await waitFor(() => expect(put).toHaveBeenCalledWith({ on: false }));
    answer({ ok: true, revision: work.revision });
    await waitFor(() => expect(session().globalLock).toBe(false));
    expect(session().writeError).toBeNull();
  });
});
