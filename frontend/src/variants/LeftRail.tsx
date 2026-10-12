import type { ComponentPropsWithoutRef } from "react";
import { railWidth, useLeftWidth } from "../appearance";
import { ResizeHandle } from "./ResizeHandle";

/**
 * 能拖宽的左栏：创作页的章树、故事计划的故事线 / 卷与章 / 时间轴那几栏、世界观的清单（总览、单编各一处）**共用一个宽度**
 * （`appearance.leftWidth`）和同一条拖动边（`ResizeHandle side="left"`）。作者 10-12：「故事计划的系列页面中，左侧栏不像创作页中的左侧栏
 * 那样能够调整宽度，也不能在不同页面切换时继承现在的宽度」——在哪一页拖，换到另一页都是这个宽；存法同创作页（程序设置，关掉再开也记得）。
 * ~~故事线 208、卷与章 232、时间轴 320 各自写死~~：没有拖动边，换页宽度跟着跳。~~世界观清单定宽 340，不走这里~~：作者同一天又说「故事计划
 * 几页的左栏能拖宽，并且和创作页共用同一个宽度：世界观的页面也这样改下啊」，见 `VariantA.tsx` 的 `worldRail`。年表（时序图）没有左栏。
 *
 * - **这一页放不下自己的内容时夹到它自己的最窄**（`floor`，各页的数和理由写在用它的那一处）：只在画的时候夹，存的数不改——回到放得下的
 *   那一页照旧是共用的宽。拖动边在这一页拖不到比它窄（`ResizeHandle` 的 `floor`）。
 * - **只有这一层订阅宽度**（`useLeftWidth`）：里面的内容是外面那一页（都是大组件）画好递进来的，拖动时每一帧只重画这一层，内容原样不动。
 * - 自己是 `relative`、**不滚**：拖动边 `absolute` 骑在右沿上（探出去 4px），这一层要是会滚，它会跟着内容滚走、还撑出一截横向滚动。
 *   要滚的内容放在里面那一层。
 * - 带着 `data-float-rail`（「这一页的左栏」，e2e 按它找）。
 */
export function LeftRail({
  floor,
  style,
  className = "",
  children,
  ...rest
}: ComponentPropsWithoutRef<"aside"> & { floor?: number }) {
  const width = railWidth(useLeftWidth(), floor);
  return (
    <aside data-float-rail="" {...rest} style={{ ...style, width }} className={`relative ${className}`}>
      <ResizeHandle side="left" floor={floor} />
      {children}
    </aside>
  );
}

/**
 * 左栏里会滚的那一层（章树、故事线 / 卷与章那一栏、时间轴清单、世界观清单）的底边：原来垫多少和 **92px** 取大的。92 = 浮窗那颗按钮没拖过时
 * 离窗口底 24 + 它自己 44 + 再留 24（`FloatWindows.tsx` 文件头「摆在哪」）：滚到底时最后一行（「＋ 添加章」之类）停在按钮上面 24px，不会
 * 永远压在它底下。按钮停在左栏的左下角，盖着的只是此刻滚到那里的那一两行，滚一下就出来。时间轴清单贴着窗口左边时按钮让到清单底下那一排
 * 上面，也正好落在清单这一片的最下面 68px 里。
 *
 * 写成字面的类名、不写行内样式：Tailwind 只认源码里整串写出来的类；三页里不许有行内的 `paddingBottom`（`collab-dock.test.tsx` 守着——
 * 09-18 作者圈出来的那一条底色，就是外框上一个行内底边），世界观两列为底栏留的那段空也要认得出是 `--collab-dock-space`（同一份测试）。
 * 括号里是原来那一截，92 每一处都一样，改的话一起改。
 */
export const RAIL_SCROLL_END = {
  /** 创作页章树（原来 `pb-6`）。 */
  tree: "pb-[max(1.5rem,92px)]",
  /** 故事线、卷与章那一栏（原来 `pb-[calc(1.25rem+var(--collab-dock-space,0px))]`）。 */
  lane: "pb-[max(calc(1.25rem+var(--collab-dock-space,0px)),92px)]",
  /** 时间轴清单（原来 `pb-[calc(1rem+var(--collab-dock-space,0px))]`）。 */
  timeline: "pb-[max(calc(1rem+var(--collab-dock-space,0px)),92px)]",
  /** 世界观清单（原来 `pb-[calc(1.5rem+var(--collab-dock-space,0px))]`）。 */
  world: "pb-[max(calc(1.5rem+var(--collab-dock-space,0px)),92px)]",
} as const;
