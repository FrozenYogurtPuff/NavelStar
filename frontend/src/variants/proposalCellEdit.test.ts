import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { canEditProposal, textPaths } from "./proposalCellEdit";

/**
 * 主界面上哪几条提议能直接在 diff 上改、改 payload 的哪几格（作者 10-15 第 4 条）。认格子、存字的那一手在 `EditableLiveDiff.test.tsx`、
 * `agent/proposalEdits.test.ts`、`e2e/inline-edit-proposal.spec.ts`。
 */

const item = (overrides: Partial<ChangeItemView>): ChangeItemView => ({
  id: "i1",
  versionRootId: "i1",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "text.replace",
  target: {},
  payload: { text: "被雨气浸透", draftIssues: [] },
  rationale: "因为",
  base: {},
  variantGroup: "g1",
  variantIndex: 1,
  editedByAuthor: false,
  status: "pending",
  ...overrides,
});

describe("能不能在 diff 上改", () => {
  it("待处理的：显示对照、显示新版下能改；显示旧版下只读（读的是旧版原文）", () => {
    expect(canEditProposal(item({}), "compare")).toBe(true);
    expect(canEditProposal(item({}), "new")).toBe(true);
    expect(canEditProposal(item({}), "old")).toBe(false);
  });

  it("不是待处理的（已采纳、已拒、被取代、失效）：不能改（后端也会 409）", () => {
    for (const status of ["adopted", "rejected", "superseded", "stale"] as const) {
      expect(canEditProposal(item({ status }), "compare")).toBe(false);
    }
  });

  it("后端不收改 payload 的那几类（章、节拍的增删挪拆合）：不能改", () => {
    for (const kind of ["chapter.move", "chapter.add", "beat.add", "beat.split", "chapter.merge"]) {
      expect(canEditProposal(item({ kind }), "compare")).toBe(false);
    }
    expect(canEditProposal(item({ kind: "card.description" }), "compare")).toBe(true);
  });

  it("改章名、改节拍标题（作者 10-16）：能改，认得出的只有新名字那一格（章的编号、节拍提议那一刻的快照、只改颜色 / 接着写的那几种都不认）", () => {
    expect(canEditProposal(item({ kind: "chapter.rename" }), "compare")).toBe(true);
    expect(canEditProposal(item({ kind: "beat.fields" }), "compare")).toBe(true);
    expect(textPaths({ chapterId: "c3", title: "夜漏未尽" })).toEqual([["title"]]);
    expect(textPaths({ beatId: "b2", before: { title: "雨停" }, after: { title: "雨歇" } })).toEqual([["after", "title"]]);
    expect(textPaths({ beatId: "b2", before: { color: "#d4679a" }, after: { color: "#5b8def" } })).toEqual([]);
    expect(textPaths({ beatId: "b2", before: { tailFollowing: false }, after: { tailFollowing: true } })).toEqual([]);
  });

  it("payload 里认哪几格是作者读的字：不认 `before`（提议那一刻的快照）、编号、颜色、检查结果", () => {
    expect(textPaths({ materialId: "m1", before: { body: "旧" }, after: { title: "唐代", body: "新" } })).toEqual([
      ["after", "title"],
      ["after", "body"],
    ]);
    expect(textPaths({ text: "字", draftIssues: [] })).toEqual([["text"]]);
    expect(textPaths({ id: "01J", title: "南市火案", color: "#d9822b" })).toEqual([["title"]]);
  });
});
