import { CATEGORY_FIELD_KEY_PREFIX, REMOVED, type Fields } from "./changeList";
import type { LiveFaint, LiveLayer } from "./liveShadow";
import type { LiveTarget } from "./liveTarget";

/**
 * live mode 在世界观左栏「分类」那一段要的那几样（设定卡分类那五类提议，`card_category.*`，D，作者 10-14）：列表那一行的红影绿影走
 * `liveShadow.ts` 那一份（`liveShadowOf` 的 `cardCategories` 那一组），这里只把**中间那一块**（`CategoryEditor`）要的问成它要的形状——同
 * `outline/liveOutline.ts` 之于大纲那一行。
 *
 * 认法只看落点和那几格（同 `liveShadow.ts` 抬头那一条，不认 kind 的名字）：落在分类那一段（`settingView: "category"`）、`subject` 是这个分类；
 * 原地改的（两头都没有位置）看判定层给的是名字那一格、字段表那几行（`categoryField:…`），还是一整块字（`value`，带 `cell`）；只有原位置是删、
 * 只有新位置是新建。
 */

/** 中间那一块上一处改动（还没说浅不浅）。 */
type CategoryChange =
  /** 改名：分类名那一格前后。 */
  | { of: "name"; before: string; after: string }
  /** 改描述 / 正文模板：那一整块字的前后，画在那一框的位置上。 */
  | { of: "text"; cell: "description" | "template"; before: string; after: string }
  /** 改字段表：一个字段一行（加的 `before` 空、删的 `removed`），会清掉值时那一句（判定层「采纳后」那一行），没有是 `null`。 */
  | { of: "fields"; rows: readonly LiveCategoryFieldRow[]; note: string | null }
  /** 删这个分类。 */
  | { of: "remove" };

/** 中间那一块上一处改动。`faint` 为真 = 本轮已经走过的那几处之一（画浅）。 */
export type LiveCategoryChange = LiveFaint & CategoryChange;

export type LiveCategoryFieldRow = { key: string; label: string; before: string; after: string; removed: boolean };

/** 新建的那一个分类（还不在书里）：判定层那几行给人看的字，中间那一块照它画一份绿的。 */
export type LiveCategoryAdd = LiveFaint & {
  id: string;
  name: string;
  /** 「概念分类」「关系分类」。 */
  kind: string;
  description: string;
  template: string;
  /** 字段表一行（「境界（单选：练气、金丹）；阵营（任意值）」），没有字段是空串。 */
  fields: string;
};

/** 落在分类那一段上的那几层。 */
function onCategories(layers: readonly LiveLayer[]): LiveLayer[] {
  return layers.filter((layer) => {
    const place = layer.target.place;
    return place.page === "world" && place.worldPane === "setting" && place.settingView === "category";
  });
}

const valueOf = (fields: Fields, key: string): string => fields[key]?.value ?? "";

/** 一层在这个分类身上是哪一种改动；不是改它的（或者是挪它——挪动只画在左栏那一列上）回 `null`。 */
function changeOf(target: LiveTarget, categoryId: string): CategoryChange | null {
  const paint = target.paint;
  if (paint.of === "value") {
    if (paint.subject !== categoryId || paint.cell === undefined) return null;
    return { of: "text", cell: paint.cell, before: paint.before, after: paint.after };
  }
  if (paint.of !== "fields" || paint.subject !== categoryId) return null;
  if (paint.from !== null && paint.to === null) return { of: "remove" };
  if (paint.from !== null || paint.to !== null) return null;
  if (paint.before.name !== undefined && paint.after.name !== undefined) {
    return { of: "name", before: valueOf(paint.before, "name"), after: valueOf(paint.after, "name") };
  }
  const keys = Object.keys(paint.after).filter((key) => key.startsWith(CATEGORY_FIELD_KEY_PREFIX) || key === "fields");
  if (keys.length === 0) return null;
  return {
    of: "fields",
    rows: keys.map((key) => {
      const removed = paint.before[key] !== undefined && paint.after[key].value === REMOVED;
      return {
        key,
        label: paint.after[key].label,
        before: valueOf(paint.before, key),
        after: removed ? "" : valueOf(paint.after, key),
        removed,
      };
    }),
    note: paint.after["impact"]?.value ?? null,
  };
}

/**
 * 画着的那几层里，改这个分类的每一处（一种一处：名字、描述、正文模板、字段表、删除各至多一处）。同一种落在几层里时**正看着的那一层优先**，其次才
 * 是浅的里面最后那一条（同 `liveShadow.ts` 的 `pickLayer`：判据是 `faint` 不是先后，作者退回去看时当前那一层不在末尾）。
 */
export function liveCategoryChanges(layers: readonly LiveLayer[], categoryId: string): readonly LiveCategoryChange[] {
  const picked = new Map<string, LiveCategoryChange>();
  for (const layer of onCategories(layers)) {
    const change = changeOf(layer.target, categoryId);
    if (change === null) continue;
    const slot = change.of === "text" ? `text:${change.cell}` : change.of;
    const held = picked.get(slot);
    if (held !== undefined && !held.faint && layer.faint) continue;
    picked.set(slot, { ...change, faint: layer.faint });
  }
  return [...picked.values()];
}

/**
 * 画着的那几层里，新建的那一个分类（按它提议里铸好的 id 找，`LiveGhost.newId` 同一个）。找不到（这一条不在层里了：退出 live、放弃了、采纳了）回
 * `null`——中间那一块那一份绿的只由屏幕上画没画着它说了算，影子一收就退回作者原来打开的那一个（同大纲页单编那一篇新卷，`liveAddOf`）。
 */
export function liveCategoryAddOf(layers: readonly LiveLayer[], categoryId: string | null): LiveCategoryAdd | null {
  if (categoryId === null) return null;
  let found: LiveCategoryAdd | null = null;
  for (const layer of onCategories(layers)) {
    const paint = layer.target.paint;
    if (paint.of !== "fields" || paint.subject !== categoryId || paint.from !== null || paint.to?.in !== "cardCategories") continue;
    const add: LiveCategoryAdd = {
      id: categoryId,
      name: valueOf(paint.after, "name"),
      kind: valueOf(paint.after, "cardKind"),
      description: valueOf(paint.after, "description"),
      template: valueOf(paint.after, "template"),
      fields: valueOf(paint.after, "fields"),
      faint: layer.faint,
    };
    if (!layer.faint) return add;
    found = add;
  }
  return found;
}
