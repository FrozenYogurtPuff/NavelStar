import { useMemo, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  CASCADE_RELATIONS,
  CASCADE_WAS,
  type ChangeDetail,
  type ConceptRemoveFace,
  type ExistenceEnd,
  type Fields,
  MENTIONS_LEFT,
  type MissingDetail,
  REMOVED,
  STRUCTURE_ROWS,
  type StructureDetail,
  type StructureLine,
  type StructureUnit,
  structureWindow,
  TIME_REMOVE_LABEL,
  type TimeRemoveFace,
} from "../changeList";
import { DIFF_SIDE, cardLayout, diffParagraphs, diffText, foldPeekLead, foldUnchanged, markClass, peekParts } from "../diff";
import { markNewlines } from "../diffMarks";
import { TextChange, type TextPreview } from "./changeText";
import { FoldText } from "./CollabRound";
import { useShownDiffView } from "../variants/DiffViewPicker";
import { looksLikeMarkdown } from "../markdownDetect";
import { MarkdownBlockDiff } from "../markdownDiff";

/**
 * 卡上摊开那一块里，哪几格两边都认得出是 Markdown 时按块比（MDFIELDS，作者 11-22「提议卡的 diff 也按 Markdown 的样子显示」；单子
 * order-markdown-fields 口径 4）：参考资料改正文、笔记改正文那一格（`body`），设定卡改描述那一段（文本那一族，`TEXT_FACE`）。别的类、
 * 别的格照旧。收着那两行（`CardPeek`）照旧：两行里画不下一张表。
 */
export type MarkdownFaces = ReadonlySet<string>;
/** 文本那一族（`FacesView` 的 `text`）那一整段的键。 */
export const TEXT_FACE = "text";
const NO_MARKDOWN: MarkdownFaces = new Set();
const MARKDOWN_FACES: ReadonlyMap<string, MarkdownFaces> = new Map([
  ["material.edit", new Set(["body"])],
  ["note.edit", new Set(["body"])],
  ["card.description", new Set([TEXT_FACE])],
]);

export function markdownFacesOf(kind: string): MarkdownFaces {
  return MARKDOWN_FACES.get(kind) ?? NO_MARKDOWN;
}

/** 这一对两边都认得出是 Markdown（才按块比）。 */
function bothMarkdown(before: string | null | undefined, after: string | null): before is string {
  return typeof before === "string" && after !== null && looksLikeMarkdown(before) && looksLikeMarkdown(after);
}

/**
 * 一张提议卡上「前→后」那一块的画法：正文那一族的逐字 / 对照（`TextChange`）、结构族的逐字段（`FieldRows`）、
 * 拆 / 合那几类的前后两栏（`StructureRows`）。
 *
 * 从 `ChangeListPanel.tsx` 搬出来成一个模块，为的是**待处理和已处理两种卡走的是同一个画法、而且看得出来**（作者
 * 2026-09-23：「已采纳或放弃的卡片在侧边栏现在过于简略，应该也有正常的内容显示」）：两支都调 `CardFaces`，测试拿
 * 模块探针问两支各调没调它——同一个文件里的函数，模块探针拦不到。
 *
 * `faint`：已处理那张卡**压暗着**（没悬停、焦点没落进来）。字降到灰，红绿走 `markClass` 的淡那一档——和 live 胶囊
 * 「已应用」淡画是同一组色值（`diff.ts`），不另起一套。
 */

/**
 * 卡片里的按钮点下去，**不要连带把整条卡片也点了**。
 *
 * 整条卡片现在是「在正文上看这一条」的点击区。按钮压在这块区域上，不拦住冒泡就是
 * 一下点出两件事：作者点「放弃」，这一条同时被放弃**和**加载到正文上——而它下一秒
 * 就从清单上消失了。
 *
 * 逐个按钮拦，不在外面套一个容器一起拦：按钮之间的空隙、按钮那一行的空白处，
 * 点下去仍然该是「看这一条」。套容器会把那些空隙一起变成死区。
 */
export function stopRow(run: () => void) {
  return (event: ReactMouseEvent) => {
    event.stopPropagation();
    run();
  };
}

/** 值那一头是「没有」：顶层、排在最前、不设限——三种都不是空字符串，得说出来。 */
export const NO_VALUE = "（无）";

/**
 * 一格字段值画成什么。**「颜色」那一格**（节拍新增、故事线新增的 `color`）值是 `#rrggbb` 时，字前面摆一个那种颜色的点（提议卡
 * fe-newkinds：「故事线新增：名字（和颜色）」）——光摆一串十六进制，作者看不出是什么颜色。别的格原样。
 */
function fieldValue(key: string, value: string | null): ReactNode {
  if (key !== "color" || value === null || !/^#[0-9a-fA-F]{6}$/.test(value)) return value ?? NO_VALUE;
  return (
    <>
      <span
        aria-hidden="true"
        data-color-swatch=""
        className="mr-1 inline-block h-2 w-2 rounded-full align-middle"
        style={{ backgroundColor: value }}
      />
      {value}
    </>
  );
}

/**
 * 这一行是**新添**的吗——也就是「原来这一头根本没有值」。
 *
 * 两种都算：整条记录是新建的（`before` 为 `null`，目标找不到那一档除外，见 `FieldRows`
 * 抬头），和这一个字段原来是空的（`before[key]?.value` 是 `null` 或那一行压根不在）。
 * 新添那一行摆「（无）→」是在说一件没发生过的事。
 */
function isAdded(before: Fields | null, key: string): boolean {
  if (before === null) return false;
  /*
    **只认「这一行根本不在」**，不认「它的值是 `null`」。

    整条记录是新建的时候 `facesOf` 一行「前」都不摆（那一处写着为什么）；而一次移动里
    `after_id` 从 `null`（排在最前）变成某一条是**真的改动**，「（无）→ 名册被点」得
    留着。按值是不是 `null` 判，这两件事就混成一件了——2026-09-20 头一版就是这么写的，
    「挪一条时刻」那条用例当场红。
  */
  return before[key] === undefined;
}

/**
 * 结构族的「前→后」：**逐字段一行**。
 *
 * 不走 `Marks`。把「把甲挪到乙后面」渲染成一句话再逐字着色，屏幕上它和「把甲改名成
 * 乙」几乎一样（设计文档 §8.1）——两件毫不相干的事看起来是同一件，那是最坏的一条路。
 *
 * `before` 为 `null` 是「目标已经找不到」那一档：那条记录不在了，「它现在是什么样」
 * 没有答案，只摆这一条**本来想改成什么样**，不编一份空的现值出来凑对称。
 */
export function FieldRows({
  before,
  after,
  faint = false,
  markdown = NO_MARKDOWN,
}: {
  before: Fields | null;
  after: Fields;
  /** 已处理那张卡压暗着：值降到灰、新添那一格走淡绿（`markClass` 的 `faint`）。 */
  faint?: boolean;
  /** 哪几格两边都是 Markdown 时按块比（`MarkdownFaces`）。 */
  markdown?: MarkdownFaces;
}) {
  return (
    <dl className="space-y-1">
      {Object.entries(after).map(([key, field]) => (
        <div key={key} className="flex flex-wrap items-baseline gap-x-2 text-[14px] leading-7">
          <dt className="text-[12px] text-(color:--c-8b8177)">{field.label}</dt>
          <dd className={`whitespace-pre-wrap break-words font-serif ${faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)"}`}>
            {/*
              **新添的那一行只摆新值，不摆「（无）→」**（作者 2026-09-20：「新增的内容
              不需要~(无)~，看着很丑。所有修改应该都可以写成 diff 形式，会更好看一点。」）。

              这一族在屏幕上有三类，各长各的样子：

              - **新添**：这一头本来就没有值（`before[key]` 不在，或者它的值是 `null`）。
                只画新值，按 diff 里「加进来的那一侧」上绿底。摆一个划着删除线的「（无）」
                是在说「原来有个叫（无）的值，被改掉了」——那不是发生过的事。
              - **改动**：两头都有值。照旧「旧值 → 新值」，旧的划线。
              - **删除**：`removed` 那一行，由 `facesOf` 造成「叫什么 → 删除」，走的是
                「改动」这一支——它确实两头都有值。

              `NO_VALUE`（「（无）」）留着给**改动**那一支里真的从「没有」变成「有」的那
              一头用：顶层、排在最前、不设限三种都不是空串，那时候说不出来就更糟。
            */}
            {isAdded(before, key) ? (
              /*
                长字段折成五行，给一颗「展开」（作者 2026-09-20：「还有卡片中内容较长的
                field 可以只显示五行」）。**出口是必须的**：看不到 AI 到底要写什么就得
                点采纳，那不是让作者做决定，是让他赌。

                复用「想了想」那一块的 `FoldText`，不另写一份：同一个行数、同一个出口，
                还有它踩过的那个坑（藏着的时候量到的高是 0，会把截断撤掉）。
                「五行」是按**渲染后的行数**算的（量 `scrollHeight / lineHeight`），
                不是按字数——一段 200 字的正文和 200 字的标题占的行数不是一回事。
              */
              <FoldText measureKey={field.value ?? ""} className="leading-7">
                <span className={`rounded px-1 ${markClass("added", faint)}`}>
                  {fieldValue(key, field.value)}
                </span>
              </FoldText>
            ) : markdown.has(key) && before !== null && bothMarkdown(before[key]?.value, field.value) ? (
              // 两边都是 Markdown：按块比（整段划掉再整段新值，一张表改一格读不出改了哪一格）。同样折成五行、给「展开」。
              <FoldText measureKey={field.value ?? ""} className="leading-7">
                <MarkdownBlockDiff before={before[key]?.value ?? ""} after={field.value ?? ""} faint={faint} />
              </FoldText>
            ) : (
              <>
                {/*
                  「旧值 → 新值」：旧值是旧版那一侧、箭头只在对照里说得通、新值是新版那一侧（`DIFF_SIDE`）——显示新版只剩新值，显示旧版只剩
                  旧值（删除线去掉）。
                */}
                {before !== null && (
                  <>
                    <span className={`${DIFF_SIDE.before} text-(color:--c-a79b8d) line-through`}>
                      {fieldValue(key, before[key]?.value ?? null)}
                    </span>
                    <span className={`${DIFF_SIDE.pair} mx-1.5 text-(color:--c-a79b8d)`}>→</span>
                  </>
                )}
                <FoldText measureKey={field.value ?? ""} className={`${before !== null ? DIFF_SIDE.after : ""} leading-7`}>
                  {fieldValue(key, field.value)}
                </FoldText>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 收着时栏底那一截的渐隐（同 `changeText.tsx` 长改动那一格）。 */
const STRUCTURE_FADE = "linear-gradient(to bottom, black 70%, transparent)";

/**
 * 拆 / 合那几类卡上的一栏（`design-proposal-cards.md` §4）：标题（「现在」「改完之后」）+ 一列章 / 节拍，变了的那几行
 * 底色轻标。收着的时候只露 `structureWindow` 给的那一窗——**以变了的那几行为中心**（CONTROL 2026-09-17 改了设计稿
 * 字面的「露前 8 行」），窗外前后各一行「前面还有 N 章 / 后面还有 N 章」；后面还有的时候窗底渐隐。裁切一律
 * `overflow: clip`（D37）。
 */
function StructureColumn({
  label,
  lines,
  unit,
  full,
  faint,
}: {
  label: string;
  lines: readonly StructureLine[];
  unit: StructureUnit;
  full: boolean;
  faint: boolean;
}) {
  const { start, end } = full ? { start: 0, end: lines.length } : structureWindow(lines);
  const hiddenAfter = lines.length - end;
  return (
    <section aria-label={label} className="min-w-0">
      <h4 className="text-[12px] text-(color:--c-8b8177)">{label}</h4>
      {start > 0 && (
        <p className="text-[12px] leading-6 text-(color:--c-a79b8d)">
          前面还有 {start} {unit}
        </p>
      )}
      <ol
        className="mt-0.5 space-y-0.5"
        style={
          hiddenAfter > 0 ? { overflow: "clip", WebkitMaskImage: STRUCTURE_FADE, maskImage: STRUCTURE_FADE } : undefined
        }
      >
        {lines.slice(start, end).map((line) => (
          <li
            key={line.id}
            data-changed={line.changed ? "true" : undefined}
            className={`flex min-w-0 flex-wrap items-baseline gap-x-1.5 rounded px-1.5 text-[14px] leading-7 ${
              line.changed
                ? faint
                  ? "bg-(color:--c-f3ecdf)/40 text-(color:--c-9a938c)"
                  : "bg-(color:--c-f3ecdf) text-(color:--c-4a4038)"
                : faint
                  ? "text-(color:--c-9a938c)"
                  : "text-(color:--c-5a5149)"
            }`}
          >
            <span className="min-w-0 font-serif">{line.name}</span>
            {line.note !== "" && <span className="text-[12px] text-(color:--c-8b8177)">· {line.note}</span>}
            {/* 合并那两类「现在」那一栏里被并掉的那几行：「改完之后」里没有它们了，说一句去了哪儿（§4）。 */}
            {line.mergedInto !== undefined && (
              <span className="basis-full text-[12px] leading-5 text-(color:--c-8b8177)">并进{line.mergedInto}</span>
            )}
          </li>
        ))}
      </ol>
      {hiddenAfter > 0 && (
        <p className="text-[12px] leading-6 text-(color:--c-a79b8d)">
          后面还有 {hiddenAfter} {unit}
        </p>
      )}
    </section>
  );
}

/**
 * 拆 / 合那几类的「前→后」：**一张卡摆完整前后结构**。上下两栏；`before` 为 `null` 是「目标已经找不到」那一档，只摆
 * 「改完之后」（同 `FieldRows` 的理由）。引用不逐条摆，受影响时一行小字。
 */
export function StructureRows({
  before,
  after,
  unit,
  refsMoved,
  notes = [],
  faint = false,
}: {
  before: readonly StructureLine[] | null;
  after: readonly StructureLine[];
  unit: StructureUnit;
  refsMoved: number;
  /** 两栏下面补的那几句（合章：章纲怎么接、会去掉哪个时间点，`StructureDetail.notes`）。 */
  notes?: readonly string[];
  faint?: boolean;
}) {
  const [full, setFull] = useState(false);
  // 哪一栏收得住就不给「展开全文」：两栏都不到一窗，收着和摊开是同一张卡。
  const clipped = Math.max(before?.length ?? 0, after.length) > STRUCTURE_ROWS;
  return (
    <div className="space-y-2">
      {before !== null && (
        <StructureColumn label="现在" lines={before} unit={unit} full={full} faint={faint} />
      )}
      <StructureColumn label="改完之后" lines={after} unit={unit} full={full} faint={faint} />
      {refsMoved > 0 && (
        <p className="text-[12px] leading-5 text-(color:--c-81766d)">有 {refsMoved} 处对应正文跟着挪</p>
      )}
      {notes.map((note) => (
        <p key={note} data-structure-note="true" className="text-[12px] leading-5 text-(color:--c-81766d)">
          {note}
        </p>
      ))}
      {clipped && (
        <button
          type="button"
          aria-expanded={full}
          onClick={stopRow(() => setFull(!full))}
          className="text-[12px] text-(color:--c-a0958a) underline underline-offset-2 hover:text-(color:--c-75695f)"
        >
          {full ? "收回" : "展开全文"}
        </button>
      )}
    </div>
  );
}

/**
 * 一处改动的「前→后」，两族各按自己的样子摆。
 *
 * 判别式是 `of`，和判定层、折叠层用的是同一个——面板不靠 `item.kind` 猜这是哪一族。
 */
export type FacesView =
  | { of: "text"; before: string; after: string }
  | { of: "structural"; before: Fields; after: Fields }
  | StructureDetail
  /** 改设定卡的在场区间（`card.existence`，作者 10-15）：自己那一支（`ExistenceRows`），数据由 `changeList.ts` 的 `existenceEnds` 拼。 */
  | { of: "existence"; ends: readonly ExistenceEnd[] }
  /** 删概念卡（`card.remove`，E 单）：自己那一支（`ConceptRemoveRows`），数据由 `changeList.ts` 的 `conceptRemoveFace` 拼。 */
  | { of: "conceptRemove"; face: ConceptRemoveFace }
  /** 删时间点 / 连内容删文件夹（`time.point.remove`，EXP-BATCH4 P1）：自己那一支（`TimeRemoveRows`），数据由 `changeList.ts` 的 `timeRemoveFace` 拼。 */
  | { of: "timeRemove"; face: TimeRemoveFace };

export function Faces({
  view,
  layoutKey,
  preview = null,
  faint = false,
  markdown = NO_MARKDOWN,
}: {
  view: FacesView;
  /** 手动切过「逐字 / 对照」记在哪个键上（D7）。 */
  layoutKey: string;
  /** 「在正文里看」那条路；够不到正文的传 `null`（D5）。 */
  preview?: TextPreview | null;
  /** 已处理那张卡压暗着（`CardFaces`）。 */
  faint?: boolean;
  /** 哪几格两边都是 Markdown 时按块比（`MarkdownFaces`）。 */
  markdown?: MarkdownFaces;
}) {
  if (view.of === "text" && markdown.has(TEXT_FACE) && bothMarkdown(view.before, view.after)) {
    return (
      <div data-md-card-diff="" className={`font-serif text-[15px] leading-7 ${faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)"}`}>
        <FoldText measureKey={view.after} className="leading-7">
          <MarkdownBlockDiff before={view.before} after={view.after} faint={faint} />
        </FoldText>
      </div>
    );
  }
  if (view.of === "text") {
    return (
      <TextChange before={view.before} after={view.after} layoutKey={layoutKey} preview={preview} faint={faint} />
    );
  }
  if (view.of === "structure") {
    return (
      <StructureRows
        before={view.before}
        after={view.after}
        unit={view.unit}
        refsMoved={view.refsMoved}
        notes={view.notes}
        faint={faint}
      />
    );
  }
  if (view.of === "existence") return <ExistenceRows ends={view.ends} faint={faint} />;
  if (view.of === "conceptRemove") return <ConceptRemoveRows face={view.face} faint={faint} />;
  if (view.of === "timeRemove") return <TimeRemoveRows face={view.face} faint={faint} />;
  return <FieldRows before={view.before} after={view.after} faint={faint} markdown={markdown} />;
}

/** `ready` / `drifted` 带的那份 detail 摆出来的样子。 */
export function facesFromDetail(detail: ChangeDetail): FacesView {
  return detail.of === "text"
    ? { of: "text", before: detail.current, after: detail.proposed }
    : detail;
}


/**
 * 一张卡「前→后」那一块摆什么。**待处理和已处理两支都走这一个**（见文件头）。
 *
 * - `faces`：两头都有——判定给的 `ready` / `drifted`、合并那一行展开里的那一步、已采纳那张卡记下的前后两版。
 * - `missing`：只摆「改完之后」那一侧——目标找不到了、或者已采纳却没有可画的「前」（`changeList.ts` 的
 *   `settledShow` 第 3 条）。
 */
export type CardView =
  | { of: "faces"; faces: FacesView; preview?: TextPreview | null }
  | { of: "missing"; detail: MissingDetail };

export function CardFaces({
  view,
  layoutKey,
  faint = false,
  markdown = NO_MARKDOWN,
}: {
  view: CardView;
  layoutKey: string;
  faint?: boolean;
  /** 哪几格两边都是 Markdown 时按块比（`markdownFacesOf(item.kind)`）。 */
  markdown?: MarkdownFaces;
}) {
  if (view.of === "faces") {
    return <Faces view={view.faces} layoutKey={layoutKey} preview={view.preview ?? null} faint={faint} markdown={markdown} />;
  }
  const detail = view.detail;
  if (detail.of === "text") {
    return (
      <p className={`whitespace-pre-wrap break-words font-serif text-[15px] leading-7 ${faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)"}`}>
        {detail.proposed}
      </p>
    );
  }
  if (detail.of === "structure") {
    return (
      <StructureRows
        before={null}
        after={detail.after}
        unit={detail.unit}
        refsMoved={detail.refsMoved}
        faint={faint}
      />
    );
  }
  return <FieldRows before={null} after={detail.after} faint={faint} />;
}

/**
 * 卡上「修改的那个字段」**收着时**的样子：只两行（`line-clamp-2`），右下那颗「展开」才摊开成 `CardFaces`（作者 2026-09-23：「侧边
 * 卡片的预览面积进一步缩小，现在只显示理由……、状态badge、修改字段（显示前两行）（如果正文就是正文前两行）」）。
 *
 * - 正文类：逐字着色的那一段，淡红淡绿照留；长长一截没改的折成「…」（`foldUnchanged`），不然改动落在第三行以后，两行里看不见改了什么。
 *   按段、按句排（作者 10-07，同摊开时缺省那一档）：改得碎的那几句只摆改后、新添的字标淡绿（`peekParts`），别的照旧逐字。
 *   **整个都碎的**（摊开时缺省就是上下对照的那种，`cardLayout`）只摆改完之后那一段、新添的字标淡绿：整段重写逐字交错起来，两行里是
 *   新旧两段字搅在一起，一句都读不出来（e2e 真浏览器里看到的：「巡夜司夜官。三年闸前曾在北衙抄档，对外从不的第一条提起议。」）。
 * - 结构类：「字段：新值」一格一格接着写；改动那几格旧值划掉在前。
 * - 拆 / 合：改完之后那几章 / 几个节拍的名字。
 *
 * 只管显示：摊开之后看全文、切「逐字 / 对照」都在 `CardFaces` 里。
 */
export function CardPeek({ view, faint = false }: { view: CardView; faint?: boolean }) {
  // 显示旧版（diff 三种看法）：改得碎的那几句留原句（`peekParts` 的 `side`）。
  const side = useShownDiffView() === "old" ? "before" : "after";
  /*
    正文类那一截的逐字 diff 记住（同两份字、同一档、同深浅）：协作栏跟着作者每打一个字重画，~~每张卡每次重算一遍逐字 diff~~（EXP-BATCH2 单 5 · M4，
    exp W8）。`view` 每次是新的一份，按它记等于没记；正文类那一支只读两份字，按它们记。别的几类只摆几格字，照算。
  */
  const text = view.of !== "missing" && view.faces.of === "text" ? view.faces : null;
  const textPeek = useMemo(
    () => (text === null ? null : peekOf(view, faint, side)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 正文类那一支只读这两份字
    [text?.before, text?.after, faint, side],
  );
  return (
    <p
      data-card-peek=""
      className={`line-clamp-2 whitespace-pre-wrap break-words font-serif text-[14px] leading-6 ${faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)"}`}
    >
      {text === null ? peekOf(view, faint, side) : textPeek}
    </p>
  );
}

function peekOf(view: CardView, faint: boolean, side: "after" | "before") {
  if (view.of === "missing") {
    const detail = view.detail;
    if (detail.of === "text") return detail.proposed;
    if (detail.of === "structure") return structurePeek(detail.after, []);
    return fieldsPeek(null, detail.after, faint);
  }
  const faces = view.faces;
  // 两头一字不差：照摆原文，作者看到的是「这一条什么也没说」，不是「这一条没有实际改动」。
  if (faces.of === "text" && faces.before === faces.after) return "没有实际改动";
  if (faces.of === "text") {
    const paragraphs = diffParagraphs(diffText(faces.before, faces.after));
    // 改得碎的那几句已经只剩改后（`peekParts`；显示旧版时是只剩原句）；剩下逐字的那几处照旧淡红淡绿。
    const parts = peekParts(paragraphs, side);
    if (cardLayout(paragraphs) === "stacked") {
      // 窗口同样对准第一处改动（fe-peek）：开头那一截没改的收成「…」，从改动所在那一句起；中间几截照摆。
      return foldPeekLead(parts).map((part, index) =>
        part.kind === "folded" ? (
          <span key={index} className="text-(color:--c-b3a99e)">
            …
          </span>
        ) : (
          // 显示旧版时这一串是原句那一侧（没动的 + 删掉的），删掉的那几个字照样着色；别的时候只有没动的 + 加上的。
          <span key={index} className={part.kind === "same" ? undefined : markClass(part.kind, faint)}>
            {markNewlines(part.text, part.kind)}
          </span>
        ),
      );
    }
    // 开头那一截按两行的口子折（`foldPeekLead`），后面几截照摊开时的口子（`foldUnchanged`）。
    const [lead, ...rest] = foldPeekLead(parts);
    const kept = rest[0];
    const pieces =
      lead?.kind !== "folded"
        ? foldUnchanged(parts)
        : [lead, ...(kept !== undefined && kept.kind === "same" ? [kept] : []), ...foldUnchanged(parts.slice(1))];
    return pieces.map((part, index) =>
      part.kind === "folded" ? (
        <span key={index} className="text-(color:--c-b3a99e)">
          …
        </span>
      ) : part.kind === "same" ? (
        <span key={index}>{part.text}</span>
      ) : (
        <span key={index} className={markClass(part.kind, faint)}>
          {markNewlines(part.text, part.kind)}
        </span>
      ),
    );
  }
  if (faces.of === "structure") return structurePeek(faces.after, faces.notes ?? []);
  if (faces.of === "existence") return existencePeek(faces.ends, faint);
  if (faces.of === "conceptRemove") return conceptRemovePeek(faces.face, faint);
  if (faces.of === "timeRemove") return timeRemovePeek(faces.face, faint);
  return fieldsPeek(faces.before, faces.after, faint);
}

/**
 * 删概念卡那张卡（E 单，作者 10-15「建议做的全做」；CONTROL 定：卡上写明连带删几张关系卡、各是哪几张，正文里还有几处出场）：
 *
 * - 「概念卡」那一行：删的是哪一张——名字（分类）划掉 → 删除（同 `FieldRows` 改动那一支的样子）；
 * - **连带删掉 K 张关系卡**，下面逐张「甲 — 乙：值」（`data-cascade-relations`）：外键会连带删掉它两端的关系卡，那不是另一条提议，是这一条的后果，
 *   作者点「应用」之前得看得见；
 * - **正文里还有 M 处出场**（`data-mentions`）：删卡不改正文，正文里提到它的那几处原样留着。
 *
 * K、M 为 0 时那一行不写。名字一律是查得到的那个（卡删了以后照提议那一刻记下的），**不印任何 id**（作者 10-15）。数据见 `conceptRemoveFace`。
 */
function ConceptRemoveRows({ face, faint }: { face: ConceptRemoveFace; faint: boolean }) {
  const ink = faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)";
  return (
    <div data-concept-remove-face="" className="space-y-1.5">
      <dl className="flex flex-wrap items-baseline gap-x-2 text-[14px] leading-7">
        <dt className="text-[12px] text-(color:--c-8b8177)">概念卡</dt>
        <dd className={`break-words font-serif ${ink}`}>
          {/* 同「旧值 → 新值」那一种（`FieldRows`）：名字是旧版那一侧，「删除」是新版那一侧。 */}
          <span className={`${DIFF_SIDE.before} text-(color:--c-a79b8d) line-through`}>{face.shown}</span>
          <span className={`${DIFF_SIDE.pair} mx-1.5 text-(color:--c-a79b8d)`}>→</span>
          <span className={DIFF_SIDE.after}>{REMOVED}</span>
        </dd>
      </dl>
      {/* 连带删掉的那几张关系卡整块是旧版那一侧（逐张红底）：显示新版时连同那一行说明一起不画。 */}
      {face.relations.length > 0 && (
        <div data-cascade-relations="" className={`${DIFF_SIDE.before} text-[13px] leading-6 ${ink}`}>
          <p>
            {CASCADE_RELATIONS(face.relations.length)}
            {/* 名单照现在的书算、和提议那一刻不是同一组（EXP-BATCH4 P6）：提议时是几张。 */}
            {face.proposedRelations !== undefined && <span data-cascade-was="">{CASCADE_WAS(face.proposedRelations)}</span>}：
          </p>
          <ul className="mt-0.5 space-y-0.5 font-serif">
            {face.relations.map((relation) => (
              <li key={relation.id} className={`w-fit rounded px-1 ${markClass("removed", faint)}`}>
                {relation.line}
              </li>
            ))}
          </ul>
        </div>
      )}
      {face.mentions > 0 && (
        <p data-mentions="" className={`text-[13px] leading-6 ${ink}`}>
          {MENTIONS_LEFT(face.mentions)}
        </p>
      )}
    </div>
  );
}

/**
 * 收着时那两行：「概念卡：~~沈砚（人物）~~ 删除 · 连带删掉 2 张关系卡：沈砚 — 程录事：怀疑；巡夜司 — 沈砚 · 正文里还有 3 处出场（删卡不改正文）」，
 * 同 `fieldsPeek` 的样子。**收着也说哪几张**、也挂那两个钩子（`data-cascade-relations` / `data-mentions`）：卡多半收着，作者点「应用」之前看见的就是
 * 这两行——连带删掉哪几张关系卡是这一条的后果，不展开就看不见等于没说（同 CONTROL「卡上写明连带删几张、各是哪几张」）。两行放不下的在 `line-clamp`
 * 里截掉，展开看全（`ConceptRemoveRows`）。
 */
function conceptRemovePeek(face: ConceptRemoveFace, faint: boolean) {
  return (
    <>
      <span className="text-[12px] text-(color:--c-8b8177)">概念卡：</span>
      <span className={markClass("removed", faint)}>{face.shown}</span>
      <span className={DIFF_SIDE.after}> {REMOVED}</span>
      {face.relations.length > 0 && (
        // 同 `ConceptRemoveRows`：连带删掉的那几张整块是旧版那一侧，前面那个「·」跟着它走。
        <span className={DIFF_SIDE.before}>
          <span className="text-(color:--c-b3a99e)"> · </span>
          <span data-cascade-relations="">
            {CASCADE_RELATIONS(face.relations.length)}
            {face.proposedRelations !== undefined && <span data-cascade-was="">{CASCADE_WAS(face.proposedRelations)}</span>}：
            {face.relations.map((relation) => relation.line).join("；")}
          </span>
        </span>
      )}
      {face.mentions > 0 && (
        <>
          <span className="text-(color:--c-b3a99e)"> · </span>
          <span data-mentions="">{MENTIONS_LEFT(face.mentions)}</span>
        </>
      )}
    </>
  );
}

/**
 * 删时间点 / 连内容删文件夹那张卡（EXP-BATCH4 单 18 · P1，作者 11-03「按建议派」：AI 提删和作者自己删一样，卡上列全）：
 *
 * - 「时间点」/「文件夹」那一行：名字划掉 → 删除（同删概念卡那一行）；
 * - 文件夹：里面一起删掉的那几个时间点逐个点名（`data-time-members`），整块是旧版那一侧；
 * - 会受影响的那几样，一样一句（`data-time-effect`，键是哪一样），话同作者自己删时那个确认框（`timeDelete.ts`），0 的不写。
 *
 * 不印任何 id。数据见 `timeRemoveFace`。
 */
function TimeRemoveRows({ face, faint }: { face: TimeRemoveFace; faint: boolean }) {
  const ink = faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)";
  return (
    <div data-time-remove-face={face.kind} className="space-y-1.5">
      <dl className="flex flex-wrap items-baseline gap-x-2 text-[14px] leading-7">
        <dt className="text-[12px] text-(color:--c-8b8177)">{TIME_REMOVE_LABEL[face.kind]}</dt>
        <dd className={`break-words font-serif ${ink}`}>
          <span className={`${DIFF_SIDE.before} text-(color:--c-a79b8d) line-through`}>{face.shown}</span>
          <span className={`${DIFF_SIDE.pair} mx-1.5 text-(color:--c-a79b8d)`}>→</span>
          <span className={DIFF_SIDE.after}>{REMOVED}</span>
        </dd>
      </dl>
      {face.members !== null && (
        <p data-time-members="" className={`${DIFF_SIDE.before} text-[13px] leading-6 ${ink}`}>
          {face.members}
        </p>
      )}
      {face.effects.length > 0 && (
        <ul className={`text-[13px] leading-6 ${ink}`}>
          {face.effects.map((effect) => (
            <li key={effect.key} data-time-effect={effect.key}>
              {effect.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 收着时那两行：「文件夹：~~卷一 · 青绫~~ 删除 · 里面的 5 个时间点一起删除：…… · 6 个计划节点的对应时间会被清空 · ……」，同删概念卡收着时那样
 * **收着也说**（卡多半收着，作者点「应用」之前看见的就是这两行），放不下的在 `line-clamp` 里截掉，展开看全（`TimeRemoveRows`）。
 */
function timeRemovePeek(face: TimeRemoveFace, faint: boolean) {
  return (
    <>
      <span className="text-[12px] text-(color:--c-8b8177)">{TIME_REMOVE_LABEL[face.kind]}：</span>
      <span className={markClass("removed", faint)}>{face.shown}</span>
      <span className={DIFF_SIDE.after}> {REMOVED}</span>
      {face.members !== null && (
        <span className={DIFF_SIDE.before}>
          <span className="text-(color:--c-b3a99e)"> · </span>
          <span data-time-members="">{face.members}</span>
        </span>
      )}
      {face.effects.map((effect) => (
        <span key={effect.key}>
          <span className="text-(color:--c-b3a99e)"> · </span>
          <span data-time-effect={effect.key}>{effect.text}</span>
        </span>
      ))}
    </>
  );
}

/**
 * 改在场区间那张卡（作者 10-15：「现在修改设定卡的在场退场时间时，预览卡片中无显示，需要添加对应显示」）：提议里给了的那一头各一行，
 * 「登场  ~~一开始就在~~ → 名册被点」（同 `FieldRows` 改动那一支的样子：旧的划线、箭头、新的）。两头一样的那一行只写值、标「（不变）」——
 * AI 提了一笔没改出东西的，卡上照样说得出它提了什么。「前」那一格空着（老条目没记下）只写新的、按新添上绿底。数据见 `existenceEnds`。
 */
function ExistenceRows({ ends, faint }: { ends: readonly ExistenceEnd[]; faint: boolean }) {
  return (
    <dl data-existence-face="" className="space-y-1">
      {ends.map((end) => (
        <div key={end.side} data-existence-end={end.side} className="flex flex-wrap items-baseline gap-x-2 text-[14px] leading-7">
          <dt className="text-[12px] text-(color:--c-8b8177)">{end.label}</dt>
          <dd className={`break-words font-serif ${faint ? "text-(color:--c-9a938c)" : "text-(color:--c-5a5149)"}`}>
            {!end.changed ? (
              <>
                {end.after}
                <span className="ml-1.5 font-sans text-[12px] text-(color:--c-a79b8d)">（不变）</span>
              </>
            ) : end.before === "" ? (
              <span className={`rounded px-1 ${markClass("added", faint)}`}>{end.after}</span>
            ) : (
              <>
                <span className={`${DIFF_SIDE.before} text-(color:--c-a79b8d) line-through`}>{end.before}</span>
                <span className={`${DIFF_SIDE.pair} mx-1.5 text-(color:--c-a79b8d)`}>→</span>
                <span className={DIFF_SIDE.after}>{end.after}</span>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 收着时那两行：「登场：~~一开始就在~~ 名册被点 · 退场：一直在（不变）」，同 `fieldsPeek` 的样子。 */
function existencePeek(ends: readonly ExistenceEnd[], faint: boolean) {
  return ends.map((end, index) => (
    <span key={end.side}>
      {index > 0 && <span className="text-(color:--c-b3a99e)"> · </span>}
      <span className="text-[12px] text-(color:--c-8b8177)">{end.label}：</span>
      {end.changed && end.before !== "" && <span className={markClass("removed", faint)}>{end.before}</span>}
      {end.changed && end.before !== "" && " "}
      <span className={end.changed ? markClass("added", faint) : undefined}>{end.after}</span>
      {!end.changed && <span className="text-(color:--c-a79b8d)">（不变）</span>}
    </span>
  ));
}

function structurePeek(after: readonly StructureLine[], notes: readonly string[]) {
  const changed = after.filter((line) => line.changed);
  const names = (changed.length > 0 ? changed : after).map((line) => line.name).join("、");
  // 合章补的那几句（会去掉的时间点在前）接在章名后面：收着的卡上也看得见（EXP-BATCH4 P3）。
  return [names, ...notes].join(" · ");
}

function fieldsPeek(before: Fields | null, after: Fields, faint: boolean) {
  return Object.entries(after).map(([key, field], index) => {
    const old = before?.[key]?.value;
    const changed = before !== null && before[key] !== undefined && old !== field.value;
    return (
      <span key={key}>
        {index > 0 && <span className="text-(color:--c-b3a99e)"> · </span>}
        <span className="text-[12px] text-(color:--c-8b8177)">{field.label}：</span>
        {changed && <span className={markClass("removed", faint)}>{fieldValue(key, old ?? null)}</span>}
        {changed && " "}
        <span className={before === null || changed ? markClass("added", faint) : undefined}>{fieldValue(key, field.value)}</span>
      </span>
    );
  });
}

