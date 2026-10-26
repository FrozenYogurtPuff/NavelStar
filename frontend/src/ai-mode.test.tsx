import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiMode, AiModeState, AiModeWrite } from "./api/aiMode";
import type { LockRef } from "./types";

/**
 * 三个模式（作者 10-26，单子 order-fe-ai-modes）的会话那一格：书里存的那一档，写走会话写入槽（`PUT /ai-mode`），先乐观改、失败放回去、照写入失败那一套报；
 * 换档不碰各条锁（`planWork.locks` 一把不多一把不少）。~~全局锁定（只读模式）那一格~~（作者 10-21，`PUT /global-lock`）。
 *
 * 桩的是 `putAiMode` 这一个（e2e README 第 1 条不许在 e2e 里拦请求）；回包由测试攥着，在途那一拍问得到。界面上那个下拉在 `agent/ai-modes.test.tsx`，
 * 走真后端的在 e2e。
 */
const put = vi.hoisted(() => vi.fn<(mode: AiMode) => Promise<AiModeWrite>>());
vi.mock("./api/aiMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/aiMode")>()),
  putAiMode: put,
}));

import { setAutoRunning } from "./agent/autoMode";
import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";

function held() {
  let answer: (result: AiModeWrite) => void = () => {};
  put.mockImplementationOnce(() => new Promise<AiModeWrite>((resolve) => (answer = resolve)));
  return (result: AiModeWrite) => act(() => answer(result));
}

const chapterLock: LockRef = { kind: "chapter", id: "c3", versionKey: null };
const AT = "2026-10-27T10:00:00+00:00";
const state = (mode: AiMode, editMode: AiModeState["editMode"], updatedAt: string | null = AT): AiModeState => ({ mode, editMode, updatedAt });

function open(aiMode: AiModeState): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={{ ...work, locks: [chapterLock] }} aiMode={aiMode}>
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

afterEach(() => {
  put.mockReset();
  act(() => setAutoRunning(false));
});

describe("书里存的那一档", () => {
  it("换到只读锁定：乐观先换，写成了就留着；只读锁定管用；记一笔换档（时刻是后端回的那一刻）；各条锁一把不动", async () => {
    const answer = held();
    const session = open(state("review", "review", null));
    expect(session().aiMode.mode).toBe("review");
    expect(session().globalLock).toBe(false);
    act(() => session().setAiMode("readonly"));
    expect(session().aiMode.mode).toBe("readonly");
    expect(session().globalLock).toBe(true);
    await waitFor(() => expect(put).toHaveBeenCalledWith("readonly"));
    answer({ ok: true, state: state("readonly", "review") });
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    expect(session().aiMode.mode).toBe("readonly");
    expect(session().writeError).toBeNull();
    expect(session().modeChanges).toEqual([{ at: AT, from: "review", to: "readonly" }]);
    expect(session().planWork.locks).toEqual([chapterLock]);
  });

  it("没写成（回 500）：放回原来那一档，照写入失败那一套报出来；不记换档；各条锁一把不动", async () => {
    const answer = held();
    const session = open(state("review", "review", null));
    act(() => session().setAiMode("continuous"));
    expect(session().aiMode).toMatchObject({ mode: "continuous", editMode: "continuous" });
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    answer({ ok: false, failure: { kind: "internal_error", detail: "服务端 500" } });
    await waitFor(() => expect(session().aiMode.mode).toBe("review"));
    expect(session().aiMode.editMode).toBe("review");
    expect(session().writeError).toContain("AI 模式");
    expect(session().modeChanges).toEqual([]);
    expect(session().planWork.locks).toEqual([chapterLock]);
  });

  it("载入时就是只读锁定：一开始就管用；换到连贯修改，「允许修改」的子选项跟着记成连贯", async () => {
    const answer = held();
    const session = open(state("readonly", "review"));
    expect(session().globalLock).toBe(true);
    act(() => session().setAiMode("continuous"));
    expect(session().aiMode).toMatchObject({ mode: "continuous", editMode: "continuous" });
    expect(session().globalLock).toBe(false);
    await waitFor(() => expect(put).toHaveBeenCalledWith("continuous"));
    answer({ ok: true, state: state("continuous", "continuous") });
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    expect(session().writeError).toBeNull();
  });

  it("换到只读锁定不动「允许修改」的子选项：从连贯换过去，再直接点「允许修改」还是连贯", async () => {
    const answer = held();
    const session = open(state("continuous", "continuous"));
    act(() => session().setAiMode("readonly"));
    expect(session().aiMode).toMatchObject({ mode: "readonly", editMode: "continuous" });
    await waitFor(() => expect(put).toHaveBeenCalledWith("readonly"));
    answer({ ok: true, state: state("readonly", "continuous") });
    await waitFor(() => expect(session().saveStatus).not.toBe("saving"));
    expect(session().aiMode.editMode).toBe("continuous");
  });

  it("同一档再选一次：一个请求都不发、不记换档", async () => {
    const session = open(state("review", "review"));
    act(() => session().setAiMode("review"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(put).not.toHaveBeenCalled();
    expect(session().modeChanges).toEqual([]);
  });

  it("只读锁定的书、全自动模式在跑：只读锁定不管用（后端照连贯修改放行，替身照样能按「应用」）；停了又管用，书里那一档一直没动", () => {
    const session = open(state("readonly", "review"));
    expect(session().globalLock).toBe(true);
    act(() => setAutoRunning(true));
    expect(session().globalLock).toBe(false);
    expect(session().aiMode.mode).toBe("readonly");
    act(() => setAutoRunning(false));
    expect(session().globalLock).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });
});
