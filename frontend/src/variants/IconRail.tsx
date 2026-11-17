import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ICON_RAIL_WIDTH } from "../appearance";
import { useDeveloperMode } from "../developerMode";
import { LAYER } from "../layers";
import { useSession, type Session } from "../session";
import { focusedTab, type TabKind, type TabPlace } from "../tabs/tabModel";
import { useOptionalTabs, type TabsApi } from "../tabs/TabsProvider";
import type { Page, PlanPane, Surface, WorldPane } from "../types";
import { Glyph, Rule } from "../ui";

/**
 * 最左边那一条图标栏（作者 11-14，exp 原型 `proto-rail4.mjs` 定稿；单子 order-left-rail）。作者原话：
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

/** 「创作」「故事计划」「世界观」那三处：细线中间一行小字，不能点。 */
function Divider({ label }: { label: string }) {
  return (
    <div aria-hidden="true" className="mb-1 mt-[10px] flex w-14 items-center gap-1 text-[10px] tracking-[0.08em] text-(color:--c-a1968b)">
      <i className="h-px flex-1 bg-(color:--c-d8cfc4)" />
      <b className="whitespace-nowrap font-medium">{label}</b>
      <i className="h-px flex-1 bg-(color:--c-d8cfc4)" />
    </div>
  );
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
   * 点一项：标签页那一层在时开在刚操作的那一组（`railPlace`，照「只有一份」：开着就切过去 / 挪过来）；~~换到那一页（`resumePage` + `setPlanPane` /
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
  /** 点了开那一页：照「只有一份」，已经在浮窗里就把那个浮窗摆到眼前、不另开（第三期，`tabs.open`）。 */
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
    jsdom 里量出来都是 0：一项都不挪。
  */
  const squeezable = RAIL_SQUEEZE_ORDER.filter((key) => key !== "debug" || developer);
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
      const step = more.offsetHeight + RAIL_ITEM_GAP;
      // 现在挪走了 `movedRef` 项，那一格因此多了这么多高：加回去就是「一项都不挪时差多少」。
      const deficit = list.offsetHeight - box.clientHeight + movedRef.current * step;
      setSqueezed(squeezeCount(deficit, step, availableRef.current));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(list);
    return () => observer.disconnect();
  }, [squeezable.length]);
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
      aria-label={RAIL_NAV_LABEL}
      data-icon-rail=""
      style={{ width: ICON_RAIL_WIDTH }}
      /*
        整条不滚（不写 `overflow`）：「更多」菜单、浮窗列表都从底下那一组往右弹出去，`overflow` 不是 `visible` 会把它们裁掉。~~整条约 600px 高，
        1280×800 放得下~~——窗口矮过整条（约 600px），中间那几组换页的会被挤出窗口、点不到（e2e 在 330～480 高的窗口里量到「设定卡」在视口外）。
        所以只让中间那几组自己竖着滚（`data-rail-pages`，不显滚动条），书架钉在顶上、浮窗 / 设置 / 更多钉在底下，弹出去的东西不经过会裁的那一层。
      */
      className="flex h-full shrink-0 flex-col items-center border-r border-(color:--c-ded4c9) bg-(color:--c-ece5dc) py-3"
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
      {/* 「侧栏」（作者 11-15 批，单子 order-tabs 第 3 节：「最左边栏的书架下面加一个汉堡菜单按钮叫侧栏，点击后可以收回/展开左侧栏」）：记住（这本书重开照旧）。 */}
      {tabs !== null && (
        <button
          type="button"
          data-rail-item="sidebar"
          aria-label="侧栏"
          aria-expanded={!tabs.sidebarCollapsed}
          title={tabs.sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
          onClick={() => tabs.setSidebarCollapsed(!tabs.sidebarCollapsed)}
          className={`mt-1 ${ITEM_CLASS} ${ITEM_OFF}`}
        >
          <ItemBody glyph="railSidebar" label="侧栏" on={false} />
        </button>
      )}
      {(exit !== null || tabs !== null) && <div aria-hidden="true" className="mt-[10px] h-px w-9 bg-(color:--c-d8cfc4)" />}
      <div ref={pagesRef} data-rail-pages="" className="flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto [scrollbar-width:none]">
      {/* 里面这一层不被压（`shrink-0`）：量它就是中间那几组的自然高（挪不挪进「更多」照它算）。`flex-col` 让第一组的上外边距算在它里头、不漏出去。 */}
      <div ref={listRef} data-rail-pages-list="" className="flex w-full shrink-0 flex-col items-center py-px">
      {RAIL_GROUPS.map((group, index) => (
        <div
          key={group.label}
          role="group"
          aria-label={group.label}
          className={`flex shrink-0 flex-col items-center gap-[2px] ${index === 0 ? (exit !== null ? "mt-1.5" : "") : "mt-3"}`}
        >
          <Divider label={group.label} />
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
      <div data-rail-bottom="" className="mt-3 flex w-14 shrink-0 flex-col items-center gap-[2px] border-t border-(color:--c-ded4c9) pt-2">
        {/* 调试（单子 order-debug-mode 第 1 节：「侧边栏有一个单独的调试按钮在历史上，也在左下方的区里」）：开发者模式开着才有。 */}
        {developer && !inMenu.has("debug") && pageButton("debug")}
        {!inMenu.has("history") && pageButton("history")}
        {/* 浮窗：那颗按钮由 `FloatWindows` 画、portal 进来（它的列表、开关都在那边，这里只给个位置）。 */}
        {!inMenu.has("float") && <div ref={floatSlotRef} data-rail-float-slot="" className="contents" />}
        {/* 设置：~~开设置框（原来作品菜单里的「项目设置」）~~——作者 11-15「设置也做成全局页面吧」：换到设置页。 */}
        {!inMenu.has("settings") && pageButton("settings")}
        <MoreButton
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
 * 「更多」：点开是一张弹出菜单，项目和原来右上角「···」作品菜单里一样（除了「项目设置」挪成了「设置」那一项）。菜单贴着这一项、往右弹、
 * 底边对齐（这一项在左下角，往上长）。点菜单外面、按 Esc 收起；Esc 收起时焦点还给这一项。
 *
 * 左下那一组放不下时（单子 order-rail-overflow）：挪进来的那几项画在菜单最上面（`moved`）；当前那一页在里面时这一颗右上角一个小点（`currentInside`）——
 * 不穿选中那一身：「更多」是弹出来的，不是页（文件头「两种按钮」）。浮窗也挪进来时它的挂点在这一格里（`floatSlot`），浮窗列表贴着这一颗弹。
 */
function MoreButton({
  menu,
  moved,
  currentInside,
  buttonRef,
  floatSlot,
}: {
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
        <div
          data-rail-more-menu=""
          className={`absolute bottom-0 left-full ml-2 ${LAYER.popup} w-52 rounded-xl border border-(color:--c-d8cfc4) bg-white p-1.5 text-(color:--c-4d4742) shadow-xl`}
        >
          {moved(() => setOpen(false))}
          {menu(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
