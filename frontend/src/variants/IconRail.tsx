import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ICON_RAIL_HEIGHT, ICON_RAIL_WIDTH, railIsVertical, useRailPosition, type RailPosition } from "../appearance";
import { useDeveloperMode } from "../developerMode";
import { LAYER } from "../layers";
import { useSession } from "../session";
import { COPIES_BOX, COPIES_WIDTH, CopiesRows, copyShown } from "../tabs/OpenCopiesMenu";
import { copiesOfKind, focusedTab, type TabKind } from "../tabs/tabModel";
import { tabFullTitle } from "../tabs/tabPlaces";
import { useOptionalTabs, type TabsApi } from "../tabs/TabsProvider";
import type { Page, PlanPane, Surface, WorldPane } from "../types";
import { Glyph, Rule } from "../ui";
import { announceRailPopup, onRailPopup, railMenuOpen, setRailMenuOpen } from "./railPopup";

/**
 * 图标栏（作者 11-14，exp 原型 `proto-rail4.mjs` 定稿；单子 order-left-rail）。~~最左边那一条~~——作者 11-19：「最左侧边栏可以指定位置，默认在最上（以后就是最上边栏），
 * 也可以改为最左、最下、最右，在设置中进行调整」（单子 order-1119-layout-text A，`appearance.ts` 的 `railPosition`）：竖着（左 / 右）照下面这一段；横着（上 / 下）
 * 先后一样、从左到右排，左下那一组到了右头（`RAIL_FRAME`、`Divider`、`railPopupPlacement`）。横着时书架留在最左、右头那一组留在最右，中间那几组在整条栏里居中
 * （作者 11-20，单子 F，`centerShift`）；「侧栏」不在图标栏里了，挪到列表栏书名左边（`tabs/SidebarToggle.tsx`）。作者 11-14 原话：
 * - 「把创作 故事计划 世界观及对应的子类别改到左侧边栏里……这样做之后，感觉切换不同功能页的时候，好像只有中间页在变，两侧（列表与AI交互）不变。」
 * - 「故事大纲下面的四个子项目、世界观的两个子项目都合并到最左侧栏里，可以把这两个原本的母标题改为分割线+类别说明」
 * - 「浮窗不再使用圆钮，而是改动到最左侧边栏，放到最左下角。最左下角有：浮窗、设置和更多。」
 * - 「顶栏也拆掉吧，左上角返回按钮做到最左侧边栏左上角。剩下几个按钮可以按照板块划分稍微隔开一点」
 * - 「创作上面也加一个section叫-创作-，然后创作按钮改名叫正文。」
 *
 * 从上到下：书架（下面一条短线）· ─创作─ 正文 · ─故事计划─ 故事线 / 大纲 / 时间轴 / 时序图 · ─世界观─ 设定卡 / 参考资料 · （空）· 细线 ·
 * 历史 / 浮窗 / 设置 / 更多（~~浮窗 / 设置 / 更多~~：作者 11-15「历史在浮窗的上面」「设置也做成全局页面吧」，单子 order-history-settings-pages）。
 *
 * **两种按钮**（作者 11-15「每个按钮（除了会出modal的那几个，比如更多还有浮窗），剩下出主界面的会记录当前的页面状态……在哪个界面里，最左侧栏的那个
 * 按钮应该有状态区分」）：打开一页的——七个内容页、历史、设置——眼前是哪一页那一颗是选中的样子（`aria-current="page"`，认 `session.page`）；
 * 弹出来的——浮窗、更多——从来不显示选中。
 * 组里各项隔 2px，组和组隔 12px。「创作」「故事计划」「世界观」三处是细线夹一行小字，不能点（读屏读成那一组的名字，`role="group"`）。
 *
 * - **常驻**：挂在 `Workbench` 最外面那一层（`VariantA.tsx`），三页外面只挂一份，换页不重挂（单子判据「图标栏和右边协作栏不重新挂载」）。
 * - 点一项 = 换到那一页那一格（`setSurface` + `setPlanPane` / `setWorldPane`，同原来顶栏页签、版图那两排按下去做的事）。
 * - 当前那一项：白底浮起 + 琥珀色字，`aria-current="page"`；悬停：半透明白底。键盘 Tab 得到每一项。
 * - 颜色都是仓库里已有的色值（CONTROL 11-15：后面有一单「主题配色」，新写的界面不添新色）；原型里的色值对到了最近的已有色，表在 RAIL 报告里。
 */
export const RAIL_NAV_LABEL = "页面";

type RailItem = {
  key: TabKind;
  label: string;
  glyph: string;
  /** 没有标签页那一层时（单挂图标栏的测试）换到哪一页；「协作」没有页，`null`。 */
  surface: Surface | null;
  pane?: PlanPane | WorldPane;
};

const RAIL_GROUPS: { label: string; items: RailItem[] }[] = [
  { label: "创作", items: [{ key: "write", label: "正文", glyph: "railWrite", surface: "write" }] },
  {
    label: "故事计划",
    items: [
      { key: "tree", label: "故事线", glyph: "railLines", surface: "plan", pane: "tree" },
      { key: "volumes", label: "大纲", glyph: "railOutline", surface: "plan", pane: "volumes" },
      { key: "timeline", label: "时间轴", glyph: "railTimeline", surface: "plan", pane: "timeline" },
      { key: "chronology", label: "时序图", glyph: "railChart", surface: "plan", pane: "chronology" },
    ],
  },
  {
    label: "世界观",
    items: [
      { key: "setting", label: "设定卡", glyph: "railCards", surface: "world", pane: "setting" },
      { key: "material", label: "参考资料", glyph: "railBook", surface: "world", pane: "material" },
    ],
  },
  /* 「智能体」（作者 11-15 批，单子 order-tabs 第 3 节：「最左边栏添加智能体按钮在世界观之下：- 智能体 - 机器人icon 协作」）：点了开协作标签。 */
  { label: "智能体", items: [{ key: "collab", label: "协作", glyph: "railBot", surface: null }] },
];

/*
  ~~点图标栏的一项开哪一个地方（`railPlace`，作者 11-15 批，单子 order-tabs 第 1 节）：整书视图每种一份；正文 / 设定卡 / 参考资料开最近看过的那一章 / 那张卡 / 那份；
  开着就切到开着的那一个~~——~~作者 11-20「移动上去就弹列表，点了直接在当前栏目新建标签页开新标签」（单子 order-rail-hover 第 4 条）：点了在正在操作的那一组新开一个~~——
  作者 11-21「如果之前已打开的页面中有，就切换到对应页面最前；否则再新建页面吧」（单子 order-copies-active「补」）：这一种页面开着就切到最近用过的那一份、摆到最前，
  没开才新开，开哪一章 / 哪一页同标签栏 [+]（`tabs.openOrSwitch`，`TabsProvider`）；开着的每一个在悬停出来的那张列表里切（`RailTabsList`）。
*/

/** 鼠标离开按钮和列表多久收起（同浮窗列表 `FloatWindows.tsx` 的 `LIST_CLOSE_DELAY`）。 */
const HOVER_CLOSE_DELAY = 250;

/** 悬停那张列表离窗口边至少留多少（同 ~~点出来那张 `OpenCopiesMenu`~~，作者 11-21 拆了那张）。 */
const HOVER_MARGIN = 8;

/**
 * 最近那一下是键盘还是鼠标 / 触控（Tab 到按钮才弹：鼠标点按钮那一下也会把焦点给它，那一下不算「Tab 到它」——不然点完列表又弹出来；点过以后切走再切回窗口，焦点回到
 * 按钮上也会弹）。同 `:focus-visible` 一个意思，自己在 window 捕获阶段记（jsdom 里 `:focus-visible` 量不出来）。
 */
let keyboardLast = false;
let modalityWatchers = 0;
const onKeyModality = () => {
  keyboardLast = true;
};
const onPointerModality = () => {
  keyboardLast = false;
};
function watchModality(): () => void {
  if (modalityWatchers++ === 0) {
    window.addEventListener("keydown", onKeyModality, true);
    window.addEventListener("pointerdown", onPointerModality, true);
    window.addEventListener("mousedown", onPointerModality, true);
  }
  return () => {
    if (--modalityWatchers > 0) return;
    window.removeEventListener("keydown", onKeyModality, true);
    window.removeEventListener("pointerdown", onPointerModality, true);
    window.removeEventListener("mousedown", onPointerModality, true);
  };
}

/** 图标栏亮哪一颗（单子第 1 节）：刚操作的那一组当前标签的那一种。 */
function railKindOn(tabs: TabsApi): TabKind | null {
  // 刚操作的是浮窗里那一页（第三期）：亮它那一种（同点在一组里）。~~`activeTab(tabs.state[tabs.state.focus])`~~。
  return focusedTab(tabs.state)?.kind ?? null;
}

/**
 * 每一项那一身皮：56 宽、图标在上字在下。选中 / 悬停 / 键盘焦点三样，颜色都是已有的（见文件头）。浮窗那一项（`FloatWindows.tsx`）也穿这一身。
 * 弹出来的那两项（浮窗、更多）开着时**不**穿选中那一身：选中说的是「现在在哪一页」，它们不是页。
 */
export const RAIL_ITEM_CLASS =
  "flex w-14 flex-col items-center gap-[3px] rounded-xl pb-[6px] pt-[7px] text-(color:--c-6f655c) outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(color:--c-c59a62)";
const ITEM_CLASS = RAIL_ITEM_CLASS;
const ITEM_ON = "bg-(color:--c-fffdf9) text-(color:--c-8b5716) shadow-sm";
export const RAIL_ITEM_OFF = "hover:bg-(color:--c-fffdf9)/55 hover:text-(color:--c-38332e)";
const ITEM_OFF = RAIL_ITEM_OFF;

/**
 * 「浮窗」那一格的挂点（`IconRail` 里那个空 `div`，由 `Workbench` 递给 `FloatWindows`）：有它时浮窗按钮和它悬停出来的列表画进图标栏，
 * 没有它（单挂 `FloatWindows` 的测试）照原来浮在窗口左下角。
 */
export const FloatLauncherHost = createContext<HTMLElement | null>(null);

/**
 * 左下那一组放不下时挪进「更多」的先后（作者 11-17：「下面不是有个更多按钮么，空间不够用的时候，把一些次要的按钮移动到更多里，优先挤压左下侧调试、历史、设置、浮窗」，
 * 单子 order-rail-overflow）：先挪调试，还不够再挪历史，依此类推。「更多」自己永远留着；中间那几组（正文、故事计划、世界观、智能体）不挪。
 */
export const RAIL_SQUEEZE_ORDER = ["debug", "history", "settings", "float"] as const;
export type RailSqueezable = (typeof RAIL_SQUEEZE_ORDER)[number];

/** 左下那一组里项和项之间的间隔（`gap-[2px]`）：挪走一项省下它的高再加一道间隔。 */
const RAIL_ITEM_GAP = 2;

/**
 * 挪几项（按 `RAIL_SQUEEZE_ORDER` 从头数）：`deficit` 是一项都不挪时中间那几组还差多少高（≤ 0 就是放得下），每挪一项省 `step`。挪光了还差就不再挪，
 * 中间那几组自己滚（541e679 那一套兜底）。只看「一项都不挪时差多少」，不看现在挪了几项：挪了以后量出来的差不会让它来回跳。
 */
export function squeezeCount(deficit: number, step: number, available: number): number {
  if (!(deficit > 0.5) || !(step > 0)) return 0;
  return Math.min(available, Math.ceil((deficit - 0.5) / step));
}

/**
 * 横着时中间那几组（创作 / 故事计划 / 世界观 / 智能体，连同小标题和分隔线）在整条栏里居中（作者 11-20：「除了返回和侧栏，以及最后的几个按钮，剩下的功能按钮居中放置」，
 * 单子 order-1119-layout-text F 第 1 条）：按**整条栏的中线**（~~书架和右头那一组之间剩下那一块的中线~~：右头那一组宽、书架窄，差约 90px，CONTROL 定整条栏）。
 * 返回那几组往右让多少（那一层的 `marginLeft`）：`bar` 整条栏、`box` 中间那几组那一格（书架和右头那一组之间；宽照**一项都不挪进「更多」时**算，见下）、`natural` 那一层多宽；
 * `content` 是看得见的那一截（头一组那一块的左边——~~分隔线~~，作者 11-20 拿掉了「创作」前面那道线，现在是「创作」那行字——到「协作」那一颗）离那一层左边多远、多宽——那一层头上还有离书架那道空（头一组的 `ml-3`），按整层居中会往右偏半道空（6px），
 * 对的是看得见的那一截。
 * **放不下时一点点往左滑、不跳**（作者 11-20 看 40243d6 截图：「改成慢慢滑」，单子 F「作者定了」；~~放不下就 0，一下跳到贴书架~~，F 补那一版）：
 * 左边 = max(贴着书架那一头, min(居中那一处, 贴着右头那一组那一处))——放得下就居中；居中会压到右头那一组就贴着它（留那道空），窗口每窄 1px 跟着往左 1px；
 * 滑到贴着书架那一头为止（离书架 12）。单子写的是 max(书架右边 + 间距, 居中时的左边)，「贴着右头那一组」那一截是 F 补「中间那一块不压两边」带来的。
 * 挪进「更多」照旧只按实在放不下算（`squeezeCount`），不为了居中多挪。**宽照一项都不挪时算**：挪进去一项右头那一组窄 58、这一格宽 58，照实际的宽算那几组就往右跳回去
 * （一路缩窄时左边先减后增）；照一项都不挪算，挪了以后照旧贴着书架那一头（同 `squeezeCount` 只看一项都不挪时差多少、不来回跳）。
 */
export function centerShift(
  bar: { left: number; right: number },
  box: { left: number; width: number },
  natural: number,
  content: { lead: number; width: number } = { lead: 0, width: natural },
): number {
  const shift = (bar.left + bar.right) / 2 - content.width / 2 - content.lead - box.left;
  return Math.max(0, Math.min(shift, box.width - natural));
}

/** 「浮窗」挪进了「更多」时挂点上的记号（`data-rail-float-slot`）：`FloatLauncher` 认它，不画自己那颗按钮，列表从「更多」里那一行点开。 */
export const FLOAT_SLOT_IN_MENU = "menu";

/** 「更多」里「浮窗」那一行点了：在挂点上发这一声，`FloatLauncher` 打开浮窗列表（贴着「更多」往右弹，同菜单的位置）。 */
export const FLOAT_LIST_OPEN = "navelstar:float-list-open";
export type FloatListOpenDetail = {
  /** 键盘按的：焦点交给列表第一项。鼠标点的不挪焦点（同列表里那几行）。 */
  keyboard: boolean;
  /** 列表 Esc 收起时焦点还给谁（「更多」那一颗：浮窗自己那颗不在了）。 */
  returnFocus: () => void;
};

export function RailItemBody({ glyph, label, on }: { glyph: string; label: string; on: boolean }) {
  return <ItemBody glyph={glyph} label={label} on={on} />;
}

function ItemBody({ glyph, label, on }: { glyph: string; label: string; on: boolean }) {
  return (
    <>
      <Glyph name={glyph} className="text-[18px]" />
      <span className={`text-[11px] leading-[13px] tracking-[0.02em] ${on ? "font-semibold" : ""}`}>{label}</span>
    </>
  );
}

/**
 * 「创作」「故事计划」「世界观」「智能体」那几处：细线 + 一行小字，不能点。竖着是「─创作─」横在那一组上面；横着（作者 11-19 图标栏在上 / 在下）是一道竖着的细线、
 * 后面跟那一行小字，排在那一组前面——同一个「分割线 + 类别说明」（作者 11-14），只是转了个方向。
 * 横着时头一组「创作」前面那道竖线不画（作者 11-20「创作按钮前面不需要有分割线」，单子 order-rail-noline）：前面只有书架、隔得远（中间那几组居中），一道线隔开的是空；
 * 那一行小字照留。竖着「─创作─」两边那两道是那一行小字的样子，照旧（CONTROL 定）。居中量的是每一组那一块的外沿（`centerShift` 的 `content`），竖线没了头一组就从「创作」那行字起。
 */
function Divider({ label, vertical, first }: { label: string; vertical: boolean; first: boolean }) {
  if (!vertical) {
    return (
      <div aria-hidden="true" data-rail-divider="" className="mr-1 flex h-10 shrink-0 items-center gap-1.5 text-[10px] tracking-[0.08em] text-(color:--c-a1968b)">
        {!first && <i data-rail-divider-line="" className="h-7 w-px bg-(color:--c-d8cfc4)" />}
        <b className="whitespace-nowrap font-medium">{label}</b>
      </div>
    );
  }
  return (
    <div aria-hidden="true" data-rail-divider="" className="mb-1 mt-[10px] flex w-14 items-center gap-1 text-[10px] tracking-[0.08em] text-(color:--c-a1968b)">
      <i className="h-px flex-1 bg-(color:--c-d8cfc4)" />
      <b className="whitespace-nowrap font-medium">{label}</b>
      <i className="h-px flex-1 bg-(color:--c-d8cfc4)" />
    </div>
  );
}

/**
 * 图标栏上弹出来的那几样（「更多」菜单、浮窗列表）贴着那一颗往哪边弹（作者 11-19 单子 A 第 3 条「往窗口里面弹，不出窗口」）：
 * - 在左：往右、底边对齐（那一组在左下角，往上长）——同原来；在右：镜像，往左、底边对齐。
 * - 在上：往下、右边对齐（那一组在右头，往左长）；在下：往上、右边对齐。
 * 返回的是那一层的定位类（`absolute` 由用的那一处自己写，间距用 `pl` / `pt` 这一类：浮窗列表那一层要让鼠标从按钮挪过去的路上不出这一格）。
 */
export function railPopupPlacement(position: RailPosition): string {
  switch (position) {
    case "left":
      return "bottom-0 left-full pl-2";
    case "right":
      return "bottom-0 right-full pr-2";
    case "top":
      return "right-0 top-full pt-2";
    case "bottom":
      return "bottom-full right-0 pb-2";
  }
}

/** 横着时中间那几组放不下、只能横着滚（滚动条不显）：鼠标滚轮竖着滚也带着它横着走（触控板本来就能横着滚）。 */
function scrollAcross(event: { deltaX: number; deltaY: number; currentTarget: HTMLElement }) {
  const box = event.currentTarget;
  if (box.scrollWidth <= box.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  box.scrollLeft += event.deltaY;
}

export function IconRail({
  exit,
  moreMenu,
  floatSlot,
}: {
  /** 回到书架（`TopBar` 原来那一颗的 `beginExit`：先等保存落地再走）。`null` = 外面没挂书架（单挂 `VariantA` 的测试），这一项不画。 */
  exit: (() => void) | null;
  /** 「更多」弹出来的那几项（原来作品菜单里除了「项目设置」的那几项，由外面那一层画好递进来）。`close` 收起菜单。 */
  moreMenu: (close: () => void) => ReactNode;
  /** 「浮窗」那一项的挂点：浮窗按钮和它悬停出来的列表 portal 进这里（`FloatWindows.tsx` 的 `FloatLauncher`）。 */
  floatSlot: (node: HTMLElement | null) => void;
}) {
  const session = useSession();
  const tabs = useOptionalTabs();
  const developer = useDeveloperMode();
  /* 摆在窗口哪一边（作者 11-19，`appearance.ts` 的 `railPosition`）：竖着（左 / 右）是一条竖栏，横着（上 / 下）是一条横栏，先后一样。 */
  const position = useRailPosition();
  const vertical = railIsVertical(position);
  /*
    亮哪一颗：标签页那一层在时认刚操作的那一组当前标签的那一种（作者 11-15 批，单子 order-tabs）；~~认 `page`~~（单挂图标栏的测试照旧认 `page`，不认 `surface`：
    在历史 / 设置页上 `surface` 还是进来之前那个内容页，那一颗不亮）。
  */
  const kindOn = tabs === null ? null : railKindOn(tabs);
  const isOn = (item: RailItem) =>
    tabs !== null
      ? kindOn === item.key
      : session.page === item.surface &&
        (item.pane === undefined || (item.surface === "plan" ? session.planPane === item.pane : session.worldPane === item.pane));
  /*
    悬停那张列表（作者 11-19「参考浮窗设计，上面会弹出一个tooltip显示所有开着的标签页……」，11-20「移动上去就弹列表」，单子 order-rail-hover；`RailTabsList`）：
    同时只有一张，开在哪一颗上（`hoverKey`）。收起同浮窗（`FloatWindows.tsx` 的 `FloatLauncher`）：鼠标离开按钮和列表 `HOVER_CLOSE_DELAY` 之后收；从按钮挪进列表的路上
    不收（列表朝按钮那一边有一道垫着的空，贴着按钮）；Esc、点外面收；触控的「悬停」不算。键盘 Tab 到按钮也弹（只认键盘带过来的焦点，`keyboardLast`），↓ / ↑ 进列表。
    和浮窗列表也只有一张（作者 11-21，单子 order-rail-one-popup，`railPopup.ts`）：哪张弹出来，另一张当场收；「更多」菜单开着时不弹。
    单挂图标栏（没有标签页那一层）没有这张。
  */
  const [hoverKey, setHoverKey] = useState<TabKind | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const pointerOver = useRef(false);
  /** Esc 收起时把焦点还给按钮：还给它这一下别又把列表开起来（同浮窗的 `quietFocus`）。 */
  const quietFocus = useRef(false);
  /** ↓ / ↑ 开出来那一下：画好以后焦点交给列表头一行 / 最后一行。 */
  const focusListOnOpen = useRef<"first" | "last" | null>(null);
  const cancelHoverClose = () => {
    if (hoverTimer.current === null) return;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  useEffect(() => () => cancelHoverClose(), []);
  useEffect(() => watchModality(), []);
  const showList = (key: TabKind) => {
    // 「更多」菜单开着时不弹（菜单是点开的，留着它；`railPopup.ts`）。
    if (railMenuOpen()) return;
    // 浮窗列表开着就当场收，不等它那 250ms（单子 order-rail-one-popup）。
    announceRailPopup("hover");
    cancelHoverClose();
    setHoverKey(key);
    // ~~点出来那张小列表（`OpenCopiesMenu`）开着就收掉~~：那张作者 11-21 拆了（单子 order-copies-active「补 2」）。
  };
  // 浮窗列表弹出来、「更多」点开：这张当场收（连离开以后那 250ms 的计时一起）。
  useEffect(
    () =>
      onRailPopup((who) => {
        if (who === "hover") return;
        cancelHoverClose();
        setHoverKey(null);
      }),
    [],
  );
  const closeList = () => {
    cancelHoverClose();
    setHoverKey(null);
  };
  const listItems = () => [...document.querySelectorAll<HTMLButtonElement>("[data-rail-tabs] [data-open-copy-main], [data-rail-tabs] [data-open-copy-new]")];
  useEffect(() => {
    if (hoverKey === null || focusListOnOpen.current === null) return;
    const items = listItems();
    (focusListOnOpen.current === "first" ? items[0] : items.at(-1))?.focus({ preventScroll: true });
    focusListOnOpen.current = null;
  }, [hoverKey]);
  useEffect(() => {
    if (hoverKey === null) return;
    const inside = (target: EventTarget | null) => target instanceof Element && target.closest(`[data-rail-hover="${hoverKey}"]`) !== null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const back = inside(document.activeElement) ? document.querySelector<HTMLElement>(`[data-rail-hover="${hoverKey}"] [data-rail-item]`) : null;
      setHoverKey(null);
      if (back === null) return;
      // 焦点在列表里时还给那一颗（同浮窗）；还给它这一下不再开（`quietFocus`）。
      quietFocus.current = true;
      back.focus({ preventScroll: true });
      quietFocus.current = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target)) setHoverKey(null);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [hoverKey]);
  /**
   * 一颗按钮外面那一层（`display: contents`，不占地方）：悬停 / 焦点认它，列表画在它里头（`fixed`，不被会滚的那一层裁掉）。焦点从按钮挪进列表、鼠标从按钮挪进列表都还在这一层里。
   */
  const hoverable = (key: TabKind, button: ReactNode) => {
    if (tabs === null) return button;
    return (
      <div
        key={key}
        data-rail-hover={key}
        className="contents"
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          pointerOver.current = true;
          showList(key);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "mouse") return;
          pointerOver.current = false;
          cancelHoverClose();
          hoverTimer.current = window.setTimeout(() => {
            hoverTimer.current = null;
            setHoverKey((was) => (was === key ? null : was));
          }, HOVER_CLOSE_DELAY);
        }}
        onFocus={() => {
          if (quietFocus.current || !keyboardLast) return;
          showList(key);
        }}
        onBlur={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          if (!pointerOver.current) setHoverKey((was) => (was === key ? null : was));
        }}
        onKeyDown={(event) => {
          // ↓ / ↑ 在按钮上：进列表（头一行 / 最后一行）；列表没开着（点过一下收了）就开出来再进。列表里的 ↑ / ↓ 由那几行自己管（`CopiesRows`）。
          if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || !(event.target instanceof HTMLElement) || event.target.dataset.railItem === undefined) return;
          event.preventDefault();
          const which = event.key === "ArrowDown" ? "first" : "last";
          if (hoverKey === key) {
            const items = listItems();
            (which === "first" ? items[0] : items.at(-1))?.focus({ preventScroll: true });
            return;
          }
          focusListOnOpen.current = which;
          showList(key);
        }}
      >
        {button}
        {hoverKey === key && <RailTabsList kind={key} tabs={tabs} position={position} onDone={closeList} />}
      </div>
    );
  };
  /**
   * 点一项（标签页那一层在时）：这一种页面开着就切到最近用过的那一份、摆到最前（折叠的栏展开、最小化的浮窗打开），一个都没开才在正在操作的那一组新开（`tabs.openOrSwitch`，
   * 作者 11-21「如果之前已打开的页面中有，就切换到对应页面最前；否则再新建页面吧」，单子 order-copies-active「补」）；悬停那张列表跟着收。
   * ~~开着几个都照开（`tabs.openNew`）~~：作者 11-20「点了直接在当前栏目新建标签页开新标签」那一版（单子 order-rail-hover 第 4 条）。~~开在刚操作的那一组、那一页已经开着就切到
   * 开着的那一个、不弹小列表（`railPlace`，`tabs.open`）~~。~~换到那一页（`resumePage` + `setPlanPane` / `setWorldPane`）~~（单挂图标栏的测试照旧换页）。
   */
  const go = (item: RailItem) => {
    closeList();
    if (tabs !== null) {
      tabs.openOrSwitch(item.key);
      return;
    }
    if (item.surface === null) return;
    session.resumePage(item.surface);
    if (item.surface === "plan" && item.pane !== undefined) session.setPlanPane(item.pane as PlanPane);
    if (item.surface === "world" && item.pane !== undefined) session.setWorldPane(item.pane as WorldPane);
  };
  /** 调试 / 历史 / 设置那几颗亮不亮、点了去哪（在图标栏里、挪进「更多」里都是这一份：亮的规矩同内容页那几颗，含第三期「刚操作的是浮窗里那一页」）。 */
  const pageOn = (key: RailPage) => (tabs !== null ? kindOn === key : session.page === key);
  /**
   * 点了同内容页那几颗（`tabs.openOrSwitch`：开着就切到最近用过的那一份、摆到最前，没开才新开；作者 11-21，单子 order-copies-active「补」；挪进「更多」里的那几行同——
   * CONTROL 定，同一颗按钮挪了地方）。~~在正在操作的那一组新开一份（`tabs.openNew`，作者 11-20）~~。
   */
  const openPage = (key: RailPage) => {
    closeList();
    if (tabs !== null) tabs.openOrSwitch(key);
    else session.resumePage(key satisfies Page);
  };
  /** 调试 / 历史 / 设置那几颗（打开一页的，同内容页那几颗一身皮、一样亮；悬停同样弹开着的那几个）。 */
  const pageButton = (key: RailPage) => {
    const on = pageOn(key);
    return hoverable(
      key,
      <button
        key={key}
        type="button"
        data-rail-item={key}
        aria-current={on ? "page" : undefined}
        onClick={() => openPage(key)}
        className={`${ITEM_CLASS} ${on ? ITEM_ON : ITEM_OFF}`}
      >
        <ItemBody glyph={RAIL_PAGES[key].glyph} label={RAIL_PAGES[key].label} on={on} />
      </button>,
    );
  };
  /*
    放不下时挪进「更多」（作者 11-17，单子 order-rail-overflow）：量中间那几组的自然高（`listRef`，里面那一层不被压）和它那一格给得出的高（`pagesRef`），
    差多少就按 `RAIL_SQUEEZE_ORDER` 挪几项（`squeezeCount`）。每一项高照「更多」那一颗量（同一身皮）。窗口变高、开发者模式关掉，下一次量就挪回来。
    jsdom 里量出来都是 0：一项都不挪。横着（在上 / 在下，作者 11-19）量的是宽：中间那几组的自然宽和那一格给得出的宽，每挪一项省「更多」那一颗的宽，
    先后同竖着（单子 A 第 2 条「照 11-17 的先后」）。
  */
  const squeezable = RAIL_SQUEEZE_ORDER.filter((key) => key !== "debug" || developer);
  const navRef = useRef<HTMLElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [squeezed, setSqueezed] = useState(0);
  const moved = Math.min(squeezed, squeezable.length);
  const movedRef = useRef(moved);
  const availableRef = useRef(squeezable.length);
  useLayoutEffect(() => {
    movedRef.current = moved;
    availableRef.current = squeezable.length;
  });
  useLayoutEffect(() => {
    const box = pagesRef.current;
    const list = listRef.current;
    const more = moreRef.current;
    if (box === null || list === null || more === null) return;
    const measure = () => {
      const step = (vertical ? more.offsetHeight : more.offsetWidth) + RAIL_ITEM_GAP;
      // 现在挪走了 `movedRef` 项，那一格因此多了这么多高（横着是宽）：加回去就是「一项都不挪时差多少」。
      const natural = vertical ? list.offsetHeight : list.offsetWidth;
      const room = vertical ? box.clientHeight : box.clientWidth;
      const deficit = natural - room + movedRef.current * step;
      setSqueezed(squeezeCount(deficit, step, availableRef.current));
      /*
        横着时中间那几组居中（`centerShift`，单子 F）：直接写那一层的左外边距（不走 React：不多画一遍；外边距不算进 `offsetWidth`，上面量自然宽不受它影响，
        那一格的宽也不跟着变——不会引出下一次量）。挪进「更多」以后右头那一组变窄、这一格变宽，`ResizeObserver` 再量一次、再摆。竖着照旧顶头排（CONTROL 定）。
      */
      const nav = navRef.current;
      const first = list.firstElementChild;
      const last = list.lastElementChild;
      // 量不出宽（没排版，jsdom）就不摆、也不去量位置：别的页「滚到哪一行认第一个量过的」那一类探针（`volumes.test` 的 `scrolledRow`）不该数到图标栏。
      if (vertical || room <= 0 || nav === null || first === null || last === null) {
        list.style.marginLeft = "";
      } else {
        const bar = nav.getBoundingClientRect();
        // 看得见的那一截按它离那一层多远量（量的是相对位置，那一层现在的外边距不影响）。
        const from = list.getBoundingClientRect().left;
        const head = first.getBoundingClientRect().left;
        const content = { lead: head - from, width: last.getBoundingClientRect().right - head };
        // 这一格一项都不挪时多宽：现在挪走了 `movedRef` 项，每项让出 `step`（同上面「差多少」那一算）。
        const roomAsIfNoneMoved = room - movedRef.current * step;
        list.style.marginLeft = `${centerShift(bar, { left: box.getBoundingClientRect().left, width: roomAsIfNoneMoved }, natural, content)}px`;
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(list);
    return () => observer.disconnect();
  }, [squeezable.length, vertical]);
  const inMenu = new Set<RailSqueezable>(squeezable.slice(0, moved));
  /*
    浮窗那一格的挂点：在图标栏里就在原来的位置；挪进「更多」时挪到「更多」那一格里（带 `FLOAT_SLOT_IN_MENU`），`FloatLauncher` 跟着 portal 过去、不画自己那颗按钮，
    列表贴着「更多」弹。挂点要稳的回调：每次画都换一个新函数的话，外面那一层每画一次都要先收到 `null` 再收到这个节点。
  */
  const floatSlotNode = useRef<HTMLDivElement | null>(null);
  const floatSlotRef = useCallback(
    (node: HTMLDivElement | null) => {
      floatSlotNode.current = node;
      floatSlot(node);
    },
    [floatSlot],
  );
  /** 挪进「更多」里的那几项（照图标栏里从上到下的顺序：调试、历史、浮窗、设置），画在原来那几项上面，中间一条分隔线。 */
  const movedRows = (close: () => void) => {
    const rows = RAIL_BOTTOM_ORDER.filter((key) => inMenu.has(key));
    if (rows.length === 0) return null;
    return (
      <>
        {rows.map((key) =>
          key === "float" ? (
            <button
              key={key}
              type="button"
              data-rail-more-moved={key}
              onClick={(event) => {
                close();
                const detail: FloatListOpenDetail = { keyboard: event.detail === 0, returnFocus: () => moreRef.current?.focus() };
                floatSlotNode.current?.dispatchEvent(new CustomEvent(FLOAT_LIST_OPEN, { detail }));
              }}
              className={MENU_ROW}
            >
              <Glyph name="railWindows" />
              浮窗
            </button>
          ) : (
            <MovedPageRow
              key={key}
              page={key}
              on={pageOn(key)}
              onClick={() => {
                close();
                openPage(key);
              }}
            />
          ),
        )}
        <Rule className="my-1" />
      </>
    );
  };
  const currentInMenu = RAIL_BOTTOM_ORDER.some((key) => key !== "float" && inMenu.has(key) && pageOn(key));
  return (
    <nav
      ref={navRef}
      aria-label={RAIL_NAV_LABEL}
      data-icon-rail=""
      data-rail-position={position}
      style={vertical ? { width: ICON_RAIL_WIDTH } : { height: ICON_RAIL_HEIGHT }}
      /*
        整条不滚（不写 `overflow`）：「更多」菜单、浮窗列表都从底下那一组往右弹出去，`overflow` 不是 `visible` 会把它们裁掉。~~整条约 600px 高，
        1280×800 放得下~~——窗口矮过整条（约 600px），中间那几组换页的会被挤出窗口、点不到（e2e 在 330～480 高的窗口里量到「设定卡」在视口外）。
        所以只让中间那几组自己竖着滚（`data-rail-pages`，不显滚动条），书架钉在顶上、浮窗 / 设置 / 更多钉在底下，弹出去的东西不经过会裁的那一层。
        横着（作者 11-19）同一个道理转过来：书架钉在左头、历史 / 浮窗 / 设置 / 更多钉在右头，中间那几组横着滚。分隔那一道边线贴着朝里的那一边。
      */
      className={`flex shrink-0 items-center bg-(color:--c-ece5dc) ${RAIL_FRAME[position]}`}
    >
      {exit !== null && (
        <>
          {/*
            ~~顶栏左上角那颗 ←~~（作者 11-14：「左上角返回按钮做到最左侧边栏左上角」）。同一个 `beginExit`：先把合并器推出去、等保存落地才走，
            保存失败停在这本书里（理由写在 `VariantA.tsx` 的 `beginExit` 上面）。可访问名照旧「回到书架」——字是「书架」，名字里含着它。
          */}
          <button type="button" aria-label="回到书架" title="退出作品，回到书架" data-rail-item="shelf" onClick={exit} className={`${ITEM_CLASS} ${ITEM_OFF}`}>
            <ItemBody glyph="railBack" label="书架" on={false} />
          </button>
        </>
      )}
      {/*
        ~~「侧栏」（作者 11-15 批，单子 order-tabs 第 3 节：「最左边栏的书架下面加一个汉堡菜单按钮叫侧栏」）~~——作者 11-20 挪到列表栏书名左边、收起后在最左那一组标签栏头
        （单子 order-1119-layout-text F 第 2 条，`tabs/SidebarToggle.tsx`）。书架下面那一道短线竖着照旧；横着不画：中间那几组居中以后离书架远了，
        每一组自己前面有一道竖线（`Divider`），书架后面再来一道就是两道线夹着一片空。~~每一组~~：头一组「创作」前面那道作者 11-20 也拿掉了（单子 order-rail-noline，`Divider`）。
      */}
      {exit !== null && vertical && <div aria-hidden="true" className="mt-[10px] h-px w-9 shrink-0 bg-(color:--c-d8cfc4)" />}
      <div
        ref={pagesRef}
        data-rail-pages=""
        onWheel={vertical ? undefined : scrollAcross}
        className={`flex flex-1 items-center [scrollbar-width:none] ${vertical ? "min-h-0 w-full flex-col overflow-y-auto" : "min-w-0 self-stretch overflow-x-auto"}`}
      >
      {/*
        里面这一层不被压（`shrink-0`）：量它就是中间那几组的自然高（横着是宽，挪不挪进「更多」照它算）。`flex-col` 让第一组的上外边距算在它里头、不漏出去
        （横着同理是左外边距）。
      */}
      <div ref={listRef} data-rail-pages-list="" className={`flex shrink-0 items-center ${vertical ? "w-full flex-col py-px" : "flex-row px-px"}`}>
      {RAIL_GROUPS.map((group, index) => (
        <div
          key={group.label}
          role="group"
          aria-label={group.label}
          className={`flex shrink-0 items-center gap-[2px] ${vertical ? "flex-col" : "flex-row"} ${
            // 横着时头一组离书架同组和组之间一样空 12（书架后面那道短线横着不画了，~~`ml-1.5`~~）：挤到贴着书架时也是这一道空（单子 F 补「留同样的间距」）。
            index === 0 ? (exit !== null ? (vertical ? "mt-1.5" : "ml-3") : "") : vertical ? "mt-3" : "ml-3"
          }`}
        >
          <Divider label={group.label} vertical={vertical} first={index === 0} />
          {group.items.map((item) => {
            const on = isOn(item);
            return hoverable(
              item.key,
              <button
                key={item.key}
                type="button"
                data-rail-item={item.key}
                aria-current={on ? "page" : undefined}
                onClick={() => go(item)}
                className={`${ITEM_CLASS} ${on ? ITEM_ON : ITEM_OFF}`}
              >
                <ItemBody glyph={item.glyph} label={item.label} on={on} />
              </button>,
            );
          })}
        </div>
      ))}
      </div>
      </div>
      <div
        data-rail-bottom=""
        className={`flex shrink-0 items-center gap-[2px] border-(color:--c-ded4c9) ${vertical ? "mt-3 w-14 flex-col border-t pt-2" : "ml-3 flex-row border-l pl-2"}`}
      >
        {/* 调试（单子 order-debug-mode 第 1 节：「侧边栏有一个单独的调试按钮在历史上，也在左下方的区里」）：开发者模式开着才有。 */}
        {developer && !inMenu.has("debug") && pageButton("debug")}
        {!inMenu.has("history") && pageButton("history")}
        {/* 浮窗：那颗按钮由 `FloatWindows` 画、portal 进来（它的列表、开关都在那边，这里只给个位置）。 */}
        {!inMenu.has("float") && <div ref={floatSlotRef} data-rail-float-slot="" className="contents" />}
        {/* 设置：~~开设置框（原来作品菜单里的「项目设置」）~~——作者 11-15「设置也做成全局页面吧」：换到设置页。 */}
        {!inMenu.has("settings") && pageButton("settings")}
        <MoreButton
          position={position}
          menu={moreMenu}
          moved={movedRows}
          currentInside={currentInMenu}
          buttonRef={moreRef}
          floatSlot={inMenu.has("float") ? floatSlotRef : null}
        />
      </div>
    </nav>
  );
}

/** 左下那一组里打开一页的那几颗（调试 / 历史 / 设置）。 */
type RailPage = "debug" | "history" | "settings";
const RAIL_PAGES: Record<RailPage, { label: string; glyph: string }> = {
  debug: { label: "调试", glyph: "railDebug" },
  history: { label: "历史", glyph: "railHistory" },
  settings: { label: "设置", glyph: "railSliders" },
};
/** 左下那一组从上到下（挪进「更多」以后在菜单里也照这个顺序）。 */
const RAIL_BOTTOM_ORDER: readonly RailSqueezable[] = ["debug", "history", "float", "settings"];

/**
 * 整条的框（作者 11-19 四个位置）：竖着占满高、上下留 12；横着占满宽、左右留 12、上下 5（一项 47 高，整条 57）。那一道边线画在朝里的那一边（在左画右边、
 * 在上画下边……），同原来竖在最左时的右边线。
 */
const RAIL_FRAME: Record<RailPosition, string> = {
  left: "h-full flex-col border-r border-(color:--c-ded4c9) py-3",
  // 在右、在下：DOM 里照旧排在最前（换位置不重挂别的东西），`order-last` 画到最后（`VariantA` 的 `Workbench` 那一层横排 / 竖排跟着位置换）。
  right: "order-last h-full flex-col border-l border-(color:--c-ded4c9) py-3",
  top: "w-full flex-row border-b border-(color:--c-ded4c9) px-3 py-[5px]",
  bottom: "order-last w-full flex-row border-t border-(color:--c-ded4c9) px-3 py-[5px]",
};

/** 那一颗叫什么（悬停那张列表的读屏名「开着的「正文」」）。 */
function railLabelOf(kind: TabKind): string {
  for (const group of RAIL_GROUPS) for (const item of group.items) if (item.key === kind) return item.label;
  return kind in RAIL_PAGES ? RAIL_PAGES[kind as RailPage].label : kind;
}

/**
 * 图标栏悬停那张列表（作者 11-19 原话「参考浮窗设计，上面会弹出一个tooltip显示所有开着的标签页：XXX [左]（开着的名字）、XXX [右]（开着的名字），以及最下面的新建页面……
 * 注意tooltip的每个item旁边也有 x」，11-20「移动上去就弹列表」，单子 order-rail-hover）：开着的**这一种**页面每一个一行（`copiesOfKind`：正文那颗列所有开着的正文标签，
 * 不管哪一章——CONTROL 定），最下面「新建页面」；一个都没开着就只有「新建页面」。行和盒子在 `OpenCopiesMenu.tsx`（`CopiesRows` / `COPIES_BOX`；~~同点出来那张一份样子~~，那张作者 11-21 拆了）。
 * - 点一行：切过去（不挪），收起。×：关那个标签、这一行跟着没了，不收。「新建页面」：在正在操作的那一组新开一个（同标签栏 [+]，`tabs.openNew`；~~同点按钮本身~~——作者 11-21 起
 *   点按钮本身开着时是切到最近用过的那一份，`tabs.openOrSwitch`），收起。
 * - 往窗口里面弹（同 `railPopupPlacement`）：在上往下、在下往上、在左往右、在右往左；横着时左右、竖着时上下夹在窗口里，太长自己滚。`fixed`、`popup` 那一层：中间那几组在
 *   会滚的那一层里，`absolute` 会被它裁掉；压着标签栏、浮窗。朝按钮那一边垫一道 8 的空（`pt-2` 这一类）、贴着按钮：鼠标从按钮挪进来一路都在这一层里，不收。
 * - 只在开出来那一刻摆（行少了不挪：作者正对着那几行点 ×，同点出来那张）；在下的照底边摆（`bottom`），行少了照旧贴着按钮。
 */
function RailTabsList({ kind, tabs, position, onDone }: { kind: TabKind; tabs: TabsApi; position: RailPosition; onDone: () => void }) {
  const session = useSession();
  const placeRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ place: CSSProperties; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    const place = placeRef.current;
    // 按钮就是外面那一层（`data-rail-hover`）里的那一颗。
    const button = place?.parentElement?.querySelector<HTMLElement>("[data-rail-item]") ?? null;
    if (place === null || button === null) return;
    const rect = button.getBoundingClientRect();
    const width = window.innerWidth;
    const height = window.innerHeight;
    const clampX = (left: number) => Math.min(Math.max(HOVER_MARGIN, left), Math.max(HOVER_MARGIN, width - place.offsetWidth - HOVER_MARGIN));
    const clampY = (top: number) => Math.min(Math.max(HOVER_MARGIN, top), Math.max(HOVER_MARGIN, height - place.offsetHeight - HOVER_MARGIN));
    // 垫着的那道空（8）也算在这一层里：列表本身离窗口边至少 `HOVER_MARGIN`。
    const pad = 8;
    switch (position) {
      case "top":
        setAt({ place: { left: clampX(rect.left), top: rect.bottom }, maxHeight: height - rect.bottom - pad - HOVER_MARGIN });
        break;
      case "bottom":
        setAt({ place: { left: clampX(rect.left), bottom: height - rect.top }, maxHeight: rect.top - pad - HOVER_MARGIN });
        break;
      case "left":
        setAt({ place: { left: rect.right, top: clampY(rect.top) }, maxHeight: height - 2 * HOVER_MARGIN });
        break;
      case "right":
        setAt({ place: { right: width - rect.left, top: clampY(rect.top) }, maxHeight: height - 2 * HOVER_MARGIN });
        break;
    }
    // 只在开出来那一刻摆（见上）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position]);
  const pad = { top: "pt-2", bottom: "pb-2", left: "pl-2", right: "pr-2" }[position];
  return (
    <div
      ref={placeRef}
      role="group"
      aria-label={`开着的「${railLabelOf(kind)}」`}
      data-rail-tabs={kind}
      data-rail-tabs-place={position}
      style={{ ...(at?.place ?? { left: 0, top: 0 }), visibility: at === null ? "hidden" : undefined }}
      className={`fixed ${LAYER.popup} ${pad}`}
      // 滚轮在列表上：别带着中间那几组横着滚（`scrollAcross`），列表就离开按钮了。
      onWheel={(event) => event.stopPropagation()}
    >
      <div ref={boxRef} data-rail-tabs-box="" style={{ width: COPIES_WIDTH, maxHeight: at?.maxHeight }} className={`overflow-y-auto ${COPIES_BOX}`}>
        <CopiesRows
          boxRef={boxRef}
          rows={copiesOfKind(tabs.state, kind)}
          shown={(copy) => copyShown(tabs.state, tabs.floatShown, copy)}
          labelOf={(tab) => tabFullTitle(session.planWork, tab)}
          onPick={(copy) => {
            onDone();
            tabs.switchTo(copy.tab.id);
          }}
          onCreate={() => {
            onDone();
            tabs.openNew(kind);
          }}
          onClose={(copy) => tabs.closeCopy(copy)}
          tabbable={false}
        />
      </div>
    </div>
  );
}

/** 「更多」菜单里一行（同 `VariantA` 递进来的那几行：图标 + 名字）。 */
const MENU_ROW = "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-(color:--c-f5f1eb)";

/** 挪进「更多」里的调试 / 历史 / 设置：当前在那一页时同图标栏里那一颗一样标出来（琥珀色字、加粗、`aria-current="page"`）。 */
function MovedPageRow({ page, on, onClick }: { page: RailPage; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-rail-more-moved={page}
      aria-current={on ? "page" : undefined}
      onClick={onClick}
      className={`${MENU_ROW} ${on ? "bg-(color:--c-f5f1eb) font-semibold text-(color:--c-8b5716)" : ""}`}
    >
      <Glyph name={RAIL_PAGES[page].glyph} />
      {RAIL_PAGES[page].label}
    </button>
  );
}

/**
 * 「更多」：点开是一张弹出菜单，项目和原来右上角「···」作品菜单里一样（除了「项目设置」挪成了「设置」那一项）。菜单贴着这一项往窗口里面弹
 * （`railPopupPlacement`：在左往右、底边对齐——这一项在左下角，往上长；在右镜像；在上往下、在下往上，右边对齐）。点菜单外面、按 Esc 收起；Esc 收起时焦点还给这一项。
 *
 * 左下那一组放不下时（单子 order-rail-overflow）：挪进来的那几项画在菜单最上面（`moved`）；当前那一页在里面时这一颗右上角一个小点（`currentInside`）——
 * 不穿选中那一身：「更多」是弹出来的，不是页（文件头「两种按钮」）。浮窗也挪进来时它的挂点在这一格里（`floatSlot`），浮窗列表贴着这一颗弹。
 */
function MoreButton({
  position,
  menu,
  moved,
  currentInside,
  buttonRef,
  floatSlot,
}: {
  position: RailPosition;
  menu: (close: () => void) => ReactNode;
  moved: (close: () => void) => ReactNode;
  currentInside: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  floatSlot: ((node: HTMLDivElement | null) => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // 菜单开着时悬停列表、浮窗列表不弹（`railPopup.ts`）：画出来那一刻就记上，收起、卸下时记回去。
  useLayoutEffect(() => {
    if (!open) return;
    setRailMenuOpen(true);
    return () => setRailMenuOpen(false);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target) === true) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        data-rail-item="more"
        aria-expanded={open}
        aria-description={currentInside ? "当前页面在这里面" : undefined}
        onClick={() => {
          // 点开那一下：开着的悬停列表 / 浮窗列表当场收（`railPopup.ts`）。
          if (!open) announceRailPopup("more");
          setOpen(!open);
        }}
        className={`relative ${ITEM_CLASS} ${ITEM_OFF}`}
      >
        <ItemBody glyph="railMore" label="更多" on={false} />
        {currentInside && (
          <span data-rail-more-current="" aria-hidden="true" className="absolute right-[13px] top-[6px] h-[6px] w-[6px] rounded-full bg-(color:--c-8b5716)" />
        )}
      </button>
      {floatSlot !== null && <div ref={floatSlot} data-rail-float-slot={FLOAT_SLOT_IN_MENU} className="contents" />}
      {open && (
        // 同原来作品菜单：一层普通的框，里面是按钮（不标 `role="menu"`：那要求里面是 `menuitem`、方向键走，原来那张也不是）。
        // 贴着这一颗往窗口里面弹（`railPopupPlacement`：在左往右、在右往左、在上往下、在下往上）。外面这一层只管位置，留出 8 的缝。
        <div data-rail-more-menu-place={position} className={`absolute ${railPopupPlacement(position)} ${LAYER.popup}`}>
          <div data-rail-more-menu="" className="w-52 rounded-xl border border-(color:--c-d8cfc4) bg-white p-1.5 text-(color:--c-4d4742) shadow-xl">
            {moved(() => setOpen(false))}
            {menu(() => setOpen(false))}
          </div>
        </div>
      )}
    </div>
  );
}
