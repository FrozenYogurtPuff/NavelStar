import { useEffect, useRef, useState } from "react";
import { fetchTodayWords } from "./api/writes";
import { chapterTextCount } from "./contextList";
import type { Chapter } from "./types";

/**
 * 今天写了多少字（CHAPTERSTATE 第 2 节，作者 12-22「全部修改。」清单第 24 条）：写作页章字数旁边「今日 +1,234」。
 *
 * - **口径**：这本书今天正文净多了多少字 = 全书正文字数（同章字数那一把尺，不数空白）− 今天的起点。删得比写得多就是负数；今天没动过这本书、净增是 0 都不显示。
 * - **起点在后端**（`backend/daily_words.py`）：当天第一次改书之前记下那一刻的全书字数；导入 TXT / Word、还原旧版本、全书替换只把起点跟着挪。
 *   存在书的文件夹里，关掉重开、换一本再换回来、换浏览器都对得上。
 * - **这里现减**：全书字数用屏幕上那一份（草稿优先，同章树那一行的字数，`chapterTextCount` 按章记住数过的那一份），打字不问后端；起点问
 *   `GET /today-words`——开页时、整本读回来以后（`session.bookEpoch`）、过了本地零点、今天头一次动笔之后（那时后端刚记下起点）。
 * - 不设目标、不提醒、不画图（章节字数目标作者 09-18 回绝过）。
 */

/** 这台机器本地日历上的今天（`YYYY-MM-DD`），同后端 `daily_words.local_day`（同一台机器、同一个时区）。 */
export function localDayKey(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 离下一个本地零点还有多少毫秒（过了零点那一刻重新问起点）。 */
export function msUntilNextLocalDay(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return Math.max(1000, next.getTime() - now.getTime() + 1000);
}

const GROUPED = new Intl.NumberFormat("en-US");

/**
 * 「今日 +1,234」「今日 -56」；净增是 0 不显示（`null`）。~~「今日 0」~~：只改了设定卡、只还原了历史、写了又删回原样，正文一个字没多没少，
 * 那一格不画（NOWRITE，作者 12-25：没写字就不该有「今日 0」）。
 */
export function todayWordsLabel(net: number): string | null {
  if (net > 0) return `今日 +${GROUPED.format(net)}`;
  if (net < 0) return `今日 -${GROUPED.format(-net)}`;
  return null;
}

export const TODAY_WORDS_RULE = "这本书今天正文净增的字数（不计空白）。导入、还原旧版本、全书替换不算；删得比写得多是负数。";

/** 全书正文字数，屏幕上那一份（草稿优先）。按章记住数过的那一份：打字时只重数正在打的那一章。 */
export function bookTotalNow(chapters: readonly Pick<Chapter, "id" | "text">[], drafts: Readonly<Record<string, string>>): number {
  let total = 0;
  for (const chapter of chapters) total += chapterTextCount(chapter.id, drafts[chapter.id] ?? chapter.text);
  return total;
}

/** 今天头一次动笔之后隔多久再问起点：等那一笔存下去（写入链合并打字那一段），后端那时刚记下起点。 */
export const FIRST_CHANGE_RECHECK_MS = 2500;

type Known = { day: string; baseline: number | null; at: number };

/**
 * 「今日 +N」的 N；不显示是 `null`（今天没动过、还没问回来、问不回来）。`total` 是屏幕上的全书字数（`bookTotalNow`），`epoch` 变了就重新问。
 *
 * 今天还没有起点、而作者已经动了笔（`total` 和问的那一刻不一样）：先拿问的那一刻的全书字数当起点（后端在这一笔写进去之前记的就是这个数），
 * 过一会儿再问一次换成后端那个。
 */
export function useTodayWords(total: number, epoch: number): number | null {
  const [known, setKnown] = useState<Known | null>(null);
  const [ask, setAsk] = useState(0);
  const [, setClock] = useState(0);
  const totalRef = useRef(total);
  totalRef.current = total;

  useEffect(() => {
    let live = true;
    void fetchTodayWords().then((answer) => {
      if (!live || !answer.ok) return;
      const { day, baseline } = answer.value;
      // 还是没有起点（头一次动笔那一笔还没存到后端）：留着第一次问的那一刻的数，先照它显示，别换成动笔之后的数。
      setKnown((held) =>
        baseline === null && held !== null && held.baseline === null && held.day === day ? held : { day, baseline, at: totalRef.current },
      );
    });
    return () => {
      live = false;
    };
  }, [epoch, ask]);

  // 过了本地零点：不显示昨天的数，重新问（新的一天还没动笔就没有起点，不显示）。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setClock((held) => held + 1);
      setAsk((held) => held + 1);
    }, msUntilNextLocalDay());
    return () => window.clearTimeout(timer);
  }, [ask]);

  const started = known !== null && known.baseline === null && total !== known.at;
  useEffect(() => {
    if (!started) return;
    const timer = window.setTimeout(() => setAsk((held) => held + 1), FIRST_CHANGE_RECHECK_MS);
    return () => window.clearTimeout(timer);
  }, [started, total]);

  if (known === null || known.day !== localDayKey()) return null;
  const baseline = known.baseline ?? (started ? known.at : null);
  return baseline === null ? null : total - baseline;
}
