import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { REMOVED } from "../changeList";
import type { CardView } from "./proposalFaces";
import { proposalCopyText } from "./proposalCopy";

/*
  提议卡那颗「复制」别的类（不是正文那一族）复制什么：第一行标题，下面一格一行。**空的格子不出、「改成了空」的照出**（CONTROL 10-29，单子
  order-fe-copy-everywhere-fix1 第 1 条）：分法看这一格原来有没有值（卡上「→」左边那一侧）——新建一条时没填的（卡上只画一个「（无）」）不出；原来有、
  改成了空的（卡上「旧值 → （无）」）出「格子：（无）」；删掉一整条照旧给删掉的是什么。卡上怎么画在 `FieldRows`（`proposalFaces.tsx`），这里只问复制。
*/

const item = (kind: string): ChangeItemView =>
  ({
    id: "i1", versionRootId: "i1", versionNumber: 1, variantIndex: 1, editedByAuthor: false, setId: "s1", position: 0, kind, target: {}, payload: {},
    rationale: "", base: {}, variantGroup: "g", status: "pending",
  }) as ChangeItemView;

const structural = (before: Record<string, string | null> | null, after: Record<string, string | null>): CardView => {
  const fields = (values: Record<string, string | null>) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { label: LABEL[key], value }]));
  return { of: "faces", faces: { of: "structural", before: before === null ? {} : fields(before), after: fields(after) } };
};
const LABEL: Record<string, string> = { title: "标题", timePointId: "时间", existsFrom: "登场时间", description: "描述", removed: "整条" };

describe("proposalCopyText · 别的类", () => {
  it("新建一条：没填的那几格（`null` / 空字 / 卡上画的「（无）」）不出，填了的照出", () => {
    const view = structural(null, { title: "巡夜司主簿", existsFrom: null, description: "", timePointId: "（无）" });
    expect(proposalCopyText(item("card.add"), view, "巡夜司主簿")).toBe("巡夜司主簿\n标题：巡夜司主簿");
  });

  it("清空了一格（原来有值、改成了空，卡上「旧值 → （无）」）：照样复制出那一格，说「（无）」", () => {
    const view = structural({ title: "沈砚入巡夜司", timePointId: "青绫抵司" }, { title: "沈砚入巡夜司（改）", timePointId: null });
    expect(proposalCopyText(item("plan.node.fields"), view, "沈砚入巡夜司")).toBe("沈砚入巡夜司\n标题：沈砚入巡夜司（改）\n时间：（无）");
  });

  it("原来就是空的、现在也是空的那一格不出（改动里不会有，防着）；删掉一整条照旧给删掉的是什么", () => {
    expect(proposalCopyText(item("plan.node.fields"), structural({ timePointId: null }, { timePointId: null }), "节点")).toBe("节点");
    expect(proposalCopyText(item("note.remove"), structural({ removed: "灯芯要挑两次" }, { removed: REMOVED }), "灯芯要挑两次")).toBe(
      "灯芯要挑两次\n整条：灯芯要挑两次",
    );
  });

  it("目标找不到（只有改完之后那一侧）：空的格子同样不出", () => {
    const view: CardView = { of: "missing", detail: { of: "structural", after: { title: { label: "标题", value: "名册" }, existsFrom: { label: "登场时间", value: null } } } };
    expect(proposalCopyText(item("card.fields"), view, "名册")).toBe("名册\n标题：名册");
  });
});
