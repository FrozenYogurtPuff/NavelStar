import { describe, expect, it } from "vitest";
import { countItems, deleteRoundMessage, deleteThreadMessage } from "./collabDelete";

/** 删一轮 / 删整条对话之前那一问的话（CONTROL 10-07 给的几句，按情形拼）。 */
describe("删协作记录 · 确认框的话", () => {
  const items = (...statuses: string[]) => statuses.map((status) => ({ status }) as { status: "pending" });

  it("删一轮：说清这一轮的对话和它提的几条提议会一起没", () => {
    expect(deleteRoundMessage(countItems(items("rejected", "rejected"), 1))).toBe(
      "删除这一轮？这一轮的对话和它提的 2 条改动提议会一起删掉。",
    );
  });

  it("删一轮：有还没处理的点出来几条；有已采纳的说不会撤回", () => {
    expect(deleteRoundMessage(countItems(items("pending", "adopted", "pending", "rejected"), 1))).toBe(
      "删除这一轮？这一轮的对话和它提的 4 条改动提议会一起删掉。其中 2 条还没处理。已经采纳进书里的改动不会撤回。",
    );
  });

  it("删一轮：一条提议都没有，不说「0 条改动提议」", () => {
    expect(deleteRoundMessage(countItems([], 1))).toBe("删除这一轮？这一轮的对话会一起删掉。");
  });

  it("删整条：几轮对话、几条提议；只有已采纳的", () => {
    expect(deleteThreadMessage(countItems(items("adopted", "superseded"), 3))).toBe(
      "删除这条对话？里面 3 轮对话和 2 条改动提议会一起删掉。已经采纳进书里的改动不会撤回。",
    );
    expect(deleteThreadMessage(countItems([], 2))).toBe("删除这条对话？里面 2 轮对话会一起删掉。");
  });
});
