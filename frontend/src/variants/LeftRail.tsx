import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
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
 * - 自己是 `relative`、**不滚**：要滚的内容放在里面那一层。
 * - 带着 `data-float-rail`（「这一页的左栏」，e2e 按它找）。
 *
 * ## 拖动边不在这一栏里面，挂在糊外面那一层
 *
 * ~~拖动边是这一栏的头一个孩子，`absolute` 骑在右沿上（探出去 4px）~~。故事计划几页、世界观总览没换位置时，中间那一格挤小了**连左栏一起
 * 糊上**（`inert` + 模糊，`centerSqueeze.ts`；`narrow-plan-views.spec.ts` 守着），`inert` 管整棵子树——左栏拖宽把中间挤糊了，拖它回来的
 * 那条边也跟着点不动、Tab 不进，只剩协作栏那条线一条出路（fe 10-12 报告 `report-fe-world-rail.md`「要你定的」第 1 条，CONTROL 定了修：「糊的样子不变……只有
 * 左栏右沿那条拖动边在糊上时照样抓得到、拖得动、键盘也够得着」）。
 *
 * 所以这条边 portal 到 `LeftRailHandleHost` 挂的那一层：三页外面只挂一份（`VariantA.tsx` 的 `Workbench`），不在任何一页里面，哪一页糊都
 * 盖不到它。糊的规矩一个字不改：左栏照旧在糊里面，清单、按钮照旧点不动；只有这条边在外面。几页都是这一处、这一个改法。
 *
 * - **摆在哪**：量这一栏（`placeHandle`）——右沿、看得见的那一截从上到下（被会滚的那几层、窗口裁掉的不算）。世界观总览没换位置时这一栏
 *   和外面那一层一起滚、比视口高，边只占看得见的那一截，滚到哪都在。这一栏变宽变窄、外面滚、窗口变大小都跟着重摆，同一帧（`ResizeObserver`
 *   的回调在排完版、画之前跑；滚动、窗口事件里直接改那一格的行内样式，不过 React）。
 * - **压在谁上面**：那一层 `fixed`、`z-20`（同原来分栏线那一档，`layers.ts`：页面本身最高 30），压着页面、压着糊，在底栏、浮窗、各种框
 *   底下。
 * - **Tab 的先后**：那一层在 DOM 里摆在三页前面（顶栏后面），Tab 先到这条边、再进这一页——和原来「这一栏的头一个孩子」差不多。
 * - **认它管谁**：`aria-controls` 指着这一栏的 `id`（不在这一栏里面了，`contains` 认不出）。
 * - 脱开 `Workbench` 单挂（测试里单挂一页）没有那一层：照原来摆在这一栏里面。
 */
export function LeftRail({
  floor,
  style,
  className = "",
  children,
  id,
  ...rest
}: ComponentPropsWithoutRef<"aside"> & { floor?: number }) {
  const width = railWidth(useLeftWidth(), floor);
  const host = useContext(HandleHost);
  const ownId = useId();
  const railId = id ?? `left-rail-${ownId}`;
  const asideRef = useRef<HTMLElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const aside = asideRef.current;
    const slot = slotRef.current;
    // 没有 `ResizeObserver`（jsdom）就不量：没有排版，量出来全是 0；量了还会混进测试里记「量过谁」的探针（`scrollProbe.ts`，它拿「量过、
    // 不是容器」的那一个当被滚到的那一行）。同 `useSqueezeGuard` 的规矩。
    if (host === null || aside === null || slot === null || typeof ResizeObserver === "undefined") return;
    const place = () => placeHandle(aside, slot, host);
    place();
    // 滚动不冒泡：在捕获阶段听整页，哪一层滚了（世界观总览那一层、窗口）都重摆。
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    observer.observe(aside);
    return () => {
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      observer.disconnect();
    };
  }, [host]);
  const handle = <ResizeHandle side="left" floor={floor} controls={railId} />;
  return (
    <aside ref={asideRef} id={railId} data-float-rail="" {...rest} style={{ ...style, width }} className={`relative ${className}`}>
      {host === null
        ? handle
        : createPortal(
            <div ref={slotRef} data-rail-handle-slot="" className="absolute w-0">
              {handle}
            </div>,
            host,
          )}
      {children}
    </aside>
  );
}

/** 左栏拖动边挂的那一层（`LeftRailHandleHost`）。没有就是 `null`：边照原来摆在那一栏里面。 */
const HandleHost = createContext<HTMLElement | null>(null);

/**
 * 三页外面挂一份（`Workbench`，套着三页）：左栏那条拖动边 portal 到这里，不在任何一页里面，糊盖不到（见 `LeftRail` 文件头）。
 *
 * 一个 0×0 的 `fixed` 锚点、钉在窗口左上角，边在它里面按量出来的窗口坐标摆。`z-20`：同原来分栏线那一档。摆在三页前面：Tab 先到边。
 */
export function LeftRailHandleHost({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <HandleHost.Provider value={host}>
      <div ref={setHost} data-rail-handle-host="" className="fixed left-0 top-0 z-20 h-0 w-0" />
      {children}
    </HandleHost.Provider>
  );
}

/**
 * 把拖动边那一格摆到这一栏的右沿上：竖着只占看得见的那一截——这一栏往上数每一层会裁东西的（`overflow` 不是 `visible`；`display: contents`
 * 那几层不出盒子、矩形全是 0，不算）、窗口，取交集。量到的是窗口坐标，减掉那一层锚点自己的位置。
 */
function placeHandle(aside: HTMLElement, slot: HTMLElement, host: HTMLElement): void {
  const rail = aside.getBoundingClientRect();
  let top = Math.max(rail.top, 0);
  let bottom = Math.min(rail.bottom, window.innerHeight);
  for (let at = aside.parentElement; at !== null && at !== document.body; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.display === "contents" || (style.overflowX === "visible" && style.overflowY === "visible")) continue;
    const clip = at.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  const origin = host.getBoundingClientRect();
  slot.style.left = `${rail.right - origin.left}px`;
  slot.style.top = `${top - origin.top}px`;
  slot.style.height = `${Math.max(0, bottom - top)}px`;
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
