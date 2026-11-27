import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoApply, UndoWork } from "../changeList";
import { work } from "../fixture";
import { chapterStructureOf, plannedChapterSplit } from "../structureSplit.testkit";
import type { Work } from "../types";
import type { WriteRefusal } from "../session";
import { workTextOf } from "../variants/VariantAWrite";
import { adoptForAi, NEEDS_AUTHOR } from "./aiDecisions";
import type { AdoptBy, AdoptEnd, LiveDeckHandle } from "./cardDecisions";
import { ChangeListPanel, type ApplyEcho } from "./ChangeListPanel";

/**
 * 替 AI 按「应用」的那只手碰上要作者自己确认的拒绝（EXP-BATCH3 单 10 · T6，合同 `contracts/structure-ops.json` 的 `timeMove.aiHand`）：
 * - 名单外还在走前端老路的类（第 6 批 `chapter.split`）：面板那一层把「谁在按」交给接线层（`applyToWork` 第三格），接线层回带 `needs_author`
 *   的拒绝，面板照样停下、卡上说为什么，停下那一句连同 code 一路交回那只手，它照 H1 报回去（`aiDecisions.ts` 的 `decideOne`）。
 * - 挪时间点（`time.point.move`）第 5 批搬到了后端（单子 order-adopt-b5）：AI 的采纳由后端 `decide_proposals` 自己判颠倒、自己回 `needs_author`
 *   （`backend/tests/test_adopt_b5_moves.py` / `test_structure_ops.py`），前端那只手（`adoptForAi`）不再替它按、也不报。门自己怎么判在
 *   `variants/time-move-gate.test.tsx`。
 */

const SET: ChangeSetView = { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-11-05T00:00:00Z", status: "pending" };

const SPLIT_BEFORE = chapterStructureOf(work, "c3");
const SPLIT_AFTER = plannedChapterSplit(SPLIT_BEFORE, 28, "c3b", "后半");

/** 名单外还在走老路的拆章（第 6 批），拿来钉面板的 `by: "ai" | "author"` 与 `WriteRefusal.code === "needs_author"` 透传。 */
const OFF_LIST_ITEM: ChangeItemView = {
  id: "m1",
  versionRootId: "m1",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "chapter.split",
  target: { chapterId: "c3" },
  payload: { chapterId: "c3", newChapterId: "c3b", offset: 28, newTitle: "后半", preview: { before: SPLIT_BEFORE, after: SPLIT_AFTER } },
  rationale: "把第三章拆开",
  base: SPLIT_BEFORE,
  variantGroup: "m1",
  variantIndex: 0,
  editedByAuthor: false,
  status: "pending",
};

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

describe("面板与替 AI 按的那只手：老路（名单外）照旧透传 needs_author；挪时间点（第 5 批名单内）交后端、这只手不按也不报", () => {
  it("那只手按下去（带 onEnd）：接线层收到「ai」，停下那一句连同 needs_author 交回 onEnd；卡上说为什么，条目照旧待处理", async () => {
    stub([OFF_LIST_ITEM]);
    const { seen, handles } = open();
    const handle = await registered(handles);
    const ends: AdoptEnd[] = [];
    act(() => handle.adopt?.((end) => ends.push(end)));
    await waitFor(() => expect(ends).toHaveLength(1));
    expect(seen).toEqual(["ai"]);
    expect(ends[0]).toEqual({ ok: false, why: NEEDS, code: "needs_author" });
    await screen.findByText(`${NEEDS}，这一条没有写进作品、也没有记成已采纳。`);
  });

  it("adoptForAi 照 H1 把名单外老路的 needs_author 报回去（同 contracts/no-overwrite.json 的 miss.code）", async () => {
    stub([OFF_LIST_ITEM]);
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

  it("挪时间点（第 5 批搬到后端，青绫纸在场 入司夜 → 名册被点会颠倒）：adoptForAi 不替它按也不报，由后端在工具里自己回 needs_author", async () => {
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
    expect(seen).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("作者自己在卡上按「应用」：接线层收到「author」（老路那道门照常问作者）", async () => {
    stub([OFF_LIST_ITEM]);
    const { seen } = open();
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen).toEqual(["author"]));
  });
});
