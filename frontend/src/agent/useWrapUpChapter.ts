import { useCallback } from "react";
import { useSession } from "../session";
import { useOptionalTabs } from "../tabs/TabsProvider";
import type { RowMenuItem } from "../variants/RowMenu";
import { requestWrapUp, WRAP_UP_MENU_LABEL, wrapUpBlocked } from "./wrapUp";

/**
 * 章的右键菜单那一项「让 AI 收尾这一章」用的那只手（单子 WRAPUP，`wrapUp.ts`）：
 * - `blocked(chapterId)`：那一项灰着没有、为什么（正文是空的章：「这一章还没有正文」）；能点是 `null`。按书里那一份（`bookWork`）判，同协作栏接的那一下。
 * - `ask(chapterId)`：**先切到那一章**（`open`：同点章树那一行，调用方给；正开着就不切），再发一次请求——这样这一轮的焦点、新对话钉在哪一章、开场盘点的「本章」
 *   都是它（WRAPUP 修 1，CONTROL 12-23 真模型试跑：停在第 1 章右键第 373 章，对话记在第 1 章名下、带的「本章」也是第 1 章）。标签页里眼下一个协作标签都看不见：
 *   切到最近用过的那一个协作标签（没有就新开），它挂上就接（`openOrSwitch`，同点图标栏「协作」）。
 */
export function useWrapUpChapter(open?: (chapterId: string) => void): {
  ask: (chapterId: string) => void;
  blocked: (chapterId: string) => string | null;
  /** 章的右键菜单（`variants/RowMenu.tsx`）里那一项。 */
  menuItem: (chapterId: string) => RowMenuItem;
} {
  const session = useSession();
  const tabs = useOptionalTabs();
  const work = session.bookWork;
  const blocked = useCallback(
    (chapterId: string) => {
      const chapter = work.chapters.find((one) => one.id === chapterId);
      return chapter === undefined ? null : wrapUpBlocked(chapter.text);
    },
    [work],
  );
  const ask = useCallback(
    (chapterId: string) => {
      if (blocked(chapterId) !== null) return;
      open?.(chapterId);
      requestWrapUp(chapterId);
      if (tabs !== null && tabs.visibleCollab === null) tabs.openOrSwitch("collab");
    },
    [blocked, tabs, open],
  );
  const menuItem = useCallback(
    (chapterId: string): RowMenuItem => ({ label: WRAP_UP_MENU_LABEL, blocked: blocked(chapterId), act: () => ask(chapterId) }),
    [ask, blocked],
  );
  return { ask, blocked, menuItem };
}
