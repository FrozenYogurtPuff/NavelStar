import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LockToggleResult } from "../api/writes";
import type { LockRef, Work } from "../types";

/**
 * 锁定（作者 10-21）：点锁那一下没写成（`POST /locks/toggle` 回 500 之类）。返修单 order-fe-locks-ui-followup 第 3 条：那颗锁回到点之前的样子，
 * 不卡在「在途」那一态（`lockPending` 清掉）；照写入失败那一套报出来（`session.writeError`）；显式锁一把不多一把不少。
 *
 * 桩的是 `postLockToggle` 这一个（e2e README 第 1 条不许在 e2e 里拦请求，所以放在 vitest 里）；回包由测试攥着，在途那一拍问得到。
 */
const toggle = vi.hoisted(() => vi.fn<(body: LockRef) => Promise<LockToggleResult>>());
vi.mock("../api/writes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/writes")>()),
  postLockToggle: toggle,
}));

import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { LockToggle } from "./LockToggle";

/** 回包攥在手里：`answer(...)` 了才落定。 */
function held() {
  let answer: (result: LockToggleResult) => void = () => {};
  toggle.mockImplementationOnce(() => new Promise<LockToggleResult>((resolve) => (answer = resolve)));
  return (result: LockToggleResult) => act(() => answer(result));
}

const FAILED: LockToggleResult = { ok: false, failure: { kind: "internal_error", detail: "服务端 500" } };
const chapterLock: LockRef = { kind: "chapter", id: "c3", versionKey: null };

function open(book: Work): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={book}>
      <Probe />
      <LockToggle target={{ kind: "chapter", id: "c3" }} />
      <LockToggle target={{ kind: "beat", id: "b5" }} />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const lock = (key: string) => {
  const found = document.querySelector<HTMLButtonElement>(`[data-lock-target="${key}"]`);
  if (found === null) throw new Error(`没有 ${key} 那颗锁`);
  return found;
};

describe("点锁失败：回到点之前的样子，报写入失败", () => {
  it("没锁的那一章：在途时画成锁着；500 回来 → 回到没锁、不再在途，writeError 有话，显式锁照旧一把没有", async () => {
    toggle.mockReset();
    const answer = held();
    const session = open({ ...work, locks: [] });
    expect(lock("chapter:c3")).toHaveAttribute("data-lock", "none");

    fireEvent.click(lock("chapter:c3"));
    await waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    expect(toggle).toHaveBeenCalledWith({ kind: "chapter", id: "c3", versionKey: null });
    // 在途：照点完的样子画（乐观），带 aria-busy。
    expect(lock("chapter:c3")).toHaveAttribute("data-lock", "own");
    expect(lock("chapter:c3")).toHaveAttribute("aria-busy", "true");

    answer(FAILED);
    await waitFor(() => expect(lock("chapter:c3")).not.toHaveAttribute("aria-busy"));
    expect(lock("chapter:c3")).toHaveAttribute("data-lock", "none");
    expect(lock("chapter:c3")).toHaveAttribute("aria-pressed", "false");
    expect(session().lockPending).toEqual({});
    expect(session().planWork.locks).toEqual([]);
    expect(session().writeError).not.toBeNull();
    expect(session().writeError).toContain("锁定");
  });

  it("继承来的那个节拍：在途时画成没锁；500 回来 → 回到继承来的锁，章那一把还在", async () => {
    toggle.mockReset();
    const answer = held();
    const session = open({ ...work, locks: [chapterLock] });
    expect(lock("beat:b5")).toHaveAttribute("data-lock", "inherited");

    fireEvent.click(lock("beat:b5"));
    await waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    expect(lock("beat:b5")).toHaveAttribute("data-lock", "none");
    expect(lock("beat:b5")).toHaveAttribute("aria-busy", "true");

    answer(FAILED);
    await waitFor(() => expect(lock("beat:b5")).not.toHaveAttribute("aria-busy"));
    expect(lock("beat:b5")).toHaveAttribute("data-lock", "inherited");
    expect(lock("beat:b5")).toHaveAttribute("aria-pressed", "true");
    expect(lock("chapter:c3")).toHaveAttribute("data-lock", "own");
    expect(session().lockPending).toEqual({});
    expect(session().planWork.locks).toEqual([chapterLock]);
    expect(session().writeError).not.toBeNull();
  });

  it("对照：写成了 → 照回包那一份显式锁重画，不再在途，没有失败那句话", async () => {
    toggle.mockReset();
    const answer = held();
    const session = open({ ...work, locks: [] });
    fireEvent.click(lock("chapter:c3"));
    await waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));

    answer({ ok: true, revision: work.revision + 1, locks: [chapterLock] });
    await waitFor(() => expect(lock("chapter:c3")).not.toHaveAttribute("aria-busy"));
    expect(lock("chapter:c3")).toHaveAttribute("data-lock", "own");
    expect(lock("beat:b5")).toHaveAttribute("data-lock", "inherited");
    expect(session().lockPending).toEqual({});
    expect(session().planWork.locks).toEqual([chapterLock]);
    expect(session().writeError).toBeNull();
    // 屏幕上那两颗都是真的按钮、按得到。
    expect(screen.getAllByRole("button", { pressed: true })).toHaveLength(2);
  });
});
