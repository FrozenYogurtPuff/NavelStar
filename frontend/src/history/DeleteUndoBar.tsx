import { UNDO_KEYS, keysLabel } from "../shortcuts";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { restoreDeletionBatch, restoreTombstone } from "../api/writes";
import { useAskBlocked } from "../agent/roundRunning";
import { LAYER } from "../layers";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { useLiveLock, useSession } from "../session";
import { useCollabDockRoot } from "../variants/collabDockRoot";
import { useWorldUndo } from "../variants/worldUndo";
import { failedLine } from "../failureReason";
import { actionFailedLine } from "./versions";
import {
  batchUndoFailedLine,
  DELETE_UNDO_DISMISS_MS,
  dropDeleteUndo,
  entryDeletedLine,
  entryUndoLabel,
  entryUndoneLine,
  notDeletedLine,
  resetDeleteUndo,
  UNDO_FAILED,
  useLatestDelete,
  type DeleteUndoEntry,
} from "./deleteUndo";

/**
 * 删完当场那一行（单 31 第一步，登记表在 `deleteUndo.ts`）：「已删除「X」 · 撤回删除「X」」，⌘Z 同那一颗（焦点在打字的框里时让给那个框）。
 * 撤回是作者的操作，同「只拿回这一章」、整本还原：
 * - 画着 AI 影子、协作栏一轮还在回答、全自动在跑时按不下去，说为什么；
 * - 先冲写入链（`settleBeforeLeaving`），冲不掉就拦（`blockedBefore("撤回删除")`）；冲完删除那一笔也落定了，墓碑 id 在手上；
 * - `POST /tombstones/{id}/restore`，成了整份重读；拿不回照后端那一句说（409 `already_modified` 的 detail 是一句人话）。
 * - 作者自己多选删的一批（`entry.batch`，BATCHDELETE 第 4 步）：一下整批拿回（`POST /deletions/{batchId}/restore`），同样整份重读；那几句说数（「已删除 108 章」）。
 *   拿不回整批一个字不写，那一句带上对不上的是哪一样（「撤回删除失败（「第3章 青绫纸」）：〈原因〉」）。
 *
 * 摆在哪（CONTROL 11-12 定）：~~贴着窗口底边居中（`bottom-5`）~~——压在协作栏输入框上，挡住模型那一格。有协作栏那一层时画进那一层
 * （`useCollabDockRoot`），底边 = `BAR_BOTTOM`；没挂（画在原处）照旧贴底。~~排到底栏上方（`--collab-dock-space`）~~——作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上，
 * 这一行居中贴底也碰不到它。
 *
 * 自己收（作者 11-21，`DELETE_UNDO_DISMISS_MS` 那一条写着口径）：出来 5 秒后等于点了 ×。指针停在上面 / 焦点在里面不数，
 * 离开后从头数；换了一句（又删一样、撤回完那一句）从头数；撤回进行中不数。**撤回失败、被拦、删除没存上那几句不自己收**，等作者点 ×（CONTROL 11-21
 * 定，单子「交活回复」）。收的时候直接没、不渐隐——出来时也没有动效，× 也是一下就没，「减少动态效果」不用另分一支。
 */
const BAR_BOTTOM = "1.25rem";

export function DeleteUndoBar() {
  const session = useSession();
  const dockRoot = useCollabDockRoot();
  const lock = useLiveLock();
  const askBlocked = useAskBlocked("撤回删除");
  const latest = useLatestDelete();
  const [note, setNoteText] = useState<string | null>(null);
  /** 第几回说话：同一句（比如又被拦一次）再说一遍也从头数 5 秒。 */
  const [noteSeq, setNoteSeq] = useState(0);
  /** 眼前这一句是报错（撤回失败、被拦、删除没存上）：不自己收，等点 ×（见 `DELETE_UNDO_DISMISS_MS`）。 */
  const [noteStays, setNoteStays] = useState(false);
  const setNote = (next: string | null, stays = false) => {
    setNoteText(next);
    setNoteStays(stays);
    setNoteSeq((seq) => seq + 1);
  };
  const [busy, setBusy] = useState(false);
  /** 指针停在这一行上（停着不数）。 */
  const [hovered, setHovered] = useState(false);
  /** 焦点进出这一行时 +1，让计时那一下重看焦点在不在里面（看的是 `document.activeElement`，不另记一份）。 */
  const [focusSeq, setFocusSeq] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  /** 见过的最新那一笔是第几下：又删了一样（号更大）才把上一句结果收掉、改说「已删除「X」」；撤掉一笔露出下面那一笔时不收。 */
  const [seenAt, setSeenAt] = useState(0);
  if (latest !== null && latest.at > seenAt) {
    setSeenAt(latest.at);
    setNote(null);
  }

  /** 收起这一行 = 点 ×：关掉就是不撤了，这一叠一起放下（不然下面那一笔又冒出来）。 */
  const dismiss = useCallback(() => {
    setNoteText(null);
    setNoteStays(false);
    setNoteSeq((seq) => seq + 1);
    resetDeleteUndo();
  }, []);

  const undo = async (entry: DeleteUndoEntry) => {
    if (busy) return;
    // 改名、上下移那一笔（`entry.change`）：拦法同那一下本身（画着 AI 影子、只能看），说「撤销」；不等写入链——反着那一笔照样排进写入链、在原来那一笔后面发。
    const change = entry.change;
    if (change !== undefined) {
      if (session.writeLocked) {
        setNote(lock.step("撤销"), true);
        return;
      }
      dropDeleteUndo(entry);
      const done = change.revert();
      setNote(done === true ? change.undone : failedLine("撤销失败：", done), done !== true);
      return;
    }
    const blocked = session.writeLocked ? lock.step("撤回删除") : askBlocked;
    if (blocked !== null) {
      setNote(blocked, true);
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
      setNote(blockedBefore("撤回删除"), true);
      return;
    }
    dropDeleteUndo(entry);
    const id = entry.tombstone.id;
    if (id === undefined || id === null) {
      setBusy(false);
      setNote(notDeletedLine(entry.label), true);
      return;
    }
    if (entry.batch) {
      const back = await restoreDeletionBatch(id);
      if (!back.ok) {
        setBusy(false);
        setNote(batchUndoFailedLine(back), true);
        return;
      }
    } else {
      const answered = await restoreTombstone(id);
      if (!answered.ok) {
        setBusy(false);
        setNote(actionFailedLine(UNDO_FAILED, answered.failure), true);
        return;
      }
    }
    await session.reloadWork();
    setBusy(false);
    setNote(entryUndoneLine(entry));
  };

  useWorldUndo(latest === null || busy ? null : latest.at, () => {
    if (latest !== null) void undo(latest);
  });

  const said = note ?? (latest !== null ? entryDeletedLine(latest) : null);
  // 这一行没了（点 × 时指针正停在上面：元素拿掉不会再来 pointerleave），「停在上面」跟着清掉，下一句照常数。
  if (said === null && hovered) setHovered(false);

  const shown = said !== null;
  /** 换了一句：又删了一样（号变了）或者说了一句新的。 */
  const line = `${latest?.at ?? 0}:${noteSeq}`;
  useEffect(() => {
    // 报错那一句不自己收（CONTROL 11-21）：一句自己消失的报错，作者回头看到的是一块空白，会读成撤回成了。
    if (!shown || busy || hovered || (note !== null && noteStays)) return;
    const holding = () => barRef.current?.contains(document.activeElement) === true;
    if (holding()) return;
    const timer = window.setTimeout(() => {
      if (!holding()) dismiss();
    }, DELETE_UNDO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [shown, busy, hovered, focusSeq, line, dismiss, note, noteStays]);

  if (said === null) return null;
  const bar = (
    <div
      data-delete-undo-host={dockRoot !== null ? "dock" : "page"}
      className={`pointer-events-none absolute inset-x-0 ${LAYER.popup} flex justify-center px-4`}
      style={{ bottom: BAR_BOTTOM }}
    >
      <div
        ref={barRef}
        role="status"
        data-delete-undo=""
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocusSeq((seq) => seq + 1)}
        onBlur={() => setFocusSeq((seq) => seq + 1)}
        className="pointer-events-auto flex max-w-[640px] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-(color:--c-e0d6c9) bg-(color:--c-fffdf9) px-4 py-2 text-[13px] text-(color:--c-5c554e) shadow-lg"
      >
        <span data-delete-undo-note="">{said}</span>
        {latest !== null && (
          <button
            type="button"
            title={keysLabel(UNDO_KEYS)}
            data-delete-undo-run=""
            disabled={busy}
            onClick={() => void undo(latest)}
            className="font-medium text-(color:--c-9a5a00) hover:underline disabled:text-(color:--c-c4bab0) disabled:no-underline"
          >
            {entryUndoLabel(latest)}
          </button>
        )}
        <button
          type="button"
          aria-label="关闭"
          disabled={busy}
          onClick={dismiss}
          className="ml-1 text-[14px] leading-none text-(color:--c-a0958a) hover:text-(color:--c-5c554e)"
        >
          ×
        </button>
      </div>
    </div>
  );
  return dockRoot !== null ? createPortal(bar, dockRoot) : bar;
}
