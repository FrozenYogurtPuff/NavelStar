import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { usePageScrollPeek } from "../pageMemory";
import { createPortal } from "react-dom";
import { railWidth, useLeftWidth } from "../appearance";
import type { StripList } from "../tabs/ListStrip";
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
 *
 * ## 侧栏收着：交一份条目清单给竖条（`strip`）
 *
 * 作者 11-21 侧栏收起后留一条细竖条（单子 order-sidebar-strip，`tabs/ListStrip.tsx`）：这一页是列表栏的主人、侧栏收着时（`useRailInStrip()` 为真）左栏一样都不画，
 * 把 `strip` 那一份清单报给竖条。清单在调 `LeftRail` 的那一层算（左栏里面那几个组件这时不挂，算不了），只在要的时候算（`useRailInStrip`），用 `useMemo`、
 * 不放字数和草稿：每打一个字清单还是同一份、这里不报、竖条不画（PLAN 第 3.1 节）。没给 `strip` 的页竖条里只有「展开侧栏」。
 */
export function LeftRail({
  floor,
  strip,
  style,
  className = "",
  children,
  id,
  ...rest
}: ComponentPropsWithoutRef<"aside"> & { floor?: number; strip?: StripList }) {
  const width = railWidth(useLeftWidth(), floor);
  const host = useContext(HandleHost);
  const column = useContext(ListColumnContext);
  const ownId = useId();
  const railId = id ?? `left-rail-${ownId}`;
  const asideRef = useRef<HTMLElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const aside = asideRef.current;
    const slot = slotRef.current;
    // 没有 `ResizeObserver`（jsdom）就不量：没有排版，量出来全是 0；量了还会混进测试里记「量过谁」的探针（`scrollProbe.ts`，它拿「量过、
    // 不是容器」的那一个当被滚到的那一行）。同 `useSqueezeGuard` 的规矩。
    if (column !== null || host === null || aside === null || slot === null || typeof ResizeObserver === "undefined") return;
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
  }, [host, column]);
  // 列表栏在的时候（`ListColumn`）：这一页的左栏住进那一栏，报上自己是谁、最窄多少（那一栏照它夹宽、拖动边认它）。
  const claim = column?.claim;
  useLayoutEffect(() => {
    if (claim === undefined) return;
    claim({ id: railId, floor });
    return () => claim(null, railId);
  }, [claim, railId, floor]);
  // 侧栏收着（竖条）：报这一份清单；换了一份才报（同一份 React 不重跑这一格）。没给就报空，竖条里只剩「展开侧栏」。走了（卸掉、侧栏展开）清掉自己那一份。
  const report = column?.strip ?? null;
  useLayoutEffect(() => {
    if (report === null) return;
    report(railId, strip ?? null);
  }, [report, railId, strip]);
  useLayoutEffect(() => (report === null ? undefined : () => report(railId, null)), [report, railId]);
  if (column !== null) {
    if (column.host === null) return null;
    return createPortal(
      <aside ref={asideRef} id={railId} data-float-rail="" {...rest} className={inColumnClassName(className)}>
        {children}
      </aside>,
      column.host,
    );
  }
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
 * 列表栏（作者 11-14 批的左侧导航，单子 order-left-rail）：图标栏右边那一栏，**常驻**——七页同一个骨架，最上面一行书名 + 保存状态，下面是
 * 这一页的列表。作者原话：「感觉切换不同功能页的时候，好像只有中间页在变，两侧（列表与AI交互）不变。」
 *
 * - 各页照旧写自己的 `LeftRail`，它在这里面时（这一层的 context）**portal 进这一栏的槽**，不在页面里占位：换页时栏本身、书名那一行、
 *   拖动边都不动，只有槽里的内容换。中间那一格挤小糊上（`centerSqueeze.ts`）糊不到它——它不在任何一页里面了。
 * - 宽度：共用的 `leftWidth`，按这一页报上来的最窄夹（`floor`，同原来），拖动边就在这一栏右沿上（不用再 portal 到 `LeftRailHandleHost`：
 *   这一栏不在糊里面）。
 * - 这一页没有自己的左栏（目前七页都有）时槽空着，书名那一行照旧在。
 */
type ListColumnApi = {
  host: HTMLElement | null;
  /** 这一页的左栏报到 / 走了（`null`；`leaving` 是走的那一个的 id，只在还是它的时候清，免得清掉刚报到的下一个）。 */
  claim: (next: { id: string; floor?: number } | null, leaving?: string) => void;
  /**
   * 侧栏收着、这一页是列表栏的主人（竖条，`tabs/ListStrip.tsx`）：左栏报条目清单的地方（`null` 清掉，只清还是它报的那一份，同 `claim`）。展开着、不是主人
   * 都是 `null`。浮窗里那一页收起它那一栏时是浮窗里那一条的（`ListColumnInFloat`），那一栏开着、协作那一种是 `null`。
   */
  strip: ((id: string, list: StripList | null) => void) | null;
};

const ListColumnContext = createContext<ListColumnApi | null>(null);

/**
 * 这一页的左栏住在列表栏里没有（`ListColumn` 在外面）。几页原来是「左栏｜主体」两列的网格（`grid-cols-[auto_minmax(0,1fr)]`）：左栏
 * portal 走了，第一列空出来，主体那一块（外面套的是 `display: contents`）就落进了 `auto` 那一列、只有内容那么宽，量出来窄过它的最少宽、
 * 整块糊上（RAIL 第一轮 e2e 在故事线页量到的）。这几页问它：在列表栏里就只留主体那一列。
 */
/**
 * 这一页不是列表栏的主人（作者 11-15 批的标签页，单子 order-tabs 第 4 节：列表栏跟刚操作的那一组的当前标签；协作不要列表栏；侧栏收起时谁都不画）：
 * 包在这里面的那一页左栏一样都不画（`host` 为空，`LeftRail` 交回 `null`），也不去占列表栏的宽度。
 */
const LIST_COLUMN_OFF: ListColumnApi = { host: null, claim: () => {}, strip: null };
export function ListColumnOff({ children }: { children: ReactNode }) {
  return <ListColumnContext.Provider value={LIST_COLUMN_OFF}>{children}</ListColumnContext.Provider>;
}

/**
 * 这一页是不是列表栏的主人（`on`）：是就照外面那一份（列表栏），不是就同 `ListColumnOff`（左栏一样都不画）。**两种是同一个元素、只换值**（标签页那一层 `TabBody` 用）：
 * ~~主人那一页裸着放、不是主人的包一层 `ListColumnOff`~~——两种元素类型不同，列表栏一换主人（点进另一组），那一组整页卸了重挂：点进另一组正文的那一下，光标落在卸掉的节点上，
 * 接着打的字没处去（作者 11-19 多开、同一章左右各一份「两个标签都能编辑……不丢字」，单子 order-1119-layout-text D 第 3 条；e2e `tabs-multi.spec.ts` 量到的）。
 */
export function ListColumnGate({ on, children }: { on: boolean; children: ReactNode }) {
  const outer = useContext(ListColumnContext);
  return <ListColumnContext.Provider value={on ? outer : LIST_COLUMN_OFF}>{children}</ListColumnContext.Provider>;
}

export function useRailInListColumn(): boolean {
  return useContext(ListColumnContext) !== null;
}

/**
 * 这一页此刻要不要交竖条那一份条目清单（侧栏收着、这一页是列表栏的主人；或者这一页在浮窗里、收起了它那一栏，`ListColumnInFloat`）：不要的时候各页不算清单（几百章那一遍省掉）。
 */
export function useRailInStrip(): boolean {
  return (useContext(ListColumnContext)?.strip ?? null) !== null;
}

/**
 * 竖条那一份清单（`ListColumn`、`ListColumnInFloat` 都用）：只收还是它报的那一个的（`id`），同 `claim`；同一份不换（`setState` 交回原来那一个，这一层不重画）。
 */
function useStripReport(): [{ id: string; list: StripList } | null, (id: string, list: StripList | null) => void] {
  const [strip, setStrip] = useState<{ id: string; list: StripList } | null>(null);
  const report = useCallback((id: string, list: StripList | null) => {
    setStrip((was) => {
      if (list !== null) return was !== null && was.id === id && was.list === list ? was : { id, list };
      return was !== null && was.id === id ? null : was;
    });
  }, []);
  return [strip, report];
}

/**
 * 浮窗里的一整页（第三期）：这一页的左栏画在浮窗里头左边那一格，不进列表栏（作者 11-16 定的「点在浮窗里时左边列表栏不跟」）。宽同列表栏（共用的 `leftWidth`、按这一页报的最窄夹），
 * 但不超过 `max`（浮窗窄）。没有拖动边：宽窄跟着浮窗。`mode`：
 * - `list`：那一格开着，左栏 portal 进来。
 * - `strip`：那一页收起了它那一栏——**留一条竖条**（单子 order-float-strip，SIDEBARSTRIP 延后的那一条）：左栏一样都不画，把它那一份条目清单（各页交给 `LeftRail` 的
 *   `strip`，同主界面那一条，不另算）报到这里，画 `renderStrip`（`ListStripView`，44 宽，从浮窗那一页里扣）。~~收起时那一格整个不画~~。这一层的清单只收这一页的：
 *   主界面那一条跟列表栏（`ListColumn`），浮窗里这一条跟这一扇浮窗的这一页，各管各的。
 * - `none`：不画那一格、也不出竖条（协作那一种浮窗本来就没有那一栏）。
 *
 * 三种都是同一层、页面摆在同一格（只换前面那一格画什么），开收那一下页面不卸不重挂（同 `ListColumn`）。
 */
export function ListColumnInFloat({
  mode,
  max,
  renderStrip,
  children,
}: {
  mode: "list" | "strip" | "none";
  max: number;
  /** 竖条怎么画（`strip` 时用；没给就什么都不画）。递一个不变的函数。 */
  renderStrip?: (list: StripList | null) => ReactNode;
  children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [owner, setOwner] = useState<{ id: string; floor?: number } | null>(null);
  const claim = useCallback((next: { id: string; floor?: number } | null, leaving?: string) => {
    setOwner((was) => {
      if (next !== null) return was !== null && was.id === next.id && was.floor === next.floor ? was : next;
      return was !== null && was.id === leaving ? null : was;
    });
  }, []);
  const [strip, report] = useStripReport();
  const live = mode === "list" ? host : null;
  const inStrip = mode === "strip";
  const api = useMemo<ListColumnApi>(() => ({ host: live, claim, strip: inStrip ? report : null }), [live, claim, inStrip, report]);
  const width = Math.min(max, railWidth(useLeftWidth(), owner?.floor));
  return (
    <ListColumnContext.Provider value={api}>
      <div className="flex h-full min-h-0 min-w-0 flex-1">
        {mode === "list" && (
          <div
            ref={setHost}
            data-float-page-list=""
            style={{ width }}
            className="flex min-h-0 shrink-0 flex-col overflow-y-auto border-r border-(color:--c-e4ddd5) bg-(color:--c-f5f1eb)"
          />
        )}
        {inStrip && (renderStrip?.(strip?.list ?? null) ?? null)}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </ListColumnContext.Provider>
  );
}

/**
 * **侧栏收着时同一层画竖条**（作者 11-21，单子 order-sidebar-strip）：`collapsed` 时不画列表栏那一列，画 `renderStrip`（`tabs/ListStrip.tsx` 的 `ListStripView`，
 * 递进去的是列表栏跟的那一页报上来的条目清单）；context 换成竖条那一份（`host` 空、`strip` 收清单）。
 *
 * 开 / 收都是这一层、`children` 摆在同一格（只换前面那一格画什么）：~~收着时外面不套这一层、直接摆两组~~——开收侧栏那一下第一格从两组那一块换成这一层，
 * React 按位置认，两组整块卸了重挂（正文的光标、滚到哪、协作框里没发出去的字都靠重挂后的那一套找回来，找不回来的就丢了；e2e `sidebar-strip.spec.ts` 钉着）。
 */
export function ListColumn({
  head,
  children,
  scrollKey,
  collapsed = false,
  renderStrip,
}: {
  head: ReactNode;
  children: ReactNode;
  /**
   * 眼前是哪一页（`页:slot` 那个键的前一半，`pageMemory.tsx`）：槽这一层几页共用，自己不滚的那几页（世界观清单）靠它滚——各页各记各的滚到哪
   * （作者 11-15「九页各记各的状态」），换页时摆成那一页记下的位置，没记过就回到顶上（不带着上一页的位置）。
   */
  scrollKey?: string;
  /** 侧栏收着：画竖条，不画这一列。 */
  collapsed?: boolean;
  /** 竖条怎么画（收着时用；没给就什么都不画）。递一个不变的函数：这一层每画一次它都调。 */
  renderStrip?: (list: StripList | null) => ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const peekScroll = usePageScrollPeek();
  const slotKey = scrollKey === undefined ? undefined : `${scrollKey}:slot`;
  useLayoutEffect(() => {
    if (host === null || slotKey === undefined) return;
    const top = peekScroll(slotKey) ?? 0;
    if (host.scrollTop !== top) host.scrollTop = top;
  }, [host, slotKey, peekScroll]);
  const [owner, setOwner] = useState<{ id: string; floor?: number } | null>(null);
  const claim = useCallback((next: { id: string; floor?: number } | null, leaving?: string) => {
    setOwner((was) => {
      if (next !== null) return was !== null && was.id === next.id && was.floor === next.floor ? was : next;
      return was !== null && was.id === leaving ? null : was;
    });
  }, []);
  // 竖条那一份清单：只收还是它报的那一个的（`id`），同 `claim`。
  const [strip, report] = useStripReport();
  // `claim` 两种都给：收着时左栏照样报到，展开那一下这一列一画出来就照它夹宽（不用等左栏再报一次）。
  const api = useMemo<ListColumnApi>(
    () => (collapsed ? { host: null, claim, strip: report } : { host, claim, strip: null }),
    [collapsed, host, claim, report],
  );
  const width = railWidth(useLeftWidth(), owner?.floor);
  if (collapsed) {
    return (
      <ListColumnContext.Provider value={api}>
        {renderStrip?.(strip?.list ?? null) ?? null}
        {children}
      </ListColumnContext.Provider>
    );
  }
  return (
    <ListColumnContext.Provider value={api}>
      <div
        data-list-column=""
        style={{ width }}
        className="relative flex h-full shrink-0 flex-col border-r border-(color:--c-d8cfc4) bg-(color:--c-f5f1eb)"
      >
        {head}
        {/* 这一页的左栏 portal 进来的地方。会滚的那一层由各页自己给（章树、清单）；自己不滚的那几页（世界观清单）在这一层滚。 */}
        <div ref={setHost} data-list-column-slot="" data-page-scroll={slotKey} className="flex min-h-0 flex-1 flex-col overflow-y-auto" />
        <ResizeHandle side="left" floor={owner?.floor} controls={owner?.id} />
      </div>
      {children}
    </ListColumnContext.Provider>
  );
}

/**
 * 住进列表栏时那一栏的类名：各页原来给自己画的那条右边线、底色、`shrink-0` 拿掉——边和底是列表栏的（七页同一个），`shrink-0` 在竖着排的
 * 槽里会让这一栏按内容撑高、里面那一层（章树、清单）就滚不起来了。补一个 `flex-1`：占满槽。原来没写 `min-h-0` 的（世界观清单，它跟着
 * 外面滚）照旧不写，撑高了槽替它滚。
 */
function inColumnClassName(className: string): string {
  // 边、底的颜色类两种写法都认：调色板 `border-(color:--c-d8cfc4)`（主题第 1 段起）和原来写死色值的 `border-[#d8cfc4]`。~~只认 `[#…]`~~：颜色收成调色板以后
  // 正文、故事线那几页的底色就留在了这一栏上（逐像素那一套量出来的，列表栏整片深一档）。
  const color = (prefix: string) => new RegExp(`^${prefix}-(?:\\[#[0-9a-fA-F]+\\]|\\(color:--c-[\\w-]+\\))$`);
  const border = color("border");
  const background = color("bg");
  const kept = className
    .split(/\s+/)
    .filter((token) => token !== "" && token !== "shrink-0" && token !== "border-r" && !border.test(token) && !background.test(token));
  return [...kept, "flex-1"].join(" ");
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
 * 09-18 作者圈出来的那一条底色，就是外框上一个行内底边）。~~世界观两列为底栏留的那段空也要认得出是 `--collab-dock-space`~~——
 * （作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上），后三格原来加的那截底栏高度拿掉了。括号里是原来那一截，92 每一处都一样，改的话一起改。
 */
export const RAIL_SCROLL_END = {
  /** 创作页章树（原来 `pb-6`）。 */
  tree: "pb-[max(1.5rem,92px)]",
  /** 故事线、卷与章那一栏（原来 `pb-[calc(1.25rem+var(--collab-dock-space,0px))]`）。 */
  lane: "pb-[max(1.25rem,92px)]",
  /** 时间轴清单（原来 `pb-[calc(1rem+var(--collab-dock-space,0px))]`）。 */
  timeline: "pb-[max(1rem,92px)]",
  /** 世界观清单（原来 `pb-[calc(1.5rem+var(--collab-dock-space,0px))]`）。 */
  world: "pb-[max(1.5rem,92px)]",
} as const;
