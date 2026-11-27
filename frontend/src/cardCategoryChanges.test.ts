import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { liveCategoryAddOf, liveCategoryChanges } from "./cardCategoryLive";
import {
  addCategoryItem,
  categories,
  categoryUndoWork,
  categoryWork,
  concepts,
  descriptionCategoryItem,
  fieldsCategoryItem,
  GRADE,
  moveCategoryItem,
  NEW_CATEGORY_ID,
  PERSON_TEMPLATE,
  REALM,
  REALM_LIAN_ONLY,
  removeCategoryItem,
  renameCategoryItem,
  SIDE,
  TAGS,
  TAGS_A_ONLY,
  templateCategoryItem,
} from "./cardCategoryChanges.testkit";
import {
  applicationOf,
  assess,
  assessUndo,
  CATEGORY_ADD_HAS_CARDS,
  CATEGORY_FIELDS_UNDO_DROPS,
  CATEGORY_HAS_CARDS,
  CATEGORY_NAME_TAKEN,
  CATEGORY_UNDO_NAME_TAKEN,
  cardTitle,
  cardValuesDropped,
  FAMILY_WORD,
  kindBadges,
  LINE_SETTINGS_TOUCHED,
  ORDER_MEMBERS_CHANGED,
  parseApplication,
  settledShow,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type ChangeVerdict,
  type UndoWork,
} from "./changeList";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "./liveTarget";
import type { CardCategory } from "./types";
// 采纳记录的键集合（后端 `APPLICATION_FIELDS` 同一份）、提议 payload 的形状：这一端一个名字都不抄。
import applicationsRaw from "../../contracts/change-applications.json?raw";
import payloadsRaw from "../../contracts/proposal-payloads.json?raw";
import { backendRecordOf, legacyDeleteRecordOf } from "./test-fixtures/backendRecord";

/**
 * 设定卡的分类那五类提议（`card_category.*`，D，作者 10-14）：判定、采纳记录、撤回、已处理卡、live 落点。纯函数，夹具在
 * `cardCategoryChanges.testkit.ts`。
 */

const applications = JSON.parse(applicationsRaw) as {
  kinds: Record<string, { fields: string[]; proposalKind: string | null }>;
};
const payloads = JSON.parse(payloadsRaw) as {
  kinds: Record<string, { always: string[]; nullable: string[]; omittable: string[] }>;
};

const NO_RECEIPT: ApplyReceipt = { createdId: null };

function ready(verdict: ChangeVerdict) {
  if (verdict.outcome !== "ready") throw new Error(`本该 ready，却是 ${verdict.outcome}`);
  return verdict;
}

function structural(verdict: ChangeVerdict) {
  if (verdict.outcome !== "ready" && verdict.outcome !== "drifted") throw new Error(`没有前后：${verdict.outcome}`);
  if (verdict.detail.of !== "structural") throw new Error(`不是字段行：${verdict.detail.of}`);
  return verdict.detail;
}

const withCategories = (change: (list: CardCategory[]) => CardCategory[]) => change(categories());

describe("设定卡分类 · 合同里的五类", () => {
  it("提议 payload、采纳记录各有这五类，采纳记录对得回提议的 kind", () => {
    for (const kind of ["card_category.add", "card_category.rename", "card_category.move", "card_category.remove", "card_category.settings"]) {
      expect(payloads.kinds[kind], kind).toBeDefined();
    }
    const back = Object.fromEntries(
      Object.entries(applications.kinds)
        .filter(([name]) => name.startsWith("cardCategory"))
        .map(([name, one]) => [name, one.proposalKind]),
    );
    expect(back).toEqual({
      cardCategoryAdd: "card_category.add",
      cardCategoryRename: "card_category.rename",
      cardCategoryMove: "card_category.move",
      cardCategoryRemove: "card_category.remove",
      cardCategorySettings: "card_category.settings",
    });
  });

  it("卡的抬头「类名：标题名」、两个 badge（提议类型「分类」）", () => {
    const work = categoryWork();
    expect(cardTitle(addCategoryItem(), work)).toBe("分类新增：法器");
    expect(cardTitle(renameCategoryItem(), work)).toBe("分类修改：人物 → 角色");
    expect(cardTitle(moveCategoryItem(), work)).toBe("分类移动：势力");
    expect(cardTitle(removeCategoryItem(), work)).toBe("分类删除：地点");
    expect(cardTitle(templateCategoryItem(), work)).toBe("分类设置修改：人物");
    for (const kind of ["card_category.add", "card_category.rename", "card_category.move", "card_category.remove", "card_category.settings"]) {
      expect(kindBadges(kind)?.family).toBe("category");
    }
    expect(kindBadges("card_category.move")?.act).toBe("move");
    expect(FAMILY_WORD.category).toBe("分类");
  });

  it("分类已经不在、名字查不到：抬头不印编号，说「书里没有的一个分类」；删除、改设置退回提议那一刻的名字", () => {
    const gone = categoryWork({ categories: [] });
    const ulid = "01M4XG9MBKXHPRZTNFA4900001";
    expect(cardTitle(moveCategoryItem({ target: { id: ulid, card_kind: "concept" } }), gone)).toBe("分类移动：书里没有的一个分类");
    expect(cardTitle(removeCategoryItem(), gone)).toBe("分类删除：地点");
    expect(cardTitle(templateCategoryItem(), gone)).toBe("分类设置修改：人物");
  });
});

describe("设定卡分类 · 新建（card_category.add）", () => {
  it("卡上：分类名、种类、排到哪儿，描述 / 正文模板 / 字段各一行，「前」那一侧空着；采纳交出的是 cardCategoryAdd，五格原样", () => {
    const verdict = ready(assess(addCategoryItem(), categoryWork()));
    expect(verdict.detail).toEqual({
      of: "structural",
      before: {},
      after: {
        name: { label: "分类名", value: "法器" },
        cardKind: { label: "种类", value: "概念分类" },
        afterId: { label: "排到", value: "人物 后面" },
        description: { label: "描述", value: "能拿在手里用的东西。" },
        template: { label: "正文模板", value: "来历：\n用法：" },
        fields: { label: "字段", value: "品阶（单选：下品、上品）" },
      },
    });
    expect(verdict.apply).toEqual({
      to: "cardCategoryAdd",
      id: NEW_CATEGORY_ID,
      cardKind: "concept",
      afterId: "cat-person",
      name: "法器",
      description: "能拿在手里用的东西。",
      template: "来历：\n用法：",
      fields: [GRADE],
    });
  });

  it("空的描述、模板、字段不摆那一行；排在最前写「最前面」", () => {
    const bare = addCategoryItem({
      target: { card_kind: "relation", after_id: null },
      payload: { id: NEW_CATEGORY_ID, name: "师徒", description: "", template: "", fields: [] },
    });
    expect(structural(assess(bare, categoryWork())).after).toEqual({
      name: { label: "分类名", value: "师徒" },
      cardKind: { label: "种类", value: "关系分类" },
      afterId: { label: "排到", value: "最前面" },
    });
  });

  it("落点那个分类不在这一类里了 → 目标找不到；同一类里已经有同名的 → 不给采纳，说为什么", () => {
    const gone = assess(addCategoryItem(), categoryWork({ categories: withCategories((list) => list.filter((one) => one.id !== "cat-person")) }));
    expect(gone.outcome).toBe("missing");
    const taken = assess(addCategoryItem({ payload: { ...addCategoryItem().payload, name: "地点" } }), categoryWork());
    expect(taken).toMatchObject({ outcome: "drifted", apply: null, why: CATEGORY_NAME_TAKEN("concept", "地点") });
    // 关系那一类同名的不算撞（同一类里才不能重）。
    const relation = assess(addCategoryItem({ payload: { ...addCategoryItem().payload, name: "人物关系" } }), categoryWork());
    expect(relation.outcome).toBe("ready");
  });

  it("形状不对的认不出：种类不是概念 / 关系、字段表不成形、名字空", () => {
    expect(assess(addCategoryItem({ target: { card_kind: "note", after_id: null } }), categoryWork()).outcome).toBe("unrecognised");
    expect(assess(addCategoryItem({ payload: { ...addCategoryItem().payload, fields: [{ name: "x" }] } }), categoryWork()).outcome).toBe(
      "unrecognised",
    );
    expect(assess(addCategoryItem({ payload: { ...addCategoryItem().payload, name: "  " } }), categoryWork()).outcome).toBe("unrecognised");
  });
});

describe("设定卡分类 · 改名（card_category.rename）", () => {
  it("卡上「分类名 ~~人物~~ → 角色」，有卡用它时再一行「跟着改名 2 张卡」；采纳交出 cardCategoryRename", () => {
    const verdict = ready(assess(renameCategoryItem(), categoryWork()));
    expect(verdict.detail).toEqual({
      of: "structural",
      before: { name: { label: "分类名", value: "人物" } },
      after: { name: { label: "分类名", value: "角色" }, cards: { label: "跟着改名", value: "2 张卡" } },
    });
    expect(verdict.apply).toEqual({ to: "cardCategoryRename", id: "cat-person", name: "角色" });
  });

  it("提议之后作者改过名 → 已经变过 · 分类名（照给采纳）；新名撞上同一类里另一个 → 不给采纳；分类不在了 → 目标找不到", () => {
    const renamed = withCategories((list) => list.map((one) => (one.id === "cat-person" ? { ...one, name: "人物（旧）" } : one)));
    expect(assess(renameCategoryItem(), categoryWork({ categories: renamed }))).toMatchObject({ outcome: "drifted", changedField: "分类名" });
    expect(assess(renameCategoryItem({ payload: { name: "势力" } }), categoryWork())).toMatchObject({
      outcome: "drifted",
      apply: null,
      why: CATEGORY_NAME_TAKEN("concept", "势力"),
    });
    expect(assess(renameCategoryItem(), categoryWork({ categories: [] })).outcome).toBe("missing");
  });
});

describe("设定卡分类 · 挪（card_category.move）", () => {
  it("卡上「排到」一行，前一侧是它现在排在哪儿；采纳交出 cardCategoryMove", () => {
    const verdict = ready(assess(moveCategoryItem(), categoryWork()));
    expect(verdict.detail).toEqual({
      of: "structural",
      before: { afterId: { label: "排到", value: "地点 后面" } },
      after: { afterId: { label: "排到", value: "最前面" } },
    });
    expect(verdict.apply).toEqual({ to: "cardCategoryMove", id: "cat-faction", afterId: null });
  });

  it("落点不在这一类里、就是它自己、它不在了 → 目标找不到", () => {
    expect(assess(moveCategoryItem({ payload: { after_id: "cat-tie" } }), categoryWork()).outcome).toBe("missing");
    expect(assess(moveCategoryItem({ payload: { after_id: "cat-faction" } }), categoryWork()).outcome).toBe("missing");
    expect(assess(moveCategoryItem(), categoryWork({ categories: [] })).outcome).toBe("missing");
  });
});

describe("设定卡分类 · 删（card_category.remove）", () => {
  it("卡上「分类 ~~地点~~ → 删除」；采纳交出 cardCategoryRemove", () => {
    const verdict = ready(assess(removeCategoryItem(), categoryWork()));
    expect(verdict.detail).toEqual({
      of: "structural",
      before: { category: { label: "分类", value: "地点" } },
      after: { category: { label: "分类", value: "删除" } },
    });
    expect(verdict.apply).toEqual({ to: "cardCategoryRemove", id: "cat-place" });
  });

  it("上面写着的描述 / 正文模板 / 字段一行一行跟着划掉", () => {
    const person = removeCategoryItem({ target: { id: "cat-person", card_kind: "concept" } });
    const detail = structural(assess(person, categoryWork({ cards: [] })));
    expect(detail.before).toEqual({
      category: { label: "分类", value: "人物" },
      description: { label: "描述", value: "人物卡" },
      template: { label: "正文模板", value: PERSON_TEMPLATE },
      fields: { label: "字段", value: "境界（单选：练气、金丹）；阵营（任意值）；标签（多选：剑修、丹修）" },
    });
    expect(Object.values(detail.after).map((one) => one.value)).toEqual(["删除", "删除", "删除", "删除"]);
  });

  it("现在有卡在用它 → 不给采纳，说几张；分类不在了 → 目标找不到", () => {
    const faction = removeCategoryItem({ target: { id: "cat-faction", card_kind: "concept" } });
    expect(assess(faction, categoryWork())).toMatchObject({ outcome: "drifted", apply: null, why: CATEGORY_HAS_CARDS(1) });
    expect(assess(removeCategoryItem(), categoryWork({ categories: [] })).outcome).toBe("missing");
  });
});

describe("设定卡分类 · 改设置（card_category.settings）", () => {
  it("正文模板：卡上是逐字的前后（文本那一形，同章纲）；采纳只带那一格", () => {
    const verdict = ready(assess(templateCategoryItem(), categoryWork()));
    expect(verdict.detail).toEqual({ of: "text", current: PERSON_TEMPLATE, proposed: `${PERSON_TEMPLATE}\n来历：` });
    expect(verdict.apply).toEqual({ to: "cardCategorySettings", id: "cat-person", template: `${PERSON_TEMPLATE}\n来历：` });
  });

  it("描述：同上；提议之后作者改过描述 → 已经变过 · 描述（照给采纳）；分类不在了 → 只摆提议那一段", () => {
    expect(ready(assess(descriptionCategoryItem(), categoryWork())).apply).toEqual({
      to: "cardCategorySettings",
      id: "cat-person",
      description: "书里出场的人。",
    });
    const touched = withCategories((list) => list.map((one) => (one.id === "cat-person" ? { ...one, description: "改过的" } : one)));
    expect(assess(descriptionCategoryItem(), categoryWork({ categories: touched }))).toMatchObject({
      outcome: "drifted",
      changedField: "描述",
      detail: { of: "text", current: "改过的", proposed: "书里出场的人。" },
    });
    expect(assess(descriptionCategoryItem(), categoryWork({ categories: [] }))).toEqual({
      outcome: "missing",
      detail: { of: "text", proposed: "书里出场的人。" },
    });
  });

  it("字段表：一个字段一行——改了选项的旧 → 新、删掉的 → 删除；会清掉值时最后一行「采纳后 会清掉 N 张卡上的值：……」", () => {
    const verdict = ready(assess(fieldsCategoryItem(), categoryWork()));
    expect(verdict.detail).toEqual({
      of: "structural",
      before: {
        "categoryField:f-realm": { label: "字段", value: "境界（单选：练气、金丹）" },
        "categoryField:f-tags": { label: "字段", value: "标签（多选：剑修、丹修）" },
        "categoryField:f-side": { label: "字段", value: "阵营（任意值）" },
      },
      after: {
        "categoryField:f-realm": { label: "字段", value: "境界（单选：练气）" },
        "categoryField:f-tags": { label: "字段", value: "标签（多选：剑修）" },
        "categoryField:f-side": { label: "字段", value: "删除" },
        impact: {
          label: "采纳后",
          value: "会清掉 1 张卡上的值：「阵营」1 张卡、「境界」的选项「金丹」1 张卡、「标签」的选项「丹修」1 张卡",
        },
      },
    });
    expect(verdict.apply).toEqual({ to: "cardCategorySettings", id: "cat-person", fields: [REALM_LIAN_ONLY, TAGS_A_ONLY] });
  });

  /**
   * EXP-BATCH4 P2（exp `impact_stale.probe.test.ts` 那个场景）：「采纳后 会清掉 …」那一句按现在的书现算（`WorkText.settingsDropImpact`，接线层问
   * `POST …/fields-impact`），~~照提议那一刻的 `base.impact`~~——作者在提议之后填的值，卡上要说得出来；还没问回来先不说那一句（不拿冻住的数顶上）。
   */
  it("字段表：「采纳后 会清掉 …」照按现在的书现算的那一份说（提议之后作者填的值也在里面）；还没问回来先不说，不拿提议那一刻的数顶上", () => {
    const frozen = fieldsCategoryItem({ base: { ...fieldsCategoryItem().base, impact: { cards: 0, fields: [], options: [] } } });
    const asked: unknown[] = [];
    const live = {
      cards: 2,
      fields: [{ id: "f-side", name: "阵营", cards: 2 }],
      options: [{ fieldId: "f-realm", fieldName: "境界", optionId: "o-jin", label: "金丹", cards: 1 }],
    };
    const now = { ...categoryWork(), settingsDropImpact: (kind: string, id: string, fields: readonly unknown[]) => (asked.push([kind, id, fields]), live) };
    expect(structural(assess(frozen, now)).after.impact).toEqual({
      label: "采纳后",
      value: "会清掉 2 张卡上的值：「阵营」2 张卡、「境界」的选项「金丹」1 张卡",
    });
    // 问的是这一条提议的那一份字段表。
    expect(asked[0]).toEqual(["card_category.settings", "cat-person", [REALM_LIAN_ONLY, TAGS_A_ONLY]]);
    // 还没问回来（`undefined`）、问不到（`null`）：不说那一句，哪怕提议那一刻记着会清掉。
    for (const pending of [undefined, null]) {
      const loading = { ...categoryWork(), settingsDropImpact: () => pending };
      expect(structural(assess(fieldsCategoryItem(), loading)).after.impact).toBeUndefined();
    }
  });

  it("字段表：新加的字段只摆新的（绿），没变的不摆；一样都没变就整份各一行", () => {
    const added = fieldsCategoryItem({ payload: { fields: [REALM, SIDE, TAGS, GRADE] }, base: { ...fieldsCategoryItem().base, impact: { cards: 0, fields: [], options: [] } } });
    expect(structural(assess(added, categoryWork()))).toEqual({
      of: "structural",
      before: {},
      after: { "categoryField:f-grade": { label: "字段", value: "品阶（单选：下品、上品）" } },
    });
    const same = fieldsCategoryItem({ payload: { fields: [REALM, SIDE, TAGS] } });
    expect(Object.keys(structural(assess(same, categoryWork())).before)).toEqual(["fields"]);
  });

  it("字段表：同 id 换了类型 → 目标找不到；提议之后作者改过字段表 → 已经变过 · 字段", () => {
    const retyped = fieldsCategoryItem({ payload: { fields: [{ ...SIDE, type: "single", options: [{ id: "o-x", label: "正" }] }] } });
    expect(assess(retyped, categoryWork()).outcome).toBe("missing");
    const touched = withCategories((list) => list.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM, SIDE] } : one)));
    expect(assess(fieldsCategoryItem(), categoryWork({ categories: touched }))).toMatchObject({ outcome: "drifted", changedField: "字段" });
  });

  it("恰好一样：两样都给、一样都没给的认不出", () => {
    expect(assess(templateCategoryItem({ payload: { template: "x", description: "y" } }), categoryWork()).outcome).toBe("unrecognised");
    expect(assess(templateCategoryItem({ payload: {} }), categoryWork()).outcome).toBe("unrecognised");
  });
});

/* ==========================================================================
 * 采纳记录
 * ========================================================================== */

/** 照 `apply` 写完之后的作品（采纳记录的「后」那一份，挪动要它）。 */
function afterWrite(before: UndoWork, change: (list: CardCategory[]) => CardCategory[]): UndoWork {
  return { ...before, cardCategories: change([...(before.cardCategories ?? [])]) };
}

function recorded(apply: ChangeApply, before: UndoWork = categoryUndoWork(), after: UndoWork = before): Application {
  // 第 3–5 批的记录前端不拼了：拿后端抄本 / 老形状抄本（`test-fixtures/backendRecord.ts`）。
  const application = applicationOf(apply, before, after, NO_RECEIPT) ?? backendRecordOf(apply, before, after, NO_RECEIPT) ?? legacyDeleteRecordOf(apply, before);
  if (application === null) throw new Error("记不下来");
  // 键集合逐字照合同（后端 `APPLICATION_FIELDS`），读回来认得。
  expect(Object.keys(application).sort()).toEqual([...applications.kinds[application.kind].fields].sort());
  expect(parseApplication(JSON.parse(JSON.stringify(application)))).toEqual(application);
  return application;
}

const verdictApply = (item: ChangeItemView): ChangeApply => {
  const verdict = assess(item, categoryWork());
  if (verdict.outcome !== "ready" && verdict.outcome !== "drifted") throw new Error(verdict.outcome);
  if (verdict.apply === null) throw new Error("不给采纳");
  return verdict.apply;
};

describe("设定卡分类 · 采纳记录", () => {
  it("新建：记录由后端拼（键集合逐字等于合同、读得回来，前端不再拼）", () => {
    expect(applicationOf(verdictApply(addCategoryItem()), categoryUndoWork(), categoryUndoWork(), NO_RECEIPT)).toBeNull();
    const record: Application = {
      kind: "cardCategoryAdd",
      categoryId: NEW_CATEGORY_ID,
      cardKind: "concept",
      afterId: "cat-person",
      name: "法器",
    };
    expect(Object.keys(record).sort()).toEqual([...applications.kinds[record.kind].fields].sort());
    expect(parseApplication(JSON.parse(JSON.stringify(record)))).toEqual(record);
  });

  it("改名：前是按下采纳那一刻的名字，后是提议那一个", () => {
    expect(recorded(verdictApply(renameCategoryItem()))).toEqual({
      kind: "cardCategoryRename",
      categoryId: "cat-person",
      before: { name: "人物" },
      after: { name: "角色" },
    });
  });

  it("挪：两侧各是这一类整份先后 `{siblings}`（后一份是写完之后的）", () => {
    const before = categoryUndoWork();
    const after = afterWrite(before, (list) =>
      list.map((one) => (one.kind !== "concept" ? one : { ...one, position: { "cat-faction": 0, "cat-person": 1, "cat-place": 2 }[one.id] ?? 9 })),
    );
    expect(recorded(verdictApply(moveCategoryItem()), before, after)).toEqual({
      kind: "cardCategoryMove",
      categoryId: "cat-faction",
      before: { siblings: ["cat-person", "cat-place", "cat-faction"] },
      after: { siblings: ["cat-faction", "cat-person", "cat-place"] },
    });
  });

  it("删：连描述、正文模板、字段表和它排第几一起记（撤回照原样建回来）", () => {
    const person: ChangeApply = { to: "cardCategoryRemove", id: "cat-person" };
    expect(recorded(person)).toEqual({
      kind: "cardCategoryRemove",
      categoryId: "cat-person",
      cardKind: "concept",
      name: "人物",
      description: "人物卡",
      template: PERSON_TEMPLATE,
      fields: [REALM, SIDE, TAGS],
      position: 0,
    });
  });

  it("改正文模板：前后同一个键，droppedValues 是 []", () => {
    expect(recorded(verdictApply(templateCategoryItem()))).toEqual({
      kind: "cardCategorySettings",
      categoryId: "cat-person",
      before: { template: PERSON_TEMPLATE },
      after: { template: `${PERSON_TEMPLATE}\n来历：` },
      droppedValues: [],
    });
  });

  it("改字段表：droppedValues 一格一项，记卡、哪一刻、哪个字段、原来的整份值——空值不记，没删的选项不记", () => {
    const got = recorded(verdictApply(fieldsCategoryItem()));
    expect(got).toMatchObject({ kind: "cardCategorySettings", before: { fields: [REALM, SIDE, TAGS] }, after: { fields: [REALM_LIAN_ONLY, TAGS_A_ONLY] } });
    if (got.kind !== "cardCategorySettings") throw new Error(got.kind);
    expect(got.droppedValues).toEqual([
      { cardKind: "concept", cardId: "k1", fieldId: "f-realm", timePointId: null, value: "o-jin" },
      { cardKind: "concept", cardId: "k1", fieldId: "f-side", timePointId: null, value: "正派" },
      { cardKind: "concept", cardId: "k1", fieldId: "f-tags", timePointId: null, value: ["o-a", "o-b"] },
    ]);
    // `cardValuesDropped` 是同一份算法：k1 t2 那一格是练气（没删）、t3 那一格阵营是空值，都不在里面。
    expect(cardValuesDropped(concepts(), "concept", [REALM, SIDE, TAGS], [REALM_LIAN_ONLY, TAGS_A_ONLY])).toEqual(got.droppedValues);
  });

  it("读不懂的记录一律 null：挪动两侧不含它、设置两侧键不一样、droppedValues 少一格、只改描述却清掉了值", () => {
    expect(parseApplication({ kind: "cardCategoryMove", categoryId: "c", before: { siblings: ["x"] }, after: { siblings: ["c"] } })).toBeNull();
    expect(parseApplication({ kind: "cardCategoryMove", categoryId: "c", before: ["c"], after: ["c"] })).toBeNull();
    expect(
      parseApplication({ kind: "cardCategorySettings", categoryId: "c", before: { template: "" }, after: { description: "" }, droppedValues: [] }),
    ).toBeNull();
    const drop = { cardKind: "concept", cardId: "k1", fieldId: "f", timePointId: null, value: "x" };
    expect(
      parseApplication({
        kind: "cardCategorySettings",
        categoryId: "c",
        before: { fields: [] },
        after: { fields: [] },
        droppedValues: [{ ...drop, timePointId: undefined }],
      }),
    ).toBeNull();
    expect(
      parseApplication({ kind: "cardCategorySettings", categoryId: "c", before: { description: "" }, after: { description: "x" }, droppedValues: [drop] }),
    ).toBeNull();
    expect(parseApplication({ kind: "cardCategoryRename", categoryId: "c", before: { name: "a" }, after: { name: " " } })).toBeNull();
  });
});

/* ==========================================================================
 * 撤回
 * ========================================================================== */

function adoptedItem(item: ChangeItemView, application: Application): ChangeItemView {
  return { ...item, status: "adopted", application: application as ChangeItemView["application"] };
}

describe("设定卡分类 · 撤回", () => {
  const addRecord: Application = { kind: "cardCategoryAdd", categoryId: NEW_CATEGORY_ID, cardKind: "concept", afterId: "cat-person", name: "法器" };
  const withNew = (extra: Partial<CardCategory> = {}): CardCategory[] => [
    ...categories(),
    { id: NEW_CATEGORY_ID, kind: "concept", name: "法器", template: "来历：\n用法：", position: 3, description: "能拿在手里用的东西。", fields: [GRADE], ...extra },
  ];

  it("新建：还是提议里那一份、没有卡用它 → 撤得回（删掉它）", () => {
    expect(assessUndo(adoptedItem(addCategoryItem(), addRecord), categoryUndoWork({ categories: withNew() }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardCategoryRemove", id: NEW_CATEGORY_ID },
    });
  });

  it("新建：作者改过它（模板、描述、字段、名字）→ 撤不回；有卡用它了 → 撤不回，说几张", () => {
    const item = adoptedItem(addCategoryItem(), addRecord);
    expect(assessUndo(item, categoryUndoWork({ categories: withNew({ template: "改过" }) })).outcome).toBe("modified");
    expect(assessUndo(item, categoryUndoWork({ categories: withNew({ fields: [] }) })).outcome).toBe("modified");
    expect(assessUndo(item, categoryUndoWork({ categories: withNew({ name: "法宝" }) })).outcome).toBe("modified");
    const cards = [...concepts(), { ...concepts()[2], id: "k9", type: "法器" }];
    expect(assessUndo(item, categoryUndoWork({ categories: withNew(), concepts: cards }))).toEqual({
      outcome: "modified",
      why: CATEGORY_ADD_HAS_CARDS(1),
    });
  });

  it("改名：现名还是改后的 → 改回旧名；作者又改过 → 撤不回；同一类里后来又有了叫旧名的 → 撤不回，说为什么", () => {
    const record: Application = { kind: "cardCategoryRename", categoryId: "cat-person", before: { name: "人物" }, after: { name: "角色" } };
    const item = adoptedItem(renameCategoryItem(), record);
    const renamed = withCategories((list) => list.map((one) => (one.id === "cat-person" ? { ...one, name: "角色" } : one)));
    expect(assessUndo(item, categoryUndoWork({ categories: renamed }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardCategoryRename", id: "cat-person", name: "人物" },
    });
    expect(assessUndo(item, categoryUndoWork()).outcome).toBe("modified");
    const clash = [...renamed, { ...renamed[1], id: "cat-other", name: "人物", position: 9 }];
    expect(assessUndo(item, categoryUndoWork({ categories: clash }))).toEqual({
      outcome: "modified",
      why: CATEGORY_UNDO_NAME_TAKEN("concept", "人物"),
    });
  });

  it("挪：现在的先后还是写完那一份 → 挪回原来那一格；这一类的分类添过删过 → 撤不回，说为什么", () => {
    const record: Application = {
      kind: "cardCategoryMove",
      categoryId: "cat-faction",
      before: { siblings: ["cat-person", "cat-place", "cat-faction"] },
      after: { siblings: ["cat-faction", "cat-person", "cat-place"] },
    };
    const item = adoptedItem(moveCategoryItem(), record);
    const moved = withCategories((list) =>
      list.map((one) => (one.kind !== "concept" ? one : { ...one, position: { "cat-faction": 0, "cat-person": 1, "cat-place": 2 }[one.id] ?? 9 })),
    );
    expect(assessUndo(item, categoryUndoWork({ categories: moved }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardCategoryMove", id: "cat-faction", afterId: "cat-place" },
    });
    expect(assessUndo(item, categoryUndoWork({ categories: [...moved, { ...moved[0], id: "cat-x", name: "x", position: 5 }] }))).toEqual({
      outcome: "modified",
      why: ORDER_MEMBERS_CHANGED("分类"),
    });
  });

  it("删：照原 id、原样建回原来那一格；那个 id 又有了、同一类里有了同名的 → 撤不回", () => {
    const record: Application = {
      kind: "cardCategoryRemove",
      categoryId: "cat-place",
      cardKind: "concept",
      name: "地点",
      description: "城里的地方",
      template: "方位：",
      fields: [SIDE],
      position: 1,
    };
    const item = adoptedItem(removeCategoryItem(), record);
    const gone = withCategories((list) => list.filter((one) => one.id !== "cat-place"));
    expect(assessUndo(item, categoryUndoWork({ categories: gone }))).toEqual({
      outcome: "revertible",
      apply: {
        to: "cardCategoryRestore",
        id: "cat-place",
        cardKind: "concept",
        position: 1,
        name: "地点",
        description: "城里的地方",
        template: "方位：",
        fields: [SIDE],
      },
    });
    expect(assessUndo(item, categoryUndoWork()).outcome).toBe("modified");
    const clash = [...gone, { ...gone[0], id: "cat-place2", name: "地点", position: 7 }];
    expect(assessUndo(item, categoryUndoWork({ categories: clash }))).toEqual({
      outcome: "modified",
      why: CATEGORY_UNDO_NAME_TAKEN("concept", "地点"),
    });
  });

  it("改正文模板：还是改后的 → 写回原来那一份；作者又改过 → 撤不回，说是哪一样", () => {
    const record: Application = {
      kind: "cardCategorySettings",
      categoryId: "cat-person",
      before: { template: PERSON_TEMPLATE },
      after: { template: "新模板" },
      droppedValues: [],
    };
    const item = adoptedItem(templateCategoryItem(), record);
    const adopted = withCategories((list) => list.map((one) => (one.id === "cat-person" ? { ...one, template: "新模板" } : one)));
    expect(assessUndo(item, categoryUndoWork({ categories: adopted }))).toEqual({
      outcome: "revertible",
      apply: { to: "cardCategorySettingsRestore", id: "cat-person", template: PERSON_TEMPLATE, restore: [] },
    });
    expect(assessUndo(item, categoryUndoWork())).toEqual({ outcome: "modified", why: LINE_SETTINGS_TOUCHED(["正文模板"]) });
  });

  /** 采纳「改字段表」之后的那本书：字段表换成了新的，k1 上那三格清掉了（标签留下剑修）。 */
  const fieldsAdopted = () => ({
    categories: withCategories((list) => list.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM_LIAN_ONLY, TAGS_A_ONLY] } : one))),
    concepts: concepts().map((card) =>
      card.id === "k1" ? { ...card, fieldValues: { "f-realm": { t2: "o-lian" }, "f-tags": { "": ["o-a"] } } } : card,
    ),
  });
  const fieldsRecord: Application = {
    kind: "cardCategorySettings",
    categoryId: "cat-person",
    before: { fields: [REALM, SIDE, TAGS] },
    after: { fields: [REALM_LIAN_ONLY, TAGS_A_ONLY] },
    droppedValues: [
      { cardKind: "concept", cardId: "k1", fieldId: "f-realm", timePointId: null, value: "o-jin" },
      { cardKind: "concept", cardId: "k1", fieldId: "f-side", timePointId: null, value: "正派" },
      { cardKind: "concept", cardId: "k1", fieldId: "f-tags", timePointId: null, value: ["o-a", "o-b"] },
    ],
  };

  it("改字段表：先写回原来那一份字段表，再把清掉的那几格按「卡 + 哪一刻」写回去", () => {
    expect(assessUndo(adoptedItem(fieldsCategoryItem(), fieldsRecord), categoryUndoWork(fieldsAdopted()))).toEqual({
      outcome: "revertible",
      apply: {
        to: "cardCategorySettingsRestore",
        id: "cat-person",
        fields: [REALM, SIDE, TAGS],
        restore: [{ cardKind: "concept", cardId: "k1", timePointId: null, values: { "f-realm": "o-jin", "f-side": "正派", "f-tags": ["o-a", "o-b"] } }],
      },
    });
  });

  it("改字段表：作者后来自己填过的那一格不碰；卡换到别的分类了不写（写值按卡现在的分类校验）", () => {
    const book = fieldsAdopted();
    const filled = book.concepts.map((card) =>
      card.id === "k1" ? { ...card, fieldValues: { ...card.fieldValues, "f-realm": { "": "o-lian", t2: "o-lian" }, "f-tags": { "": [] } } } : card,
    );
    const got = assessUndo(adoptedItem(fieldsCategoryItem(), fieldsRecord), categoryUndoWork({ ...book, concepts: filled }));
    if (got.outcome !== "revertible" || got.apply.to !== "cardCategorySettingsRestore") throw new Error(JSON.stringify(got));
    // 逐格比（`toEqual`，不是 `toMatchObject`：后者对里面那一份值只问「有没有这几格」，多写回一格照样绿）。
    expect(got.apply.restore).toEqual([{ cardKind: "concept", cardId: "k1", timePointId: null, values: { "f-side": "正派" } }]);
    const moved = book.concepts.map((card) => (card.id === "k1" ? { ...card, type: "势力" } : card));
    const away = assessUndo(adoptedItem(fieldsCategoryItem(), fieldsRecord), categoryUndoWork({ ...book, concepts: moved }));
    if (away.outcome !== "revertible" || away.apply.to !== "cardCategorySettingsRestore") throw new Error(JSON.stringify(away));
    expect(away.apply.restore).toEqual([]);
  });

  it("改字段表：作者后来又改过字段表 → 撤不回；撤回会去掉采纳时新加的那一格、卡上现在填着值 → 撤不回，说哪几格", () => {
    const item = adoptedItem(fieldsCategoryItem(), fieldsRecord);
    const book = fieldsAdopted();
    const touched = book.categories.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM_LIAN_ONLY] } : one));
    expect(assessUndo(item, categoryUndoWork({ ...book, categories: touched }))).toEqual({
      outcome: "modified",
      why: LINE_SETTINGS_TOUCHED(["字段"]),
    });
    const addRecordFields: Application = {
      kind: "cardCategorySettings",
      categoryId: "cat-person",
      before: { fields: [REALM, SIDE, TAGS] },
      after: { fields: [REALM, SIDE, TAGS, GRADE] },
      droppedValues: [],
    };
    const grown = categories().map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM, SIDE, TAGS, GRADE] } : one));
    const graded = concepts().map((card) => (card.id === "k2" ? { ...card, fieldValues: { ...card.fieldValues, "f-grade": { "": "o-low" } } } : card));
    expect(assessUndo(adoptedItem(fieldsCategoryItem(), addRecordFields), categoryUndoWork({ categories: grown, concepts: graded }))).toEqual({
      outcome: "modified",
      why: CATEGORY_FIELDS_UNDO_DROPS(["品阶"]),
    });
  });
});

describe("设定卡分类 · 已处理的卡照它自己记下的前后画", () => {
  it("改名：记录里的旧名 → 新名，不照现在的书重判", () => {
    const record: Application = { kind: "cardCategoryRename", categoryId: "cat-person", before: { name: "人物" }, after: { name: "角色" } };
    expect(settledShow(adoptedItem(renameCategoryItem(), record), categoryWork())).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { name: { label: "分类名", value: "人物" } },
        after: { name: { label: "分类名", value: "角色" } },
      },
    });
  });

  it("改正文模板：逐字的前后；改字段表：一个字段一行，真清掉了值说一句清掉了几张卡上的", () => {
    const template: Application = { kind: "cardCategorySettings", categoryId: "cat-person", before: { template: "旧" }, after: { template: "新" }, droppedValues: [] };
    expect(settledShow(adoptedItem(templateCategoryItem(), template), categoryWork())).toEqual({
      of: "detail",
      detail: { of: "text", current: "旧", proposed: "新" },
    });
    const fields: Application = {
      kind: "cardCategorySettings",
      categoryId: "cat-person",
      before: { fields: [REALM, SIDE] },
      after: { fields: [REALM] },
      droppedValues: [{ cardKind: "concept", cardId: "k1", fieldId: "f-side", timePointId: null, value: "正派" }],
    };
    expect(settledShow(adoptedItem(fieldsCategoryItem(), fields), categoryWork())).toEqual({
      of: "detail",
      detail: {
        of: "structural",
        before: { "categoryField:f-side": { label: "字段", value: "阵营（任意值）" } },
        after: { "categoryField:f-side": { label: "字段", value: "删除" }, impact: { label: "采纳时", value: "清掉了 1 张卡上的值" } },
      },
    });
  });
});

/* ==========================================================================
 * live：落在世界观左栏「分类」那一段
 * ========================================================================== */

function target(item: ChangeItemView): LiveTarget {
  const got = liveTargetOf(item, categoryWork());
  if (isUnlocatable(got)) throw new Error(got.unlocatable);
  return got;
}

describe("设定卡分类 · live 落点和画法", () => {
  it("五类都落到分类那一段、打开那个分类（新建那一条是提议里铸好的 id）", () => {
    const place = (categoryId: string) => ({
      page: "world",
      worldPane: "setting",
      settingView: "category",
      conceptId: null,
      relationId: null,
      cardCategoryId: categoryId,
    });
    expect(target(addCategoryItem()).place).toEqual(place(NEW_CATEGORY_ID));
    expect(target(renameCategoryItem()).place).toEqual(place("cat-person"));
    expect(target(moveCategoryItem()).place).toEqual(place("cat-faction"));
    expect(target(removeCategoryItem()).place).toEqual(place("cat-place"));
    expect(target(fieldsCategoryItem()).place).toEqual(place("cat-person"));
  });

  it("新建只有新位置（这一类那一组、排在谁后面），删只有原位置，挪两头都有；改名、改设置原地改", () => {
    expect(target(addCategoryItem()).paint).toMatchObject({
      of: "fields",
      subject: NEW_CATEGORY_ID,
      from: null,
      to: { in: "cardCategories", kind: "concept", afterId: "cat-person" },
    });
    expect(target(removeCategoryItem()).paint).toMatchObject({ from: { in: "cardCategories", kind: "concept", afterId: "cat-person" }, to: null });
    expect(target(moveCategoryItem()).paint).toMatchObject({
      from: { in: "cardCategories", kind: "concept", afterId: "cat-place" },
      to: { in: "cardCategories", kind: "concept", afterId: null },
    });
    expect(target(renameCategoryItem()).paint).toMatchObject({ of: "fields", subject: "cat-person", from: null, to: null });
  });

  it("改描述 / 正文模板是一整块字（value），带上是哪一格", () => {
    expect(target(templateCategoryItem()).paint).toEqual({
      of: "value",
      subject: "cat-person",
      before: PERSON_TEMPLATE,
      after: `${PERSON_TEMPLATE}\n来历：`,
      cell: "template",
    });
    expect(target(descriptionCategoryItem()).paint).toMatchObject({ of: "value", cell: "description" });
  });

  it("删分类时有卡在用：定位不住，说的是卡上那一句", () => {
    const got = liveTargetOf(removeCategoryItem({ target: { id: "cat-faction", card_kind: "concept" } }), categoryWork());
    expect(got).toEqual({ unlocatable: CATEGORY_HAS_CARDS(1) });
  });

  it("中间那一块要的：改名的前后、整块字那一格、字段表一个字段一行（删掉的标出来）、删除、新建那一份", () => {
    const layers = (item: ChangeItemView, faint = false) => [{ target: target(item), faint }];
    expect(liveCategoryChanges(layers(renameCategoryItem()), "cat-person")).toEqual([{ of: "name", before: "人物", after: "角色", faint: false }]);
    expect(liveCategoryChanges(layers(templateCategoryItem()), "cat-person")).toEqual([
      { of: "text", cell: "template", before: PERSON_TEMPLATE, after: `${PERSON_TEMPLATE}\n来历：`, faint: false },
    ]);
    const [fields] = liveCategoryChanges(layers(fieldsCategoryItem()), "cat-person");
    expect(fields).toMatchObject({ of: "fields", note: "会清掉 1 张卡上的值：「阵营」1 张卡、「境界」的选项「金丹」1 张卡、「标签」的选项「丹修」1 张卡" });
    if (fields.of !== "fields") throw new Error(fields.of);
    expect(fields.rows.find((row) => row.key === "categoryField:f-side")).toEqual({
      key: "categoryField:f-side",
      label: "字段",
      before: "阵营（任意值）",
      after: "",
      removed: true,
    });
    expect(liveCategoryChanges(layers(removeCategoryItem()), "cat-place")).toEqual([{ of: "remove", faint: false }]);
    // 别的分类身上一处都没有。
    expect(liveCategoryChanges(layers(renameCategoryItem()), "cat-place")).toEqual([]);
    expect(liveCategoryAddOf(layers(addCategoryItem(), true), NEW_CATEGORY_ID)).toEqual({
      id: NEW_CATEGORY_ID,
      name: "法器",
      kind: "概念分类",
      description: "能拿在手里用的东西。",
      template: "来历：\n用法：",
      fields: "品阶（单选：下品、上品）",
      faint: true,
    });
    expect(liveCategoryAddOf(layers(renameCategoryItem()), NEW_CATEGORY_ID)).toBeNull();
  });

  it("同一样落在两层里：正看着的那一层优先（不看先后）", () => {
    const now = { target: target(templateCategoryItem()), faint: false };
    const earlier = { target: target(templateCategoryItem({ id: "cct0", payload: { template: "更早的一版" } })), faint: true };
    expect(liveCategoryChanges([now, earlier], "cat-person")).toEqual([
      { of: "text", cell: "template", before: PERSON_TEMPLATE, after: `${PERSON_TEMPLATE}\n来历：`, faint: false },
    ]);
  });
});
