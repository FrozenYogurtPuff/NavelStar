import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { GLOBAL_LOCK_PROPOSAL_TITLE, LOCKED_PROPOSAL_TITLE } from "../lockView";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { LockRef } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 两样锁都碰到同一条提议时，卡上「应用」悬停说哪一句（全局锁定那一单 fe 定、CONTROL 认的：`ChangeListPanel` 的 `lockOfItem` 里「它动到的东西
 * 锁着」排在「全局锁定开着」前面）。理由：只关全局锁定它照样应用不了，该说的是「已锁定，解锁后才能应用」。
 *
 * 同一张卡、同一条提议，照作者会做的那几下真切：两样都开着 → 只关全局锁定 → 再开回来 → 只解锁那一章。每切一下先等屏幕上跟着那一下变的那一处变了
 * （底栏那颗「全局锁定」、章树上那颗锁），再问卡上那一句，不在上一拍就问。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板），网络换成桩（同 `ai-decide.test.tsx`）：锁、全局锁定都走会话那两条写（`POST /locks/toggle`、
 * `PUT /global-lock`），回包由桩照真后端的形状给。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.unstubAllGlobals();
});

const THREAD = "chapter:c3";
const CHAPTER_LOCK: LockRef = { kind: "chapter", id: "c3", versionKey: null };

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function proposal(): ChangeItemView {
  const anchor = "雨落到第三更才停";
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id: "a",
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text: "雨下到三更才歇" },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: "g-a",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

type Call = { method: string; url: string; body: Record<string, unknown> | null };

/**
 * `lockAnswer`：`POST /locks/toggle` 的回包等它放行才回（缺省当下就回）。那一下乐观的只有章树上那颗锁（`lockPending`），`planWork.locks` 要等
 * 回包到了才整份换（`session.toggleLock`）；攥着回包，这两拍就分得开。
 */
function stub(items: ChangeItemView[], lockAnswer: Promise<void> = Promise.resolve()): Call[] {
  const sets: ChangeSetView[] = [{ id: "s1", threadId: THREAD, roundId: "r1", createdAt: "2026-10-01T00:00:00Z", status: "pending" }];
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      // 点一下锁：这一单只解那一章，解完书里一把锁都没有（真后端回的是这一下之后的全书显式锁）。
      if (url.endsWith("/locks/toggle")) {
        await lockAnswer;
        return json({ revision: 2, locks: [] });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      if (url.includes("/change-items/")) return json(items[0]);
      return json({ revision: 1 });
    }),
  );
  return calls;
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={{ ...work, locks: [CHAPTER_LOCK] }} globalLock initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const apply = () => {
  const card = document.querySelector<HTMLElement>('[data-proposed-item-id="a"] li[data-fold-block]');
  if (card === null) throw new Error("对话里没有那张卡");
  return within(card).getByRole("button", { name: "应用" });
};
const globalSwitch = () => screen.getAllByRole("button", { name: "只读锁定" })[0];
const chapterLockButton = () => document.querySelector<HTMLElement>('[data-lock-target="chapter:c3"]');

describe("两样锁都碰到同一条提议：「应用」上说哪一句", () => {
  it("锁着 + 只读锁定开着说「已锁定，解锁后才能应用」；只关只读锁定还是这一句；只解锁变成「只读锁定中，关掉才能应用」", async () => {
    let answerLock: () => void = () => {};
    const calls = stub([proposal()], new Promise<void>((resolve) => (answerLock = resolve)));
    const session = open();
    await waitFor(() => expect(apply()).toBeInTheDocument());

    // 两样都开着：说锁的那一句（关全局锁定它照样应用不了）。
    expect(globalSwitch()).toHaveAttribute("aria-pressed", "true");
    expect(chapterLockButton()).toHaveAttribute("data-lock", "own");
    expect(apply()).toBeDisabled();
    expect(apply()).toHaveAttribute("title", LOCKED_PROPOSAL_TITLE);

    // 只关全局锁定：底栏那颗先变成关着、写出去了，卡上还是锁那一句。
    act(() => session().setGlobalLock(false));
    await waitFor(() => expect(globalSwitch()).toHaveAttribute("aria-pressed", "false"));
    await waitFor(() => expect(calls.some((call) => call.method === "PUT" && call.url.endsWith("/global-lock"))).toBe(true));
    expect(apply()).toBeDisabled();
    expect(apply()).toHaveAttribute("title", LOCKED_PROPOSAL_TITLE);

    // 开回来，再只解那一章：章树上那颗锁先变成没锁，卡上换成全局锁定那一句。
    act(() => session().setGlobalLock(true));
    await waitFor(() => expect(globalSwitch()).toHaveAttribute("aria-pressed", "true"));
    expect(apply()).toHaveAttribute("title", LOCKED_PROPOSAL_TITLE);
    // ~~等章树那颗锁变成 `none` 就同步读 `planWork.locks`~~（10-26 be 2b 的门槛偶发红在这一句）：那颗锁是乐观的、一点就变，`locks` 要等
    // `POST /locks/toggle` 回来才换——机器一忙回包晚一拍（或者排在前面那一次 `PUT /global-lock` 后面），同步读到的还是那一把锁。攥着回包
    // 20 次红 20 次（fe 10-26 〇乙）。现在回包攥着：先看乐观的那一拍（章树上已经没锁、书里那一把还在），放行之后等 `locks` 真换了再问卡上那一句。
    act(() => session().toggleLock(CHAPTER_LOCK, true));
    await waitFor(() => expect(chapterLockButton()).toHaveAttribute("data-lock", "none"));
    expect(session().planWork.locks).toEqual([CHAPTER_LOCK]);
    act(() => answerLock());
    await waitFor(() => expect(session().planWork.locks).toEqual([]));
    expect(apply()).toBeDisabled();
    expect(apply()).toHaveAttribute("title", GLOBAL_LOCK_PROPOSAL_TITLE);

    // 对照：两样都没了，按得下去、不挂那两句——上面那两句确实是这两样锁给的。
    act(() => session().setGlobalLock(false));
    await waitFor(() => expect(apply()).toBeEnabled());
    expect(apply()).not.toHaveAttribute("title", LOCKED_PROPOSAL_TITLE);
    expect(apply()).not.toHaveAttribute("title", GLOBAL_LOCK_PROPOSAL_TITLE);
  });
});
