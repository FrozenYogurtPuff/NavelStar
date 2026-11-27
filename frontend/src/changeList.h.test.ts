import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf,
  assess,
  assessUndo,
  cardTitle,
  ORDER_MEMBERS_CHANGED,
  parseApplication,
  settledShow,
  TIME_FOLDER_ADD_NOT_EMPTY,
  TIME_FOLDER_DISSOLVED,
  TIME_FOLDER_REGROUP_MOVED,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type ChangeVerdict,
  type UndoWork,
  type WorkText,
} from "./changeList";
import type { Beat, Material, TimeNode } from "./types";
import applicationsRaw from "../../contracts/change-applications.json?raw";
import { backendRecordOf, legacyDeleteRecordOf } from "./test-fixtures/backendRecord";

/*
  H 单（作者 10-15「建议做的全做」）：参考资料改标题 / 挪 / 删，节拍改名字 / 颜色 / 跟着正文长，时间轴新建分组 / 解散分组——判定、卡面（名字照
  查得到的写、不印编号）、采纳记录（键集合照合同）、撤回。后端那一半在 `backend/tests/` 里。
*/

const applicationContract = JSON.parse(applicationsRaw) as { kinds: Record<string, { fields: string[]; proposalKind: string | null }> };

const material = (id: string, title: string, position: number): Material => ({ id, title, position, useWhen: `${title}时`, body: `${title}的正文` });
const beat = (id: string, title: string, position: number, extra: Partial<Beat> = {}): Beat => ({
  id,
  title,
  position,
  range: null,
  color: "#5b8def",
  tailFollowing: false,
  ...extra,
});
const node = (id: string, kind: TimeNode["kind"], title: string, parentId: string | null, position: number): TimeNode => ({
  id,
  kind,
  title,
  description: "",
  parentId,
  position,
});

const MATERIALS: readonly Material[] = [material("m1", "巡夜司规矩", 0), material("m2", "北衙旧档", 1), material("m3", "南市地图", 2)];
const BEATS: readonly Beat[] = [beat("b1", "夜试", 0), beat("b2", "名册", 1)];
/** 顶层：t1、分组 f1（里面 t2、t3）、t4。 */
const NODES: readonly TimeNode[] = [
  node("t1", "point", "入司", null, 0),
  node("f1", "folder", "卷一", null, 1),
  node("t2", "point", "夜试", "f1", 0),
  node("t3", "point", "名册", "f1", 1),
  node("t4", "point", "雨夜", null, 2),
];

const siblingsOf = <T extends { id: string; position: number }>(rows: readonly T[], id: string) => {
  const sorted = [...rows].sort((a, b) => a.position - b.position);
  const at = sorted.findIndex((one) => one.id === id);
  return { afterId: at > 0 ? sorted[at - 1].id : null };
};

function work(materials: readonly Material[] = MATERIALS, beats: readonly Beat[] = BEATS, nodes: readonly TimeNode[] = NODES): WorkText {
  return {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: (id) => {
      const one = nodes.find((x) => x.id === id);
      if (one === undefined) return undefined;
      const layer = nodes.filter((x) => x.parentId === one.parentId);
      return {
        id: one.id,
        kind: one.kind,
        title: one.title,
        description: one.description,
        parentId: one.parentId,
        afterId: siblingsOf(layer, id).afterId,
        childCount: nodes.filter((x) => x.parentId === id).length,
      };
    },
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: (id) => {
      const one = beats.find((x) => x.id === id);
      return one === undefined
        ? undefined
        : {
            id: one.id,
            chapterId: "c1",
            title: one.title,
            rangeStart: one.range?.start ?? null,
            rangeEnd: one.range?.end ?? null,
            color: one.color,
            tailFollowing: one.tailFollowing,
            afterId: siblingsOf(beats, id).afterId,
            siblings: [...beats].sort((a, b) => a.position - b.position).map((x) => x.id),
          };
    },
    material: (id) => {
      const one = materials.find((x) => x.id === id);
      return one === undefined ? undefined : { id: one.id, title: one.title, useWhen: one.useWhen, body: one.body, afterId: siblingsOf(materials, id).afterId };
    },
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

function undoWork(materials: readonly Material[] = MATERIALS, beats: readonly Beat[] = BEATS, nodes: readonly TimeNode[] = NODES): UndoWork {
  return {
    chapterTexts: {},
    chapters: [{ id: "c1", timePointId: null, title: "入司", volumeId: null, position: 0, beats: [...beats], outline: "" }],
    timeNodes: nodes,
    lines: [],
    nodes: [],
    concepts: [],
    relations: [],
    volumes: [],
    materials,
    writingRules: [],
  };
}

function item(kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind,
    target,
    payload,
    rationale: "因为",
    base,
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 后端记下的那几种形状（`backend/agent_tools.py`，同 H 单设计）。 */
const ITEMS = {
  rename: (was = "巡夜司规矩") =>
    item(
      "material.edit",
      { materialId: "m1", fields: ["title"] },
      { materialId: "m1", before: { title: was }, after: { title: "巡夜司规矩（新）" } },
      { materialId: "m1", before: { title: was } },
    ),
  move: (afterId: string | null = "m3") =>
    item("material.move", { materialId: "m1" }, { materialId: "m1", afterId }, { exists: true, siblings: ["m1", "m2", "m3"] }),
  remove: () =>
    item(
      "material.remove",
      { materialId: "m2" },
      { materialId: "m2" },
      { exists: true, title: "北衙旧档", body: "北衙旧档的正文", useWhen: "北衙旧档时", position: 1 },
    ),
  beat: (after: Record<string, unknown>, before: Record<string, unknown>) =>
    item("beat.fields", { beatId: "b2" }, { beatId: "b2", before, after }, { chapterId: "c1", before }),
  folderAdd: (parentId: string | null = null, afterId: string | null = "t1") =>
    item(
      "time.folder.add",
      { parentId, afterId },
      { folderId: "f9", parentId, afterId, title: "卷二", description: "" },
      { exists: false, folderId: "f9", siblings: ["t1", "f1", "t4"] },
    ),
  dissolve: () =>
    item(
      "time.folder.dissolve",
      { folderId: "f1" },
      { folderId: "f1" },
      {
        exists: true,
        title: "卷一",
        description: "",
        parentId: null,
        position: 1,
        childIds: ["t2", "t3"],
        children: [
          { id: "t2", title: "夜试" },
          { id: "t3", title: "名册" },
        ],
      },
    ),
};

function shown(verdict: ChangeVerdict): { before: Record<string, string | null>; after: Record<string, string | null> } {
  if (verdict.outcome === "unrecognised" || verdict.outcome === "ambiguous") throw new Error(verdict.outcome);
  const detail = verdict.detail;
  if (detail.of !== "structural") throw new Error(detail.of);
  const flat = (fields: typeof detail.after) => Object.fromEntries(Object.entries(fields).map(([key, view]) => [key, view.value]));
  return { before: "before" in detail && detail.before !== undefined ? flat(detail.before) : {}, after: flat(detail.after) };
}

describe("H 单 · 判定与卡面", () => {
  it("改参考资料的标题：卡上「名字 旧 → 新」，抬头「旧名 → 新名」；作者后来改过标题 → 已经变过", () => {
    const verdict = assess(ITEMS.rename(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { title: "巡夜司规矩" }, after: { title: "巡夜司规矩（新）" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "materialEdit", materialId: "m1", patch: { title: "巡夜司规矩（新）" } });
    expect(cardTitle(ITEMS.rename(), work())).toBe("参考资料修改：巡夜司规矩 → 巡夜司规矩（新）");
    expect(assess(ITEMS.rename("别的名字"), work()).outcome).toBe("drifted");
  });

  it("挪参考资料：「排到 巡夜司规矩之前那一份 → 南市地图 后面」；排到的那一份不在了 → 找不到", () => {
    const verdict = assess(ITEMS.move(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict).after).toEqual({ afterId: "南市地图 后面" });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "materialMove", materialId: "m1", afterId: "m3" });
    expect(assess(ITEMS.move("gone"), work()).outcome).toBe("missing");
    expect(cardTitle(ITEMS.move(), work())).toBe("参考资料移动：巡夜司规矩");
  });

  it("删参考资料：「参考资料 北衙旧档 → 删除」；已经删了 → 找不到；抬头取提议那一刻的名字", () => {
    const verdict = assess(ITEMS.remove(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { materialId: "北衙旧档" }, after: { materialId: "删除" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "materialRemove", materialId: "m2" });
    expect(assess(ITEMS.remove(), work(MATERIALS.filter((one) => one.id !== "m2"))).outcome).toBe("missing");
    expect(cardTitle(ITEMS.remove(), work([]))).toBe("参考资料删除：北衙旧档");
  });

  it("改节拍的一格：名字 / 颜色 / 跟着正文长各一格；改名的抬头「旧名 → 新名」；作者后来动过那一格 → 已经变过", () => {
    const rename = assess(ITEMS.beat({ title: "名册（改）" }, { title: "名册" }), work());
    expect(shown(rename)).toEqual({ before: { title: "名册" }, after: { title: "名册（改）" } });
    expect(rename.outcome === "ready" && rename.apply).toEqual({ to: "beatFields", beatId: "b2", patch: { title: "名册（改）" } });
    expect(cardTitle(ITEMS.beat({ title: "名册（改）" }, { title: "名册" }), work())).toBe("节拍修改：名册 → 名册（改）");

    const color = assess(ITEMS.beat({ color: "#d4679a" }, { color: "#5b8def" }), work());
    expect(shown(color)).toEqual({ before: { color: "#5b8def" }, after: { color: "#d4679a" } });
    expect(cardTitle(ITEMS.beat({ color: "#d4679a" }, { color: "#5b8def" }), work())).toBe("节拍修改：名册");

    const tail = assess(ITEMS.beat({ tailFollowing: true }, { tailFollowing: false }), work());
    expect(shown(tail)).toEqual({ before: { tailFollowing: "否" }, after: { tailFollowing: "是" } });

    expect(assess(ITEMS.beat({ color: "#d4679a" }, { color: "#000000" }), work()).outcome).toBe("drifted");
    expect(assess(ITEMS.beat({ color: "#d4679a" }, { color: "#5b8def" }), work(MATERIALS, [])).outcome).toBe("missing");
    // 一次改两格不是这一类（后端一个 action 只写一格）。
    expect(assess(ITEMS.beat({ color: "#d4679a", title: "x" }, { color: "#5b8def", title: "名册" }), work()).outcome).toBe("unrecognised");
  });

  it("新建时间分组：名字、放在、排在谁后面（写名字，最上层 / 最前面）；上级不是分组、前一个不在那一层 → 找不到", () => {
    const verdict = assess(ITEMS.folderAdd(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict).after).toEqual({ title: "卷二", parentId: "最上层", afterId: "入司" });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({
      to: "timeFolderAdd",
      folderId: "f9",
      parentId: null,
      afterId: "t1",
      title: "卷二",
      description: "",
    });
    expect(shown(assess(ITEMS.folderAdd("f1", null), work())).after).toEqual({ title: "卷二", parentId: "卷一", afterId: "最前面" });
    expect(assess(ITEMS.folderAdd("t1", null), work()).outcome).toBe("missing");
    expect(assess(ITEMS.folderAdd(null, "t2"), work()).outcome).toBe("missing");
    // 查不到、原值像编号（后端铸的 ULID）：说「书里没有的一个分组 / 一个时间点」，不印编号，~~「书里没有的一样东西」~~（缺省那一档）。
    const gone = "01M4XG9MBKXHPRZTNFA493F7GG";
    const lost = assess(ITEMS.folderAdd(gone, gone), work());
    expect(lost.outcome).toBe("missing");
    expect(shown(lost).after).toEqual({ title: "卷二", parentId: "书里没有的一个分组", afterId: "书里没有的一个时间点" });
    expect(cardTitle(ITEMS.folderAdd(), work())).toBe("时间分组新增：卷二");
  });

  it("解散时间分组：「分组 卷一 → 解散（里面 2 个接到它原来的位置）」；不在了 / 不是分组 → 找不到", () => {
    const verdict = assess(ITEMS.dissolve(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { folderId: "卷一" }, after: { folderId: TIME_FOLDER_DISSOLVED(2) } });
    expect(TIME_FOLDER_DISSOLVED(2)).toBe("解散（里面 2 个接到它原来的位置）");
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "timeFolderDissolve", folderId: "f1" });
    expect(assess(ITEMS.dissolve(), work(MATERIALS, BEATS, NODES.filter((one) => one.id !== "f1"))).outcome).toBe("missing");
    expect(cardTitle(ITEMS.dissolve(), work())).toBe("时间分组解散：卷一");
  });
});

const RECEIPT = {} as ApplyReceipt;

function recordOf(apply: ChangeApply, before: UndoWork = undoWork(), after: UndoWork = undoWork()): Application {
  // 第 3–5 批的记录前端不拼了：拿后端抄本 / 老形状抄本（`test-fixtures/backendRecord.ts`）。
  const one = applicationOf(apply, before, after, RECEIPT) ?? backendRecordOf(apply, before, after, RECEIPT) ?? legacyDeleteRecordOf(apply, before);
  if (one === null) throw new Error(`没记下：${apply.to}`);
  return one;
}

function adopted(kind: string, application: Application): ChangeItemView {
  return { ...item(kind, {}, {}, {}), status: "adopted", application: application as ChangeItemView["application"] };
}

/** 挪完之后的那一份资料（m1 排到 m3 后面）。 */
const MOVED = [material("m2", "北衙旧档", 0), material("m3", "南市地图", 1), material("m1", "巡夜司规矩", 2)];
/** 解散之后的时间轴：t2、t3 接到 f1 原来那一格。 */
const DISSOLVED: readonly TimeNode[] = [
  node("t1", "point", "入司", null, 0),
  node("t2", "point", "夜试", null, 1),
  node("t3", "point", "名册", null, 2),
  node("t4", "point", "雨夜", null, 3),
];

describe("H 单 · 采纳记录", () => {
  const cases: [string, ChangeApply, UndoWork][] = [
    ["materialMove", { to: "materialMove", materialId: "m1", afterId: "m3" }, undoWork(MOVED)],
    ["materialRemove", { to: "materialRemove", materialId: "m2" }, undoWork(MATERIALS.filter((one) => one.id !== "m2"))],
    ["beatFields", { to: "beatFields", beatId: "b2", patch: { color: "#d4679a" } }, undoWork()],
    ["timeFolderDissolve", { to: "timeFolderDissolve", folderId: "f1" }, undoWork(MATERIALS, BEATS, DISSOLVED)],
  ];

  it.each(cases)("%s：键集合恰好是合同那一张、读得回来", (kind, apply, after) => {
    const one = recordOf(apply, undoWork(), after);
    expect(Object.keys(one).sort()).toEqual([...applicationContract.kinds[kind].fields].sort());
    expect(parseApplication(JSON.parse(JSON.stringify(one)))).toEqual(one);
  });

  it("timeFolderAdd：记录由后端拼（键集合照合同、读得回来，前端不再拼）", () => {
    expect(
      applicationOf(
        { to: "timeFolderAdd", folderId: "f9", parentId: null, afterId: "t1", title: "卷二", description: "" },
        undoWork(),
        undoWork(),
        RECEIPT,
      ),
    ).toBeNull();
    const one: Application = { kind: "timeFolderAdd", folderId: "f9", parentId: null, afterId: "t1", title: "卷二", description: "" };
    expect(Object.keys(one).sort()).toEqual([...applicationContract.kinds.timeFolderAdd.fields].sort());
    expect(parseApplication(JSON.parse(JSON.stringify(one)))).toEqual(one);
  });

  it("记下的那几格：删资料记四格和它排第几；解散分组记它原来的样子、排第几、里面按先后那几个；改节拍那一格的「前」是按下采纳那一刻的", () => {
    expect(recordOf({ to: "materialRemove", materialId: "m2" })).toEqual({
      kind: "materialRemove",
      materialId: "m2",
      title: "北衙旧档",
      body: "北衙旧档的正文",
      useWhen: "北衙旧档时",
      position: 1,
    });
    expect(recordOf({ to: "timeFolderDissolve", folderId: "f1" }, undoWork(), undoWork(MATERIALS, BEATS, DISSOLVED))).toEqual({
      kind: "timeFolderDissolve",
      folderId: "f1",
      title: "卷一",
      description: "",
      parentId: null,
      position: 1,
      childIds: ["t2", "t3"],
    });
    expect(recordOf({ to: "beatFields", beatId: "b2", patch: { tailFollowing: true } })).toEqual({
      kind: "beatFields",
      beatId: "b2",
      before: { tailFollowing: false },
      after: { tailFollowing: true },
    });
  });

  it("读不懂的形状读成 `null`（撤回那一格说「已经修改，无法撤回」，不猜）", () => {
    expect(parseApplication({ kind: "beatFields", beatId: "b2", before: { color: "#5b8def" }, after: { title: "x" } })).toBeNull();
    expect(parseApplication({ kind: "beatFields", beatId: "b2", before: { color: 1 }, after: { color: "#5b8def" } })).toBeNull();
    expect(parseApplication({ kind: "timeFolderDissolve", folderId: "f1", title: "卷一", description: "", parentId: null, position: 1, childIds: ["t2", "t2"] })).toBeNull();
    expect(parseApplication({ kind: "materialRemove", materialId: "m2", title: "x", body: "y", useWhen: "z", position: -1 })).toBeNull();
  });

  it("已采纳的卡照记录画：删资料「北衙旧档 → 删除」，解散「卷一 → 解散（里面 2 个…）」", () => {
    expect(settledShow(adopted("material.remove", recordOf({ to: "materialRemove", materialId: "m2" })), work([]))).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { materialId: { label: "参考资料", value: "北衙旧档" } },
        after: { materialId: { label: "参考资料", value: "删除" } },
      },
    });
    const dissolved = settledShow(
      adopted("time.folder.dissolve", recordOf({ to: "timeFolderDissolve", folderId: "f1" }, undoWork(), undoWork(MATERIALS, BEATS, DISSOLVED))),
      work(MATERIALS, BEATS, DISSOLVED),
    );
    expect(dissolved?.of === "detail" && dissolved.detail.of === "structural" && dissolved.detail.after.folderId.value).toBe(TIME_FOLDER_DISSOLVED(2));
  });
});

describe("H 单 · 撤回", () => {
  const undo = (kind: string, apply: ChangeApply, now: UndoWork, before: UndoWork = undoWork(), after: UndoWork = now) =>
    assessUndo(adopted(kind, recordOf(apply, before, after)), now);

  it("撤回删资料：照记录原样建回来（同 id、四格、同位置）；那一份又有了就撤不回", () => {
    const now = undoWork(MATERIALS.filter((one) => one.id !== "m2").map((one, at) => ({ ...one, position: at })));
    expect(undo("material.remove", { to: "materialRemove", materialId: "m2" }, now)).toEqual({
      outcome: "revertible",
      apply: { to: "materialRestore", materialId: "m2", position: 1, title: "北衙旧档", body: "北衙旧档的正文", useWhen: "北衙旧档时" },
    });
    expect(undo("material.remove", { to: "materialRemove", materialId: "m2" }, undoWork(), undoWork(), now).outcome).toBe("modified");
  });

  it("撤回挪资料：全书那一串还是挪完之后那样才撤（排回原来前面那一份后面）；数目变了说出来", () => {
    const apply: ChangeApply = { to: "materialMove", materialId: "m1", afterId: "m3" };
    expect(undo("material.move", apply, undoWork(MOVED))).toEqual({
      outcome: "revertible",
      apply: { to: "materialMove", materialId: "m1", afterId: null },
    });
    const grown = undoWork([...MOVED, material("m4", "新资料", 3)]);
    expect(undo("material.move", apply, grown, undoWork(), undoWork(MOVED))).toEqual({ outcome: "modified", why: ORDER_MEMBERS_CHANGED("参考资料") });
  });

  it("撤回改节拍的一格：那一格还是写进去的那一份才撤，写回原来的；改色只动那一拍（不写进别的节拍）", () => {
    const apply: ChangeApply = { to: "beatFields", beatId: "b2", patch: { color: "#d4679a" } };
    const after = undoWork(MATERIALS, BEATS.map((one) => (one.id === "b2" ? { ...one, color: "#d4679a" } : one)));
    expect(undo("beat.fields", apply, after)).toEqual({
      outcome: "revertible",
      apply: { to: "beatFields", beatId: "b2", patch: { color: "#5b8def" } },
    });
    expect(undo("beat.fields", apply, undoWork()).outcome).toBe("modified");
  });

  it("撤回新建分组：还空着、名字没改才撤（删掉它）；里面已经放了东西就说出来", () => {
    const folderAdded = adopted("time.folder.add", { kind: "timeFolderAdd", folderId: "f9", parentId: null, afterId: "t1", title: "卷二", description: "" });
    const withFolder = [...NODES.map((one) => (one.parentId === null && one.position > 0 ? { ...one, position: one.position + 1 } : one)), node("f9", "folder", "卷二", null, 1)];
    expect(assessUndo(folderAdded, undoWork(MATERIALS, BEATS, withFolder))).toEqual({ outcome: "revertible", apply: { to: "timePointRemove", id: "f9" } });
    const filled = [...withFolder, node("t9", "point", "新的", "f9", 0)];
    expect(assessUndo(folderAdded, undoWork(MATERIALS, BEATS, filled))).toEqual({ outcome: "modified", why: TIME_FOLDER_ADD_NOT_EMPTY(1) });
  });

  it("撤回解散分组：在原处把分组建回来、里面那几个按原先后放回去；那几个后来挪过了就说出来", () => {
    const apply: ChangeApply = { to: "timeFolderDissolve", folderId: "f1" };
    expect(undo("time.folder.dissolve", apply, undoWork(MATERIALS, BEATS, DISSOLVED))).toEqual({
      outcome: "revertible",
      apply: { to: "timeFolderRegroup", folderId: "f1", parentId: null, position: 1, title: "卷一", description: "", childIds: ["t2", "t3"] },
    });
    const shuffled = DISSOLVED.map((one) => (one.id === "t2" ? { ...one, position: 2 } : one.id === "t3" ? { ...one, position: 1 } : one));
    expect(undo("time.folder.dissolve", apply, undoWork(MATERIALS, BEATS, shuffled), undoWork(), undoWork(MATERIALS, BEATS, DISSOLVED))).toEqual({
      outcome: "modified",
      why: TIME_FOLDER_REGROUP_MOVED,
    });
  });
});
