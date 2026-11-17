import { createContext, useContext, type MouseEvent, type ReactNode } from "react";

/**
 * 回复里的「第44章第77—94段」点一下跳到正文那几段（作者 10-21 转来的使用意见第 7 条：「模型给的位置是『第44章第77—94段』『第2章第31段』这种段号
 * （`read_chapter` 的段号）。如果回复里的这类位置能点一下跳到正文对应段，按意见改稿会快很多」）。
 *
 * # 口径（两边一致，判据守着）
 * - **段号**同 `read_chapter`：一个换行就是一段，空行不算一段，1 起。前端换算走 `manuscript.ts` 的 `paragraphSpanByNumber`（建在
 *   `manuscriptParagraphRanges` 上，采纳正文提议用的也是它）；和后端对拍 `contracts/paragraph-links-golden.json`。
 * - **章号**是全书第几章，**不按卷重数**：后端给模型的每一处章号（开场清单的 `context_list._chapter_label`、锁的那一句、历史里的说法）都是这个数，
 *   卷序、卷里的章序，没卷的排在最后；前端 `model.ts` 的 `chapterHeading` 是同一套（章树上那个号）。两卷的书里第二卷第 1 章，模型叫它「第7章」
 *   （样例书：卷一六章）。`list_chapters` 回包里不给章号，模型数目录数出来的也是这个先后。
 *
 * # 认哪几种写法（单子让 fe 定的写在这里）
 * - 「第N章第a段」「第N章第a—b段」，连接号认「—」「–」「-」「~」「～」「到」「至」；数字和字之间可以有空格（后端自己就写「第 2–3 段」，
 *   `agent_tools._paragraph_runs`，模型多半照抄）；「第3段到第5段」这种两头都带「第」「段」的也认。
 * - 「第N章」后面跟逗号（，,）、顿号再「第a段」：**认**。都是指同一章的那几段，这样写的意思不会是别的。
 * - **只认阿拉伯数字**：后端给模型的章号、段号全是阿拉伯数字，模型照抄的也是；「第四十四章」「第三段」这种中文数字不认（原样字），认了要另写一份
 *   中文数字换算，又没有一处来源这样写。全角数字（４４）同样不认。
 * - 「第3章」单独出现不认（没有段，跳到章没说要）；「第三段」不认（没有章，也不是阿拉伯数字）。
 * - **行内代码、代码块里不认**：那是原样的字（`markdown.tsx` 的代码不走普通字那一条路）。**引用块（`>`）里照样认**：回答里的引用块多半是模型
 *   自己的归纳，里面点到的段号一样是位置。
 * - 章号不在书里 → 不画成链接，原样字。段号超出那一章 → 照样画成链接（章是对的），点了跳到那一章开头、不闪（`PlainTextManuscript` 的 `jump`）。
 */

/** 连接号：「—」「–」「-」「~」「～」「到」「至」。 */
const DASH = "[—–\\-~～到至]";
/** 一处「第N章第a(—b)段」。分组：章号、起段、止段（可缺）。 */
const PARAGRAPH_REF = new RegExp(
  `第\\s*(\\d+)\\s*章\\s*[，,、]?\\s*第\\s*(\\d+)\\s*(?:段\\s*)?(?:${DASH}\\s*(?:第\\s*)?(\\d+)\\s*)?段`,
  "g",
);

export type ParagraphRef = {
  /** 在那一截字里从哪儿起、多长（整个「第2章第3—4段」那一截）。 */
  index: number;
  length: number;
  chapter: number;
  from: number;
  to: number;
};

/** 一截普通字里认出来的那几处，按先后。止段没写就是起段。 */
export function findParagraphRefs(text: string): ParagraphRef[] {
  const found: ParagraphRef[] = [];
  for (const match of text.matchAll(PARAGRAPH_REF)) {
    const from = Number(match[2]);
    found.push({
      index: match.index ?? 0,
      length: match[0].length,
      chapter: Number(match[1]),
      from,
      to: match[3] === undefined ? from : Number(match[3]),
    });
  }
  return found;
}

/** 这一截字值不值得交给 `ParagraphRefText`（便宜的先筛一道：大多数字里没有「第…章」，原样出字，不多套一层）。 */
export function mayHoldParagraphRef(text: string): boolean {
  return /第\s*\d+\s*章/.test(text) && text.includes("段");
}

export type ParagraphLinks = {
  /** 全书第 `n` 章的 id；没有这一章是 `null`。 */
  chapterIdOf: (n: number) => string | null;
  /** 点了：跳过去（`session.jumpToParagraphs`）。 */
  open: (target: { chapterId: string; from: number; to: number }) => void;
};

/** 挂了它，回复里的段号才画成链接（`paragraphLinkHost.tsx` 的 `ParagraphLinkHost`）。没挂（单测、别处借用 `Markdown`）就是原样字。 */
export const ParagraphLinkContext = createContext<ParagraphLinks | null>(null);

/**
 * 一处跳到正文那几段的链接：`chapterId` 那一章的第 `from` 到第 `to` 段（1 起，同 `read_chapter`），屏幕上是 `label` 那几个字。
 *
 * 链接是一颗按钮（不是 `<a href>`：不跳页面，跳的是正文）：正文里的链接色、悬停有下划线；可访问名就是那几个字，悬停说跳到哪。**按下去不抢焦点**
 * （`mousedown` 不走默认）：作者在底栏框里打着的字、光标都还在原处；键盘照样能 Tab 到它、回车点它。
 *
 * 点了交给挂着的那一层（`ParagraphLinkContext` 的 `open`，应用里是 `session.jumpToParagraphs`）；没挂就是原样字。回复里认出来的段号
 * （`ParagraphRefText`）和索引层翻看里的关键事件、埋下 / 回收（`settings/IndexViewer.tsx`，作者 10-26）画的都是这一颗，**不另写一份**。
 */
export function ParagraphLink({ chapterId, from, to, label }: { chapterId: string; from: number; to: number; label: string }) {
  const links = useContext(ParagraphLinkContext);
  if (links === null) return <>{label}</>;
  return (
    <button
      type="button"
      data-paragraph-link=""
      data-chapter-id={chapterId}
      data-paragraphs={`${from}-${to}`}
      title={`跳到正文：${label}`}
      onMouseDown={(event: MouseEvent) => event.preventDefault()}
      onClick={() => links.open({ chapterId, from, to })}
      className="inline text-(color:--c-9a5a00) underline-offset-2 hover:underline"
    >
      {label}
    </button>
  );
}

/**
 * 一截普通字（`markdown.tsx` 攒下来的、不在任何标记里的那一截）：认得出的段号画成链接（`ParagraphLink`），别的字一个不动。
 */
export function ParagraphRefText({ text }: { text: string }) {
  const links = useContext(ParagraphLinkContext);
  if (links === null) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const ref of findParagraphRefs(text)) {
    const chapterId = links.chapterIdOf(ref.chapter);
    if (chapterId === null) continue;
    if (ref.index > at) parts.push(text.slice(at, ref.index));
    const label = text.slice(ref.index, ref.index + ref.length);
    parts.push(<ParagraphLink key={ref.index} chapterId={chapterId} from={ref.from} to={ref.to} label={label} />);
    at = ref.index + ref.length;
  }
  if (at === 0) return <>{text}</>;
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}
