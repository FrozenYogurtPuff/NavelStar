import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Fetched } from "../api/writes";
import { askBlockedNow, useAskBlocked } from "../agent/roundRunning";
import { LAYER } from "../layers";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { useLiveLock, useOptionalSession } from "../session";
import { DetailFields } from "./ChangeSection";
import {
  NEEDS_HEAD,
  TAKE_BACK_ITEM,
  TAKING_BACK,
  needUnavailable,
  previewTakeBack,
  takeBack,
  takeBackActionLine,
  CANNOT_TAKE_BACK_PREFIX,
  TAKE_BACK_FAILED,
  takenBackLine,
  type HistoryKind,
  type TakeBackPreview,
} from "./itemTakeBack";
import { actionFailedLine, failedLine, reasonOf } from "./versions";

/**
 * 「只拿回这一样」的确认框（单 31 第二步 ②；话和路在 `itemTakeBack.ts`）：先给作者看会变什么（同「只拿回这一章」的确认），牵连的那几样列出来让作者勾。
 * - 拿回是作者的操作：画着 AI 影子、协作栏一轮还在回答、全自动在跑时按不下去（同只拿回这一章、整本还原）；发之前先冲写入链，冲不掉就拦（`blockedBefore("拿回")`）。
 * - 拿回以后整份重读（`session.reloadWork`）；拿回本身先存了「还原前」，能从历史退回去。
 * - 牵连没勾全（409 `needs_more`）重新预览、照新的那一份再勾；拿不回照后端那一句说。
 */
export function TakeBackDialog({
  versionId,
  kind,
  itemId,
  onClose,
  onDone,
}: {
  versionId: string;
  kind: HistoryKind;
  itemId: string;
  onClose: () => void;
  /** 拿回成了：那一句回执（面板里说），面板跟着重读。 */
  onDone: (message: string) => void;
}) {
  const session = useOptionalSession();
  const lock = useLiveLock();
  const askBlocked = useAskBlocked("恢复");
  const [load, setLoad] = useState<Fetched<TakeBackPreview> | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = async () => {
    const answered = await previewTakeBack(versionId, kind, itemId);
    setLoad(answered);
    // 能拿回的牵连缺省勾上（作者自己取消才不带）；那一份里也没有的不能勾。
    if (answered.ok) setTicked(new Set(answered.value.needs.filter((need) => need.available).map((need) => `${need.kind}:${need.id}`)));
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 换一样才重读
  }, [versionId, kind, itemId]);

  const preview = load !== null && load.ok ? load.value : null;
  const blocked = session?.writeLocked === true ? lock.step("恢复") : askBlocked;
  const allTicked = preview !== null && preview.needs.every((need) => ticked.has(`${need.kind}:${need.id}`));
  const canGo = preview !== null && preview.canTakeBack && preview.action !== "none" && allTicked && !busy && blocked === null;

  const go = async () => {
    if (preview === null || !canGo || session === null) return;
    const stopped = askBlockedNow("恢复");
    if (stopped !== null) {
      setNote(stopped);
      return;
    }
    setBusy(true);
    setNote(null);
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      setBusy(false);
      setNote(blockedBefore("恢复"));
      return;
    }
    const also = preview.needs.filter((need) => ticked.has(`${need.kind}:${need.id}`)).map((need) => ({ kind: need.kind, id: need.id }));
    const outcome = await takeBack(versionId, kind, itemId, also);
    if (outcome.kind === "done") {
      await session.reloadWork();
      setBusy(false);
      onDone(takenBackLine(preview.name, also.length));
      return;
    }
    // 回 200 却读不懂回包（BASECHECK F5）：后端多半已经拿回了，照成功那样整份重读（同「只拿回这一章」那一处）。
    if (outcome.kind === "failed" && outcome.failure.kind === "invalid_response") await session.reloadWork();
    setBusy(false);
    if (outcome.kind === "needsMore") {
      // 后端那句只是原因（be 1b266ff，CONTROL 11-12：前缀一律前端加），同拿不回那一路「恢复失败：{原因}」。
      setNote(failedLine(TAKE_BACK_FAILED, outcome.detail));
      await refresh();
      return;
    }
    setNote(actionFailedLine(TAKE_BACK_FAILED, outcome.failure));
  };

  return createPortal(
    <div className={`fixed inset-0 ${LAYER.confirm} grid place-items-center bg-(color:--c-172c2a)/35 p-6`} onClick={() => !busy && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TAKE_BACK_ITEM}
        data-take-back-dialog=""
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[80vh] w-[560px] max-w-full flex-col rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl"
      >
        <div className="border-b border-(color:--c-e6ddd2) px-6 py-4">
          <div className="font-serif text-[15px] font-semibold text-(color:--c-273331)">{TAKE_BACK_ITEM}</div>
          {preview !== null && <p data-take-back-action="" className="mt-1 text-[13px] leading-6 text-(color:--c-5c554e)">{takeBackActionLine(preview)}</p>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {load === null && <p className="text-[13px] text-(color:--c-a0958a)">正在预览…</p>}
          {load !== null && !load.ok && <p className="text-[13px] text-(color:--c-9a5a00)">{failedLine("预览失败：", reasonOf(load.failure))}</p>}
          {preview !== null && preview.action !== "none" && <DetailFields detail={preview.detail} />}
          {preview !== null && preview.needs.length > 0 && (
            <div data-take-back-needs="" className="mt-4 rounded-lg border border-(color:--c-ece5dc) bg-white/60 px-3 py-2">
              <p className="text-[12px] text-(color:--c-8d8277)">{NEEDS_HEAD}</p>
              {preview.needs.map((need) => {
                const key = `${need.kind}:${need.id}`;
                return (
                  <label key={key} className="mt-1 flex items-start gap-2 text-[13px] leading-6 text-(color:--c-3f3934)">
                    <input
                      type="checkbox"
                      className="mt-1.5"
                      disabled={!need.available}
                      checked={ticked.has(key)}
                      onChange={() =>
                        setTicked((was) => {
                          const next = new Set(was);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return next;
                        })
                      }
                    />
                    <span>
                      「{need.name}」
                      <span className="ml-1 text-[12px] text-(color:--c-8d8277)">{need.available ? need.why : needUnavailable(need)}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          {preview !== null && !preview.canTakeBack && preview.why !== null && (
            <p data-take-back-why="" className="mt-4 text-[13px] leading-6 text-(color:--c-9a5a00)">
              {/* 预览就看得出拿不回：照时间线拿不回那一行的写法「无法恢复：{原因}」（后端 `why` 只放原因）。 */}
              {failedLine(CANNOT_TAKE_BACK_PREFIX, preview.why)}
            </p>
          )}
          {note !== null && (
            <p role="status" data-take-back-note="" className="mt-4 text-[13px] leading-6 text-(color:--c-9a5a00)">
              {note}
            </p>
          )}
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-(color:--c-e6ddd2) px-6 py-3">
          {blocked !== null && <span className="mr-auto text-[12px] leading-5 text-(color:--c-a1968b)">{blocked}</span>}
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          <button
            type="button"
            data-take-back-run=""
            disabled={!canGo}
            onClick={() => void go()}
            className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8)"
          >
            {busy ? TAKING_BACK : TAKE_BACK_ITEM}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
