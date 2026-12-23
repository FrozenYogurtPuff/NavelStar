import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { usePageMemoryPeek, usePageMemoryWrite, useRemembered, useRestorePageScroll } from "../pageMemory";
import { useSession } from "../session";
import { firstChar, type StripItem, type StripList } from "../tabs/ListStrip";
import { Glyph } from "../ui";
import { LeftRail, useRailInStrip } from "../variants/LeftRail";
import { LIST_ROW, LIST_ROW_NAME, LIST_ROW_OFF, LIST_ROW_ON, ListHead, ListNote, ListSearch, ListSection } from "../variants/ListSkeleton";
import { AppearancePanel } from "./AppearancePanel";
import { TypographySettingsPanel } from "./TypographySettingsPanel";
import { AboutPanel } from "./AboutPanel";
import { DeveloperPanel } from "./DeveloperPanel";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { UsagePanel } from "./UsagePanel";
import { ModelPanel } from "./ModelPanel";
import {
  categoriesFor,
  GENERAL_SETTINGS_TITLE,
  SETTINGS_PAGE_GROUPS,
  settingsCategoryMatches,
  type SettingsCategory,
  type SettingsCategoryId,
  type SettingsLanding,
} from "./panel";
import { PersonaPanel } from "./PersonaPanel";
import { SkillsPanel } from "./SkillsPanel";
import { BackupRootPanel } from "./BackupRootPanel";
import { WorksRootPanel } from "./WorksRootPanel";
import { ConnectPanel } from "./ConnectPanel";
import { WritingRulesPanel } from "./WritingRulesPanel";

/** 每一节在面板里认哪一个元素（~~在 `SettingsModal` 里~~：书里那一支删了，落点只在设置页上）。 */
export const LANDING_TARGET: Readonly<Record<SettingsLanding["section"], string>> = {
  "context-windows": "[data-context-windows]",
};
/** 那一节等多久还没画出来就不等了（设置要从后端读回来）。 */
export const LANDING_WAIT_MS = 10_000;

/** 列表栏里每一类前面那一枚小图标（已有的 `Glyph`，不新画）。 */
const CATEGORY_GLYPH: Readonly<Record<SettingsCategoryId, string>> = {
  // 「外观」：一块调色盘（`ui.tsx` 的 `palette`）。
  appearance: "palette",
  // 「正文排版」：同正文工具栏「排版设置」那一颗（`ui.tsx` 的 `typography`）。
  typography: "typography",
  rules: "file",
  model: "sparkle",
  // 「在 AI 工具里连接」（MCP 第一步 1b）：一节链子。
  connect: "link",
  skills: "pen",
  persona: "thought",
  works: "folder",
  // 「用量」（EXPORTUSE 第 2 节）：同图标栏那颗图表（`ui.tsx` 的 `railChart`）。
  usage: "railChart",
  // 「快捷键」（FINDWRITE 第 6 节）：已有的 `plan`（⌘ 那个字形，不新画）。
  shortcuts: "plan",
  // 「开发者」：同图标栏「调试」那一颗（单子 order-debug-mode 第 1 节）。
  developer: "railDebug",
  // 「关于」（EXP-BATCH46 第 2 条）：版本号 + 更新说明——一颗小星（`ui.tsx` 的 `spark`，「这一版新了什么」）。
  about: "spark",
};

/** 中间那一块抬头上那一行小字：这一类跟着书走还是所有书一份。 */
const SCOPE_LINE: Readonly<Record<"book" | "general", string>> = {
  book: "本书",
  general: "通用 · 所有书都用这一份",
};

/**
 * 设置页（作者 11-15 批，单子 order-history-settings-pages：「设置也做成全局页面吧」；exp 截图 10 / 11）。~~书里的设置框（`SettingsModal`，「项目设置」）~~——
 * 书架上那颗照旧是框（只有通用那几类），书里一律是这一页。
 *
 * - 列表栏（同各页的骨架）：「设置」+ 搜索框（按分类名和每一类里的小节标题筛，`settingsCategoryMatches`）+ 两组：本书 · 写作守则；通用 · 所有书都用
 *   这一份 · 模型、技能、智能体人设、作品文件夹（`SETTINGS_PAGE_GROUPS`）。
 * - 中间：一行小字（本书 / 通用 · …）+ 衬线大字分类名 + 那一类原来的面板，内容一个字不改。
 * - 别处要落到某一类 / 某一节（停用告示和「窗口太小」那一句的「前往设置」、上下文清单里写作守则那一行、live 落到写作守则）走 `session.openSettingsAt`：换到这一页，
 *   照 `session.settingsRequest` 落一次（认 `requestId`，落过的不再落）；「上下文窗口设置」那一节先点开那一档、画出来以后滚到它（同原来设置框）。
 * - 换到别的页再回来：停在原来那一类、搜的词还在、滚到的位置还在（`pageMemory.tsx`）。
 */
export function SettingsPage({ mainStyle }: { mainStyle?: CSSProperties }) {
  const session = useSession();
  const categories = categoriesFor("work");
  const byId = new Map(categories.map((category) => [category.id, category] as const));
  const [active, setActive] = useRemembered<SettingsCategoryId>("settings:category", "model");
  const [query, setQuery] = useRemembered("settings:query", "");
  /** 落到哪一档（「上下文窗口设置」那一节要先点开那一档）：作者自己点过左边任何一类就不再带。 */
  const [landingProfile, setLandingProfile] = useRemembered<string | null>("settings:landing-profile", null);
  /** 这一次要滚到的那一节（落一次就清）。 */
  const [landingSection, setLandingSection] = useState<keyof typeof LANDING_TARGET | null>(null);
  /**
   * 「模型」那一类面板的挂载号：来一笔要点开某一档的请求就换一个，面板重挂、照 `initialProfileId` 点开那一档。`ModelPanel` 只在挂上时读一次
   * `initialProfileId`，~~设置框每次打开都是新挂的~~：设置页先画、请求在 effect 里才落，作者人在设置页上又从协作栏点「前往设置」时面板也早就挂着了——
   * 不换号那一档点不开、那一节永远画不出来（e2e long-chat-compress「前往设置」那一条红过）。
   */
  const [landingKey, setLandingKey] = useRemembered("settings:landing-key", 0);
  const peek = usePageMemoryPeek();
  const remember = usePageMemoryWrite();
  const mainRef = useRef<HTMLDivElement>(null);
  useRestorePageScroll("settings");

  // 别处要求落到某一类：新号落一次（挂上时也看一眼——从别处跳过来时这一页正好是刚挂上的）。
  const request = session.settingsRequest;
  useEffect(() => {
    if (request === null || peek("settings:request") === request.requestId) return;
    remember("settings:request", request.requestId);
    setActive(request.category);
    setLandingProfile(request.landing?.profileId ?? null);
    setLandingSection(request.landing?.section ?? null);
    if (typeof request.landing?.profileId === "string") setLandingKey(request.requestId);
  }, [request, peek, remember, setActive, setLandingProfile, setLandingKey]);

  /*
    落到那一节：那一节要等设置读回来、那一档点开才画，先看一眼、没有就盯着中间那一块的变化，画出来那一下滚过去（只滚一次），等满 `LANDING_WAIT_MS` 不等了
    （同原来设置框那一段）。
  */
  useEffect(() => {
    if (landingSection === null) return;
    const main = mainRef.current;
    if (main === null) return;
    const land = (): boolean => {
      const target = main.querySelector<HTMLElement>(LANDING_TARGET[landingSection]);
      if (target === null) return false;
      target.scrollIntoView?.({ block: "start" });
      target.setAttribute("data-settings-landed", "");
      setLandingSection(null);
      return true;
    };
    if (land()) return;
    const observer = new MutationObserver(() => {
      if (land()) observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true });
    const giveUp = setTimeout(() => observer.disconnect(), LANDING_WAIT_MS);
    return () => {
      observer.disconnect();
      clearTimeout(giveUp);
    };
  }, [landingSection, active]);

  const pick = (id: SettingsCategoryId) => {
    setActive(id);
    setLandingProfile(null);
  };

  const groups = SETTINGS_PAGE_GROUPS.map((group) => ({
    ...group,
    shown: group.ids
      .map((id) => byId.get(id))
      .filter((category): category is SettingsCategory => category !== undefined && settingsCategoryMatches(category, query)),
  }));
  const nothing = groups.every((group) => group.shown.length === 0);
  const activeCategory = byId.get(active) ?? categories[0];
  const activeGroup = SETTINGS_PAGE_GROUPS.find((group) => group.ids.includes(activeCategory.id))?.key ?? "general";

  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.9 节）：每一类一条，图标同那一行、字是类名头一个字；两组之间一道细线。
    搜索框不照（收起前框里留着字，竖条也不少几条）。点了同点那一行（走 ref 里最新的 `pick`）。
  */
  const inStrip = useRailInStrip();
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const stripPick = useCallback((key: string) => pickRef.current(key as SettingsCategoryId), []);
  const activeId = activeCategory.id;
  const strip = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const known = new Map(categories.map((category) => [category.id, category] as const));
    const items: StripItem[] = [];
    for (const group of SETTINGS_PAGE_GROUPS) {
      let first = true;
      for (const id of group.ids) {
        const category = known.get(id);
        if (category === undefined) continue;
        items.push({ key: id, glyph: CATEGORY_GLYPH[id], mark: category.mark ?? firstChar(category.label), title: category.label, current: id === activeId, breakBefore: first });
        first = false;
      }
    }
    return { label: GENERAL_SETTINGS_TITLE, items, pick: stripPick };
  }, [inStrip, categories, activeId, stripPick]);

  return (
    <>
      <LeftRail aria-label={GENERAL_SETTINGS_TITLE} strip={strip} className="flex min-h-0 flex-col">
        <ListHead title={GENERAL_SETTINGS_TITLE} />
        <ListSearch aria-label="搜索设置" placeholder="搜索设置" value={query} onChange={(event) => setQuery(event.target.value)} />
        <nav aria-label="设置分类" data-page-scroll="settings:list" className="min-h-0 flex-1 overflow-y-auto pb-3">
          {groups.map((group) =>
            group.shown.length === 0 ? null : (
              <div key={group.key} role="group" aria-label={group.title} data-settings-group={group.key}>
                <ListSection title={group.title} />
                <div className="flex flex-col gap-[2px]">
                  {group.shown.map((category) => {
                    const on = category.id === activeCategory.id;
                    return (
                      <button
                        key={category.id}
                        type="button"
                        aria-current={on ? "page" : undefined}
                        data-settings-category={category.id}
                        onClick={() => pick(category.id)}
                        className={`${LIST_ROW} ${on ? LIST_ROW_ON : LIST_ROW_OFF} text-left`}
                      >
                        <Glyph name={CATEGORY_GLYPH[category.id]} className="shrink-0 text-[13px] text-(color:--c-8d8277)" />
                        <span data-settings-name="" className={`${LIST_ROW_NAME} ${on ? "font-semibold" : ""}`}>
                          {category.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ),
          )}
          {nothing && <ListNote>没有找到「{query.trim()}」。</ListNote>}
        </nav>
      </LeftRail>
      <div
        ref={mainRef}
        data-settings-page=""
        data-page-scroll={`settings:main:${activeCategory.id}`}
        style={mainStyle}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-(color:--c-fffdf9)"
      >
        <div className="mx-auto max-w-[760px] px-10 pb-12 pt-9">
          <p data-settings-scope="" className="text-[12px] text-(color:--c-978c82)">
            {SCOPE_LINE[activeGroup]}
          </p>
          <h1 className="mt-1 font-serif text-[26px] font-semibold text-(color:--c-38332e)">{activeCategory.label}</h1>
          <div className="mt-6">
            {/*
              五类原来的面板，原样放进来（单子：「内容一个字不改」）。`ModelPanel` 的 `onLeave`：索引层查看窗里「跳到正文」那一下——~~先关查看窗、再关设置框、
              再跳~~，现在关查看窗、切到正文页再跳（切页是跳那一步自己做的，`session.jumpToParagraphs`），设置页的状态留着，这里什么都不用做。
            */}
            {activeCategory.id === "model" && <ModelPanel key={landingKey} scope="work" onLeave={() => undefined} initialProfileId={landingProfile} />}
            {activeCategory.id === "connect" && <ConnectPanel />}
            {/* 备份文件夹（EXP-BATCH46 第 1 条）：和作品文件夹同一页，放在它下面。 */}
            {activeCategory.id === "works" && (
              <>
                <WorksRootPanel />
                <BackupRootPanel />
              </>
            )}
            {activeCategory.id === "rules" && <WritingRulesPanel />}
            {activeCategory.id === "skills" && <SkillsPanel />}
            {activeCategory.id === "persona" && <PersonaPanel />}
            {activeCategory.id === "usage" && <UsagePanel />}
            {activeCategory.id === "shortcuts" && <ShortcutsPanel />}
            {activeCategory.id === "developer" && <DeveloperPanel />}
            {activeCategory.id === "about" && <AboutPanel />}
            {activeCategory.id === "appearance" && <AppearancePanel />}
            {activeCategory.id === "typography" && <TypographySettingsPanel />}
          </div>
        </div>
      </div>
    </>
  );
}
