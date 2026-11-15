/**
 * 协作标签上两种「这一页不是对话」的说明（第二期，单子 order-tabs 5.1；`design-2.md`「同一时间只有一条对话在跑」）。
 *
 * 协作那一格只挂一份（`CollabDock`），同一时间只跑一条对话（后端 collab 本来就有 `global_lock`）。所以有两种时候，一个协作标签画的不是那一格：
 * - **正在回答时切到了别的对话**（`CollabWaitingPage`，画在协作那一格里）：换一条就要换 `CollabThread` 的 `key`，正在回答的那一轮会被停掉。
 *   CONTROL 11-16：要说清楚为什么现在不能说、什么时候能接着说，别只把输入框灰掉——那条对话的标题 +「另一条对话正在回答，回答完就能接着说」+
 *   「切到正在回答的那一条」；回答完这一页自动接上那一条（`CollabTab` 那个「标签 → 协作那一格」的 effect）。~~只读看得到那一条的内容~~：
 *   没有只读看一条对话的那一层（作者 2026-09-16：只读那一层「去掉吧」，`CollabTab` 交给目录的 `onEnter` 头上）。
 * - **两组当前都是协作标签**（`CollabElsewherePage`，画在不活的那一组里）：协作那一格挂在刚操作的那一组；这一组说一句 +「在这边看」（点了这一组变成刚操作的，
 *   那一格挪过来）。
 */

const BUTTON =
  "rounded-md border border-[#e4ddd5] bg-white px-3 py-1.5 text-[13px] text-[#514840] transition hover:border-[#c69745]";

export function CollabWaitingPage({ title, onSwitch }: { title: string; onSwitch: (() => void) | null }) {
  return (
    <div data-collab-waiting="" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="w-full truncate text-[14px] font-medium text-[#3f4844]" title={title}>
        {title}
      </p>
      <p className="text-[13px] text-[#8d8277]">另一条对话正在回答，回答完就能接着说</p>
      {onSwitch !== null && (
        <button type="button" onClick={onSwitch} className={BUTTON}>
          切到正在回答的那一条
        </button>
      )}
    </div>
  );
}

export function CollabElsewherePage({ title, onHere }: { title: string; onHere: () => void }) {
  return (
    <div data-collab-elsewhere="" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="w-full truncate text-[14px] font-medium text-[#3f4844]" title={title}>
        {title}
      </p>
      <p className="text-[13px] text-[#8d8277]">协作正在另一边显示</p>
      <button type="button" onClick={onHere} className={BUTTON}>
        在这边看
      </button>
    </div>
  );
}
