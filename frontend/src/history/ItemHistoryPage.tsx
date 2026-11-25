import { useEffect, useState, type ReactNode } from "react";
import { CURRENT_BOOK, type Fetched } from "../api/writes";
import { chapterHeading, relationLabel, volumeBuckets } from "../model";
import type { Work } from "../types";
import { Glyph } from "../ui";
import { LIST_ROW, LIST_ROW_MARK, LIST_ROW_META, LIST_ROW_NAME, LIST_ROW_OFF, LIST_ROW_ON, ListNote, ListSearch } from "../variants/ListSkeleton";
import { EntryDetail } from "./ChangeSection";
import { characterDelta, fieldWord, KIND_WORD } from "./historyChanges";
import {
  changedItemVersions,
  fetchItemHistory,
  ITEM_HISTORY_EMPTY,
  itemVersionLine,
  TAKE_BACK_ITEM,
  type HistoryKind,
  type ItemHistory,
  type ItemVersion,
} from "./itemTakeBack";
import { clockLabel, failedLine, reasonOf, SOURCE_TAG, versionTitle } from "./versions";

/**
 * 历史页「单项」那一半（作者 11-15 批，单子 order-history-settings-pages：「最好这页面里面能选全书的，也能选单项的」；exp 截图 08 / 09）。
 *
 * - 列表栏：搜索 + 书里每一样，分组同别的页——正文（卷 → 章，**选中的那一章下面章纲、每个节拍各一行**，细竖线连着；作者 11-15「章纲和节拍各列一行」）、
 *   故事计划（线 → 节点）、时间轴（时间文件夹 → 时间点）、设定卡（卡、关系）、参考资料；后端 `/history/item` 认、图里没有的几类（书名、写作守则、设定分类、
 *   笔记、笔记文件夹）放在最底下「其他」。分组能收起。
 * - 中间：选中那一样的历史（`ItemTimeline`）。~~历史面板右边那一栏一行一份（`ItemHistoryView`）~~。
 */

/** 列表栏里的一行：一样东西。`depth` 是缩进几层；`muted` 是卷那一行那种灰字小标题（照样点得到，卷也是一样东西）。 */
export type ItemRow = {
  readonly kind: HistoryKind;
  readonly id: string;
  readonly name: string;
  readonly depth: number;
  readonly mark?: string;
  readonly meta?: string;
  readonly muted?: boolean;
  /** 章下面那几行（章纲、节拍）：细竖线连着。 */
  readonly child?: boolean;
};
export type ItemGroup = { readonly key: string; readonly title: string; readonly count: string; readonly rows: readonly ItemRow[] };

export const itemKey = (item: { kind: HistoryKind; id: string }) => `${item.kind}:${item.id}`;

/** 卷、故事线、时间文件夹那几行：灰字小一号的分组小标题（同原型；~~同章那一行一样大~~），照样点得到（它们也是一样东西）。 */
const MUTED_ROW = "relative mx-[10px] flex h-[24px] items-center gap-2 rounded-lg border px-2 text-[11.5px]";
const MUTED_ROW_OFF = "border-transparent text-(color:--c-81766d) hover:bg-(color:--c-fffdf9)/60";

/** 这一样在 `work` 里属于哪一章（章、章纲、节拍）；别的类是 `null`。章下面的章纲、节拍只在这一章是「打开的」那一章时列。 */
function chapterOf(work: Work, item: { kind: HistoryKind; id: string } | null): string | null {
  if (item === null) return null;
  if (item.kind === "chapter" || item.kind === "chapterOutline") return item.id;
  if (item.kind === "beat") return work.chapters.find((chapter) => chapter.beats.some((beat) => beat.id === item.id))?.id ?? null;
  return null;
}

/** 按 `parentId` 摊平成一串（深度优先、照 `position`）。 */
function flatten<T extends { id: string; parentId: string | null; position: number }>(all: readonly T[], root: string | null, depth: number): { node: T; depth: number }[] {
  return all
    .filter((one) => one.parentId === root)
    .sort((a, b) => a.position - b.position)
    .flatMap((node) => [{ node, depth }, ...flatten(all, node.id, depth + 1)]);
}

/**
 * 列表栏的那几组。`open` 是选中的那一样（它那一章下面列章纲、节拍）。`query` 不空时每组只留名字里有它的那几行（不论在哪一章，章纲、节拍也搜得到）。
 */
export function buildItemGroups(work: Work, open: { kind: HistoryKind; id: string } | null, query: string): ItemGroup[] {
  const needle = query.trim();
  const searching = needle !== "";
  const openChapter = chapterOf(work, open);
  const keep = (row: ItemRow) => !searching || row.name.includes(needle);

  const writing: ItemRow[] = [];
  for (const bucket of volumeBuckets(work)) {
    if (bucket.volume !== null) writing.push({ kind: "volume", id: bucket.volume.id, name: bucket.title, depth: 0, muted: true });
    for (const chapter of bucket.chapters) {
      const { number, name } = chapterHeading(work, chapter.id);
      writing.push({ kind: "chapter", id: chapter.id, name: name === "" ? "未命名" : name, depth: 0, mark: number });
      if (searching || chapter.id === openChapter) {
        writing.push({ kind: "chapterOutline", id: chapter.id, name: "章纲", depth: 1, child: true, meta: searching ? `第${number}章` : undefined });
        for (const beat of chapter.beats) {
          writing.push({ kind: "beat", id: beat.id, name: beat.title === "" ? "未命名节拍" : beat.title, depth: 1, child: true, meta: "节拍" });
        }
      }
    }
  }

  const plan: ItemRow[] = [];
  for (const line of [...work.lines].sort((a, b) => a.position - b.position)) {
    plan.push({ kind: "storyLine", id: line.id, name: line.title, depth: 0, muted: true });
    for (const { node, depth } of flatten(work.nodes.filter((one) => one.lineId === line.id), null, 0)) {
      plan.push({ kind: "planNode", id: node.id, name: node.title === "" ? "未命名节点" : node.title, depth });
    }
  }

  const timeline: ItemRow[] = flatten(work.timeNodes, null, 0).map(({ node, depth }) => ({
    kind: "timeNode" as const,
    id: node.id,
    name: node.title,
    depth,
    muted: node.kind === "folder",
  }));

  const cards: ItemRow[] = [
    ...work.concepts.map((concept) => ({ kind: "concept" as const, id: concept.id, name: concept.title, depth: 0 })),
    ...work.relations.map((relation) => ({ kind: "relation" as const, id: relation.id, name: relationLabel(work, relation), depth: 0, meta: "关系" })),
  ];

  const materials: ItemRow[] = [...work.materials]
    .sort((a, b) => a.position - b.position)
    .map((material) => ({ kind: "material" as const, id: material.id, name: material.title, depth: 0 }));

  const others: ItemRow[] = [
    { kind: "work", id: "work", name: work.title === "" ? "书名" : work.title, depth: 0, meta: "书名" },
    ...work.writingRules.map((rule) => ({ kind: "writingRule" as const, id: rule.id, name: rule.text.split("\n")[0] ?? "", depth: 0, meta: "写作守则" })),
    ...work.cardCategories.map((category) => ({
      kind: "cardCategory" as const,
      id: `${category.kind}:${category.name}`,
      name: category.name,
      depth: 0,
      meta: category.kind === "concept" ? "设定分类" : "关系分类",
    })),
    ...work.noteFolders.map((folder) => ({ kind: "noteFolder" as const, id: folder.id, name: folder.title, depth: 0, meta: "笔记文件夹" })),
    ...work.notes.map((note) => ({ kind: "note" as const, id: note.id, name: note.body.split("\n")[0]?.trim() || "空笔记", depth: 0, meta: "笔记" })),
  ];

  const pointCount = work.timeNodes.filter((node) => node.kind === "point").length;
  return [
    { key: "writing", title: "正文", count: `${work.chapters.length} 章`, rows: writing.filter(keep) },
    { key: "plan", title: "故事计划", count: `${work.nodes.length} 个节点`, rows: plan.filter(keep) },
    { key: "timeline", title: "时间轴", count: `${pointCount} 个时间点`, rows: timeline.filter(keep) },
    { key: "cards", title: "设定卡", count: `${work.concepts.length + work.relations.length}`, rows: cards.filter(keep) },
    { key: "materials", title: "参考资料", count: `${work.materials.length}`, rows: materials.filter(keep) },
    { key: "others", title: "其他", count: `${others.length}`, rows: others.filter(keep) },
  ];
}

/** 这一样在书里找得到吗（找不到 = 已经删掉了：从全书「删除」或者「此项历史」进来的）。 */
export function itemInWork(work: Work, item: { kind: HistoryKind; id: string }): boolean {
  return buildItemGroups(work, item, "").some((group) => group.rows.some((row) => row.kind === item.kind && row.id === item.id));
}

/**
 * 单项那一半的列表栏：搜索框 + 分组（能收起，`collapsed` 记着哪几组收着；选中的那一样所在的那一组总是摊开）。选中的那一样已经删掉了（树里找不到），
 * 最上面写一行说明。
 */
export function ItemTree({
  work,
  selected,
  onPick,
  query,
  onQuery,
  collapsed,
  onToggle,
}: {
  work: Work;
  selected: { kind: HistoryKind; id: string } | null;
  onPick: (item: { kind: HistoryKind; id: string }) => void;
  query: string;
  onQuery: (query: string) => void;
  collapsed: readonly string[];
  onToggle: (groupKey: string) => void;
}) {
  const groups = buildItemGroups(work, selected, query);
  const searching = query.trim() !== "";
  const gone = selected !== null && !itemInWork(work, selected);
  const selectedGroup = selected === null ? null : (groups.find((group) => group.rows.some((row) => row.kind === selected.kind && row.id === selected.id))?.key ?? null);
  return (
    <>
      <ListSearch aria-label="搜索章节、设定卡、节点" placeholder="搜索章节、设定卡、节点…" value={query} onChange={(event) => onQuery(event.target.value)} />
      {gone && (
        <p data-item-gone="" className="mx-4 mb-2 rounded-lg bg-(color:--c-fbf3e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-8b5716)">
          选中的这一项已经删掉了，下面列不出它；右边照样是它的历史。
        </p>
      )}
      <div role="tree" aria-label="单项" data-page-scroll="history:items" className="min-h-0 flex-1 overflow-y-auto pb-3">
        {groups.map((group) => {
          const shut = !searching && collapsed.includes(group.key) && group.key !== selectedGroup;
          if (searching && group.rows.length === 0) return null;
          return (
            <div key={group.key} role="group" aria-label={group.title} data-item-group={group.key}>
              <button
                type="button"
                aria-expanded={!shut}
                onClick={() => onToggle(group.key)}
                className="mb-1 mt-3 flex h-[22px] w-full items-center gap-1.5 pl-[10px] pr-3 text-left text-[11.5px] text-(color:--c-81766d)"
              >
                <span aria-hidden="true" className={`inline-block w-3 text-[10px] text-(color:--c-8d8277) transition-transform ${shut ? "" : "rotate-90"}`}>
                  ›
                </span>
                <b className="min-w-0 truncate font-semibold text-(color:--c-6b6058)">{group.title}</b>
                <span className="shrink-0 text-(color:--c-8d8277)">{group.count}</span>
              </button>
              {!shut && (
                <div className="flex flex-col gap-[2px]">
                  {group.rows.map((row) => {
                    const on = selected !== null && row.kind === selected.kind && row.id === selected.id;
                    return (
                      <button
                        key={`${row.kind}:${row.id}`}
                        type="button"
                        role="treeitem"
                        aria-selected={on}
                        data-history-item={`${row.kind}:${row.id}`}
                        title={row.name}
                        onClick={() => onPick({ kind: row.kind, id: row.id })}
                        style={{ paddingLeft: 8 + row.depth * 14 }}
                        className={`${row.muted === true ? MUTED_ROW : LIST_ROW} ${on ? LIST_ROW_ON : row.muted === true ? MUTED_ROW_OFF : LIST_ROW_OFF} text-left ${
                          row.child === true ? "ml-[24px] border-l-(color:--c-e1d8ce)" : ""
                        }`}
                      >
                        {row.mark !== undefined && <span className={LIST_ROW_MARK}>{row.mark}</span>}
                        {row.child === true && row.kind === "chapterOutline" && <Glyph name="file" className="shrink-0 text-[12px] text-(color:--c-8d8277)" />}
                        <span className={`${LIST_ROW_NAME} ${on ? "font-semibold" : ""}`}>{row.name}</span>
                        {row.meta !== undefined && <span className={LIST_ROW_META}>{row.meta}</span>}
                      </button>
                    );
                  })}
                  {group.rows.length === 0 && <ListNote>这里还没有东西。</ListNote>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * 卡片上「改了什么」那一行。版本那几张照「此项历史」原来那一套说法（`itemVersionLine`：此版本新增 / 此版本删除 / 最早的版本 / 无法与上一版本比较 / 此版本中没有 /
 * 此版本无法读取——作者 11-12 的统一叫法，存下来的一份叫「版本」，~~一份 / 存档~~），只有「此版本修改」换成说改了哪几格（正文那一格带字数，原型上那一行）。
 * ~~自己另写一套（先看「此版本中没有」、比不了上一版本的说「与上一版本相同」）~~：删掉它的那个版本成了「此版本中没有」、比不了的成了「相同」——
 * `itemTakeBack.ts` 那一段早记过前一个坑。
 * 「当前 · 未保存」那一张（`current`）：比的是最新那个版本，说「新增 / 删除 / 改了 …」，不说「此版本」。
 */
export function itemChangeLine(
  kind: HistoryKind,
  version: Pick<ItemVersion, "change" | "fields" | "plus" | "minus" | "presence" | "readable">,
  earliest: boolean,
  current = false,
): string {
  if (version.readable && version.change === "changed" && version.fields.length > 0) {
    const words = version.fields.map((field) => fieldWord(kind, field)).join("、");
    const counted = version.plus !== null && version.minus !== null && (version.plus !== 0 || version.minus !== 0);
    return `改了 ${words}${counted ? ` ${characterDelta(version.plus ?? 0, version.minus ?? 0)}` : ""}`;
  }
  if (current && version.change === "added") return "新增";
  if (current && version.change === "deleted") return "删除";
  return itemVersionLine(version, earliest);
}

/** 这一样在中间抬头上那一行小字和「只列……」那一句里怎么叫。 */
function nounOf(kind: HistoryKind): string {
  if (kind === "chapter") return "这一章";
  if (kind === "concept" || kind === "relation") return "这张卡";
  return "这一项";
}

/** 抬头右上那颗「打开这一章 ↗」的字；没有能去的那一页是 `null`。 */
export function openWordOf(kind: HistoryKind): string | null {
  if (kind === "chapter" || kind === "chapterOutline" || kind === "beat") return "打开这一章";
  if (kind === "concept" || kind === "relation") return "打开这张卡";
  if (kind === "planNode") return "打开这个节点";
  if (kind === "timeNode") return "打开这个时间点";
  if (kind === "material") return "打开这份资料";
  return null;
}

/**
 * 选中那一样的历史（中间那一块）。抬头：类别 + 名字（衬线大字）+ 右上「打开这一章 ↗ / 打开这张卡 ↗」；一句「只列这一章有变化的那几份 · 共 N 份」
 * （作者 11-14 定的只列有变化的，`changedItemVersions`）。时间线一份一格：时间、那一份的名字和来源小签、改了什么；最新那一份默认展开逐字对照，别的点开才看；
 * 每一格「只恢复当前项」和「在全书里看这一份 ›」。这一项现在和最近一份不一样时最上面多一格「当前 · 未保存」（展开、没有恢复按钮）。
 * 对照：每一份和它在整串里紧挨着的上一份比（`/history/compare/entry`，`EntryDetail`），不另算。
 */
export function ItemTimeline({
  kind,
  itemId,
  now,
  generation,
  expanded,
  onExpanded,
  restoreButton,
  onShowInBook,
  onOpen,
  kicker,
}: {
  kind: HistoryKind;
  itemId: string;
  /** 抬头上那一行小字（章是「第3章」，同截图 08）；不给就是类名（`KIND_WORD`）。 */
  kicker?: string;
  now: Date;
  generation: number;
  /** 点开了哪几格（版本 id；`current` 是「当前 · 未保存」那一格）；`null` = 作者还没动过，照缺省（最新那一份和「当前」展开）。 */
  expanded: readonly string[] | null;
  onExpanded: (next: readonly string[]) => void;
  /** 那一格的「只恢复当前项」（章还在书里时走原来「只拿回这一章」那一条，`HistoryPage` 递进来）。 */
  restoreButton: (version: ItemVersion) => ReactNode;
  onShowInBook: (versionId: string) => void;
  /** 「打开这一章 ↗」那一下；`null` = 这一类没有能去的那一页。 */
  onOpen: (() => void) | null;
}) {
  const [load, setLoad] = useState<Fetched<ItemHistory> | null>(null);
  useEffect(() => {
    let live = true;
    setLoad(null);
    void fetchItemHistory(kind, itemId).then((answered) => {
      if (live) setLoad(answered);
    });
    return () => {
      live = false;
    };
  }, [kind, itemId, generation]);

  const item = load !== null && load.ok ? load.value : null;
  const all = item?.versions ?? [];
  const shown = changedItemVersions(all);
  const earliestId = all.at(-1)?.versionId ?? null;
  const latestId = all[0]?.versionId ?? null;
  const currentDiffers =
    item !== null && latestId !== null && item.current.change !== null && item.current.change !== "unchanged";
  const openIds = expanded ?? [...(currentDiffers ? ["current"] : []), ...(shown[0] !== undefined ? [shown[0].versionId] : [])];
  const toggle = (id: string) => onExpanded(openIds.includes(id) ? openIds.filter((one) => one !== id) : [...openIds, id]);
  /** 整串里紧挨着它的上一份（更早的那一份）；最早那一份是 `null`。 */
  const before = (versionId: string): string | null => {
    const at = all.findIndex((version) => version.versionId === versionId);
    return at === -1 ? null : (all[at + 1]?.versionId ?? null);
  };
  const heading = (() => {
    if (item === null) return KIND_WORD[kind];
    if (kind === "chapter") return item.name;
    return item.current.name ?? item.name;
  })();
  const openWord = openWordOf(kind);

  return (
    <div data-item-timeline={`${kind}:${itemId}`} data-page-scroll={`history:item:${kind}:${itemId}`} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[760px] px-10 pb-12 pt-9">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p data-item-kind="" className="text-[12px] text-(color:--c-978c82)">
              {kicker ?? KIND_WORD[kind]}
              {item !== null && item.current.presence === "absent" && " · 已删除"}
            </p>
            <h1 className="mt-1 break-words font-serif text-[26px] font-semibold text-(color:--c-38332e)">{heading}</h1>
          </div>
          {onOpen !== null && openWord !== null && item !== null && item.current.presence === "present" && (
            <button type="button" data-item-open="" onClick={onOpen} className="mt-2 shrink-0 text-[12.5px] text-(color:--c-8b5716) hover:underline">
              {openWord} ↗
            </button>
          )}
        </div>
        {load === null && <p className="mt-4 text-[13px] text-(color:--c-978c82)">正在加载…</p>}
        {load !== null && !load.ok && <p className="mt-4 text-[13px] text-(color:--c-9a5a00)">{failedLine("读取历史失败：", reasonOf(load.failure))}</p>}
        {item !== null && (
          <>
            <p data-item-count="" className="mt-2 text-[13px] text-(color:--c-81766d)">
              只列{nounOf(kind)}有变化的版本 · 共 {shown.length} 个
            </p>
            {/*
              一个版本都不剩就说那一句。~~「当前」和最新版本不一样时不说~~：刚建、还没保存过版本的新卡正是这样（「当前 · 未保存 · 新增」那一张在），那一句
              照样是真的，两样都出（e2e history-filter-item「一张没进过任何版本的新卡」红过）。
            */}
            {shown.length === 0 && (
              <p data-item-history-empty="" className="mt-6 text-[13px] text-(color:--c-978c82)">
                {ITEM_HISTORY_EMPTY}
              </p>
            )}
            <ol className="relative mt-5 space-y-3 border-l border-(color:--c-e1d8ce) pl-5">
              {currentDiffers && latestId !== null && (
                <TimelineCard
                  key="current"
                  open={openIds.includes("current")}
                  onToggle={() => toggle("current")}
                  marker="current"
                  clock="现在"
                  title="当前"
                  chip="未保存"
                  line={itemChangeLine(kind, { ...item.current, readable: true }, false, true)}
                  diff={<EntryDetail from={latestId} to={CURRENT_BOOK} kind={kind} id={itemId} />}
                  actions={null}
                />
              )}
              {shown.map((version) => {
                const earliest = version.versionId === earliestId;
                const previous = before(version.versionId);
                return (
                  <TimelineCard
                    key={version.versionId}
                    open={openIds.includes(version.versionId)}
                    onToggle={() => toggle(version.versionId)}
                    marker={version.versionId}
                    clock={clockLabel(version.createdAt, now)}
                    title={versionTitle({ source: version.source as never, label: version.label })}
                    chip={SOURCE_TAG[version.source as keyof typeof SOURCE_TAG] ?? version.source}
                    line={itemChangeLine(kind, version, earliest)}
                    diff={
                      previous === null || !version.readable ? null : (
                        <EntryDetail from={previous} to={version.versionId} kind={kind} id={itemId} />
                      )
                    }
                    actions={
                      <>
                        {version.readable && version.presence === "present" && restoreButton(version)}
                        <button
                          type="button"
                          data-show-in-book={version.versionId}
                          onClick={() => onShowInBook(version.versionId)}
                          className="text-[12.5px] text-(color:--c-8b5716) hover:underline"
                        >
                          在全书里看这个版本 ›
                        </button>
                      </>
                    }
                  />
                );
              })}
            </ol>
          </>
        )}
      </div>
    </div>
  );
}

function TimelineCard({
  open,
  onToggle,
  marker,
  clock,
  title,
  chip,
  line,
  diff,
  actions,
}: {
  open: boolean;
  onToggle: () => void;
  marker: string;
  clock: string;
  title: string;
  chip: string;
  line: string;
  diff: ReactNode;
  actions: ReactNode;
}) {
  return (
    <li data-item-card={marker} className="relative">
      <span aria-hidden="true" className="absolute -left-[25px] top-[18px] h-[9px] w-[9px] rounded-full border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9)" />
      <div className="overflow-hidden rounded-xl border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9)">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-(color:--c-f5f1eb)/60"
        >
          <span className="w-[86px] shrink-0 text-[12px] tabular-nums text-(color:--c-978c82)">{clock}</span>
          <span className="min-w-0 text-[13.5px] font-semibold text-(color:--c-38332e)">{title}</span>
          <span className="rounded-md bg-(color:--c-f5f1eb) px-1.5 py-0.5 text-[11px] text-(color:--c-81766d)">{chip}</span>
          <span data-item-version-line="" className="min-w-0 text-[12.5px] text-(color:--c-81766d)">
            {line}
          </span>
        </button>
        {(open || actions !== null) && (
          <div className="border-t border-(color:--c-ece5db) px-4 py-3">
            {open && diff}
            {actions !== null && <div className="mt-2 flex flex-wrap items-center gap-3">{actions}</div>}
          </div>
        )}
      </div>
    </li>
  );
}

/** 卡片上那颗「只恢复当前项」（不是章、或者章已经删掉时走「只拿回这一样」那个框）。 */
export function ItemRestoreButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-item-take-back=""
      disabled={disabled}
      onClick={onClick}
      className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1 text-[12.5px] text-(color:--c-4d4540) transition hover:bg-(color:--c-f5f1eb) disabled:cursor-not-allowed disabled:opacity-60"
    >
      {TAKE_BACK_ITEM}
    </button>
  );
}
