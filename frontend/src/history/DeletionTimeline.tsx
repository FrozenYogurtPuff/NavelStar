import { useState, type ReactNode } from "react";
import {
  ALREADY_RESTORED,
  CANNOT_RESTORE_NOW,
  CANNOT_RESTORE_PREFIX,
  DEPENDENCY_UNRESTORABLE,
  RESTORE_BATCH,
  RESTORE_DELETION,
  RESTORING_DELETION,
  batchRestoreHint,
  isBatchDeletion,
  DEPENDS_ON_HEAD,
  carriedLine,
  deletedLine,
  deletionByLine,
  deletionTitle,
  dependenciesOf,
  restoreWithDependencies,
  type TimelineDeletion,
} from "./timeline";
import { clockLabel, failedLine, rowClock } from "./versions";

/**
 * 时间线上的删除那一种（单 31 第一步；话在 `timeline.ts`）：列表里一行、右边的详情。
 * 一行：「已删除 · 章「青绫纸」」、几点几分、谁删的；拿回过的标「已拿回」。
 * 详情：删了什么、连带删掉了什么、谁删的（AI 提议、你采纳的说是哪一条对话）、「拿回」或者拿不回的那一句。
 */
export function DeletionRow({
  entry,
  selected,
  onPick,
}: {
  entry: TimelineDeletion;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <div
      role="option"
      aria-selected={selected}
      data-deletion-id={entry.tombstoneId}
      onClick={onPick}
      className={`mx-2 mb-1 block rounded-lg px-2.5 py-2 transition ${selected ? "bg-white ring-1 ring-(color:--c-e6d8c2)" : "cursor-pointer hover:bg-white/70"}`}
    >
      <span className="flex items-center gap-2">
        {/* 同存档那一行只写钟点（`rowClock`）：日期在这一段的抬头上（单 copy-pass A 段第 5 条，~~`clockLabel`「今天 02:10」，窄栏里折成两行~~）。 */}
        <span className="w-10 shrink-0 text-[12px] tabular-nums text-(color:--c-a1968b)">{rowClock(entry.at)}</span>
        <span data-row-title className="min-w-0 truncate text-[13px] text-(color:--c-3f3934)">
          <span className="text-(color:--c-a66060)">已删除</span> · {deletionTitle(entry)}
        </span>
        {entry.restoredAt !== null ? (
          <span className="shrink-0 rounded bg-(color:--c-e8f0e6) px-1.5 text-[11px] text-(color:--c-4f6b4a)">{ALREADY_RESTORED}</span>
        ) : entry.by === "proposal" ? (
          <span className="shrink-0 rounded bg-(color:--c-f0ece6) px-1.5 text-[11px] text-(color:--c-8d8277)">AI 提议</span>
        ) : null}
      </span>
    </div>
  );
}

export function DeletionDetail({
  entry,
  now,
  busy,
  blocked,
  onRestore,
}: {
  entry: TimelineDeletion;
  now: Date;
  busy: boolean;
  /** 这一刻拿不回的原因（画着 AI 影子、回答中、全自动在跑）；能拿回是 `null`。 */
  blocked: ReactNode | null;
  /** 拿回：`dependencies` 是作者勾上的那几条依赖（墓碑 id，按列出来的先后），先拿回它们、再拿回这一条。 */
  onRestore: (dependencies: readonly string[]) => void;
}) {
  // 一批那一条两行：自己删的（「删除：3 章（…）」）在上、连带删的在下；单个删除只有连带那一行（删的是什么在标题里）。
  const deleted = deletedLine(entry.deleted);
  const carried = carriedLine(entry.carried);
  /*
    拿不回是因为依赖也被删了（`dependsOn`，CONTROL 11-11）：列出来让作者勾，能拿回的缺省勾上；勾齐了「拿回所选的 N 项和这一条」按顺序拿回。
    依赖自己拿不回的不能勾（那就说不清这一条能不能回来），照后端那一句说。
  */
  const dependencies = dependenciesOf(entry);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(dependencies.filter((one) => one.restorable).map((one) => one.tombstoneId)));
  const pending = entry.restoredAt === null && !entry.restorable && dependencies.length > 0;
  const allTicked = dependencies.every((one) => ticked.has(one.tombstoneId));
  const proposal = entry.by === "proposal";
  // AI 删的那一条：拿回就是提议卡上那颗「撤回」（`restorable` 照后端那一份；通用口子 409 adopted_proposal 不走）。
  const canRestore = entry.restoredAt === null && entry.restorable;
  return (
    <div data-deletion-detail={entry.tombstoneId} className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-serif text-[20px] font-semibold text-(color:--c-273331)">{deletionTitle(entry)}</h3>
        <span className="rounded bg-(color:--c-f6e3df) px-1.5 text-[12px] text-(color:--c-9a5b4f)">已删除</span>
      </div>
      <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">
        {clockLabel(entry.at, now)} · {deletionByLine(entry)}
      </p>
      {(deleted !== null || carried !== null) && (
        <div className="mt-4 text-[13px] leading-6 text-(color:--c-5c554e)">
          {deleted !== null && <p data-deletion-deleted="">{deleted}</p>}
          {carried !== null && <p data-deletion-carried="">{carried}</p>}
        </div>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        {entry.restoredAt !== null ? (
          <p data-deletion-restored="" className="text-[13px] text-(color:--c-4f6b4a)">
            {ALREADY_RESTORED}（{clockLabel(entry.restoredAt, now)}）
          </p>
        ) : canRestore ? (
          <>
            <button
              type="button"
              data-deletion-restore=""
              disabled={busy || blocked !== null}
              onClick={() => onRestore([])}
              className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8)"
            >
              {busy ? RESTORING_DELETION : isBatchDeletion(entry) ? RESTORE_BATCH : RESTORE_DELETION}
            </button>
            {proposal && <span className="text-[12px] text-(color:--c-8d8277)">与提议卡上的「撤回」相同</span>}
            {/* 一批（作者自己多选删的）：整批一起回来，按钮上写「撤回这一批」、旁边说回来的是哪些（CONTROL 11-24「按钮上的字要让作者看得出是整批回来」）。 */}
            {isBatchDeletion(entry) && (
              <span data-deletion-batch-hint="" className="text-[12px] text-(color:--c-8d8277)">
                {batchRestoreHint(entry.title)}
              </span>
            )}
            {blocked !== null && (typeof blocked === "string" ? <span className="text-[12px] leading-5 text-(color:--c-a1968b)">{blocked}</span> : blocked)}
          </>
        ) : (
          <div className="w-full">
            <p data-deletion-why="" className="text-[13px] leading-6 text-(color:--c-9a5a00)">
              {/* 后端那句只是原因（CONTROL 11-12：前缀一律前端加），这里说「无法撤回删除：{原因}」；后端没说为什么时那一句。 */}
              {entry.why === null ? CANNOT_RESTORE_NOW : failedLine(CANNOT_RESTORE_PREFIX, entry.why)}
            </p>
            {pending && (
              <div data-deletion-depends="" className="mt-3 rounded-lg border border-(color:--c-ece5dc) bg-white/60 px-3 py-2">
                <p className="text-[12px] text-(color:--c-8d8277)">{DEPENDS_ON_HEAD}</p>
                {dependencies.map((one) => (
                  <label key={one.tombstoneId} className="mt-1 flex items-center gap-2 text-[13px] text-(color:--c-3f3934)">
                    <input
                      type="checkbox"
                      disabled={!one.restorable}
                      checked={ticked.has(one.tombstoneId)}
                      onChange={() =>
                        setTicked((was) => {
                          const next = new Set(was);
                          if (next.has(one.tombstoneId)) next.delete(one.tombstoneId);
                          else next.add(one.tombstoneId);
                          return next;
                        })
                      }
                    />
                    {deletionTitle(one)}
                    {!one.restorable && <span className="text-[12px] text-(color:--c-a1968b)">{DEPENDENCY_UNRESTORABLE}</span>}
                  </label>
                ))}
                <button
                  type="button"
                  data-deletion-restore-with=""
                  disabled={busy || blocked !== null || !allTicked}
                  onClick={() => onRestore(dependencies.map((one) => one.tombstoneId))}
                  className="mt-2 rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8)"
                >
                  {busy ? RESTORING_DELETION : restoreWithDependencies(dependencies.length)}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
