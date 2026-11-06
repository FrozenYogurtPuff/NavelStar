/**
 * 自定义模板的结构化字段（作者 2026-10-10，C2）：设定卡分类和故事线共用的一套字段定义、一份校验。后端
 * `backend/field_templates.py` 是同一套规矩（两边各有测试钉着同一份合同）。
 *
 * - 一个模板 = 有序字段表；字段 `{id, name, type, options}`，**值按字段 id 存**、选项也按 id 存——改名、改选项文字不动值。
 * - 三种类型：任意值（一段字）/ 单选（一个选项 id 或空）/ 多选（选项 id 的数组，按选项表次序）。
 * - 同一个模板里字段名不重、同一个字段里选项文字不重，比的是**空白折叠**之后（`fold`）；名字、选项文字不许空。
 * - 改模板不悄悄丢值：删有值的字段 / 选项要先确认（数由后端算，`fetchCardCategoryFieldsImpact`），确认了才清（`droppedFieldValues`
 *   是本地跟着清的那一份，规矩同后端 `card_categories._drop_values`）；不许改类型（删了重建）。
 * - 换分类：同名同类型的字段，值（连同各时间点）搬过去；其余的留着不删、不显示（`carriedFieldValues`，同后端
 *   `cards.carry_field_values`）。
 */
import type { CardCategory, FieldDef, FieldType, FieldValue, Fielded } from "./types";

export const FIELD_TYPE_WORDS: Record<FieldType, string> = { text: "任意值", single: "单选", multi: "多选" };

export type FieldTemplatePreset = {
  name: string;
  fields: { name: string; type: FieldType; options: string[] }[];
};

/**
 * 预设（合同 `contracts/field-template-presets.json`，测试钉着逐字相等；后端 `field_templates.PRESETS` 同一份）。派单第二版「故事线」
 * 一节的三套，选项文字一字不差；「故事卡」CONTROL 定用任意值。套用 = 照这里铸一份新的字段（新 id，`mintPreset`），之后随便改。
 */
export const FIELD_TEMPLATE_PRESETS: readonly FieldTemplatePreset[] = [
  {
    name: "情绪折线",
    fields: [
      { name: "方向", type: "single", options: ["↗ 上行", "↘ 下行", "→ 平"] },
      { name: "作用", type: "single", options: ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"] },
    ],
  },
  {
    name: "期待账",
    fields: [
      { name: "类型", type: "single", options: ["确定", "悬念"] },
      { name: "期待卡", type: "text", options: [] },
      { name: "阶段", type: "single", options: ["埋", "加码", "兑现"] },
      { name: "尺度", type: "single", options: ["短线", "长线"] },
    ],
  },
  {
    name: "单元故事",
    fields: [
      {
        name: "结构",
        type: "single",
        options: ["七步法", "阻碍", "危机", "装B", "探明", "取得", "义举", "好感变化", "受益", "争风吃醋", "发展受阻", "关系危机", "狗粮", "其他"],
      },
      { name: "故事卡", type: "text", options: [] },
    ],
  },
];

/** 空白折叠：首尾去掉、中间连续空白并成一个空格（后端 `fold` 同一个：Python 的 `split()` 和这里的 `\s` 都认全角空格）。 */
export const fold = (text: string): string => text.trim().split(/\s+/).filter((part) => part !== "").join(" ");

/** 照预设铸一份新字段：每个字段、每个选项都是新 id（之后和预设再无关系）。 */
export function mintPreset(preset: FieldTemplatePreset, newId: () => string): FieldDef[] {
  return preset.fields.map((field) => ({
    id: newId(),
    name: field.name,
    type: field.type,
    options: field.options.map((label) => ({ id: newId(), label })),
  }));
}

/**
 * 字段表第一处不合规矩的地方（给作者看的一句话）；合规矩回 `null`。存之前先问它：不合规矩的那一份不发（后端也会 422，这里先拦，
 * 免得一笔注定失败的写入挂在顶栏上）。
 */
export function templateProblem(fields: readonly FieldDef[]): string | null {
  const names = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const name = fold(field.name);
    if (name === "") return `第 ${index + 1} 个字段还没有名字。`;
    if (names.has(name)) return `有两个字段都叫「${name}」。`;
    names.add(name);
    if (field.type === "text") continue;
    const labels = new Set<string>();
    for (const option of field.options) {
      const label = fold(option.label);
      if (label === "") return `「${name}」有一个选项是空的。`;
      if (labels.has(label)) return `「${name}」里有两个选项都是「${label}」。`;
      labels.add(label);
    }
  }
  return null;
}

/** 存库的样子：名字、选项文字去首尾空白；任意值字段 `options` 为空表。 */
export function normalizeTemplate(fields: readonly FieldDef[]): FieldDef[] {
  return fields.map((field) => ({
    id: field.id,
    name: field.name.trim(),
    type: field.type,
    options: field.type === "text" ? [] : field.options.map((option) => ({ id: option.id, label: option.label.trim() })),
  }));
}

export const emptyValue = (type: FieldType): FieldValue => (type === "text" ? "" : type === "multi" ? [] : null);

export const isEmptyValue = (value: FieldValue | undefined): boolean =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** 一个值合不合这个字段（存 id 的那种）：不合回一句人话，合回 `null`。后端 `normalize_value` 同规矩。 */
export function valueProblem(field: FieldDef, value: FieldValue): string | null {
  const ids = field.options.map((option) => option.id);
  if (field.type === "text") return typeof value === "string" ? null : `「${field.name}」要填一段字。`;
  if (field.type === "single") {
    if (value === null) return null;
    return typeof value === "string" && ids.includes(value) ? null : `「${field.name}」只能从选项里选一个。`;
  }
  if (!Array.isArray(value)) return `「${field.name}」要从选项里选。`;
  if (new Set(value).size !== value.length) return `「${field.name}」选了重复的一项。`;
  return value.every((item) => ids.includes(item)) ? null : `「${field.name}」只能从选项里选。`;
}

/** 多选按选项表次序排好（同后端）。别的原样。 */
export function normalizeValue(field: FieldDef, value: FieldValue): FieldValue {
  if (field.type !== "multi" || !Array.isArray(value)) return value;
  return field.options.map((option) => option.id).filter((id) => value.includes(id));
}

export function sameValue(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => item === b[index]);
  return a === b;
}

/** 值换成给人看的字：任意值原样；单选是选项文字（认不出的 id 当没填）；多选是选项文字的数组。 */
export function valueLabels(field: FieldDef, value: FieldValue | undefined): string[] {
  if (value === undefined || value === null) return [];
  const labels = new Map(field.options.map((option) => [option.id, option.label]));
  if (field.type === "text") return typeof value === "string" && value !== "" ? [value] : [];
  if (field.type === "single") return typeof value === "string" && labels.has(value) ? [labels.get(value)!] : [];
  return Array.isArray(value) ? value.filter((item) => labels.has(item)).map((item) => labels.get(item)!) : [];
}

/** 一格显示成一段字：多选用顿号连起来；没填是空串。 */
export const valueDisplay = (field: FieldDef, value: FieldValue | undefined): string => valueLabels(field, value).join("、");

/**
 * 一行看清字段值：「阵营：正派；境界：金丹；标签：甲、乙」。按模板次序，没填的不列；一格都没填是空串。上下文清单里卡的条目用它
 * （后端 `field_templates.summary_line` 同一个拼法，`contracts/context-list-golden.json` 的 `fieldCase` 钉着两边一样）。
 */
export function fieldSummaryLine(fields: readonly FieldDef[], values: Record<string, FieldValue>): string {
  return fields
    .map((field) => [field.name, valueDisplay(field, values[field.id])] as const)
    .filter(([, shown]) => shown !== "")
    .map(([name, shown]) => `${name}：${shown}`)
    .join("；");
}

/** 这一类里叫 `name` 的分类的字段表；未分类、没有这个分类、没写字段都是空表。 */
export function fieldsOfCategory(
  categories: readonly CardCategory[],
  kind: CardCategory["kind"],
  name: string,
): FieldDef[] {
  if (name === "") return [];
  return categories.find((one) => one.kind === kind && one.name === name)?.fields ?? [];
}

type FieldValueMap = Fielded["fieldValues"];

const sameShape = (a: FieldDef, b: FieldDef) => fold(a.name) === fold(b.name) && a.type === b.type;

function carriedValue(from: FieldDef, to: FieldDef, value: FieldValue): FieldValue {
  if (from.type === "text") return value;
  const labelOf = new Map(from.options.map((option) => [option.id, fold(option.label)]));
  const target = new Map(to.options.map((option) => [fold(option.label), option.id]));
  if (from.type === "single") {
    return typeof value === "string" ? target.get(labelOf.get(value) ?? "") ?? null : null;
  }
  const chosen = new Set(
    (Array.isArray(value) ? value : [])
      .map((item) => target.get(labelOf.get(item) ?? ""))
      .filter((item): item is string => item !== undefined),
  );
  return to.options.map((option) => option.id).filter((item) => chosen.has(item));
}

/**
 * 换分类之后卡上的 `fieldValues`（后端 `cards.carry_field_values` 同一条规矩）：新分类里同名（空白折叠）且同类型的字段，旧字段各时间点
 * 的值抄过去（新字段原有的先清掉）；单选 / 多选按选项文字换成新字段的选项 id，对不上的单选成空、多选丢那一项。旧字段的值**一格都不删**。
 */
export function carriedFieldValues(values: FieldValueMap, oldFields: readonly FieldDef[], newFields: readonly FieldDef[]): FieldValueMap {
  const next: FieldValueMap = { ...values };
  for (const from of oldFields) {
    const to = newFields.find((field) => sameShape(field, from));
    if (to === undefined || to.id === from.id) continue;
    const history = values[from.id] ?? {};
    const moved: Record<string, FieldValue> = {};
    for (const [at, value] of Object.entries(history)) {
      const carried = carriedValue(from, to, value);
      // 最初那一份是空值就是没填（同后端：那一行不存）。
      if (at === "" && isEmptyValue(carried)) continue;
      moved[at] = carried;
    }
    if (Object.keys(moved).length === 0) delete next[to.id];
    else next[to.id] = moved;
  }
  return next;
}

/**
 * 换分类时说的那一句要列的格子：旧分类里**这张卡填过**（哪一刻都算）、新分类里又没有同名同类型的那几格。值留着，换回来还在。
 */
export function fieldsLeftBehind(values: FieldValueMap, oldFields: readonly FieldDef[], newFields: readonly FieldDef[]): FieldDef[] {
  return oldFields.filter(
    (from) =>
      !newFields.some((to) => sameShape(to, from)) &&
      Object.values(values[from.id] ?? {}).some((value) => !isEmptyValue(value)),
  );
}

/**
 * 字段表换掉之后卡上的值（确认了「一起清掉」之后本地跟着清的那一份，后端 `card_categories._drop_values` 同一条规矩，合同 `contracts/field-drop.json`
 * 的 `optionDrop`）：删掉的字段，它的值整格删；删掉的选项，多选去掉那一项，那一格因此空了（单选就是那一项）——**最初那一份那一行删掉**（没填），
 * **某个时间点那一行写成这一格的空值**（单选 `null`、多选 `[]`）。
 *
 * ~~时间点那一行也删~~（EXP-BATCH3 单 11 · T8）：卡上一格的规矩是「时间点那一行写空 = 从这一刻起清掉，没有那一行 = 接着用前面的值」——删掉那一行，那一刻起
 * 读回更早的值（境界初始「金丹」、某一刻「元婴」，删掉「元婴」这个选项以后那一刻起读成「金丹」）。
 */
export function droppedFieldValues(values: FieldValueMap, oldFields: readonly FieldDef[], newFields: readonly FieldDef[]): FieldValueMap {
  const kept = new Map(newFields.map((field) => [field.id, field]));
  const next: FieldValueMap = { ...values };
  for (const field of oldFields) {
    const after = kept.get(field.id);
    if (after === undefined) {
      delete next[field.id];
      continue;
    }
    const gone = new Set(field.options.map((option) => option.id).filter((id) => !after.options.some((option) => option.id === id)));
    if (gone.size === 0 || next[field.id] === undefined) continue;
    const history: Record<string, FieldValue> = {};
    /** 那一格空了：最初那一份（`at === ""`）那一行删，某个时间点那一行写空值。 */
    const emptied = (at: string, empty: FieldValue) => {
      if (at !== "") history[at] = empty;
    };
    for (const [at, value] of Object.entries(next[field.id])) {
      if (typeof value === "string" && gone.has(value)) {
        emptied(at, null);
        continue;
      }
      if (Array.isArray(value) && value.some((item) => gone.has(item))) {
        const left = value.filter((item) => !gone.has(item));
        if (left.length === 0) emptied(at, []);
        else history[at] = left;
        continue;
      }
      history[at] = value;
    }
    if (Object.keys(history).length === 0) delete next[field.id];
    else next[field.id] = history;
  }
  return next;
}

// ---------------------------------------------------------------------------
// 计划节点上的值（C2 B 步）：`{字段 id: 值}`，**不随时间**；没填的格子没有键。字段表是节点所在那条线的节点模板（`StoryLine.fields`）。
// ---------------------------------------------------------------------------

/** 节点值那一张表（不随时间）。 */
export type NodeFieldValues = Record<string, FieldValue>;

/**
 * 在一组节点值上改几格：空值 = 删掉那一格，别的格子（连同挪过线、不在现在模板里、留着不显示的那几格）原样。后端
 * `field_templates.merge_values` / `PATCH /plan-nodes/{id}` 的 `fieldValues` 同一条规矩。多选照字段的选项表次序排好要调用的人先做
 * （`normalizeValue`），这里不认识字段。
 */
export function mergeNodeValues(current: NodeFieldValues, changes: NodeFieldValues): NodeFieldValues {
  const next: NodeFieldValues = { ...current };
  for (const [fieldId, value] of Object.entries(changes)) {
    if (isEmptyValue(value)) delete next[fieldId];
    else next[fieldId] = Array.isArray(value) ? [...value] : value;
  }
  return next;
}

/**
 * 节点模板从 `oldFields` 换成 `newFields`，一组节点值会变成什么样（确认了「一起清掉」之后本地跟着清的那一份，后端
 * `field_templates.dropped` 同一条规矩）：删掉的字段那一格没了；删掉的选项，单选那一格没了、多选去掉那一项（去空了那一格也没了）。
 */
export function droppedNodeValues(values: NodeFieldValues, oldFields: readonly FieldDef[], newFields: readonly FieldDef[]): NodeFieldValues {
  const kept = new Map(newFields.map((field) => [field.id, field]));
  const next: NodeFieldValues = { ...values };
  for (const field of oldFields) {
    const after = kept.get(field.id);
    if (after === undefined) {
      delete next[field.id];
      continue;
    }
    const gone = new Set(field.options.map((option) => option.id).filter((id) => !after.options.some((option) => option.id === id)));
    const value = next[field.id];
    if (gone.size === 0 || value === undefined) continue;
    if (typeof value === "string" && gone.has(value)) delete next[field.id];
    else if (Array.isArray(value) && value.some((item) => gone.has(item))) {
      const left = value.filter((item) => !gone.has(item));
      if (left.length === 0) delete next[field.id];
      else next[field.id] = left;
    }
  }
  return next;
}

/**
 * 节点的一枚小标签（计划页大纲那一行，作者看过的样子 `└ 超市里的九条怜  [↘] [铺垫]`）：单选 / 多选每个选中的选项一枚（`option`，选项
 * 文字），任意值一枚淡色短签（`text`，长了截断、悬停看全是画的那一侧的事）。按模板次序、多选按选项表次序；没填的格子不画。
 */
export type NodeFieldTag = { fieldId: string; name: string; kind: "option" | "text"; text: string };

export function nodeFieldTags(fields: readonly FieldDef[], values: NodeFieldValues): NodeFieldTag[] {
  return fields.flatMap((field) =>
    valueLabels(field, values[field.id]).map((text) => ({
      fieldId: field.id,
      name: field.name,
      kind: field.type === "text" ? ("text" as const) : ("option" as const),
      text,
    })),
  );
}
