import { usePanesSwapped } from "../appearance";
import { SettingsPage } from "../settings/SettingsPage";
import { CollabPaneSlot } from "./CollabDock";
import { centerPaneStyle } from "./paneSwap";
import { UnifiedSidebar } from "./UnifiedSidebar";

/**
 * 设置那一页的外框（作者 11-15「设置也做成全局页面吧」，单子 order-history-settings-pages）：列表栏那一截 portal 进常驻的列表栏，那一行是「中间那一块｜协作栏」，
 * 同创作页那一行——交换位置用 `order` 换后两个（`paneSwap.ts`），右边协作栏在哪一页都不动（RAIL 的「不重新挂载」照旧，协作栏那一格是 `CollabPaneSlot`）。
 */
export function SettingsWorkbench() {
  const panesSwapped = usePanesSwapped();
  return (
    <div data-page="settings" className="flex min-h-0 flex-1 overflow-hidden">
      <SettingsPage mainStyle={centerPaneStyle(panesSwapped)} />
      <UnifiedSidebar sections={[]} pane={<CollabPaneSlot />} />
    </div>
  );
}
