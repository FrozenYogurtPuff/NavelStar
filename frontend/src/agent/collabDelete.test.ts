import { describe, expect, it } from "vitest";
import { countItems, deleteRoundMessage, deleteThreadMessage, deleteThreadMessageUncounted } from "./collabDelete";

/**
 * 删一轮 / 删整条对话之前那一问的话。EXP-BATCH15 单 35（作者 11-10）起删了挪进「已删除」、在「协作对话管理」里找得回：话就是那一句，不再按几条提议、
 * 几条没处理、有没有已采纳的拼。
 *
 * ~~「删一轮：说清这一轮的对话和它提的几条提议会一起没」「有还没处理的点出来几条；有已采纳的说不会撤回」「一条提议都没有，不说『0 条改动提议』」
 * 「删整条：几轮对话、几条提议；只有已采纳的」~~——那几条断言的是真删那时的话（CONTROL 10-07），删了找不回来才要说清一起没的东西；连名字一起拿掉。
 */
describe("删协作记录 · 确认框的话", () => {
  const items = (...statuses: string[]) => statuses.map((status) => ({ status }) as { status: "pending" });

  it("删一轮：「删除这一轮？可以在「协作对话管理」里找回。」——有没有提议、有没有已采纳的都是这一句", () => {
    for (const counts of [countItems([], 1), countItems(items("pending", "adopted", "rejected"), 1)]) {
      expect(deleteRoundMessage(counts)).toBe("删除这一轮？可以在「协作对话管理」里找回。");
    }
  });

  it("删整条：「删除这条对话？可以在「协作对话管理」里找回。」——全书提议没读回来时也是这一句", () => {
    expect(deleteThreadMessage(countItems(items("adopted", "superseded"), 3))).toBe("删除这条对话？可以在「协作对话管理」里找回。");
    expect(deleteThreadMessage(countItems([], 2))).toBe("删除这条对话？可以在「协作对话管理」里找回。");
    expect(deleteThreadMessageUncounted(4)).toBe("删除这条对话？可以在「协作对话管理」里找回。");
  });

  it("哪一句都不再说「会一起删掉」「不会撤回」（删了找得回，已采纳的照旧能在卡上撤回）", () => {
    const said = [deleteRoundMessage(countItems(items("adopted"), 1)), deleteThreadMessage(countItems(items("pending", "adopted"), 2))].join("");
    expect(said).not.toMatch(/会一起删掉|不会撤回|还没处理/);
  });
});
