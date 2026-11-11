import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPLACE_PICK,
  REPLACE_CATEGORIES,
  checkedCount,
  initialChecked,
  pickedCategories,
  previewSections,
  previewSummary,
  undoneMessage,
  type ReplacePreview,
  type ReplaceRow,
} from "./bookReplace";
import { blockedBefore } from "./packages/library";

/**
 * 全书替换（EXP-BATCH11 单 30）那一格的话和怎么选：缺省只勾正文；预览分能换 / 锁着 / 不换三段；刚预览出来锁着的、不换的不勾；「替换所选」的数只数勾着的、能换的。
 * 真后端那一侧（预览的数、只换勾了的、锁着缺省不换、409 重新预览、刚打的字在换完的书里）在 e2e。
 */

const row = (key: string, over: Partial<ReplaceRow> = {}): ReplaceRow => ({
  key,
  category: "chapterText",
  title: `第${key}章`,
  field: "正文",
  count: 2,
  excerpts: [{ before: "那天", match: "沈砚", after: "推门进来" }],
  locked: false,
  skipReason: null,
  ...over,
});

const preview: ReplacePreview = {
  revision: 7,
  rows: [row("1"), row("2", { count: 3 }), row("3", { locked: true }), row("t", { category: "chapterTitle", field: "章名", count: 1, skipReason: "替换后章名为空，不会替换" })],
  choiceHits: 1,
};

describe("全书替换 · 选哪几类", () => {
  it("缺省只勾正文", () => {
    expect(pickedCategories(DEFAULT_REPLACE_PICK)).toEqual(["chapterText"]);
    expect(REPLACE_CATEGORIES.map((one) => one.label)).toEqual(["正文", "章名", "章纲", "卷名与卷纲", "计划节点", "设定卡", "关系", "参考资料"]);
  });
});

describe("全书替换 · 预览", () => {
  it("分三段：能换的、锁着的、不换的，顺序照后端给的", () => {
    const sections = previewSections(preview);
    expect(sections.open.map((one) => one.key)).toEqual(["1", "2"]);
    expect(sections.locked.map((one) => one.key)).toEqual(["3"]);
    expect(sections.skipped.map((one) => one.key)).toEqual(["t"]);
  });

  it("刚预览出来：能换的全勾，锁着的、不换的不勾；替换所选的数只数勾着的", () => {
    const checked = initialChecked(preview);
    expect([...checked].sort()).toEqual(["1", "2"]);
    expect(checkedCount(preview, checked)).toBe(5);
    // 作者自己勾上锁着那一章：算进去；不换的那一行就算硬塞进来也不算。
    expect(checkedCount(preview, new Set([...checked, "3", "t"]))).toBe(7);
  });

  it("一共几处、几项；一处都没有说没有可替换的内容", () => {
    expect(previewSummary(preview)).toBe("共 8 处，4 项");
    expect(previewSummary({ revision: 1, rows: [], choiceHits: 0 })).toBe("没有可替换的内容。");
  });
});

describe("全书替换 · 撤回、被拦", () => {
  it("撤回：全撤了一句；有几样替换后又改过照实列出来", () => {
    expect(undoneMessage([])).toBe("已撤回替换。");
    expect(undoneMessage(["第3章 正文", "沈砚 · 别名"])).toBe("已撤回替换。以下 2 项替换后又修改过，没有撤回：第3章 正文、沈砚 · 别名");
  });

  it("有改动没保存成功时拦下：话同导出、整本还原那几处", () => {
    expect(blockedBefore("替换")).toBe("没有替换：有改动没保存成功。先把它保存好再替换——现在替换，那一笔会被盖掉，「替换前」那一份里也没有它。");
  });
});
