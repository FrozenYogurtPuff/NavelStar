import type { useWrapUpChapter } from "../agent/useWrapUpChapter";
import { WRAP_UP_MENU_LABEL, WRAP_UP_ONE_CHAPTER } from "../agent/wrapUp";
import type { Chapter } from "../types";
import type { RowMenuItem } from "./RowMenu";
import { chapterStatusMenuItems, type useStructureEdits } from "./structureEdits";

/**
 * 章树上一章那一行的右键菜单（CHAPTERSTATE 第 1 节起有；样子、收法、灰着那一项的说法同卷头那一张，`RowMenu.tsx`）。
 *
 * **往这份菜单里加一项就加在下面这个数组里**（CONTROL 12-23：be 的「让 AI 收尾这一章」等着加一项）：一项是 `RowMenuItem`——字、按不下去时的
 * 那一句（`blocked`，能按是 `null`）、按下去做什么（`act`）。`chapters` 是这一次右键要管的那几章：右键的那一章在勾着的几章里就是勾着的全部
 * （照树上的先后），不在就只有它自己；只对一章有意义的项自己判 `chapters.length === 1`，不是一章就灰着、说为什么。
 *
 * 章节状态那三项（「标为草稿」「标为定稿」「标为已发布」，`chapterStatusMenuItems`），后面接「让 AI 收尾这一章」（单子 WRAPUP，`agent/wrapUp.ts`）：
 * 只对一章——多选着几章时灰着、说「一次只能收尾一章」；正文是空的章灰着、说「这一章还没有正文」。
 */
export function chapterMenuItems(
  edits: ReturnType<typeof useStructureEdits>,
  chapters: readonly Chapter[],
  wrapUp: ReturnType<typeof useWrapUpChapter>,
): RowMenuItem[] {
  const one = chapters.length === 1 ? chapters[0] : null;
  const wrap: RowMenuItem =
    one === null ? { label: WRAP_UP_MENU_LABEL, blocked: WRAP_UP_ONE_CHAPTER, act: () => {} } : wrapUp.menuItem(one.id);
  return [...chapterStatusMenuItems(edits, chapters), wrap];
}
