import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { RESPONSE_SHAPE, textBackend } from "./textBackend";

/**
 * 正文两类那个测试替身（`textBackend.ts`）回的键 = `contracts/adopt-response-shape.json` 里那一份；后端 `test_adopt_b4.py` 拿真后端核同一份
 * （CONTROL 11-26：替身不许比真后端多一格、或者停在旧形状）。替身哪天多回一格、少回一格，红在这里；真后端改了形状，红在后端那一份。
 */

const chapterText: string = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();
const anchor = "南市方向有火光";
if (chapterText.split(anchor).length !== 2) throw new Error("fixture broken: 锚点不是恰好一处");

function rewrite(): ChangeItemView {
  return {
    id: "t1", versionRootId: "t1", versionNumber: 1, setId: "s1", position: 0, kind: "text.replace",
    target: { chapter_id: "c3", anchor }, payload: { text: "南边坊里有火光" }, rationale: "", base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: "g-t1", variantIndex: 1, editedByAuthor: false, status: "pending",
  } as ChangeItemView;
}

const keys = (value: unknown) => Object.keys(value as Record<string, unknown>).sort();

describe("正文两类的测试替身：回包形状照合同（contracts/adopt-response-shape.json）", () => {
  it("采纳、撤回前那一问、撤回：每一层的键都等于真后端那一份", async () => {
    const items = [rewrite()];
    const backend = textBackend(items, work);
    const adopted = (await (await backend.answer("/api/change-items/adopt", "POST", JSON.stringify({ itemIds: ["t1"] })))!.json()) as {
      results: { item: { application: unknown } }[];
    };
    expect(keys(adopted)).toEqual(RESPONSE_SHAPE.adopt.response);
    expect(keys(adopted.results[0])).toEqual(RESPONSE_SHAPE.adopt.result);
    expect(keys(adopted.results[0].item)).toEqual(RESPONSE_SHAPE.item);
    expect(keys(adopted.results[0].item.application)).toEqual(RESPONSE_SHAPE.application);
    expect(backend.book.chapters.find((one) => one.id === "c3")?.text).toContain("南边坊里有火光");

    const check = await (await backend.answer("/api/change-items/t1/undo-check", "GET", null))!.json();
    expect(keys(check)).toEqual(RESPONSE_SHAPE.undoCheck.response);
    expect(check.canUndo).toBe(true);

    const undone = (await (await backend.answer("/api/change-items/t1/undo", "POST", null))!.json()) as { item: unknown };
    expect(keys(undone)).toEqual(RESPONSE_SHAPE.undo.response);
    expect(keys(undone.item)).toEqual(RESPONSE_SHAPE.item);
    expect(backend.book.chapters.find((one) => one.id === "c3")?.text).toBe(chapterText);
  });

  it("采纳不了的那一条：同样的键，说的是后端那一句", async () => {
    const items = [{ ...rewrite(), target: { chapter_id: "c3", anchor: "没有这一句" } } as ChangeItemView];
    const backend = textBackend(items, work);
    const refused = (await (await backend.answer("/api/change-items/adopt", "POST", JSON.stringify({ itemIds: ["t1"] })))!.json()) as {
      results: { code: string; why: string }[];
      stoppedAt: number;
    };
    expect(keys(refused)).toEqual(RESPONSE_SHAPE.adopt.response);
    expect(keys(refused.results[0])).toEqual(RESPONSE_SHAPE.adopt.result);
    expect(refused.results[0]).toMatchObject({ code: "target_missing", why: RESPONSE_SHAPE.sentences.textReplaceGone });
    expect(refused.stoppedAt).toBe(0);
  });

  it("GET /api/work 回替身那一本书（写过之后的那一份），别的路由不归它", async () => {
    const backend = textBackend([rewrite()], work);
    const book = await (await backend.answer("/api/work", "GET", null))!.json();
    expect(book.revision).toBe(backend.revision);
    expect(await backend.answer("/api/change-items/x/status", "PATCH", "{}")).toBeNull();
  });
});
