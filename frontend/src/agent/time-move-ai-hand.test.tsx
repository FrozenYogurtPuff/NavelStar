import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoApply, UndoWork } from "../changeList";
import { work } from "../fixture";
import type { Work } from "../types";
import type { WriteRefusal } from "../session";
import { workTextOf } from "../variants/VariantAWrite";
import { adoptForAi, NEEDS_AUTHOR } from "./aiDecisions";
import type { AdoptBy, AdoptEnd, LiveDeckHandle } from "./cardDecisions";
import { ChangeListPanel, type ApplyEcho } from "./ChangeListPanel";

/**
 * 替 AI 按「应用」的那只手碰上会颠倒的挪时间点（EXP-BATCH3 单 10 · T6，合同 `contracts/structure-ops.json` 的 `timeMove.aiHand`）：面板那一层把
 * 「谁在按」交给接线层（`applyToWork` 第三格），接线层那道门（`TimeMoveHost`）回带 `needs_author` 的拒绝，面板照样停下、卡上说为什么，停下那一句连同
 * code 一路交回那只手，它照 H1 报回去（`aiDecisions.ts` 的 `decideOne`）。
 *
 * 面板是真的（`onlyItemId` 那一种，同产品给每张卡挂的那一层），接线层换桩：记下每一次是谁在按，`"ai"` 就回那道门会回的那一份拒绝。门自己怎么判在
 * `variants/time-move-gate.test.tsx`。
 */

const SET: ChangeSetView = { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-11-05T00:00:00Z", status: "pending" };

const MOVE_ITEM: ChangeItemView = {
  id: "m1",
  versionRootId: "m1",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "time.point.move",
  target: { id: "t1" },
  payload: { parent_id: "sf2", after_id: "t2" },
  rationale: "入司夜挪到名册被点后面",
  base: { exists: true, id: "t1", parent_id: "sf2", after_id: null },
  variantGroup: "m1",
  variantIndex: 0,
  editedByAuthor: false,
  status: "pending",
};

const NEEDS = "挪了以后「青绫纸」的在场区间会颠倒，要作者自己确认";
const REFUSAL: WriteRefusal = { why: NEEDS, wait: false, code: "needs_author" };

const NO_UNDO_WORK: UndoWork = {
  chapterTexts: {},
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  volumes: [],
  materials: [],
  writingRules: [],
};

function stub(items: ChangeItemView[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("/history") && method === "POST") {
        return json({ id: "h1", createdAt: "2026-11-05T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) return json(items.find((one) => url.includes(`/change-items/${one.id}/`)) ?? {});
      if (url.includes("/items")) return json(items);
      if (url.includes("/change-sets")) return json([SET]);
      return json({ revision: 1 });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function open(book: Work = work) {
  const seen: AdoptBy[] = [];
  const applyToWork = vi.fn(async (_apply: UndoApply, _echo: ApplyEcho, by: AdoptBy = "author") => {
    seen.push(by);
    return by === "ai" ? REFUSAL : true;
  });
  const handles = new Map<string, LiveDeckHandle>();
  render(
    <ChangeListPanel
      threadId="chapter:c3"
      onlyItemId="m1"
      work={workTextOf(book, {})}
      undoWork={NO_UNDO_WORK}
      timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
      applyToWork={applyToWork}
      // 这一份只问停下那一路：作者那一下写永远不落定，链停在那里，不往下发 PATCH。
      settleWork={() => new Promise<boolean>(() => {})}
      saveStatus="idle"
      activity={0}
      preview={{ itemId: null, toggle: () => {}, clear: () => {} }}
      liveDeck={(handle) => {
        handles.set(handle.itemId, handle);
        return () => {};
      }}
    />,
  );
  return { seen, applyToWork, handles };
}

async function registered(handles: Map<string, LiveDeckHandle>): Promise<LiveDeckHandle> {
  // 登记在提交之后的 effect 里（同 `adopt-together.test.tsx` 那一段的理由）：等表里真有一只能调的 adopt。
  await waitFor(() => expect(handles.get("m1")?.adopt).toEqual(expect.any(Function)));
  await act(async () => undefined);
  return handles.get("m1") as LiveDeckHandle;
}

describe("挪时间点会颠倒：替 AI 按的那只手不替作者确认、报 needs_author", () => {
  it("那只手按下去（带 onEnd）：接线层收到「ai」，停下那一句连同 needs_author 交回 onEnd；卡上说为什么，条目照旧待处理", async () => {
    stub([MOVE_ITEM]);
    const { seen, handles } = open();
    const handle = await registered(handles);
    const ends: AdoptEnd[] = [];
    act(() => handle.adopt?.((end) => ends.push(end)));
    await waitFor(() => expect(ends).toHaveLength(1));
    expect(seen).toEqual(["ai"]);
    expect(ends[0]).toEqual({ ok: false, why: NEEDS, code: "needs_author" });
    await screen.findByText(`${NEEDS}，这一条没有写进作品、也没有记成已采纳。`);
  });

  it("adoptForAi 照 H1 把 needs_author 报回去（同 contracts/no-overwrite.json 的 miss.code）", async () => {
    stub([MOVE_ITEM]);
    const { handles } = open();
    await registered(handles);
    const reported: [string, string, string | undefined][] = [];
    await adoptForAi(["m1"], {
      deckOf: (itemId) => handles.get(itemId) ?? null,
      report: (itemId, why, code) => reported.push([itemId, why, code]),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
    });
    expect(reported).toEqual([["m1", NEEDS, NEEDS_AUTHOR]]);
  });

  /*
    H1 跟进单（order-fe-standin-needs-author）起「会不会颠倒」本地也判得出（`needsAuthorOf`，全自动替身问下一步时带上）。CONTROL 11-07：**那只手照旧按下去**，
    由接线层那道门挡、卡上照旧挂那一句，不在按之前就报（~~同原文已变那样提前报~~：卡上就不挂那一句了）。这一份书里青绫纸（k3）真的会颠倒（入司夜 → 名册被点）。
  */
  it("本地也判得出会颠倒（青绫纸在场 入司夜 → 名册被点）：那只手照旧按下去、接线层收到「ai」，卡上挂那一句，报回去带 needs_author", async () => {
    stub([MOVE_ITEM]);
    const ranged: Work = { ...work, concepts: work.concepts.map((card) => (card.id === "k3" ? { ...card, existsFrom: "t1", existsUntil: "t2" } : card)) };
    const { seen, handles } = open(ranged);
    await registered(handles);
    const reported: [string, string, string | undefined][] = [];
    await adoptForAi(["m1"], {
      deckOf: (itemId) => handles.get(itemId) ?? null,
      report: (itemId, why, code) => reported.push([itemId, why, code]),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
    });
    expect(seen).toEqual(["ai"]);
    expect(reported).toEqual([["m1", NEEDS, NEEDS_AUTHOR]]);
    await screen.findByText(`${NEEDS}，这一条没有写进作品、也没有记成已采纳。`);
  });

  it("作者自己在卡上按「应用」：接线层收到「author」（那道门照常问作者）", async () => {
    stub([MOVE_ITEM]);
    const { seen } = open();
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen).toEqual(["author"]));
  });
});
