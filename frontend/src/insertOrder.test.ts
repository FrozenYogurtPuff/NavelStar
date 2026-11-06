import { describe, expect, it } from "vitest";
import { afterEarlierCards, createdIdOf, insertOf, type ChangeApply, type InsertGroup, type WorkText } from "./changeList";
import { work } from "./fixture";
import { workTextOf } from "./variants/VariantAWrite";

/**
 * EXP-BATCH4 P5（CONTROL 定「采纳跟着预览走」）：同一个锚点后面挂着几条新增，预览按卡的先后画（入司 → 甲 → 乙）。~~每个写入口都插在锚点紧后面~~：
 * 按卡的先后采纳，乙落在锚点和甲之间，成了入司 → 乙 → 甲（exp 复现 `exp-batch4-evidence/f/vt/ghost_order.probe.test.ts`）。
 *
 * 落点规矩（`afterEarlierCards`）：从锚点往后，紧挨着的、排在这张卡前面那几张卡建出来的那几行跳过去；排在后面的卡建的、作者自己的行不跳。章那一类走
 * e2e（`proposal-truth.spec.ts`，真后端四种点法）；这里其余几类各一条，外加接线层（`workTextOf` 的 `siblingIds`）排兄弟那一份。
 */

/** 一组兄弟现在的先后，只给 `group` 那一组。 */
const siblingsOnly = (want: InsertGroup, ids: readonly string[]): WorkText =>
  ({ siblingIds: (group: InsertGroup) => (JSON.stringify(group) === JSON.stringify(want) ? ids : undefined) }) as unknown as WorkText;

/** 每一类：一条「插在 X 后面」（建出 `id`），和它落在哪一组。 */
const KINDS: { name: string; apply: (id: string) => ChangeApply; group: InsertGroup }[] = [
  {
    name: "时间点",
    apply: (id) => ({ to: "timePointAdd", id, parentId: "sf2", afterId: "t1", title: id, description: "" }) as ChangeApply,
    group: { of: "timeNodes", parentId: "sf2" },
  },
  {
    name: "时间分组",
    apply: (id) => ({ to: "timeFolderAdd", folderId: id, parentId: "sf2", afterId: "t1", title: id, description: "" }),
    group: { of: "timeNodes", parentId: "sf2" },
  },
  {
    name: "计划节点",
    apply: (id) => ({ to: "planNodeAdd", id, lineId: "L1", parentId: null, afterId: "n1", title: id, body: "" }),
    group: { of: "planNodes", lineId: "L1", parentId: null },
  },
  {
    name: "参考资料",
    apply: (id) => ({ to: "materialAdd", materialId: id, afterId: "m1", title: id, body: "", useWhen: "" }) as ChangeApply,
    group: { of: "materials" },
  },
  {
    name: "节拍",
    apply: (id) =>
      ({ to: "beatAdd", beatId: id, chapterId: "c3", afterId: "b4", title: id, rangeStart: null, rangeEnd: null, color: "", tailFollowing: false }) as ChangeApply,
    group: { of: "beats", chapterId: "c3" },
  },
  {
    name: "故事线",
    apply: (id) => ({ to: "storyLineAdd", id, afterId: "L1", title: id, color: "#000000" }),
    group: { of: "storyLines" },
  },
  {
    name: "卷",
    apply: (id) => ({ to: "volumeAdd", volumeId: id, afterId: "v1", title: id, outline: "" }),
    group: { of: "volumes" },
  },
  {
    name: "设定卡分类",
    apply: (id) =>
      ({ to: "cardCategoryAdd", id, cardKind: "concept", afterId: "cat-person", name: id, description: "", template: "", fields: [] }) as ChangeApply,
    group: { of: "cardCategories", cardKind: "concept" },
  },
];

const anchorOf = (apply: ChangeApply): string => insertOf(apply)?.afterId ?? "";
const afterOf = (apply: ChangeApply): string | null => insertOf(apply)?.afterId ?? null;

describe("同一个锚点后面挂着几条新增：采纳跟着预览走（EXP-BATCH4 P5）", () => {
  describe.each(KINDS)("$name", ({ apply, group }) => {
    const anchor = anchorOf(apply("甲"));

    it("按卡的先后：甲先采纳，乙跳过甲、落在甲后面（入司 → 甲 → 乙）", () => {
      const siblings = [anchor, "甲", "下一个"];
      const landed = afterEarlierCards(apply("乙"), new Set(["甲"]), siblingsOnly(group, siblings));
      expect(afterOf(landed)).toBe("甲");
    });

    it("倒着点：乙先采纳（紧挨着锚点），甲是排在前面的卡、乙不在它的「前面那几张」里——甲照旧插在锚点紧后面，落成入司 → 甲 → 乙", () => {
      const siblings = [anchor, "乙", "下一个"];
      const landed = afterEarlierCards(apply("甲"), new Set<string>(), siblingsOnly(group, siblings));
      expect(afterOf(landed)).toBe(anchor);
    });

    it("作者自己的行紧挨着锚点：不跳，照锚点紧后面", () => {
      const siblings = [anchor, "作者自己的", "甲"];
      const landed = afterEarlierCards(apply("乙"), new Set(["甲"]), siblingsOnly(group, siblings));
      expect(afterOf(landed)).toBe(anchor);
    });
  });

  it("三条挂同一个锚点：前两条都已采纳，第三条跳过两条", () => {
    const { apply, group } = KINDS[0];
    const landed = afterEarlierCards(apply("丙"), new Set(["甲", "乙"]), siblingsOnly(group, ["t1", "甲", "乙", "t2"]));
    expect(afterOf(landed)).toBe("乙");
  });

  it("锚点是「那一组最前」（null）：前面那张卡建的那一行在最前，也跳过去", () => {
    const landed = afterEarlierCards(
      { to: "volumeAdd", volumeId: "乙", afterId: null, title: "乙", outline: "" },
      new Set(["甲"]),
      siblingsOnly({ of: "volumes" }, ["甲", "v1", "v2"]),
    );
    expect(afterOf(landed)).toBe("甲");
  });

  it("查不到那一组的先后（老夹具没有 `siblingIds`）、锚点不在那一组、不是新增：原样交回", () => {
    const one = KINDS[2].apply("乙");
    expect(afterEarlierCards(one, new Set(["甲"]), {} as WorkText)).toBe(one);
    expect(afterEarlierCards(one, new Set(["甲"]), siblingsOnly(KINDS[2].group, ["别的", "甲"]))).toBe(one);
    const rename: ChangeApply = { to: "chapterRename", chapterId: "c1", title: "x" };
    expect(afterEarlierCards(rename, new Set(["甲"]), siblingsOnly(KINDS[2].group, ["n1", "甲"]))).toBe(rename);
  });

  it("采纳记录里认出建出来的那一行（每一类那一格）", () => {
    expect(createdIdOf({ kind: "chapterAdd", chapterId: "c9", volumeId: "v1", afterId: "c1", title: "", text: "", outline: "" })).toBe("c9");
    expect(createdIdOf({ kind: "volumeAdd", volumeId: "v9", afterId: null, title: "", outline: "" })).toBe("v9");
    expect(createdIdOf({ kind: "cardCategoryAdd", categoryId: "cat9", cardKind: "concept", afterId: null, name: "" })).toBe("cat9");
    expect(createdIdOf(null)).toBeNull();
  });
});

describe("接线层（`workTextOf` 的 `siblingIds`）：照屏幕上那一份书按 position 排", () => {
  const text = workTextOf(work, {});
  const byPosition = <T extends { id: string; position: number }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => a.position - b.position).map((one) => one.id);

  it("章（按卷）、时间节点（按上级）、计划节点（按线和上级）、资料、节拍（按章）、故事线、卷、分类（按类）", () => {
    expect(text.siblingIds?.({ of: "chapters", volumeId: "v1" })).toEqual(byPosition(work.chapters.filter((one) => one.volumeId === "v1")));
    expect(text.siblingIds?.({ of: "timeNodes", parentId: "sf2" })).toEqual(byPosition(work.timeNodes.filter((one) => one.parentId === "sf2")));
    const node = work.nodes[0];
    expect(text.siblingIds?.({ of: "planNodes", lineId: node.lineId, parentId: node.parentId })).toEqual(
      byPosition(work.nodes.filter((one) => one.lineId === node.lineId && one.parentId === node.parentId)),
    );
    expect(text.siblingIds?.({ of: "materials" })).toEqual(byPosition(work.materials));
    const chapter = work.chapters.find((one) => one.beats.length > 1)!;
    expect(text.siblingIds?.({ of: "beats", chapterId: chapter.id })).toEqual(byPosition(chapter.beats));
    expect(text.siblingIds?.({ of: "beats", chapterId: "gone" })).toBeUndefined();
    expect(text.siblingIds?.({ of: "storyLines" })).toEqual(byPosition(work.lines));
    expect(text.siblingIds?.({ of: "volumes" })).toEqual(byPosition(work.volumes));
    expect(text.siblingIds?.({ of: "cardCategories", cardKind: "concept" })).toEqual(
      byPosition(work.cardCategories.filter((one) => one.kind === "concept")),
    );
  });
});
