import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf as productApplicationOf,
  assessUndo,
  DELETED_FIELD,
  ENDS_GONE,
  FIELD_VALUES_TOUCHED,
  LINE_ADD_HAS_NODES,
  LINE_SETTINGS_TOUCHED,
  LINE_TEMPLATE_UNDO_DROPS,
  NODE_FIELD_VALUES_HOMELESS,
  nodeValuesDropped,
  ORDER_MEMBERS_CHANGED,
  parseApplication,
  VOLUME_ADD_HAS_CHAPTERS,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type TombstoneRead,
  type UndoWork,
} from "./changeList";
import type {
  Beat,
  CardCategory,
  Concept,
  FieldDef,
  Material,
  PlanNode,
  Relation,
  StoryLine,
  TimeNode,
  Volume,
  Work,
  WritingRule,
} from "./types";

import { backendRecordOf, legacyDeleteRecordOf } from "./test-fixtures/backendRecord";

/*
  第 3–5 批搬到后端以后前端 `applicationOf` 不再拼它们的记录（由后端拼）。这份测试里的撤回用例要一份真样子的记录当输入，
  拿测试抄本（`backendRecordOf` / `legacyDeleteRecordOf`，合同里冻住的那几条钉着它，产品那一侧拼不拼由 `adoptCases.contract.test.ts` 钉）；
  别的类照旧是产品那一份（第 1、2 批的照旧是 `null`）。
*/
function applicationOf(apply: ChangeApply, before: UndoWork, after: UndoWork, receipt: ApplyReceipt): Application | null {
  return (
    productApplicationOf(apply, before, after, receipt) ??
    backendRecordOf(apply, before, after, receipt) ??
    legacyDeleteRecordOf(apply, before)
  );
}
import {
  beatOfRow,
  beatStructureNow,
  chapterStructureNow,
  landChapters,
  landTextRefs,
  type BeatStructure,
  type ChapterStructure,
} from "./manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  splitBook,
} from "./structureSplit.testkit";
// 采纳记录的键集合，前后端各一条测试钉着它等于 `change_set.py` 的 `APPLICATION_FIELDS`。
import applicationsRaw from "../../contracts/change-applications.json?raw";

type ApplicationContract = {
  why: string;
  /** `legacyFields`：换过形状的那一类迁移之前的键集合（`planNodeMove` 的老形状，后端 `LEGACY_APPLICATION_FIELDS`）。 */
  kinds: Record<string, { fields: string[]; legacyFields?: string[]; proposalKind: string | null }>;
};

const applicationContract = JSON.parse(applicationsRaw) as ApplicationContract;

/**
 * 撤回判定（BU-F，`design.md` §4.2.4）。纯函数，喂的全是字面量。
 *
 * 每一类：一组撤得回（给出的那一笔写回去就是采纳之前的样子），外加那一类「撤得回的条件」每一条各一条撤不回。
 */

function item(application: Application | null, overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "adopted",
    application: application as ChangeItemView["application"],
    ...overrides,
  };
}

const time = (id: string, parentId: string | null, position: number, extra: Partial<TimeNode> = {}): TimeNode => ({
  id,
  parentId,
  position,
  kind: "point",
  title: id,
  description: "",
  ...extra,
});

const plan = (id: string, parentId: string | null, position: number, extra: Partial<PlanNode> = {}): PlanNode => ({
  id,
  lineId: "l1",
  parentId,
  position,
  title: id,
  body: "",
  textRefs: [],
  timePointId: null,
  fieldValues: {},
  ...extra,
});

const concept = (id: string, extra: Partial<Concept> = {}): Concept => ({
  aliases: [],
  fieldValues: {},
  id,
  title: id,
  type: "person",
  description: "",
  snapshots: {},
  existsFrom: null,
  existsUntil: null,
  ...extra,
});

const relation = (id: string, extra: Partial<Relation> = {}): Relation => ({
  aliases: [],
  fieldValues: {},
  id,
  aId: "k1",
  bId: "k2",
  type: "",
  value: "认识",
  directed: false,
  description: "",
  snapshots: {},
  existsFrom: null,
  existsUntil: null,
  ...extra,
});

/** 一卷：名字就是 id，卷纲空着。 */
const volumeRow = (id: string, position: number, overrides: Partial<Volume> = {}): Volume => ({
  id,
  position,
  title: id,
  outline: "",
  ...overrides,
});

/** 一章，只有被测的那几个字段值得写出来。 */
const chapterRow = (
  id: string,
  extra: Partial<UndoWork["chapters"][number]> = {},
): UndoWork["chapters"][number] => ({
  id,
  timePointId: null,
  title: id,
  volumeId: null,
  position: 0,
  beats: [],
  // 空串就是「还没写」章纲（`types.ts` 的 `Chapter.outline`）。撤回「新添一章」要比这一格。
  outline: "",
  ...extra,
});

/** 一个节拍，只有被测的那几格值得写出来。缺省是「还没定范围」。 */
const beatRow = (id: string, extra: Partial<Beat> = {}): Beat => ({
  id,
  position: 0,
  title: id,
  range: null,
  color: "#64748b",
  tailFollowing: false,
  ...extra,
});

/** 一张资料卡，只有被测的那几格值得写出来。 */
const materialRow = (id: string, extra: Partial<Material> = {}): Material => ({
  id,
  position: 0,
  title: id,
  useWhen: "",
  body: "",
  ...extra,
});

/** 一条写作守则。`enabled` 缺省是启用——停用是作者做过的一次决定，要写出来才算数。 */
const ruleRow = (id: string, text: string, extra: Partial<WritingRule> = {}): WritingRule => ({
  id,
  text,
  enabled: true,
  createdAt: "",
  updatedAt: "",
  sourceChangeItemId: null,
  scope: [],
  ...extra,
});

function work(overrides: Partial<UndoWork> = {}): UndoWork {
  return {
    chapterTexts: {},
    chapters: [chapterRow("c1")],
    timeNodes: [],
    lines: [{ id: "l1", position: 0, title: "主线", color: "#5b8def", description: "", fields: [] }],
    nodes: [],
    concepts: [concept("k1"), concept("k2")],
    relations: [],
    volumes: [],
    materials: [],
    writingRules: [],
    ...overrides,
  };
}

const NO_RECEIPT: ApplyReceipt = { createdId: null };

/** 采纳：对着 `before` 记下记录，再把 `after` 当成写完之后的作品。 */
function adopt(
  apply: ChangeApply,
  before: UndoWork,
  after: UndoWork,
  receipt: ApplyReceipt = NO_RECEIPT,
): ChangeItemView {
  const application = applicationOf(apply, before, after, receipt);
  expect(application).not.toBeNull();
  return item(application);
}

describe("采纳记录 · 读回来", () => {
  it("形状对的读得回；缺字段、类型不对、kind 不认识、旧条目都是 null", () => {
    const good: Application = { kind: "node", nodeId: "n1", before: "旧", after: "新" };
    expect(parseApplication(good)).toEqual(good);
    expect(parseApplication({ kind: "node", nodeId: "n1", before: "旧" })).toBeNull();
    expect(parseApplication({ kind: "node", nodeId: 1, before: "旧", after: "新" })).toBeNull();
    expect(parseApplication({ kind: "whatever" })).toBeNull();
    expect(parseApplication(null)).toBeNull();
    expect(parseApplication(undefined)).toBeNull();
    // 补丁只许那两个键。
    expect(
      parseApplication({ kind: "timePointEdit", timeNodeId: "t1", before: { title: "a", other: "x" }, after: {} }),
    ).toBeNull();
  });

  it("旧条目（没有采纳记录）、不是 adopted 的，一律撤不回", () => {
    expect(assessUndo(item(null), work())).toEqual({ outcome: "modified" });
    const good: Application = { kind: "node", nodeId: "n1", before: "旧", after: "新" };
    const now = work({ nodes: [plan("n1", null, 0, { body: "新" })] });
    expect(assessUndo(item(good), now).outcome).toBe("revertible");
    for (const status of ["pending", "rejected", "superseded", "stale", "reverted"] as const) {
      expect(assessUndo(item(good, { status }), now)).toEqual({ outcome: "modified" });
    }
  });
});

describe("撤回 · 改章名", () => {
  /** 采纳一条「把 `c1` 从 `before` 改名叫 `after`」。 */
  const renamed = (before: string, after: string): ChangeItemView =>
    adopt(
      { to: "chapterRename", chapterId: "c1", title: after },
      work({ chapters: [chapterRow("c1", { title: before })] }),
      work({ chapters: [chapterRow("c1", { title: after })] }),
    );

  it("改章名 · 撤回：写回的就是采纳之前那个名字", () => {
    const item = renamed("青绫纸", "夜巡");

    // 「前」是**按下采纳那一刻**的章名，不是提议那一刻的 `base.title`。
    expect(item.application).toEqual({
      kind: "chapterRename",
      chapterId: "c1",
      before: { title: "青绫纸" },
      after: { title: "夜巡" },
    });
    expect(assessUndo(item, work({ chapters: [chapterRow("c1", { title: "夜巡" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "chapterRename", chapterId: "c1", title: "青绫纸" },
    });
  });

  it("改章名 · 撤回：采纳后改过一个字 → 已经修改，无法撤回", () => {
    const item = renamed("青绫纸", "夜巡");
    // 一律「严格没变」才撤（D56）：多一个字也是变过，不做部分复原。
    expect(assessUndo(item, work({ chapters: [chapterRow("c1", { title: "夜巡行" })] }))).toEqual({
      outcome: "modified",
    });
  });

  it("改章名 · 撤回：这一章已经不在了 → 已经修改，无法撤回", () => {
    const item = renamed("青绫纸", "夜巡");
    expect(assessUndo(item, work({ chapters: [] }))).toEqual({ outcome: "modified" });
  });

  it("改章名 · 撤回：采纳之前这一章没有名字 → 撤不回，说为什么（写回空名会话那一层、后端都不收，按了必失败）", () => {
    // 旧包迁移出来的空名章（`renameChapter` 头上那一段）。fe-frozen 清点表：从前这里给「撤回」，按下去 `renameChapter`
    // 光杆 `return`，链上挂着别的一笔时就记成已撤回；没挂着就永远「撤回没写进去，可以再点一次」。
    const item = renamed("", "夜巡");
    expect(assessUndo(item, work({ chapters: [chapterRow("c1", { title: "夜巡" })] }))).toEqual({
      outcome: "modified",
      why: "这一章采纳之前没有名字，章名改不回「没有名字」，所以不能撤回",
    });
    // 光杆章号规整完也是空名（「第三章」）：同一件事。
    expect(assessUndo(renamed("第三章", "夜巡"), work({ chapters: [chapterRow("c1", { title: "夜巡" })] })).outcome).toBe(
      "modified",
    );
  });
});

describe("采纳记录 · 键集合", () => {
  it("采纳记录的键集合逐字等于后端合同", () => {
    const recorded = applicationOf(
      { to: "chapterRename", chapterId: "c1", title: "夜巡" },
      work({ chapters: [chapterRow("c1", { title: "青绫纸" })] }),
      work({ chapters: [chapterRow("c1", { title: "夜巡" })] }),
      NO_RECEIPT,
    );
    expect(recorded).not.toBeNull();

    // 键集合从合同 JSON 读，这一端不抄一份名单。
    expect(Object.keys(recorded ?? {}).sort()).toEqual(
      [...applicationContract.kinds["chapterRename"].fields].sort(),
    );

    // 再核到里边那一格：后端 `_validate_application` 对 `before` / `after` 要的是
    // **恰好** `{title}`，而且得是字符串。少一个键、多一个键、类型不对，一律读不回来
    // ——读回来了，采纳那一步才在服务端炸成 422，而屏幕上这一条已经记成采纳了。
    expect(parseApplication(recorded)).toEqual(recorded);
    expect(parseApplication({ ...recorded, after: { title: 1 } })).toBeNull();
    expect(parseApplication({ ...recorded, after: {} })).toBeNull();
    expect(parseApplication({ ...recorded, after: { title: "夜巡", other: "x" } })).toBeNull();
    expect(parseApplication({ ...recorded, before: { title: 1 } })).toBeNull();
  });

  it("改资料卡 · 采纳记录的键集合逐字等于后端合同", () => {
    const recorded = applicationOf(
      { to: "materialEdit", materialId: "m1", patch: { useWhen: "写值夜程序" } },
      work({ materials: [materialRow("m1", { useWhen: "写值夜" })] }),
      work({ materials: [materialRow("m1", { useWhen: "写值夜程序" })] }),
      NO_RECEIPT,
    );
    expect(recorded).not.toBeNull();

    expect(Object.keys(recorded ?? {}).sort()).toEqual(
      [...applicationContract.kinds["materialEdit"].fields].sort(),
    );
    expect(parseApplication(recorded)).toEqual(recorded);
    // 后端 `_validate_application` 对这两侧要的是**键 ⊆ `{title, body, useWhen}`**（~~`{body, useWhen}`~~，H 单起能改标题），不是「恰好」：
    // 只改一格是常态，两格也读得回来。表外的键、或者值不是字符串，才读不回来。
    expect(parseApplication({ ...recorded, after: { body: "甲", useWhen: "乙" } })).not.toBeNull();
    expect(parseApplication({ ...recorded, after: { color: "甲" } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { useWhen: 1 } })).toBeNull();
  });

  it("加进写作守则 · 采纳记录由后端拼（键集合逐字等于合同、读得回来，前端不再拼）", () => {
    expect(
      applicationOf(
        { to: "writingRuleAdd", ruleId: "r1", text: "别写回忆杀。", scope: [], sourceItemId: "i1" },
        work(),
        work({ writingRules: [ruleRow("r1", "别写回忆杀。")] }),
        NO_RECEIPT,
      ),
    ).toBeNull();
    const recorded: Application = { kind: "writingRuleAdd", ruleId: "r1", text: "别写回忆杀。", scope: [] };

    expect(Object.keys(recorded).sort()).toEqual(
      [...applicationContract.kinds["writingRuleAdd"].fields].sort(),
    );
    expect(parseApplication(recorded)).toEqual(recorded);
    // 空正文后端存不下（那一类单查 `text.strip()`），这一端同一道判据。
    expect(parseApplication({ ...recorded, text: "   " })).toBeNull();
  });

  it("新添一章 · 采纳记录由后端拼（键集合逐字等于合同、读得回来，前端不再拼）", () => {
    expect(
      applicationOf(
        {
          to: "chapterAdd",
          chapterId: "c9",
          volumeId: "v2",
          afterId: "c7",
          title: "过渡",
          text: "夜里没有人说话。",
          outline: "把南市那条线收一收。",
        },
        work(),
        work({ chapters: [chapterRow("c9", { title: "过渡", volumeId: "v2" })] }),
        NO_RECEIPT,
      ),
    ).toBeNull();
    const recorded: Application = {
      kind: "chapterAdd",
      chapterId: "c9",
      volumeId: "v2",
      afterId: "c7",
      title: "过渡",
      text: "夜里没有人说话。",
      outline: "把南市那条线收一收。",
    };

    expect(Object.keys(recorded).sort()).toEqual(
      [...applicationContract.kinds["chapterAdd"].fields].sort(),
    );
    expect(parseApplication(recorded)).toEqual(recorded);
    // 可空那两格收 `null`（卷外那一组 / 排在最前），别的格收严。
    expect(parseApplication({ ...recorded, volumeId: null, afterId: null })).not.toBeNull();
    // 空标题后端存不下（这一类单查 `title.strip()`），这一端同一道判据。
    expect(parseApplication({ ...recorded, title: "   " })).toBeNull();
    expect(parseApplication({ ...recorded, text: 1 })).toBeNull();
    expect(parseApplication({ ...recorded, outline: 1 })).toBeNull();
  });

  it("新资料卡 · 采纳记录由后端拼（键集合逐字等于合同、读得回来，前端不再拼）", () => {
    expect(
      applicationOf(
        {
          to: "materialAdd",
          materialId: "m9",
          afterId: "m1",
          title: "南市火情备忘",
          body: "夜禁三刻落锁。",
          useWhen: "写火情",
        },
        work(),
        work({ materials: [materialRow("m9", { title: "南市火情备忘" })] }),
        NO_RECEIPT,
      ),
    ).toBeNull();
    const recorded: Application = {
      kind: "materialAdd",
      materialId: "m9",
      afterId: "m1",
      title: "南市火情备忘",
      body: "夜禁三刻落锁。",
      useWhen: "写火情",
    };

    expect(Object.keys(recorded).sort()).toEqual(
      [...applicationContract.kinds["materialAdd"].fields].sort(),
    );
    expect(parseApplication(recorded)).toEqual(recorded);
    expect(parseApplication({ ...recorded, afterId: null })).not.toBeNull();
    expect(parseApplication({ ...recorded, title: " " })).toBeNull();
    expect(parseApplication({ ...recorded, useWhen: 1 })).toBeNull();
  });

  it("新添节拍 · 采纳记录由后端拼（键集合逐字等于合同、读得回来，前端不再拼）", () => {
    expect(
      applicationOf(
        {
          to: "beatAdd",
          beatId: "b9",
          chapterId: "c1",
          afterId: "b1",
          title: "火光",
          rangeStart: 37,
          rangeEnd: 45,
          color: "#64748b",
          tailFollowing: false,
        },
        work(),
        work(),
        NO_RECEIPT,
      ),
    ).toBeNull();
    const recorded: Application = {
      kind: "beatAdd",
      beatId: "b9",
      chapterId: "c1",
      afterId: "b1",
      title: "火光",
      rangeStart: 37,
      rangeEnd: 45,
      color: "#64748b",
      tailFollowing: false,
    };

    expect(Object.keys(recorded).sort()).toEqual(
      [...applicationContract.kinds["beatAdd"].fields].sort(),
    );
    expect(parseApplication(recorded)).toEqual(recorded);
    // 可空的：`afterId`（排在最前）、范围两格**一起**为 `null`（还没定范围）。
    expect(
      parseApplication({ ...recorded, afterId: null, rangeStart: null, rangeEnd: null }),
    ).not.toBeNull();
    // 后端 `_validate_application` 对这一类收严的几处，这一端同一道判据。
    expect(parseApplication({ ...recorded, title: " " })).toBeNull();
    expect(parseApplication({ ...recorded, rangeEnd: null })).toBeNull();
    expect(parseApplication({ ...recorded, rangeStart: 45, rangeEnd: 37 })).toBeNull();
    expect(parseApplication({ ...recorded, tailFollowing: "否" })).toBeNull();
    expect(parseApplication({ ...recorded, color: null })).toBeNull();
  });

  it("改节拍范围 · 采纳记录的键集合逐字等于后端合同", () => {
    const recorded = applicationOf(
      { to: "beatRange", beatId: "b1", rangeStart: 0, rangeEnd: 45 },
      // 按下采纳那一刻 `b1` 压着 [0,35]——「前」从这一份作品上取，不从 base 上取。
      work({
        chapters: [chapterRow("c1", { beats: [beatRow("b1", { range: { start: 0, end: 35 } })] })],
      }),
      work(),
      NO_RECEIPT,
    );
    expect(recorded).not.toBeNull();

    expect(Object.keys(recorded ?? {}).sort()).toEqual(
      [...applicationContract.kinds["beatRange"].fields].sort(),
    );
    // **没有 `chapterId`**（`design.md §6.1.8` 第 1 条）。
    expect(recorded).toEqual({
      kind: "beatRange",
      beatId: "b1",
      before: { rangeStart: 0, rangeEnd: 35 },
      after: { rangeStart: 0, rangeEnd: 45 },
    });
    expect(parseApplication(recorded)).toEqual(recorded);
    expect(
      parseApplication({ ...recorded, after: { rangeStart: null, rangeEnd: null } }),
    ).not.toBeNull();
    // 两侧各**恰好**两个键，而且两格合起来是一段合法的范围。
    expect(parseApplication({ ...recorded, before: { rangeStart: 0 } })).toBeNull();
    expect(
      parseApplication({ ...recorded, before: { rangeStart: 0, rangeEnd: 35, chapterId: "c1" } }),
    ).toBeNull();
    expect(parseApplication({ ...recorded, after: { rangeStart: 5, rangeEnd: null } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { rangeStart: 45, rangeEnd: 45 } })).toBeNull();

    // 按下采纳那一刻节拍就已经不在了：记不下来，回 `null`，不编一份「前」。
    expect(
      applicationOf({ to: "beatRange", beatId: "b1", rangeStart: 0, rangeEnd: 45 }, work(), work(), NO_RECEIPT),
    ).toBeNull();
  });

  it("挪章 · 采纳记录的键集合逐字等于后端合同", () => {
    // 按下采纳那一刻 `c2` 在卷一 [c1, c2]；写完之后在卷二 [c7, c2]。
    const recorded = applicationOf(
      { to: "chapterMove", chapterId: "c2", volumeId: "v2", afterId: "c7" },
      work({
        chapters: [
          chapterRow("c1", { volumeId: "v1", position: 0 }),
          chapterRow("c2", { volumeId: "v1", position: 1 }),
          chapterRow("c7", { volumeId: "v2", position: 0 }),
        ],
      }),
      work({
        chapters: [
          chapterRow("c1", { volumeId: "v1", position: 0 }),
          chapterRow("c7", { volumeId: "v2", position: 0 }),
          chapterRow("c2", { volumeId: "v2", position: 1 }),
        ],
      }),
      NO_RECEIPT,
    );
    expect(recorded).not.toBeNull();

    expect(Object.keys(recorded ?? {}).sort()).toEqual(
      [...applicationContract.kinds["chapterMove"].fields].sort(),
    );
    expect(recorded).toEqual({
      kind: "chapterMove",
      chapterId: "c2",
      before: { volumeId: "v1", siblings: ["c1", "c2"] },
      after: { volumeId: "v2", siblings: ["c7", "c2"] },
    });
    expect(parseApplication(recorded)).toEqual(recorded);
    // 卷外那一组是 `null`，是真值。
    expect(
      parseApplication({ ...recorded, before: { volumeId: null, siblings: ["c2"] } }),
    ).not.toBeNull();
    // 后端 `_volume_siblings` 收严的几处：两侧恰好两个键、顺序不重复、含这一章。
    expect(parseApplication({ ...recorded, after: { siblings: ["c7", "c2"] } })).toBeNull();
    expect(
      parseApplication({ ...recorded, after: { volumeId: "v2", siblings: ["c7", "c2"], extra: 1 } }),
    ).toBeNull();
    expect(parseApplication({ ...recorded, after: { volumeId: "v2", siblings: ["c7", "c2", "c7"] } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { volumeId: "v2", siblings: ["c7"] } })).toBeNull();
    expect(parseApplication({ ...recorded, before: { volumeId: 1, siblings: ["c2"] } })).toBeNull();

    // 写完之后目标组里没有它（那一笔没落下去）：记不下来，回 `null`，不编一份。
    expect(
      applicationOf(
        { to: "chapterMove", chapterId: "c2", volumeId: "v2", afterId: "c7" },
        work({ chapters: [chapterRow("c2", { volumeId: "v1" })] }),
        work({ chapters: [chapterRow("c2", { volumeId: "v1" })] }),
        NO_RECEIPT,
      ),
    ).toBeNull();
  });

  it("挪节拍 · 采纳记录的键集合逐字等于后端合同", () => {
    const recorded = applicationOf(
      { to: "beatMove", beatId: "b1", chapterId: "c1", afterId: "b2" },
      work({
        chapters: [
          chapterRow("c1", { beats: [beatRow("b1", { position: 0 }), beatRow("b2", { position: 1 })] }),
        ],
      }),
      // 数组先后故意和 `position` 反着摆：记录按 `position` 排，不按数组。
      work({
        chapters: [
          chapterRow("c1", { beats: [beatRow("b1", { position: 1 }), beatRow("b2", { position: 0 })] }),
        ],
      }),
      NO_RECEIPT,
    );
    expect(recorded).not.toBeNull();

    expect(Object.keys(recorded ?? {}).sort()).toEqual(
      [...applicationContract.kinds["beatMove"].fields].sort(),
    );
    expect(recorded).toEqual({
      kind: "beatMove",
      beatId: "b1",
      chapterId: "c1",
      before: { siblings: ["b1", "b2"] },
      after: { siblings: ["b2", "b1"] },
    });
    expect(parseApplication(recorded)).toEqual(recorded);
    expect(parseApplication({ ...recorded, before: { siblings: ["b1", "b2"], chapterId: "c1" } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { siblings: ["b2", "b1", "b2"] } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { siblings: ["b2"] } })).toBeNull();
    expect(parseApplication({ ...recorded, chapterId: null })).toBeNull();
  });
});

describe("采纳记录 · 键集合（删章 / 删节拍）", () => {
  const cases = [
    { name: "删章", apply: { to: "chapterRemove", id: "c2" }, kind: "chapterRemove" },
    { name: "删节拍", apply: { to: "beatRemove", id: "b5" }, kind: "beatRemove" },
  ] as const;

  /*
    ~~`applicationOf` 拼出 `{kind, targetId, tombstoneId}`、没拿到墓碑 id 就记不下来~~：这两类搬到了后端（采纳搬到后端第 1 批），记录在后端删的那一刻拼，
    拼法冻在 `contracts/adopt-cases.json` 的 `records` 里、后端照它对拍。这一端还要读得懂它（撤回、已采纳的卡照记录画）。
  */
  for (const one of cases) {
    it(`${one.name} · 记录由后端拼：键集合逐字等于后端合同、这一端读得懂；前端不再拼`, () => {
      const recorded = { kind: one.kind, targetId: one.apply.id, tombstoneId: "stone" };
      // 键集合从合同 JSON 读，这一端不抄一份名单。
      expect(Object.keys(recorded).sort()).toEqual([...applicationContract.kinds[one.kind].fields].sort());
      expect(parseApplication(recorded)).toEqual(recorded);
      expect(parseApplication({ ...recorded, tombstoneId: undefined })).toBeNull();
      expect(parseApplication({ ...recorded, targetId: 1 })).toBeNull();
      expect(applicationOf(one.apply, work(), work(), NO_RECEIPT)).toBeNull();
    });
  }
});

describe("撤回 · 删章（读墓碑；后端 validate_chapter 再判一遍）", () => {
  /*
   * 采纳之后的书：卷一 [c1, c3]（`c2` 删了，原来排第 2）、卷二 [c7]。`c3` 有节拍 `b30`，`c7` 有 `b70`。
   * 计划节点 `n1` 上还剩两处引用，号是 0 和 3——中间那两个号一个是被删章带走的 `r2`（2），一个是作者早先
   * 删掉的（1），号不重编，所以本来就不连续。
   */
  const after = (rest: Partial<UndoWork> = {}): UndoWork =>
    work({
      volumes: [volumeRow("v1", 0), volumeRow("v2", 1)],
      chapters: [
        chapterRow("c1", { volumeId: "v1", position: 0 }),
        chapterRow("c3", { volumeId: "v1", position: 1, beats: [beatRow("b30")] }),
        chapterRow("c7", { volumeId: "v2", position: 0, beats: [beatRow("b70")] }),
      ],
      timeNodes: [time("t1", null, 0), time("t2", null, 1)],
      nodes: [
        plan("n1", null, 0, {
          textRefs: [
            { id: "r1", position: 0, from: { chapterId: "c1", beatId: null }, to: { chapterId: "c3", beatId: "b30" }, timePointId: null },
            { id: "r3", position: 3, from: { chapterId: "c3", beatId: null }, to: { chapterId: "c3", beatId: null }, timePointId: null },
          ],
        }),
        plan("n2", null, 1),
      ],
      ...rest,
    });

  /** `capture_chapter` 那一份：键是 `chapter_row` / `beat_row` / `text_ref_row` 的驼峰那一面。 */
  const payload = {
    chapter: { id: "c2", volumeId: "v1", position: 1, title: "名册", text: "旧档。", outline: "", timePointId: "t1" },
    beats: [
      { id: "b20", chapterId: "c2", position: 0, title: "点名", rangeStart: 0, rangeEnd: 3, color: "#64748b", tailFollowing: true },
    ],
    textRefs: [
      // 一端在删掉的这一章（连它的节拍 `b20`，跟着一起回来，不查），另一端在别卷的 `c7` / `b70`。
      { id: "r2", nodeId: "n1", position: 2, fromChapterId: "c2", fromBeatId: "b20", toChapterId: "c7", toBeatId: "b70", timePointId: "t2" },
    ],
    siblingsAfter: ["c1", "c3"],
  };
  const stone = (overrides: Partial<TombstoneRead> = {}): TombstoneRead => ({
    kind: "chapterRemove",
    targetId: "c2",
    payload,
    ...overrides,
  });
  const removed = item({ kind: "chapterRemove", targetId: "c2", tombstoneId: "stone" });

  it("删章 · 撤回：前提都在 → 交给后端复原", () => {
    // 5174 上：卡上「已采纳」旁边有「撤回」。
    expect(assessUndo(removed, after(), stone())).toEqual({
      outcome: "revertible",
      apply: { to: "restoreRemoved", itemId: "i1" },
    });
  });

  it("删章 · 撤回：采纳后别处改动让前端判不过 → 已经修改，无法撤回", () => {
    // 5174 上：卡上「已经修改，无法撤回」，没有按钮。挑最常见的三种，每一种只动一处。
    // 原位置被占：卷一里又添了一章，排在原来那个位置上。
    const [c1, c3, c7] = after().chapters;
    const occupied = after({
      chapters: [c1, chapterRow("c9", { volumeId: "v1", position: 1 }), { ...c3, position: 2 }, c7],
    });
    expect(assessUndo(removed, occupied, stone())).toEqual({ outcome: "modified" });
    // 原卷没了。
    expect(assessUndo(removed, after({ volumes: [volumeRow("v2", 1)] }), stone())).toEqual({ outcome: "modified" });
    // 引用另一端的章没了（`c7` 在卷二，卷一那一组一格没动）。
    const noC7 = after();
    expect(assessUndo(removed, { ...noC7, chapters: noC7.chapters.slice(0, 2) }, stone())).toEqual({
      outcome: "modified",
    });
  });

  it("删章 · 撤回：前端先判与后端 validate_chapter 的原因逐条对上", () => {
    const base = after();
    const withChapters = (chapters: UndoWork["chapters"]) => ({ ...base, chapters });
    const [c1, c3, c7] = base.chapters;
    const n1 = base.nodes[0];
    // 每一条只动一处，后面注释是后端那一条原因的字样。
    const cases: [string, UndoWork][] = [
      ["chapter ids are no longer absent", withChapters([...base.chapters, chapterRow("c2")])],
      ["beat ids are no longer absent", withChapters([c1, c3, { ...c7, beats: [...c7.beats, beatRow("b20", { position: 1 })] }])],
      ["chapter volume is missing", { ...base, volumes: [volumeRow("v2", 1)] }],
      ["sibling order changed", withChapters([{ ...c1, position: 1 }, { ...c3, position: 0 }, c7])],
      ["chapter time point is missing", { ...base, timeNodes: [time("t2", null, 0)] }],
      [
        "text_ref ids are no longer absent",
        { ...base, nodes: [n1, plan("n2", null, 1, { textRefs: [{ ...n1.textRefs[0], id: "r2" }] })] },
      ],
      ["text reference plan node is missing", { ...base, nodes: [plan("n2", null, 1)] }],
      [
        "text reference position is occupied",
        { ...base, nodes: [{ ...n1, textRefs: [...n1.textRefs, { ...n1.textRefs[0], id: "r9", position: 2 }] }, base.nodes[1]] },
      ],
      ["text reference time point is missing", { ...base, timeNodes: [time("t1", null, 0)] }],
      ["text reference chapter is missing", withChapters([c1, c3])],
      ["text reference beat is missing", withChapters([c1, c3, { ...c7, beats: [] }])],
    ];
    for (const [reason, now] of cases) {
      expect([reason, assessUndo(removed, now, stone()).outcome]).toEqual([reason, "modified"]);
    }
    // 在删掉的这一章里的那一端不查：`b20` 现在哪儿都没有，它跟着这一章一起回来。
    expect(assessUndo(removed, base, stone()).outcome).toBe("revertible");
    // 没拿到墓碑、墓碑不是这一条的，一样撤不回。
    expect(assessUndo(removed, base, null)).toEqual({ outcome: "modified" });
    expect(assessUndo(removed, base, stone({ targetId: "c3" }))).toEqual({ outcome: "modified" });
    expect(assessUndo(removed, base, stone({ kind: "beatRemove" }))).toEqual({ outcome: "modified" });
    // 墓碑读不懂（缺一组）：不猜，撤不回。
    const { textRefs: _dropped, ...partial } = payload;
    expect(assessUndo(removed, base, stone({ payload: partial }))).toEqual({ outcome: "modified" });
  });
});

describe("撤回 · 删节拍（读墓碑；后端 validate_beat 再判一遍）", () => {
  // 「青绫纸」三段，偏移是 UTF-16：第一段 [0,9]、第二段 [11,35]、第三段 [37,45]。
  const TEXT = "雨落到第三更才停。\n\n信是用旧年的青绫纸封的。这种纸只在北衙内库里有。\n\n可火光已经亮了。";

  /** 采纳之后的书：`c3` 剩 [b4 第一段, b6 第三段]，`b5`（第二段）删了；`c1` 另有一个节拍 `b1`。 */
  const after = (rest: Partial<UndoWork> = {}, beats = [
    beatRow("b4", { position: 0, range: { start: 0, end: 9 } }),
    beatRow("b6", { position: 1, range: { start: 37, end: 45 } }),
  ]): UndoWork =>
    work({
      chapterTexts: { c3: TEXT },
      chapters: [chapterRow("c1", { beats: [beatRow("b1")] }), chapterRow("c3", { beats })],
      ...rest,
    });

  const beat = { id: "b5", chapterId: "c3", position: 1, title: "未拆的信", rangeStart: 11, rangeEnd: 35, color: "#64748b", tailFollowing: false };
  const stone = (over: Record<string, unknown> = {}): TombstoneRead => ({
    kind: "beatRemove",
    targetId: "b5",
    payload: { beat: { ...beat, ...over }, siblingsAfter: ["b4", "b6"] },
  });
  const removed = item({ kind: "beatRemove", targetId: "b5", tombstoneId: "stone" });

  it("删节拍 · 撤回：前提都在 → 交给后端复原", () => {
    expect(assessUndo(removed, after(), stone())).toEqual({
      outcome: "revertible",
      apply: { to: "restoreRemoved", itemId: "i1" },
    });
  });

  it("删节拍 · 撤回：正文删短放不下 → 已经修改，无法撤回", () => {
    // 5174 上：采纳之后作者把第二段删了一半，卡上「已经修改，无法撤回」，没有按钮。
    // 其余两个节拍一格没动（第三段那个挪到前面、范围照样合法），拦住它的只有「落在正文里」那一道。
    const cut = "雨落到第三更才停。\n\n信是用旧年的";
    const moved = [
      beatRow("b4", { position: 0, range: { start: 0, end: 9 } }),
      beatRow("b6", { position: 1, range: null }),
    ];
    expect(assessUndo(removed, after({ chapterTexts: { c3: TEXT } }, moved), stone()).outcome).toBe("revertible");
    expect(assessUndo(removed, after({ chapterTexts: { c3: cut } }, moved), stone())).toEqual({ outcome: "modified" });
  });

  it("删节拍 · 撤回：前端先判与后端 validate_beat 的原因逐条对上", () => {
    const base = after();
    const cases: [string, UndoWork][] = [
      ["beat ids are no longer absent", { ...base, chapters: [chapterRow("c1", { beats: [beatRow("b5")] }), base.chapters[1]] }],
      ["beat chapter is missing", { ...base, chapters: [base.chapters[0]] }],
      [
        "sibling order changed",
        after({}, [beatRow("b6", { position: 0, range: { start: 37, end: 45 } }), beatRow("b4", { position: 1, range: { start: 0, end: 9 } })]),
      ],
      ["beat range is outside chapter text", after({ chapterTexts: { c3: TEXT.slice(0, 30) } }, [beatRow("b4", { position: 0, range: { start: 0, end: 9 } }), beatRow("b6", { position: 1 })])],
      [
        "beat range overlaps existing beat",
        after({}, [beatRow("b4", { position: 0, range: { start: 0, end: 12 } }), beatRow("b6", { position: 1, range: { start: 37, end: 45 } })]),
      ],
    ];
    for (const [reason, now] of cases) {
      expect([reason, assessUndo(removed, now, stone()).outcome]).toEqual([reason, "modified"]);
    }
    // 首尾相接不算重叠（半开区间）。
    const touching = after({}, [beatRow("b4", { position: 0, range: { start: 0, end: 11 } }), beatRow("b6", { position: 1, range: { start: 35, end: 45 } })]);
    expect(assessUndo(removed, touching, stone()).outcome).toBe("revertible");
    // 原来还没定范围：不查落不落得下。
    expect(
      assessUndo(removed, after({ chapterTexts: { c3: "" } }), stone({ rangeStart: null, rangeEnd: null })).outcome,
    ).toBe("revertible");
    // 范围只有一头：后端那一条同样判它不合法。
    expect(assessUndo(removed, base, stone({ rangeEnd: null }))).toEqual({ outcome: "modified" });
  });
});

describe("撤回 · 改资料卡", () => {
  /** 一本只有 `m1` 的书；两格分开给，好问「动的是哪一格」。 */
  const card = (useWhen: string, body = "旧例照抄。") =>
    work({ materials: [materialRow("m1", { title: "巡夜司规矩", useWhen, body })] });

  /** 采纳一条**只改「使用提示」**的提议。 */
  const edited = (): ChangeItemView =>
    adopt(
      { to: "materialEdit", materialId: "m1", patch: { useWhen: "写值夜程序、报火旧例" } },
      card("写值夜"),
      card("写值夜程序、报火旧例"),
    );

  it("改资料卡 · 撤回：写回的只有采纳之前那一格", () => {
    const one = edited();

    // 记录两侧的键集合一样宽，就是这一笔真的写了的那一格；正文那一格一个字都没进来。
    expect(one.application).toEqual({
      kind: "materialEdit",
      materialId: "m1",
      before: { useWhen: "写值夜" },
      after: { useWhen: "写值夜程序、报火旧例" },
    });
    expect(assessUndo(one, card("写值夜程序、报火旧例"))).toEqual({
      outcome: "revertible",
      apply: { to: "materialEdit", materialId: "m1", patch: { useWhen: "写值夜" } },
    });
  });

  it("改资料卡 · 撤回：采纳后改过一个字 → 已经修改，无法撤回", () => {
    // 一律「严格没变」才撤（D56）：多一个句号也是变过。
    expect(assessUndo(edited(), card("写值夜程序、报火旧例。"))).toEqual({ outcome: "modified" });
  });

  it("改资料卡 · 撤回：作者动的是另一格 → 照样撤得回", () => {
    // D56 说的是「**这一笔写过的那几格**严格没变」，不是「整张卡没变」。拿整张卡比，
    // 作者在正文里敲一个字，一条本来撤得回的提议就没有按钮了。
    expect(assessUndo(edited(), card("写值夜程序、报火旧例", "作者重写过了。"))).toEqual({
      outcome: "revertible",
      apply: { to: "materialEdit", materialId: "m1", patch: { useWhen: "写值夜" } },
    });
  });

  it("改资料卡 · 撤回：卡已经删了 → 已经修改，无法撤回", () => {
    expect(assessUndo(edited(), work())).toEqual({ outcome: "modified" });
  });
});

describe("改设定卡的几格（card.fields，作者 10-06）· 采纳记录与撤回", () => {
  /** 沈砚（k1）：分类、正文两格；关系 rel1 线上写着「怀疑」。 */
  const book = (type: string, description: string, value = "怀疑") =>
    work({
      concepts: [concept("k1", { type, description }), concept("k2")],
      relations: [relation("rel1", { type: "", value })],
    });

  /** 采纳一条「换分类 + 带出来的模板正文」：人物（正文是人物的模板原样）→ 势力。 */
  const retyped = (): ChangeItemView =>
    adopt(
      { to: "cardFields", cardKind: "concept", id: "k1", patch: { cardType: "势力", description: "宗旨：" } },
      book("人物", "外貌："),
      book("势力", "宗旨："),
    );

  it("记录的键集合逐字等于后端合同；两侧同一组键，就是这一笔写了的那几格", () => {
    const one = retyped();
    expect(Object.keys(one.application as object).sort()).toEqual([...applicationContract.kinds["cardFields"].fields].sort());
    expect(one.application).toEqual({
      kind: "cardFields",
      cardKind: "concept",
      cardId: "k1",
      before: { cardType: "人物", description: "外貌：" },
      after: { cardType: "势力", description: "宗旨：" },
    });
    expect(parseApplication(one.application)).toEqual(one.application);
    // 后端 `_validate_application` 收不下的那几种，这一端也读不回来。
    const recorded = one.application as Record<string, unknown>;
    expect(parseApplication({ ...recorded, before: { cardType: "人物" } })).toBeNull();
    expect(parseApplication({ ...recorded, before: {}, after: {} })).toBeNull();
    // ~~概念卡 `{title}` 读不回来~~：E 单起概念卡改名是认得的一格；关系卡没有名字，那一种照旧读不回来。
    expect(parseApplication({ ...recorded, cardKind: "relation", before: { title: "x" }, after: { title: "y" } })).toBeNull();
    expect(parseApplication({ ...recorded, before: { value: "a" }, after: { value: "b" } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { cardType: 1, description: "" } })).toBeNull();
    // 关系卡可以有「值」。
    expect(
      parseApplication({ ...recorded, cardKind: "relation", before: { value: "怀疑" }, after: { value: "猜忌" } }),
    ).not.toBeNull();
  });

  it("撤回：分类、正文都还是写进去时的样子 → 两格一起写回采纳之前那一份", () => {
    expect(assessUndo(retyped(), book("势力", "宗旨："))).toEqual({
      outcome: "revertible",
      apply: { to: "cardFields", cardKind: "concept", id: "k1", patch: { cardType: "人物", description: "外貌：" } },
    });
  });

  it("撤回：采纳之后作者改过正文、或又换过分类 → 已经修改，无法撤回（D56：这一笔写过的那几格严格没变才撤）", () => {
    expect(assessUndo(retyped(), book("势力", "宗旨：沈家旧部。"))).toEqual({ outcome: "modified" });
    expect(assessUndo(retyped(), book("官员", "宗旨："))).toEqual({ outcome: "modified" });
    expect(assessUndo(retyped(), work({ concepts: [] }))).toEqual({ outcome: "modified" });
  });

  it("改关系的值：记的只有「值」那一格；作者动的是正文 → 照样撤得回", () => {
    const one = adopt(
      { to: "cardFields", cardKind: "relation", id: "rel1", patch: { value: "猜忌" } },
      book("人物", ""),
      book("人物", "", "猜忌"),
    );
    expect(one.application).toEqual({
      kind: "cardFields",
      cardKind: "relation",
      cardId: "rel1",
      before: { value: "怀疑" },
      after: { value: "猜忌" },
    });
    const touched = work({ relations: [relation("rel1", { type: "", value: "猜忌", description: "作者写的。" })] });
    expect(assessUndo(one, touched)).toEqual({
      outcome: "revertible",
      apply: { to: "cardFields", cardKind: "relation", id: "rel1", patch: { value: "怀疑" } },
    });
  });
});

/*
 * E 单（作者 10-15「建议做的全做」）：`card.fields` 多出来的五格——改名、别名、两端、方向——的采纳记录与撤回；删概念卡（`conceptRemove`，带墓碑）的
 * 采纳记录与撤回判定。
 */
describe("E 单 · 改名 / 别名 / 两端 / 方向（cardFields）· 采纳记录与撤回", () => {
  /** 沈砚（k1）别名「老沈」；关系 rel1 沈砚 — 巡夜司（k1 → k2，无向）；另有一张 k3 可以换过去。 */
  const book = (extra: { title?: string; aliases?: string[]; rel?: Partial<Relation>; concepts?: Concept[] } = {}) =>
    work({
      concepts: extra.concepts ?? [
        concept("k1", { title: extra.title ?? "沈砚", aliases: extra.aliases ?? ["老沈"] }),
        concept("k2"),
        concept("k3"),
      ],
      relations: [relation("rel1", { aId: "k1", bId: "k2", directed: false, aliases: [], ...extra.rel })],
    });

  it("改名：记录只有 `title` 那一格（前是按下采纳那一刻的名字）；名字还是写进去时那个 → 写回旧名；作者又改过 → 撤不回", () => {
    const one = adopt({ to: "cardFields", cardKind: "concept", id: "k1", patch: { title: "沈大人" } }, book(), book({ title: "沈大人" }));
    expect(one.application).toEqual({ kind: "cardFields", cardKind: "concept", cardId: "k1", before: { title: "沈砚" }, after: { title: "沈大人" } });
    expect(Object.keys(one.application as object).sort()).toEqual([...applicationContract.kinds["cardFields"].fields].sort());
    expect(parseApplication(one.application)).toEqual(one.application);
    expect(assessUndo(one, book({ title: "沈大人" }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardFields", cardKind: "concept", id: "k1", patch: { title: "沈砚" } },
    });
    expect(assessUndo(one, book({ title: "沈大人二" }))).toEqual({ outcome: "modified" });
  });

  it("改别名：记录两侧各一整份（数组）；撤回比整份（先后也算）——一样就写回原来那一份，作者加过一个就撤不回", () => {
    const one = adopt(
      { to: "cardFields", cardKind: "concept", id: "k1", patch: { aliases: ["老沈", "沈大人"] } },
      book(),
      book({ aliases: ["老沈", "沈大人"] }),
    );
    expect(one.application).toEqual({
      kind: "cardFields",
      cardKind: "concept",
      cardId: "k1",
      before: { aliases: ["老沈"] },
      after: { aliases: ["老沈", "沈大人"] },
    });
    expect(parseApplication(one.application)).toEqual(one.application);
    expect(assessUndo(one, book({ aliases: ["老沈", "沈大人"] }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardFields", cardKind: "concept", id: "k1", patch: { aliases: ["老沈"] } },
    });
    expect(assessUndo(one, book({ aliases: ["沈大人", "老沈"] }))).toEqual({ outcome: "modified" });
    expect(assessUndo(one, book({ aliases: ["老沈", "沈大人", "砚哥"] }))).toEqual({ outcome: "modified" });
    // 别名那一格不是一串字：后端存不下，这一端也读不回来。
    expect(parseApplication({ ...(one.application as object), after: { aliases: "老沈" } })).toBeNull();
  });

  it("改两端：记录两端一起（前是按下采纳那一刻的两端）；撤回时原来那一端的卡已经删了 → 撤不回，说为什么（不印 id）", () => {
    const one = adopt(
      { to: "cardFields", cardKind: "relation", id: "rel1", patch: { aId: "k1", bId: "k3" } },
      book(),
      book({ rel: { bId: "k3" } }),
    );
    expect(one.application).toEqual({
      kind: "cardFields",
      cardKind: "relation",
      cardId: "rel1",
      before: { aId: "k1", bId: "k2" },
      after: { aId: "k1", bId: "k3" },
    });
    expect(assessUndo(one, book({ rel: { bId: "k3" } }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardFields", cardKind: "relation", id: "rel1", patch: { aId: "k1", bId: "k2" } },
    });
    // 原来那一端（k2）已经删了：写回去后端当场 422。
    const gone = book({ rel: { bId: "k3" }, concepts: [concept("k1"), concept("k3")] });
    expect(assessUndo(one, gone)).toEqual({ outcome: "modified", why: ENDS_GONE });
    // 作者自己又把那一端换过：撤不回（D56）。
    expect(assessUndo(one, book({ rel: { bId: "k1", aId: "k3" } }))).toEqual({ outcome: "modified" });
    // 两端只给一头：后端存不下，这一端也读不回来。
    expect(parseApplication({ ...(one.application as object), before: { aId: "k1" }, after: { aId: "k3" } })).toBeNull();
  });

  it("改方向（起点换到另一端，两端一起带）：记录三格；方向、两端都还是写进去时那样 → 三格一起写回", () => {
    const one = adopt(
      { to: "cardFields", cardKind: "relation", id: "rel1", patch: { directed: true, aId: "k2", bId: "k1" } },
      book(),
      book({ rel: { directed: true, aId: "k2", bId: "k1" } }),
    );
    expect(one.application).toEqual({
      kind: "cardFields",
      cardKind: "relation",
      cardId: "rel1",
      before: { directed: false, aId: "k1", bId: "k2" },
      after: { directed: true, aId: "k2", bId: "k1" },
    });
    expect(assessUndo(one, book({ rel: { directed: true, aId: "k2", bId: "k1" } }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardFields", cardKind: "relation", id: "rel1", patch: { directed: false, aId: "k1", bId: "k2" } },
    });
    expect(assessUndo(one, book({ rel: { directed: false, aId: "k2", bId: "k1" } }))).toEqual({ outcome: "modified" });
    // 方向不是真假：读不回来。
    expect(parseApplication({ ...(one.application as object), after: { directed: "是", aId: "k2", bId: "k1" } })).toBeNull();
    // 概念卡没有方向那一格：读不回来。
    expect(
      parseApplication({ kind: "cardFields", cardKind: "concept", cardId: "k1", before: { directed: false }, after: { directed: true } }),
    ).toBeNull();
  });
});

describe("E 单 · 删概念卡（conceptRemove）· 采纳记录与撤回", () => {
  /** 删沈砚（k1）那一刻的墓碑：卡、它在 t1 的版本、一格字段值，连带的 rel1（k1 — k2，t1 那一刻有一版）。 */
  const stone = (extra: Record<string, unknown> = {}): TombstoneRead => ({
    kind: "conceptRemove",
    targetId: "k1",
    payload: {
      concept: { id: "k1", title: "沈砚", type: "person", description: "", exists_from: "t1", exists_until: null, aliases_json: "[]" },
      snapshots: [{ card_id: "k1", card_kind: "concept", time_point_id: "t1", text: "那一刻" }],
      fieldValues: [{ card_id: "k1", card_kind: "concept", field_id: "f1", time_point_id: "", value_json: "\"x\"" }],
      relations: [
        {
          relation: { id: "rel1", a_id: "k1", b_id: "k2", type: "", directed: 0, description: "", exists_from: null, exists_until: null },
          snapshots: [{ card_id: "rel1", card_kind: "relation", time_point_id: "t1", text: "那一刻" }],
          fieldValues: [],
        },
      ],
      ...extra,
    },
  });
  const removed = item({ kind: "conceptRemove", targetId: "k1", tombstoneId: "stone" }, { kind: "card.remove" });
  /** 删掉之后：k1、rel1 都不在，k2 在，t1 在。 */
  const after = () => work({ concepts: [concept("k2")], relations: [], timeNodes: [time("t1", null, 0)] });

  // ~~记录由 `applicationOf` 拼、没拿到墓碑 id 就记不下来~~：搬到了后端（同上面删章 / 删节拍那一组）。
  it("记录同删除那一组（删的是谁 + 墓碑 id），由后端拼：键集合逐字等于合同、这一端读得懂；前端不再拼", () => {
    const recorded = { kind: "conceptRemove", targetId: "k1", tombstoneId: "stone" };
    expect(Object.keys(recorded).sort()).toEqual([...applicationContract.kinds["conceptRemove"].fields].sort());
    expect(applicationContract.kinds["conceptRemove"].proposalKind).toBeNull();
    expect(parseApplication(recorded)).toEqual(recorded);
    expect(applicationOf({ to: "conceptRemove", id: "k1" }, work(), work(), NO_RECEIPT)).toBeNull();
  });

  it("撤回：卡、连带的关系卡都还空着、另一端还在、那几刻都还在 → 交给复原接口整套放回（不是撤回「概念新增」那条删卡的路）", () => {
    expect(assessUndo(removed, after(), stone())).toEqual({ outcome: "revertible", apply: { to: "restoreRemoved", itemId: "i1" } });
  });

  it("撤回不了的几种：卡 id 又有了、连带的关系卡 id 又有了、关系卡另一端那张没了、那一刻没了、墓碑对不上、读不懂", () => {
    expect(assessUndo(removed, work({ ...after(), concepts: [concept("k1"), concept("k2")] }), stone()).outcome).toBe("modified");
    expect(assessUndo(removed, work({ ...after(), relations: [relation("rel1", { aId: "k2", bId: "k3" })] }), stone()).outcome).toBe(
      "modified",
    );
    expect(assessUndo(removed, work({ ...after(), concepts: [] }), stone()).outcome).toBe("modified");
    expect(assessUndo(removed, work({ ...after(), timeNodes: [] }), stone()).outcome).toBe("modified");
    // 墓碑是别的一类、别的那张卡：不撤。
    expect(assessUndo(removed, after(), { ...stone(), kind: "relationRemove" }).outcome).toBe("modified");
    expect(assessUndo(removed, after(), { ...stone(), targetId: "k9" }).outcome).toBe("modified");
    expect(assessUndo(removed, after(), null).outcome).toBe("modified");
    // 连带的那一列读不懂：整条不撤（悄悄滤掉一张，撤回就少放回一张关系卡）。
    expect(assessUndo(removed, after(), stone({ relations: [{ relation: "坏的" }] })).outcome).toBe("modified");
    expect(assessUndo(removed, after(), stone({ relations: "坏的" })).outcome).toBe("modified");
  });

  it("「撤回概念新增」那条路照旧不带墓碑：交回的是 `cardRemove`，和删概念卡的撤回分开", () => {
    const added = item(
      {
        kind: "cardAdd",
        cardKind: "concept",
        cardId: "k9",
        cardType: "person",
        title: "k9",
        description: "",
        existsFrom: null,
        existsUntil: null,
        afterId: null,
      },
      { kind: "card.add" },
    );
    expect(assessUndo(added, work({ concepts: [concept("k1"), concept("k2"), concept("k9")] }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardRemove", cardId: "k9" },
    });
  });
});

/**
 * 字段值那一类（C2）的分类清单：「人物」有单选「阵营」（正派 / 反派）、任意值「境界」、多选「标签」（甲 / 乙）；「势力」只有「驻地」。
 */
const FIELD_CATEGORIES: CardCategory[] = [
  {
    id: "cat-person",
    kind: "concept",
    name: "人物",
    template: "",
    position: 0,
    description: "",
    fields: [
      { id: "f-side", name: "阵营", type: "single", options: [{ id: "o-good", label: "正派" }, { id: "o-bad", label: "反派" }] },
      { id: "f-rank", name: "境界", type: "text", options: [] },
      { id: "f-tags", name: "标签", type: "multi", options: [{ id: "o-a", label: "甲" }, { id: "o-b", label: "乙" }] },
    ],
  },
  {
    id: "cat-faction",
    kind: "concept",
    name: "势力",
    template: "",
    position: 1,
    description: "",
    fields: [{ id: "f-base", name: "驻地", type: "text", options: [] }],
  },
];

describe("改设定卡的字段值（card.field_values，C2）· 采纳记录与撤回", () => {
  /** 时间轴：t1 入司夜、t2 南市火后。沈砚（k1，人物）从头就在。 */
  const TIMELINE = [time("t1", null, 0), time("t2", null, 1)];
  const book = (fieldValues: Concept["fieldValues"], extra: Partial<UndoWork> = {}) =>
    work({
      timeNodes: TIMELINE,
      concepts: [concept("k1", { type: "人物", fieldValues }), concept("k2")],
      cardCategories: FIELD_CATEGORIES,
      ...extra,
    });

  /** 采纳前：境界最初「练气」、t1 起「筑基」；阵营最初「正派」，t1 没有自己的一行（接着用最初那一份）。 */
  const WAS = { "f-rank": { "": "练气", t1: "筑基" }, "f-side": { "": "o-good" } };
  /** 这一笔：从 t1 起境界「金丹」、阵营「反派」。 */
  const APPLY = {
    to: "cardFieldValues" as const,
    cardKind: "concept" as const,
    id: "k1",
    at: "t1",
    values: { "f-rank": "金丹", "f-side": "o-bad" },
  };
  const WROTE = { "f-rank": { "": "练气", t1: "金丹" }, "f-side": { "": "o-good", t1: "o-bad" } };
  const adoptedOne = (): ChangeItemView => adopt(APPLY, book(WAS), book(WROTE));

  it("记录：那一刻有自己一行的记那一行（境界「筑基」），没有的记那一刻接着用的值（阵营「正派」）；键集合逐字等于后端合同", () => {
    const one = adoptedOne();
    expect(Object.keys(one.application as object).sort()).toEqual(
      [...applicationContract.kinds["cardFieldValues"].fields].sort(),
    );
    expect(one.application).toEqual({
      kind: "cardFieldValues",
      cardKind: "concept",
      cardId: "k1",
      at: "t1",
      hadOwnValues: { "f-rank": true, "f-side": false },
      before: { "f-rank": "筑基", "f-side": "o-good" },
      // 原样是 payload（后端绑定比 `after == payload.values`）。
      after: { "f-rank": "金丹", "f-side": "o-bad" },
    });
    expect(parseApplication(one.application)).toEqual(one.application);
  });

  it("记录：那一格哪一刻都没写过，「前」是 null；卡在 t1 之前不在场时，更早那一刻写的不算（同描述快照，走 model.ts 那一份）", () => {
    const never = applicationOf({ ...APPLY, values: { "f-tags": ["o-a"] } }, book({}), book({}), NO_RECEIPT);
    expect(never).toMatchObject({ hadOwnValues: { "f-tags": false }, before: { "f-tags": null } });
    // 从 t2 起写：t2 没有自己的一行，接着用的是 t1 那一行（不是最初那一份）。
    expect(applicationOf({ ...APPLY, at: "t2", values: { "f-rank": "金丹" } }, book(WAS), book(WAS), NO_RECEIPT)).toMatchObject({
      hadOwnValues: { "f-rank": false },
      before: { "f-rank": "筑基" },
    });
    /*
      卡从 t1 才登场：t0 那一刻写的「元婴」那一行在 t1 那一刻不算数（卡在 t0 不在场），接着用的是最初那一份「练气」。这一刀守的是
      「往前找」用的是 `model.ts` 那一份（`latestVersionKey` 带在场判断），不是这一层自己写一个「取最近一行」。
    */
    const late = work({
      timeNodes: [time("t0", null, 0), ...TIMELINE.map((one) => ({ ...one, position: one.position + 1 }))],
      concepts: [concept("k1", { type: "人物", existsFrom: "t1", fieldValues: { "f-rank": { "": "练气", t0: "元婴" } } })],
      cardCategories: FIELD_CATEGORIES,
    });
    expect(applicationOf({ ...APPLY, values: { "f-rank": "金丹" } }, late, late, NO_RECEIPT)).toMatchObject({
      hadOwnValues: { "f-rank": false },
      before: { "f-rank": "练气" },
    });
  });

  it("后端存不下的那几种，这一端也读不回来", () => {
    const recorded = adoptedOne().application as Record<string, unknown>;
    expect(parseApplication({ ...recorded, after: {} })).toBeNull();
    expect(parseApplication({ ...recorded, before: { "f-rank": "筑基" } })).toBeNull();
    expect(parseApplication({ ...recorded, hadOwnValues: { "f-rank": true } })).toBeNull();
    expect(parseApplication({ ...recorded, hadOwnValues: { "f-rank": "yes", "f-side": false } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { "f-rank": 1, "f-side": "o-bad" } })).toBeNull();
    expect(parseApplication({ ...recorded, at: 3 })).toBeNull();
    expect(parseApplication({ ...recorded, cardKind: "plan.node" })).toBeNull();
    // 最初那一份（`at: null`）、单选没选（`null`）、多选（数组）都收。
    expect(parseApplication({ ...recorded, at: null, before: { "f-rank": null, "f-side": ["o-a"] } })).not.toBeNull();
  });

  it("撤回：那几格那一刻还是写进去的值 → 有自己一行的写回原值，原来没有的撤掉这一笔立的那一行", () => {
    expect(assessUndo(adoptedOne(), book(WROTE))).toEqual({
      outcome: "revertible",
      apply: {
        to: "cardFieldValuesRestore",
        cardKind: "concept",
        id: "k1",
        at: "t1",
        write: { "f-rank": "筑基" },
        unset: ["f-side"],
      },
    });
  });

  it("撤回最初那一份：原来没填的那几格写那一类的空值（最初那一份写空值就是删那一行），没有「撤掉」一说", () => {
    const initial = { ...APPLY, at: null, values: { "f-rank": "金丹", "f-side": "o-bad", "f-tags": ["o-a"] } };
    const one = adopt(initial, book({ "f-rank": { "": "练气" } }), book({}));
    expect(one.application).toMatchObject({
      hadOwnValues: { "f-rank": true, "f-side": false, "f-tags": false },
      before: { "f-rank": "练气", "f-side": null, "f-tags": null },
    });
    const now = book({ "f-rank": { "": "金丹" }, "f-side": { "": "o-bad" }, "f-tags": { "": ["o-a"] } });
    expect(assessUndo(one, now)).toEqual({
      outcome: "revertible",
      apply: {
        to: "cardFieldValuesRestore",
        cardKind: "concept",
        id: "k1",
        at: null,
        // 单选的空值是 `null`、多选是 `[]`、任意值是 `""`——按那一格的类型给，不是一律 `null`（任意值收不下 `null`，会话那一层直接不发）。
        write: { "f-rank": "练气", "f-side": null, "f-tags": [] },
        unset: [],
      },
    });
    // 任意值那一格原来也没填：空值是 `""`。
    const blank = adopt({ ...initial, values: { "f-rank": "金丹" } }, book({}), book({ "f-rank": { "": "金丹" } }));
    expect(assessUndo(blank, book({ "f-rank": { "": "金丹" } }))).toMatchObject({
      outcome: "revertible",
      apply: { write: { "f-rank": "" }, unset: [] },
    });
  });

  it("撤回：有一格那一刻被改过（改了值、撤掉了那一行）→ 整条撤不回，一格都不动，点名是哪几格（D56）", () => {
    const changed = book({ "f-rank": { "": "练气", t1: "元婴" }, "f-side": { "": "o-good", t1: "o-bad" } });
    expect(assessUndo(adoptedOne(), changed)).toEqual({ outcome: "modified", why: "「境界」采纳之后又改过，所以不能撤回" });
    const cleared = book({ "f-rank": { "": "练气" }, "f-side": { "": "o-good" } });
    expect(assessUndo(adoptedOne(), cleared)).toEqual({
      outcome: "modified",
      why: "「阵营」、「境界」采纳之后又改过，所以不能撤回",
    });
    /*
      某一刻写的是「从这一刻起清掉」（那一行存的是空值）：作者后来把那一行撤掉了（回到接着用前面的，那一刻看到的又有字了）——这也是改过。
      最初那一份不一样：写空值本来就是删那一行，没有那一行就是写进去的样子。
    */
    const clearing = adopt({ ...APPLY, values: { "f-rank": "" } }, book(WAS), book({ ...WAS, "f-rank": { "": "练气", t1: "" } }));
    expect(assessUndo(clearing, book({ ...WAS, "f-rank": { "": "练气", t1: "" } })).outcome).toBe("revertible");
    expect(assessUndo(clearing, book({ ...WAS, "f-rank": { "": "练气" } }))).toEqual({
      outcome: "modified",
      why: "「境界」采纳之后又改过，所以不能撤回",
    });
    const clearedAtOrigin = adopt({ ...APPLY, at: null, values: { "f-rank": "" } }, book(WAS), book({ ...WAS, "f-rank": { t1: "筑基" } }));
    expect(assessUndo(clearedAtOrigin, book({ ...WAS, "f-rank": { t1: "筑基" } })).outcome).toBe("revertible");
    // 作者动的是别的格、别的时刻：不碍事。
    const elsewhere = book({ ...WROTE, "f-tags": { t2: ["o-b"] }, "f-rank": { "": "化神", t1: "金丹" } });
    expect(assessUndo(adoptedOne(), elsewhere).outcome).toBe("revertible");
    expect(assessUndo(adoptedOne(), work({ concepts: [] }))).toEqual({ outcome: "modified" });
  });

  it("撤回：写不回去（那几格不在卡现在的分类里、要写回的选项被删了、没有分类清单）→ 撤不回、说为什么", () => {
    const retyped = work({
      timeNodes: TIMELINE,
      concepts: [concept("k1", { type: "势力", fieldValues: WROTE })],
      cardCategories: FIELD_CATEGORIES,
    });
    // 不在「势力」的模板里，就照记录里的先后点名。
    expect(assessUndo(adoptedOne(), retyped)).toMatchObject({ outcome: "modified", why: expect.stringContaining("「境界」、「阵营」已经不在") });
    // 原来那一格是选了「正派」写回去——「正派」那一项删了，写不回。
    const fromOwn = adopt({ ...APPLY, values: { "f-side": "o-bad" } }, book({ "f-side": { t1: "o-good" } }), book({ "f-side": { t1: "o-bad" } }));
    const pruned = FIELD_CATEGORIES.map((one) =>
      one.id !== "cat-person"
        ? one
        : { ...one, fields: one.fields.map((field) => (field.id === "f-side" ? { ...field, options: field.options.slice(1) } : field)) },
    );
    expect(assessUndo(fromOwn, book({ "f-side": { t1: "o-bad" } }, { cardCategories: pruned }))).toMatchObject({
      outcome: "modified",
      why: expect.stringContaining("「阵营」已经不在"),
    });
    expect(assessUndo(fromOwn, book({ "f-side": { t1: "o-bad" } })).outcome).toBe("revertible");
    expect(assessUndo(adoptedOne(), book(WROTE, { cardCategories: undefined })).outcome).toBe("modified");
  });
});

describe("撤回 · 加进写作守则", () => {
  // 里边**留一个空格**：折空白要折的不只是首尾，还有中间那几段。
  const RULE = "别写回忆杀， 交代过的事不再重述。";

  const added = (): ChangeItemView =>
    item({ kind: "writingRuleAdd", ruleId: "r1", text: RULE, scope: [] });

  it("加进写作守则 · 撤回：删掉它", () => {
    const one = added();

    expect(one.application).toEqual({ kind: "writingRuleAdd", ruleId: "r1", text: RULE, scope: [] });
    expect(assessUndo(one, work({ writingRules: [ruleRow("r1", RULE)] }))).toEqual({
      outcome: "revertible",
      apply: { to: "writingRuleRemove", ruleId: "r1" },
    });
  });

  it("加进写作守则 · 撤回：作者只改了空白 → 仍撤得回", () => {
    // 首尾多了空白、中间断了行——那条规矩一个字没变。而且服务端自己 `strip()` 过一道，
    // 读回来的那一份跟记录里的本来就可能不是同一个字符串：按原文 `===` 判，等于一采纳
    // 就再也撤不回。
    const spaced = " 别写回忆杀，\n  交代过的事不再重述。 ";
    expect(assessUndo(added(), work({ writingRules: [ruleRow("r1", spaced)] }))).toEqual({
      outcome: "revertible",
      apply: { to: "writingRuleRemove", ruleId: "r1" },
    });
  });

  it("加进写作守则 · 撤回：改过字 → 已经修改，无法撤回", () => {
    expect(
      assessUndo(added(), work({ writingRules: [ruleRow("r1", `${RULE}再说一次。`)] })),
    ).toEqual({ outcome: "modified" });
  });

  it("加进写作守则 · 撤回：作者停用了它 → 已经修改，无法撤回", () => {
    // 停用是作者在这条守则上做过的一次决定；删掉它等于把那次决定也一起抹了。
    expect(
      assessUndo(added(), work({ writingRules: [ruleRow("r1", RULE, { enabled: false })] })),
    ).toEqual({ outcome: "modified" });
  });

  it("加进写作守则 · 撤回：守则已经不在了 → 已经修改，无法撤回", () => {
    expect(assessUndo(added(), work())).toEqual({ outcome: "modified" });
  });
});

describe("撤回 · 新添一章", () => {
  const ADDED = {
    to: "chapterAdd" as const,
    chapterId: "c9",
    volumeId: null,
    afterId: null,
    title: "过渡",
    text: "夜里没有人说话。",
    outline: "把南市那条线收一收。",
  };

  /** 采纳之后那一章在书里的样子。 */
  const placed = (extra: Partial<UndoWork["chapters"][number]> = {}) =>
    chapterRow("c9", {
      title: ADDED.title,
      volumeId: ADDED.volumeId,
      outline: ADDED.outline,
      ...extra,
    });

  /** 采纳那一笔。正文落在**屏幕上那一份**（`chapterTexts`）里。 */
  const added = (): ChangeItemView =>
    item({
      kind: "chapterAdd",
      chapterId: ADDED.chapterId,
      volumeId: ADDED.volumeId,
      afterId: ADDED.afterId,
      title: ADDED.title,
      text: ADDED.text,
      outline: ADDED.outline,
    });

  /** 撤回那一刻的书。 */
  const now = (
    chapter: Partial<UndoWork["chapters"][number]> = {},
    rest: Partial<UndoWork> = {},
  ): UndoWork =>
    work({ chapters: [placed(chapter)], chapterTexts: { c9: ADDED.text }, ...rest });

  it("新添一章 · 撤回：删掉它", () => {
    expect(assessUndo(added(), now())).toEqual({
      outcome: "revertible",
      apply: { to: "chapterRemove", id: "c9" },
    });
  });

  it("新添一章 · 撤回：新章底下加了节拍 → 已经修改，无法撤回", () => {
    // 删掉它时级联必须为空（D58）：底下挂了东西就不删。
    expect(
      assessUndo(
        added(),
        now({
          beats: [
            { id: "b9", position: 0, title: "夜试", range: null, color: "#64748b", tailFollowing: false },
          ],
        }),
      ),
    ).toEqual({ outcome: "modified" });
  });

  it("新添一章 · 撤回：新章正文改过一个字 → 已经修改，无法撤回", () => {
    // 一律「严格没变」才撤（D56）。比的是屏幕上那一份，含还没落盘的草稿——拿落盘的那份比，
    // 作者刚敲进去的字会被当成「没变过」，于是一章带着新字被撤回删掉。
    expect(
      assessUndo(
        added(),
        work({ chapters: [placed()], chapterTexts: { c9: `${ADDED.text}再一句。` } }),
      ),
    ).toEqual({ outcome: "modified" });
  });

  it("新添一章 · 撤回：章纲改过、卷挪过、钉了时刻，三种各自撤不回", () => {
    expect(assessUndo(added(), now({ outline: "改过了。" }))).toEqual({ outcome: "modified" });
    expect(assessUndo(added(), now({ volumeId: "v1" }))).toEqual({ outcome: "modified" });
    expect(assessUndo(added(), now({ timePointId: "t1" }))).toEqual({ outcome: "modified" });
  });

  it("新添一章 · 撤回：有引用的任何一端落在这一章 → 已经修改，无法撤回", () => {
    // **两端都要看。** 只看 `from` 那一头的话，一条指**进**这一章的引用会被漏掉，
    // 章删下去就剩一条指向空处的引用。
    const ref = (from: string, to: string) => ({
      id: `r-${from}-${to}`,
      position: 0,
      timePointId: null,
      from: { chapterId: from, beatId: null },
      to: { chapterId: to, beatId: null },
    });
    for (const one of [ref("c9", "c1"), ref("c1", "c9")]) {
      expect(
        assessUndo(added(), now({}, { nodes: [plan("n1", null, 0, { textRefs: [one] })] })),
      ).toEqual({ outcome: "modified" });
    }
  });

  it("新添一章 · 撤回：别人在它前面插了一章 → 照样撤得回（位置不比）", () => {
    // `design.md` 第 3 类 ⑦ 最后一句：位置不比——撤回只删这一章，兄弟会自己压实。
    expect(
      assessUndo(
        added(),
        work({
          chapters: [chapterRow("c0", { title: "插进来的" }), placed({ position: 1 })],
          chapterTexts: { c9: ADDED.text },
        }),
      ),
    ).toEqual({ outcome: "revertible", apply: { to: "chapterRemove", id: "c9" } });
  });

  it("新添一章 · 撤回：这一章已经不在了 → 已经修改，无法撤回", () => {
    expect(assessUndo(added(), work())).toEqual({ outcome: "modified" });
  });
});

describe("撤回 · 新资料卡", () => {
  const ADDED = {
    to: "materialAdd" as const,
    materialId: "m9",
    afterId: "m1",
    title: "南市火情备忘",
    body: "夜禁三刻落锁。",
    useWhen: "写火情",
  };

  const card = (extra: Partial<Material> = {}) =>
    materialRow("m9", {
      position: 1,
      title: ADDED.title,
      body: ADDED.body,
      useWhen: ADDED.useWhen,
      ...extra,
    });

  /** 采纳那一笔：书里本来有 `m1`，写完之后 `m9` 排在它后面。 */
  const added = (): ChangeItemView =>
    item({
      kind: "materialAdd",
      materialId: ADDED.materialId,
      afterId: ADDED.afterId,
      title: ADDED.title,
      body: ADDED.body,
      useWhen: ADDED.useWhen,
    });

  it("新资料卡 · 撤回：删掉它", () => {
    expect(assessUndo(added(), work({ materials: [materialRow("m1"), card()] }))).toEqual({
      outcome: "revertible",
      apply: { to: "materialRemove", materialId: "m9" },
    });
  });

  it("新资料卡 · 撤回：前面又插了一张卡 → 照样撤得回", () => {
    /*
     * **不比「排在谁后面」**（CONTROL 2026-09-17 裁决，和「新添一章」的「位置不比」对齐；
     * §2 表第 14 行与 §5.2 原写的「四格全等」已划线留痕）。
     *
     * 别人插在它前面会把它的 `afterId` 从 `m1` 改成 `mX`，可**删掉它不会误伤任何东西**
     * ——资料卡没有级联，位置也不是这一笔写下去的内容。比位置只会让一条本来好好的撤回
     * 莫名其妙撤不回。
     */
    expect(
      assessUndo(
        added(),
        work({
          materials: [materialRow("m1"), materialRow("mX", { position: 1 }), card({ position: 2 })],
        }),
      ),
    ).toEqual({ outcome: "revertible", apply: { to: "materialRemove", materialId: "m9" } });
  });

  it("新资料卡 · 撤回：标题 / 正文 / 使用提示各改过一个字 → 已经修改，无法撤回", () => {
    // 这三格是这一笔真的写下去的内容，一律「严格没变」才撤（D56）。
    for (const changed of [{ title: "改过了" }, { body: "改过了。" }, { useWhen: "改过了" }]) {
      expect(
        assessUndo(added(), work({ materials: [materialRow("m1"), card(changed)] })),
      ).toEqual({ outcome: "modified" });
    }
  });

  it("新资料卡 · 撤回：卡已经删了 → 已经修改，无法撤回", () => {
    expect(assessUndo(added(), work({ materials: [materialRow("m1")] }))).toEqual({
      outcome: "modified",
    });
  });
});

describe("撤回 · 新建设定卡", () => {
  const ADDED = {
    to: "cardAdd" as const,
    cardKind: "concept" as const,
    cardId: "k9",
    cardType: "人物",
    title: "程录事",
    description: "巡夜司的录事，管名册。",
    existsFrom: "t1",
    existsUntil: null,
    afterId: null,
  };

  const card = (extra: Partial<Concept> = {}) =>
    concept("k9", {
      title: ADDED.title,
      type: ADDED.cardType,
      description: ADDED.description,
      existsFrom: ADDED.existsFrom,
      existsUntil: ADDED.existsUntil,
      ...extra,
    });

  const CARD_ADD_APP: Application = {
    kind: "cardAdd",
    cardKind: ADDED.cardKind,
    cardId: ADDED.cardId,
    cardType: ADDED.cardType,
    title: ADDED.title,
    description: ADDED.description,
    existsFrom: ADDED.existsFrom,
    existsUntil: ADDED.existsUntil,
    afterId: ADDED.afterId,
  };

  /** 采纳那一笔：书里本来只有 `k1` / `k2`，写完之后多出 `k9`。 */
  const added = (): ChangeItemView => item(CARD_ADD_APP);

  const now = (extra: Partial<Concept> = {}, rest: Partial<UndoWork> = {}) =>
    work({ concepts: [concept("k1"), concept("k2"), card(extra)], ...rest });

  it("新建设定卡 · 撤回：删掉那张卡", () => {
    expect(assessUndo(added(), now())).toEqual({
      outcome: "revertible",
      apply: { to: "cardRemove", cardId: "k9" },
    });
  });

  it("新建设定卡 · 撤回：卡已经删了 → 已经修改，无法撤回", () => {
    expect(assessUndo(added(), work())).toEqual({ outcome: "modified" });
  });

  it("新建设定卡 · 撤回：标题 / 类型 / 描述 / 在场区间任一格改过 → 已经修改", () => {
    // 这五格是这一笔真的写下去的内容，一律「严格没变」才撤（D56）。
    for (const changed of [
      { title: "程录事（改）" },
      { type: "势力" },
      { description: "改过了。" },
      { existsFrom: "t4" },
      { existsUntil: "t4" },
    ]) {
      expect(assessUndo(added(), now(changed))).toEqual({ outcome: "modified" });
    }
  });

  it("新建设定卡 · 撤回：作者在这张卡上另写过东西 → 已经修改", () => {
    /*
      快照 / 别名两样**不在 `description` 那一格里**：快照是按时刻分版的另一份，
      别名直接挂在卡上。而 `deleteConcept` 把整张卡删掉，两样跟着一起没。（~~称谓~~：作者 10-06 删了。）

      只比 `description` 的话，作者在「入司夜」那一刻写的一整段描述会被一次撤回安静地
      带走——D56 说的「改过一个字就撤不回」，说的正是这个。
    */
    for (const written of [
      { snapshots: { t1: "入司夜那一刻的样子。" } },
      { aliases: ["程二"] },
    ] as Partial<Concept>[]) {
      expect(assessUndo(added(), now(written))).toEqual({ outcome: "modified" });
    }
  });

  it("新建设定卡 · 撤回：带字段值建的卡（C2）——最初那一份还是提议里那几格才撤；改过最初那一份、在某一刻另写过字段值都撤不回", () => {
    /*
      删卡连字段值一起删，所以同快照那一条：作者在这张卡上另写过就不撤（D56）。采纳记录里没有字段值（合同 `cardAdd` 不含它），比的是
      提议里那几格（`payload.values`）——空值不存（建卡那一笔滤掉），所以提议里写空的那一格「卡上没有那一行」是对得上的。
    */
    const values = { "f-side": "o-good", "f-rank": "" };
    const proposed = item(CARD_ADD_APP, { payload: { id: "k9", values } });
    const cardRemove = { outcome: "revertible", apply: { to: "cardRemove", cardId: "k9" } };
    expect(assessUndo(proposed, now({ fieldValues: { "f-side": { "": "o-good" } } }))).toEqual(cardRemove);
    const touchedOnes: Concept["fieldValues"][] = [
      { "f-side": { "": "o-bad" } },
      { "f-side": { "": "o-good" }, "f-rank": { "": "金丹" } },
      { "f-side": { "": "o-good", t1: "o-bad" } },
      {},
    ];
    for (const touched of touchedOnes) {
      expect([touched, assessUndo(proposed, now({ fieldValues: touched }))]).toEqual([touched, { outcome: "modified" }]);
    }
    // 不带字段值的老样子：卡上冒出一格字段值，也是作者后来写的。
    expect(assessUndo(added(), now({ fieldValues: { "f-side": { "": "o-good" } } }))).toEqual({ outcome: "modified" });
    expect(assessUndo(added(), now())).toEqual(cardRemove);
  });

  it("新建设定卡 · 撤回：有关系卡的一端落在它身上 → 级联不为空，撤不回（D58）", () => {
    /*
      **这一道比上面几道更要紧**：`session.deleteConcept` 会**连带删掉**两端里有它的每
      一条关系卡，而且那是作者自己点删除时会看见确认框的一次级联。撤回这条路上没有那个
      框（撤回那一层已经问过一次了），所以判定这一层必须要求级联为空才给得出「撤回」。
      不查的话，撤回一条「新建设定卡」会顺手删掉作者后来建的那几条关系，不报错、不留痕。

      **两端都要看**：只看 `aId` 那一头，一条指**进**这张卡的关系会被漏掉。
    */
    for (const tie of [
      relation("rel1", { aId: "k9", bId: "k1" }),
      relation("rel2", { aId: "k1", bId: "k9" }),
    ]) {
      expect(assessUndo(added(), now({}, { relations: [tie] }))).toEqual({ outcome: "modified" });
    }
    // 两端都不沾它的关系不算级联——它照样撤得回。
    expect(
      assessUndo(added(), now({}, { relations: [relation("rel3", { aId: "k1", bId: "k2" })] })),
    ).toEqual({ outcome: "revertible", apply: { to: "cardRemove", cardId: "k9" } });
  });

  it("新建设定卡 · 采纳记录由后端拼（键集合逐字等于合同、读得回来，前端不再拼）", () => {
    expect(applicationOf(ADDED, work(), now(), NO_RECEIPT)).toBeNull();
    const recorded = CARD_ADD_APP;

    // 键集合从合同 JSON 读，这一端不抄一份名单。
    expect(Object.keys(recorded).sort()).toEqual(
      [...applicationContract.kinds["cardAdd"].fields].sort(),
    );
    expect(parseApplication(recorded)).toEqual(recorded);
    // 可空那三格收 `null`。
    expect(
      parseApplication({ ...recorded, existsFrom: null, existsUntil: null, afterId: null }),
    ).not.toBeNull();
    // 空标题后端单查一道 `strip()`，这一端同一道判据。分类可以空着（作者 10-06），只有空白照旧不认。
    expect(parseApplication({ ...recorded, title: "   " })).toBeNull();
    expect(parseApplication({ ...recorded, cardType: " " })).toBeNull();
    expect(parseApplication({ ...recorded, cardType: "" })).not.toBeNull();
    expect(parseApplication({ ...recorded, description: 1 })).toBeNull();
    /*
      **`cardKind` 只认 `"concept"`**，不是「两种卡都行」：`propose_card` 建的只有概念卡，
      后端 `_validate_application` 单查的也正是这一句。放宽到 `relation`，那样一条记录在
      这一端读得进来、发到服务端当场 422。
    */
    expect(parseApplication({ ...recorded, cardKind: "relation" })).toBeNull();
  });
});

/**
 * 节拍那两类用的一章正文，三段：[0,9]、[11,35]、[37,45]（UTF-16，全在 BMP 里，和字数一样）。
 */
const BEAT_TEXT =
  "雨落到第三更才停。\n\n信是用旧年的青绫纸封的。这种纸只在北衙内库里有。\n\n可火光已经亮了。";

describe("撤回 · 新添节拍", () => {
  const ADDED = {
    to: "beatAdd" as const,
    beatId: "b9",
    chapterId: "c1",
    afterId: "b1",
    title: "火光",
    rangeStart: 37,
    rangeEnd: 45,
    color: "#64748b",
    tailFollowing: false,
  };

  /** 采纳之后那个节拍在书里的样子。 */
  const placed = (extra: Partial<Beat> = {}) =>
    beatRow("b9", {
      position: 1,
      title: ADDED.title,
      range: { start: 37, end: 45 },
      color: ADDED.color,
      tailFollowing: ADDED.tailFollowing,
      ...extra,
    });

  /** 一本 `c1` 里有 `b1`（压着前两段）和新添的 `b9` 的书。 */
  const book = (beat: Partial<Beat> = {}, rest: Partial<UndoWork> = {}): UndoWork =>
    work({
      chapters: [
        chapterRow("c1", { beats: [beatRow("b1", { range: { start: 0, end: 35 } }), placed(beat)] }),
        chapterRow("c2"),
      ],
      chapterTexts: { c1: BEAT_TEXT },
      ...rest,
    });

  const added = (): ChangeItemView =>
    item({
      kind: "beatAdd",
      beatId: ADDED.beatId,
      chapterId: ADDED.chapterId,
      afterId: ADDED.afterId,
      title: ADDED.title,
      rangeStart: ADDED.rangeStart,
      rangeEnd: ADDED.rangeEnd,
      color: ADDED.color,
      tailFollowing: ADDED.tailFollowing,
    });

  /** 一条引用，两端各落在哪个节拍上。 */
  const ref = (fromBeat: string | null, toBeat: string | null) => ({
    id: `r-${fromBeat}-${toBeat}`,
    position: 0,
    timePointId: null,
    from: { chapterId: "c1", beatId: fromBeat },
    to: { chapterId: "c1", beatId: toBeat },
  });

  it("新添节拍 · 撤回：删掉它", () => {
    // 5174 上：卡上「撤回」一按，「青绫纸」那一章的节拍栏里「火光」没了，DELETE 不带墓碑。
    expect(assessUndo(added(), book())).toEqual({
      outcome: "revertible",
      apply: { to: "beatRemove", id: "b9" },
    });
  });

  it("新添节拍 · 撤回：有引用指着它 → 已经修改，无法撤回", () => {
    // **两端都要看。** `delete_beat` 不动引用：不查的话删下去就剩一条 `beatId` 指向空处的
    // 引用，没有东西会清它。
    for (const one of [ref("b9", null), ref(null, "b9")]) {
      expect(
        assessUndo(added(), book({}, { nodes: [plan("n1", null, 0, { textRefs: [one] })] })),
      ).toEqual({ outcome: "modified" });
    }
    // 指着同一章**别的**节拍的引用不挡：删的只是这一个。
    expect(
      assessUndo(added(), book({}, { nodes: [plan("n1", null, 0, { textRefs: [ref("b1", "b1")] })] })),
    ).toEqual({ outcome: "revertible", apply: { to: "beatRemove", id: "b9" } });
  });

  it("新添节拍 · 撤回：改过节拍名 → 已经修改，无法撤回", () => {
    // 5174 上：作者把「火光」改成「火光起」，卡上写「已经修改，无法撤回」，没有按钮。
    expect(assessUndo(added(), book({ title: "火光起" }))).toEqual({ outcome: "modified" });
  });

  it("新添节拍 · 撤回：范围两头、颜色、跟着正文长各改过 → 已经修改，无法撤回", () => {
    for (const changed of [
      { range: { start: 37, end: 44 } },
      { range: { start: 36, end: 45 } },
      { range: null },
      { color: "#b91c1c" },
      { tailFollowing: true },
    ]) {
      expect([changed, assessUndo(added(), book(changed))]).toEqual([
        changed,
        { outcome: "modified" },
      ]);
    }
  });

  it("新添节拍 · 撤回：别人在它前面插了一个节拍 → 照样撤得回（位置不比）", () => {
    // 和 S3 那两条「新添」的裁决对齐：位置不是这一笔写下去的内容，删掉它不会误伤任何东西。
    const shifted = work({
      chapters: [
        chapterRow("c1", {
          beats: [
            beatRow("b1", { range: { start: 0, end: 9 } }),
            beatRow("bX", { position: 1, range: { start: 11, end: 35 } }),
            placed({ position: 2 }),
          ],
        }),
      ],
      chapterTexts: { c1: BEAT_TEXT },
    });
    expect(assessUndo(added(), shifted)).toEqual({
      outcome: "revertible",
      apply: { to: "beatRemove", id: "b9" },
    });
  });

  it("新添节拍 · 撤回：已经不在、或不在原来那一章 → 已经修改，无法撤回", () => {
    expect(assessUndo(added(), work({ chapterTexts: { c1: BEAT_TEXT } }))).toEqual({
      outcome: "modified",
    });
    const elsewhere = work({
      chapters: [chapterRow("c1"), chapterRow("c2", { beats: [placed()] })],
      chapterTexts: { c1: BEAT_TEXT },
    });
    expect(assessUndo(added(), elsewhere)).toEqual({ outcome: "modified" });
  });
});

describe("撤回 · 改节拍范围", () => {
  /** 一本 `c1` 里有 `b0`（第一段）和 `b1` 的书；`b1` 的范围由调用方给。 */
  const book = (b1: Beat["range"], rest: Partial<UndoWork> = {}, others: Beat[] = []): UndoWork =>
    work({
      chapters: [
        chapterRow("c1", {
          beats: [
            beatRow("b0", { range: { start: 0, end: 9 } }),
            beatRow("b1", { position: 1, range: b1 }),
            ...others,
          ],
        }),
      ],
      chapterTexts: { c1: BEAT_TEXT },
      ...rest,
    });

  /** 采纳一条「把 `b1` 从第三段挪到第二段」：[37,45] → [11,35]。 */
  const adopted = (): ChangeItemView =>
    adopt(
      { to: "beatRange", beatId: "b1", rangeStart: 11, rangeEnd: 35 },
      book({ start: 37, end: 45 }),
      book({ start: 11, end: 35 }),
    );

  it("改节拍范围 · 撤回：写回旧范围", () => {
    // 5174 上：「撤回」一按，「b1」的标记回到最后一段；走的是 PATCH /beats/b1，不是整章那一组。
    expect(assessUndo(adopted(), book({ start: 11, end: 35 }))).toEqual({
      outcome: "revertible",
      apply: { to: "beatRange", beatId: "b1", rangeStart: 37, rangeEnd: 45 },
    });
  });

  it("改节拍范围 · 撤回：只改了范围末端 → 已经修改，无法撤回", () => {
    // **两头都比。** 只比起点的话，作者后来把末端拖过的这一下会被当成没动过，撤回就把它抹了。
    expect(assessUndo(adopted(), book({ start: 11, end: 30 }))).toEqual({ outcome: "modified" });
  });

  it("改节拍范围 · 撤回：起点改过、范围被清掉、节拍不在了 → 已经修改，无法撤回", () => {
    expect(assessUndo(adopted(), book({ start: 13, end: 35 }))).toEqual({ outcome: "modified" });
    expect(assessUndo(adopted(), book(null))).toEqual({ outcome: "modified" });
    expect(assessUndo(adopted(), work({ chapterTexts: { c1: BEAT_TEXT } }))).toEqual({
      outcome: "modified",
    });
  });

  it("改节拍范围 · 撤回：旧范围落不下了（正文删短、被别的节拍占了）→ 已经修改，无法撤回", () => {
    // 两侧一起断：正文还是三段、最后一段空着时撤得回。
    expect(assessUndo(adopted(), book({ start: 11, end: 35 })).outcome).toBe("revertible");

    // 作者删了最后一段：旧范围 [37,45] 在正文里已经没有了。
    const cut = BEAT_TEXT.slice(0, 35);
    expect(
      assessUndo(adopted(), book({ start: 11, end: 35 }, { chapterTexts: { c1: cut } })),
    ).toEqual({ outcome: "modified" });

    // 作者在最后一段上安了个新节拍：写回去就和它重叠，服务端会 422。
    const taken = book({ start: 11, end: 35 }, {}, [
      beatRow("b2", { position: 2, range: { start: 37, end: 45 } }),
    ]);
    expect(assessUndo(adopted(), taken)).toEqual({ outcome: "modified" });
  });

  it("改节拍范围 · 撤回：原来还没定范围 → 写回「还没定范围」，不查落不落得下", () => {
    const fromUnset = adopt(
      { to: "beatRange", beatId: "b1", rangeStart: 11, rangeEnd: 35 },
      book(null),
      book({ start: 11, end: 35 }),
    );
    expect(assessUndo(fromUnset, book({ start: 11, end: 35 }, { chapterTexts: { c1: "" } }))).toEqual({
      outcome: "revertible",
      apply: { to: "beatRange", beatId: "b1", rangeStart: null, rangeEnd: null },
    });
  });
});

describe("撤回 · 挪章", () => {
  /** 两卷的书。卷一 [c1, c2, c3]、卷二 [c7, c8]，卷外那一组空着。 */
  const shelf = (layout: Record<string, string[]>): UndoWork =>
    work({
      volumes: [volumeRow("v1", 0), volumeRow("v2", 1)],
      chapters: Object.entries(layout).flatMap(([volumeId, order]) =>
        order.map((id, position) =>
          chapterRow(id, { volumeId: volumeId === "卷外" ? null : volumeId, position }),
        ),
      ),
    });

  const BEFORE = { v1: ["c1", "c2", "c3"], v2: ["c7", "c8"] };
  /** 采纳一条「把 `c3` 挪到卷二、排在 `c7` 后面」。 */
  const AFTER = { v1: ["c1", "c2"], v2: ["c7", "c3", "c8"] };
  const moved = (): ChangeItemView =>
    adopt(
      { to: "chapterMove", chapterId: "c3", volumeId: "v2", afterId: "c7" },
      shelf(BEFORE),
      shelf(AFTER),
    );

  it("挪章 · 撤回：写回原来那一卷、排在原来的前一章后面", () => {
    // 5174 上：「撤回」一按，「青绫纸」回到卷一末尾，卷二又只剩两章。
    expect(assessUndo(moved(), shelf(AFTER))).toEqual({
      outcome: "revertible",
      apply: { to: "chapterMove", chapterId: "c3", volumeId: "v1", afterId: "c2" },
    });
  });

  it("挪章 · 撤回：采纳后又挪了别的章 → 已经修改，无法撤回", () => {
    // 5174 上：采纳之后作者把「认纸」挪去了卷外，卡上「已经修改，无法撤回」，没有按钮——写回
    // 原来的顺序会把作者那一下抹掉。
    //
    // 挑的是**只有目标组那一串比得出来**的一种：`c3` 还在卷二、还排第 2、前面还是 `c7`，卷一
    // 那一组也一字没动。所以拦住它的只能是「目标组现在的顺序逐个等于 `after.siblings`」——把那一句
    // 换成 `true`、或者只比它自己在第几个 / 前一个是谁，这一条就撤得回。
    expect(assessUndo(moved(), shelf({ v1: ["c1", "c2"], v2: ["c7", "c3"], 卷外: ["c8"] }))).toEqual({
      outcome: "modified",
    });
    // 同一组里别的章换了位置，也算。
    expect(assessUndo(moved(), shelf({ v1: ["c1", "c2"], v2: ["c8", "c3", "c7"] }))).toEqual({
      outcome: "modified",
    });
  });

  it("挪章 · 撤回：跨卷时原来那一组也要严格没变", () => {
    // 目标组 [c7, c3, c8] 一字没动，可卷一里 `c1` 与 `c2` 对调了——写回 `before` 会把它们对调回去。
    expect(assessUndo(moved(), shelf({ v1: ["c2", "c1"], v2: ["c7", "c3", "c8"] }))).toEqual({
      outcome: "modified",
    });
    // 卷一里多了一章，同样撤不回。
    expect(
      assessUndo(moved(), shelf({ v1: ["c1", "c2", "c9"], v2: ["c7", "c3", "c8"] })),
    ).toEqual({ outcome: "modified" });
  });

  it("挪章 · 撤回：章不在、已经不在目标卷、原来那一卷没了 → 已经修改，无法撤回", () => {
    expect(assessUndo(moved(), shelf({ v1: ["c1", "c2"], v2: ["c7", "c8"] }))).toEqual({
      outcome: "modified",
    });
    expect(assessUndo(moved(), shelf({ v1: ["c1", "c2"], v2: ["c7", "c8"], 卷外: ["c3"] }))).toEqual({
      outcome: "modified",
    });
    // 卷一删了（章都挪走了）：原组那一串空着也比得上，写回去是往一个不存在的卷里放章。
    const noV1 = { ...shelf({ v2: ["c7", "c3", "c8"], 卷外: ["c1", "c2"] }), volumes: [volumeRow("v2", 1)] };
    const lonely = adopt(
      { to: "chapterMove", chapterId: "c3", volumeId: "v2", afterId: "c7" },
      shelf({ v1: ["c3"], v2: ["c7", "c8"] }),
      shelf({ v2: ["c7", "c3", "c8"] }),
    );
    expect(assessUndo(lonely, shelf({ v2: ["c7", "c3", "c8"] })).outcome).toBe("revertible");
    expect(assessUndo(lonely, noV1)).toEqual({ outcome: "modified" });
  });

  it("挪章 · 撤回：同一卷里挪，只比那一组", () => {
    const within = adopt(
      { to: "chapterMove", chapterId: "c1", volumeId: "v1", afterId: "c3" },
      shelf(BEFORE),
      shelf({ v1: ["c2", "c3", "c1"], v2: ["c7", "c8"] }),
    );
    expect(within.application).toEqual({
      kind: "chapterMove",
      chapterId: "c1",
      before: { volumeId: "v1", siblings: ["c1", "c2", "c3"] },
      after: { volumeId: "v1", siblings: ["c2", "c3", "c1"] },
    });
    // 别的卷怎么动都不妨碍。
    expect(assessUndo(within, shelf({ v1: ["c2", "c3", "c1"], v2: ["c8", "c7"] }))).toEqual({
      outcome: "revertible",
      apply: { to: "chapterMove", chapterId: "c1", volumeId: "v1", afterId: null },
    });
  });
});

describe("撤回 · 挪节拍", () => {
  /** 一章 `c1`，节拍按给的先后编号。 */
  const chapter = (order: string[], rest: Partial<UndoWork> = {}): UndoWork =>
    work({
      chapters: [
        chapterRow("c1", { beats: order.map((id, position) => beatRow(id, { position })) }),
        chapterRow("c2"),
      ],
      ...rest,
    });

  /** 采纳一条「把 `b1` 挪到 `b2` 后面」：[b1, b2, b3, b4] → [b2, b1, b3, b4]。 */
  const moved = (): ChangeItemView =>
    adopt(
      { to: "beatMove", beatId: "b1", chapterId: "c1", afterId: "b2" },
      chapter(["b1", "b2", "b3", "b4"]),
      chapter(["b2", "b1", "b3", "b4"]),
    );

  it("挪节拍 · 撤回：写回原来的顺序（排在原来的前一个后面）", () => {
    // 5174 上：「撤回」一按，「雨停」回到这一章最前。
    expect(assessUndo(moved(), chapter(["b2", "b1", "b3", "b4"]))).toEqual({
      outcome: "revertible",
      apply: { to: "beatMove", beatId: "b1", chapterId: "c1", afterId: null },
    });
  });

  it("挪节拍 · 撤回：采纳后本章顺序变了 → 已经修改，无法撤回", () => {
    // 5174 上：采纳之后作者把后面两个节拍对调了，卡上「已经修改，无法撤回」，没有按钮。
    //
    // **整串逐个比。** `b1` 自己还排第 2、前面还是 `b2`——只比目标 id（它在第几个、前一个是谁）
    // 的话这一条撤得回，写回 `before` 就把作者那一下对调抹了。
    expect(assessUndo(moved(), chapter(["b2", "b1", "b4", "b3"]))).toEqual({ outcome: "modified" });
    // 本章多了一个节拍、少了一个节拍，也算。
    expect(assessUndo(moved(), chapter(["b2", "b1", "b3", "b4", "b5"]))).toEqual({ outcome: "modified" });
    expect(assessUndo(moved(), chapter(["b2", "b1", "b3"]))).toEqual({ outcome: "modified" });
  });

  it("挪节拍 · 撤回：节拍去了别章、章不在了 → 已经修改，无法撤回", () => {
    const elsewhere = work({
      chapters: [
        chapterRow("c1", { beats: ["b2", "b3", "b4"].map((id, position) => beatRow(id, { position })) }),
        chapterRow("c2", { beats: [beatRow("b1")] }),
      ],
    });
    expect(assessUndo(moved(), elsewhere)).toEqual({ outcome: "modified" });
    expect(assessUndo(moved(), work({ chapters: [chapterRow("c2")] }))).toEqual({ outcome: "modified" });
  });
});

describe("撤回 · 改正文（D42：前文 + 新文 + 后文，全章恰好一处）", () => {
  const was = "第一段写得很平。\n第二段他没有开口，只是看着。\n第三段收尾。";
  const now = "第一段写得很平。\n第二段他没有声张，只是看着。\n第三段收尾。";

  it("记下的是那一处的旧文、新文和前后各至多 8 字", () => {
    const application = applicationOf(
      { to: "chapter", chapterId: "c1", text: now },
      work({ chapterTexts: { c1: was } }),
      work({ chapterTexts: { c1: now } }),
      NO_RECEIPT,
    );
    expect(application).toEqual({
      kind: "chapter",
      chapterId: "c1",
      before: "开口",
      after: "声张",
      contextBefore: "。\n第二段他没有",
      contextAfter: "，只是看着。\n第",
    });
  });

  it("撤得回：写回的整章就是采纳之前那一份", () => {
    const adopted = adopt({ to: "chapter", chapterId: "c1", text: now }, work({ chapterTexts: { c1: was } }), work());
    const verdict = assessUndo(adopted, work({ chapterTexts: { c1: now } }));
    // `edits`：撤回改在哪儿（采纳时写进去的「声张」换回「开口」，EXP-BATCH17「单 36 补」：节拍范围照它挪）。
    expect(verdict).toEqual({ outcome: "revertible", apply: { to: "chapter", chapterId: "c1", text: was, edits: [{ start: 15, end: 17, text: "开口" }] } });
  });

  it("同章别处改了一个字，仍能撤（C1），而且只改那一处", () => {
    const adopted = adopt({ to: "chapter", chapterId: "c1", text: now }, work({ chapterTexts: { c1: was } }), work());
    const elsewhere = now.replace("第三段收尾", "第三段就此收尾");
    const verdict = assessUndo(adopted, work({ chapterTexts: { c1: elsewhere } }));
    expect(verdict).toEqual({
      outcome: "revertible",
      apply: { to: "chapter", chapterId: "c1", text: was.replace("第三段收尾", "第三段就此收尾"), edits: [{ start: 15, end: 17, text: "开口" }] },
    });
  });

  it("那一段里改了一个字：撤不回", () => {
    const adopted = adopt({ to: "chapter", chapterId: "c1", text: now }, work({ chapterTexts: { c1: was } }), work());
    const touched = now.replace("没有声张", "没再声张");
    expect(assessUndo(adopted, work({ chapterTexts: { c1: touched } }))).toEqual({ outcome: "modified" });
  });

  it("新文在同章另一处也出现过：带上前后文仍只认得这一处，写回的是这一处（只找新文会找到两处）", () => {
    const tail = "\n尾声里他也没有声张。";
    const adopted = adopt(
      { to: "chapter", chapterId: "c1", text: now + tail },
      work({ chapterTexts: { c1: was + tail } }),
      work(),
    );
    const verdict = assessUndo(adopted, work({ chapterTexts: { c1: now + tail } }));
    expect(verdict).toEqual({ outcome: "revertible", apply: { to: "chapter", chapterId: "c1", text: was + tail, edits: [{ start: 15, end: 17, text: "开口" }] } });
  });

  it("整串在全章出现两次（有人把这一段复制了一份）：撤不回，不猜", () => {
    const adopted = adopt({ to: "chapter", chapterId: "c1", text: now }, work({ chapterTexts: { c1: was } }), work());
    const copied = now + "\n" + "第二段他没有声张，只是看着。\n第三";
    expect(assessUndo(adopted, work({ chapterTexts: { c1: copied } }))).toEqual({ outcome: "modified" });
  });

  it("纯删除：找「前文 + 后文」，把删掉的放回去", () => {
    const deleted = "第一段写得很平。\n第二段只是看着。\n第三段收尾。";
    const adopted = adopt(
      { to: "chapter", chapterId: "c1", text: deleted },
      work({ chapterTexts: { c1: was } }),
      work(),
    );
    expect(assessUndo(adopted, work({ chapterTexts: { c1: deleted } }))).toEqual({
      outcome: "revertible",
      apply: { to: "chapter", chapterId: "c1", text: was, edits: [{ start: 12, end: 12, text: "他没有开口，" }] },
    });
  });

  it("追加到章末：找「前文 + 新文」，拿掉追加的那一段", () => {
    const appended = was + "\n新写的一段。";
    const adopted = adopt({ to: "chapter", chapterId: "c1", text: appended }, work({ chapterTexts: { c1: was } }), work());
    expect(assessUndo(adopted, work({ chapterTexts: { c1: appended } }))).toEqual({
      outcome: "revertible",
      apply: { to: "chapter", chapterId: "c1", text: was, edits: [{ start: 30, end: 37, text: "" }] },
    });
  });

  it("章不在了：撤不回", () => {
    const adopted = adopt({ to: "chapter", chapterId: "c1", text: now }, work({ chapterTexts: { c1: was } }), work());
    expect(assessUndo(adopted, work({ chapterTexts: {} }))).toEqual({ outcome: "modified" });
  });

  it("C2 逆序：同一处连着采纳两条——先撤前一条撤不回，先撤后一条再撤前一条能撤", () => {
    const first = "第一段写得很平。\n第二段他没有声张，只是看着。\n第三段收尾。";
    const second = "第一段写得很平。\n第二段他始终没有声张，只是看着。\n第三段收尾。";
    const a = adopt({ to: "chapter", chapterId: "c1", text: first }, work({ chapterTexts: { c1: was } }), work());
    const b = adopt({ to: "chapter", chapterId: "c1", text: second }, work({ chapterTexts: { c1: first } }), work());

    expect(assessUndo(a, work({ chapterTexts: { c1: second } }))).toEqual({ outcome: "modified" });
    const undoB = assessUndo(b, work({ chapterTexts: { c1: second } }));
    expect(undoB).toEqual({ outcome: "revertible", apply: { to: "chapter", chapterId: "c1", text: first, edits: [{ start: 13, end: 15, text: "" }] } });
    expect(assessUndo(a, work({ chapterTexts: { c1: first } }))).toEqual({
      outcome: "revertible",
      apply: { to: "chapter", chapterId: "c1", text: was, edits: [{ start: 15, end: 17, text: "开口" }] },
    });
  });
});

describe("撤回 · 改值那几类", () => {
  it("计划节点正文：正文还是新正文就写回原正文；改过就撤不回", () => {
    const before = work({ nodes: [plan("n1", null, 0, { body: "旧" })] });
    const adopted = adopt({ to: "node", nodeId: "n1", body: "新" }, before, work());
    expect(assessUndo(adopted, work({ nodes: [plan("n1", null, 0, { body: "新" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "node", nodeId: "n1", body: "旧" },
    });
    expect(assessUndo(adopted, work({ nodes: [plan("n1", null, 0, { body: "新，又改了" })] })).outcome).toBe("modified");
    expect(assessUndo(adopted, work({ nodes: [] })).outcome).toBe("modified");
  });

  it("卡片描述：那一刻原来有自己的版本 → 写回原值；原来没有 → 删掉那一份快照（D44）", () => {
    const hadOwn = work({ concepts: [concept("k1", { snapshots: { t1: "那一刻旧的" } }), concept("k2")] });
    const a = adopt({ to: "card", cardKind: "concept", id: "k1", at: "t1", description: "那一刻新的" }, hadOwn, work());
    const nowA = work({ concepts: [concept("k1", { snapshots: { t1: "那一刻新的" } }), concept("k2")] });
    expect(assessUndo(a, nowA)).toEqual({
      outcome: "revertible",
      apply: { to: "card", cardKind: "concept", id: "k1", at: "t1", description: "那一刻旧的" },
    });

    const noOwn = work({ concepts: [concept("k1", { description: "初始" }), concept("k2")] });
    const b = adopt({ to: "card", cardKind: "concept", id: "k1", at: "t1", description: "那一刻新的" }, noOwn, work());
    expect(assessUndo(b, nowA)).toEqual({
      outcome: "revertible",
      apply: { to: "cardSnapshotRemove", cardKind: "concept", id: "k1", at: "t1" },
    });
    const edited = work({ concepts: [concept("k1", { snapshots: { t1: "作者又改了" } }), concept("k2")] });
    expect(assessUndo(b, edited).outcome).toBe("modified");
  });

  it("时刻标题 / 描述：各键还是新值才撤；卡片登场区间同理", () => {
    const before = work({ timeNodes: [time("t1", null, 0, { title: "旧名" })] });
    const adopted = adopt({ to: "timePointEdit", id: "t1", patch: { title: "新名" } }, before, work());
    expect(assessUndo(adopted, work({ timeNodes: [time("t1", null, 0, { title: "新名" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "timePointEdit", id: "t1", patch: { title: "旧名" } },
    });
    expect(assessUndo(adopted, work({ timeNodes: [time("t1", null, 0, { title: "又改" })] })).outcome).toBe("modified");

    const cardBefore = work({ concepts: [concept("k1", { existsFrom: null }), concept("k2")] });
    const existence = adopt(
      { to: "cardExistence", cardKind: "concept", id: "k1", patch: { existsFrom: "t1" } },
      cardBefore,
      work(),
    );
    const cardNow = work({ concepts: [concept("k1", { existsFrom: "t1" }), concept("k2")] });
    expect(assessUndo(existence, cardNow)).toEqual({
      outcome: "revertible",
      apply: { to: "cardExistence", cardKind: "concept", id: "k1", patch: { existsFrom: null } },
    });
    const moved = work({ concepts: [concept("k1", { existsFrom: "t2" }), concept("k2")] });
    expect(assessUndo(existence, moved).outcome).toBe("modified");
  });
});

describe("撤回 · 新增那三类（级联必须为空，D58）", () => {
  const added = time("t9", "f1", 1, { title: "新时刻", description: "描述" });
  const folder = time("f1", null, 0, { kind: "folder" });
  const addApply: ChangeApply = {
    to: "timePointAdd",
    id: null,
    parentId: "f1",
    afterId: "t1",
    title: "新时刻",
    description: "描述",
  };
  const base = { timeNodes: [folder, time("t1", "f1", 0), added] };
  const adoptedTime = item({
    kind: "timePointAdd",
    timeNodeId: "t9",
    parentId: "f1",
    afterId: "t1",
    title: "新时刻",
    description: "描述",
  });

  it("新增时刻：没被动过、没挂东西 → 删掉它（前端不再拼记录）", () => {
    expect(applicationOf(addApply, work(), work(), { createdId: "t9" })).toBeNull();
    expect(assessUndo(adoptedTime, work(base))).toEqual({
      outcome: "revertible",
      apply: { to: "timePointRemove", id: "t9" },
    });
  });

  it("新增时刻撤不回：底下挂了子时刻 / 计划节点钉着 / 对应正文钉着 / 章钉着 / 卡片在这一刻有版本 / 登场指着它 / 改了名", () => {
    const cases: UndoWork[] = [
      work({ timeNodes: [...base.timeNodes, time("t10", "t9", 0)] }),
      work({ ...base, nodes: [plan("n1", null, 0, { timePointId: "t9" })] }),
      work({
        ...base,
        nodes: [
          plan("n1", null, 0, {
            textRefs: [
              {
                id: "r1",
                position: 0,
                timePointId: "t9",
                from: { chapterId: "c1", beatId: null },
                to: { chapterId: "c1", beatId: null },
              } as PlanNode["textRefs"][number],
            ],
          }),
        ],
      }),
      work({ ...base, chapters: [chapterRow("c1", { timePointId: "t9" })] }),
      work({ ...base, concepts: [concept("k1", { snapshots: { t9: "这一刻的" } }), concept("k2")] }),
      work({ ...base, concepts: [concept("k1", { existsUntil: "t9" }), concept("k2")] }),
      work({ timeNodes: [folder, time("t1", "f1", 0), { ...added, title: "作者改了名" }] }),
    ];
    cases.forEach((now) => expect(assessUndo(adoptedTime, now)).toEqual({ outcome: "modified" }));
  });

  it("新增计划节点：没被动过 → 删掉；有了子节点 / 对应正文 / 对应时间 → 撤不回", () => {
    const adopted = item({
      kind: "planNodeAdd",
      planNodeId: "n9",
      lineId: "l1",
      parentId: null,
      afterId: null,
      title: "新节点",
      body: "正文",
    });
    const node = plan("n9", null, 0, { title: "新节点", body: "正文" });
    expect(assessUndo(adopted, work({ nodes: [node] }))).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeRemove", id: "n9" },
    });
    expect(assessUndo(adopted, work({ nodes: [node, plan("n10", "n9", 0)] })).outcome).toBe("modified");
    expect(assessUndo(adopted, work({ nodes: [{ ...node, timePointId: "t1" }] })).outcome).toBe("modified");
    expect(
      assessUndo(
        adopted,
        work({ nodes: [{ ...node, textRefs: [{ id: "r1" } as PlanNode["textRefs"][number]] }] }),
      ).outcome,
    ).toBe("modified");
  });

  it("新增关系：没被动过 → 删掉；有了某一刻的版本 / 设了登场 → 撤不回", () => {
    const adopted = item({
      kind: "relationAdd",
      relationId: "rel9",
      aId: "k1",
      bId: "k2",
      type: "人物关系",
      value: "怀疑",
      directed: true,
      description: "起疑",
    });
    expect(adopted.application).toMatchObject({ kind: "relationAdd", type: "人物关系", value: "怀疑" });
    const card = relation("rel9", { type: "人物关系", value: "怀疑", directed: true, description: "起疑" });
    expect(assessUndo(adopted, work({ relations: [card] }))).toEqual({
      outcome: "revertible",
      apply: { to: "relationRemove", id: "rel9" },
    });
    expect(assessUndo(adopted, work({ relations: [{ ...card, snapshots: { t1: "x" } }] })).outcome).toBe("modified");
    expect(assessUndo(adopted, work({ relations: [{ ...card, existsFrom: "t1" }] })).outcome).toBe("modified");
    // 分类、线上的字各算一格：作者改过哪一样都撤不回（作者 10-06 把它们分开之后，两样都是这条关系的内容）。
    expect(assessUndo(adopted, work({ relations: [{ ...card, value: "猜忌" }] })).outcome).toBe("modified");
    expect(assessUndo(adopted, work({ relations: [{ ...card, type: "" }] })).outcome).toBe("modified");
  });

  it("新增关系 · 迁移之前记下的老记录（没有 `value`）：那时的 `type` 是线上的字，照迁移的规矩比", () => {
    const legacy = item(
      { kind: "relationAdd", relationId: "rel9", aId: "k1", bId: "k2", type: "怀疑", directed: false, description: "" } as Application,
    );
    // 迁移把「怀疑」搬进了 `value`、分类置空——这张卡就是没被动过的样子。
    const migrated = relation("rel9", { type: "", value: "怀疑" });
    expect(assessUndo(legacy, work({ relations: [migrated] }))).toEqual({
      outcome: "revertible",
      apply: { to: "relationRemove", id: "rel9" },
    });
    // 照新形状读的话会拿「怀疑」比分类、判成被改过（撤回那颗按钮凭空消失）。
    expect(assessUndo(legacy, work({ relations: [{ ...migrated, value: "猜忌" }] })).outcome).toBe("modified");
  });

  it("C2 逆序（结构）：先加一个时刻、再在它下面加一个——先撤父撤不回，先撤子再撤父能撤", () => {
    const parent = time("p1", null, 0, { title: "父", description: "" });
    const child = time("c9", "p1", 0, { title: "子", description: "" });
    const parentItem = item({ kind: "timePointAdd", timeNodeId: "p1", parentId: null, afterId: null, title: "父", description: "" });
    const childItem = item({ kind: "timePointAdd", timeNodeId: "c9", parentId: "p1", afterId: null, title: "子", description: "" });
    const both = work({ timeNodes: [parent, child] });
    expect(assessUndo(parentItem, both).outcome).toBe("modified");
    expect(assessUndo(childItem, both).outcome).toBe("revertible");
    expect(assessUndo(parentItem, work({ timeNodes: [parent] })).outcome).toBe("revertible");
  });
});

describe("撤回 · 挪动那两类（两组兄弟先后严格没变）", () => {
  const before = work({
    timeNodes: [time("f1", null, 0), time("f2", null, 1), time("a", "f1", 0), time("x", "f1", 1), time("b", "f1", 2)],
  });
  const after = work({
    timeNodes: [time("f1", null, 0), time("f2", null, 1), time("a", "f1", 0), time("b", "f1", 1), time("x", "f2", 0)],
  });
  const adopted = adopt({ to: "timePointMove", id: "x", parentId: "f2", afterId: null }, before, after);

  it("记下挪前挪后两组；撤得回就挪回原上级、排在原先的前一个后面", () => {
    expect(adopted.application).toMatchObject({
      before: { parentId: "f1", siblings: ["a", "x", "b"] },
      after: { parentId: "f2", siblings: ["x"] },
    });
    expect(assessUndo(adopted, after)).toEqual({
      outcome: "revertible",
      apply: { to: "timePointMove", id: "x", parentId: "f1", afterId: "a" },
    });
  });

  it("原组多了一个兄弟 / 新组多了一个兄弟 / 原上级没了：撤不回", () => {
    expect(assessUndo(adopted, work({ timeNodes: [...after.timeNodes, time("c", "f1", 2)] })).outcome).toBe("modified");
    expect(assessUndo(adopted, work({ timeNodes: [...after.timeNodes, time("y", "f2", 1)] })).outcome).toBe("modified");
    expect(
      assessUndo(adopted, work({ timeNodes: after.timeNodes.filter((node) => !["f1", "a", "b"].includes(node.id)) }))
        .outcome,
    ).toBe("modified");
  });

  it("计划节点同级挪动的**老记录**（作者 10-07 之前记的，兄弟次序那一种）照旧读得回、照旧能撤：那一组现在的先后 = 挪之后那组才撤", () => {
    const planAfter = work({ nodes: [plan("n2", null, 0), plan("n3", null, 1), plan("n1", null, 2)] });
    const legacy: Application = {
      kind: "planNodeMove",
      planNodeId: "n1",
      parentId: null,
      before: { siblings: ["n1", "n2", "n3"] },
      after: { siblings: ["n2", "n3", "n1"] },
    };
    expect(parseApplication(legacy)).toEqual(legacy);
    // 老形状的键集合也有合同（`legacyFields`，后端 `LEGACY_APPLICATION_FIELDS`）：这一端认得的老记录就是那一组键。
    expect(Object.keys(legacy).sort()).toEqual([...(applicationContract.kinds["planNodeMove"].legacyFields ?? [])].sort());
    expect(applicationContract.kinds["planNodeMove"].legacyFields).toBeDefined();
    // 撤回那一笔现在三格都带（接线层只剩一条 `movePlanNode`）：线和上级就是它现在那两个。
    expect(assessUndo(item(legacy), planAfter)).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeMove", id: "n1", lineId: "l1", parentId: null, afterId: null },
    });
    const reordered = work({ nodes: [plan("n3", null, 0), plan("n2", null, 1), plan("n1", null, 2)] });
    expect(assessUndo(item(legacy), reordered).outcome).toBe("modified");
  });
});

describe("撤回 · 挪计划节点（作者 10-07 起的新形状：前后各一个位置）", () => {
  const LINES = [
    { id: "l1", position: 0, title: "主线", color: "#5b8def", description: "", fields: [] },
    { id: "l2", position: 1, title: "北衙旧案", color: "#c0634d", description: "", fields: [] },
  ];
  /** `l1` 顶层 n1、n2、n3，`n1` 底下 n1a；`l2` 顶层 m1。 */
  const book = (nodes: PlanNode[]) => work({ lines: LINES, nodes });
  const BEFORE = [plan("n1", null, 0), plan("n1a", "n1", 0), plan("n2", null, 1), plan("n3", null, 2), plan("m1", null, 0, { lineId: "l2" })];

  it("跨线、连子树：记录两侧各一个位置，键集合逐字等于 spec 那一份合同，读得回来", () => {
    const after = book([plan("n2", null, 0), plan("n3", null, 1), plan("m1", null, 0, { lineId: "l2" }), plan("n1", null, 1, { lineId: "l2" }), plan("n1a", "n1", 0, { lineId: "l2" })]);
    const moved = applicationOf({ to: "planNodeMove", id: "n1", lineId: "l2", parentId: null, afterId: "m1" }, book(BEFORE), after, NO_RECEIPT);
    expect(moved).toEqual({
      kind: "planNodeMove",
      planNodeId: "n1",
      before: { lineId: "l1", parentId: null, afterId: null },
      after: { lineId: "l2", parentId: null, afterId: "m1" },
    });
    expect(Object.keys(moved ?? {}).sort()).toEqual([...applicationContract.kinds["planNodeMove"].fields].sort());
    expect(parseApplication(moved)).toEqual(moved);
    // 撤回：它还在 `after` 那里、`before` 那个位置落得下 → 挪回 `before`（线也换回来）。
    expect(assessUndo(item(moved), after)).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeMove", id: "n1", lineId: "l1", parentId: null, afterId: null },
    });
  });

  it("缩进（同一条线、换上级）：撤回挪回原来那一层、原来那个前一个后面", () => {
    const after = book([plan("n1", null, 0), plan("n1a", "n1", 0), plan("n2", "n1", 1), plan("n3", null, 1), plan("m1", null, 0, { lineId: "l2" })]);
    const moved = adopt({ to: "planNodeMove", id: "n2", lineId: "l1", parentId: "n1", afterId: "n1a" }, book(BEFORE), after);
    expect(assessUndo(moved, after)).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeMove", id: "n2", lineId: "l1", parentId: null, afterId: "n1" },
    });
  });

  /**
   * 证伪（单子变异「撤回不看节点现在在不在 after 那里」）：这几句是那一刀该红的地方——节点被作者又挪过（换线、换上级、在同一组里换了先后），
   * 照旧按记录挪回去，就是把作者后来那一下抹掉。
   */
  it("作者后来又挪过它（换了线 / 换了上级 / 同一组里前一个不是记录那个）：撤不回", () => {
    const after = book([plan("n1", null, 0), plan("n1a", "n1", 0), plan("n2", "n1", 1), plan("n3", null, 1), plan("m1", null, 0, { lineId: "l2" })]);
    const moved = adopt({ to: "planNodeMove", id: "n2", lineId: "l1", parentId: "n1", afterId: "n1a" }, book(BEFORE), after);
    const others = after.nodes.filter((one) => one.id !== "n2");
    // 换了线。
    expect(assessUndo(moved, book([...others, plan("n2", null, 1, { lineId: "l2" })])).outcome).toBe("modified");
    // 换了上级（挪回了顶层）。
    expect(assessUndo(moved, book([...others, plan("n2", null, 2)])).outcome).toBe("modified");
    // 还在 n1 底下，可排到了 n1a 前面。
    expect(
      assessUndo(moved, book([...others.filter((one) => one.id !== "n1a"), plan("n2", "n1", 0), plan("n1a", "n1", 1)])).outcome,
    ).toBe("modified");
    // 节点没了。
    expect(assessUndo(moved, book(others)).outcome).toBe("modified");
  });

  it("before 那个位置落不下了（原来那个上级没了 / 前一个兄弟没了或挪走了 / 那条线删了 / 原来那个上级挂到了它底下）：撤不回", () => {
    // 采纳：n1a 从 n1 底下提级到顶层、排在 n1 后面。
    const after = book([plan("n1", null, 0), plan("n1a", null, 1), plan("n2", null, 2), plan("n3", null, 3), plan("m1", null, 0, { lineId: "l2" })]);
    const moved = adopt({ to: "planNodeMove", id: "n1a", lineId: "l1", parentId: null, afterId: "n1" }, book(BEFORE), after);
    expect(assessUndo(moved, after).outcome).toBe("revertible");
    // 原来那个上级（n1）删了——连带 n1a 现在的前一个也没了，所以另造一本：n1 换成别的名字的 id。
    const parentGone = book([plan("n0", null, 0), plan("n1a", null, 1), plan("n2", null, 2), plan("n3", null, 3)]);
    const movedAfterN0 = adopt({ to: "planNodeMove", id: "n1a", lineId: "l1", parentId: null, afterId: "n0" }, book([plan("n0", null, 0), ...BEFORE.map((one) => (one.parentId === null && one.lineId === "l1" ? { ...one, position: one.position + 1 } : one))]), parentGone);
    expect(assessUndo(movedAfterN0, parentGone).outcome).toBe("modified");
    // 原来那个上级挂到了它底下：挪回去会进它自己的子树。
    const looped = book([plan("n1a", null, 0), plan("n1", "n1a", 0), plan("n2", null, 1), plan("n3", null, 2)]);
    const movedFront = adopt({ to: "planNodeMove", id: "n1a", lineId: "l1", parentId: null, afterId: null }, book(BEFORE), looped);
    expect(assessUndo(movedFront, looped).outcome).toBe("modified");

    // 前一个兄弟：n3 从顶层第三个挪到 l2，记录里它原来排在 n2 后面。
    const lined = book([plan("n1", null, 0), plan("n1a", "n1", 0), plan("n2", null, 1), plan("m1", null, 0, { lineId: "l2" }), plan("n3", null, 1, { lineId: "l2" })]);
    const toLine = adopt({ to: "planNodeMove", id: "n3", lineId: "l2", parentId: null, afterId: "m1" }, book(BEFORE), lined);
    expect(assessUndo(toLine, lined).outcome).toBe("revertible");
    // n2 删了。
    expect(assessUndo(toLine, book(lined.nodes.filter((one) => one.id !== "n2"))).outcome).toBe("modified");
    // n2 挪到了 n1 底下。
    expect(
      assessUndo(toLine, book([...lined.nodes.filter((one) => one.id !== "n2"), plan("n2", "n1", 1)])).outcome,
    ).toBe("modified");
    // 那条线（l1）删了。
    expect(
      assessUndo(toLine, work({ lines: [LINES[1]], nodes: lined.nodes.filter((one) => one.lineId === "l2") })).outcome,
    ).toBe("modified");
  });

  it("读回时：两侧各恰好三格；多一格、少一格、lineId 不是字、顶层多带一格 parentId，都读不回来", () => {
    const good = {
      kind: "planNodeMove",
      planNodeId: "n1",
      before: { lineId: "l1", parentId: null, afterId: null },
      after: { lineId: "l2", parentId: "m1", afterId: null },
    };
    expect(parseApplication(good)).toEqual(good);
    expect(parseApplication({ ...good, after: { lineId: "l2", parentId: "m1" } })).toBeNull();
    expect(parseApplication({ ...good, after: { ...good.after, extra: 1 } })).toBeNull();
    expect(parseApplication({ ...good, before: { ...good.before, lineId: 3 } })).toBeNull();
    expect(parseApplication({ ...good, parentId: null })).toBeNull();
  });
});

describe("撤回 · 改计划节点的标题 / 时间（plan.node.fields，作者 10-07）", () => {
  const POINTS = [time("t1", null, 0), time("t2", null, 1)];
  const book = (node: Partial<PlanNode>) => work({ timeNodes: POINTS, nodes: [plan("n1", null, 0, { title: "旧名", timePointId: "t1", ...node })] });

  it("改标题：记录只记改了的那一格（键集合逐字等于 spec 那一份合同），撤回写回采纳那一刻的标题", () => {
    const after = book({ title: "新名" });
    const adopted = adopt({ to: "planNodeFields", id: "n1", patch: { title: "新名" } }, book({}), after);
    expect(adopted.application).toEqual({ kind: "planNodeFields", planNodeId: "n1", before: { title: "旧名" }, after: { title: "新名" } });
    expect(Object.keys(adopted.application ?? {}).sort()).toEqual([...applicationContract.kinds["planNodeFields"].fields].sort());
    expect(parseApplication(adopted.application)).toEqual(adopted.application);
    expect(assessUndo(adopted, after)).toEqual({ outcome: "revertible", apply: { to: "planNodeFields", id: "n1", patch: { title: "旧名" } } });
    // 作者后来又改了一个字：撤不回（D56）。改的是另一格（时间）不妨碍。
    expect(assessUndo(adopted, book({ title: "新名字" })).outcome).toBe("modified");
    expect(assessUndo(adopted, book({ title: "新名", timePointId: "t2" })).outcome).toBe("revertible");
  });

  it("清掉时间：记 `null`；撤回写回原来那个时间点——那个时间点后来删了就撤不回", () => {
    const after = book({ timePointId: null });
    const adopted = adopt({ to: "planNodeFields", id: "n1", patch: { timePointId: null } }, book({}), after);
    expect(adopted.application).toEqual({ kind: "planNodeFields", planNodeId: "n1", before: { timePointId: "t1" }, after: { timePointId: null } });
    expect(assessUndo(adopted, after)).toEqual({ outcome: "revertible", apply: { to: "planNodeFields", id: "n1", patch: { timePointId: "t1" } } });
    expect(assessUndo(adopted, work({ ...after, timeNodes: [time("t2", null, 0)] })).outcome).toBe("modified");
    expect(assessUndo(adopted, book({ timePointId: "t2" })).outcome).toBe("modified");
  });

  it("读回时：两侧同一组键、不空、只有那两格；类型不对都读不回来", () => {
    const good = { kind: "planNodeFields", planNodeId: "n1", before: { timePointId: null }, after: { timePointId: "t2" } };
    expect(parseApplication(good)).toEqual(good);
    expect(parseApplication({ ...good, after: { title: "新" } })).toBeNull();
    expect(parseApplication({ ...good, before: {}, after: {} })).toBeNull();
    expect(parseApplication({ ...good, after: { timePointId: 3 } })).toBeNull();
    expect(parseApplication({ ...good, after: { timePointId: "t2", body: "x" }, before: { timePointId: null, body: "" } })).toBeNull();
    expect(parseApplication({ ...good, planNodeId: 1 })).toBeNull();
  });
});

describe("撤回 · 删除那三类（读墓碑；后端复原接口再判一遍）", () => {
  const timeStone = (payload: Record<string, unknown>): TombstoneRead => ({
    kind: "timePointRemove",
    targetId: "t2",
    payload,
  });
  const timePayload = {
    v: 1,
    rootId: "t2",
    rootParentId: null,
    siblingsAfter: ["t1", "t3"],
    nodes: [
      { id: "t2", parent_id: null, position: 1, kind: "point", title: "二", description: "" },
      { id: "t2a", parent_id: "t2", position: 0, kind: "point", title: "二下", description: "" },
    ],
    references: {
      planNodes: [{ id: "n1", time_point_id: "t2" }],
      textRefs: [],
      chapters: [{ id: "c1", time_point_id: "t2a" }],
      snapshots: [{ card_id: "k1", card_kind: "concept", time_point_id: "t2", text: "那一刻" }],
      existence: [{ cardKind: "concept", id: "k2", fields: [["exists_until", "t2"]] }],
    },
  };
  const removed = item({ kind: "timePointRemove", targetId: "t2", tombstoneId: "stone" });
  const nowTime = work({
    timeNodes: [time("t1", null, 0), time("t3", null, 1)],
    nodes: [plan("n1", null, 0)],
    chapters: [chapterRow("c1")],
    concepts: [concept("k1"), concept("k2", { existsFrom: "t1", existsUntil: null })],
  });

  it("删除时刻：前提都在 → 交给后端复原", () => {
    expect(assessUndo(removed, nowTime, timeStone(timePayload))).toEqual({
      outcome: "revertible",
      apply: { to: "restoreRemoved", itemId: "i1" },
    });
  });

  it("删除时刻撤不回：id 又有了 / 兄弟先后变了 / 被清空的钉又钉上 / 那一格快照又有了 / 那一端登场又设了 / 卡没了 / 没拿到墓碑", () => {
    const stone = timeStone(timePayload);
    const cases: UndoWork[] = [
      work({ ...nowTime, timeNodes: [...nowTime.timeNodes, time("t2", null, 2)] }),
      work({ ...nowTime, timeNodes: [time("t3", null, 0), time("t1", null, 1)] }),
      work({ ...nowTime, nodes: [plan("n1", null, 0, { timePointId: "t1" })] }),
      work({ ...nowTime, chapters: [chapterRow("c1", { timePointId: "t1" })] }),
      work({ ...nowTime, concepts: [concept("k1", { snapshots: { t2: "又有了" } }), concept("k2")] }),
      work({ ...nowTime, concepts: [concept("k1"), concept("k2", { existsUntil: "t3" })] }),
      work({ ...nowTime, concepts: [concept("k1")] }),
    ];
    cases.forEach((now) => expect(assessUndo(removed, now, stone)).toEqual({ outcome: "modified" }));
    expect(assessUndo(removed, nowTime, null)).toEqual({ outcome: "modified" });
    expect(assessUndo(removed, nowTime, { ...stone, targetId: "别的" })).toEqual({ outcome: "modified" });
  });

  it("删除时刻：另一端（没被清空的那一端）作者后来改过，不影响撤回", () => {
    const now = work({ ...nowTime, concepts: [concept("k1"), concept("k2", { existsFrom: "t3", existsUntil: null })] });
    expect(assessUndo(removed, now, timeStone(timePayload)).outcome).toBe("revertible");
  });

  it("删除计划节点：前提都在才撤；线没了 / 兄弟先后变了 / 对应正文指的章没了 → 撤不回", () => {
    const stone: TombstoneRead = {
      kind: "planNodeRemove",
      targetId: "n2",
      payload: {
        rootId: "n2",
        rootParentId: null,
        siblingsAfter: ["n1", "n3"],
        nodes: [{ id: "n2", line_id: "l1", parent_id: null, position: 1, title: "二", body: "", time_point_id: null }],
        textRefs: [{ id: "r1", node_id: "n2", from_chapter_id: "c1", to_chapter_id: "c1" }],
      },
    };
    const planItem = item({ kind: "planNodeRemove", targetId: "n2", tombstoneId: "stone" });
    const now = work({ nodes: [plan("n1", null, 0), plan("n3", null, 1)] });
    expect(assessUndo(planItem, now, stone)).toEqual({
      outcome: "revertible",
      apply: { to: "restoreRemoved", itemId: "i1" },
    });
    expect(assessUndo(planItem, work({ ...now, lines: [] }), stone).outcome).toBe("modified");
    expect(assessUndo(planItem, work({ nodes: [plan("n3", null, 0), plan("n1", null, 1)] }), stone).outcome).toBe(
      "modified",
    );
    expect(assessUndo(planItem, work({ ...now, chapters: [] }), stone).outcome).toBe("modified");
  });

  it("删除关系：前提都在才撤；一端卡没了 / 快照那一刻没了 / 关系 id 又有了 → 撤不回", () => {
    const stone: TombstoneRead = {
      kind: "relationRemove",
      targetId: "rel1",
      payload: {
        relation: { id: "rel1", a_id: "k1", b_id: "k2", type: "认识", directed: 0, description: "", exists_from: null, exists_until: null },
        snapshots: [{ card_id: "rel1", card_kind: "relation", time_point_id: "t1", text: "那一刻" }],
      },
    };
    const relationItem = item({ kind: "relationRemove", targetId: "rel1", tombstoneId: "stone" });
    const now = work({ timeNodes: [time("t1", null, 0)] });
    expect(assessUndo(relationItem, now, stone)).toEqual({
      outcome: "revertible",
      apply: { to: "restoreRemoved", itemId: "i1" },
    });
    expect(assessUndo(relationItem, work({ ...now, concepts: [concept("k1")] }), stone).outcome).toBe("modified");
    expect(assessUndo(relationItem, work({ ...now, timeNodes: [] }), stone).outcome).toBe("modified");
    expect(assessUndo(relationItem, work({ ...now, relations: [relation("rel1")] }), stone).outcome).toBe("modified");
  });

  // ~~删除类的记录要有墓碑 id：没拿到就记不下来~~——搬到了后端，记录在后端拼（`contracts/adopt-cases.json` 的 `records`）。
  it("删除类的记录前端不再拼（搬到了后端）", () => {
    expect(applicationOf({ to: "timePointRemove", id: "t2" }, work(), work(), NO_RECEIPT)).toBeNull();
    expect(applicationOf({ to: "relationRemove", id: "rel1" }, work(), work(), NO_RECEIPT)).toBeNull();
  });
});

/* --------------------------------------------------------------------------
 * 拆章 / 拆节拍（提议卡 S7）：采纳记录抄回包，撤回拿现状和 `after` 逐字比
 * ------------------------------------------------------------------------ */

/** 一本书当成撤回判定看的那一份（正文取章上的）。 */
function undoWorkOf(book: Work): UndoWork {
  return {
    chapterTexts: Object.fromEntries(book.chapters.map((one) => [one.id, one.text])),
    chapters: book.chapters,
    timeNodes: book.timeNodes,
    lines: book.lines,
    nodes: book.nodes,
    concepts: book.concepts,
    relations: book.relations,
    volumes: book.volumes,
    materials: book.materials,
    writingRules: book.writingRules,
  };
}

describe("采纳记录 · 键集合（拆章 / 拆节拍）", () => {
  const book = splitBook();
  const chapterBefore = chapterStructureOf(book, "sA");
  const chapterAfter = plannedChapterSplit(chapterBefore, 11, "sN", "火起");
  const beatBefore = beatStructureNow(manuscriptOf(book), "sB", ["bB1"]);
  if (beatBefore === null) throw new Error("fixture broken");
  const beatAfter = plannedBeatSplit(beatBefore, "bB1", 5, "bBn", "二段");

  it("拆章 / 拆节拍 · 采纳记录的键集合逐字等于后端合同；before / after 抄回包；回包没拿到就记不下来", () => {
    const now = undoWorkOf(book);
    const chapterApply: ChangeApply = { to: "chapterSplit", chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起" };
    const beatApply: ChangeApply = { to: "beatSplit", beatId: "bB1", newBeatId: "bBn", offset: 5, newTitle: "二段" };
    const cases = [
      { kind: "chapterSplit", apply: chapterApply, structure: { before: chapterBefore, after: chapterAfter } },
      { kind: "beatSplit", apply: beatApply, structure: { before: beatBefore, after: beatAfter } },
    ] as const;
    for (const one of cases) {
      const recorded = applicationOf(one.apply, now, now, { createdId: null, structure: one.structure });
      // 键集合从合同 JSON 读，这一端不抄一份名单。
      expect([one.kind, Object.keys(recorded ?? {}).sort()]).toEqual([
        one.kind,
        [...applicationContract.kinds[one.kind].fields].sort(),
      ]);
      // 意图四格抄 apply（就是 payload 那四格），两份结构原样是回包那两份。
      expect(recorded).toMatchObject({ kind: one.kind, before: one.structure.before, after: one.structure.after });
      expect(parseApplication(recorded)).toEqual(recorded);
      // 回包没拿到、或者拿到的是另一种结构：记不下来——编一份，撤回时比的就是一份不存在的结构。
      expect(applicationOf(one.apply, now, now, NO_RECEIPT)).toBeNull();
      const swapped = one.kind === "chapterSplit" ? { before: beatBefore, after: beatAfter } : { before: chapterBefore, after: chapterAfter };
      expect(applicationOf(one.apply, now, now, { createdId: null, structure: swapped })).toBeNull();
      // 读回来照后端那一道：offset ≥ 1 的整数、两侧逐键是结构。
      expect(parseApplication({ ...recorded, offset: 0 })).toBeNull();
      expect(parseApplication({ ...recorded, before: { ...one.structure.before, extra: 1 } })).toBeNull();
    }
    // 拆章那一支多两道：参与的章 before 恰好 [chapterId]、after 恰好 [chapterId, newChapterId]。
    const recorded = applicationOf(chapterApply, now, now, {
      createdId: null,
      structure: { before: chapterBefore, after: chapterAfter },
    });
    expect(parseApplication({ ...recorded, newChapterId: "sX" })).toBeNull();
  });
});

describe("撤回 · 拆章 / 拆节拍（本地现状和 after 逐字比；后端 restore-structure 再比一遍）", () => {
  const book = splitBook();
  const before = chapterStructureOf(book, "sA");
  const after = plannedChapterSplit(before, 11, "sN", "火起");
  /** 采纳之后的书：照回包 `after` 落过一次（章表连节拍、引用）。 */
  const adoptedBook: Work = {
    ...book,
    chapters: landChapters(book.chapters, before, after),
    nodes: landTextRefs(book.nodes, after),
  };
  const splitItem = item({
    kind: "chapterSplit",
    chapterId: "sA",
    newChapterId: "sN",
    offset: 11,
    newTitle: "火起",
    before,
    after,
  });

  it("拆章 · 撤回：现状等于 after → 交给后端复原结构；采纳后新章加了个节拍 → 已经修改，无法撤回", () => {
    // 5174 上：采纳之后没动过，卡上「已采纳」旁边有「撤回」。
    expect(assessUndo(splitItem, undoWorkOf(adoptedBook))).toEqual({
      outcome: "revertible",
      apply: { to: "restoreStructure", itemId: "i1", after },
    });
    // 5174 上：采纳之后在新章「火起」底下加了个节拍，卡上「已经修改，无法撤回」，没有按钮。
    const withBeat: Work = {
      ...adoptedBook,
      chapters: adoptedBook.chapters.map((one) =>
        one.id !== "sN"
          ? one
          : { ...one, beats: [...one.beats, { id: "bNew", position: 1, title: "新加的", range: null, color: "#64748b", tailFollowing: false }] },
      ),
    };
    expect(assessUndo(splitItem, undoWorkOf(withBeat))).toEqual({ outcome: "modified" });
    // 其余几种各只动一处：原章正文改一个字、新章改了名、一处引用挪走、新章被删。
    const cases: [string, Work][] = [
      ["原章正文", { ...adoptedBook, chapters: adoptedBook.chapters.map((one) => (one.id === "sA" ? { ...one, text: `${one.text}！` } : one)) }],
      ["新章改名", { ...adoptedBook, chapters: adoptedBook.chapters.map((one) => (one.id === "sN" ? { ...one, title: "火" } : one)) }],
      [
        "引用挪走",
        {
          ...adoptedBook,
          nodes: adoptedBook.nodes.map((node) => ({
            ...node,
            textRefs: node.textRefs.map((ref) => (ref.id === "rs1" ? { ...ref, to: { chapterId: "sB", beatId: null } } : ref)),
          })),
        },
      ],
      ["新章没了", { ...adoptedBook, chapters: adoptedBook.chapters.filter((one) => one.id !== "sN") }],
    ];
    for (const [what, now] of cases) {
      expect([what, assessUndo(splitItem, undoWorkOf(now)).outcome]).toEqual([what, "modified"]);
    }
    // 屏幕上的正文（含草稿）算数：章上的一个字没变，草稿里多一个字，一样撤不回。
    const drafted = undoWorkOf(adoptedBook);
    expect(assessUndo(splitItem, { ...drafted, chapterTexts: { ...drafted.chapterTexts, sA: "改过" } }).outcome).toBe("modified");
  });

  it("拆节拍 · 撤回：现状等于 after → 交给后端复原结构；采纳后新节拍的范围改了 → 已经修改，无法撤回", () => {
    const beatBefore = beatStructureNow(manuscriptOf(book), "sB", ["bB1"]);
    if (beatBefore === null) throw new Error("fixture broken");
    const beatAfter = plannedBeatSplit(beatBefore, "bB1", 5, "bBn", "二段");
    const landed: Work = {
      ...book,
      chapters: book.chapters.map((one) =>
        one.id !== "sB"
          ? one
          : {
              ...one,
              beats: beatAfter.beats.map((row) => ({
                id: row.id,
                position: row.position,
                title: row.title,
                range: row.rangeStart === null || row.rangeEnd === null ? null : { start: row.rangeStart, end: row.rangeEnd },
                color: row.color,
                tailFollowing: row.tailFollowing,
              })),
            },
      ),
      nodes: landTextRefs(book.nodes, beatAfter),
    };
    const beatItem = item({
      kind: "beatSplit",
      beatId: "bB1",
      newBeatId: "bBn",
      offset: 5,
      newTitle: "二段",
      before: beatBefore,
      after: beatAfter,
    });
    expect(assessUndo(beatItem, undoWorkOf(landed))).toEqual({
      outcome: "revertible",
      apply: { to: "restoreStructure", itemId: "i1", after: beatAfter },
    });
    const moved: Work = {
      ...landed,
      chapters: landed.chapters.map((one) =>
        one.id !== "sB"
          ? one
          : { ...one, beats: one.beats.map((beat) => (beat.id === "bBn" ? { ...beat, range: null } : beat)) },
      ),
    };
    expect(assessUndo(beatItem, undoWorkOf(moved))).toEqual({ outcome: "modified" });
    // 新节拍被删了：参与的节拍少一个，现算不出来。
    const gone: Work = {
      ...landed,
      chapters: landed.chapters.map((one) =>
        one.id !== "sB" ? one : { ...one, beats: one.beats.filter((beat) => beat.id !== "bBn") },
      ),
    };
    expect(assessUndo(beatItem, undoWorkOf(gone))).toEqual({ outcome: "modified" });
  });
});

/* --------------------------------------------------------------------------
 * 合并章 / 合并节拍（提议卡 S8）：采纳记录抄回包；撤回两道——留下那一个现状 == after、被并掉的那几个本地都不存在
 * ------------------------------------------------------------------------ */

describe("撤回 · 合并章 / 合并节拍（照后端 restore_chapter_merge / restore_beat_merge 的两道）", () => {
  const book = splitBook();
  const chapterBefore = chapterStructureNow(manuscriptOf(book), ["sA", "sB"]) as ChapterStructure;
  const chapterAfter = plannedChapterMerge(chapterBefore, ["sA", "sB"], "sA");
  const beatBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2", "bA3"]) as BeatStructure;
  const beatAfter = plannedBeatMerge(beatBefore, ["bA2", "bA3"], "bA2");
  const chapterApply: ChangeApply = { to: "chapterMerge", chapterIds: ["sA", "sB"], keepChapterId: "sA" };
  const beatApply: ChangeApply = { to: "beatMerge", beatIds: ["bA2", "bA3"], keepBeatId: "bA2" };

  /** 合章采纳之后的书：照回包 `after` 落过一次（章表连节拍、引用）。 */
  const chapterMerged: Work = {
    ...book,
    chapters: landChapters(book.chapters, chapterBefore, chapterAfter),
    nodes: landTextRefs(book.nodes, chapterAfter),
  };
  /** 合节拍采纳之后的书：雨夜那一组节拍换成 `after` 那一组，引用照 `after` 落。 */
  const beatMerged: Work = {
    ...book,
    chapters: book.chapters.map((one) =>
      one.id !== "sA" ? one : { ...one, beats: beatAfter.beats.map(beatOfRow) },
    ),
    nodes: landTextRefs(book.nodes, beatAfter),
  };
  const chapterItem = item({ kind: "chapterMerge", chapterIds: ["sA", "sB"], keepChapterId: "sA", before: chapterBefore, after: chapterAfter });
  const beatItem = item({ kind: "beatMerge", beatIds: ["bA2", "bA3"], keepBeatId: "bA2", before: beatBefore, after: beatAfter });

  it("合并章 / 合并节拍 · 采纳记录的键集合逐字等于后端合同；before / after 抄回包；读回来照后端那一道", () => {
    const now = undoWorkOf(book);
    const cases = [
      { kind: "chapterMerge", apply: chapterApply, structure: { before: chapterBefore, after: chapterAfter } },
      { kind: "beatMerge", apply: beatApply, structure: { before: beatBefore, after: beatAfter } },
    ] as const;
    for (const one of cases) {
      const recorded = applicationOf(one.apply, now, now, { createdId: null, structure: one.structure });
      // 键集合从合同 JSON 读，这一端不抄一份名单。
      expect([one.kind, Object.keys(recorded ?? {}).sort()]).toEqual([
        one.kind,
        [...applicationContract.kinds[one.kind].fields].sort(),
      ]);
      expect(recorded).toMatchObject({ kind: one.kind, before: one.structure.before, after: one.structure.after });
      expect(parseApplication(recorded)).toEqual(recorded);
      // 回包没拿到、或者拿到的是另一种结构：记不下来。
      expect(applicationOf(one.apply, now, now, NO_RECEIPT)).toBeNull();
      const swapped =
        one.kind === "chapterMerge" ? { before: beatBefore, after: beatAfter } : { before: chapterBefore, after: chapterAfter };
      expect(applicationOf(one.apply, now, now, { createdId: null, structure: swapped })).toBeNull();
      expect(parseApplication({ ...recorded, before: { ...one.structure.before, extra: 1 } })).toBeNull();
    }
    const chapterRecorded = applicationOf(chapterApply, now, now, {
      createdId: null,
      structure: { before: chapterBefore, after: chapterAfter },
    });
    const beatRecorded = applicationOf(beatApply, now, now, {
      createdId: null,
      structure: { before: beatBefore, after: beatAfter },
    });
    // 照后端 `_validate_application`：≥ 2 个、不重复、留下的在里面；参与的章 before 恰好 == chapterIds（有序）、after 恰好
    // [keepChapterId]；节拍 before 都在、after 只剩留下的那一个。
    const broken: [string, unknown][] = [
      ["只一章", { ...chapterRecorded, chapterIds: ["sA"] }],
      ["重复", { ...chapterRecorded, chapterIds: ["sA", "sA"] }],
      ["留下的不在里面", { ...chapterRecorded, keepChapterId: "sC" }],
      ["先后反了", { ...chapterRecorded, chapterIds: ["sB", "sA"] }],
      ["after 参与者不对", { ...chapterRecorded, after: chapterBefore }],
      ["节拍只一个", { ...beatRecorded, beatIds: ["bA2"] }],
      ["节拍留下的不在里面", { ...beatRecorded, keepBeatId: "bA1" }],
      ["被并掉的节拍 after 里还在", { ...beatRecorded, after: beatBefore }],
    ];
    for (const [what, value] of broken) {
      expect([what, parseApplication(value)]).toEqual([what, null]);
    }
  });

  it("合并章 · 撤回：保留章上加了节拍 → 已经修改，无法撤回", () => {
    // 5174 上：采纳之后没动过，卡上「已采纳」旁边有「撤回」和一句「撤回会把这几章拆回原样」。
    expect(assessUndo(chapterItem, undoWorkOf(chapterMerged))).toEqual({
      outcome: "revertible",
      apply: { to: "restoreStructure", itemId: "i1", after: chapterAfter },
    });
    // 5174 上：采纳之后在「雨夜」底下加了个节拍，卡上「已经修改，无法撤回」，没有按钮。
    const withBeat: Work = {
      ...chapterMerged,
      chapters: chapterMerged.chapters.map((one) =>
        one.id !== "sA"
          ? one
          : { ...one, beats: [...one.beats, { id: "bNew", position: 4, title: "新加的", range: null, color: "#64748b", tailFollowing: false }] },
      ),
    };
    expect(assessUndo(chapterItem, undoWorkOf(withBeat))).toEqual({ outcome: "modified" });
    // 其余几种各只动一处：保留章正文改一个字、改了名、一处引用挪走、保留章被删。
    const cases: [string, Work][] = [
      ["保留章正文", { ...chapterMerged, chapters: chapterMerged.chapters.map((one) => (one.id === "sA" ? { ...one, text: `${one.text}！` } : one)) }],
      ["保留章改名", { ...chapterMerged, chapters: chapterMerged.chapters.map((one) => (one.id === "sA" ? { ...one, title: "雨" } : one)) }],
      [
        "引用挪走",
        {
          ...chapterMerged,
          nodes: chapterMerged.nodes.map((node) => ({
            ...node,
            textRefs: node.textRefs.map((ref) => (ref.id === "rs3" ? { ...ref, to: { chapterId: "sC", beatId: null } } : ref)),
          })),
        },
      ],
      ["保留章没了", { ...chapterMerged, chapters: chapterMerged.chapters.filter((one) => one.id !== "sA") }],
    ];
    for (const [what, now] of cases) {
      expect([what, assessUndo(chapterItem, undoWorkOf(now)).outcome]).toEqual([what, "modified"]);
    }
  });

  it("合并章 · 撤回：被并掉的章 id 本地又出现了 → 已经修改，无法撤回", () => {
    /*
     * 5174 上：合并之后，卷外又冒出一章 id 恰好是「两段」原来那个（比如别处导入），卡上「已经修改，无法撤回」：撤回要照原 id
     * 把它插回去，插回去就撞上（后端 `chapter exists again`）。
     *
     * 故意放在**别的组**（卷外）：同卷的话 `siblings` 跟着变，第一道「现状 == after」就拦下了，这一条测的就不是第二道。
     */
    const reborn: Work = {
      ...chapterMerged,
      chapters: [
        ...chapterMerged.chapters,
        { id: "sB", volumeId: null, position: 99, title: "又一个两段", text: "", outline: "", timePointId: null, wordCount: 0, version: 0, beats: [] },
      ],
    };
    // 第一道一个字不差：只有第二道拦得住它。
    expect(chapterStructureNow(undoWorkOf(reborn), ["sA"])).toEqual(chapterAfter);
    expect(assessUndo(chapterItem, undoWorkOf(reborn))).toEqual({ outcome: "modified" });
  });

  it("合并节拍 · 撤回：现状等于 after → 复原结构；保留节拍范围改了、被并掉的节拍 id 又出现了 → 已经修改，无法撤回", () => {
    expect(assessUndo(beatItem, undoWorkOf(beatMerged))).toEqual({
      outcome: "revertible",
      apply: { to: "restoreStructure", itemId: "i1", after: beatAfter },
    });
    // 5174 上：合并之后把「信」的范围收短了，卡上「已经修改，无法撤回」。
    const ranged: Work = {
      ...beatMerged,
      chapters: beatMerged.chapters.map((one) =>
        one.id !== "sA"
          ? one
          : { ...one, beats: one.beats.map((beat) => (beat.id === "bA2" ? { ...beat, range: { start: 5, end: 9 } } : beat)) },
      ),
    };
    expect(assessUndo(beatItem, undoWorkOf(ranged))).toEqual({ outcome: "modified" });
    // 被并掉的「火」那个 id 在「两段」里又出现了：雨夜那一章的节拍结构一个字不差，只有第二道拦得住。
    const reborn: Work = {
      ...beatMerged,
      chapters: beatMerged.chapters.map((one) =>
        one.id !== "sB"
          ? one
          : { ...one, beats: [...one.beats, { id: "bA3", position: 1, title: "火", range: null, color: "#be123c", tailFollowing: false }] },
      ),
    };
    expect(beatStructureNow(undoWorkOf(reborn), "sA", ["bA2"])).toEqual(beatAfter);
    expect(assessUndo(beatItem, undoWorkOf(reborn))).toEqual({ outcome: "modified" });
  });
});

/* ==========================================================================
 * 提议卡 fe-newkinds：章纲 / 卷纲、故事线、卷那十类的采纳记录与撤回（be 接口说明 §2）
 * ========================================================================== */

/** 一个单选字段「阶段」（埋 / 兑现），故事线那几类的记录、撤回用（C2 B 步）。 */
const STAGE: FieldDef = {
  id: "f-stage",
  name: "阶段",
  type: "single",
  options: [
    { id: "o-bury", label: "埋" },
    { id: "o-pay", label: "兑现" },
  ],
};

const lineRow = (id: string, position: number, extra: Partial<StoryLine> = {}): StoryLine => ({
  id,
  position,
  title: id,
  color: "#5b8def",
  description: "",
  fields: [],
  ...extra,
});

describe("提议卡 fe-newkinds · 采纳记录", () => {
  const lines = (order: string[], extra: Record<string, Partial<StoryLine>> = {}): StoryLine[] =>
    order.map((id, position) => lineRow(id, position, extra[id]));
  const volumes = (order: string[], extra: Record<string, Partial<Volume>> = {}): Volume[] =>
    order.map((id, position) => volumeRow(id, position, extra[id]));

  const rows: { name: string; apply: ChangeApply; before: UndoWork; after: UndoWork; recorded: Application }[] = [
    {
      name: "章纲修改",
      apply: { to: "chapterOutline", chapterId: "c1", outline: "新纲" },
      before: work({ chapters: [chapterRow("c1", { outline: "旧纲" })] }),
      after: work({ chapters: [chapterRow("c1", { outline: "新纲" })] }),
      recorded: { kind: "chapterOutline", chapterId: "c1", before: "旧纲", after: "新纲" },
    },
    {
      name: "卷纲修改",
      apply: { to: "volumeOutline", volumeId: "v1", outline: "新卷纲" },
      before: work({ volumes: volumes(["v1"], { v1: { outline: "" } }) }),
      after: work({ volumes: volumes(["v1"], { v1: { outline: "新卷纲" } }) }),
      recorded: { kind: "volumeOutline", volumeId: "v1", before: "", after: "新卷纲" },
    },
    {
      name: "故事线新增",
      apply: { to: "storyLineAdd", id: "l9", afterId: "l1", title: "南市", color: "#d9822b" },
      before: work({ lines: lines(["l1", "l2"]) }),
      after: work({ lines: lines(["l1", "l9", "l2"], { l9: { title: "南市", color: "#d9822b" } }) }),
      recorded: { kind: "storyLineAdd", lineId: "l9", afterId: "l1", title: "南市", color: "#d9822b" },
    },
    {
      name: "故事线修改",
      apply: { to: "storyLineRename", id: "l2", title: "新名" },
      before: work({ lines: lines(["l1", "l2"], { l2: { title: "旧名" } }) }),
      after: work({ lines: lines(["l1", "l2"], { l2: { title: "新名" } }) }),
      recorded: { kind: "storyLineRename", lineId: "l2", before: { title: "旧名" }, after: { title: "新名" } },
    },
    {
      name: "故事线移动",
      apply: { to: "storyLineMove", id: "l2", afterId: null },
      before: work({ lines: lines(["l1", "l2", "l3"]) }),
      after: work({ lines: lines(["l2", "l1", "l3"]) }),
      recorded: { kind: "storyLineMove", lineId: "l2", before: { siblings: ["l1", "l2", "l3"] }, after: { siblings: ["l2", "l1", "l3"] } },
    },
    {
      name: "故事线删除",
      apply: { to: "storyLineRemove", id: "l2" },
      // C2 B 步起的新形状：连作用描述、节点模板一起记（撤回照原样建回来）。
      before: work({
        lines: lines(["l1", "l2"], { l2: { title: "北衙", color: "#aa3344", description: "旧案那一条", fields: [STAGE] } }),
      }),
      after: work({ lines: lines(["l1"]) }),
      recorded: {
        kind: "storyLineRemove",
        lineId: "l2",
        title: "北衙",
        color: "#aa3344",
        position: 1,
        description: "旧案那一条",
        fields: [STAGE],
      },
    },
    {
      name: "卷新增",
      apply: { to: "volumeAdd", volumeId: "v9", afterId: "v1", title: "卷三", outline: "纲" },
      before: work({ volumes: volumes(["v1"]) }),
      after: work({ volumes: volumes(["v1", "v9"], { v9: { title: "卷三", outline: "纲" } }) }),
      recorded: { kind: "volumeAdd", volumeId: "v9", afterId: "v1", title: "卷三", outline: "纲" },
    },
    {
      name: "卷修改",
      apply: { to: "volumeRename", volumeId: "v1", title: "新卷名" },
      before: work({ volumes: volumes(["v1"], { v1: { title: "旧卷名" } }) }),
      after: work({ volumes: volumes(["v1"], { v1: { title: "新卷名" } }) }),
      recorded: { kind: "volumeRename", volumeId: "v1", before: { title: "旧卷名" }, after: { title: "新卷名" } },
    },
    {
      name: "卷移动",
      apply: { to: "volumeMove", volumeId: "v2", afterId: null },
      before: work({ volumes: volumes(["v1", "v2"]) }),
      after: work({ volumes: volumes(["v2", "v1"]) }),
      recorded: { kind: "volumeMove", volumeId: "v2", before: { siblings: ["v1", "v2"] }, after: { siblings: ["v2", "v1"] } },
    },
    {
      name: "卷删除",
      apply: { to: "volumeRemove", volumeId: "v2" },
      before: work({ volumes: volumes(["v1", "v2"], { v2: { title: "卷二", outline: "卷二的纲" } }) }),
      after: work({ volumes: volumes(["v1"]) }),
      recorded: { kind: "volumeRemove", volumeId: "v2", title: "卷二", outline: "卷二的纲", position: 1 },
    },
  ];

  it.each(rows)("$name · 记录逐格对、键集合逐字等于后端合同、读得回来", ({ apply, before, after, recorded }) => {
    const got = applicationOf(apply, before, after, NO_RECEIPT);
    if (recorded.kind === "storyLineAdd" || recorded.kind === "volumeAdd") {
      // 新增那两类搬到了后端（第 2 批）：前端不再拼，仍核键集合与读得回来。
      expect(got).toBeNull();
    } else {
      expect(got).toEqual(recorded);
    }
    expect(Object.keys(recorded).sort()).toEqual([...applicationContract.kinds[recorded.kind].fields].sort());
    expect(parseApplication(recorded)).toEqual(recorded);
  });

  it("读回时照后端那几道判：颜色不是 #rrggbb、改名改成空、挪动那一组丢了它自己、位置是负数，都读不回来", () => {
    expect(parseApplication({ kind: "storyLineAdd", lineId: "l9", afterId: null, title: "南市", color: "red" })).toBeNull();
    expect(
      parseApplication({ kind: "volumeRename", volumeId: "v1", before: { title: "a" }, after: { title: "  " } }),
    ).toBeNull();
    expect(
      parseApplication({ kind: "storyLineMove", lineId: "l2", before: { siblings: ["l1", "l2"] }, after: { siblings: ["l1"] } }),
    ).toBeNull();
    expect(
      parseApplication({ kind: "volumeRemove", volumeId: "v2", title: "卷二", outline: "", position: -1 }),
    ).toBeNull();
  });
});

describe("提议卡 fe-newkinds · 撤回", () => {
  it("章纲 / 卷纲：没动过就写回采纳之前那一份；作者又改过 → 已经修改，无法撤回", () => {
    const chapter = item({ kind: "chapterOutline", chapterId: "c1", before: "旧纲", after: "新纲" });
    expect(assessUndo(chapter, work({ chapters: [chapterRow("c1", { outline: "新纲" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "chapterOutline", chapterId: "c1", outline: "旧纲" },
    });
    expect(assessUndo(chapter, work({ chapters: [chapterRow("c1", { outline: "新纲，又改了" })] }))).toEqual({
      outcome: "modified",
    });
    const volume = item({ kind: "volumeOutline", volumeId: "v1", before: "", after: "新卷纲" });
    expect(assessUndo(volume, work({ volumes: [volumeRow("v1", 0, { outline: "新卷纲" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "volumeOutline", volumeId: "v1", outline: "" },
    });
  });

  it("故事线新增：线下没挂节点 → 删掉它；挂了节点 → 撤不回，说为什么", () => {
    const added = item({ kind: "storyLineAdd", lineId: "l9", afterId: "l1", title: "南市", color: "#d9822b" });
    const now = (nodes: PlanNode[]) =>
      work({ lines: [lineRow("l1", 0), lineRow("l9", 1, { title: "南市", color: "#d9822b" })], nodes });
    expect(assessUndo(added, now([]))).toEqual({ outcome: "revertible", apply: { to: "storyLineRemove", id: "l9" } });
    expect(assessUndo(added, now([plan("n1", null, 0, { lineId: "l9" }), plan("n2", null, 1, { lineId: "l9" })]))).toEqual({
      outcome: "modified",
      why: LINE_ADD_HAS_NODES(2),
    });
    // 线改过名：已经修改（D56），不说节点那一句。
    expect(assessUndo(added, work({ lines: [lineRow("l9", 0, { title: "别名", color: "#d9822b" })] }))).toEqual({
      outcome: "modified",
    });
  });

  it("故事线修改 / 移动：没动过就写回；移动那一组的成员变了 → 撤不回，说为什么", () => {
    const renamed = item({ kind: "storyLineRename", lineId: "l2", before: { title: "旧名" }, after: { title: "新名" } });
    expect(assessUndo(renamed, work({ lines: [lineRow("l2", 0, { title: "新名" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineRename", id: "l2", title: "旧名" },
    });
    const moved = item({
      kind: "storyLineMove",
      lineId: "l2",
      before: { siblings: ["l1", "l2", "l3"] },
      after: { siblings: ["l2", "l1", "l3"] },
    });
    const order = (ids: string[]) => work({ lines: ids.map((id, position) => lineRow(id, position)) });
    // 写回的是「排在 l1 后面」——插回去正好是原来那一整串。
    expect(assessUndo(moved, order(["l2", "l1", "l3"]))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineMove", id: "l2", afterId: "l1" },
    });
    expect(assessUndo(moved, order(["l1", "l2", "l3"]))).toEqual({ outcome: "modified" });
    expect(assessUndo(moved, order(["l2", "l1", "l3", "l4"]))).toEqual({
      outcome: "modified",
      why: ORDER_MEMBERS_CHANGED("故事线"),
    });
  });

  it("故事线删除：那个 id 还空着、那一格还插得进去 → 照记录重建；否则撤不回", () => {
    const removed = item({ kind: "storyLineRemove", lineId: "l2", title: "北衙", color: "#aa3344", position: 1 });
    expect(assessUndo(removed, work({ lines: [lineRow("l1", 0)] }))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineRestore", id: "l2", position: 1, title: "北衙", color: "#aa3344" },
    });
    expect(assessUndo(removed, work({ lines: [lineRow("l1", 0), lineRow("l2", 1)] }))).toEqual({ outcome: "modified" });
    expect(assessUndo(removed, work({ lines: [] }))).toEqual({ outcome: "modified" });
  });

  it("卷新增：空卷 → 删掉它；卷里有章了 → 撤不回，说为什么；卷纲被改过 → 已经修改", () => {
    const added = item({ kind: "volumeAdd", volumeId: "v9", afterId: null, title: "卷三", outline: "纲" });
    const volume = volumeRow("v9", 0, { title: "卷三", outline: "纲" });
    expect(assessUndo(added, work({ volumes: [volume], chapters: [] }))).toEqual({
      outcome: "revertible",
      apply: { to: "volumeRemove", volumeId: "v9" },
    });
    expect(assessUndo(added, work({ volumes: [volume], chapters: [chapterRow("c1", { volumeId: "v9" })] }))).toEqual({
      outcome: "modified",
      why: VOLUME_ADD_HAS_CHAPTERS(1),
    });
    expect(assessUndo(added, work({ volumes: [{ ...volume, outline: "改过" }], chapters: [] }))).toEqual({
      outcome: "modified",
    });
  });

  it("卷修改 / 移动 / 删除：同线那三类", () => {
    const renamed = item({ kind: "volumeRename", volumeId: "v1", before: { title: "旧" }, after: { title: "新" } });
    expect(assessUndo(renamed, work({ volumes: [volumeRow("v1", 0, { title: "新" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "volumeRename", volumeId: "v1", title: "旧" },
    });
    const moved = item({ kind: "volumeMove", volumeId: "v2", before: { siblings: ["v1", "v2"] }, after: { siblings: ["v2", "v1"] } });
    expect(assessUndo(moved, work({ volumes: [volumeRow("v2", 0), volumeRow("v1", 1)] }))).toEqual({
      outcome: "revertible",
      apply: { to: "volumeMove", volumeId: "v2", afterId: "v1" },
    });
    expect(assessUndo(moved, work({ volumes: [volumeRow("v2", 0)] }))).toEqual({
      outcome: "modified",
      why: ORDER_MEMBERS_CHANGED("卷"),
    });
    const removed = item({ kind: "volumeRemove", volumeId: "v2", title: "卷二", outline: "纲", position: 1 });
    expect(assessUndo(removed, work({ volumes: [volumeRow("v1", 0)] }))).toEqual({
      outcome: "revertible",
      apply: { to: "volumeRestore", volumeId: "v2", position: 1, title: "卷二", outline: "纲" },
    });
  });
});

/* ==========================================================================
 * 对应正文那三类（`plan.node.ref.*`，作者 10-05）
 * ========================================================================== */

describe("对应正文那三类 · 采纳记录与撤回", () => {
  const span = (fromChapter: string, fromBeat: string | null, toChapter: string, toBeat: string | null) => ({
    from: { chapterId: fromChapter, beatId: fromBeat },
    to: { chapterId: toChapter, beatId: toBeat },
  });
  const REF_A = { id: "ref-a", position: 0, ...span("c1", null, "c1", null), timePointId: null };
  const REF_B = { id: "ref-b", position: 1, ...span("c2", "b2", "c3", null), timePointId: "t1" };
  const refBook = (refs = [REF_A, REF_B], rest: Partial<UndoWork> = {}): UndoWork =>
    work({
      chapters: [chapterRow("c1"), chapterRow("c2", { beats: [beatRow("b2")] }), chapterRow("c3")],
      timeNodes: [time("t1", null, 0), time("t2", null, 1)],
      nodes: [plan("n1", null, 0, { textRefs: refs }), plan("n2", null, 1)],
      ...rest,
    });
  const NEW_REF = { id: "ref-new", position: 2, ...span("c3", null, "c3", null), timePointId: "t2" };

  it("三类采纳记录的键集合逐字等于后端合同", () => {
    // 加与删两类记录均由后端拼（第 2 批 / 第 1 批）：这里只核键集合、这一端读得懂；`applicationOf` 不再拼它们。
    expect(
      applicationOf(
        { to: "planNodeRefAdd", nodeId: "n1", refId: "ref-new", span: span("c3", null, "c3", null), timePointId: "t2" },
        refBook(),
        refBook([REF_A, REF_B, NEW_REF]),
        NO_RECEIPT,
      ),
    ).toBeNull();
    const added: Application = {
      kind: "planNodeRefAdd",
      nodeId: "n1",
      refId: "ref-new",
      fromChapterId: "c3",
      fromBeatId: null,
      toChapterId: "c3",
      toBeatId: null,
      timePointId: "t2",
    };
    const updated = applicationOf(
      { to: "planNodeRefUpdate", nodeId: "n1", refId: "ref-a", span: span("c2", "b2", "c3", null), timePointId: null },
      refBook(),
      refBook(),
      NO_RECEIPT,
    );
    const removed = { kind: "planNodeRefRemove", targetId: "ref-b", tombstoneId: "stone" };
    expect(applicationOf({ to: "planNodeRefRemove", nodeId: "n1", refId: "ref-b" }, refBook(), refBook([REF_A]), NO_RECEIPT)).toBeNull();
    for (const [recorded, kind] of [
      [added, "planNodeRefAdd"],
      [updated, "planNodeRefUpdate"],
      [removed, "planNodeRefRemove"],
    ] as const) {
      expect(Object.keys(recorded ?? {}).sort()).toEqual([...applicationContract.kinds[kind].fields].sort());
      expect(parseApplication(recorded)).toEqual(recorded);
    }
    expect(updated).toMatchObject({
      before: { fromChapterId: "c1", fromBeatId: null, toChapterId: "c1", toBeatId: null, timePointId: null },
      after: { fromChapterId: "c2", fromBeatId: "b2", toChapterId: "c3", toBeatId: null, timePointId: null },
    });
    expect(removed).toEqual({ kind: "planNodeRefRemove", targetId: "ref-b", tombstoneId: "stone" });
    // 删除没拿到墓碑：记不下来（撤回时写「已经修改，无法撤回」，不编一份记录）。
    expect(applicationOf({ to: "planNodeRefRemove", nodeId: "n1", refId: "ref-b" }, refBook(), refBook([REF_A]), NO_RECEIPT)).toBeNull();
    // 改的时候那一段已经不在了：记不下来。
    expect(
      applicationOf({ to: "planNodeRefUpdate", nodeId: "n1", refId: "ref-gone", span: span("c1", null, "c1", null), timePointId: null }, refBook(), refBook(), NO_RECEIPT),
    ).toBeNull();
  });

  it("撤回「加」：那一段原样还在 → 删掉它（不要墓碑）；之后被拖过两端 / 换过对应时间 / 删了 → 已经修改", () => {
    const adopted = item({
      kind: "planNodeRefAdd",
      nodeId: "n1",
      refId: "ref-new",
      fromChapterId: "c3",
      fromBeatId: null,
      toChapterId: "c3",
      toBeatId: null,
      timePointId: "t2",
    });
    expect(assessUndo(adopted, refBook([REF_A, REF_B, NEW_REF]))).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeRefRemove", nodeId: "n1", refId: "ref-new" },
    });
    for (const changed of [
      { ...NEW_REF, to: { chapterId: "c3", beatId: "b9" } },
      { ...NEW_REF, timePointId: null },
    ]) {
      expect(assessUndo(adopted, refBook([REF_A, REF_B, changed])).outcome).toBe("modified");
    }
    expect(assessUndo(adopted, refBook()).outcome).toBe("modified");
  });

  it("撤回「改」：那一段还是改后的样子 → 整段写回改之前；动过 → 已经修改", () => {
    const after = { ...REF_A, ...span("c2", "b2", "c3", null) };
    const adopted = adopt(
      { to: "planNodeRefUpdate", nodeId: "n1", refId: "ref-a", span: span("c2", "b2", "c3", null), timePointId: null },
      refBook(),
      refBook([after, REF_B]),
    );
    expect(assessUndo(adopted, refBook([after, REF_B]))).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeRefUpdate", nodeId: "n1", refId: "ref-a", span: span("c1", null, "c1", null), timePointId: null },
    });
    expect(assessUndo(adopted, refBook([{ ...after, timePointId: "t1" }, REF_B])).outcome).toBe("modified");
    expect(assessUndo(adopted, refBook([REF_B])).outcome).toBe("modified");
  });

  describe("撤回「删」（读墓碑；后端 validate_text_ref 再判一遍）", () => {
    const ref = { id: "ref-b", nodeId: "n1", position: 1, fromChapterId: "c2", fromBeatId: "b2", toChapterId: "c3", toBeatId: null, timePointId: "t1" };
    const stone = (over: Record<string, unknown> = {}, siblingsAfter = ["ref-a"]): TombstoneRead => ({
      kind: "planNodeRefRemove",
      targetId: "ref-b",
      payload: { textRef: { ...ref, ...over }, siblingsAfter },
    });
    const removed = item({ kind: "planNodeRefRemove", targetId: "ref-b", tombstoneId: "stone" });
    const afterRemoval = (rest: Partial<UndoWork> = {}) => refBook([REF_A], rest);

    it("前提都在 → 交给后端复原（restoreRemoved）", () => {
      expect(assessUndo(removed, afterRemoval(), stone())).toEqual({
        outcome: "revertible",
        apply: { to: "restoreRemoved", itemId: "i1" },
      });
    });

    it("每一条前提各一条撤不回：id 又有了、节点删了、章删了、节拍不在那一章了、对应时间删了、其余几段的先后变了、墓碑对不上", () => {
      const modified = (now: UndoWork, read: TombstoneRead | null = stone()) => expect(assessUndo(removed, now, read).outcome).toBe("modified");
      modified(refBook([REF_A, { ...REF_B, position: 1 }]));
      modified(afterRemoval({ nodes: [plan("n2", null, 1)] }));
      modified(afterRemoval({ chapters: [chapterRow("c1"), chapterRow("c2", { beats: [beatRow("b2")] })] }));
      modified(afterRemoval({ chapters: [chapterRow("c1"), chapterRow("c2"), chapterRow("c3", { beats: [beatRow("b2")] })] }));
      modified(afterRemoval({ timeNodes: [time("t2", null, 1)] }));
      modified(refBook([REF_A, { ...NEW_REF, position: 1 }]));
      modified(afterRemoval(), null);
      modified(afterRemoval(), { ...stone(), targetId: "ref-a" });
    });
  });
});

/* ==========================================================================
 * C2 B 步（作者 10-10）：故事线的作用描述 / 节点模板、计划节点的字段值——采纳记录与撤回
 * ========================================================================== */

/** 线 `l1` 的节点模板：单选「方向」、任意值「备注」、多选「标签」。 */
const DIR: FieldDef = {
  id: "f-dir",
  name: "方向",
  type: "single",
  options: [
    { id: "o-up", label: "↗ 上行" },
    { id: "o-down", label: "↘ 下行" },
    { id: "o-flat", label: "→ 平" },
  ],
};
const NOTE: FieldDef = { id: "f-note", name: "备注", type: "text", options: [] };
const TAGS: FieldDef = {
  id: "f-tags",
  name: "标签",
  type: "multi",
  options: [
    { id: "o-a", label: "甲" },
    { id: "o-b", label: "乙" },
  ],
};

describe("改计划节点的字段值（plan.node.fields 的 values，C2 B 步）· 采纳记录与撤回", () => {
  const lines = (fields: FieldDef[] = [DIR, NOTE, TAGS]) => [lineRow("l1", 0, { fields }), lineRow("l2", 1)];
  const book = (values: PlanNode["fieldValues"], extra: Partial<UndoWork> = {}, node: Partial<PlanNode> = {}) =>
    work({ lines: lines(), nodes: [plan("n1", null, 0, { fieldValues: values, ...node })], ...extra });
  /** 这一笔：方向 ↗ 上行 → ↘ 下行、备注（原来没填）→「转折前夜」、标签（原来没填）→ 甲。 */
  const APPLY: ChangeApply = {
    to: "planNodeFields",
    id: "n1",
    patch: { values: { "f-dir": "o-down", "f-note": "转折前夜", "f-tags": ["o-a"] } },
  };
  const WAS = { "f-dir": "o-up" };
  const WROTE = { "f-dir": "o-down", "f-note": "转折前夜", "f-tags": ["o-a"] };
  const adoptedOne = (): ChangeItemView => adopt(APPLY, book(WAS), book(WROTE));

  it("记录：before 同一组字段 id，有值记那个值、没填记那一类的空值（任意值 \"\"、多选 []）；after 原样是 payload；键集合逐字等于合同", () => {
    const one = adoptedOne();
    expect(one.application).toEqual({
      kind: "planNodeFields",
      planNodeId: "n1",
      before: { values: { "f-dir": "o-up", "f-note": "", "f-tags": [] } },
      after: { values: { "f-dir": "o-down", "f-note": "转折前夜", "f-tags": ["o-a"] } },
    });
    expect(Object.keys(one.application as object).sort()).toEqual([...applicationContract.kinds["planNodeFields"].fields].sort());
    expect(parseApplication(one.application)).toEqual(one.application);
    // 单选没填记 `null`。
    const single = applicationOf({ ...APPLY, patch: { values: { "f-dir": "o-down" } } } as ChangeApply, book({}), book({}), NO_RECEIPT);
    expect(single).toMatchObject({ before: { values: { "f-dir": null } } });
  });

  it("后端存不下的那几种，这一端也读不回来：两侧字段 id 不一样、values 空、值不是字段值的形状", () => {
    const recorded = adoptedOne().application as Record<string, unknown>;
    expect(parseApplication({ ...recorded, before: { values: { "f-dir": "o-up" } } })).toBeNull();
    expect(parseApplication({ ...recorded, before: { values: {} }, after: { values: {} } })).toBeNull();
    expect(parseApplication({ ...recorded, after: { values: { "f-dir": 1, "f-note": "", "f-tags": [] } } })).toBeNull();
    expect(parseApplication({ ...recorded, before: { title: "x" } })).toBeNull();
  });

  it("撤回：那几格现在还是写进去的值 → 整条写回 before（空值就是清掉那一格）", () => {
    expect(assessUndo(adoptedOne(), book(WROTE))).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeFields", id: "n1", patch: { values: { "f-dir": "o-up", "f-note": "", "f-tags": [] } } },
    });
  });

  it("撤回：有一格采纳之后又改过（改了值、清掉了）→ 整条不撤，一格都不动，点名是哪几格；动的是别的格不碍事", () => {
    expect(assessUndo(adoptedOne(), book({ ...WROTE, "f-dir": "o-flat" }))).toEqual({
      outcome: "modified",
      why: FIELD_VALUES_TOUCHED(["方向"]),
    });
    expect(assessUndo(adoptedOne(), book({ "f-dir": "o-down" }))).toEqual({
      outcome: "modified",
      why: FIELD_VALUES_TOUCHED(["备注", "标签"]),
    });
    expect(assessUndo(adoptedOne(), book({ ...WROTE, "f-x": "别的线留下的" })).outcome).toBe("revertible");
    expect(assessUndo(adoptedOne(), work({ lines: lines(), nodes: [] }))).toEqual({ outcome: "modified" });
  });

  it("撤回：写不回去（那一格不在节点现在那条线的模板里、要写回的选项被删了、节点挪到了没有那一格的线上）→ 撤不回、说为什么", () => {
    // 「备注」在哪条线的模板里都没有了：不摆字段 id，说「已删掉的字段」。
    expect(assessUndo(adoptedOne(), book(WROTE, { lines: lines([DIR, TAGS]) }))).toEqual({
      outcome: "modified",
      why: NODE_FIELD_VALUES_HOMELESS([DELETED_FIELD]),
    });
    // 「备注」挪到了 l2 的模板里（节点还在 l1）：叫得出名字，照样写不回去。
    expect(
      assessUndo(adoptedOne(), book(WROTE, { lines: [lineRow("l1", 0, { fields: [DIR, TAGS] }), lineRow("l2", 1, { fields: [NOTE] })] })),
    ).toEqual({ outcome: "modified", why: NODE_FIELD_VALUES_HOMELESS(["备注"]) });
    const pruned = { ...DIR, options: DIR.options.filter((option) => option.id !== "o-up") };
    expect(assessUndo(adoptedOne(), book(WROTE, { lines: lines([pruned, NOTE, TAGS]) }))).toEqual({
      outcome: "modified",
      why: NODE_FIELD_VALUES_HOMELESS(["方向"]),
    });
    expect(assessUndo(adoptedOne(), book(WROTE, {}, { lineId: "l2" }))).toMatchObject({ outcome: "modified" });
  });
});

describe("新添计划节点 / 新建关系带字段值（C2 B 步）· 撤回", () => {
  it("新添计划节点带值：节点上的值还是提议里那几格才删；改过、另填过都撤不回（删节点连值一起删）", () => {
    const adopted = item(
      { kind: "planNodeAdd", planNodeId: "n9", lineId: "l1", parentId: null, afterId: null, title: "新节点", body: "" },
      { kind: "plan.node.add", payload: { id: "n9", title: "新节点", body: "", values: { "f-dir": "o-down", "f-note": "" } } },
    );
    const node = (fieldValues: PlanNode["fieldValues"]) => plan("n9", null, 0, { title: "新节点", fieldValues });
    expect(assessUndo(adopted, work({ nodes: [node({ "f-dir": "o-down" })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "planNodeRemove", id: "n9" },
    });
    const touchedOnes: PlanNode["fieldValues"][] = [{ "f-dir": "o-up" }, { "f-dir": "o-down", "f-note": "后来写的" }, {}];
    for (const touched of touchedOnes) {
      expect([touched, assessUndo(adopted, work({ nodes: [node(touched)] })).outcome]).toEqual([touched, "modified"]);
    }
    // 不带值的老样子：节点上冒出一格值，也是作者后来填的。
    const plain = item(
      { kind: "planNodeAdd", planNodeId: "n9", lineId: "l1", parentId: null, afterId: null, title: "新节点", body: "" },
      { kind: "plan.node.add", payload: { id: "n9", title: "新节点", body: "" } },
    );
    expect(assessUndo(plain, work({ nodes: [node({ "f-dir": "o-up" })] })).outcome).toBe("modified");
    expect(assessUndo(plain, work({ nodes: [node({})] })).outcome).toBe("revertible");
  });

  it("新建关系带值：最初那一份还是提议里那几格才删；改过、在某一刻另写过都撤不回", () => {
    const adopted = item(
      { kind: "relationAdd", relationId: "rel9", aId: "k1", bId: "k2", type: "人物关系", value: "", directed: false, description: "" },
      { kind: "relation.add", payload: { id: "rel9", values: { "f-trust": "o-lo" } } },
    );
    const card = (fieldValues: Relation["fieldValues"]) => relation("rel9", { type: "人物关系", value: "", fieldValues });
    expect(assessUndo(adopted, work({ relations: [card({ "f-trust": { "": "o-lo" } })] }))).toEqual({
      outcome: "revertible",
      apply: { to: "relationRemove", id: "rel9" },
    });
    expect(assessUndo(adopted, work({ relations: [card({ "f-trust": { "": "o-hi" } })] })).outcome).toBe("modified");
    expect(assessUndo(adopted, work({ relations: [card({ "f-trust": { "": "o-lo", t1: "o-hi" } })] })).outcome).toBe("modified");
  });
});

describe("故事线新增 / 删除带作用描述和节点模板（C2 B 步）· 撤回", () => {
  it("故事线新增：线上的描述、模板还是提议里那一份才删；改过（或老提议的线后来设了模板）就撤不回", () => {
    const added = item(
      { kind: "storyLineAdd", lineId: "l9", afterId: "l1", title: "南市", color: "#d9822b" },
      { kind: "story_line.add", payload: { id: "l9", title: "南市", color: "#d9822b", description: "火案那一条", fields: [STAGE] } },
    );
    const now = (extra: Partial<StoryLine>) =>
      work({ lines: [lineRow("l1", 0), lineRow("l9", 1, { title: "南市", color: "#d9822b", ...extra })] });
    expect(assessUndo(added, now({ description: "火案那一条", fields: [STAGE] }))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineRemove", id: "l9" },
    });
    expect(assessUndo(added, now({ description: "作者改过", fields: [STAGE] })).outcome).toBe("modified");
    expect(assessUndo(added, now({ description: "火案那一条", fields: [] })).outcome).toBe("modified");
    const old = item({ kind: "storyLineAdd", lineId: "l9", afterId: "l1", title: "南市", color: "#d9822b" }, { kind: "story_line.add", payload: { id: "l9" } });
    expect(assessUndo(old, now({ fields: [STAGE] })).outcome).toBe("modified");
    expect(assessUndo(old, now({})).outcome).toBe("revertible");
  });

  it("故事线删除（新形状）：照原样建回来，连作用描述、节点模板；老形状照旧认、照旧能撤；只有一格的读不回来", () => {
    const removed = item({
      kind: "storyLineRemove",
      lineId: "l2",
      title: "北衙",
      color: "#aa3344",
      position: 1,
      description: "旧案那一条",
      fields: [STAGE],
    });
    expect(assessUndo(removed, work({ lines: [lineRow("l1", 0)] }))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineRestore", id: "l2", position: 1, title: "北衙", color: "#aa3344", description: "旧案那一条", fields: [STAGE] },
    });
    const legacy = { kind: "storyLineRemove", lineId: "l2", title: "北衙", color: "#aa3344", position: 1 };
    expect(parseApplication(legacy)).toEqual(legacy);
    expect(parseApplication({ ...legacy, description: "只有这一格" })).toBeNull();
    expect(parseApplication({ ...legacy, description: "", fields: "情绪折线" })).toBeNull();
    expect(Object.keys(legacy).sort()).toEqual([...(applicationContract.kinds["storyLineRemove"].legacyFields ?? [])].sort());
  });
});

describe("改故事线的设置（story_line.settings，C2 B 步）· 采纳记录与撤回", () => {
  /** 新模板：「阶段」去掉「兑现」那个选项，「备注」删掉，新加任意值「心情」。 */
  const STAGE_BURY_ONLY: FieldDef = { ...STAGE, options: STAGE.options.filter((option) => option.id === "o-bury") };
  const MOOD: FieldDef = { id: "f-mood", name: "心情", type: "text", options: [] };
  const OLD = [STAGE, NOTE];
  const NEW = [STAGE_BURY_ONLY, MOOD];
  const APPLY: ChangeApply = { to: "storyLineSettings", id: "l1", fields: NEW };
  /** 采纳之前：n1 阶段「兑现」、备注「x」；n2 阶段「埋」（不受影响）；n3 挪到了 l2 上、还留着 l1 的备注「y」（值按字段 id 存，一起清）。 */
  const BEFORE_NODES = [
    plan("n1", null, 0, { fieldValues: { "f-stage": "o-pay", "f-note": "x" } }),
    plan("n2", null, 1, { fieldValues: { "f-stage": "o-bury" } }),
    plan("n3", null, 0, { lineId: "l2", fieldValues: { "f-note": "y", "f-other": "z" } }),
  ];
  const AFTER_NODES = [
    plan("n1", null, 0, { fieldValues: {} }),
    plan("n2", null, 1, { fieldValues: { "f-stage": "o-bury" } }),
    plan("n3", null, 0, { lineId: "l2", fieldValues: { "f-other": "z" } }),
  ];
  const book = (fields: FieldDef[], nodes: PlanNode[], extra: Partial<StoryLine> = {}) =>
    work({ lines: [lineRow("l1", 0, { fields, ...extra }), lineRow("l2", 1)], nodes });
  const adoptedOne = (): ChangeItemView => adopt(APPLY, book(OLD, BEFORE_NODES), book(NEW, AFTER_NODES));

  it("换模板的记录：before 是按下采纳那一刻的模板，after 原样是 payload，droppedValues 记被清掉 / 被改掉的那几格原来的值（全书节点都算）", () => {
    const one = adoptedOne();
    expect(one.application).toEqual({
      kind: "storyLineSettings",
      lineId: "l1",
      before: { fields: OLD },
      after: { fields: NEW },
      droppedValues: { n1: { "f-stage": "o-pay", "f-note": "x" }, n3: { "f-note": "y" } },
    });
    expect(Object.keys(one.application as object).sort()).toEqual([...applicationContract.kinds["storyLineSettings"].fields].sort());
    expect(parseApplication(one.application)).toEqual(one.application);
  });

  it("改描述的记录：只有描述那一格，droppedValues 是 {}", () => {
    const one = adopt(
      { to: "storyLineSettings", id: "l1", description: "新的作用" },
      book(OLD, BEFORE_NODES, { description: "旧的作用" }),
      book(OLD, BEFORE_NODES, { description: "新的作用" }),
    );
    expect(one.application).toEqual({
      kind: "storyLineSettings",
      lineId: "l1",
      before: { description: "旧的作用" },
      after: { description: "新的作用" },
      droppedValues: {},
    });
  });

  it("nodeValuesDropped：多选去掉一项也算那一格变了，记原来那一整格；没变的格不记", () => {
    const tagsLess = { ...TAGS, options: TAGS.options.filter((option) => option.id === "o-a") };
    expect(
      nodeValuesDropped([{ id: "n1", fieldValues: { "f-tags": ["o-a", "o-b"], "f-dir": "o-up" } }], [TAGS, DIR], [tagsLess, DIR]),
    ).toEqual({ n1: { "f-tags": ["o-a", "o-b"] } });
    expect(nodeValuesDropped([{ id: "n1", fieldValues: { "f-dir": "o-up" } }], [DIR], [DIR])).toEqual({});
  });

  it("后端存不下的那几种，这一端也读不回来", () => {
    const recorded = adoptedOne().application as Record<string, unknown>;
    expect(parseApplication({ ...recorded, before: { description: "" } })).toBeNull();
    expect(parseApplication({ ...recorded, before: {}, after: {} })).toBeNull();
    expect(parseApplication({ ...recorded, after: { fields: "情绪折线" } })).toBeNull();
    expect(parseApplication({ ...recorded, droppedValues: { n1: {} } })).toBeNull();
    // 只改描述却清掉了值：不可能的记录。
    expect(
      parseApplication({ ...recorded, before: { description: "" }, after: { description: "x" }, droppedValues: { n1: { "f-note": "x" } } }),
    ).toBeNull();
  });

  it("撤回模板：模板还是 after → 写回 before，再把清掉的那几格写回去（节点还在、还在这条线上、那一格还是采纳留下的样子）", () => {
    expect(assessUndo(adoptedOne(), book(NEW, AFTER_NODES))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineSettingsRestore", id: "l1", fields: OLD, restore: { n1: { "f-stage": "o-pay", "f-note": "x" } } },
    });
    // 作者后来自己给 n1 的阶段选了「埋」：那一格是作者的值，不碰；备注那一格照旧写回去。
    const refilled = [plan("n1", null, 0, { fieldValues: { "f-stage": "o-bury" } }), ...AFTER_NODES.slice(1)];
    // `toEqual` 不是 `toMatchObject`：多写回一格（把作者选的「埋」盖成「兑现」）也得红。
    expect(assessUndo(adoptedOne(), book(NEW, refilled))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineSettingsRestore", id: "l1", fields: OLD, restore: { n1: { "f-note": "x" } } },
    });
    // n1 删了：没有可写回的。
    expect(assessUndo(adoptedOne(), book(NEW, AFTER_NODES.slice(1)))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineSettingsRestore", id: "l1", fields: OLD, restore: {} },
    });
  });

  it("撤回模板撤不回：模板采纳之后又改过；撤回会去掉的那一格（after 新加的字段）现在有值——不悄悄丢值，说清哪几格", () => {
    expect(assessUndo(adoptedOne(), book([STAGE_BURY_ONLY], AFTER_NODES))).toEqual({
      outcome: "modified",
      why: LINE_SETTINGS_TOUCHED(["节点模板"]),
    });
    const filled = [plan("n1", null, 0, { fieldValues: { "f-mood": "紧张" } }), ...AFTER_NODES.slice(1)];
    expect(assessUndo(adoptedOne(), book(NEW, filled))).toEqual({
      outcome: "modified",
      why: LINE_TEMPLATE_UNDO_DROPS(["心情"]),
    });
    expect(assessUndo(adoptedOne(), work({ lines: [lineRow("l2", 0)] }))).toEqual({ outcome: "modified" });
  });

  it("撤回描述：还是 after → 写回 before；改过 → 撤不回、说是作用描述", () => {
    const one = item({
      kind: "storyLineSettings",
      lineId: "l1",
      before: { description: "旧的作用" },
      after: { description: "新的作用" },
      droppedValues: {},
    });
    expect(assessUndo(one, book(OLD, [], { description: "新的作用" }))).toEqual({
      outcome: "revertible",
      apply: { to: "storyLineSettingsRestore", id: "l1", description: "旧的作用", restore: {} },
    });
    expect(assessUndo(one, book(OLD, [], { description: "作者又改了" }))).toEqual({
      outcome: "modified",
      why: LINE_SETTINGS_TOUCHED(["作用描述"]),
    });
  });
});
