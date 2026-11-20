import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ICON_RAIL_HEIGHT, ICON_RAIL_WIDTH, railIsVertical, useRailPosition, type RailPosition } from "../appearance";
import { useDeveloperMode } from "../developerMode";
import { LAYER } from "../layers";
import { useSession, type Session } from "../session";
import { focusedTab, type TabKind, type TabPlace } from "../tabs/tabModel";
import { useOptionalTabs, type TabsApi } from "../tabs/TabsProvider";
import type { Page, PlanPane, Surface, WorldPane } from "../types";
import { Glyph, Rule } from "../ui";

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

/**
 * 点图标栏的一项开哪一个地方（作者 11-15 批，单子 order-tabs 第 1 节）：整书视图（故事线、大纲、时间轴、时序图、历史、设置）每种一份；正文 / 设定卡 /
 * 参考资料开最近看过的那一章 / 那张卡 / 那份（会话里那一份导航记着的，没有就那一页自己落到第一个）；协作开那一个协作标签。
 */
function railPlace(kind: TabKind, session: Session): TabPlace {
  if (kind === "write") return { kind, target: session.chapterId };
  if (kind === "setting") {
    if (session.settingView === "relation" && session.relationId !== null) return { kind, target: `relation:${session.relationId}` };
    return { kind, target: session.conceptId === null ? null : `concept:${session.conceptId}` };
  }
  if (kind === "material") return { kind, target: session.materialId };
  return { kind, target: null };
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
  /**
   * 点一项：标签页那一层在时开在刚操作的那一组（`railPlace`，`tabs.open`）；那一页已经开着就切到开着的那一个、不弹小列表（图标栏不报「要开那一页」，`lastGesture.ts`；
   * ~~照「只有一份」：开着就切过去 / 挪过来~~——作者 11-19 不挪了，单子 order-1119-layout-text D 第 1 条）；~~换到那一页（`resumePage` + `setPlanPane` /
   * `setWorldPane`）~~（单挂图标栏的测试照旧换页）。
   */
  const go = (item: RailItem) => {
    if (tabs !== null) {
      // 协作（第二期，单子 5.1）：刚操作的那一组里有协作主页就切过去，没有就新开一个。
      if (item.key === "collab") tabs.collab.openHome();
      else tabs.open(railPlace(item.key, session));
      return;
    }
    if (item.surface === null) return;
    session.resumePage(item.surface);
    if (item.surface === "plan" && item.pane !== undefined) session.setPlanPane(item.pane as PlanPane);
    if (item.surface === "world" && item.pane !== undefined) session.setWorldPane(item.pane as WorldPane);
  };
  /** 调试 / 历史 / 设置那几颗亮不亮、点了去哪（在图标栏里、挪进「更多」里都是这一份：亮的规矩同内容页那几颗，含第三期「刚操作的是浮窗里那一页」）。 */
  const pageOn = (key: RailPage) => (tabs !== null ? kindOn === key : session.page === key);
  /** 点了开那一页（`tabs.open`）：已经开着（组里、浮窗里）就切到开着的那一个（浮窗里的就把那个浮窗摆到眼前），不弹小列表（图标栏不报，`lastGesture.ts`）。 */
  const openPage = (key: RailPage) => (tabs !== null ? tabs.open({ kind: key, target: null }) : session.resumePage(key satisfies Page));
  /** 调试 / 历史 / 设置那几颗（打开一页的，同内容页那几颗一身皮、一样亮）。 */
  const pageButton = (key: RailPage) => {
    const on = pageOn(key);
    return (
      <button
        type="button"
        data-rail-item={key}
        aria-current={on ? "page" : undefined}
        onClick={() => openPage(key)}
        className={`${ITEM_CLASS} ${on ? ITEM_ON : ITEM_OFF}`}
      >
        <ItemBody glyph={RAIL_PAGES[key].glyph} label={RAIL_PAGES[key].label} on={on} />
      </button>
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
            return (
              <button
                key={item.key}
                type="button"
                data-rail-item={item.key}
                aria-current={on ? "page" : undefined}
                onClick={() => go(item)}
                className={`${ITEM_CLASS} ${on ? ITEM_ON : ITEM_OFF}`}
              >
                <ItemBody glyph={item.glyph} label={item.label} on={on} />
              </button>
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
        onClick={() => setOpen((was) => !was)}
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
