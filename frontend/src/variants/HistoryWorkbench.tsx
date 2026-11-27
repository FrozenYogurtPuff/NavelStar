import type { HistoryRestoreResponse } from "../api/writes";
import { usePanesSwapped } from "../appearance";
import { HistoryPage } from "../history/HistoryPanel";
import { useSession } from "../session";
import { CollabPaneSlot } from "./CollabDock";
import { centerPaneStyle } from "./paneSwap";
import { UnifiedSidebar } from "./UnifiedSidebar";

/**
 * 历史那一页的外框（作者 11-15「历史也做到左侧边栏里一个按钮吧，点击直接在页中显示，和其它按钮层次一样，不要modal了」，单子 order-history-settings-pages）：
 * 列表栏那一截 portal 进常驻的列表栏，那一行是「中间那一块｜协作栏」（同设置页、创作页，交换位置用 `order`），右边协作栏在哪一页都不动。
 *
 * 还原之后换状态、回执落在哪（`onRestored` / `onChapterRestored`）是 `Workbench` 里那一份 `useWorkReplaced`（同导入、切包、TXT 导入走的那一条）。
 */
export function HistoryWorkbench({
  onRestored,
  onChapterRestored,
  tabTarget,
}: {
  /** 在哪个历史标签里（`HistoryPage` 的 `tabTarget`）。 */
  tabTarget?: string | null;
  onRestored: (restored: HistoryRestoreResponse, message: string) => void;
  onChapterRestored: (message: string) => void;
}) {
  const session = useSession();
  const panesSwapped = usePanesSwapped();
  /** 某一章此刻屏幕上的样子，草稿优先（同 `useChapter()` 的 `text`）；这一章不在书里了是 `null`。确认框要数「现在的多少字会被覆盖」。 */
  const chapterText = (id: string): string | null => {
    const found = session.planWork.chapters.find((item) => item.id === id);
    return found === undefined ? null : (session.drafts[id] ?? found.text);
  };
  return (
    <div data-page="history" className="flex min-h-0 flex-1 overflow-hidden">
      <HistoryPage
        mainStyle={centerPaneStyle(panesSwapped)}
        onRestored={onRestored}
        chapterText={chapterText}
        onChapterRestored={onChapterRestored}
        liveLocked={session.writeLocked}
        tabTarget={tabTarget}
      />
      <UnifiedSidebar sections={[]} pane={<CollabPaneSlot />} />
    </div>
  );
}
