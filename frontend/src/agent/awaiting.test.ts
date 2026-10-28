import { describe, expect, it } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { awaitingByThread } from "./awaiting";

function set(id: string, threadId: string): ChangeSetView {
  return { id, threadId, roundId: "r1", createdAt: "2026-09-12T00:00:00Z", status: "pending" };
}

function item(id: string, setId: string, status: ChangeItemView["status"]): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: "甲" },
    payload: { text: "乙" },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: "甲" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status,
  };
}

describe("每一条对话还有几张没处理的提议卡", () => {
  it("按变更集对到对话上，只数还等着拿主意的那几条", () => {
    const counts = awaitingByThread(
      [set("sa", "chapter:c3~a"), set("sb", "chapter:c3")],
      [
        item("a1", "sa", "pending"),
        item("a2", "sa", "pending"),
        item("a3", "sa", "adopted"),
        item("b1", "sb", "rejected"),
        item("b2", "sb", "superseded"),
      ],
    );
    expect(counts.get("chapter:c3~a")).toBe(2);
    // 全处理完的那一条不进表——「没有红点」，不是「红点是 0」。
    expect(counts.has("chapter:c3")).toBe(false);
  });

  it("变更集已经不在的条目不算——找不到归属，就没有哪一行该替它亮", () => {
    const counts = awaitingByThread([set("sa", "chapter:c3~a")], [item("x1", "gone", "pending")]);
    expect(counts.size).toBe(0);
  });
});

describe("判成「失败」的那几条不算没处理（作者 2026-09-23）", () => {
  it("红点只数还能拿主意的：失败的那一条不替它亮", () => {
    const counts = awaitingByThread(
      [set("sa", "chapter:c3~a")],
      [item("a1", "sa", "pending"), item("a2", "sa", "pending")],
      new Set(["a2"]),
    );
    expect(counts.get("chapter:c3~a")).toBe(1);
    // 全是失败的：这一行没有红点。
    expect(awaitingByThread([set("sa", "chapter:c3~a")], [item("a2", "sa", "pending")], new Set(["a2"])).has("chapter:c3~a")).toBe(false);
  });
});

