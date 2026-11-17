import { useState } from "react";
import { createPortal } from "react-dom";
import { restoreTombstone } from "../api/writes";
import { useAskBlocked } from "../agent/roundRunning";
import { LAYER } from "../layers";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { useLiveLock, useSession } from "../session";
import { useCollabDockRoot } from "../variants/collabDockRoot";
import { useWorldUndo } from "../variants/worldUndo";
import { actionFailedLine } from "./versions";
import {
  deletedLine,
  dropDeleteUndo,
  notDeletedLine,
  resetDeleteUndo,
  undoDeleteLabel,
  UNDO_FAILED,
  undoneLine,
  useLatestDelete,
  type DeleteUndoEntry,
} from "./deleteUndo";

/**
 * 删完当场那一行（单 31 第一步，登记表在 `deleteUndo.ts`）：「已删除「X」 · 撤回删除「X」」，⌘Z 同那一颗（焦点在打字的框里时让给那个框）。
 * 撤回是作者的操作，同「只拿回这一章」、整本还原：
 * - 画着 AI 影子、协作栏一轮还在回答、全自动在跑时按不下去，说为什么；
 * - 先冲写入链（`settleBeforeLeaving`），冲不掉就拦（`blockedBefore("撤回删除")`）；冲完删除那一笔也落定了，墓碑 id 在手上；
 * - `POST /tombstones/{id}/restore`，成了整份重读；拿不回照后端那一句说（409 `already_modified` 的 detail 是一句人话）。
 *
 * 摆在哪（CONTROL 11-12 定）：~~贴着窗口底边居中（`bottom-5`）~~——压在协作栏输入框上，挡住模型那一格。有协作栏那一层时画进那一层
 * （`useCollabDockRoot`），底边 = `BAR_BOTTOM`；没挂（画在原处）照旧贴底。~~排到底栏上方（`--collab-dock-space`）~~——作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上，
 * 这一行居中贴底也碰不到它。
 */
const BAR_BOTTOM = "1.25rem";

export function DeleteUndoBar() {
  const session = useSession();
  const dockRoot = useCollabDockRoot();
  const lock = useLiveLock();
  const askBlocked = useAskBlocked("撤回删除");
  const latest = useLatestDelete();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 见过的最新那一笔是第几下：又删了一样（号更大）才把上一句结果收掉、改说「已删除「X」」；撤掉一笔露出下面那一笔时不收。 */
  const [seenAt, setSeenAt] = useState(0);
  if (latest !== null && latest.at > seenAt) {
    setSeenAt(latest.at);
    setNote(null);
  }

  const undo = async (entry: DeleteUndoEntry) => {
    if (busy) return;
    const blocked = session.liveLocked ? lock.step("撤回删除") : askBlocked;
    if (blocked !== null) {
      setNote(blocked);
      return;
    }
    setBusy(true);
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      setBusy(false);
      setNote(blockedBefore("撤回删除"));
      return;
    }
    dropDeleteUndo(entry);
    const id = entry.tombstone.id;
    if (id === undefined || id === null) {
      setBusy(false);
      setNote(notDeletedLine(entry.label));
      return;
    }
    const answered = await restoreTombstone(id);
    if (!answered.ok) {
      setBusy(false);
      setNote(actionFailedLine(UNDO_FAILED, answered.failure));
      return;
    }
    await session.reloadWork();
    setBusy(false);
    setNote(undoneLine(entry.label));
  };

  useWorldUndo(latest === null || busy ? null : latest.at, () => {
    if (latest !== null) void undo(latest);
  });

  const said = note ?? (latest !== null ? deletedLine(latest.label) : null);
  if (said === null) return null;
  const bar = (
    <div
      data-delete-undo-host={dockRoot !== null ? "dock" : "page"}
      className={`pointer-events-none absolute inset-x-0 ${LAYER.popup} flex justify-center px-4`}
      style={{ bottom: BAR_BOTTOM }}
    >
      <div
        role="status"
        data-delete-undo=""
        className="pointer-events-auto flex max-w-[640px] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-(color:--c-e0d6c9) bg-(color:--c-fffdf9) px-4 py-2 text-[13px] text-(color:--c-5c554e) shadow-lg"
      >
        <span data-delete-undo-note="">{said}</span>
        {latest !== null && (
          <button
            type="button"
            title="⌘Z"
            data-delete-undo-run=""
            disabled={busy}
            onClick={() => void undo(latest)}
            className="font-medium text-(color:--c-9a5a00) hover:underline disabled:text-(color:--c-c4bab0) disabled:no-underline"
          >
            {undoDeleteLabel(latest.label)}
          </button>
        )}
        <button
          type="button"
          aria-label="关闭"
          disabled={busy}
          onClick={() => {
            // 关掉就是不撤了：这一叠一起放下（不然下面那一笔又冒出来）。
            setNote(null);
            resetDeleteUndo();
          }}
          className="ml-1 text-[14px] leading-none text-(color:--c-a0958a) hover:text-(color:--c-5c554e)"
        >
          ×
        </button>
      </div>
    </div>
  );
  return dockRoot !== null ? createPortal(bar, dockRoot) : bar;
}
