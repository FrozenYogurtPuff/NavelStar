import { ghostsAfter, NO_SHADOW, type LiveShadow } from "../liveShadow";
import { CHARACTER_COUNT_RULE, manuscriptCharacterCount } from "../manuscript";
import { beatsInTextOrder } from "../model";
import { useDataColor } from "../theme/dataColor";
import type { Chapter } from "../types";
import {
  LiveGhostCapsule,
  LiveGhostRow,
  LiveName,
  liveChangedLabel,
  liveMarkClass,
  liveMarkLabel,
  useLiveRecalled,
} from "./liveShadowUi";

/**
 * 故事计划 →「大纲」里列出**当前章**的节拍（作者 10-06：「大纲界面现在应该也要在界面中列举显示当前章的节拍」）。
 *
 * - 当前章 = 创作页正开着的那一章（`session.chapterId`），同创作页左栏只在当前章底下摊节拍的规矩；别的章不列，免得满屏。
 * - 次序同创作页左栏：按正文里的起点排，没定范围的排在最后（`beatsInTextOrder`），号就是这个次序。
 * - 字段：号、颜色点（这一拍在正文色带上的颜色，认它的身份）、名字；章卡那一份右边加这一拍正文的字数（同创作页左栏那一把尺：
 *   草稿优先、`manuscriptCharacterCount` 不计空白，一个字都没有不画；CONTROL 10-06 定「章卡里放字数可以」）。节拍没有摘要之类的
 *   字段（`types.ts` 的 `Beat`：名字、颜色、范围、次序、跟不跟到章尾），范围平时画在正文的色带上，这里不画。
 * - 点一拍：跳到创作页、滚到它、选中它（`onPick`，CONTROL 10-06：直接进节拍模式，同创作页左栏点它）。
 * - live：同一份影子（`liveShadow.ts`，`{ in: "beats", chapterId }`，创作页左栏那一组同一份算法）。**列表只画它显示的字段**
 *   （作者 10-05 那条规矩）：新添的一拍一行绿影、删掉 / 挪走的罩红、改名逐字；改范围这一行只靠底色说「这一拍被动了」，范围的前后
 *   画在正文色带上（`liveBandsOf`）。
 *
 * 三处三种摆法：左边章树里缩进一列（`rail`）、右边章卡里章纲下面一块（`card`）、章纲单编抬头底下横排一条（`strip`，不挤正文）。
 */
export function OutlineBeats({
  chapter,
  text,
  variant,
  shadow = NO_SHADOW,
  onPick,
}: {
  chapter: Chapter;
  /** 这一章此刻的正文（草稿优先）：算字数用。 */
  text: string;
  variant: "rail" | "card" | "strip";
  /** 这一章那一组节拍的影子；不在 live 里是空的。 */
  shadow?: LiveShadow;
  onPick: (beatId: string) => void;
}) {
  const beats = beatsInTextOrder(chapter.beats);
  const recalled = useLiveRecalled();
  // 节拍色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`）。
  const shownData = useDataColor();
  // 「还没有节拍」只在什么都不画的时候说：live 正画着新添的一拍，这里画的是它。
  if (beats.length === 0 && shadow.ghosts.length === 0) {
    return (
      <p
        data-outline-beats={variant}
        className={
          variant === "rail"
            ? "mb-1 ml-4 border-l border-(color:--c-d8cfc4) py-0.5 pl-2 text-[12px] text-(color:--c-a0958a)"
            : variant === "card"
              ? "mt-2 text-[12px] text-(color:--c-a0958a)"
              : "text-[12px] text-(color:--c-a0958a)"
        }
      >
        这一章还没有节拍
      </p>
    );
  }
  const label = (title: string) => title || "未命名节拍";
  const badgeOf = (beatId: string) => {
    const mark = shadow.rows[beatId];
    return liveMarkLabel(mark, recalled) ?? liveChangedLabel(mark, ["title"]);
  };
  if (variant === "strip") {
    const ghostChips = (afterId: string | null) =>
      ghostsAfter(shadow, afterId).map((ghost, at) => (
        <li key={`ghost-${afterId ?? "front"}-${at}`}>
          <LiveGhostCapsule ghost={ghost} />
        </li>
      ));
    return (
      <ol aria-label={`${chapter.title}的节拍`} data-outline-beats="strip" className="flex min-w-0 flex-wrap items-center gap-1.5">
        {ghostChips(null)}
        {beats.map((beat, index) => {
          const mark = shadow.rows[beat.id];
          const badge = badgeOf(beat.id);
          return [
            <li key={beat.id}>
              <button
                type="button"
                data-outline-beat={beat.id}
                data-live-mark={mark?.of}
                // 浅的那几层（本轮走过的那几处）：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`）。
                data-live-faint={mark?.faint ? "" : undefined}
                onClick={() => onPick(beat.id)}
                className={`flex max-w-[260px] items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] text-(color:--c-6f655c) transition ${
                  mark === undefined ? "bg-white/80 ring-1 ring-(color:--c-e4dacd) hover:ring-(color:--c-c8b9a8)" : liveMarkClass(mark)
                }`}
              >
                <span className="tabular-nums text-(color:--c-a49686)">{index + 1}</span>
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: shownData(beat.color) }} />
                <span className="truncate">
                  <LiveName mark={mark} title={label(beat.title)} />
                </span>
                {badge !== undefined && (
                  <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-7d7268)">{badge}</span>
                )}
              </button>
            </li>,
            ...ghostChips(beat.id),
          ];
        })}
      </ol>
    );
  }
  const ghostRows = (afterId: string | null) =>
    ghostsAfter(shadow, afterId).map((ghost, at) => (
      <li key={`ghost-${afterId ?? "front"}-${at}`}>
        <LiveGhostRow ghost={ghost} indent={variant === "rail" ? "px-1.5" : "px-2"} />
      </li>
    ));
  return (
    <ol
      aria-label={`${chapter.title}的节拍`}
      data-outline-beats={variant}
      className={variant === "rail" ? "mb-1 ml-4 border-l border-(color:--c-d8cfc4) pl-1" : "mt-2 space-y-0.5"}
    >
      {ghostRows(null)}
      {beats.map((beat, index) => {
        const mark = shadow.rows[beat.id];
        const badge = badgeOf(beat.id);
        const count = beat.range === null ? 0 : manuscriptCharacterCount(text, beat.range.start, beat.range.end);
        return [
          <li key={beat.id}>
            <button
              type="button"
              data-outline-beat={beat.id}
              data-live-mark={mark?.of}
              data-live-faint={mark?.faint ? "" : undefined}
              onClick={() => onPick(beat.id)}
              className={`flex w-full min-w-0 items-center gap-1.5 rounded-md text-left transition ${
                variant === "rail" ? "px-1.5 py-0.5 text-[12px] text-(color:--c-81766d)" : "px-2 py-1 text-[13px] text-(color:--c-6f655c)"
              } ${mark === undefined ? "hover:bg-white/70" : liveMarkClass(mark)}`}
            >
              {/* 编号到 3:1 是 8d8277，左栏那一份的节拍名跟着深一格到 81766d，编号还比名字淡（CONTROL 11-25 定）。 */}
              <span className="w-4 shrink-0 text-right tabular-nums text-[11px] text-(color:--c-8d8277)">{index + 1}</span>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: shownData(beat.color) }} />
              <span className="min-w-0 flex-1 truncate">
                <LiveName mark={mark} title={label(beat.title)} />
              </span>
              {badge !== undefined && (
                <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-7d7268)">{badge}</span>
              )}
              {variant === "card" && count > 0 && (
                <span title={CHARACTER_COUNT_RULE} className="shrink-0 text-[12px] tabular-nums text-(color:--c-978c82)">{count}</span>
              )}
            </button>
          </li>,
          ...ghostRows(beat.id),
        ];
      })}
    </ol>
  );
}
