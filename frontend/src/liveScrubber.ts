import { chapterLabel } from "./model";
import type { LivePlace } from "./liveTarget";
import type { Work } from "./types";

/**
 * live 胶囊的拖动条（作者 09-26：「hover 在 1/27 上下方出现一个滚动条，可以拖拽滚动条快速切换条目，到每个章节的部分要有一定吸附和
 * 阻尼感但是不宜过高」）。这里只有两件纯算的事：队列怎么按章分段、拖到横向哪一处落在第几条。画和指针在 `LiveHead.tsx`（~~`LiveCapsule.tsx`~~，2026-10-05 胶囊并进 live 卡的抬头）。
 */

/** 一条落在哪一章（或哪一栏）。`key` 用来认「挨着的是不是同一章」，`label` 给作者看。 */
export type LiveSection = { readonly key: string; readonly label: string };

/**
 * 一条的落点归哪一段。**同一章的正文、节拍、章的结构类算一段**（都落在创作页那一章）；不在哪一章里的按它落的那一栏分（大纲、故事线、
 * 时间轴、设定卡、参考资料、写作守则）。
 *
 * **落在故事计划·大纲的一律是「大纲」那一段**：章纲修改、卷纲修改、卷的结构类、总览。~~章纲算那一章（章纲落在大纲那一格，也还是那
 * 一章）、卷纲和卷那几类按那一卷~~——作者 2026-09-26：「现在大纲修改在滚动条中没有被正确聚类为大纲，而是分开的，并且显示的是章节
 * 名字」。作者看这条拖动条认的是「在哪儿看」：几条章纲都是在大纲那一格里看的，按章拆开、写章名，就像是散在各章正文里。
 */
export function sectionOf(place: LivePlace, work: Work): LiveSection {
  const chapter = (id: string): LiveSection => ({ key: `chapter:${id}`, label: chapterLabel(work, id) });
  switch (place.page) {
    case "write":
      return place.chapterId === null ? { key: "write", label: "正文" } : chapter(place.chapterId);
    case "plan":
      // 大纲那一格：章纲 / 卷纲 / 卷那几类 / 总览都是这一段（见上面）。
      if (place.planPane === "volumes") return { key: "plan:volumes", label: "大纲" };
      if (place.planPane === "tree") return { key: "plan:tree", label: "故事线" };
      return { key: "plan:timeline", label: "时间轴" };
    case "world":
      return place.worldPane === "setting"
        ? { key: "world:setting", label: "设定卡" }
        : { key: "world:material", label: "参考资料" };
    case "settings":
      return { key: "settings", label: "写作守则" };
    // 笔记（G 单）：都在浮窗里看，一段。
    case "notes":
      return { key: "notes", label: "笔记" };
    // 书名（F 单）：顶栏那一格，一段。
    case "title":
      return { key: "title", label: "书名" };
  }
}

/** 一段：队列里 `[start, end)` 那几条，都落在同一章（或同一栏）。 */
export type ScrubSegment = { readonly start: number; readonly end: number; readonly section: LiveSection | null };

/**
 * 按队列原本的次序，把**挨着的**同一章并成一段——不重排：队列的次序就是「第几处」，挪动了胶囊上的数就对不上卡片。
 *
 * 画不出来的那几条（定位不住、已放弃……，`section` 是 `null`）跟着前一条那一段；打头就是它们的，跟着后面第一条认得出的。一条都认不出
 * 就是一整段。
 */
export function scrubSegments(sections: readonly (LiveSection | null)[]): ScrubSegment[] {
  const firstKnown = sections.find((one) => one !== null) ?? null;
  const segments: { start: number; end: number; section: LiveSection | null }[] = [];
  let held: LiveSection | null = firstKnown;
  sections.forEach((one, index) => {
    const section = one ?? held;
    held = section;
    const last = segments[segments.length - 1];
    if (last !== undefined && last.section?.key === section?.key) {
      last.end = index + 1;
      return;
    }
    segments.push({ start: index, end: index + 1, section });
  });
  return segments;
}

/*
  吸附与阻尼（作者：「到每个章节的部分要有一定吸附和阻尼感但是不宜过高」）。章首是一个**轻的卡位**：

  - 吸附：章首那一格的范围两边各宽出一点——滑块离它不远时就落在章首那一条上（从前一章拖过来、快到时，或者刚拖过一点点时）。
  - 阻尼：已经停在章首时，要离开它得再多拖一点。

  都按一格的宽度算，再各设一个像素上限：条目多时一格只有十来个像素，按比例；条目少时一格很宽，按比例会宽出二三十个像素，那就「过高」了
  （拖出去一大截还拽着）——上限压住它。一格 12px（二十七条摆在 320px 的条上）时吸附 3.6px、阻尼 2.4px；一格 60px 时吸附、阻尼都顶到上限
  6px / 4px。只看位置、不看速度，快速拖过去时每一下都照位置落，不卡手。

  两章的章首挨着（前一章只有一条）时两边的宽出会叠在一起：叠住的那一截归「陷得更深」的那一个章首（离它的边界更远）。
*/
/** 吸附：章首那一格两边各宽出多少（按一格的比例）。 */
export const SCRUB_SNAP_CELLS = 0.3;
/** 吸附的像素上限。 */
export const SCRUB_SNAP_MAX_PX = 6;
/** 阻尼：停在章首时，离开要再多拖多少（按一格的比例）。 */
export const SCRUB_DAMP_CELLS = 0.2;
/** 阻尼的像素上限。 */
export const SCRUB_DAMP_MAX_PX = 4;

/**
 * 拖到横向 `x`（从条的左端量起）落在第几条（从 0 数）。`from` 是此刻停在第几条（没停在哪一条是 -1），阻尼按它算。`starts` 是各段的
 * 第一条（`scrubSegments` 的 `start`，含 0）。
 */
export function scrubIndexAt({
  x,
  width,
  total,
  starts,
  from,
}: {
  x: number;
  width: number;
  total: number;
  starts: readonly number[];
  from: number;
}): number {
  if (total <= 1 || width <= 0) return 0;
  const cell = width / total;
  // 连续的「第几条」：第 i 格的正中是 i。
  const p = Math.min(Math.max(x / cell - 0.5, -0.5), total - 0.5);
  let index = Math.min(Math.max(Math.round(p), 0), total - 1);
  const snap = Math.min(SCRUB_SNAP_CELLS * cell, SCRUB_SNAP_MAX_PX) / cell;
  const damp = Math.min(SCRUB_DAMP_CELLS * cell, SCRUB_DAMP_MAX_PX) / cell;
  let deepest = 0;
  for (const start of starts) {
    // 负数 = 落在这个章首（连同宽出的那一截）里面，越负陷得越深。
    const slack = Math.abs(p - start) - (0.5 + snap + (from === start ? damp : 0));
    if (slack < deepest) {
      deepest = slack;
      index = start;
    }
  }
  return index;
}
