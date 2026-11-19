import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { chapterOverview, OVERVIEW_EMPTY, type OverviewCard, type OverviewCardTag } from "../chapterOverview";
import { CHARACTER_COUNT_RULE } from "../manuscript";
import { chapterHeading, UNNAMED_CHAPTER } from "../model";
import { useSession } from "../session";
import { useDataColor } from "../theme/dataColor";
import { Glyph, Tag } from "../ui";
import { CategoryTag, RelationArrow } from "./cardCategoryUi";
import { openCardAt } from "./openCardAt";

/**
 * 本章总览（作者 11-14 批，单子 order-chapter-overview；数怎么来的写在 `chapterOverview.ts` 头上）：章节抬头「本章总览」点开，中间那一栏盖上这一页，
 * 「返回正文」或 Esc 回去。
 *
 * - **整页只读**：没有输入框、没有能改的格子。能按的只有「返回正文」和那几行「跳过去」——点一行故事线节点去故事计划选中它（`revealCard`，同章节抬头
 *   那一枚）；点一行设定卡去世界观那张卡、「此刻」停在这个时间点（`openCardAt`，同时间轴页那三组）。数字块、节拍色条、「本章提到的设定」那几枚都只是看的。
 * - 某一段一条都没有：一行灰字，不摆一排 0。没设时间点：时间点那一块说「本章还没设时间点」、「设定卡」那一段整段不出。不止一章用这个时间点：说「和另外
 *   N 章同一刻」——卡的变化挂在时间点上，不全是这一章写的。
 * - 这一页自己能拿焦点（`tabIndex={-1}`，不进 Tab 次序）：打开时焦点落在这一页上，点这一页的空白处焦点也还在这一页里，Esc 都接得到。
 */
export function ChapterOverview({ chapterId, text, onClose }: { chapterId: string; text: string; onClose: () => void }) {
  const session = useSession();
  const work = session.planWork;
  const overview = useMemo(() => chapterOverview(work, chapterId, text), [work, chapterId, text]);
  const pageRef = useRef<HTMLElement>(null);
  useEffect(() => {
    pageRef.current?.focus({ preventScroll: true });
  }, []);
  if (overview === null) return null;
  const chapter = work.chapters.find((one) => one.id === chapterId);
  const { number, name } = chapterHeading(work, chapterId);
  const volume = work.volumes.find((one) => one.id === chapter?.volumeId)?.title;
  // 线色、节拍色是数据色：深色主题下只调明暗（`theme/dataColor.ts`）。
  const shown = useDataColor("paper");
  const lineColor = (lineId: string) => shown(work.lines.find((line) => line.id === lineId)?.color ?? "#b3a89c");
  const time = overview.time;
  const cards = overview.cards;
  const conceptRows = cards?.filter((row) => row.change.kind === "concept").length ?? 0;
  const relationRows = cards?.filter((row) => row.change.kind === "relation").length ?? 0;
  const totalWords = Math.max(1, overview.words);
  return (
    <section
      ref={pageRef}
      tabIndex={-1}
      role="region"
      aria-label="本章总览"
      data-chapter-overview={chapterId}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      // ~~`z-10`~~ `z-30`：正文抬头那一整块 11-19 起叠在正文上、是 `z-30`（`VariantAWrite` 的 `data-header-zone`），这一页要盖得住它——同一档、排在它后面，后画的在上。
      className="absolute inset-0 z-30 overflow-y-auto bg-(color:--c-fffdf9) outline-none"
    >
      <div className="mx-auto max-w-[860px] px-10 pb-16 pt-6">
        <div className="flex items-center gap-2 text-[13px] text-(color:--c-a0958a)">
          {volume !== undefined && (
            <>
              <span>{volume}</span>
              <span aria-hidden>·</span>
            </>
          )}
          {number !== "" && <span>第{number}章</span>}
          <span aria-hidden>·</span>
          <span>只读</span>
        </div>
        <div className="mt-2 flex items-center gap-3">
          <h1 className="min-w-0 truncate font-serif text-[31px] font-semibold tracking-tight text-(color:--c-2b3432)">
            {name === "" ? UNNAMED_CHAPTER : name}
          </h1>
          <span className="shrink-0 text-[15px] text-(color:--c-9a5a00)">本章总览</span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto shrink-0 rounded-md border border-(color:--c-e4ddd5) bg-white px-2.5 py-1 text-[12.5px] text-(color:--c-6f6459) transition hover:border-(color:--c-c69745)"
          >
            返回正文
          </button>
        </div>

        <div data-overview-tiles="" className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] gap-2">
          <Tile
            big={
              <>
                <span title={CHARACTER_COUNT_RULE} className="tabular-nums">{overview.words}</span>
                <span className="ml-1 font-sans text-[13px] font-normal text-(color:--c-978c82)">字</span>
              </>
            }
            small={`${overview.beats.length} 个节拍`}
          />
          <Tile big={time === null ? "—" : time.title} small={time === null ? "本章还没设时间点" : time.others > 0 ? `时间点 · 和另外 ${time.others} 章同一刻` : "时间点"} />
          <Tile big={overview.nodes.length} small="对应的故事线节点" />
          <Tile big={cards === null ? "—" : conceptRows} small="设定卡在这一刻有变化" />
          <Tile big={cards === null ? "—" : relationRows} small="关系在这一刻有变化" />
        </div>

        <Section title="节拍">
          {overview.beats.length === 0 ? (
            <Quiet>{OVERVIEW_EMPTY.beats}</Quiet>
          ) : (
            <>
              <div aria-hidden="true" className="flex h-2.5 overflow-hidden rounded-full bg-(color:--c-eee6dd)">
                {overview.beats.map((beat) => (
                  <span key={beat.id} data-overview-beat-bar={beat.id} style={{ width: `${(100 * beat.words) / totalWords}%`, backgroundColor: shown(beat.color) }} />
                ))}
              </div>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-(color:--c-5f554c)">
                {overview.beats.map((beat) => (
                  <li key={beat.id} data-overview-beat={beat.id} className="flex items-center gap-1.5">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: shown(beat.color) }} />
                    <span>{beat.title}</span>
                    <span className="tabular-nums text-(color:--c-a0958a)">{beat.words} 字</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        <Section title="故事计划 · 这一章写的是">
          {overview.nodes.length === 0 ? (
            <Quiet>{OVERVIEW_EMPTY.nodes}</Quiet>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {overview.nodes.map(({ node, number: nodeNumber, how }) => (
                <li key={node.id}>
                  <JumpRow data={{ "data-overview-node": node.id }} onClick={() => session.revealCard({ kind: "planNode", id: node.id })}>
                    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: lineColor(node.lineId) }} />
                    <span className="shrink-0 text-(color:--c-978c82)">{nodeNumber}</span>
                    <span className="min-w-0 break-words font-medium">{node.title.trim() === "" ? "未命名节点" : node.title}</span>
                    <span className="shrink-0 text-[12px] text-(color:--c-a0958a)">{how}</span>
                  </JumpRow>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {cards !== null && time !== null && (
          <Section title={`设定卡 · 在「${time.title}」这一刻`}>
            {cards.length === 0 ? (
              <Quiet>{OVERVIEW_EMPTY.cards}</Quiet>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {cards.map((row) => (
                  <li key={`${row.change.kind}-${row.change.id}`}>
                    <JumpRow
                      data={{ "data-overview-card": `${row.change.kind}:${row.change.id}`, "data-overview-label": row.change.label, "data-overview-tag": row.tag }}
                      onClick={() => openCardAt(session, row.change, time.id)}
                    >
                      <CardRowName row={row} conceptTitle={(id) => work.concepts.find((card) => card.id === id)?.title ?? "已失效的概念"} />
                      <ChangeTag tag={row.tag} />
                    </JumpRow>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        <Section title="本章提到的设定">
          {overview.mentions.length === 0 ? (
            <Quiet>{OVERVIEW_EMPTY.mentions}</Quiet>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {overview.mentions.map((mention) => (
                <li
                  key={mention.id}
                  data-overview-mention={mention.id}
                  className="rounded-full bg-(color:--c-faf8f4) px-2.5 py-0.5 text-[12.5px] text-(color:--c-5f554c) ring-1 ring-(color:--c-eee6dd)"
                >
                  {mention.title} <span className="tabular-nums text-(color:--c-a0958a)">×{mention.count}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <p className="mt-8 text-[12px] text-(color:--c-a0958a)">这一页只读；点一行可以跳到那个节点或那张卡。提到几次按卡名和别名逐字数。</p>
      </div>
    </section>
  );
}

/** 一块数字：1440 宽时五块一行（中间那一栏约 650px），窄了自己折行；底下那行小字放不下就折成两行、两行匀开（`text-balance`，不支持的浏览器照常折），不截。 */
function Tile({ big, small }: { big: ReactNode; small: string }) {
  return (
    <div data-overview-tile="" className="min-w-0 rounded-xl bg-(color:--c-faf8f4) px-3 py-3 ring-1 ring-(color:--c-eee6dd)">
      <div className="truncate font-serif text-[22px] font-semibold leading-8 text-(color:--c-2b3432)">{big}</div>
      <div className="mt-0.5 text-balance text-[12px] text-(color:--c-978c82)">{small}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="mt-6">
      <h2 className="mb-2 text-[13px] font-medium text-(color:--c-4f4842)">{title}</h2>
      {children}
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-[13px] text-(color:--c-a0958a)">{children}</p>;
}

/** 一行「跳过去」：同时间轴页那三组每一行的样子（`CardGroup`），行尾一枚 ↗。 */
function JumpRow({ children, onClick, data }: { children: ReactNode; onClick: () => void; data: Record<string, string> }) {
  return (
    <button
      type="button"
      {...data}
      onClick={onClick}
      className="flex w-full min-w-0 items-center gap-2 rounded-lg bg-(color:--c-faf8f4) px-3 py-2 text-left text-[13px] text-(color:--c-5f554c) ring-1 ring-(color:--c-eee6dd) transition hover:ring-(color:--c-d7c4a8)"
    >
      {children}
      <Glyph name="arrow" className="ml-auto shrink-0 text-(color:--c-9a5a00)" />
    </button>
  );
}

function CardRowName({ row, conceptTitle }: { row: OverviewCard; conceptTitle: (id: string) => string }) {
  const relation = row.relation;
  if (relation === null) {
    return (
      <>
        <span className="min-w-0 break-words font-medium">{row.change.label}</span>
        {row.category !== "" && <CategoryTag kind="concept" name={row.category} />}
      </>
    );
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center font-medium">
      <span>{conceptTitle(relation.aId)}</span>
      <RelationArrow value={relation.value} directed={relation.directed} />
      <span>{conceptTitle(relation.bId)}</span>
    </span>
  );
}

/** 那一枚的颜色：登场 / 新关系琥珀（同新添）、退场 / 结束灰、改了的绿（同 `Tag` 那几档，不新添颜色）。 */
const TAG_TONE: Record<OverviewCardTag, "accent" | "paper" | "green"> = {
  更新版本: "green",
  字段更新: "green",
  关系更新: "green",
  本章登场: "accent",
  新关系: "accent",
  本章退场: "paper",
  关系结束: "paper",
};

function ChangeTag({ tag }: { tag: OverviewCardTag }) {
  return (
    <Tag tone={TAG_TONE[tag]} className="shrink-0 !py-0.5 !text-[11.5px]">
      {tag}
    </Tag>
  );
}
