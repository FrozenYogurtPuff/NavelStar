import { useSession } from "../session";
import { bookTotalNow, TODAY_WORDS_RULE, todayWordsLabel, useTodayWords } from "../todayWords";

/**
 * 写作页章字数旁边那个「今日 +1,234」（CHAPTERSTATE 第 2 节，`todayWords.ts`）。今天没动过这本书、问不回来起点就整格不画。
 * 字号、颜色同旁边那个「N 字」，淡一档。
 */
export function TodayWords() {
  const session = useSession();
  const net = useTodayWords(bookTotalNow(session.planWork.chapters, session.drafts), session.bookEpoch);
  if (net === null) return null;
  return (
    <span data-today-words={net} title={TODAY_WORDS_RULE} className="shrink-0 text-[13px] tabular-nums text-(color:--c-aaa095)">
      {todayWordsLabel(net)}
    </span>
  );
}
