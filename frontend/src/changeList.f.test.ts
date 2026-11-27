import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf,
  assess,
  assessUndo,
  cardTitle,
  parseApplication,
  RULE_DISABLED_NOTE,
  settledShow,
  WORK_WAS_UNNAMED,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type ChangeVerdict,
  type UndoWork,
  type WorkText,
} from "./changeList";
import type { WritingRule } from "./types";
import applicationsRaw from "../../contracts/change-applications.json?raw";
import { backendRecordOf, legacyDeleteRecordOf } from "./test-fixtures/backendRecord";

/*
  F 单（作者 10-15「建议做的全做」）：写作守则改字 / 停用启用 / 删，改书名——判定、卡面（守则写正文头几个字、书名「旧 → 新」，不印编号）、
  采纳记录（键集合照合同）、撤回（删的守则六格原样放回）。后端那一半在 `backend/tests/` 里。
*/

const applicationContract = JSON.parse(applicationsRaw) as {
  kinds: Record<string, { fields: string[]; legacyFields?: string[]; proposalKind: string | null }>;
};

const rule = (id: string, text: string, extra: Partial<WritingRule> = {}): WritingRule => ({
  id,
  text,
  enabled: true,
  createdAt: `2026-10-01T00:00:0${id.slice(-1)}Z`,
  updatedAt: `2026-10-02T00:00:0${id.slice(-1)}Z`,
  sourceChangeItemId: null,
  scope: [],
  ...extra,
});

const RULES: readonly WritingRule[] = [
  rule("r1", "对话多一点，别大段描写心理。"),
  rule("r2", "第三人称，紧贴沈砚。", { enabled: false, sourceChangeItemId: "ci9" }),
];
const TITLE = "青绫记";

/** `workTitle` 给 `null` = 接线层没给书名（不是 `undefined`：那会落回默认值）。 */
function work(rules: readonly WritingRule[] = RULES, workTitle: string | null = TITLE): WorkText {
  return {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: (id) => {
      const one = rules.find((x) => x.id === id);
      return one === undefined ? undefined : { id: one.id, text: one.text, enabled: one.enabled, scope: one.scope };
    },
    ...(workTitle === null ? {} : { workTitle }),
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

/** `title` 给 `null` = 接线层没给书名，同 `work`。 */
function undoWork(rules: readonly WritingRule[] = RULES, title: string | null = TITLE): UndoWork {
  return {
    chapterTexts: {},
    chapters: [],
    timeNodes: [],
    lines: [],
    nodes: [],
    concepts: [],
    relations: [],
    volumes: [],
    materials: [],
    writingRules: rules,
    ...(title === null ? {} : { title }),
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

/** 后端记下的那几种形状（`backend/agent_tools.py`，同 F 单设计）。 */
const ITEMS = {
  editText: (was = "对话多一点，别大段描写心理。") =>
    item(
      "writing.rule.edit",
      { ruleId: "r1" },
      { ruleId: "r1", before: { text: was }, after: { text: "对话多一点，心理一句带过。" } },
      { exists: true, text: was, enabled: true },
    ),
  enable: (was = false) =>
    item("writing.rule.edit", { ruleId: "r2" }, { ruleId: "r2", before: { enabled: was }, after: { enabled: true } }, { exists: true, text: "第三人称，紧贴沈砚。", enabled: was }),
  remove: (id = "r2") =>
    item(
      "writing.rule.remove",
      { ruleId: id },
      { ruleId: id },
      {
        exists: true,
        text: "第三人称，紧贴沈砚。",
        enabled: false,
        createdAt: "2026-10-01T00:00:02Z",
        updatedAt: "2026-10-02T00:00:02Z",
        sourceChangeItemId: "ci9",
      },
    ),
  title: (was = TITLE) => item("work.title", {}, { title: "青绫夜巡" }, { exists: true, title: was }),
};

function shown(verdict: ChangeVerdict): { before: Record<string, string | null>; after: Record<string, string | null> } {
  if (verdict.outcome === "unrecognised" || verdict.outcome === "ambiguous") throw new Error(verdict.outcome);
  const detail = verdict.detail;
  if (detail.of !== "structural") throw new Error(detail.of);
  const flat = (fields: typeof detail.after) => Object.fromEntries(Object.entries(fields).map(([key, view]) => [key, view.value]));
  return { before: "before" in detail && detail.before !== undefined ? flat(detail.before) : {}, after: flat(detail.after) };
}

describe("F 单 · 判定与卡面", () => {
  it("改守则正文：卡上「守则 旧 → 新」，抬头是守则头几个字；作者后来改过 → 已经变过；只是多了空白、换了行不算改", () => {
    const verdict = assess(ITEMS.editText(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { text: "对话多一点，别大段描写心理。" }, after: { text: "对话多一点，心理一句带过。" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "writingRuleEdit", ruleId: "r1", patch: { text: "对话多一点，心理一句带过。" } });
    expect(cardTitle(ITEMS.editText(), work())).toBe("写作守则修改：对话多一点，别大段描写心理。");
    expect(assess(ITEMS.editText("对话少一点。"), work()).outcome).toBe("drifted");
    // 折空白后比（`foldSpaces`：连着的空白折成一个、首尾去掉）：末尾多一个换行不算作者改过。
    expect(assess(ITEMS.editText("对话多一点，别大段描写心理。\n"), work()).outcome).toBe("ready");
  });

  it("停用 / 启用：「启用 否 → 是」；作者后来自己开了 → 已经变过；守则不在了 → 找不到", () => {
    const verdict = assess(ITEMS.enable(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { enabled: "否" }, after: { enabled: "是" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "writingRuleEdit", ruleId: "r2", patch: { enabled: true } });
    expect(assess(ITEMS.enable(), work(RULES.map((one) => ({ ...one, enabled: true })))).outcome).toBe("drifted");
    expect(assess(ITEMS.enable(), work(RULES.filter((one) => one.id !== "r2"))).outcome).toBe("missing");
  });

  it("删守则：卡上「守则 〈整条正文〉 → 删除」，停用着的另说一声；抬头取提议那一刻的；不在了 → 找不到", () => {
    const verdict = assess(ITEMS.remove(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { ruleId: `第三人称，紧贴沈砚。${RULE_DISABLED_NOTE}` }, after: { ruleId: "删除" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "writingRuleRemove", ruleId: "r2" });
    expect(assess(ITEMS.remove(), work(RULES.filter((one) => one.id !== "r2"))).outcome).toBe("missing");
    expect(cardTitle(ITEMS.remove(), work([]))).toBe("写作守则删除：第三人称，紧贴沈砚。");
  });

  it("改书名：卡上「书名 旧 → 新」，抬头「旧 → 新」；作者后来改过书名 → 已经变过；接线层没给书名 → 找不到", () => {
    const verdict = assess(ITEMS.title(), work());
    expect(verdict.outcome).toBe("ready");
    expect(shown(verdict)).toEqual({ before: { title: "青绫记" }, after: { title: "青绫夜巡" } });
    expect(verdict.outcome === "ready" && verdict.apply).toEqual({ to: "workTitle", title: "青绫夜巡" });
    expect(cardTitle(ITEMS.title(), work())).toBe("书名修改：青绫记 → 青绫夜巡");
    expect(assess(ITEMS.title("别的名字"), work()).outcome).toBe("drifted");
    expect(assess(ITEMS.title(), work(RULES, null)).outcome).toBe("missing");
  });

  it("读不懂的形状：守则一格以外的键、空正文、启用不是布尔、空书名", () => {
    const bad = [
      item("writing.rule.edit", { ruleId: "r1" }, { ruleId: "r1", before: {}, after: { color: "#fff" } }, { exists: true, text: "x", enabled: true }),
      item("writing.rule.edit", { ruleId: "r1" }, { ruleId: "r1", before: {}, after: { text: "  " } }, { exists: true, text: "x", enabled: true }),
      item("writing.rule.edit", { ruleId: "r1" }, { ruleId: "r1", before: {}, after: { enabled: "是" } }, { exists: true, text: "x", enabled: true }),
      item("writing.rule.edit", { ruleId: "r1" }, { ruleId: "r1", before: {}, after: { text: "甲", enabled: true } }, { exists: true, text: "x", enabled: true }),
      item("writing.rule.remove", { ruleId: "" }, { ruleId: "" }, {}),
      item("work.title", {}, { title: " " }, { exists: true, title: TITLE }),
    ];
    for (const one of bad) expect([one.kind, assess(one, work()).outcome]).toEqual([one.kind, "unrecognised"]);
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

describe("F 单 · 采纳记录", () => {
  const cases: [string, ChangeApply][] = [
    ["writingRuleEdit", { to: "writingRuleEdit", ruleId: "r1", patch: { text: "对话多一点，心理一句带过。" } }],
    ["writingRuleRemove", { to: "writingRuleRemove", ruleId: "r2" }],
    ["workTitle", { to: "workTitle", title: "青绫夜巡" }],
  ];

  it.each(cases)("%s：键集合恰好是合同那一张、读得回来", (kind, apply) => {
    const one = recordOf(apply);
    expect(Object.keys(one).sort()).toEqual([...applicationContract.kinds[kind].fields].sort());
    expect(parseApplication(JSON.parse(JSON.stringify(one)))).toEqual(one);
  });

  it("记下的那几格：删守则记它删之前的六格；改一格的「前」是按下采纳那一刻的；改书名记前后两个书名", () => {
    expect(recordOf({ to: "writingRuleRemove", ruleId: "r2" })).toEqual({
      kind: "writingRuleRemove",
      ruleId: "r2",
      text: "第三人称，紧贴沈砚。",
      enabled: false,
      createdAt: "2026-10-01T00:00:02Z",
      updatedAt: "2026-10-02T00:00:02Z",
      sourceChangeItemId: "ci9",
      // 适用范围（作者 10-21 使用意见第 8 条）：撤回连它建回来。
      scope: [],
    });
    expect(recordOf({ to: "writingRuleEdit", ruleId: "r2", patch: { enabled: true } })).toEqual({
      kind: "writingRuleEdit",
      ruleId: "r2",
      before: { enabled: false },
      after: { enabled: true },
      // 撤回连它写回（`PATCH` 不给就刷成撤回那一刻）。
      updatedAt: "2026-10-02T00:00:02Z",
    });
    expect(recordOf({ to: "workTitle", title: "青绫夜巡" })).toEqual({ kind: "workTitle", before: "青绫记", after: "青绫夜巡" });
    // 接线层没给书名：记不下（不编一个空书名当「前」）。
    expect(applicationOf({ to: "workTitle", title: "青绫夜巡" }, undoWork(RULES, null), undoWork(), RECEIPT)).toBeNull();
  });

  it("读不懂的形状读成 `null`（撤回那一格说「已经修改，无法撤回」，不猜）", () => {
    expect(parseApplication({ kind: "writingRuleEdit", ruleId: "r1", before: { text: "甲" }, after: { enabled: true }, updatedAt: "a" })).toBeNull();
    expect(parseApplication({ kind: "writingRuleEdit", ruleId: "r1", before: { text: "甲" }, after: { text: "乙" } })).toBeNull();
    expect(parseApplication({ kind: "writingRuleRemove", ruleId: "r1", text: "甲", enabled: "是", createdAt: "a", updatedAt: "b", sourceChangeItemId: null })).toBeNull();
    expect(parseApplication({ kind: "workTitle", before: "甲", after: "  " })).toBeNull();
  });

  it("已采纳的卡照记录画：删守则「〈正文〉（停用中） → 删除」，改书名「青绫记 → 青绫夜巡」", () => {
    const removed = settledShow(adopted("writing.rule.remove", recordOf({ to: "writingRuleRemove", ruleId: "r2" })), work([]));
    expect(removed?.of === "detail" && removed.detail.of === "structural" && removed.detail.before?.ruleId.value).toBe(
      `第三人称，紧贴沈砚。${RULE_DISABLED_NOTE}`,
    );
    const titled = settledShow(adopted("work.title", recordOf({ to: "workTitle", title: "青绫夜巡" })), work());
    expect(titled?.of === "detail" && titled.detail.of === "structural" && titled.detail.after.title.value).toBe("青绫夜巡");
  });
});

describe("F 单 · 撤回", () => {
  const undo = (kind: string, apply: ChangeApply, now: UndoWork, before: UndoWork = undoWork(), after: UndoWork = now) =>
    assessUndo(adopted(kind, recordOf(apply, before, after)), now);

  it("撤回删守则：照记录六格原样建回来（同 id、正文、启用、两个时刻、来源）；那个 id 又有了就撤不回", () => {
    const now = undoWork(RULES.filter((one) => one.id !== "r2"));
    expect(undo("writing.rule.remove", { to: "writingRuleRemove", ruleId: "r2" }, now)).toEqual({
      outcome: "revertible",
      apply: {
        to: "writingRuleRestore",
        ruleId: "r2",
        text: "第三人称，紧贴沈砚。",
        enabled: false,
        createdAt: "2026-10-01T00:00:02Z",
        updatedAt: "2026-10-02T00:00:02Z",
        sourceChangeItemId: "ci9",
        scope: [],
      },
    });
    expect(undo("writing.rule.remove", { to: "writingRuleRemove", ruleId: "r2" }, undoWork(), undoWork(), now).outcome).toBe("modified");
  });

  it("撤回改守则一格：那一格还是写进去的那一份才撤（正文折空白后比），写回原来的；停用启用同样只动那一条", () => {
    const apply: ChangeApply = { to: "writingRuleEdit", ruleId: "r1", patch: { text: "对话多一点，心理一句带过。" } };
    const after = undoWork(RULES.map((one) => (one.id === "r1" ? { ...one, text: "对话多一点，心理一句带过。" } : one)));
    expect(undo("writing.rule.edit", apply, after)).toEqual({
      outcome: "revertible",
      apply: { to: "writingRuleEdit", ruleId: "r1", patch: { text: "对话多一点，别大段描写心理。" }, updatedAt: "2026-10-02T00:00:01Z" },
    });
    const rebroken = undoWork(RULES.map((one) => (one.id === "r1" ? { ...one, text: "对话多一点，心理一句带过。\n" } : one)));
    expect(undo("writing.rule.edit", apply, rebroken, undoWork(), after).outcome).toBe("revertible");
    expect(undo("writing.rule.edit", apply, undoWork(), undoWork(), after).outcome).toBe("modified");

    const enable: ChangeApply = { to: "writingRuleEdit", ruleId: "r2", patch: { enabled: true } };
    const enabled = undoWork(RULES.map((one) => (one.id === "r2" ? { ...one, enabled: true } : one)));
    expect(undo("writing.rule.edit", enable, enabled)).toEqual({
      outcome: "revertible",
      apply: { to: "writingRuleEdit", ruleId: "r2", patch: { enabled: false }, updatedAt: "2026-10-02T00:00:02Z" },
    });
    expect(undo("writing.rule.edit", enable, undoWork(), undoWork(), enabled).outcome).toBe("modified");
  });

  it("撤回改书名：书名还是写进去的那一个才撤，写回原来的；采纳之前书还没起名 → 说出来，不假装撤成", () => {
    const apply: ChangeApply = { to: "workTitle", title: "青绫夜巡" };
    expect(undo("work.title", apply, undoWork(RULES, "青绫夜巡"))).toEqual({ outcome: "revertible", apply: { to: "workTitle", title: "青绫记" } });
    expect(undo("work.title", apply, undoWork(RULES, "作者又改了"), undoWork(), undoWork(RULES, "青绫夜巡")).outcome).toBe("modified");
    expect(undo("work.title", apply, undoWork(RULES, "青绫夜巡"), undoWork(RULES, ""))).toEqual({ outcome: "modified", why: WORK_WAS_UNNAMED });
  });
});

/*
  写作守则的适用范围（作者 10-21 使用意见第 8 条）：新增带范围、改范围（`set_scope`）、删的那一条连范围记下，撤回照样建回来；适用范围那一格
  在卡上写「正文、大纲」，空是「全部」。之前采纳的老记录没有 `scope`（合同 `legacyFields`），照认、照撤，建回来是全部。
*/
describe("写作守则的适用范围", () => {
  const SCOPED: readonly WritingRule[] = [rule("r1", "对话多一点，别大段描写心理。", { scope: ["text"] }), RULES[1]];
  const addItem = (payload: Record<string, unknown>) =>
    item("writing.rule.add", { ruleId: "r9", text: "设定卡只写事实。" }, { ruleId: "r9", text: "设定卡只写事实。", ...payload }, { exists: false, ruleId: "r9" });
  const setScope = (was: string[]) =>
    item("writing.rule.edit", { ruleId: "r1" }, { ruleId: "r1", before: { scope: was }, after: { scope: ["text", "outline"] } }, {
      exists: true, text: "对话多一点，别大段描写心理。", enabled: true, scope: was,
    });

  it("新增带范围：照提议的范围建，卡上多一行「适用范围」；不带是全部、卡上和从前一样；范围不是库里那种样子 → 读不懂", () => {
    const scoped = assess(addItem({ scope: ["setting"] }), work());
    expect(scoped.outcome === "ready" && scoped.apply).toEqual({ to: "writingRuleAdd", ruleId: "r9", text: "设定卡只写事实。", scope: ["setting"], sourceItemId: "i1" });
    expect(shown(scoped).after).toEqual({ text: "设定卡只写事实。", scope: "设定" });
    const everywhere = assess(addItem({}), work());
    expect(everywhere.outcome === "ready" && everywhere.apply).toEqual({ to: "writingRuleAdd", ruleId: "r9", text: "设定卡只写事实。", scope: [], sourceItemId: "i1" });
    expect(shown(everywhere).after).toEqual({ text: "设定卡只写事实。" });
    for (const bad of [{ scope: ["setting", "text"] }, { scope: ["正文"] }, { scope: "setting" }]) {
      expect(assess(addItem(bad), work()).outcome).toBe("unrecognised");
    }
  });

  it("改范围：卡上「适用范围 正文 → 正文、大纲」；作者后来自己改过范围 → 已经变过", () => {
    const ready = assess(setScope(["text"]), work(SCOPED));
    expect(ready.outcome).toBe("ready");
    expect(ready.outcome === "ready" && ready.apply).toEqual({ to: "writingRuleEdit", ruleId: "r1", patch: { scope: ["text", "outline"] } });
    expect(shown(ready)).toEqual({ before: { scope: "正文" }, after: { scope: "正文、大纲" } });
    const moved = assess(setScope(["setting"]), work(SCOPED));
    expect(moved.outcome).toBe("drifted");
  });

  it("采纳记录：新增由后端拼（前端不再拼、键集合照合同、读得回来）；改范围记前后整份；删的那一条记范围", () => {
    expect(
      applicationOf(
        { to: "writingRuleAdd", ruleId: "r9", text: "设定卡只写事实。", scope: ["setting"], sourceItemId: "i1" },
        undoWork(),
        undoWork([...RULES, rule("r9", "设定卡只写事实。", { scope: ["setting"] })]),
        RECEIPT,
      ),
    ).toBeNull();
    const added: Application = { kind: "writingRuleAdd", ruleId: "r9", text: "设定卡只写事实。", scope: ["setting"] };
    expect(Object.keys(added).sort()).toEqual([...applicationContract.kinds.writingRuleAdd.fields].sort());
    const edited = recordOf({ to: "writingRuleEdit", ruleId: "r1", patch: { scope: ["text", "outline"] } }, undoWork(SCOPED));
    expect(edited).toMatchObject({ before: { scope: ["text"] }, after: { scope: ["text", "outline"] } });
    const removed = recordOf({ to: "writingRuleRemove", ruleId: "r1" }, undoWork(SCOPED));
    expect(removed).toMatchObject({ kind: "writingRuleRemove", ruleId: "r1", scope: ["text"] });
    for (const one of [added, edited, removed]) expect(parseApplication(JSON.parse(JSON.stringify(one)))).toEqual(one);
  });

  it("撤回：改范围那一格还是写进去的那一份才撤；删的那一条连范围建回来；老记录（没有 scope）照认、建回来是全部", () => {
    const now = undoWork([rule("r1", "对话多一点，别大段描写心理。", { scope: ["text", "outline"] }), RULES[1]]);
    const edit: ChangeApply = { to: "writingRuleEdit", ruleId: "r1", patch: { scope: ["text", "outline"] } };
    expect(assessUndo(adopted("writing.rule.edit", recordOf(edit, undoWork(SCOPED), now)), now)).toEqual({
      outcome: "revertible",
      apply: { to: "writingRuleEdit", ruleId: "r1", patch: { scope: ["text"] }, updatedAt: "2026-10-02T00:00:01Z" },
    });
    expect(assessUndo(adopted("writing.rule.edit", recordOf(edit, undoWork(SCOPED), now)), undoWork(SCOPED)).outcome).toBe("modified");

    const gone = undoWork([RULES[1]]);
    const removed = assessUndo(adopted("writing.rule.remove", recordOf({ to: "writingRuleRemove", ruleId: "r1" }, undoWork(SCOPED), gone)), gone);
    expect(removed.outcome === "revertible" && removed.apply).toMatchObject({ to: "writingRuleRestore", ruleId: "r1", scope: ["text"] });

    // 第 14 版之前采纳的老记录：没有 `scope`。
    const legacy = {
      kind: "writingRuleRemove", ruleId: "r1", text: "对话多一点，别大段描写心理。", enabled: true,
      createdAt: "2026-10-01T00:00:01Z", updatedAt: "2026-10-02T00:00:01Z", sourceChangeItemId: null,
    };
    expect(Object.keys(legacy).sort()).toEqual([...(applicationContract.kinds.writingRuleRemove.legacyFields ?? [])].sort());
    const parsed = parseApplication(legacy);
    expect(parsed).toEqual(legacy);
    const restored = assessUndo(adopted("writing.rule.remove", parsed as Application), gone);
    expect(restored.outcome === "revertible" && restored.apply).toMatchObject({ to: "writingRuleRestore", ruleId: "r1", scope: [] });
    expect(parseApplication({ kind: "writingRuleAdd", ruleId: "r9", text: "老的一条" })).not.toBeNull();
    expect(parseApplication({ kind: "writingRuleAdd", ruleId: "r9", text: "坏的", scope: ["setting", "text"] })).toBeNull();
  });
});
