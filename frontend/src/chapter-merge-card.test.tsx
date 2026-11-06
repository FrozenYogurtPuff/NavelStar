import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardFaces, CardPeek, facesFromDetail } from "./agent/proposalFaces";
import type { ChangeItemView } from "./api/writes";
import { assess, type StructureDetail } from "./changeList";
import { work } from "./fixture";
import { liveTargetOf } from "./liveTarget";
import { chapterStructureNow, type ChapterStructure } from "./manuscriptStructure";
import { manuscriptOf, plannedChapterMerge } from "./structureSplit.testkit";
import { workTextOf } from "./variants/VariantAWrite";

/**
 * 合章卡和 live 预览（EXP-BATCH4 P3，单子 order-fe-structure-ops 第二条；后端那一半 be-structure，合同 `contracts/structure-ops.json` 的 `chapterMerge`）。
 *
 * 作者定的：两章之间补换行、章纲接在一起、两章钉的时间点不一样时卡上写明会去掉哪一个。前端照后端那一份计划画：
 * - 卡上说会去掉哪个时间点（`preview.droppedTimePoints`，名字照时间轴上那一行）、章纲会接在一起（被并的那一章有章纲时）；收着的卡上也看得见；
 * - live 预览照 `preview.after.chapters[0].text` 画在留下那一章的正文上（补的那个换行看得出来是两段）——这里只问落点带不带合出来的那一份，画出来的
 *   样子在 e2e（`structure-ops.spec.ts`）；
 * - 老提议（没有 `droppedTimePoints`）照旧：不补那几句、不画正文，不许崩。
 *
 * 书：第 1 章「入司」钉「入司夜」（t1）、有章纲；第 2 章「名册」钉「名册被点」（t2）。合 c1 + c2、留 c1。
 */

const W = workTextOf(work, {});
const BEFORE = (() => {
  const now = chapterStructureNow(manuscriptOf(work), ["c1", "c2"]);
  if (now === null) throw new Error("fixture broken: 第 1、2 章现算不出结构");
  return now;
})();

/** 照后端新的那一套合：两章之间补一个换行、章纲接在一起（合同 `chapterMerge.textJoiner` / `outlineJoiner`）。 */
function newAfter(before: ChapterStructure): ChapterStructure {
  const after = plannedChapterMerge(before, ["c1", "c2"], "c1");
  const [c1, c2] = ["c1", "c2"].map((id) => before.chapters.find((row) => row.id === id) as ChapterStructure["chapters"][number]);
  after.chapters[0] = {
    ...after.chapters[0],
    text: `${c1.text}\n${c2.text}`,
    outline: [c1.outline, c2.outline].filter((one) => one.trim() !== "").join("\n"),
  };
  return after;
}

function mergeItem(preview: Record<string, unknown>, base: ChapterStructure = BEFORE): ChangeItemView {
  return {
    id: "m1",
    versionRootId: "m1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "chapter.merge",
    target: { chapterIds: ["c1", "c2"] },
    payload: { chapterIds: ["c1", "c2"], keepChapterId: "c1", preview },
    rationale: "两章合成一章",
    base,
    variantGroup: "m1",
    variantIndex: 0,
    editedByAuthor: false,
    status: "pending",
  };
}

const DROPPED = [{ chapterId: "c2", timePointId: "t2" }];

function structureOf(item: ChangeItemView, work = W): StructureDetail {
  const verdict = assess(item, work);
  if (verdict.outcome !== "ready" || verdict.detail.of !== "structure") throw new Error(`判定不是 ready 的结构那一种：${verdict.outcome}`);
  return verdict.detail;
}

describe("合章卡：会去掉哪个时间点、章纲会接在一起", () => {
  it("新提议：卡上点出会去掉第 2 章钉住的「名册被点」；摊开、收着都看得见", () => {
    const detail = structureOf(mergeItem({ before: BEFORE, after: newAfter(BEFORE), droppedTimePoints: DROPPED }));
    expect(detail.notes?.[0]).toBe("会去掉「名册」钉住的时间点「名册被点」");
    const { unmount } = render(<CardFaces view={{ of: "faces", faces: facesFromDetail(detail) }} layoutKey="m1" />);
    expect(screen.getByText("会去掉「名册」钉住的时间点「名册被点」")).toBeInTheDocument();
    unmount();
    const { container } = render(<CardPeek view={{ of: "faces", faces: facesFromDetail(detail) }} />);
    expect(container.textContent).toContain("会去掉「名册」钉住的时间点「名册被点」");
  });

  it("被并的那一章有章纲：卡上说章纲接在一起（留下那一章的在前）", () => {
    const base: ChapterStructure = {
      ...BEFORE,
      chapters: BEFORE.chapters.map((row) => (row.id === "c2" ? { ...row, outline: "第三十七行被墨点过。" } : row)),
    };
    const detail = structureOf(mergeItem({ before: base, after: newAfter(base), droppedTimePoints: DROPPED }, base), workTextOf(
      { ...work, chapters: work.chapters.map((one) => (one.id === "c2" ? { ...one, outline: "第三十七行被墨点过。" } : one)) },
      {},
    ));
    expect(detail.notes).toContain("章纲接在一起：「入司」、「名册」的按这个先后接成一份");
  });

  it("钉的时间点一样（droppedTimePoints 是空的）、被并的那一章没有章纲：卡上一句都不补", () => {
    const detail = structureOf(mergeItem({ before: BEFORE, after: newAfter(BEFORE), droppedTimePoints: [] }));
    expect(detail.notes).toEqual([]);
  });

  it("老提议（没有 droppedTimePoints）：照旧——不补那几句、live 不画正文，判定照常、卡照常画，不崩", () => {
    const item = mergeItem({ before: BEFORE, after: plannedChapterMerge(BEFORE, ["c1", "c2"], "c1") });
    const detail = structureOf(item);
    expect(detail.notes).toBeUndefined();
    expect(detail.merged).toBeUndefined();
    render(<CardFaces view={{ of: "faces", faces: facesFromDetail(detail) }} layoutKey="m1" />);
    expect(screen.queryByText(/会去掉/)).toBeNull();
    const target = liveTargetOf(item, W);
    expect("paint" in target && target.paint.of === "structure" ? target.paint.merged : "no paint").toBeUndefined();
  });
});

describe("合章的 live 预览：照合出来那一份画在留下那一章上", () => {
  it("落点带着合出来的正文（after.chapters[0].text）：第 1 章末尾和第 2 章开头之间是一个换行，交界成了两段", () => {
    const after = newAfter(BEFORE);
    const target = liveTargetOf(mergeItem({ before: BEFORE, after, droppedTimePoints: DROPPED }), W);
    if (!("paint" in target) || target.paint.of !== "structure") throw new Error("合章那一条没有结构那一种落点");
    expect(target.paint.merged).toEqual({ chapterId: "c1", text: after.chapters[0].text });
    const c1 = BEFORE.chapters.find((row) => row.id === "c1")?.text ?? "";
    const c2 = BEFORE.chapters.find((row) => row.id === "c2")?.text ?? "";
    expect(target.paint.merged?.text).toBe(`${c1}\n${c2}`);
  });
});
