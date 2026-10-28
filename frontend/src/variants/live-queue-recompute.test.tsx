import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import type { ChangeItemView } from "../api/writes";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * live 队列随时重算（作者 2026-10-12）· **会话那一层的接线**：面板报上来的轮次（`noteProposalLocated` / `noteProposalSettled` 最后那个
 * 参数）、协作线程报的「最新那一轮」（`noteLatestRound`）各自送到重算；批阅之后**先跳下一条待处理的、再重算**。
 *
 * 留什么、拿什么、光标怎么落是状态机的规矩，在 `liveMode.test.ts`「队列重算」那一组；面板 / 协作线程真报不报这两样、真浏览器里四样
 * 数同一拍对不对，在 `e2e/live-queue-recompute.spec.ts`。这里从会话那几个口子进去（同 `live-stream.test.tsx`）。
 */

afterEach(restoreScrollProbe);

let current: Session | null = null;

function Probe() {
  current = useSession();
  return null;
}

function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

const THREAD = "live-recount-thread";

function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  enterLiveThread();
  // 钉上一条对话：「最新那一轮」按对话记（`noteLatestRound`），会话认的是钉着的这一条。
  act(() => session().pinThread({ threadId: THREAD }));
}

/** 改第 n 章的名字——每一条落在不同的章上。 */
function rename(id: string, chapterId: string, title: string, setId: string): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position: 0,
    kind: "chapter.rename",
    target: { chapterId },
    payload: { chapterId, title },
    rationale: "因为",
    base: { title: "旧名" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

function targetOf(one: ChangeItemView): LiveTarget {
  const located = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(located)) throw new Error(`夹具坏了：定位不住（${located.unlocatable}）`);
  return located;
}

let readAt = 1;
/** 流过来、面板读到（带着它是哪一轮的）。 */
function arrive(one: ChangeItemView, rank: number) {
  const target = targetOf(one);
  act(() => {
    session().noteProposalArrived(one.id);
    session().noteProposalLocated(one.id, target, one.derivedFromItemId ?? null, rank, readAt, false, undefined, one.setId);
  });
}
/** 面板报它有了结论（带着它是哪一轮的）。 */
function settle(one: ChangeItemView, outcome: "adopted" | "rejected" | "superseded", rank: number) {
  readAt += 1;
  act(() => session().noteProposalSettled(one.id, outcome, null, rank, readAt, undefined, one.setId));
}
/** 撤销之后面板报它回到待处理。 */
function reopen(one: ChangeItemView, rank: number) {
  readAt += 1;
  const target = targetOf(one);
  act(() => session().noteProposalLocated(one.id, target, one.derivedFromItemId ?? null, rank, readAt, false, undefined, one.setId));
}
const latest = (roundId: string) => act(() => session().noteLatestRound(THREAD, roundId));

const queueIds = () => session().liveProgress?.map((row) => row.itemId) ?? null;
const position = () => {
  const held = session().liveNav;
  return held === null ? null : `${held.at}/${held.total}`;
};

const a = () => rename("a", "c1", "甲", "r1");
const b = () => rename("b", "c2", "乙", "r1");
const c = () => rename("c", "c3", "丙", "r2");
const d = () => rename("d", "c4", "丁", "r2");

beforeEach(() => {
  readAt = 1;
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("live 队列重算 · 会话接线（作者 2026-10-12）", () => {
  it("面板报的轮次 + 协作线程报的最新那一轮：最新那一轮换了，上一轮处理过的当场拿掉；撤销之后排回原位", () => {
    open();
    latest("r1");
    arrive(a(), 0);
    arrive(b(), 1);
    expect(queueIds()).toEqual(["a", "b"]);
    settle(a(), "adopted", 0);
    // 最近一轮里处理过的：留着。
    expect(queueIds()).toEqual(["a", "b"]);

    // 第 2 轮开始（协作线程报最新那一轮换了）：a 是上一轮处理过的，拿掉。变异点：`noteLatestRound` 不送重算，这一句红。
    latest("r2-live");
    expect(queueIds()).toEqual(["b"]);
    expect(position()).toMatch(/\/1$/);

    // 撤销 a：回到待处理，按名次排回 b 前面。变异点：`noteLocated` 里撤销那一支照「晚到的一条」插（或者重算不放回），这里另占一格 / 不在。
    reopen(a(), 0);
    expect(queueIds()).toEqual(["a", "b"]);
  });

  it("批阅更早一轮的那一条：先跳到下一条待处理的（d），再把它拿掉——不是落到它后面那一格（c，已处理的）就停住", () => {
    open();
    latest("r1");
    arrive(a(), 0);
    latest("r2");
    arrive(c(), 2);
    arrive(d(), 3);
    settle(c(), "adopted", 2);
    expect(queueIds()).toEqual(["a", "c", "d"]);
    // 光标挪到 a（第 1 轮的、还待处理）。
    act(() => session().liveJump(0));
    expect(session().liveCursorItemId).toBe("a");

    // 作者在卡上按「应用」（同胶囊 ✓，`afterDecision`），落定报上来。
    act(() => session().liveCardDecided("a", "adopted"));
    settle(a(), "adopted", 0);

    /*
      a 拿掉（第 1 轮处理过的），光标停在下一条待处理的 d 上。变异点：`noteProposalSettled` 里先重算再走 `landAfterDecision`——a 一拿掉
      光标落到它后面的 c（已采纳），`landAfterDecision` 看见光标换了、当成「作者按完走开了」不跳，光标停在 c，这两句红。
    */
    expect(queueIds()).toEqual(["c", "d"]);
    expect(session().liveCursorItemId).toBe("d");
    expect(position()).toBe("2/2");
  });

  it("更早一轮的最后一条 ✓：停在它的正式页面、没有光标，不跳到最近一轮那几条上；胶囊照「全部处理完」（CONTROL 10-12 第 6 条改）", () => {
    open();
    latest("r1");
    arrive(a(), 0);
    latest("r2");
    arrive(c(), 2);
    settle(c(), "adopted", 2);
    // 光标挪到 a（第 1 轮的、这条对话里最后一条待处理的）：跳到它那一处。
    act(() => session().liveJump(0));
    expect(session().liveCursorItemId).toBe("a");
    const chapterOnA = session().chapterId;

    act(() => session().liveCardDecided("a", "adopted"));
    settle(a(), "adopted", 0);

    // a 拿掉（第 1 轮处理过的），一条待处理的都不剩：没有光标，停在 a 的正式页面，不跳到 c 那一章。
    expect(queueIds()).toEqual(["c"]);
    expect(session().liveCursorItemId).toBeNull();
    expect(session().liveNav?.done).toBe(true);
    /*
      变异点：状态机拿掉「一条待处理的都不剩就不落」那一道——光标落到 c、跳过去，正式页面收掉，这三句红；会话里 `formalNow` 拿掉
      「没有光标、那一条已经不在队里」那一支——正式页面收掉，`liveFormalPlace` 那一句红。
    */
    expect(session().liveFormalPlace).not.toBeNull();
    expect(session().chapterId).toBe(chapterOnA);
    expect(session().chapterId).not.toBe("c3");
  });

  it("几版合成一格（c2 由 c 改出）：采纳 c2、c 作废 → 还是一格；撤销 c2、两版都回到待处理 → 还是一格（c 并回那一格的花名册，不另占一格）", () => {
    open();
    latest("r1");
    const first = rename("c", "c3", "丙", "r1");
    const second = { ...rename("c2", "c3", "丙二", "r1"), derivedFromItemId: "c" };
    arrive(first, 0);
    arrive(second, 1);
    expect(queueIds()).toEqual(["c2"]);
    // 面板按卡片次序逐条报：先报 c（作废），再报 c2（采纳）。
    settle(first, "superseded", 0);
    settle(second, "adopted", 1);
    expect(queueIds()).toEqual(["c2"]);

    // 撤销 c2：后端把两版都放回待处理，面板照次序先报 c、再报 c2。
    reopen(first, 0);
    reopen(second, 1);
    /*
      变异点：`noteLocated` 里「撤销回来、已经被拿掉的」照晚到的一条插（`restored`）——c 的 derivedFrom 是 `null`，另占一格，这里成了
      两格（胶囊上同一处数成两处）。
    */
    expect(queueIds()).toEqual(["c2"]);
    expect(position()).toMatch(/\/1$/);
  });

  it("没报过最新那一轮（协作线程没挂、历史还没读回来）：不按轮拿掉", () => {
    open();
    arrive(a(), 0);
    arrive(b(), 1);
    settle(a(), "adopted", 0);
    expect(queueIds()).toEqual(["a", "b"]);
  });
});
