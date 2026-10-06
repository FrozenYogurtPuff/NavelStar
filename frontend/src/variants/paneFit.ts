import { MIN_VISIBLE_CENTER_WIDTH } from "../appearance";
import type { PlanPane } from "../types";

/**
 * 故事计划、世界观那几块**按自己拿到的宽度排**（作者 2026-10-01：「故事线、大纲、时间轴、时序图在侧边栏的时候，没有考虑过被压缩到
 * 较小比例的情况」；CONTROL 定：按这一块的宽度排、窄了换紧凑摆法、窄到放不下再糊）。
 *
 * ## 「这一块」是哪一块
 *
 * 每个视图里**换过位置会去右边那一格的那一块**：故事线是主列 + 详情，大纲是总览 / 章纲卷纲单编，时间轴是详情，时序图是整块，世界观
 * 总览是设定卡 / 资料卡那一块。这一页自己的左栏（故事线 208——~~272~~，2026-10-06 换成大纲后左栏只剩线胶囊；卷与章 232、时间点清单
 * 320、世界观清单 340）**不算**——换过位置时它
 * 留在最左边，宽度一个像素不变；没换时它也照旧那么宽，挤的是右边剩下的。所以同一个视图不管在中间还是在右边那一格，量的是同一块、
 * 窄到同一个数换同一种摆法、糊在同一个数上。
 *
 * ## 怎么量
 *
 * - **排版用容器查询**（`PANE_FIT_CLASS` 里的 `@container`，里面的元素写 `@min-[…]:` / `@max-[…]:`），量的是这一块，**不是窗口**。
 *   拖线时每一帧都跟着变，不重画一个 React 组件。容器查询只能问祖先，所以那一块自己是容器、它的孩子才分档摆。
 * - **糊不糊用 `ResizeObserver`**（`useSqueezeGuard`，`centerSqueeze.ts`）：窄过下面这几个数就盖模糊、`inert`，内容不卸。没换位置时
 *   盖的是整个中间那一格（连左栏一起，同上一单的规矩：中间那一格糊就整格糊），换过位置盖的是右边那一格。
 *
 * ## 「再窄就没法用」的数
 *
 * 都是这一块（不算左栏）的宽度。没换位置时，中间那一格糊上的宽度 = 左栏 + 这个数（见各自注释）。
 */

/**
 * 故事线：主列（大纲）+ 详情。~~主列里节点那一条链本来就自己横着滚（链上一张卡 220 宽），再窄第一张卡就露不全~~（横向卡片 2026-10-06
 * 换成大纲取消了）；大纲的工具条窄了折行，四层缩进之后标题框还剩十来个字宽；详情的字段、「对应正文」那一行的跳转 / 删除按钮在这个宽度
 * 下还整颗看得见。没换位置时中间那一格要 208 + 320 = 528。
 */
export const STORY_LINE_MIN_WIDTH = 320;
/**
 * 故事线主列和详情**并排**要多宽：主列至少 352（~~放得下链上一张整卡~~；大纲照旧用这个数：工具条一行放得下、三层缩进后标题还有二十来
 * 个字宽）+ 详情 348。窄过它详情排到主列下面（类名里的 `@min-[700px]:` 就是这个数——Tailwind 的类名得是字面量，写不成变量）。
 */
export const STORY_LINE_SIDE_BY_SIDE_WIDTH = 700;
/** 大纲总览：卷、章纲的卡片和编辑框竖着排，没有横着的东西。没换位置时 232 + 280 = 512。 */
export const OUTLINE_MIN_WIDTH = 280;
/** 时间轴：详情那一栏，各格本来就是竖着排的。没换位置时 320 + 280 = 600（时间点清单那一列不动）。 */
export const TIMELINE_MIN_WIDTH = 280;
/**
 * 时序图：图左边那一条时间轴标签就占 168，再给图至少两列（一列最窄 84）——再窄图上一列都看不全，图自己的滚动区只剩一条缝。图本身在
 * 自己的滚动区里横着滚，工具条、图例窄了折行。没有左栏，没换位置时中间那一格也是 360。
 */
export const CHRONOLOGY_MIN_WIDTH = 360;
/**
 * 世界观总览：设定卡 / 关系卡 / 资料卡。卡最上面那条版本轴两头各一颗 32 的按钮，中间至少要露出两个时间点（一个 84）——再窄只剩
 * 一个，轴就只能靠两头的按钮一格一格挪。登场 / 退场那一格这时已经排到标题下面、整行宽。没换位置时 340 + 300 = 640。
 */
export const WORLD_OVERVIEW_MIN_WIDTH = 300;
/**
 * 正文类编辑器：章纲 / 卷纲单编、参考资料正文单编，和创作页正文是**同一个编辑器**（`PlainTextManuscript`，同样的 `px-14`、同一份字号），
 * 所以同一个数：一行至少二十个字（`MIN_VISIBLE_CENTER_WIDTH`）。大纲单编没换位置时中间那一格要 232 + 520 = 752。
 */
export const DOCUMENT_MIN_WIDTH = MIN_VISIBLE_CENTER_WIDTH;

/** 故事计划页此刻那一个视图「再窄就没法用」的数。大纲开着单编时是正文类编辑器那个数。 */
export function planPaneMinWidth(pane: PlanPane, outlineDocumentOpen: boolean): number {
  switch (pane) {
    case "tree":
      return STORY_LINE_MIN_WIDTH;
    case "volumes":
      return outlineDocumentOpen ? DOCUMENT_MIN_WIDTH : OUTLINE_MIN_WIDTH;
    case "timeline":
      return TIMELINE_MIN_WIDTH;
    case "chronology":
      return CHRONOLOGY_MIN_WIDTH;
  }
}

/**
 * 「这一块」那个元素身上的类：容器查询的容器（里面的元素按它的宽度分档）；自己是一列 flex，里面那一块填满它；横向不出界（窄了换摆法，
 * 不横滚）。没换位置时它是那一页网格 / flex 里的一格，换过位置时它填满右边那一格。
 */
export const PANE_FIT_CLASS = "@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden";
