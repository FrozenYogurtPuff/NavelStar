import { chapterHeading, noteTitle, relationLabel, UNNAMED_CHAPTER } from "../model";
import type { NavPoint } from "../session";
import type { Work } from "../types";
import { collabTarget, type Tab, type TabKind, type TabPlace } from "./tabModel";

/**
 * 标签页和会话里那一份导航之间的翻译（作者 11-15 批，单子 order-tabs 第 1 节）：此刻的导航是哪一个「地方」（`placeOfNav`），一个地方摆成导航是什么样
 * （`navForPlace`），标签上写什么、画哪一颗图标（`tabTitle` / `TAB_GLYPH`），存着的标签读回来时那个东西还在不在（`placeExists`）。
 */

export { InTabsContext, useInTabs } from "./inTabs";

/**
 * 此刻的导航是哪一个地方。历史页按「当前标签」认（历史 · 全书和历史 · 单项都是 `page: "history"`，哪一项由打开它的那一笔决定，`current` 是历史那一种
 * 就照它的 `target`）。
 */
/** 认地方要的那几格（会话本身就带着这几格，可以直接递会话进来）。 */
export type NavPlaceFields = Pick<NavPoint, "page" | "chapterId" | "planPane" | "worldPane" | "settingView" | "relationId" | "conceptId" | "materialId">;

export function placeOfNav(nav: NavPlaceFields, current: Tab | null): TabPlace {
  switch (nav.page) {
    case "write":
      return { kind: "write", target: nav.chapterId };
    case "plan":
      return { kind: nav.planPane, target: null };
    case "world": {
      if (nav.worldPane === "material") return { kind: "material", target: nav.materialId };
      if (nav.settingView === "relation") return { kind: "setting", target: nav.relationId === null ? null : `relation:${nav.relationId}` };
      if (nav.settingView === "concept") return { kind: "setting", target: nav.conceptId === null ? null : `concept:${nav.conceptId}` };
      return { kind: "setting", target: null };
    }
    case "history":
      return { kind: "history", target: current?.kind === "history" ? current.target : null };
    case "settings":
      return { kind: "settings", target: null };
    case "debug":
      return { kind: "debug", target: null };
  }
}

/** 一个地方摆成导航（`base` 是此刻那一份，别的格照旧）：给还没有快照的标签用（新读回来的、刚开的）。 */
export function navForPlace(base: NavPoint, place: TabPlace): NavPoint {
  const target = place.target;
  switch (place.kind) {
    case "write":
      return { ...base, surface: "write", page: "write", chapterId: target ?? base.chapterId, beatId: target === base.chapterId ? base.beatId : null, manuscript: null };
    case "tree":
    case "volumes":
    case "timeline":
    case "chronology":
      return { ...base, surface: "plan", page: "plan", planPane: place.kind, manuscript: null };
    case "setting": {
      const world = { ...base, surface: "world" as const, page: "world" as const, worldPane: "setting" as const, manuscript: null };
      if (target?.startsWith("relation:") === true) return { ...world, settingView: "relation", relationId: target.slice("relation:".length) };
      if (target?.startsWith("concept:") === true) return { ...world, settingView: "concept", conceptId: target.slice("concept:".length) };
      /*
        没指哪一张（标签栏 [+]「设定卡」开的列表页，单子 order-1119-layout-text D 第 5 条「没有选中哪一张」）：选中那一格清掉，那一页照旧画第一张。~~`world` 原样~~：
        接着会话里上一张卡，摆上去那一拍认成「那一张」，这个标签当场就被改指过去（那张卡别处开着还会弹小列表）。
      */
      return { ...world, settingView: world.settingView === "relation" ? "concept" : world.settingView, conceptId: null, relationId: null };
    }
    case "material":
      // 没指哪一份（[+]「参考资料」开的列表页）同上：不接会话里上一份（~~`target ?? base.materialId`~~）。
      return { ...base, surface: "world", page: "world", worldPane: "material", materialId: target, manuscript: null };
    case "history":
      return { ...base, page: "history", manuscript: null };
    case "settings":
      return { ...base, page: "settings", settingsCategory: base.settingsCategory ?? "model", manuscript: null };
    case "debug":
      return { ...base, page: "debug", manuscript: null };
    case "collab":
      return base;
  }
}

const PLAN_FIELDS = ["surface", "page", "planPane", "lineId", "nodeId", "planFocusId", "timelineNodeOverride"] as const;
/**
 * 每一种页自己的那几格：切到一个标签时只摆回这几格（`navOnSwitch`）。别的几格是别的页的样子（例：故事线上选中的节点、设定卡那一边的时间），归开着那一页的
 * 标签管，不跟着这个标签回到它上一次看到的那一份——不然切回正文，故事线上刚选的那个节点就被正文标签的旧快照盖回去（`float-context.test`「回创作页，它走」）。
 */
const OWN_FIELDS: Record<TabKind, readonly (keyof NavPoint)[]> = {
  write: ["surface", "page", "chapterId", "paragraph", "beatId", "manuscript"],
  tree: PLAN_FIELDS,
  volumes: PLAN_FIELDS,
  timeline: PLAN_FIELDS,
  chronology: PLAN_FIELDS,
  setting: ["surface", "page", "worldPane", "settingView", "conceptId", "relationId", "cardCategoryId", "worldTimeOverride"],
  material: ["surface", "page", "worldPane", "materialId"],
  // 历史、设置、调试不换 `surface`（会话里那一格是「进来之前那一页」，见 `session.tsx` 的 `setPage`）。
  history: ["page"],
  settings: ["page", "settingsCategory"],
  debug: ["page"],
  collab: [],
};

/** 切到一个标签：会话此刻那一份（`now`），换上这个标签记着的那一份（`held`）里属于它这一种页的那几格（`OWN_FIELDS`）。 */
export function navOnSwitch(now: NavPoint, held: NavPoint, kind: TabKind): NavPoint {
  const next: Record<string, unknown> = { ...now, manuscript: null };
  for (const field of OWN_FIELDS[kind]) next[field] = held[field];
  return next as NavPoint;
}

/** 标签上那颗图标：同图标栏那一颗（协作是「智能体 · 协作」那一颗）。 */
export const TAB_GLYPH: Record<TabKind, string> = {
  write: "railWrite",
  tree: "railLines",
  volumes: "railOutline",
  timeline: "railTimeline",
  chronology: "railChart",
  setting: "railCards",
  material: "railBook",
  history: "railHistory",
  settings: "railSliders",
  debug: "railDebug",
  collab: "railBot",
};

const PAGE_TITLE: Record<TabKind, string> = {
  write: "正文",
  tree: "故事线",
  volumes: "大纲",
  timeline: "时间轴",
  chronology: "时序图",
  setting: "设定卡",
  material: "参考资料",
  history: "历史",
  settings: "设置",
  debug: "调试",
  collab: "协作",
};

/** 历史 · 单项的 `target`（`kind:id`）对到那一样的名字；认不出就是 `null`。 */
function historyItemName(work: Work, target: string): string | null {
  const at = target.indexOf(":");
  const kind = target.slice(0, at);
  const id = target.slice(at + 1);
  if (kind === "chapter") return chapterTitleWithNumber(work, id);
  if (kind === "concept") return work.concepts.find((card) => card.id === id)?.title ?? null;
  if (kind === "relation") {
    const relation = work.relations.find((card) => card.id === id);
    return relation === undefined ? null : relationLabel(work, relation);
  }
  if (kind === "material") return work.materials.find((one) => one.id === id)?.title ?? null;
  if (kind === "planNode") return work.nodes.find((node) => node.id === id)?.title ?? null;
  if (kind === "timeNode") return work.timeNodes.find((node) => node.id === id)?.title ?? null;
  if (kind === "volume") return work.volumes.find((volume) => volume.id === id)?.title ?? null;
  if (kind === "chapterOutline") {
    const chapter = chapterTitleWithNumber(work, id);
    return chapter === null ? null : `${chapter} · 章纲`;
  }
  if (kind === "beat") return work.chapters.flatMap((chapter) => chapter.beats).find((beat) => beat.id === id)?.title ?? null;
  if (kind === "storyLine") return work.lines.find((line) => line.id === id)?.title ?? null;
  if (kind === "note") {
    const note = (work.notes ?? []).find((one) => one.id === id);
    return note === undefined ? null : noteTitle(note.body);
  }
  if (kind === "cardCategory") return (work.cardCategories ?? []).find((one) => one.id === id)?.name ?? null;
  if (kind === "work") return "全书";
  // 别的几种（笔记文件夹、写作守则）没有在标签上叫得出来的名字：照「这一项」写，读回来时不跳过。
  return "这一项";
}

function chapterTitleWithNumber(work: Work, id: string): string | null {
  if (!work.chapters.some((chapter) => chapter.id === id)) return null;
  const { number, name } = chapterHeading(work, id);
  return `${number} ${name === "" ? UNNAMED_CHAPTER : name}`.trim();
}

/**
 * 标签上写什么（单子第 1 节「标签上写什么」+ 补「标签页章节名开头写个数字吧」）：
 * - 正文「章号 + 章名」（`number` / `name` 分开交，变窄时先截章名、章号一直留着；号同章树那一列，全书连着数）；
 * - 设定卡写卡名、关系写「沈砚 → 程录事」、参考资料写标题、整书视图写页名、历史 · 单项写「历史 · 名字」；
 * - 协作（第二期，单子 5.1）：主页写「协作」、一条对话写第一轮问的那句（`label`，标签自己记着；还没读到写「对话」）、还没建的新对话写「新对话」。
 */
export function tabTitle(work: Work, place: TabPlace & { label?: string }): { number: string; name: string } {
  const target = place.target;
  if (place.kind === "collab") {
    const collab = collabTarget(place);
    if (collab?.kind === "thread") return { number: "", name: place.label !== undefined && place.label.trim() !== "" ? place.label : "对话" };
    if (collab?.kind === "draft") return { number: "", name: "新对话" };
    return { number: "", name: PAGE_TITLE.collab };
  }
  if (place.kind === "write") {
    if (target === null) return { number: "", name: PAGE_TITLE.write };
    if (!work.chapters.some((chapter) => chapter.id === target)) return { number: "", name: "已删除的章" };
    const { number, name } = chapterHeading(work, target);
    return { number, name: name === "" ? UNNAMED_CHAPTER : name };
  }
  if (place.kind === "setting" && target !== null) {
    if (target.startsWith("relation:")) {
      const relation = work.relations.find((card) => card.id === target.slice("relation:".length));
      if (relation === undefined) return { number: "", name: PAGE_TITLE.setting };
      const a = work.concepts.find((card) => card.id === relation.aId)?.title ?? "已失效的概念";
      const b = work.concepts.find((card) => card.id === relation.bId)?.title ?? "已失效的概念";
      return { number: "", name: `${a} ${relation.directed ? "→" : "—"} ${b}` };
    }
    const card = work.concepts.find((one) => one.id === target.slice("concept:".length));
    return { number: "", name: card === undefined ? PAGE_TITLE.setting : card.title.trim() === "" ? "未命名设定" : card.title };
  }
  if (place.kind === "material" && target !== null) {
    const material = work.materials.find((one) => one.id === target);
    return { number: "", name: material === undefined ? PAGE_TITLE.material : material.title.trim() === "" ? "未命名资料" : material.title };
  }
  if (place.kind === "history") {
    // 全书那一份叫「历史」（~~「历史 · 全书」~~：历史页里有一颗叫「全书」的分页签，读屏名按子串认会撞）。
    if (target === null) return { number: "", name: "历史" };
    return { number: "", name: `历史 · ${historyItemName(work, target) ?? "已删除的一项"}` };
  }
  return { number: "", name: PAGE_TITLE[place.kind] };
}

/** 标签上那一整句（悬停、「⌄」列表、读屏名）。 */
export function tabFullTitle(work: Work, place: TabPlace & { label?: string }): string {
  const { number, name } = tabTitle(work, place);
  return number === "" ? name : `${number} ${name}`;
}

/** 存着的标签读回来时那个东西还在不在（单子第 1 节「书里已经删掉的章 / 卡对应的标签，恢复时跳过」）。 */
export function placeExists(work: Work, place: TabPlace): boolean {
  const target = place.target;
  if (target === null) return true;
  switch (place.kind) {
    case "write":
      return work.chapters.some((chapter) => chapter.id === target);
    case "setting":
      if (target.startsWith("relation:")) return work.relations.some((card) => card.id === target.slice("relation:".length));
      return work.concepts.some((card) => card.id === target.slice("concept:".length));
    case "material":
      return work.materials.some((one) => one.id === target);
    case "history":
      return historyItemName(work, target) !== null;
    default:
      return true;
  }
}
