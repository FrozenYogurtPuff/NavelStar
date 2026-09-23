import { useState } from "react";
import { FAMILY_GLYPH, STATUS_DOT } from "../agent/ChangeListPanel";
import { kindBadges } from "../changeList";
import { useSession, type LiveProgressRow } from "../session";
import { STATUS_WORD, type CardStatus } from "../statusWords";
import { DrawerCaret, Glyph } from "../ui";

/**
 * live mode 进度面板（作者 2026-09-23：「现在在上下文下方添加一个live mode面板的section，提供进入live mode后，当前进度、待处理数量
 * 等情况整理」）。
 *
 * 挂在协作格抬头下面那一格里、「上下文」卡紧下面（`CollabPane` 的 `nextRound`，同样不随对话滚），样子照「上下文」那一格：同一个框、
 * 同一种抬头、同一颗朝下 / 朝上的箭头，可以收起。live mode 在设置里关着时整格不画——那时候没有预览可进。
 *
 * - **不在预览时**：「待处理 N 条」+「进入 live mode」（此刻算队列、落在第一条上，`session.liveEnter`）。N 就是进入预览会排进队列的
 *   那几条（`session.livePending`，和算队列同一份：失败的、定位不住的不在里面），N = 0 时写「没有待处理的提议」、不摆按钮。
 * - **在预览时**（和胶囊同一个条件）：「第 i / N 处」、这一次预览里的「待处理 X · 已采纳 Y · 已拒绝 Z · 失败 W」、队列一格一行（提议
 *   类型的图标 + 标题 + 状态点，胶囊停着的那一行亮着）。点一行 = 胶囊跳到那一处：走胶囊「上一处 / 下一处」那一步（`liveStep`），隔几处
 *   走几步，不另写一条跳转。
 *
 * 数都从会话读——「第 i / N 处」就是胶囊上那一格（`liveNav`），各档的数从 `liveProgress` 一格一格数（状态走 `liveSlotStatus`，胶囊上
 * 那一句也读它），这里不另算一份。
 */
export function LiveProgressCard() {
  const session = useSession();
  const [open, setOpen] = useState(true);
  if (!session.liveEnabled) return null;
  const nav = session.liveNav;
  const rows = session.liveProgress;
  const pending = session.livePending;
  const previewing = session.liveActive && nav !== null && rows !== null;
  // 同胶囊：光标没停在哪一处（`at` 是 0）时只报总数，「第 0 / N 处」读不通。
  const where = nav === null ? null : nav.at === 0 ? `共 ${nav.total} 处` : `第 ${nav.at} / ${nav.total} 处`;
  const summary = previewing ? where : pending === 0 ? "没有待处理的提议" : `待处理 ${pending} 条`;

  return (
    <section
      data-live-panel=""
      aria-label="live mode 进度"
      className="mt-2 rounded-xl border border-[#e4d9cb] bg-[#fbf8f3]"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left transition hover:bg-white/70"
      >
        {/* 收着时抬头上带一句现在的样子（同「上下文 · N 项」那一格：收起来也看得出个大概）。 */}
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[#5b5047]">
          live mode{!open && summary !== null ? ` · ${summary}` : ""}
        </span>
        <DrawerCaret open={open} className="text-[11px] text-[#a79b8d]" />
      </button>
      {open && (
        <div className="border-t border-[#ece3d8] px-3 pb-3 pt-2">
          {previewing ? (
            <Progress
              where={where ?? ""}
              rows={rows}
              // 胶囊停着第 `at` 处（从 1 数），光标是 `at - 1`；没停在哪一处时是 -1。点第 `index` 行就走这么多步。
              onJump={(index) => session.liveStep(index - (nav.at - 1))}
            />
          ) : pending === 0 ? (
            <p data-live-panel-idle="" className="text-[12px] leading-5 text-[#81766d]">
              没有待处理的提议
            </p>
          ) : (
            <div className="flex items-center gap-2">
              <p data-live-panel-idle="" className="min-w-0 flex-1 text-[12px] leading-5 text-[#5a5149]">
                待处理 {pending} 条
              </p>
              <button
                type="button"
                onClick={session.liveEnter}
                className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
              >
                进入 live mode
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** 四个数（CONTROL 2026-09-23 P4 点名的那四档）总是摆；另外三档这一次里有才摆。 */
const ALWAYS: readonly CardStatus[] = ["pending", "adopted", "rejected", "failed"];
const SOMETIMES: readonly CardStatus[] = ["superseded", "stale", "reverted"];

function Progress({
  where,
  rows,
  onJump,
}: {
  where: string;
  rows: readonly LiveProgressRow[];
  onJump: (index: number) => void;
}) {
  const count = (status: CardStatus) => rows.filter((row) => row.status === status).length;
  const shown = [...ALWAYS, ...SOMETIMES.filter((status) => count(status) > 0)];
  return (
    <>
      <p data-live-panel-position="" className="text-[13px] font-medium leading-6 text-[#3f4844]">
        {where}
      </p>
      <p data-live-panel-counts="" className="text-[12px] leading-5 text-[#81766d]">
        {shown.map((status) => `${STATUS_WORD[status]} ${count(status)}`).join(" · ")}
      </p>
      <ol data-live-queue="" className="mt-2 max-h-56 space-y-0.5 overflow-y-auto">
        {rows.map((row, index) => {
          const badges = row.face === null ? null : kindBadges(row.face.kind);
          return (
            <li key={row.itemId}>
              <button
                type="button"
                data-live-queue-row={row.itemId}
                data-live-queue-family={badges?.family}
                aria-current={row.current ? "step" : undefined}
                /*
                  状态说在名字里，不写成一段字：侧栏里「已采纳」「待处理」这些词卡上本来就有（状态 badge），这里再摆一份字，按字找的
                  地方（读屏跳读、测试、e2e）就会找到两处。
                */
                aria-label={`${row.face?.title ?? ""} · ${STATUS_WORD[row.status]}`}
                onClick={() => onJump(index)}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] leading-5 transition ${
                  row.current ? "bg-[#f3e6cf] text-[#3f3934]" : "text-[#5a5149] hover:bg-[#f1ebe2]"
                }`}
              >
                <span className="flex w-4 shrink-0 justify-center text-[#8b7355]">
                  {badges !== null && <Glyph name={FAMILY_GLYPH[badges.family]} className="text-[11px]" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{row.face?.title ?? ""}</span>
                <span
                  aria-hidden="true"
                  data-live-queue-status={row.status}
                  title={STATUS_WORD[row.status]}
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[row.status]}`}
                />
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}
