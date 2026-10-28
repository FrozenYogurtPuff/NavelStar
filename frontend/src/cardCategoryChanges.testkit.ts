import type { ChangeItemView } from "./api/writes";
import type { UndoWork, WorkText } from "./changeList";
import type { CardCategory, Concept, FieldDef, Relation } from "./types";

/**
 * 设定卡的分类那五类提议（`card_category.*`，D，作者 10-14）的夹具：判定层、撤回、live 落点几份测试共用（`changeList.test.ts` 的 `WIRED`、
 * `liveTarget.test.ts` 的 `CASES`、`cardCategoryChanges.test.ts`）。形状照后端约定（scratchpad `catd/contract.md` 第二、三节）。
 *
 * 一本书：概念那一类三个分类「人物」「地点」「势力」（先后照这个），关系那一类一个「人物关系」。「人物」上有描述、正文模板和三格字段（境界单选、
 * 阵营任意值、标签多选），两张卡在用；「地点」一张都没有（删得掉）；「势力」一张卡在用。
 */

export const REALM: FieldDef = {
  id: "f-realm",
  name: "境界",
  type: "single",
  options: [
    { id: "o-lian", label: "练气" },
    { id: "o-jin", label: "金丹" },
  ],
};
/** 境界去掉「金丹」那个选项。 */
export const REALM_LIAN_ONLY: FieldDef = { ...REALM, options: [{ id: "o-lian", label: "练气" }] };
export const SIDE: FieldDef = { id: "f-side", name: "阵营", type: "text", options: [] };
export const TAGS: FieldDef = {
  id: "f-tags",
  name: "标签",
  type: "multi",
  options: [
    { id: "o-a", label: "剑修" },
    { id: "o-b", label: "丹修" },
  ],
};
/** 标签去掉「丹修」那个选项。 */
export const TAGS_A_ONLY: FieldDef = { ...TAGS, options: [{ id: "o-a", label: "剑修" }] };
/** 新建分类带的那一格。 */
export const GRADE: FieldDef = {
  id: "f-grade",
  name: "品阶",
  type: "single",
  options: [
    { id: "o-low", label: "下品" },
    { id: "o-high", label: "上品" },
  ],
};

export const PERSON_TEMPLATE = "外貌：\n性格：";

export function categories(): CardCategory[] {
  return [
    { id: "cat-person", kind: "concept", name: "人物", template: PERSON_TEMPLATE, position: 0, description: "人物卡", fields: [REALM, SIDE, TAGS] },
    { id: "cat-place", kind: "concept", name: "地点", template: "", position: 1, description: "", fields: [] },
    { id: "cat-faction", kind: "concept", name: "势力", template: "", position: 2, description: "", fields: [] },
    { id: "cat-tie", kind: "relation", name: "人物关系", template: "", position: 0, description: "", fields: [] },
  ];
}

/** 卡上那几格字段值：k1 最初那一份境界金丹、到 t2 练气，阵营最初「正派」、t3 起清空，标签两项都选；k2 境界练气、阵营空着。 */
export function concepts(): Concept[] {
  const card = (id: string, title: string, type: string, fieldValues: Concept["fieldValues"]): Concept => ({
    aliases: [],
    id,
    title,
    type,
    description: "",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
    fieldValues,
  });
  return [
    card("k1", "沈砚", "人物", {
      "f-realm": { "": "o-jin", t2: "o-lian" },
      "f-side": { "": "正派", t3: "" },
      "f-tags": { "": ["o-a", "o-b"] },
    }),
    card("k2", "程录事", "人物", { "f-realm": { "": "o-lian" } }),
    card("k3", "巡夜司", "势力", {}),
  ];
}

export function relations(): Relation[] {
  return [];
}

/** 判定那一层看的作品：只有分类清单和「几张卡在用」接上了，别的查表一律查不到（同 `changeList.test.ts` 那份夹具的口径）。 */
export function categoryWork(overrides: Partial<WorkText> & { categories?: CardCategory[]; cards?: Concept[] } = {}): WorkText {
  const { categories: own, cards, ...rest } = overrides;
  const list = own ?? categories();
  const held = cards ?? concepts();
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
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    cardCategories: list,
    categoryCardCount: (kind, name) => (kind === "concept" ? held : []).filter((card) => card.type === name).length,
    ...rest,
  };
}

/** 撤回那一层看的作品（`UndoWork`）：分类清单、卡；别的几张表空着。 */
export function categoryUndoWork(overrides: { categories?: CardCategory[]; concepts?: Concept[]; relations?: Relation[] } = {}): UndoWork {
  return {
    chapterTexts: {},
    chapters: [],
    timeNodes: [],
    lines: [],
    nodes: [],
    concepts: overrides.concepts ?? concepts(),
    relations: overrides.relations ?? relations(),
    volumes: [],
    materials: [],
    writingRules: [],
    cardCategories: overrides.categories ?? categories(),
  };
}

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "cc1",
    versionRootId: "cc1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "card_category.add",
    target: {},
    payload: {},
    rationale: "分类这么分更顺。",
    base: {},
    variantGroup: "g-cc1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

export const NEW_CATEGORY_ID = "cat-new";

/** 新建一个概念分类「法器」，排在「人物」后面，带描述、正文模板、一格字段。 */
export function addCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "cca1",
    kind: "card_category.add",
    target: { card_kind: "concept", after_id: "cat-person" },
    payload: { id: NEW_CATEGORY_ID, name: "法器", description: "能拿在手里用的东西。", template: "来历：\n用法：", fields: [GRADE] },
    base: { siblings: ["cat-person", "cat-place", "cat-faction"] },
    ...overrides,
  });
}

/** 「人物」改名「角色」（两张卡跟着改）。 */
export function renameCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ccr1",
    kind: "card_category.rename",
    target: { id: "cat-person", card_kind: "concept" },
    payload: { name: "角色" },
    base: { exists: true, name: "人物", cards: 2 },
    ...overrides,
  });
}

/** 「势力」挪到最前。 */
export function moveCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ccm1",
    kind: "card_category.move",
    target: { id: "cat-faction", card_kind: "concept" },
    payload: { after_id: null },
    base: { siblings: ["cat-person", "cat-place", "cat-faction"] },
    ...overrides,
  });
}

/** 删「地点」（一张卡都没用它）。 */
export function removeCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ccd1",
    kind: "card_category.remove",
    target: { id: "cat-place", card_kind: "concept" },
    payload: {},
    base: { exists: true, name: "地点", description: "", template: "", fields: [], position: 1 },
    ...overrides,
  });
}

/** 「人物」的提议那一刻的样子（`card_category.settings` 的 base，不带 impact）。 */
const PERSON_BASE = { exists: true, name: "人物", description: "人物卡", template: PERSON_TEMPLATE, fields: [REALM, SIDE, TAGS] };

/** 「人物」的正文模板加一行「来历：」。 */
export function templateCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "cct1",
    kind: "card_category.settings",
    target: { id: "cat-person", card_kind: "concept" },
    payload: { template: `${PERSON_TEMPLATE}\n来历：` },
    base: PERSON_BASE,
    ...overrides,
  });
}

/** 「人物」的描述换一句。 */
export function descriptionCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ccs1",
    kind: "card_category.settings",
    target: { id: "cat-person", card_kind: "concept" },
    payload: { description: "书里出场的人。" },
    base: PERSON_BASE,
    ...overrides,
  });
}

/**
 * 「人物」的字段表：境界去掉「金丹」、阵营删掉、标签去掉「丹修」。会清掉 k1 上的三格（境界最初那一份金丹、阵营最初那一份正派、标签那一整份），
 * 提议那一刻算好的 impact 照这个：1 张卡。
 */
export function fieldsCategoryItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ccf1",
    kind: "card_category.settings",
    target: { id: "cat-person", card_kind: "concept" },
    payload: { fields: [REALM_LIAN_ONLY, TAGS_A_ONLY] },
    base: {
      ...PERSON_BASE,
      impact: {
        cards: 1,
        fields: [{ id: "f-side", name: "阵营", cards: 1 }],
        options: [
          { fieldId: "f-realm", fieldName: "境界", optionId: "o-jin", label: "金丹", cards: 1 },
          { fieldId: "f-tags", fieldName: "标签", optionId: "o-b", label: "丹修", cards: 1 },
        ],
      },
    },
    ...overrides,
  });
}
