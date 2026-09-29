import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { searchWork, type Fetched, type SearchResults } from "../api/writes";
import {
  CARD_FAMILIES,
  FULLTEXT_KINDS,
  groupRowId,
  hitsByCard,
  kindsOfFamilies,
  directoryRows,
  rowCard,
} from "../cardDirectory";
import { cardGlyph, cardTitle, cardTypeLabel, refKey, type CardKind, type CardRef } from "../cardTemplates";
import { SEARCH_TRUNCATED_NOTICE, searchFailureMessage } from "../search";
import type { Work } from "../types";
import { Glyph } from "../ui";
import { TreeList, useTreeListState } from "./TreeList";

/**
 * 浮窗的目录侧栏（设计 `docs/float-cards-design.md` §3，单子 F2）：搜索框 + 类型筛选 +「连正文一起搜」开关 + 十二类各一组的目录树，
 * 开着「连正文一起搜」时下面单列一段「正文命中」。目录的行从模板表来（`cardDirectory.ts`），画它的是和模态选择器同一份列表体（`TreeList`）。
 * 笔记那一组在最上面，底下一条淡分割线再接书里的那些组（作者 09-29）；筛选、搜索把哪一边整个拿掉了就没有线。
 *
 * - **点一行 = 在当前标签页打开；⌘ / Ctrl 点、中键点 = 后台新标签页**（设计 §4）。这里只把事件交上去，怎么开在 `FloatWindows`。
 * - **按标题搜**是前端现搜：即时、一个请求都不发、保留祖先（`TreeList` 那一套），设定 / 关系卡连别名一起认。
 * - **连正文一起搜**要问后端（`GET /search`）：防抖、空词不发、只认最后一次回来的（同 `SearchLayer` 那一道闸，否则改了词之后旧词的结果
 *   后回来会盖掉新的）。字段级的命中按卡合并，一张卡一行。
 * - 一打开，各组都**折着**，只摊开当前这张卡所在的那一组：大书一摊开就是几千行，侧栏只有 200px。在搜的时候折叠不算数（`TreeList`）。
 */

/** 侧栏多宽（设计 §3：约 200px）。 */
export const FLOAT_SIDEBAR_WIDTH_PX = 200;

/** 「连正文一起搜」敲完字停多久才发（同语义搜索那一条）。 */
export const FULLTEXT_DEBOUNCE_MS = 250;

/** 「连正文一起搜」那一段的抬头：只覆盖后端搜得到的那几类。 */
export const FULLTEXT_COVERAGE = `只搜${FULLTEXT_KINDS.map(cardTypeLabel).join("、")}`;

export function FloatSidebar({
  work,
  current,
  overlay,
  onOpen,
  onCreateNote,
  locked = false,
}: {
  work: Work;
  /** 当前标签页开着的那张卡：目录里那一行亮着。 */
  current: CardRef | null;
  /** 窄窗口里盖在内容上（抽屉）；宽窗口里贴在左边挤内容。 */
  overlay: boolean;
  onOpen: (card: CardRef, event: ReactMouseEvent) => void;
  /** 「笔记」那一组组头上的「＋ 新建笔记」（N2）。不给就不出这一颗。 */
  onCreateNote?: () => void;
  /** live 正画着 diff（`session.liveLocked`）：新建不了（新建出来那一张也写不进字）。 */
  locked?: boolean;
}) {
  const [families, setFamilies] = useState<ReadonlySet<string>>(new Set());
  const [fulltext, setFulltext] = useState(false);
  const kinds = useMemo(() => kindsOfFamilies(families), [families]);
  const rows = useMemo(() => directoryRows(work, kinds), [work, kinds]);
  const state = useTreeListState(rows, {
    initiallyCollapsed: () =>
      kindsOfFamilies(new Set())
        .filter((kind) => kind !== current?.kind)
        .map(groupRowId),
  });
  const query = state.query.trim();

  const [found, setFound] = useState<{ query: string; result: Fetched<SearchResults> } | null>(null);
  useEffect(() => {
    if (!fulltext || query === "") {
      setFound(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void searchWork(query).then((result) => {
        if (live) setFound({ query, result });
      });
    }, FULLTEXT_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [fulltext, query]);

  const toggleFamily = (family: string) =>
    setFamilies((held) => {
      const next = new Set(held);
      if (next.has(family)) next.delete(family);
      else next.add(family);
      return next;
    });

  const chip = (label: string, pressed: boolean, onClick: () => void) => (
    <button
      key={label}
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`rounded-md px-1.5 py-0.5 text-[11px] leading-4 transition ${
        pressed ? "bg-[#172c2a] text-white" : "bg-[#f0ece6] text-[#8d8277] hover:text-[#4d4742]"
      }`}
    >
      {label}
    </button>
  );

  const leading = (
    <div className="shrink-0 border-b border-[#eee5da] px-2 py-1.5">
      <div role="group" aria-label="按类型筛选" data-float-filter="" className="flex flex-wrap gap-1">
        {chip("全部", families.size === 0, () => setFamilies(new Set()))}
        {CARD_FAMILIES.map((family) => chip(family, families.has(family), () => toggleFamily(family)))}
      </div>
      <button
        type="button"
        aria-pressed={fulltext}
        data-float-fulltext=""
        onClick={() => setFulltext((was) => !was)}
        className={`mt-1.5 flex items-center gap-1 text-[11px] ${fulltext ? "text-[#9a5a00]" : "text-[#a0958a] hover:text-[#5c554e]"}`}
      >
        <span
          aria-hidden="true"
          className={`grid h-3 w-3 place-items-center rounded-sm border text-[9px] leading-none ${
            fulltext ? "border-[#9a5a00] bg-[#9a5a00] text-white" : "border-[#c2b6a9]"
          }`}
        >
          {fulltext ? "✓" : ""}
        </span>
        连正文一起搜
      </button>
    </div>
  );

  const after =
    fulltext && query !== "" ? (
      <FulltextHits work={work} query={query} found={found} kinds={kinds} current={current} onOpen={onOpen} />
    ) : null;

  return (
    <nav
      aria-label="目录"
      data-float-sidebar={overlay ? "overlay" : "push"}
      /*
        侧栏的底色、分隔线、投影算背景，跟着滑条走（`--float-shell`）；里面的字算文字，衰减一半（`--float-text`，包在下面那一格上）。这一格
        自己不挂 opacity，不然里面的字要乘上它（`floatOpacities`）。
      */
      style={{
        width: FLOAT_SIDEBAR_WIDTH_PX,
        backgroundColor: "color-mix(in srgb, #faf7f3 calc(var(--float-shell, 1) * 100%), transparent)",
        borderRightColor: "color-mix(in srgb, #e8e0d6 calc(var(--float-shell, 1) * 100%), transparent)",
        boxShadow: overlay
          ? "6px 0 18px color-mix(in srgb, rgba(73, 58, 43, 0.16) calc(var(--float-shell, 1) * 100%), transparent)"
          : undefined,
      }}
      className={`flex min-h-0 shrink-0 flex-col border-r ${
        overlay ? "absolute bottom-0 left-0 top-0 z-10 max-w-[calc(100%-20px)]" : ""
      }`}
    >
      <div data-float-sidebar-text="" style={{ opacity: "var(--float-text, 1)" }} className="flex min-h-0 flex-1 flex-col">
      <TreeList
        state={state}
        searchLabel="目录搜索"
        placeholder="搜卡名、别名…"
        compact
        leading={leading}
        after={after}
        multi={false}
        isSelected={(id) => current !== null && id === refKey(current)}
        blockedReason={() => null}
        headerAction={(row) =>
          onCreateNote === undefined || row.id !== groupRowId("note") ? null : (
            <button
              type="button"
              aria-label="新建笔记"
              title={locked ? "live mode 正在正文上画改动，先不能新建" : "新建笔记"}
              data-float-new-note=""
              disabled={locked}
              onClick={() => {
                // 那一组折着就摊开：新建的那一行排在这一组最上面，要看得见（窄窗口里抽屉随即收起，看不看得见无所谓）。
                if (state.collapsed.has(row.id)) state.toggle(row.id);
                onCreateNote();
              }}
              className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] text-[#9a5a00] enabled:hover:bg-[#f5f1eb] disabled:text-[#d8cfc4]"
            >
              ＋ 新建笔记
            </button>
          )
        }
        onChoose={(id, event) => {
          const card = rowCard(id);
          if (card !== null) onOpen(card, event);
        }}
        onAuxChoose={(id, event) => {
          const card = rowCard(id);
          if (card !== null && event.button === 1) onOpen(card, event);
        }}
      />
      </div>
    </nav>
  );
}

function FulltextHits({
  work,
  query,
  found,
  kinds,
  current,
  onOpen,
}: {
  work: Work;
  query: string;
  found: { query: string; result: Fetched<SearchResults> } | null;
  kinds: readonly CardKind[];
  current: CardRef | null;
  onOpen: (card: CardRef, event: ReactMouseEvent) => void;
}) {
  // 回来的还是上一个词的（防抖期间、请求在路上）：当还在搜。
  const settled = found !== null && found.query === query ? found.result : null;
  const hits =
    settled !== null && settled.ok
      ? hitsByCard(work, settled.value.hits).filter((one) => kinds.includes(one.card.kind))
      : [];
  return (
    <section aria-label="正文命中" data-float-fulltext-hits="" className="mt-2 border-t border-[#eee5da] px-1 pt-1.5">
      <h3 className="px-1 text-[11px] font-medium text-[#8d8277]">正文命中</h3>
      <p className="px-1 pb-1 text-[11px] leading-4 text-[#b0a498]">{FULLTEXT_COVERAGE}</p>
      {settled === null ? (
        <p className="px-1 py-1 text-[12px] text-[#a0958a]">搜着…</p>
      ) : !settled.ok ? (
        <p className="px-1 py-1 text-[12px] text-[#a4685c]">{searchFailureMessage(settled.failure)}</p>
      ) : hits.length === 0 ? (
        <p className="px-1 py-1 text-[12px] text-[#a0958a]">正文里没搜到「{query}」。</p>
      ) : (
        <>
          {hits.map((hit) => (
            <button
              key={refKey(hit.card)}
              type="button"
              data-float-hit={refKey(hit.card)}
              aria-current={current !== null && refKey(current) === refKey(hit.card) ? "true" : undefined}
              onClick={(event) => onOpen(hit.card, event)}
              onAuxClick={(event) => {
                if (event.button === 1) onOpen(hit.card, event);
              }}
              title={`${cardTypeLabel(hit.card.kind)} · ${cardTitle(work, hit.card) ?? ""}`}
              className="block w-full rounded-md px-1.5 py-1 text-left hover:bg-[#f0ebe4]"
            >
              <span className="flex items-center gap-1 text-[12px] text-[#4d4742]">
                <Glyph name={cardGlyph(hit.card.kind)} className="shrink-0 text-[11px] text-[#a0958a]" />
                <span className="min-w-0 flex-1 truncate">{cardTitle(work, hit.card)}</span>
                <span className="shrink-0 tabular-nums text-[11px] text-[#b0a498]">{hit.count} 处</span>
              </span>
              <span className="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-[#958a80]">{hit.excerpt}</span>
            </button>
          ))}
          {settled.value.truncated && <p className="px-1 py-1 text-[11px] text-[#b0a498]">{SEARCH_TRUNCATED_NOTICE}</p>}
        </>
      )}
    </section>
  );
}
