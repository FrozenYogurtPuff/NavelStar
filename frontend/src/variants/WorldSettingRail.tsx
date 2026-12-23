import { UNDO_KEYS, keysLabel } from "../shortcuts";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useAskBlocked } from "../agent/roundRunning";
import { useRemembered } from "../pageMemory";
import { firstChar, type StripItem } from "../tabs/ListStrip";
import { batchUndoFailedLine, deleteWithUndo, onRestoredElsewhere } from "../history/deleteUndo";
import { failedLine } from "../failureReason";
import { fetchCardCategoryDeleteImpact, restoreDeletionBatch, type CardCategoryDeleteImpact, type CardCategoryFieldsImpact } from "../api/writes";
import { setAppearance, useWorldNowOnly } from "../appearance";
import { liveCategoryAddOf, liveCategoryChanges, type LiveCategoryAdd, type LiveCategoryChange } from "../cardCategoryLive";
import { DIFF_SIDE, markClass } from "../diff";
import { fieldsLeftBehind, fieldsOfCategory, normalizeTemplate, templateProblem, valueDisplay } from "../fieldTemplates";
import { ulid } from "../ids";
import {
  conceptGhostsOf,
  ghostsAfter,
  liveCardOf,
  liveFieldsOf,
  liveShadowOf,
  liveValueMarkOf,
  type LiveConceptGhost,
  type LiveFaint,
  type LiveLayer,
  type LiveRowMark,
} from "../liveShadow";
import type { LiveCardCells } from "../liveTarget";
import { conceptTitle, fieldValuesAt, pointRank, project, relationLabel, relationsOf } from "../model";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { useLiveLock, useSession, type CardKind, type HeldCategoryChange, type RemovedConcept } from "../session";
import type { CardCategory, Concept, FieldDef, Relation, Work } from "../types";
import { Caret, Glyph } from "../ui";
import { ListNote, ListSection, ListSegments } from "./ListSkeleton";
import { LockToggle } from "./LockToggle";
import { CardFieldValues, fieldLiveDiffs, fieldLiveKey, LiveWholeDiff } from "./CardFieldValues";
import { CategoryField, CategoryTag, RelationArrow, UNCATEGORIZED } from "./cardCategoryUi";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { FieldTemplateEditor } from "./FieldTemplateEditor";
import { SelectBar, SelectBox, useBatchDelete, useListSelection } from "./listSelection";
import { LiveCell, liveChangedLabel, LiveCharDiff, liveGhostTone, LiveGhostRow, LiveHit, LiveName, liveMarkClass, liveMarkLabel, useLiveRecalled } from "./liveShadowUi";
import { DropLine, gripClass, GripDots, reorderedIds, useRowDrag, type RowDrag } from "./rowDrag";
import { nextUndoStamp, useWorldUndo } from "./worldUndo";
import { cardBatchMessage } from "../worldBatchAsk";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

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
export function categoriesOf(work: Work, kind: CardKind): CardCategory[] {
  return work.cardCategories.filter((one) => one.kind === kind).sort((a, b) => a.position - b.position);
}

/** 这一类里分类叫 `name` 的卡有几张（`name` 为空串 = 未分类）。改名、删除那两句确认里的 N 就是它。 */
export function cardsUsing(work: Work, kind: CardKind, name: string): number {
  const cards: readonly { type: string }[] = kind === "concept" ? work.concepts : work.relations;
  return cards.filter((card) => card.type === name).length;
}

/**
 * 删概念卡前那一句确认（EXP-BATCH4 单 20 · B7）。~~「将同时失效 N 条关系。」~~：后端在同一个事务里把两端有它的关系卡**整张删掉**，连同它们的描述、
 * 快照、字段值（`cards.py` `delete_card`）——不是「失效」。口径同提议卡上删概念卡那一句（`changeList.ts` `CASCADE_RELATIONS`：「连带删掉 N 张关系卡」）。
 */
export function confirmDeleteConcept(currentWork: Work, concept: Concept): boolean {
  const related = relationsOf(currentWork, concept.id);
  const also = related.length > 0 ? `连带删掉 ${related.length} 张关系卡（连同卡上写的内容）。` : "";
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

/** 卡片那一列的排法（记在这一页的记忆里，`CARD_SORT_KEY`）。 */
export type CardSortId = (typeof SORTS)[number]["id"];
type SortId = CardSortId;
/** 排法记在页记忆里的那一格（`CardList` 改它；侧栏收着时 `CardList` 不挂，`WorldWorkbench` 读一下它给竖条排）。 */
export const CARD_SORT_KEY = "world-setting:sort";

/**
 * 卡片那一列分几组、每组什么先后（展开时那一列、侧栏收起后那一条竖条共用这一份，作者 11-21 单子 order-sidebar-strip 第 4 步——两处各写一份，迟早排得不一样）：
 * - 按分类：分类的先后照清单（概念那几类在前、关系那几类在后，各按作者排的先后）；同名的概念分类和关系分类并成一组。清单里没有的名字接在后面；
 *   空的那一组（`key` 空串，「未分类」）排最后（作者 10-06）。一张都没有的组不出。`key` 是分类名。
 * - 按标题 / 按登场时间：「设定卡」「关系」两组（`key` 是 `concept` / `relation`，可能是空的），每组照这一档排。
 */
export function groupCardRows<R extends { kind: CardKind }>(
  work: Work,
  rows: readonly R[],
  sortBy: CardSortId,
  of: { type: (row: R) => string; title: (row: R) => string; existsFrom: (row: R) => string | null },
): { key: string; rows: R[] }[] {
  if (sortBy === "type") {
    const order = [...categoriesOf(work, "concept").map((one) => one.name), ...categoriesOf(work, "relation").map((one) => one.name)];
    const groups = new Map<string, R[]>();
    for (const name of order) groups.set(name, []);
    for (const row of rows) {
      const name = of.type(row);
      if (name === "") continue;
      const held = groups.get(name) ?? [];
      held.push(row);
      groups.set(name, held);
    }
    const shown = [...groups.entries()].filter(([, held]) => held.length > 0).map(([key, held]) => ({ key, rows: held }));
    const loose = rows.filter((row) => of.type(row) === "");
    if (loose.length > 0) shown.push({ key: "", rows: loose });
    return shown;
  }
  const sorted =
    sortBy === "entrance"
      ? [...rows].sort((a, b) => pointRank(work, of.existsFrom(a)) - pointRank(work, of.existsFrom(b)))
      : [...rows].sort((a, b) => of.title(a).localeCompare(of.title(b), "zh"));
  return [
    { key: "concept", rows: sorted.filter((row) => row.kind === "concept") },
    { key: "relation", rows: sorted.filter((row) => row.kind === "relation") },
  ];
}

/** 竖条里概念卡、关系卡那两色（同展开时那一行左头那颗点）。 */
const STRIP_DOT: Record<CardKind, string> = { concept: "var(--c-7aa28f)", relation: "var(--c-c59a62)" };

/**
 * 没选过卡时中间那一块画哪一张（通读清单 12-22 之后的小项，单子 UIPOLISH 7）：**此刻（`at`，这一页看的那一刻）已经登场的第一张**，一张都没登场才落第一张。
 * ~~`concepts[0]`~~：书里排第一的那张此刻还没登场，一进来就是一大块「此刻这个设定尚未登场」。
 *
 * 「第一张」同从前那个缺省：书里存的先后（`work.concepts`），不照左栏的排法——排法是这一页的显示偏好，换个排法不该换掉中间画着的那一张。
 * 作者选过的（`session.conceptId` 指着一张还在的卡）不走这里。
 */
export function defaultConcept(work: Work, at: string | null): Concept | undefined {
  return work.concepts.find((card) => project(work, card, at).state === "active") ?? work.concepts[0];
}

/**
 * 侧栏收着时设定卡「卡片」那一段交给竖条的那几条（作者 11-21，单子 order-sidebar-strip 第 4 步，PLAN 1.6）：概念卡绿点、关系卡琥珀点 + 名字头一个字（关系是前一端
 * 名字的头一个字，悬停整句「沈砚 —怀疑→ 程录事」）；分组、先后照排法（`groupCardRows`），组和组之间一道线；「仅显示此刻」照着筛，搜索框的字不照；提议新建的
 * 绿影不进。当前那一张 = 中间开着的那一张。`key` 是「concept:<id>」/「relation:<id>」（点了交回 `openCardKey`）。
 */
export function cardStripItems(
  work: Work,
  view: { sortBy: CardSortId; nowOnly: boolean; at: string | null; conceptId: string | null; relationId: string | null; settingView: string },
): StripItem[] {
  type CardRow = { kind: "concept"; card: Concept } | { kind: "relation"; card: Relation };
  const onStage = (card: Concept | Relation) => !view.nowOnly || project(work, card, view.at).state === "active";
  const rows: CardRow[] = [
    ...work.concepts.filter(onStage).map((card): CardRow => ({ kind: "concept", card })),
    ...work.relations.filter(onStage).map((card): CardRow => ({ kind: "relation", card })),
  ];
  const titleOf = (row: CardRow) => (row.kind === "concept" ? row.card.title : relationLabel(work, row.card));
  const items: StripItem[] = [];
  for (const group of groupCardRows(work, rows, view.sortBy, { type: (row) => row.card.type, title: titleOf, existsFrom: (row) => row.card.existsFrom })) {
    group.rows.forEach((row, at) => {
      const current =
        row.kind === "concept"
          ? row.card.id === view.conceptId && view.settingView === "concept"
          : row.card.id === view.relationId && view.settingView === "relation";
      items.push({
        key: `${row.kind}:${row.card.id}`,
        dot: STRIP_DOT[row.kind],
        mark: firstChar(row.kind === "concept" ? row.card.title : conceptTitle(work, row.card.aId)),
        title: titleOf(row),
        current,
        breakBefore: at === 0,
      });
    });
  }
  return items;
}

/**
 * 侧栏收着时设定卡「分类」那一段交给竖条的那几条（PLAN 1.6）：概念、关系两组，各列分类（设定卡那颗图标 + 分类名头一个字），两组之间一道线。「未分类」那一行不进：
 * 它不是一个分类、点不了（只是一个数）。当前那一个 = 中间开着的那个分类（同 `CategoryList` 的 `selectedId`：live 正看着「分类新增」那一条时一个都不亮）。
 */
export function categoryStripItems(
  work: Work,
  view: { cardCategoryId: string | null; settingView: string; liveLayers: readonly LiveLayer[] },
): StripItem[] {
  const open =
    view.settingView === "category" && proposedCategoryOf(work, view.liveLayers, view.cardCategoryId) === null
      ? (selectedCategory(work, view.cardCategoryId)?.id ?? null)
      : null;
  return (["concept", "relation"] as const).flatMap((kind) =>
    categoriesOf(work, kind).map((category, at) => ({
      key: category.id,
      glyph: "railCards",
      mark: firstChar(category.name),
      title: `${category.name}（${KIND_WORD[kind]}分类）`,
      current: category.id === open,
      breakBefore: at === 0,
    })),
  );
}

/**
 * 卡片那一列撤回那一叠里的一步：
 * - 删掉的一张概念卡：领的号（`nextUndoStamp`）、删的那一刻手上那几张、这一笔删除交回的墓碑 id（落定前是 `undefined`）；
 * - 多选删的一批（BATCHDELETE 4b，PLAN 5.1「一笔撤回进设定页那一行」）：批号、那一句里的数（「2 张概念卡、1 张关系卡」）、跟着概念卡连带删掉几张关系卡。
 */
type DeleteStep =
  | { at: number; removed: RemovedConcept; tombstone: { id: string | null | undefined }; batch?: undefined }
  | { at: number; batch: BatchStep; removed?: undefined };
type BatchStep = { id: string; label: string; relations: number };

/** 多选里一行的键：概念卡、关系卡两张表，id 各管各的。 */
const pickKey = (kind: CardKind, id: string): string => `${kind}:${id}`;
const pickOf = (key: string): { kind: CardKind; id: string } => {
  const at = key.indexOf(":");
  return { kind: key.slice(0, at) === "relation" ? "relation" : "concept", id: key.slice(at + 1) };
};
/** 「已删除 2 张概念卡（连同 3 张关系卡）。」那半句。 */
const alsoRelations = (relations: number): string => (relations > 0 ? `（连同 ${relations} 张关系卡）` : "");

/**
 * 卡片那一列：概念、关系合在一起。
 *
 * **提议新建的那几张概念卡（绿影）和真实那一列摆在一起排**，口径照旧（CONTROL 2026-09-20：「绿影摆在『这张卡采纳之后会出现的那个位置』——
 * 跟着当前那一档排序走」）：三档跑同一个比较器，喂进去的那一列多几行；采纳之后新卡 `push` 进概念那一列，所以绿影接在真实的概念后面、关系
 * 前面，三档都是稳定排序，同键时排在哪儿就是采纳之后它会在的地方。
 */
export function CardList({ currentWork, query }: { currentWork: Work; query: string }) {
  // 这一页只能看（单子 order-fix-readonly-import）：判锁的那几颗按钮灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const session = useSession();
  const at = session.worldTimeId;
  const nowOnly = useWorldNowOnly();
  // 切走再切回来原样还在（作者 11-15「九页各记各的状态」，`pageMemory.tsx`）：排法、收起的那几组。
  const [sortBy, setSortBy] = useRemembered<SortId>(CARD_SORT_KEY, "title");
  const [shut, setShut] = useRemembered<Set<string>>("world-setting:shut", () => new Set());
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
    删掉的概念卡能 ⌘Z / 「撤回」拿回来（EXP-BATCH4 单 20 · B7，照大纲 `deleteNode`）：删的时候带墓碑（`?tombstone=1`），撤回交这一笔墓碑
    （`session.restoreConcept`），卡、描述、快照、字段值、连带删掉的关系卡一起回来。~~不带墓碑删、没有撤回~~。一叠：后删的先撤。复原不了
    （删掉之后 id 被占了、另一头的卡没了……）说后端那句人话、一张不放。这一叠跟着这一列：切到「分类」那一段再回来就没了（同大纲那一叠跟着大纲）。
  */
  const [deletes, setDeletes] = useState<readonly DeleteStep[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const top = deletes.length === 0 ? null : deletes[deletes.length - 1];
  // 历史页里把这一笔（一批的批号、一张卡的墓碑）拿回来了：这一行放下它，免得再点撞上「已撤回」（CONTROL 11-24）。
  useEffect(
    () =>
      onRestoredElsewhere((id) =>
        setDeletes((held) => held.filter((one) => (one.batch !== undefined ? one.batch.id !== id : one.tombstone.id !== id))),
      ),
    [],
  );
  const askBlocked = useAskBlocked("撤回删除");
  const undoingBatch = useRef(false);
  /*
    多选删的一批：一下整批拿回（`POST /deletions/{batchId}/restore`），规矩同底下那一行撤回一批（`DeleteUndoBar`）——协作栏一轮还在回答时按不下去、说为什么；
    先冲写入链、冲不掉就拦；拿回来整份重读；拿不回整批一个字不写，那一句带上是哪一张（`batchUndoFailedLine`）。这一步先拿下来再拿回（拿不回也不再挂着，同底下那一行）。
  */
  const undoBatch = async (step: DeleteStep & { batch: BatchStep }) => {
    if (undoingBatch.current) return;
    if (askBlocked !== null) {
      setNote(askBlocked);
      return;
    }
    undoingBatch.current = true;
    try {
      const leave = await settleBeforeLeaving({
        flushAllWrites: session.flushAllWrites,
        settleWrites: session.settleWrites,
        retryable: () => session.retryWrite !== null,
      });
      if (leave === "stop") {
        setNote(blockedBefore("撤回删除"));
        return;
      }
      setDeletes((held) => held.filter((one) => one !== step));
      const back = await restoreDeletionBatch(step.batch.id);
      if (!back.ok) {
        setNote(batchUndoFailedLine(back));
        return;
      }
      await session.reloadWork();
      setNote(`已撤回删除 ${step.batch.label}${alsoRelations(step.batch.relations)}。`);
    } finally {
      undoingBatch.current = false;
    }
  };
  const undoDelete = () => {
    if (top === null || session.writeLocked) return;
    if (top.batch !== undefined) {
      void undoBatch(top);
      return;
    }
    setDeletes((held) => held.slice(0, -1));
    const { concept, relations } = top.removed;
    // 删除那一笔没存上、回滚了：卡本来就还在，没有东西要复原（同大纲「删除未保存，节点仍在。」）。
    if (session.bookWork.concepts.some((card) => card.id === concept.id)) {
      setNote("删除未保存，卡仍在。");
      return;
    }
    const tombstone = top.tombstone;
    session.restoreConcept(() => tombstone.id ?? null, top.removed, (outcome, detail) => {
      // 单 copy-pass B 段：同底下那一条（`history/deleteUndo.ts`）——成功「已撤回删除「X」。」，失败「撤回删除失败：{原因}」，后端那句只是原因、前缀这里加。
      // ~~「X」回来了，连同 N 张关系卡。~~ ~~删掉之后这几张卡又被改过，没法原样撤回。~~
      setNote(
        outcome === "restored"
          ? `已撤回删除「${concept.title}」${relations.length > 0 ? `（连同 ${relations.length} 张关系卡）` : ""}。`
          : failedLine("撤回删除失败：", detail || "删除之后这几张卡又被修改过。"),
      );
    });
  };
  useWorldUndo(top === null ? null : top.at, undoDelete);

  // 分组、先后同侧栏收起后那一条竖条（`groupCardRows`，两处一份）；多选的先后也照它（Shift 区间、全选）。
  const groups = groupCardRows(currentWork, rows, sortBy, { type: typeOf, title: titleOf, existsFrom: existsFromOf });
  /*
    多选删除（BATCHDELETE 第 4 步 4b，单子 `orders/order-batch-delete-4.md`，PLAN 8.2「设定卡」那一行）：概念卡、关系卡两种行都能勾（提议新建的绿影不能勾：
    还不在书里）；先后照屏幕上那一列（分组、排法），筛掉的（搜索、仅显示此刻）不算——「全选」只管筛出来的；按分类时收起的那一组照算（同章树里折着的卷：
    组标题就摆在两头之间）。勾选按页共用一份（`scope`「setting」）：点另一张卡是换标签、这一列卸了再挂，勾的还在；换页、换到「分类」那一段清空。
    删成了那一笔记进上面这一行（`deletes`，同删一张概念卡），不进底下那一行（PLAN 5.1「各进各页自己那一套」）。
  */
  const pickOrderKey = groups.flatMap((group) => group.rows.flatMap((row) => (row.card === null ? [] : [pickKey(row.kind, row.card.id)]))).join("\n");
  const pickOrder = useMemo(() => (pickOrderKey === "" ? [] : pickOrderKey.split("\n")), [pickOrderKey]);
  const selection = useListSelection(pickOrder, "setting");
  /** 框里那一份影响面说的连带几张关系卡（删成了那一句、撤回那一句要说「连同 N 张关系卡」，同删一张概念卡）。 */
  const cascade = useRef(0);
  const batchDelete = useBatchDelete(selection, async (label, run) => {
    const id = await run();
    if (id === null) return false;
    const relations = cascade.current;
    setDeletes((held) => [...held, { at: nextUndoStamp(), batch: { id, label, relations } }]);
    setNote(`已删除 ${label}${alsoRelations(relations)}。`);
    return true;
  });
  const liveLock = useLiveLock();
  const deleteBlocked = session.writeLocked ? liveLock.step("删除") : null;
  const deletePicked = () => {
    if (session.writeLocked) return;
    const items = pickOrder.filter((key) => selection.picked.has(key)).map(pickOf);
    const picked = {
      concepts: items.filter((item) => item.kind === "concept").map((item) => item.id),
      relations: items.filter((item) => item.kind === "relation").map((item) => item.id),
    };
    void batchDelete.run(items, (impact) => {
      cascade.current = impact?.sections.find((one) => one.kind === "concept")?.impact.relations ?? 0;
      return { title: "删除设定卡", message: cardBatchMessage(currentWork, picked, impact) };
    });
  };
  const selectBar = (
    <>
      <SelectBar selection={selection} blocked={deleteBlocked} busy={batchDelete.busy} note={batchDelete.note} onDelete={deletePicked} className="mx-[10px] mb-2" />
      {batchDelete.dialog}
    </>
  );

  /*
   * **画着影子的时候删不动**（判据只有 `session.liveLocked` 一个，同别处）。闸摆在确认框**之前**：先弹框再拦，作者会以为自己删掉了。
   */
  const remove = (row: Row) => {
    if (session.writeLocked || row.card === null) return;
    if (row.kind === "concept") {
      if (!confirmDeleteConcept(currentWork, row.card)) return;
      const id = row.card.id;
      // 删的那一刻手上那几张（真的那一份书里的样子、各在第几张）：复原成功之后原样放回原处。
      const book = session.bookWork;
      const at = book.concepts.findIndex((card) => card.id === id);
      if (at < 0) return;
      const removed: RemovedConcept = {
        concept: book.concepts[at],
        at,
        relations: book.relations.flatMap((card, index) => (card.aId === id || card.bId === id ? [{ card, at: index }] : [])),
      };
      const tombstone: { id: string | null | undefined } = { id: undefined };
      session.deleteConcept(id, {
        tombstone: true,
        onTombstone: (got) => {
          tombstone.id = got;
        },
      });
      setDeletes((held) => [...held, { at: nextUndoStamp(), removed, tombstone }]);
      // 单 copy-pass B 段：同底下那一条「已删除「X」」（~~删掉了「X」，连带 N 张关系卡。~~）。
      const also = removed.relations.length > 0 ? `（连同 ${removed.relations.length} 张关系卡）` : "";
      setNote(`已删除「${removed.concept.title}」${also}。`);
    } else if (window.confirm(`删除「${relationLabel(currentWork, row.card)}」？`)) {
      // 关系卡带墓碑删、记一笔（单 31 第一步，~~不带墓碑、没有撤回~~：findings R10）：删完底下「撤回删除」/ ⌘Z。
      const card = row.card;
      deleteWithUndo(relationLabel(currentWork, card), (option) => {
        session.deleteRelation(card.id, option);
        return true;
      });
    }
  };

  const undoLine = (note !== null || top !== null) && (
    <div role="status" data-card-undo="" className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-white/60 px-2 py-1.5 text-[12px] text-(color:--c-8b7f72)">
      {note !== null && <span data-card-undo-note="">{note}</span>}
      {top !== null && (
        <button type="button" title={keysLabel(UNDO_KEYS)} onClick={undoDelete} className="font-medium text-(color:--c-9a5a00) hover:underline">
          {/* 一批只写「撤回删除」：数在前面那一句里（同底下那一行，`entryUndoLabel`）。 */}
          {top.batch !== undefined ? "撤回删除" : `撤回删除「${top.removed.concept.title}」`}
        </button>
      )}
    </div>
  );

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
    /*
      字段值（C2，作者 10-10）：这张卡**在作者正看着的那一刻**（同「仅显示此刻」那个 `at`）每一格的值，摆在名字、分类标签后面；live 正画着
      原地改这几格时，那几格「旧的划掉、新的绿」（`fieldLiveDiffs`）。画在这一行上的格子就不再另说「改动」。
    */
    const rowFields = fieldsOfCategory(currentWork.cardCategories, row.kind, card.type);
    const rowValues = fieldValuesAt(currentWork, card, rowFields, at);
    const rowLive = fieldLiveDiffs(liveFieldsOf(session.liveLayers, card.id)).filter((diff) =>
      rowFields.some((field) => fieldLiveKey(field.id) === diff.key),
    );
    const showsValues = rowLive.length > 0 || rowFields.some((field) => valueDisplay(field, rowValues[field.id]) !== "");
    /*
      关系那一行的两端、方向（E 单）：live 正画着改它们时，那一端的名字、那根箭头画在这一行上（同关系卡抬头那张图，`VariantA.tsx` 的
      `RelationCard`），所以「两端」「方向」那两格算这一行显示的格，不再另说「改动」。
    */
    const cells = row.kind === "relation" ? liveCardOf(session.liveLayers, card.id) : null;
    const note =
      liveMarkLabel(mark, session.liveRecalled !== null) ??
      liveChangedLabel(mark, ["title", "cardType", "value", "ends", "direction", ...rowLive.map((diff) => diff.key)]);
    const key = pickKey(row.kind, card.id);
    return (
      <div key={`${row.kind}-${card.id}`} className={`group relative mx-[10px]${selection.on ? " flex items-center gap-1" : ""}`}>
        {/* 多选开着时行前一个勾（锁着的照样勾得上：锁只管 AI 的提议）。点它不点到这一行。 */}
        {selection.on && (
          <SelectBox label={`选中「${label}」`} state={selection.stateOf([key])} onPick={(checked, shift) => selection.pick([key], checked, shift)} className="ml-1" />
        )}
        <button
          type="button"
          aria-label={label}
          onClick={() => open(row)}
          data-setting-row={card.id}
          data-card-kind={row.kind}
          data-live-mark={mark?.of}
          // 浅的那几层（本轮走过的那几处）：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`）。
          data-live-faint={mark?.faint ? "" : undefined}
          /* 有记号的时候**只给记号那一套**，不叠选中那一套（同章树、节拍那一行）：两套叠在一起时 `bg-white` 在样式表里排在后面、盖掉底色。 */
          /*
            ~~`min-h-[44px] rounded-xl py-2.5 pl-3`、选中白底细圈~~ → 七页同一个骨架的列表行（作者 11-14 批的左侧导航，`ListSkeleton.tsx`）：一行字时 30 高、
            选中白底细边框、悬停半透明白底；放不下一行（关系那一行折行）照旧长高。
          */
          className={`flex min-h-[30px] w-full min-w-0 items-center gap-2 rounded-lg border py-1 pl-3 pr-14 text-left ${mark !== undefined ? `border-transparent ${liveMarkClass(mark)}` : selected ? "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) shadow-sm" : "border-transparent group-hover:bg-(color:--c-fffdf9)/60"}`}
        >
          {/*
            那颗分类色点：一直在。~~锁显出来时让给锁（锁画在它那一格上、同色），没锁时指到这一行它也让开~~——作者 11-15「统一成× 🔒↗ 吧」：锁挪回右边
            × 和 ↗ 中间（见这一行后面），这一格不再让位。
          */}
          <span className={`h-2 w-2 shrink-0 rounded-full ${row.kind === "concept" ? "bg-(color:--c-7aa28f)" : "bg-(color:--c-c59a62)"}`} />
          <span className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-[13.5px] ${selected ? "font-semibold text-(color:--c-38332e)" : "text-(color:--c-4d4540)"}`}>
            {row.kind === "concept" ? (
              <LiveName mark={mark} title={row.card.title} />
            ) : (
              /*
                关系那一行（「沈砚 —怀疑→ 程录事」）：放得下一行就一行；放不下就**折行**，名字照全名摆——箭头和后一个名字掉到下一行，名字自己
                比一行还长就在名字里折（`overflow-wrap: anywhere`：没有空格的西文名也折得开）。行跟着变高（`min-h-[44px]`，↗ × 照旧上下居中）。
                ~~两头的名字各 `truncate`、箭头不缩~~：左栏 10-12 起和别的页共用一个宽、缺省 232，名字只剩一个字加省略号（「沈·· —怀疑→
                程···」，作者原来在 340 下看到的是全名）；最窄 180 时两头被挤成 0 宽，只剩一根箭头（fe 报告「要你定的」第 2 条，CONTROL 10-12
                定了修：「放不下时折行，名字照全名摆，不截」）。
              */
              <span data-relation-line="" className="inline-flex min-w-0 flex-wrap items-center gap-y-0.5">
                <RelationRowEnd currentWork={currentWork} relation={row.card} side="aId" hook="a" cells={cells} />
                <RelationArrow
                  value={row.card.value}
                  directed={cells?.directed?.after ?? row.card.directed}
                  pointing={endsFlipped(cells) ? "left" : "right"}
                  live={hasField(mark, "value") ? <LiveCell mark={mark} field="value">{row.card.value}</LiveCell> : undefined}
                />
                <RelationRowEnd currentWork={currentWork} relation={row.card} side="bId" hook="b" cells={cells} />
              </span>
            )}
            <CategoryTag kind={row.kind} name={card.type} mark={mark} />
            {/*
              行高不变：这一格 `basis-0` 不会把自己挤到下一行（折行按它的起始宽度 0 算），`flex-1` 吃掉这一行剩下的宽，放不下就截成「…」。
              一格都没填（也没在画）就不摆，免得一格空的 `flex-1` 把后面那句「改动」推到行尾。
            */}
            {showsValues && (
              <span data-row-field-values="" className="min-w-0 flex-1 basis-0 truncate font-normal">
                <CardFieldValues compact fields={rowFields} values={rowValues} live={rowLive} />
              </span>
            )}
            {note !== undefined && (
              <span className="rounded bg-white/70 px-1.5 text-[11px] font-normal text-(color:--c-7c6f63)">{note}</span>
            )}
          </span>
        </button>
        {/*
          ↗、× 并排摆在行的右边、上下居中（作者 10-07：「hover时item右侧两个按钮有overlapping」）：~~↗ 钉右上、× 钉右下~~——合成一列之后
          这一行多半只有一行字高（`min-h-[44px]`），一上一下就叠在一起。行的右内边距（`pr-14`）留够两颗的宽，长标题截断、不被盖住。
        */}
        {/*
          右边一串从左到右 ×、锁、↗（作者 11-15「统一成× 🔒↗ 吧」：七页行上那几颗一律删除、锁、跳过去）。~~↗ × 并排、锁画在最左边那颗分类色点的那一格上~~
          （作者 10-21：那时右边放不下第三颗——缺省 232 宽时「北衙」带分类标签那一行被挤成两行（`category-drag.spec.ts`「k4 该一行」），180 宽时 ↗ 往左挪、
          压到关系那一行的箭头（`world-rail.spec.ts`））。这一次不加行的右内边距（`pr-14` 照旧 56px）：× 收成正文树里那颗的尺寸（16px，同一个 `Glyph`），
          间距 2px，↗ 那一枚按 12px 的字（跟着行的字号是 14px，那一串宽到 58、压进字那一格 2px，e2e category-drag / world-rail 量出来过），右边 2px：
          16 + 2 + 锁 20 + 2 + ↗ 约 11 + 2 = 53，在 56 里。× 和 ↗ 平时看不见照样占位，锁着的行平时只露锁，指上去两边出来，锁不挪。
        */}
        <span data-row-actions="" className="pointer-events-none absolute right-0.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 text-[12px]">
          <button disabled={elsewhere} title={elsewhere ? elsewhereStep("删除") : undefined}
            type="button"
            aria-label={`删除 ${label}`}
            onClick={() => remove(row)}
            className="pointer-events-auto grid h-4 w-4 place-items-center rounded text-[13px] leading-none text-(color:--c-978c82) opacity-0 transition hover:bg-white hover:text-(color:--c-a66060) focus-visible:bg-white focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Glyph name="close" />
          </button>
          <LockToggle
            target={{ kind: "card", id: card.id }}
            className={`pointer-events-auto ${row.kind === "concept" ? "!text-(color:--c-5f8a76)" : "!text-(color:--c-a87d45)"}`}
          />
          <Glyph name="arrow" className="text-(color:--c-bdb1a5) opacity-0 transition group-hover:opacity-100" />
        </span>
      </div>
    );
  };

  /*
    ~~排法和「仅显示此刻」一行（作者 10-07：「按标题按分类按登场时间和仅显示此刻放在同一行，前者左对齐上面的section button group，后者右对齐」）：
    这一行和上面「分类 / 卡片」那一组同宽、不加内边距，排法第一颗的左边贴着那一组的左边，勾选框靠 `ml-auto` 贴着右边。栏拖窄了放不下一行，
    勾选框折到下一行、照样靠右；再窄排法自己也折（左栏最窄 180，三颗排法放不进一行）。~~——下面那一段换掉了它。
  */
  /*
    ~~排法那三颗小按钮和「仅显示此刻」挤一行~~（作者 10-07）→ 七页同一个骨架（作者 11-14 批的左侧导航：「按标题 / 按分类 / 按登场时间做成分段选择器……
    「仅显示此刻」……照旧，换成同一套样子」）：排法一条分段，「仅显示此刻」底下一行靠右。
  */
  const controls = (
    <div data-card-controls="">
      <ListSegments label="排法" options={SORTS} value={sortBy} onChange={setSortBy} className="mb-1.5" />
      {/*
        「此刻」那一格退成一个勾选框（作者 10-06 第 4 条）。样子同大纲页「显示全部节拍」、节点详情「选取范围」那几个勾选框。右边和上面那一条分段
        齐（同 `ListSegments` 的 `mx-[10px]`）——~~`mx-[18px]`~~ 差出 8px。
      */}
      <label data-now-only="" className="mb-1 ml-auto mr-[10px] flex w-fit cursor-pointer items-center gap-1.5 text-[12px] text-(color:--c-81766d)">
        <input
          type="checkbox"
          checked={nowOnly}
          onChange={(event) => setAppearance({ worldNowOnly: event.target.checked })}
          className="h-3.5 w-3.5 accent-(color:--c-c69745)"
        />
        仅显示此刻
      </label>
    </div>
  );

  const empty = rows.length === 0 && (
    <ListNote>{nowOnly ? "这一刻没有在场的卡。" : query !== "" ? "没有对得上的卡。" : "还没有卡。"}</ListNote>
  );

  if (sortBy === "type") {
    /*
      按分类：分类的先后照清单（概念那几类在前、关系那几类在后，各按作者排的先后）；同名的概念分类和关系分类并成一组——这一列按屏幕上那个
      小标签分组，作者看到的是同一个字。清单里没有的名字（老书、还没读回来）接在后面；空的那一组叫「未分类」，排最后（作者 10-06）。
    */
    const shown: [string, Row[]][] = groups.map((group) => [group.key, group.rows]);
    return (
      <>
        {selectBar}
        {controls}
        {undoLine}
        {empty}
        {shown.map(([name, held]) => {
          const title = name === "" ? UNCATEGORIZED : name;
          return (
            <div key={`group-${name}`} data-card-group={title} className="mb-2">
              <button
                type="button"
                aria-label={`${shut.has(name) ? "展开" : "收起"}分类 ${title}`}
                onClick={() => toggleGroup(name)}
                // 分组标题照骨架那一样（作者 11-14 批的左侧导航）：灰字、加粗、条数淡一档；照旧点了收 / 开这一组。
                className="mb-1 mt-3 flex h-[22px] w-full items-center gap-1.5 rounded-md pl-[18px] pr-3 text-left text-[11.5px] font-semibold text-(color:--c-6b6058) transition hover:text-(color:--c-38332e)"
              >
                <Caret open={!shut.has(name)} className="text-(color:--c-a1968b)" />
                <span className="min-w-0 truncate">{title}</span>
                <span className="font-normal text-(color:--c-a1968b)">{held.length}</span>
              </button>
              {/* 缩进在分组标题底下：只有这一档有标题压在卡上面，左对齐的话标题读起来像又一张卡。 */}
              {!shut.has(name) && (
                <div role="group" aria-label={`${title} 条目`} className="flex flex-col gap-[2px] pl-4">
                  {held.map(draw)}
                </div>
              )}
            </div>
          );
        })}
      </>
    );
  }

  const [conceptGroup, relationGroup] = groups;
  /*
    按标题 / 按登场时间：~~概念、关系合成一列排~~ → 「设定卡」「关系」两组（作者 11-14 批的左侧导航：「设定卡：设定卡 + 关系两组」），每组照这一档排、
    绿影照旧跟着排在它采纳后会在的地方（只会在设定卡那一组：提议新建的只有概念卡）。一组一张都没有（筛掉了）就不摆那一组的标题。
    「设定卡」那一组标题右边的「＋」同页名那一行的「＋ 新建设定」（建一张、选中它）；关系要先挑两端，在卡上「＋ 新建关系」建，这里不摆。
  */
  const concepts = conceptGroup.rows;
  const relations = relationGroup.rows;
  return (
    <>
      {selectBar}
      {controls}
      {undoLine}
      {empty}
      {concepts.length > 0 && (
        <ListSection
          title="设定卡"
          count={concepts.length}
          add={{
            label: "新建一张设定卡",
            disabled: session.writeLocked,
            onClick: () => {
              if (session.writeLocked) return;
              session.setConceptId(session.insertConcept());
            },
          }}
        />
      )}
      <div className="flex flex-col gap-[2px]">{concepts.map(draw)}</div>
      {relations.length > 0 && <ListSection title="关系" count={relations.length} />}
      <div className="flex flex-col gap-[2px]">{relations.map(draw)}</div>
    </>
  );
}

function hasField(mark: (LiveRowMark & LiveFaint) | undefined, key: string): boolean {
  return mark?.of === "changed" && mark.fields.some((one) => one.key === key);
}

/**
 * 画着改方向、起点换到另一端（payload 连两端一起带、两端对调，E 单）：不是换了两张卡，两端照原样，箭头掉个头指回 a 端——同关系卡抬头那张图
 * （`VariantA.tsx` 的 `RelationCard`）。
 */
function endsFlipped(cells: (LiveCardCells & LiveFaint) | null): boolean {
  const ends = cells?.ends;
  return ends !== undefined && ends.after.aId === ends.before.bId && ends.after.bId === ends.before.aId;
}

/**
 * 关系那一行的一端（`data-relation-end`）。live 正画着改两端、这一端换了卡（E 单）：那一端整格换——旧卡名划掉、新卡名绿（`LiveWholeDiff`，同
 * 关系卡抬头那两颗端钮）；没换的照原样一个名字。
 */
function RelationRowEnd({
  currentWork,
  relation,
  side,
  hook,
  cells,
}: {
  currentWork: Work;
  relation: Relation;
  side: "aId" | "bId";
  hook: "a" | "b";
  cells: (LiveCardCells & LiveFaint) | null;
}) {
  const ends = cells?.ends;
  return (
    <span data-relation-end={hook} className="[overflow-wrap:anywhere]">
      {ends !== undefined && !endsFlipped(cells) && ends.after[side] !== ends.before[side] ? (
        <LiveWholeDiff
          diff={{
            key: side,
            label: "两端",
            before: conceptTitle(currentWork, ends.before[side]),
            after: conceptTitle(currentWork, ends.after[side]),
            faint: cells?.faint,
          }}
        />
      ) : (
        conceptTitle(currentWork, relation[side])
      )}
    </span>
  );
}

/* ==========================================================================
 * 分类
 * ========================================================================== */

/**
 * 分类那一段：概念、关系两组。每个分类带用它的卡数、模板空着就标「还没有模板」；每组末尾「未分类」几张、「＋ 新建分类」。
 *
 * 先后能调：每一行左边一个六点手柄（作者 10-07：「上下按钮改为item左侧有六点拖拽手柄可挪动的」），按住拖、或者聚焦它按 ↑ / ↓。
 * ~~指到一行右边出「上移 / 下移」~~。拖法见 `useCategoryDrag`。
 *
 * **清单不在前端维护**（作者 10-06「自动跟着卡走」）：这里画的就是读回来的 `cardCategories`；建卡、换分类、删卡之后后端自动加 / 删，
 * 写入落定后整份读回来。
 */
export function CategoryList({ currentWork, query }: { currentWork: Work; query: string }) {
  const session = useSession();
  const selected = selectedCategory(currentWork, session.cardCategoryId);
  const drag = useCategoryDrag(currentWork);
  // live 正看着「分类新增」那一条（D）：中间打开的是提议里那一个（还不在书里，`proposedCategoryOf`），真实那几行一行都不标选中。
  const proposedOpen = proposedCategoryOf(currentWork, session.liveLayers, session.cardCategoryId) !== null;
  return (
    <>
      {(["concept", "relation"] as const).map((kind) => (
        <CategoryGroup
          key={kind}
          kind={kind}
          currentWork={currentWork}
          query={query}
          selectedId={session.settingView === "category" && !proposedOpen ? (selected?.id ?? null) : null}
          drag={drag}
        />
      ))}
    </>
  );
}

/**
 * 把 `id` 挪到这一组画出来的那几行第 `gap` 道缝上，交回这一组整份新先后（`PUT` 要整份）。算法是共用的 `reorderedIds`（`rowDrag.tsx`）；
 * 搜索框滤掉了几个分类时，插在看得见的那两行之间。
 */
export const reorderedCategoryIds = reorderedIds;

type CategoryDrag = RowDrag<CardKind>;

/**
 * 按住手柄拖（作者 10-07，手感照大纲 `OutlineWorkbench` 的 `startDrag`）。拖法本身（起步阈值、压淡、插入线、贴边自动滚、Esc 取消、拖完吞
 * click）在共用的 `useRowDrag`（`rowDrag.tsx`，字段编辑器也用它，单子 fe-deferred-batch 第 5 条）；这里只说分类这一份的规矩：
 *
 * - 两组（概念 / 关系）**只在同一组里挪**；「未分类」「＋ 新建分类」不是落点（它们不是 `data-category-item`）；
 * - 松手发一次 `PUT /card-categories/order`（这一组整份，`session.orderCardCategories`）；落回原位不发；
 * - **拖完松手不顺手打开那个分类**：手柄是那一行主按钮的兄弟，不在它里面；松手跟着的那一下 click 由 `useRowDrag` 吞掉。
 */
function useCategoryDrag(currentWork: Work): CategoryDrag {
  const session = useSession();
  const workRef = useRef(currentWork);
  workRef.current = currentWork;
  return useRowDrag<CardKind>({
    rowAttr: () => "data-category-item",
    locked: () => session.writeLocked,
    onDrop: (kind, id, shown, gap) => {
      const all = categoriesOf(workRef.current, kind).map((one) => one.id);
      const next = reorderedIds(all, shown, id, gap);
      if (next.every((one, at) => one === all[at])) return;
      session.orderCardCategories(kind, next);
    },
  });
}

/** 中间那一块该画哪个分类：点过的那个还在就是它，否则概念那一组第一个，再否则关系那一组第一个。 */
export function selectedCategory(work: Work, id: string | null): CardCategory | undefined {
  return (
    work.cardCategories.find((one) => one.id === id) ??
    categoriesOf(work, "concept")[0] ??
    categoriesOf(work, "relation")[0]
  );
}

/**
 * live 正看着「分类新增」那一条、中间要打开的就是它（D）：`cardCategoryId` 是提议里铸好的那个 id、书里还没有、屏幕上正画着它（`liveCategoryAddOf`）。
 * 是就交回它那几格，中间那一块照它画一份绿的（`ProposedCategory`）；影子一收（退出 live、放弃、采纳了）就回 `null`，中间退回作者原来那一个。
 */
function proposedCategoryOf(work: Work, layers: readonly LiveLayer[], id: string | null): LiveCategoryAdd | null {
  if (id === null || work.cardCategories.some((one) => one.id === id)) return null;
  return liveCategoryAddOf(layers, id);
}

/** 改字段表（D）那一行：判定层给的是一个字段一行（`categoryField:…`），左栏那一行一格都不画，只罩「改动」的底色（同 `liveValueMarkOf`）。 */
function settingsMarkOf(layers: readonly LiveLayer[], categoryId: string): (LiveRowMark & LiveFaint) | undefined {
  const fields = pickChange(liveCategoryChanges(layers, categoryId), "fields");
  return fields === undefined ? undefined : { of: "changed", fields: [], faint: fields.faint };
}

function pickChange<K extends LiveCategoryChange["of"]>(
  changes: readonly LiveCategoryChange[],
  of: K,
): Extract<LiveCategoryChange, { of: K }> | undefined {
  return changes.find((one): one is Extract<LiveCategoryChange, { of: K }> => one.of === of);
}

function CategoryGroup({
  kind,
  currentWork,
  query,
  selectedId,
  drag,
}: {
  kind: CardKind;
  currentWork: Work;
  query: string;
  selectedId: string | null;
  drag: CategoryDrag;
}) {
  const session = useSession();
  const locked = session.writeLocked;
  const all = categoriesOf(currentWork, kind);
  const listed = all.filter((one) => `${one.name}${one.template}`.includes(query));
  const loose = cardsUsing(currentWork, kind, "");
  /*
    live（D，设定卡分类那五类提议）：影子照别的列表那一套（`liveShadowOf` 的 `cardCategories` 那一组）——删的、挪走的那一行罩红，新建的、挪来的
    绿影插在它该在的那一行后面，改名的那一行名字逐字画；改描述 / 正文模板 / 字段表的那一行只罩「改动」的底色（那几格画在中间那一块它们平时
    显示的地方，同 `LiveCell` 头上那条规矩）。真实的那几行一行不动。
  */
  const shadow = liveShadowOf(session.liveLayers, { in: "cardCategories", kind }, (id) => all.find((one) => one.id === id)?.name);
  const markOf = (category: CardCategory): (LiveRowMark & LiveFaint) | undefined =>
    shadow.rows[category.id] ?? liveValueMarkOf(session.liveLayers, category.id) ?? settingsMarkOf(session.liveLayers, category.id);
  const ghostRows = (afterId: string | null) =>
    ghostsAfter(shadow, afterId).map((ghost, at) => (
      <LiveGhostRow key={`ghost-${afterId ?? "head"}-${at}`} ghost={ghost} indent="pl-7" />
    ));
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

  /*
    键盘挪（聚焦手柄按 ↑ / ↓）：挪完那一行在 DOM 里换了位置，焦点可能跟着丢——挪完把焦点放回同一个分类的手柄上，接着按还是它。
  */
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    const handle = drag.sections.current[kind]?.querySelector<HTMLElement>(`[data-category-handle="${id}"]`);
    if (handle !== null && handle !== undefined && document.activeElement !== handle) handle.focus();
  });
  const dragging = drag.view !== null && drag.view.group === kind ? drag.view : null;

  return (
    <section
      ref={(element) => {
        drag.sections.current[kind] = element;
      }}
      aria-label={`${KIND_WORD[kind]}分类`}
      data-category-group={kind}
      // 七页同一个骨架（作者 11-14 批的左侧导航）：分组标题、行的样子照列表栏那一套（`ListSkeleton.tsx`）。
      className="relative mx-[10px] mb-2"
    >
      <div className="mb-1 mt-3 flex h-[22px] items-center gap-1.5 px-2 text-[11.5px] font-semibold text-(color:--c-6b6058)">
        {KIND_WORD[kind]}
        <span className="font-normal text-(color:--c-a1968b)">{all.length}</span>
      </div>
      {ghostRows(null)}
      {listed.map((category) => {
        const count = cardsUsing(currentWork, kind, category.name);
        const selected = category.id === selectedId;
        const mark = markOf(category);
        const note = liveMarkLabel(mark, session.liveRecalled !== null) ?? liveChangedLabel(mark, ["name"]);
        return (
          <Fragment key={category.id}>
            <div
              data-category-item={category.id}
              data-dragging={dragging?.id === category.id ? "" : undefined}
              className={`group relative transition-opacity ${dragging?.id === category.id ? "opacity-40" : ""}`}
            >
              <button
                type="button"
                aria-label={`${KIND_WORD[kind]}分类 ${category.name}`}
                data-category-row={category.id}
                data-live-mark={mark?.of}
                data-live-faint={mark?.faint ? "" : undefined}
                onClick={() => open(category)}
                /* 有记号的时候只给记号那一套，不叠选中那一套（同卡片那一列）。 */
                className={`flex min-h-[30px] w-full items-center gap-2 rounded-lg border py-1 pl-7 pr-3 text-left ${mark !== undefined ? `border-transparent ${liveMarkClass(mark)}` : selected ? "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) shadow-sm" : "border-transparent group-hover:bg-(color:--c-fffdf9)/60"}`}
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${kind === "concept" ? "bg-(color:--c-7aa28f)" : "bg-(color:--c-c59a62)"}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[13.5px] ${selected ? "font-semibold text-(color:--c-38332e)" : "text-(color:--c-4d4540)"}`}>
                    {mark?.of === "changed" ? (
                      <LiveCell mark={mark} field="name">
                        {category.name}
                      </LiveCell>
                    ) : (
                      <LiveName mark={mark} title={category.name} />
                    )}
                  </span>
                  {category.template === "" && (
                    <span data-no-template="" className="mt-0.5 block text-[12px] text-(color:--c-b0a498)">
                      还没有模板
                    </span>
                  )}
                </span>
                {note !== undefined && (
                  <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px] font-normal text-(color:--c-7c6f63)">{note}</span>
                )}
                <span data-category-count="" className="shrink-0 text-[12px] text-(color:--c-a0958a)">
                  {count} 张
                </span>
              </button>
              {/*
                六点手柄：那一行主按钮的兄弟，不是孩子（按钮套按钮 DOM 里不成立），所以按它、点它都不会打开这个分类。指到这一行、或者键盘
                焦点在这一行 / 手柄上才实；不实的时候位置照样留着（行的左内边距 `pl-7` 一直让出这一格），字不跳。光标要带 `!`：`index.css`
                里 `button { cursor: pointer }` 不在层里，压得过层里的普通工具类，只压不过 `!important`。
              */}
              <button
                type="button"
                aria-label={`拖动调整「${category.name}」的位置`}
                aria-disabled={locked || undefined}
                data-category-handle={category.id}
                onPointerDown={(event) => drag.start(kind, category.id, event)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                  event.preventDefault();
                  if (session.writeLocked) return;
                  refocus.current = category.id;
                  session.moveCardCategory(category.id, event.key === "ArrowUp" ? -1 : 1);
                }}
                className={`absolute left-1.5 top-1/2 -translate-y-1/2 ${gripClass(locked)}`}
              >
                <GripDots />
              </button>
            </div>
            {ghostRows(category.id)}
          </Fragment>
        );
      })}
      {/* 插入线：落在这一组的哪两行之间（拖出组外就停在组的头 / 尾，「未分类」那一行之上）。 */}
      {dragging !== null && dragging.lineTop !== null && <DropLine top={dragging.lineTop} />}
      {all.length === 0 && <p className="px-3 py-1.5 text-[12px] text-(color:--c-c2b6a9)">还没有分类。</p>}
      {/* 「未分类」不是一个分类（清单里没有它、改不了名、没有模板），只是一个数：分类那一格空着的卡几张。 */}
      <div
        data-uncategorized={kind}
        className="flex min-h-[30px] items-center gap-2 rounded-lg py-1 pl-7 pr-3 text-[13px] text-(color:--c-81766d)"
      >
        <span className="h-2 w-2 shrink-0 rounded-full border border-(color:--c-c2b6a9)" />
        <span className="min-w-0 flex-1">{UNCATEGORIZED}</span>
        <span data-category-count="" className="shrink-0 text-[12px] text-(color:--c-a0958a)">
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
          className="mt-1 rounded-lg py-1.5 pl-7 pr-3 text-[13px] text-(color:--c-927044) transition hover:bg-white/60"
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
            className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[13px] text-(color:--c-3b3631) outline-none focus:border-(color:--c-c69745)"
          />
          {refusal !== null && (
            <p role="alert" className="mt-1 px-1 text-[12px] text-(color:--c-a4685c)">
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
 * 点开一个分类，中间这一块：名字、描述、正文模板、字段、用它的卡、删除。
 *
 * - **改名**：用这个分类的卡一起改名（作者定的第 3 条）。有卡用它时先确认「N 张卡会一起改名」，取消就回到原来的名字。回车或离开这一格才算
 *   改（同卡片的分类那一格：分类名一变卡上的名字跟着变，不跟着每一下键盘）。
 * - **描述**（C2）：这一类卡记什么、怎么写。打字走合并器（`setCardCategoryDescription`，同模板）。
 * - **正文模板**：多行，和卡片正文同一个编辑框的样子（字体、行距、框）。打字走合并器（`setCardCategoryTemplate`）。
 * - **字段**（C2）：共用的 `FieldTemplateEditor`（分类这里不给预设）。手上改着的那一份是草稿；增删、挪、改类型当场存，名字 / 选项文字
 *   离开那一块时存，**不合规矩不存**（组件里就地说为什么）。删掉**已存的**字段 / 选项时先问后端会清掉几张卡上的值（`checkCardCategoryFields`，
 *   这个数连各时间点的历史一起算，前端看不全）：有就弹确认框「N 张卡上有这一格的值，删掉会一起清掉」，确认了才带 `dropValues` 存，取消
 *   草稿回到存着的那一份（值一格没动）；没有就直接存。
 * - **删除**：先确认「N 张卡会变成未分类」（CONTROL 补定），用它的卡变成未分类。
 */
export function CategoryEditor({ currentWork, category }: { currentWork: Work; category: CardCategory }) {
  const session = useSession();
  const proposed = proposedCategoryOf(currentWork, session.liveLayers, session.cardCategoryId);
  if (proposed !== null) return <ProposedCategory proposed={proposed} />;
  return <CategoryEditorBody currentWork={currentWork} category={category} />;
}

function CategoryEditorBody({ currentWork, category }: { currentWork: Work; category: CardCategory }) {
  const session = useSession();
  const locked = session.writeLocked;
  const kind = category.kind;
  /*
    live（D，设定卡分类那五类提议）：改的那几格画在它们平时显示的地方——名字那一格逐字画、描述 / 正文模板那一框换成逐字的前后（同卡片描述那一框，
    `TensedEditor`）、字段那一块换成一个字段一行的前后，那颗控件 / 那个框画着的时候不画（作者 10-15：「对应原始控件在diff界面中直接不显示」）；
    删分类那一条在名字底下说一句。只读，没有任何写入口。
  */
  const live = liveCategoryChanges(session.liveLayers, category.id);
  const liveName = pickChange(live, "name");
  const liveRemove = pickChange(live, "remove");
  const liveFields = pickChange(live, "fields");
  const liveText = (cell: "description" | "template") =>
    live.find((one): one is Extract<LiveCategoryChange, { of: "text" }> => one.of === "text" && one.cell === cell);
  const liveDescription = liveText("description");
  const liveTemplate = liveText("template");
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

  /**
   * 字段表的草稿（`null` = 摆存着的那一份）。ref 里同一份：预检回来时要知道作者这会儿手上是不是还是送去预检的那一份。记着是哪个分类的：
   * 换了分类那一拍、下面清草稿的 effect 还没跑，不拿上一个分类的草稿摆在这一个分类底下（闪一下）。
   */
  const [fieldsDraft, setFieldsDraftState] = useState<{ categoryId: string; fields: FieldDef[] } | null>(null);
  const fieldsDraftRef = useRef<FieldDef[] | null>(null);
  const setFieldsDraft = (next: FieldDef[] | null) => {
    fieldsDraftRef.current = next;
    setFieldsDraftState(next === null ? null : { categoryId: category.id, fields: next });
  };
  const shownFields = fieldsDraft !== null && fieldsDraft.categoryId === category.id ? fieldsDraft.fields : category.fields;
  /** 字段那一块底下的一句：预检没问到（带「再试一次」）、会话这一侧挡下来的理由。 */
  const [fieldsNote, setFieldsNote] = useState<{ text: string; retry: boolean } | null>(null);
  /** 正问着作者「删掉会一起清掉」的那一份。 */
  const [dropping, setDropping] = useState<{ fields: FieldDef[]; impact: CardCategoryFieldsImpact } | null>(null);
  /** 每交一笔字段表加一：预检回来时已经不是最新那一笔（后来又交了一笔、换了一个分类），回来的数作废。 */
  const fieldsTurn = useRef(0);

  // 换了一个分类：手上没定下来的字是上一个分类的，扔掉。
  useEffect(() => {
    setDraft(null);
    setRefusal(null);
    setFieldsDraft(null);
    setFieldsNote(null);
    setDropping(null);
    fieldsTurn.current += 1;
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

  const saveFields = (next: FieldDef[], dropValues: boolean) => {
    const refused = session.setCardCategoryFields(category.id, next, dropValues ? { dropValues: true } : undefined);
    if (refused !== undefined) {
      setFieldsNote({ text: refused.why, retry: false });
      return;
    }
    setFieldsNote(null);
    // 存下去的就是手上这一份：草稿收起来，摆存着的。等预检那一会儿作者又打了字（手上已经不是这一份），草稿留着。
    if (fieldsDraftRef.current === next) setFieldsDraft(null);
  };

  const commitFields = (next: FieldDef[]) => {
    if (session.writeLocked) return;
    // 不合规矩：草稿留着、组件里就地说那一句，不发（后端也会 422）。
    if (templateProblem(next) !== null) return;
    const saved = category.fields;
    fieldsTurn.current += 1;
    if (sameFields(normalizeTemplate(next), saved)) {
      if (fieldsDraftRef.current === next) setFieldsDraft(null);
      return;
    }
    if (!dropsSavedFields(saved, next)) {
      saveFields(next, false);
      return;
    }
    const turn = fieldsTurn.current;
    setFieldsNote(null);
    void session.checkCardCategoryFields(category.id, next).then((answer) => {
      if (turn !== fieldsTurn.current) return;
      if (!answer.ok) {
        setFieldsNote({ text: "没问到有几张卡填了要删的这几格，先没存。", retry: true });
        return;
      }
      if (answer.value.cards === 0) saveFields(next, false);
      else setDropping({ fields: next, impact: answer.value });
    });
  };

  /**
   * 删分类（EXP-BATCH3 单 11 · T9）：先问后端删了会怎样（`GET …/delete-impact`：几张卡变成未分类、其中几张卡上的几格字段值会一起清掉——各时间点的历史
   * 一起算，前端看不全），再弹框问作者（`categoryDeleteMessage`，同删有值的字段那一个框）。~~`window.confirm` 只说「N 张卡会变成未分类」~~：删了以后卡上的值
   * 还挂在旧字段下，界面、AI 都够不着，同名重建再挪回去也是空的；原生框也等不了这一问。没问到就不删、旁边说一句。
   */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteNote, setDeleteNote] = useState<string | null>(null);
  const remove = () => {
    if (locked) return;
    setDeleteNote(null);
    void fetchCardCategoryDeleteImpact(category.id).then((answer) => {
      if (!answer.ok) {
        setDeleteNote("没问到删掉这个分类会清掉几格值，先没删。");
        return;
      }
      setDeleting(categoryDeleteMessage(category.name, answer.value));
    });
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
      <div className="text-[12px] font-medium text-(color:--c-a0958a)">{KIND_WORD[kind]}分类</div>
      {liveName !== undefined ? (
        <LiveHit faint={liveName.faint} className="mt-2 block w-full font-serif text-[34px] font-semibold text-(color:--c-2d3733)">
          <span data-live-category-name="">
            <LiveCharDiff before={liveName.before} after={liveName.after} oneLine editable />
          </span>
        </LiveHit>
      ) : (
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
          className="mt-2 w-full rounded-lg border border-transparent bg-transparent p-0 font-serif text-[34px] font-semibold text-(color:--c-2d3733) outline-none focus:border-(color:--c-d4b277)"
        />
      )}
      {refusal !== null && (
        <p role="alert" className="mt-1 text-[13px] text-(color:--c-a4685c)">
          {refusal}
        </p>
      )}
      <div className="mt-2 text-[13px] text-(color:--c-a0958a)">{count} 张卡用这个分类</div>
      {liveRemove !== undefined && (
        <LiveHit faint={liveRemove.faint} className="mt-3 block w-full">
          {/* 删这个分类是旧版那一侧的一句（红底，`DIFF_SIDE.removed`）：显示新版时不画，显示旧版时底色变淡。 */}
          <span
            data-live-category-remove=""
            className={`${DIFF_SIDE.removed} block rounded-lg border border-dashed px-3 py-1.5 text-[13px] text-(color:--c-8a4b4b) ${
              liveRemove.faint ? "border-(color:--c-e3bcbc)/50 bg-(color:--c-f6e0e0)/30" : "border-(color:--c-e3bcbc) bg-(color:--c-f6e0e0)"
            }`}
          >
            提议删掉这个分类：描述、正文模板、字段跟着一起删掉
          </span>
        </LiveHit>
      )}

      <div className="mt-7">
        <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">描述</div>
        {liveDescription !== undefined ? (
          <LiveCategoryText change={liveDescription} className="min-h-24 text-[14px] leading-7" />
        ) : (
          <textarea
            aria-label="分类描述"
            readOnly={locked}
            value={category.description}
            placeholder="这一类卡记什么、怎么写。"
            onChange={(event) => {
              if (locked) return;
              session.setCardCategoryDescription(category.id, event.target.value);
            }}
            onBlur={() => session.flushCardWrites()}
            className="h-24 w-full resize-y rounded-xl border border-(color:--c-e4ddd5) bg-white px-4 py-3 text-[14px] leading-7 text-(color:--c-3b3631) outline-none placeholder:text-(color:--c-b5aca2) focus:border-(color:--c-c69745)"
          />
        )}
      </div>

      <div className="mt-7">
        {/* ~~标题右边「新建这个分类的卡……」、框底下「换分类时……」两句说明~~：作者 10-07「移除文案」。 */}
        <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">正文模板</div>
        {liveTemplate !== undefined ? (
          <LiveCategoryText change={liveTemplate} className="min-h-72 font-serif text-[19px] leading-9" />
        ) : (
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
            className="h-72 w-full resize-y rounded-xl border border-(color:--c-e4ddd5) bg-white p-5 font-serif text-[19px] leading-9 text-(color:--c-3b3631) outline-none placeholder:font-sans placeholder:text-[14px] placeholder:text-(color:--c-b5aca2) focus:border-(color:--c-c69745)"
          />
        )}
      </div>

      <div className="mt-7" data-category-fields="">
        <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">字段</div>
        {liveFields !== undefined ? (
          <LiveCategoryFields change={liveFields} />
        ) : (
          /* 换一个分类整块重来：打着的字、要聚焦的那一格都是上一个分类的。 */
          <FieldTemplateEditor
            key={category.id}
            fields={shownFields}
            onChange={(next) => {
              if (locked) return;
              setFieldsDraft(next);
            }}
            onCommit={commitFields}
            newId={ulid}
            savedIds={new Set(category.fields.map((field) => field.id))}
            readOnly={locked}
          />
        )}
        {fieldsNote !== null && (
          <p role="alert" className="mt-1 flex items-center gap-2 text-[13px] text-(color:--c-a4685c)">
            {fieldsNote.text}
            {fieldsNote.retry && (
              <button
                type="button"
                onClick={() => {
                  if (fieldsDraftRef.current !== null) commitFields(fieldsDraftRef.current);
                }}
                className="font-medium text-(color:--c-9a5a00) hover:underline"
              >
                再试一次
              </button>
            )}
          </p>
        )}
        {dropping !== null && (
          <ConfirmDeleteDialog
            title="删掉有值的字段"
            confirmLabel="删掉"
            message={fieldDropMessage(dropping.impact)}
            onCancel={() => {
              // 不删了：草稿回到存着的那一份，卡上的值一格没动（这一笔根本没发）。
              setDropping(null);
              setFieldsDraft(null);
            }}
            onConfirm={() => {
              const held = dropping;
              setDropping(null);
              if (session.writeLocked) return;
              saveFields(held.fields, true);
            }}
          />
        )}
      </div>

      <div className="mt-7">
        <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">用这个分类的卡</div>
        {count === 0 ? (
          <p className="text-[13px] text-(color:--c-b0a498)">还没有卡用它。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {using.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => openCard(card.id)}
                className="rounded-lg border border-(color:--c-e0d6c9) bg-white px-2.5 py-1 text-[13px] text-(color:--c-5a5149) transition hover:border-(color:--c-c69745)"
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
            className="mt-3 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-6d6258) transition hover:border-(color:--c-c69745)"
          >
            ＋ 新建一张「{category.name}」卡
          </button>
        )}
      </div>

      <div className="mt-10 border-t border-(color:--c-efe8df) pt-5">
        <button
          type="button"
          onClick={remove}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-(color:--c-a66060) transition hover:bg-(color:--c-f2e0da)"
        >
          删除这个分类
        </button>
        {deleteNote !== null && (
          <p role="status" className="mt-2 text-[12px] leading-5 text-(color:--c-a66060)">
            {deleteNote}
          </p>
        )}
        {deleting !== null && (
          <ConfirmDeleteDialog
            title="删除分类"
            message={deleting}
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              setDeleting(null);
              if (locked) return;
              deleteWithUndo(category.name, (option) => session.deleteCardCategory(category.id, option) === undefined);
              session.setCardCategoryId(null);
            }}
          />
        )}
      </div>
    </div>
  );
}

/** 两份字段表一字不差（同样的先后、id、名字、类型、选项）。 */
function sameFields(a: readonly FieldDef[], b: readonly FieldDef[]): boolean {
  return (
    a.length === b.length &&
    a.every((field, at) => {
      const other = b[at];
      return (
        field.id === other.id &&
        field.name === other.name &&
        field.type === other.type &&
        field.options.length === other.options.length &&
        field.options.every((option, index) => option.id === other.options[index].id && option.label === other.options[index].label)
      );
    })
  );
}

/** 换成 `next` 会不会删掉**已存的**字段或选项（只有这一种要先问后端会清掉几张卡上的值；新加没存过的删了就删了，卡上不可能有它的值）。 */
function dropsSavedFields(saved: readonly FieldDef[], next: readonly FieldDef[]): boolean {
  return saved.some((field) => {
    const kept = next.find((one) => one.id === field.id);
    return kept === undefined || field.options.some((option) => !kept.options.some((one) => one.id === option.id));
  });
}

/**
 * 删掉有值的字段 / 选项那一问（spec：「N 张卡上有这一格的值，删掉会一起清掉」）。N 是后端算的张数（连各时间点的历史一起算、一张卡几格
 * 都要清只算一张），后面列是哪几格、哪几个选项，各几张。
 */
export function fieldDropMessage(impact: CardCategoryFieldsImpact): string {
  const parts = [
    ...impact.fields.map((one) => `「${one.name}」${one.cards} 张`),
    ...impact.options.map((one) => `「${one.fieldName}」的选项「${one.label}」${one.cards} 张`),
  ];
  return `${impact.cards} 张卡上有这一格的值，删掉会一起清掉${parts.length > 0 ? `：${parts.join("、")}` : ""}。`;
}

/**
 * 删分类那一问（EXP-BATCH3 单 11 · T9，合同 `contracts/field-drop.json` 的 `categoryDelete.confirm` 那三句；数都照 `GET …/delete-impact` 回的）：卡上填着
 * 这个分类的字段值（`valueCells > 0`），说清几张卡的几格会一起清掉、逐个字段；没有值照旧那一句；一张卡都没用它就只问删不删。
 * ~~只说「N 张卡会变成未分类」~~：删了以后卡上的值还挂在旧字段下，界面、AI 都够不着，同名重建再挪回去也是空的。
 */
export function categoryDeleteMessage(name: string, impact: CardCategoryDeleteImpact): string {
  if (impact.valueCells > 0) {
    const fields = impact.fields.map((one) => `「${one.name}」${one.cards} 张`).join("、");
    return `删除分类「${name}」？${impact.cards} 张卡会变成未分类，其中 ${impact.valueCards} 张卡上的 ${impact.valueCells} 格字段值会一起清掉：${fields}。`;
  }
  if (impact.cards > 0) return `删除分类「${name}」？${impact.cards} 张卡会变成未分类。`;
  return `删除分类「${name}」？`;
}

export function EmptyCategoryPane() {
  const session = useSession();
  // 书里一个分类都还没有、live 正看着「分类新增」那一条（D）：中间照它画一份绿的，同 `CategoryEditor` 那一处。
  const proposed = proposedCategoryOf(session.planWork, session.liveLayers, session.cardCategoryId);
  if (proposed !== null) return <ProposedCategory proposed={proposed} />;
  return (
    <div className="rounded-xl border border-dashed border-(color:--c-d8cfc4) px-8 py-14 text-center">
      <div className="text-[15px] font-medium text-(color:--c-6b6058)">还没有分类</div>
      <p className="mx-auto mt-2 max-w-[380px] text-[13px] leading-6 text-(color:--c-a0958a)">
        给卡填上分类，分类就会出现在这里；也可以用左边「＋ 新建分类」先建一个、写好正文模板。
      </p>
    </div>
  );
}

/* ==========================================================================
 * live：分类编辑那一块上的提议（D，设定卡分类那五类）
 * ========================================================================== */

/**
 * 改描述 / 正文模板那一框（D）：画在那一框的位置上，框不画（同卡片描述那一框，`TensedEditor` 的 `data-live-card-text`）。按段、按句的逐字前后
 * （`LiveCharDiff`：改得碎的那一句原文在上、改后在下，别的逐字），正文模板常常是好几段。提议的字不进框（那一条还没被采纳）。
 */
function LiveCategoryText({ change, className }: { change: Extract<LiveCategoryChange, { of: "text" }>; className: string }) {
  return (
    <LiveHit
      faint={change.faint}
      className={`block w-full rounded-xl border border-dashed border-(color:--c-d8cfc4) bg-(color:--c-fbf7f0) px-4 py-3 text-(color:--c-3b3631) ${className}`}
    >
      <div data-live-category-text={change.cell} className="whitespace-pre-wrap break-words">
        <div className="mb-1 font-sans text-[12px] leading-5 text-(color:--c-a0958a)">提议改成</div>
        <LiveCharDiff before={change.before} after={change.after} editable />
      </div>
    </LiveHit>
  );
}

/**
 * 改字段表那一块（D）：一个字段一行，加的绿、删的划掉写「删掉」、改的旧的划掉新的绿——**整格换，不逐字**（字段表逐字画会读成一串碎红碎绿，同
 * 故事线的节点模板那一块 `LineSettingsLive`）；会清掉卡上的值时再说一句「采纳后会清掉 N 张卡上的值：……」。画着的时候字段编辑那一块不画。
 */
function LiveCategoryFields({ change }: { change: Extract<LiveCategoryChange, { of: "fields" }> }) {
  const faint = change.faint;
  return (
    <LiveHit faint={faint} className="block w-full">
      <span
        data-live-category-fields=""
        className={`block rounded-lg border border-dashed px-3 py-1.5 text-[12.5px] leading-6 text-(color:--c-5a5149) ${
          faint ? "border-(color:--c-e6d3ae)/50 bg-(color:--c-fdf7ec)/40" : "border-(color:--c-e6d3ae) bg-(color:--c-fdf7ec)"
        }`}
      >
        <span className="block text-[12px] text-(color:--c-a0958a)">提议改成</span>
        {change.rows.map((row) => (
          <span key={row.key} data-live-category-field={row.key} className="flex flex-wrap items-baseline gap-x-2">
            <span className="shrink-0 text-[12px] text-(color:--c-8b8177)">{row.label}</span>
            {row.before !== "" && (
              <span data-diff="removed" className={`px-0.5 ${markClass("removed", faint)}`}>
                {row.before}
              </span>
            )}
            {row.removed ? (
              // 「删掉」是新版那一侧（这一格改完之后没了）：显示旧版时只剩旧的那一格。
              <span className={`${DIFF_SIDE.after} text-(color:--c-a79b8d)`}>删掉</span>
            ) : row.after !== "" ? (
              <span data-diff="added" className={`px-0.5 ${markClass("added", faint)}`}>
                {row.after}
              </span>
            ) : (
              <span className="text-(color:--c-a79b8d)">（没有字段）</span>
            )}
          </span>
        ))}
        {change.note !== null && (
          <span data-live-category-fields-note="" className="block text-[12px] text-(color:--c-9a6b2f)">
            采纳后{change.note}
          </span>
        )}
      </span>
    </LiveHit>
  );
}

/**
 * 「分类新增」那一条（D）在中间那一块的样子：那个分类还不在书里，照提议画一份绿的——种类、名字、描述、正文模板、字段，同分类编辑那几格的先后。
 * 只读，没有任何写入口：作者要改它得先采纳（应用之后才算数，同别处的绿影）。
 */
function ProposedCategory({ proposed }: { proposed: LiveCategoryAdd }) {
  const faint = proposed.faint;
  const recalled = useLiveRecalled();
  const cell = (key: string, title: string, value: string, className: string) => (
    <div className="mt-7" data-proposed-category-cell={key}>
      <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">{title}</div>
      {value === "" ? (
        <p className="text-[13px] text-(color:--c-b0a498)">（没有）</p>
      ) : (
        <LiveHit
          faint={faint}
          className={`block w-full whitespace-pre-wrap break-words rounded-xl border border-dashed px-4 py-3 text-(color:--c-2f6b41) ${liveGhostTone(faint)} ${className}`}
        >
          <span data-diff="added">{value}</span>
        </LiveHit>
      )}
    </div>
  );
  return (
    // 整块是新版那一侧（这个分类还不在书里，`DIFF_SIDE.after`）：显示旧版时不画。
    <div data-category-proposed={proposed.id} className={`${DIFF_SIDE.after} pt-1`}>
      <div className="text-[12px] font-medium text-(color:--c-a0958a)">{proposed.kind}</div>
      <LiveHit faint={faint} className="mt-2 block w-full font-serif text-[34px] font-semibold text-(color:--c-2d3733)">
        <span data-diff="added" className={`rounded px-1 ${markClass("added", faint)}`}>
          {proposed.name}
        </span>
      </LiveHit>
      {/* 看历史修改时这一句是反话（早就建出来了，或者没采纳）：说「新增的分类」（CONTROL 10-30，不用「提议」「当时」）。预览待处理照旧。 */}
      <div className="mt-2 text-[13px] text-(color:--c-2f6b41)">{recalled ? "新增的分类" : "提议新增的分类，应用之后才建出来"}</div>
      {cell("description", "描述", proposed.description, "text-[14px] leading-7")}
      {cell("template", "正文模板", proposed.template, "font-serif text-[19px] leading-9")}
      {cell("fields", "字段", proposed.fields, "text-[14px] leading-7")}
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
 *
 * **换分类留下的格子**（C2，spec「换分类」）：旧分类里这张卡填过（哪一刻都算）、新分类里没有同名同类型的那几格（`fieldsLeftBehind`，用换
 * 之前的卡和两份字段表算），值留着、不显示——同一处另说一句「换成「X」后，这几格不在新分类里：阵营、境界（值留着，换回来还在）」。和
 * 模板那一句可以同时出现，挂着 / 收起照同一条规矩。「撤回」和 ⌘Z 只跟着模板那一句（那是换掉了作者的正文要能撤）；只留下格子时换回
 * 原分类就回来了，那一句自己说了。
 */
export function CardCategoryControl({ kind, card }: { kind: CardKind; card: Concept | Relation }) {
  const session = useSession();
  /*
    那一句记着的那一下**记在会话上**（`session.heldCategoryChange`），~~`useState`~~：live 画着改这张卡分类的提议时这颗控件不挂（`VariantA.tsx` 的
    `CardCategorySlot`），记在这里那一句跟着没了、退出 live 也不回来（fe 留下的尾巴，D 一起收）。挂不挂照旧在这里判（下面 `held`）。
  */
  const change: HeldCategoryChange | null = session.heldCategoryChange;
  const setChange = session.holdCategoryChange;
  const held =
    change !== null &&
    change.id === card.id &&
    change.kind === kind &&
    card.type === change.after.type &&
    card.description === change.after.description
      ? change
      : null;
  const undo = () => {
    if (held === null || session.writeLocked) return;
    session.revertCardCategoryChange(held);
    setChange(null);
  };
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const holding = held !== null && held.templated !== null;
  /*
    ~~`liveCategory`：live 正画着改这张卡的分类，分类那一格底下另起一行画前后~~——走不到了：画着那一格的前后时这颗控件根本不挂（`VariantA.tsx` 的
    `CardCategorySlot` 只画前后，作者 10-15），那一支删了（fe 留下的尾巴，D 收）。
  */
  /*
    ⌘Z（焦点不在打字的框里）：登记到这一页的撤回那一处（`worldUndo.ts`），~~自己往 window 上挂 keydown~~——卡片那一列删掉的卡也能 ⌘Z
    （EXP-BATCH4 单 20 · B7），两样都挂着时只撤最近那一下。号在换了这一次分类、这一句挂上的那一刻领（换一次是新的一份 `change`）。
  */
  const stamp = useMemo(() => (holding ? nextUndoStamp() : null), [holding, held]);
  useWorldUndo(stamp, () => undoRef.current());

  return (
    <div className="inline-flex flex-col items-start gap-1.5">
      <CategoryField
        kind={kind}
        value={card.type}
        categories={session.planWork.cardCategories}
        locked={session.writeLocked}
        onCommit={(name) => {
          if (session.writeLocked) return;
          // 换之前算：这一下之后卡上的分类就是新的了。
          const categories = session.planWork.cardCategories;
          const left = fieldsLeftBehind(
            card.fieldValues,
            fieldsOfCategory(categories, kind, card.type),
            fieldsOfCategory(categories, kind, name.trim()),
          );
          const made = session.changeCardCategory(kind, card.id, name);
          setChange(
            made !== null && (made.templated !== null || left.length > 0)
              ? { ...made, leftBehind: left.map((field) => field.name) }
              : null,
          );
        }}
      />
      {held !== null && (
        <div role="status" className="flex flex-col items-start gap-0.5 text-[12px] text-(color:--c-8b7f72)">
          {held.templated !== null && (
            <span data-template-hint="" className="flex items-center gap-2">
              正文换成了『{held.templated}』的模板
              <button type="button" onClick={undo} className="font-medium text-(color:--c-9a5a00) hover:underline">
                撤回
              </button>
            </span>
          )}
          {held.leftBehind.length > 0 && (
            <span data-fields-left-behind="">
              换成「{held.after.type === "" ? UNCATEGORIZED : held.after.type}」后，这几格不在新分类里：{held.leftBehind.join("、")}
              （值留着，换回来还在）
            </span>
          )}
        </div>
      )}
    </div>
  );
}
