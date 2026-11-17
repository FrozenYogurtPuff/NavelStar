import type { CardRef } from "../cardRef";
import type { NavPoint } from "../session";
import type { Work } from "../types";
import type { TabPlace } from "./tabModel";

/**
 * 标签 ⇄ 浮窗那一层的换算（第三期，作者 11-16 定：「全部都做、设置不做；正文用现有章卡」；`worker-out/tabs-fe/design-3.md`）。纯函数，不碰 React、不碰两份 store。
 */

/**
 * 一个标签拖到中间松手变成什么：
 * - `card`：正文（那一章）→ 那一章的章卡（作者定的「用现有章卡」）；设定卡（一张卡 / 一条关系）→ 那张卡；参考资料（一份）→ 那张卡。
 * - `page`：整页搬进浮窗（协作、历史、时序图、大纲、时间轴、故事线；设定卡 / 参考资料还没选卡的总览那一页）。
 * - `none`：不行（设置——作者定的「设置不做」；调试——同设置，design-3「设置、调试：不能拖成浮窗」，合调试页时补的；空书里还没有章的正文）。
 */
export type FloatForm = { readonly kind: "card"; readonly card: CardRef } | { readonly kind: "page" } | { readonly kind: "none" };

export function floatFormOf(place: TabPlace): FloatForm {
  const target = place.target;
  switch (place.kind) {
    case "write":
      return target === null ? { kind: "none" } : { kind: "card", card: { kind: "chapter", id: target } };
    case "setting":
      if (target?.startsWith("concept:") === true) return { kind: "card", card: { kind: "concept", id: target.slice("concept:".length) } };
      if (target?.startsWith("relation:") === true) return { kind: "card", card: { kind: "relation", id: target.slice("relation:".length) } };
      return { kind: "page" };
    case "material":
      return target === null ? { kind: "page" } : { kind: "card", card: { kind: "material", id: target } };
    case "settings":
    case "debug":
      return { kind: "none" };
    case "tree":
    case "volumes":
    case "timeline":
    case "chronology":
    case "history":
    case "collab":
      return { kind: "page" };
  }
}

/**
 * 浮窗里一张卡拖回标签栏换成哪一页（单子第 6 节「浮窗拖到标签栏上松手：变回标签」）：章 → 正文那一章；设定卡 / 关系 → 设定卡那一张；参考资料 → 那一份；章纲 / 卷 → 大纲；
 * 故事线 / 计划节点 → 故事线；时间点 → 时间轴；节拍 → 它那一章的正文。**笔记**（单子「笔记浮窗不支持」）、**写作守则**（在设置里，设置不做）是 `null`：拖不进标签栏。
 * 那一样书里已经没了（节拍找不到它那一章）也是 `null`。
 */
export function placeOfCard(card: CardRef, work: Work): TabPlace | null {
  switch (card.kind) {
    case "chapter":
      return { kind: "write", target: card.id };
    case "concept":
      return { kind: "setting", target: `concept:${card.id}` };
    case "relation":
      return { kind: "setting", target: `relation:${card.id}` };
    case "material":
      return { kind: "material", target: card.id };
    case "chapterOutline":
    case "volume":
      return { kind: "volumes", target: null };
    case "line":
    case "planNode":
      return { kind: "tree", target: null };
    case "timeNode":
      return { kind: "timeline", target: null };
    case "beat": {
      const chapter = work.chapters.find((one) => one.beats.some((beat) => beat.id === card.id));
      return chapter === undefined ? null : { kind: "write", target: chapter.id };
    }
    case "note":
    case "writingRule":
      return null;
  }
}

/**
 * 卡换成整书那几页时，那一页落在这张卡上（导航里那几格）：故事线 → 选中那条线；计划节点 → 选中那个节点；节拍 → 那一节拍；时间点 → 时间轴上选中它
 * （`timelineNodeOverride`，同时间轴上点一行）。章纲 / 卷：大纲页认不出「落在哪一章」那一格（~~`planFocusId`~~ 是故事线那棵树钻到哪一层，不是大纲），落在大纲页上就是。
 * 别的不用（地方本身就说清了）。
 */
export function navOfCard(card: CardRef): Partial<NavPoint> {
  switch (card.kind) {
    case "line":
      return { lineId: card.id };
    case "planNode":
      return { nodeId: card.id };
    case "beat":
      return { beatId: card.id };
    case "timeNode":
      return { timelineNodeOverride: card.id };
    default:
      return {};
  }
}
