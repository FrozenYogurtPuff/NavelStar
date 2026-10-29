import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork } from "../changeList";
import { revertInMemory } from "../liveRevert";
import { ADOPTED_CASES, type AdoptedCase } from "../liveRevert.testkit";
import { liveRevertTargetOf, liveThenTargetOf } from "../liveThen";
import type { Work } from "../types";
import { workTextOf } from "../variants/VariantAWrite";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";

/**
 * 已采纳的卡 ↗ 看历史修改（作者 10-29「其它卡片同理」；单子 order-fe-card-jump-diff-fix1 第 1 条）面板那一层：69 类每一类已采纳的一张卡，卡头都画
 * ↗、悬停「查看历史修改」；点下去交给会话的那一份落在它那一页，在内存里撤的那几类带着撤完那一份书（`then.work`）——**撤是在内存里**：整个过程只发 GET
 * （读清单、读墓碑），没有一条写请求；那一份是 `revertInMemory` 撤出来的（模块探针，包真实现）。
 *
 * 夹具同 `liveRevert.test.ts`（`liveRevert.testkit.ts`）：今天的书、采纳记录、墓碑都照后端手搭。
 */
vi.mock("../liveRevert", async (importOriginal) => {
  const real = await importOriginal<typeof import("../liveRevert")>();
  return { ...real, revertInMemory: vi.fn(real.revertInMemory) };
});
vi.mock("../liveThen", async (importOriginal) => {
  const real = await importOriginal<typeof import("../liveThen")>();
  return { ...real, liveThenTargetOf: vi.fn(real.liveThenTargetOf), liveRevertTargetOf: vi.fn(real.liveRevertTargetOf) };
});

type Sent = { url: string; method: string };
type Recall = Parameters<NonNullable<ChangePreview["recall"]>>[0];

const textOf = (book: Work) => workTextOf(book, {});

/** 同接线层（`VariantAWrite` 的 `undoWork`）：撤回判定那一侧就是这本书。 */
function undoWorkOf(book: Work): UndoWork {
  return {
    chapterTexts: textOf(book).chapters,
    chapters: book.chapters,
    timeNodes: book.timeNodes,
    lines: book.lines,
    nodes: book.nodes,
    concepts: book.concepts,
    relations: book.relations,
    volumes: book.volumes,
    materials: book.materials,
    writingRules: book.writingRules,
    title: book.title,
    cardCategories: book.cardCategories,
    notes: book.notes,
    noteFolders: book.noteFolders,
  };
}

const NO_TIME: ChangeListPanelProps["timePoint"] = { now: null, cardOverrides: {}, titleOf: () => null };
const SETS: ChangeSetView[] = [{ id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-10-29T00:00:00Z", status: "pending" }];

/** 清单、墓碑照夹具回；记下每一条请求。 */
function stub(item: ChangeItemView, tombstones: AdoptedCase["tombstones"]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      sent.push({ url, method: init?.method ?? "GET" });
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/tombstones/")) {
        const found = Object.entries(tombstones ?? {}).find(([id]) => url.endsWith(`/tombstones/${id}`));
        if (found === undefined) return json({ error: "not_found", detail: "没有这张墓碑" }, 404);
        // `GET /tombstones/{id}` 的回包（`TombstoneView`）：夹具那一份外加 id、记下的时刻。
        return json({ id: found[0], createdAt: "2026-10-29T00:00:00Z", ...found[1] });
      }
      if (url.includes("/items")) return json([item]);
      if (url.includes("/change-sets")) return json(SETS);
      return json({});
    }),
  );
  return sent;
}

function mount(one: AdoptedCase, revert = true) {
  const recalls: Recall[] = [];
  const preview: ChangePreview = {
    itemId: null,
    toggle: () => {},
    clear: () => {},
    recall: (recall) => recalls.push(recall),
    recalled: false,
    ...(revert ? { revert: { book: one.book, textOf } } : {}),
  };
  render(
    <ChangeListPanel
      threadId="t1"
      onlyItemId={one.item.id}
      work={textOf(one.book)}
      undoWork={undoWorkOf(one.book)}
      timePoint={NO_TIME}
      applyToWork={async () => {
        throw new Error("看历史修改不许写");
      }}
      settleWork={() => null}
      saveStatus="idle"
      preview={preview}
      activity={0}
    />,
  );
  return recalls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(revertInMemory).mockClear();
  vi.mocked(liveRevertTargetOf).mockClear();
});

describe("已采纳的卡 ↗ 看历史修改 · 面板 · 69 类", () => {
  for (const [kind, one] of Object.entries(ADOPTED_CASES)) {
    it(`${kind} · 卡头画 ↗「查看历史修改」，点下去交上去的落在它那一页；只发 GET`, async () => {
      const frozen = structuredClone(one.book);
      const sent = stub(structuredClone(one.item), one.tombstones);
      const recalls = mount(one);

      const jump = await screen.findByRole("button", { name: "查看历史修改" });
      expect(jump).toHaveAttribute("title", "查看历史修改");
      expect(jump.textContent).toBe("↗");
      fireEvent.click(jump);

      expect(recalls).toHaveLength(1);
      const [recall] = recalls;
      expect(recall.itemId).toBe(one.item.id);
      expect(recall.outcome).toBe("adopted");
      expect(recall.then.target.place).toMatchObject(one.place);
      if (one.back === undefined) {
        // 照记录直接画的那几类：交上去的是 `liveThenTargetOf` 那一份，不换书。
        expect(vi.mocked(liveThenTargetOf).mock.results.some((result) => result.value === recall.then)).toBe(true);
        expect(recall.then.work).toBeUndefined();
      } else {
        // 在内存里撤的那几类：交上去的是 `liveRevertTargetOf` 那一份，书是 `revertInMemory` 撤出来的，撤完那一格回到采纳之前。
        expect(vi.mocked(liveRevertTargetOf).mock.results.some((result) => result.value === recall.then)).toBe(true);
        expect(vi.mocked(revertInMemory).mock.results.some((result) => result.value === recall.then.work)).toBe(true);
        expect(one.back.of(recall.then.work!)).toEqual(one.back.was);
      }
      expect(sent.filter((one) => one.method !== "GET")).toEqual([]);
      expect(one.book).toEqual(frozen);
    });
  }

  it("接线层没给 `preview.revert`：在内存里撤的那几类不画 ↗（照记录画的那几类照画）", async () => {
    const card = ADOPTED_CASES["card.add"];
    stub(structuredClone(card.item), card.tombstones);
    mount(card, false);
    await screen.findByText("已采纳");
    expect(screen.queryByRole("button", { name: "查看历史修改" })).toBeNull();
    cleanup();

    const text = ADOPTED_CASES["text.replace"];
    stub(structuredClone(text.item), text.tombstones);
    mount(text, false);
    expect(await screen.findByRole("button", { name: "查看历史修改" })).toBeInTheDocument();
  });
});
