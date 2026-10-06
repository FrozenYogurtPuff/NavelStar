import { useEffect, useRef, useState } from "react";
import { setAppearance, useWorldNowOnly } from "../appearance";
import { conceptGhostsOf, liveFieldsOf, liveShadowOf, liveValueMarkOf, type LiveConceptGhost, type LiveFaint, type LiveRowMark } from "../liveShadow";
import { conceptTitle, pointRank, project, relationLabel, relationsOf } from "../model";
import { useSession, type CardCategoryChange, type CardKind } from "../session";
import type { CardCategory, WorkWithCategories } from "../cardCategoryTypes";
import type { Concept, Relation, Work } from "../types";
import { Caret, Glyph } from "../ui";
import { CategoryField, CategoryTag, RelationArrow, UNCATEGORIZED } from "./cardCategoryUi";
import { LiveCell, liveChangedLabel, LiveCharDiff, LiveGhostRow, LiveHit, LiveName, liveMarkClass, liveMarkLabel } from "./liveShadowUi";

/**
 * 世界观左栏「设定」那一侧（作者 10-06，order-fe-card-categories）：顶上分两段「分类 / 卡片」，取代原来的「概念 / 关系 / 此刻」三格。
 *
 * - **卡片**（`CardList`）：概念和关系合在一列，三种排法照旧（按标题 / 按分类 / 按登场时间），排法下面一个「仅显示此刻」。
 * - **分类**（`CategoryList`）：概念、关系两组，列全部分类（`cardCategories`）和各自几张卡、「未分类」几张；点一个，中间打开它的编辑
 *   （`CategoryEditor`）。
 *
 * 段落跟着 `settingView` 走：`"category"` 是分类那一段，`"concept"` / `"relation"` 是卡片那一段（中间开着的是哪一种卡）。
 */

export type SettingSegment = "category" | "card";

export const SETTING_SEGMENTS: readonly { id: SettingSegment; label: string }[] = [
  { id: "category", label: "分类" },
  { id: "card", label: "卡片" },
];

const KIND_WORD: Record<CardKind, string> = { concept: "概念", relation: "关系" };

/** 一类分类按清单的先后。 */
export function categoriesOf(work: WorkWithCategories, kind: CardKind): CardCategory[] {
  return work.cardCategories.filter((one) => one.kind === kind).sort((a, b) => a.position - b.position);
}

/** 这一类里分类叫 `name` 的卡有几张（`name` 为空串 = 未分类）。改名、删除那两句确认里的 N 就是它。 */
export function cardsUsing(work: Work, kind: CardKind, name: string): number {
  const cards: readonly { type: string }[] = kind === "concept" ? work.concepts : work.relations;
  return cards.filter((card) => card.type === name).length;
}

export function confirmDeleteConcept(currentWork: Work, concept: Concept): boolean {
  const related = relationsOf(currentWork, concept.id);
  const also = related.length > 0 ? `将同时失效 ${related.length} 条关系。` : "";
  return window.confirm(`删除「${concept.title}」？${also}`);
}

/* ==========================================================================
 * 卡片
 * ========================================================================== */

type Row =
  | { kind: "concept"; card: Concept; ghost: null }
  | { kind: "concept"; card: null; ghost: LiveConceptGhost }
  | { kind: "relation"; card: Relation; ghost: null };

const SORTS = [
  { id: "title", label: "按标题" },
  { id: "type", label: "按分类" },
  { id: "entrance", label: "按登场时间" },
] as const;

type SortId = (typeof SORTS)[number]["id"];

/**
 * 卡片那一列：概念、关系合在一起。
 *
 * **提议新建的那几张概念卡（绿影）和真实那一列摆在一起排**，口径照旧（CONTROL 2026-09-20：「绿影摆在『这张卡采纳之后会出现的那个位置』——
 * 跟着当前那一档排序走」）：三档跑同一个比较器，喂进去的那一列多几行；采纳之后新卡 `push` 进概念那一列，所以绿影接在真实的概念后面、关系
 * 前面，三档都是稳定排序，同键时排在哪儿就是采纳之后它会在的地方。
 */
export function CardList({ currentWork, query }: { currentWork: WorkWithCategories; query: string }) {
  const session = useSession();
  const at = session.worldTimeId;
  const nowOnly = useWorldNowOnly();
  const [sortBy, setSortBy] = useState<SortId>("title");
  const [shut, setShut] = useState<Set<string>>(new Set());
  const toggleGroup = (name: string) =>
    setShut((held) => {
      const next = new Set(held);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const hit = (text: string) => text.includes(query);
  /**
   * 「仅显示此刻」：这一刻站得住的卡（同原来「此刻」那一格的「成立」那一组：`project` 在作者正看着的那一刻 `active`）。
   * 绿影按它自己的登场时间算（新卡没有快照、没写退场）。
   */
  const onStage = (card: Pick<Concept, "description" | "snapshots" | "existsFrom" | "existsUntil">) =>
    !nowOnly || project(currentWork, card, at).state === "active";

  const conceptGhosts = conceptGhostsOf(session.liveLayers);
  const rows: Row[] = [
    ...currentWork.concepts
      .filter((card) => hit(`${card.title}${card.type}${card.description}`) && onStage(card))
      .map((card): Row => ({ kind: "concept", card, ghost: null })),
    ...conceptGhosts
      .filter((ghost) => onStage({ description: "", snapshots: {}, existsFrom: ghost.existsFrom, existsUntil: null }))
      .map((ghost): Row => ({ kind: "concept", card: null, ghost })),
    ...currentWork.relations
      .filter((card) => hit(`${relationLabel(currentWork, card)}${card.type}${card.description}`) && onStage(card))
      .map((card): Row => ({ kind: "relation", card, ghost: null })),
  ];
  const titleOf = (row: Row) =>
    row.ghost !== null ? row.ghost.title : row.kind === "concept" ? row.card.title : relationLabel(currentWork, row.card);
  const typeOf = (row: Row) => (row.ghost !== null ? row.ghost.cardType : row.card.type);
  const existsFromOf = (row: Row) => (row.ghost !== null ? row.ghost.existsFrom : row.card.existsFrom);

  /**
   * 行上的记号：概念卡改描述 / 登场退场 / 分类走设定卡那一层的影子（原地改的那几格按 id 认，不问组），改描述（整格 value）另补「这一行被原地
   * 改了」（`liveValueMarkOf`）。关系那一行按它 a 端那一组认（删关系的红影只在那一组里有）。
   */
  const nameOf = (id: string) => currentWork.concepts.find((one) => one.id === id)?.title;
  const conceptShadow = liveShadowOf(session.liveLayers, { in: "concepts" }, nameOf);
  const markOf = (row: Row): (LiveRowMark & LiveFaint) | undefined => {
    if (row.card === null) return undefined;
    if (row.kind === "concept") return conceptShadow.rows[row.card.id] ?? liveValueMarkOf(session.liveLayers, row.card.id);
    return (
      liveShadowOf(session.liveLayers, { in: "relations", cardId: row.card.aId }, nameOf).rows[row.card.id] ??
      liveValueMarkOf(session.liveLayers, row.card.id)
    );
  };

  const open = (row: Row) => {
    if (row.card === null) return;
    if (row.kind === "concept") {
      session.setConceptId(row.card.id);
      session.setSettingView("concept");
    } else {
      session.setRelationId(row.card.id);
      session.setSettingView("relation");
    }
  };
  /*
   * **画着影子的时候删不动**（判据只有 `session.liveLocked` 一个，同别处）。闸摆在确认框**之前**：先弹框再拦，作者会以为自己删掉了。
   */
  const remove = (row: Row) => {
    if (session.liveLocked || row.card === null) return;
    if (row.kind === "concept") {
      if (confirmDeleteConcept(currentWork, row.card)) session.deleteConcept(row.card.id);
    } else if (window.confirm(`删除「${relationLabel(currentWork, row.card)}」？`)) {
      session.deleteRelation(row.card.id);
    }
  };

  const draw = (row: Row) => {
    if (row.ghost !== null) {
      return (
        <LiveGhostRow
          key={`ghost-${row.ghost.title}`}
          ghost={{ afterId: null, title: row.ghost.title, moved: false, note: row.ghost.cardType, faint: row.ghost.faint }}
          indent=""
        />
      );
    }
    const card = row.card;
    const mark = markOf(row);
    const selected =
      row.kind === "concept"
        ? card.id === session.conceptId && session.settingView === "concept"
        : card.id === session.relationId && session.settingView === "relation";
    const label = titleOf(row);
    const note = liveMarkLabel(mark) ?? liveChangedLabel(mark, ["title", "cardType", "value"]);
    return (
      <div key={`${row.kind}-${card.id}`} className="group relative">
        <button
          type="button"
          aria-label={label}
          onClick={() => open(row)}
          data-setting-row={card.id}
          data-card-kind={row.kind}
          data-live-mark={mark?.of}
          /* 有记号的时候**只给记号那一套**，不叠选中那一套（同章树、节拍那一行）：两套叠在一起时 `bg-white` 在样式表里排在后面、盖掉底色。 */
          className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl py-2.5 pl-3 pr-9 text-left ${mark !== undefined ? liveMarkClass(mark) : selected ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "group-hover:bg-white/60"}`}
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${row.kind === "concept" ? "bg-[#7aa28f]" : "bg-[#c59a62]"}`} />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-[14px] font-medium text-[#4d4540]">
            {row.kind === "concept" ? (
              <LiveName mark={mark} title={row.card.title} />
            ) : (
              <span data-relation-line="" className="inline-flex min-w-0 items-center">
                <span className="truncate">{conceptTitle(currentWork, row.card.aId)}</span>
                <RelationArrow
                  value={row.card.value}
                  directed={row.card.directed}
                  live={hasField(mark, "value") ? <LiveCell mark={mark} field="value">{row.card.value}</LiveCell> : undefined}
                />
                <span className="truncate">{conceptTitle(currentWork, row.card.bId)}</span>
              </span>
            )}
            <CategoryTag kind={row.kind} name={card.type} mark={mark} />
            {note !== undefined && (
              <span className="rounded bg-white/70 px-1.5 text-[11px] font-normal text-[#7c6f63]">{note}</span>
            )}
          </span>
        </button>
        <Glyph
          name="arrow"
          className="pointer-events-none absolute right-3 top-2.5 text-[#bdb1a5] opacity-0 transition group-hover:opacity-100"
        />
        <button
          type="button"
          aria-label={`删除 ${label}`}
          onClick={() => remove(row)}
          className="absolute bottom-2 right-2.5 text-[16px] leading-none text-[#a79b90] opacity-0 transition hover:text-[#a66060] focus-visible:opacity-100 group-hover:opacity-100"
        >
          ×
        </button>
      </div>
    );
  };

  const controls = (
    <div className="mb-2 px-1">
      <div className="flex items-center justify-end gap-2 text-[12px] text-[#a0958a]">
        {SORTS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => setSortBy(option.id)}
            className={`rounded px-1.5 py-0.5 transition ${sortBy === option.id ? "bg-white font-medium text-[#5a5149] shadow-sm" : "hover:text-[#5a5149]"}`}
          >
            {option.label}
          </button>
        ))}
      </div>
      {/* 「此刻」那一格退成一个勾选框（作者 10-06 第 4 条）。样子同大纲页「显示节拍」、节点详情「选取范围」那几个勾选框。 */}
      <label className="mt-2 flex cursor-pointer items-center justify-end gap-1.5 text-[12px] text-[#8d8278]">
        <input
          type="checkbox"
          checked={nowOnly}
          onChange={(event) => setAppearance({ worldNowOnly: event.target.checked })}
          className="h-3.5 w-3.5 accent-[#c69745]"
        />
        仅显示此刻
      </label>
    </div>
  );

  const empty = rows.length === 0 && (
    <p className="px-3 py-6 text-[13px] text-[#b0a498]">
      {nowOnly ? "这一刻没有在场的卡。" : query !== "" ? "没有对得上的卡。" : "还没有卡。"}
    </p>
  );

  if (sortBy === "type") {
    /*
      按分类：分类的先后照清单（概念那几类在前、关系那几类在后，各按作者排的先后）；同名的概念分类和关系分类并成一组——这一列按屏幕上那个
      小标签分组，作者看到的是同一个字。清单里没有的名字（老书、还没读回来）接在后面；空的那一组叫「未分类」，排最后（作者 10-06）。
    */
    const order = [
      ...categoriesOf(currentWork, "concept").map((one) => one.name),
      ...categoriesOf(currentWork, "relation").map((one) => one.name),
    ];
    const groups = new Map<string, Row[]>();
    for (const name of order) groups.set(name, []);
    for (const row of rows) {
      const name = typeOf(row);
      if (name === "") continue;
      const held = groups.get(name) ?? [];
      held.push(row);
      groups.set(name, held);
    }
    const loose = rows.filter((row) => typeOf(row) === "");
    const shown: [string, Row[]][] = [...groups.entries()].filter(([, held]) => held.length > 0);
    if (loose.length > 0) shown.push(["", loose]);
    return (
      <>
        {controls}
        {empty}
        {shown.map(([name, held]) => {
          const title = name === "" ? UNCATEGORIZED : name;
          return (
            <div key={`group-${name}`} data-card-group={title} className="mb-2">
              <button
                type="button"
                aria-label={`${shut.has(name) ? "展开" : "收起"}分类 ${title}`}
                onClick={() => toggleGroup(name)}
                className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[13px] font-semibold text-[#8b8177] transition hover:bg-white/60"
              >
                <Caret open={!shut.has(name)} className="text-[#a79b8d]" />
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <span className="text-[12px] font-normal text-[#b0a498]">{held.length}</span>
              </button>
              {/* 缩进在分组标题底下：只有这一档有标题压在卡上面，左对齐的话标题读起来像又一张卡。 */}
              {!shut.has(name) && (
                <div role="group" aria-label={`${title} 条目`} className="pl-4">
                  {held.map(draw)}
                </div>
              )}
            </div>
          );
        })}
      </>
    );
  }

  const sorted =
    sortBy === "entrance"
      ? [...rows].sort((a, b) => pointRank(currentWork, existsFromOf(a)) - pointRank(currentWork, existsFromOf(b)))
      : [...rows].sort((a, b) => titleOf(a).localeCompare(titleOf(b), "zh"));
  return (
    <>
      {controls}
      {empty}
      {sorted.map(draw)}
    </>
  );
}

function hasField(mark: (LiveRowMark & LiveFaint) | undefined, key: string): boolean {
  return mark?.of === "changed" && mark.fields.some((one) => one.key === key);
}

/* ==========================================================================
 * 分类
 * ========================================================================== */

/**
 * 分类那一段：概念、关系两组。每个分类带用它的卡数、模板空着就标「还没有模板」；每组末尾「未分类」几张、「＋ 新建分类」。
 *
 * 先后能调：指到一行，右边出「上移 / 下移」（拖着排在一栏 340 宽、一组三五个分类里没有上下挪准，也不和点开那一下抢手势）。
 *
 * **清单不在前端维护**（作者 10-06「自动跟着卡走」）：这里画的就是读回来的 `cardCategories`；建卡、换分类、删卡之后后端自动加 / 删，
 * 写入落定后整份读回来。
 */
export function CategoryList({ currentWork, query }: { currentWork: WorkWithCategories; query: string }) {
  const session = useSession();
  const selected = selectedCategory(currentWork, session.cardCategoryId);
  return (
    <>
      {(["concept", "relation"] as const).map((kind) => (
        <CategoryGroup
          key={kind}
          kind={kind}
          currentWork={currentWork}
          query={query}
          selectedId={session.settingView === "category" ? (selected?.id ?? null) : null}
        />
      ))}
    </>
  );
}

/** 中间那一块该画哪个分类：点过的那个还在就是它，否则概念那一组第一个，再否则关系那一组第一个。 */
export function selectedCategory(work: WorkWithCategories, id: string | null): CardCategory | undefined {
  return (
    work.cardCategories.find((one) => one.id === id) ??
    categoriesOf(work, "concept")[0] ??
    categoriesOf(work, "relation")[0]
  );
}

function CategoryGroup({
  kind,
  currentWork,
  query,
  selectedId,
}: {
  kind: CardKind;
  currentWork: WorkWithCategories;
  query: string;
  selectedId: string | null;
}) {
  const session = useSession();
  const locked = session.liveLocked;
  const all = categoriesOf(currentWork, kind);
  const listed = all.filter((one) => `${one.name}${one.template}`.includes(query));
  const loose = cardsUsing(currentWork, kind, "");
  const [adding, setAdding] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  /**
   * 新建的那个分类 id 由后端铸，要等清单读回来才知道——记下名字，读回来的清单里一出现就选中它（建完中间就打开它的编辑，同「＋ 新建」卡
   * 建完就选中那一条的理由：不选中的话按完按钮中间什么都不变）。
   */
  const pendingRef = useRef<string | null>(null);
  useEffect(() => {
    if (pendingRef.current === null) return;
    const made = all.find((one) => one.name === pendingRef.current);
    if (made === undefined) return;
    pendingRef.current = null;
    session.setCardCategoryId(made.id);
    session.setSettingView("category");
  });

  const create = () => {
    if (adding === null) return;
    if (locked) return;
    const name = adding.trim();
    const refused = session.createCardCategory(kind, name);
    if (refused !== undefined) {
      setRefusal(refused.why);
      return;
    }
    pendingRef.current = name;
    setAdding(null);
    setRefusal(null);
  };

  const open = (category: CardCategory) => {
    session.setCardCategoryId(category.id);
    session.setSettingView("category");
  };

  return (
    <section aria-label={`${KIND_WORD[kind]}分类`} className="mb-5">
      <div className="mb-1 flex items-center gap-2 px-2 text-[12px] font-semibold text-[#a0958a]">
        {KIND_WORD[kind]}
        <span className="font-normal">{all.length}</span>
      </div>
      {listed.map((category) => {
        const count = cardsUsing(currentWork, kind, category.name);
        const selected = category.id === selectedId;
        const at = all.findIndex((one) => one.id === category.id);
        return (
          <div key={category.id} className="group relative">
            <button
              type="button"
              aria-label={`${KIND_WORD[kind]}分类 ${category.name}`}
              data-category-row={category.id}
              onClick={() => open(category)}
              className={`flex w-full items-center gap-2 rounded-xl py-2.5 pl-3 pr-16 text-left ${selected ? "bg-white shadow-sm ring-1 ring-[#ded4c9]" : "group-hover:bg-white/60"}`}
            >
              <span className={`h-2 w-2 shrink-0 rounded-full ${kind === "concept" ? "bg-[#7aa28f]" : "bg-[#c59a62]"}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium text-[#4d4540]">{category.name}</span>
                {category.template === "" && (
                  <span data-no-template="" className="mt-0.5 block text-[12px] text-[#b0a498]">
                    还没有模板
                  </span>
                )}
              </span>
              <span data-category-count="" className="shrink-0 text-[12px] text-[#a0958a]">
                {count} 张
              </span>
            </button>
            {/* 上移 / 下移：按钮的兄弟，不是孩子（按钮套按钮 DOM 里不成立），指到这一行才实（同卡片那一行的 ×）。 */}
            <span className="absolute right-2 top-1/2 flex -translate-y-1/2 flex-col opacity-0 transition focus-within:opacity-100 group-hover:opacity-100">
              <button
                type="button"
                aria-label={`上移 ${category.name}`}
                disabled={locked || at === 0}
                onClick={() => {
                  if (session.liveLocked) return;
                  session.moveCardCategory(category.id, -1);
                }}
                className="px-1 text-[10px] leading-3 text-[#a79b90] hover:text-[#5a5149] disabled:opacity-30"
              >
                ▲
              </button>
              <button
                type="button"
                aria-label={`下移 ${category.name}`}
                disabled={locked || at === all.length - 1}
                onClick={() => {
                  if (session.liveLocked) return;
                  session.moveCardCategory(category.id, 1);
                }}
                className="px-1 text-[10px] leading-3 text-[#a79b90] hover:text-[#5a5149] disabled:opacity-30"
              >
                ▼
              </button>
            </span>
          </div>
        );
      })}
      {all.length === 0 && <p className="px-3 py-1.5 text-[12px] text-[#c2b6a9]">还没有分类。</p>}
      {/* 「未分类」不是一个分类（清单里没有它、改不了名、没有模板），只是一个数：分类那一格空着的卡几张。 */}
      <div
        data-uncategorized={kind}
        className="flex items-center gap-2 rounded-xl py-2 pl-3 pr-16 text-[13px] text-[#8d8278]"
      >
        <span className="h-2 w-2 shrink-0 rounded-full border border-[#c2b6a9]" />
        <span className="min-w-0 flex-1">{UNCATEGORIZED}</span>
        <span data-category-count="" className="shrink-0 text-[12px] text-[#a0958a]">
          {loose} 张
        </span>
      </div>
      {adding === null ? (
        <button
          type="button"
          aria-label={`新建${KIND_WORD[kind]}分类`}
          onClick={() => {
            if (locked) return;
            setAdding("");
            setRefusal(null);
          }}
          className="mt-1 rounded-lg px-3 py-1.5 text-[13px] text-[#927044] transition hover:bg-white/60"
        >
          ＋ 新建分类
        </button>
      ) : (
        <div className="mt-1 px-1">
          <input
            autoFocus
            aria-label={`新${KIND_WORD[kind]}分类的名字`}
            value={adding}
            placeholder="分类名，回车建好"
            onChange={(event) => {
              setAdding(event.target.value);
              setRefusal(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                create();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setAdding(null);
                setRefusal(null);
              }
            }}
            onBlur={() => {
              // 空着离开 = 不建了；打了字离开不替作者建（名字可能还没想好），留着这一格等回车。
              if (adding.trim() === "") setAdding(null);
            }}
            className="w-full rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[13px] text-[#3b3631] outline-none focus:border-[#c69745]"
          />
          {refusal !== null && (
            <p role="alert" className="mt-1 px-1 text-[12px] text-[#a4685c]">
              {refusal}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/* ==========================================================================
 * 分类的编辑（中间那一块）
 * ========================================================================== */

/**
 * 点开一个分类，中间这一块：名字、正文模板、用它的卡、删除。
 *
 * - **改名**：用这个分类的卡一起改名（作者定的第 3 条）。有卡用它时先确认「N 张卡会一起改名」，取消就回到原来的名字。回车或离开这一格才算
 *   改（同卡片的分类那一格：分类名一变卡上的名字跟着变，不跟着每一下键盘）。
 * - **正文模板**：多行，和卡片正文同一个编辑框的样子（字体、行距、框）。打字走合并器（`setCardCategoryTemplate`）。
 * - **删除**：先确认「N 张卡会变成未分类」（CONTROL 补定），用它的卡变成未分类。
 */
export function CategoryEditor({ currentWork, category }: { currentWork: Work; category: CardCategory }) {
  const session = useSession();
  const locked = session.liveLocked;
  const kind = category.kind;
  const using = (kind === "concept" ? currentWork.concepts : currentWork.relations).filter(
    (card: { type: string }) => card.type === category.name,
  );
  const count = using.length;
  const [draft, setDraftState] = useState<string | null>(null);
  // 同 `CategoryField`：回车之后紧跟着失焦，失焦那一下拿到的还是上一拍的字。
  const draftRef = useRef<string | null>(null);
  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const [refusal, setRefusal] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  // 换了一个分类：手上没定下来的字是上一个分类的，扔掉。
  useEffect(() => {
    setDraft(null);
    setRefusal(null);
  }, [category.id]);

  const commitName = () => {
    const typed = draftRef.current;
    setDraft(null);
    if (typed === null || locked) return;
    const next = typed.trim();
    if (next === category.name) return;
    if (next === "") {
      setRefusal("分类名不能是空的。");
      return;
    }
    // N 是**这一类里**分类名就是旧名的卡（后端改名改的也正是这几张）。
    if (count > 0 && !window.confirm(`「${category.name}」改名为「${next}」？${count} 张卡会一起改名。`)) return;
    const refused = session.renameCardCategory(category.id, next);
    setRefusal(refused === undefined ? null : refused.why);
  };

  const remove = () => {
    if (locked) return;
    const also = count > 0 ? `${count} 张卡会变成未分类。` : "";
    if (!window.confirm(`删除分类「${category.name}」？${also}`)) return;
    session.deleteCardCategory(category.id);
    session.setCardCategoryId(null);
  };

  const openCard = (id: string) => {
    if (kind === "concept") {
      session.setConceptId(id);
      session.setSettingView("concept");
    } else {
      session.setRelationId(id);
      session.setSettingView("relation");
    }
  };

  return (
    <div data-category-editor={category.id} className="pt-1">
      <div className="text-[12px] font-medium text-[#a0958a]">{KIND_WORD[kind]}分类</div>
      <input
        ref={nameRef}
        aria-label="分类名"
        readOnly={locked}
        value={draft ?? category.name}
        onChange={(event) => {
          if (locked) return;
          setDraft(event.target.value);
          setRefusal(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            nameRef.current?.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
            nameRef.current?.blur();
          }
        }}
        onBlur={commitName}
        className="mt-2 w-full rounded-lg border border-transparent bg-transparent p-0 font-serif text-[34px] font-semibold text-[#2d3733] outline-none focus:border-[#d4b277]"
      />
      {refusal !== null && (
        <p role="alert" className="mt-1 text-[13px] text-[#a4685c]">
          {refusal}
        </p>
      )}
      <div className="mt-2 text-[13px] text-[#a0958a]">{count} 张卡用这个分类</div>

      <div className="mt-7">
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <span className="text-[14px] font-medium text-[#4f4842]">正文模板</span>
          <span className="text-[12px] text-[#b0a498]">新建这个分类的卡，正文先填上这一段</span>
        </div>
        <textarea
          aria-label="正文模板"
          readOnly={locked}
          value={category.template}
          placeholder="还没有模板。写在这里的字，会成为这个分类新卡的正文。"
          onChange={(event) => {
            if (locked) return;
            session.setCardCategoryTemplate(category.id, event.target.value);
          }}
          onBlur={() => session.flushCardWrites()}
          className="h-72 w-full resize-y rounded-xl border border-[#e4ddd5] bg-white p-5 font-serif text-[19px] leading-9 text-[#3b3631] outline-none placeholder:font-sans placeholder:text-[14px] placeholder:text-[#b5aca2] focus:border-[#c69745]"
        />
        <p className="mt-2 text-[12px] leading-5 text-[#a79b8d]">
          换分类时，正文空着、或还是原来那个分类的模板原样，会换成这个模板；写过字的正文不动。
        </p>
      </div>

      <div className="mt-7">
        <div className="mb-2 text-[14px] font-medium text-[#4f4842]">用这个分类的卡</div>
        {count === 0 ? (
          <p className="text-[13px] text-[#b0a498]">还没有卡用它。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {using.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => openCard(card.id)}
                className="rounded-lg border border-[#e0d6c9] bg-white px-2.5 py-1 text-[13px] text-[#5a5149] transition hover:border-[#c69745]"
              >
                {kind === "concept" ? (card as Concept).title : relationLabel(currentWork, card as Relation)}
              </button>
            ))}
          </div>
        )}
        {kind === "concept" && (
          <button
            type="button"
            onClick={() => {
              if (locked) return;
              // 新建时套模板（spec「模板怎么套」第一条）：带着这个分类建，正文空 → 模板。
              const id = session.insertConcept({ type: category.name });
              session.setConceptId(id);
              session.setSettingView("concept");
            }}
            className="mt-3 rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#6d6258] transition hover:border-[#c69745]"
          >
            ＋ 新建一张「{category.name}」卡
          </button>
        )}
      </div>

      <div className="mt-10 border-t border-[#efe8df] pt-5">
        <button
          type="button"
          onClick={remove}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-[#a66060] transition hover:bg-[#f2e0da]"
        >
          删除这个分类
        </button>
      </div>
    </div>
  );
}

export function EmptyCategoryPane() {
  return (
    <div className="rounded-xl border border-dashed border-[#d8cfc4] px-8 py-14 text-center">
      <div className="text-[15px] font-medium text-[#6b6058]">还没有分类</div>
      <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-6 text-[#a0958a]">
        给卡填上分类，分类就会出现在这里；也可以用左边「＋ 新建分类」先建一个、写好正文模板。
      </p>
    </div>
  );
}

/* ==========================================================================
 * 卡片编辑里的分类那一格 + 套了模板之后那一句
 * ========================================================================== */

/**
 * 卡片抬头上的分类那一格（`CategoryField`），定下来就走 `changeCardCategory`（写分类 + 按 spec 套模板）。
 *
 * **换掉正文之前不问**（作者定的规矩：正文为空、或还是旧分类模板原样才换，不会吞作者写过的字），但换了就在这一格底下说一句「正文换成了
 * 『xx』的模板」，旁边「撤回」；焦点不在某个打字的框里时 ⌘Z 也是它（order-fe-card-categories：「⌘Z / 撤回能回去」）。在正文框里按 ⌘Z
 * 照旧是那个框自己的撤回——那里撤的是作者刚打的字，不该被这一句抢走。
 *
 * 这一句只在「这张卡还是换完那一刻的样子」时挂着：换了卡、分类又改了、正文接着打了字，都收起来（再撤就会撤掉作者后来的字）。
 */
export function CardCategoryControl({ kind, card }: { kind: CardKind; card: Concept | Relation }) {
  const session = useSession();
  const [change, setChange] = useState<CardCategoryChange | null>(null);
  const held =
    change !== null &&
    change.id === card.id &&
    change.kind === kind &&
    card.type === change.after.type &&
    card.description === change.after.description
      ? change
      : null;
  const undo = () => {
    if (held === null || session.liveLocked) return;
    session.revertCardCategoryChange(held);
    setChange(null);
  };
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const holding = held !== null;
  /** live 正画着改这张卡的分类：分类那一格底下另起一行画前后（真实那一格照旧是作品里的名字，同描述那一块「候选另铺一块」）。 */
  const liveCategory = liveFieldsOf(session.liveLayers, card.id).find((one) => one.key === "cardType");
  useEffect(() => {
    if (!holding) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== "z" && event.key !== "Z") return;
      const active = document.activeElement;
      const typing =
        active instanceof HTMLElement &&
        (active.isContentEditable || active.tagName === "TEXTAREA" || active.tagName === "INPUT");
      if (typing) return;
      event.preventDefault();
      undoRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [holding]);

  return (
    <div className="inline-flex flex-col items-start gap-1.5">
      <CategoryField
        kind={kind}
        value={card.type}
        categories={session.planWork.cardCategories}
        locked={session.liveLocked}
        onCommit={(name) => {
          if (session.liveLocked) return;
          const made = session.changeCardCategory(kind, card.id, name);
          setChange(made !== null && made.templated !== null ? made : null);
        }}
      />
      {liveCategory !== undefined && (
        <LiveHit className="text-[12px] leading-5 text-[#7c6f63]">
          <span data-live-category="" className="whitespace-nowrap">
            分类 <LiveCharDiff before={liveCategory.before} after={liveCategory.after} oneLine />
          </span>
        </LiveHit>
      )}
      {held !== null && (
        <span role="status" data-template-hint="" className="flex items-center gap-2 text-[12px] text-[#8b7f72]">
          正文换成了『{held.templated}』的模板
          <button type="button" onClick={undo} className="font-medium text-[#9a5a00] hover:underline">
            撤回
          </button>
        </span>
      )}
    </div>
  );
}
