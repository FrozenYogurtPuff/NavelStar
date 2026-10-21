import { useMemo, useRef, type ReactNode } from "react";
import { chapterHeading } from "../model";
import { useSession } from "../session";
import { ParagraphLinkContext, type ParagraphLinks } from "./paragraphLinks";

/**
 * 回复里的段落链接（作者 10-21 转来的使用意见第 7 条，`paragraphLinks.tsx`）那一层：整个应用挂一层（`App.tsx` 的 `Shell`）：协作栏里正在说的那一条、历史里翻出来的旧回复、思考那一段，用的都是同一个 `Markdown`，都在这一层里面。
 * 章号照此刻的书现查（`chapterHeading`：全书第几章）；点了交给会话（`jumpToParagraphs`）。
 */
export function ParagraphLinkHost({ children }: { children: ReactNode }) {
  const session = useSession();
  const latest = useRef(session);
  latest.current = session;
  const work = session.planWork;
  const value = useMemo<ParagraphLinks>(() => {
    const byNumber = new Map<number, string>();
    for (const chapter of work.chapters) {
      const number = Number(chapterHeading(work, chapter.id).number);
      if (Number.isInteger(number) && number > 0) byNumber.set(number, chapter.id);
    }
    return {
      chapterIdOf: (n) => byNumber.get(n) ?? null,
      open: ({ chapterId, from, to }) => latest.current.jumpToParagraphs(chapterId, from, to),
    };
  }, [work]);
  return <ParagraphLinkContext.Provider value={value}>{children}</ParagraphLinkContext.Provider>;
}
