import type { Chapter, ChapterStatus } from "./types";

/**
 * 章节状态（CHAPTERSTATE，作者 12-22「全部修改。」清单第 23 条）：草稿 / 定稿 / 已发布，缺省草稿。**只是一个标记**：不锁正文、不拦任何修改，
 * AI 和外面接进来的工具只读得到（`list_chapters` 每章带「状态」），没有改它的路、也没有这一类提议。
 *
 * 改的地方两处：章树右键一章（多选着几章时一次改几章）、正文抬头「卷 · 第X章」那一行末尾那一颗。章树上只有不是草稿的才露一个小记号
 * （`ChapterStatusMark`），指上去看得到是哪一档。字和后端 `storage.CHAPTER_STATUS_LABEL` 同一份。
 */
export const CHAPTER_STATUSES: readonly ChapterStatus[] = ["draft", "final", "published"];

export const CHAPTER_STATUS_LABEL: Record<ChapterStatus, string> = {
  draft: "草稿",
  final: "定稿",
  published: "已发布",
};

/** 一章的状态（旧的夹具、还没带这一格的回包当草稿）。 */
export function statusOf(chapter: { status?: ChapterStatus } | undefined): ChapterStatus {
  const value = chapter?.status;
  return value === "final" || value === "published" ? value : "draft";
}

/** 这几章都是同一档就是那一档，不一样（或一章都没有）是 `null`：菜单上那一项打勾、灰着，靠它。 */
export function commonStatus(chapters: readonly { status?: ChapterStatus }[]): ChapterStatus | null {
  if (chapters.length === 0) return null;
  const first = statusOf(chapters[0]);
  return chapters.every((chapter) => statusOf(chapter) === first) ? first : null;
}

/*
  **各章最后一次见到的状态**（只在这一页里、不存盘）。状态存在后端 `chapter_status` 那张表里、不在章那一行上：一章被删掉、合并掉，再按原 id 插回来
  （撤销合章、撤回 AI 的合章 / 删章、撤回删除）时，后端那一边它原来那一档自己就回来了；前端乐观画的那一份是照回包里的行拼的，行上没有状态——
  拼的时候从这里取（`rememberedStatus`），不然屏幕上先变回草稿、要等重新读书才对。

  记法：会话每换一次章表（`session.setChapters`、开书那一份）就把在的那几章记一遍；不在了的不删（它们正是要插回来的那几章）。
*/
const remembered = new Map<string, ChapterStatus>();

export function rememberStatuses(chapters: readonly { id: string; status?: ChapterStatus }[]): void {
  for (const chapter of chapters) {
    const value = statusOf(chapter);
    if (value === "draft") remembered.delete(chapter.id);
    else remembered.set(chapter.id, value);
  }
}

export function rememberedStatus(chapterId: string): ChapterStatus {
  return remembered.get(chapterId) ?? "draft";
}
