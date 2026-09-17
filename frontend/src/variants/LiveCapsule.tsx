import { useSession } from "../session";

/**
 * live mode 那枚 navigation 胶囊：**第几处 · 上一处 / 下一处 · 退出**。
 *
 * 作者原话（prd「作者补答」）：「上面有个navigation的胶囊toast，在livemode的时候会
 * 显示，可以在这里点击前进后退，或者退出livemode。」
 *
 * ## 三个数一个都不在这里算
 *
 * 「第 n / N 处」走 `livePosition`，「还有 N 处没看」走 `liveUnseenCount`，两句都是
 * `liveMode.ts` 现成的读数（会话那一层把它们并成 `session.liveNav` 递过来）。这里**不
 * 拿数组下标当处数**：队列中途会插人、作者处理掉的那几条照旧占着位置，下标和作者看到的
 * 「第几处」一旦分家，胶囊就会在他眼皮底下跳一格。
 *
 * ## 它摆在哪
 *
 * 和底部协作栏同一层（`CollabDock` 那个 `relative h-full` 的根），横向铺的也是同一列
 * ——左边让开结构树、右边让开侧栏，里面再 `mx-auto` 居中。两条浮层对齐同一列，切页、
 * 收起底栏都不会让它跳。外面那层 `pointer-events-none`，吃点击的只有白胶囊自己：正文
 * 最上面那几行不该因为它浮在上面就点不着。
 *
 * ## 退出是两件不同的事
 *
 * 这里的「退出 live mode」关的是**整个 live**（`liveExit`）：收掉 diff、解锁、回普通
 * 模式，之后点侧栏的卡照旧是今天那样的单条预览。右栏抬头那条横幅上的「退出预览」关的
 * 是**手上这一条**（`clearChangePreview`），live 还开着，队列里没看过的照旧排着。两颗
 * 按钮不同名，也不是同一件事，所以都留着。
 */
export function LiveCapsule() {
  const session = useSession();
  const nav = session.liveNav;
  if (!session.liveEnabled || nav === null) return null;

  return (
    <div className="pointer-events-none absolute left-[232px] right-[316px] top-0 z-30">
      <div className="mx-auto flex max-w-[760px] justify-center px-14 pt-3">
        <div
          data-live-capsule=""
          role="group"
          aria-label="live mode 导航"
          className="pointer-events-auto flex items-center gap-1 rounded-full border border-[#e2d9cd] bg-white/95 px-2 py-1 text-[13px] text-[#6b6157] shadow-[0_10px_28px_rgba(73,58,43,0.18)] backdrop-blur"
        >
          <span className="px-2 tabular-nums text-[#4d4540]">
            {/*
              没有正在看的那一处时（作者走开了、或者手上这一条刚处理完）`at` 是 0：
              这时候说「第 0 / 3 处」是句读不通的话，只报总数。
            */}
            {nav.at === 0 ? `共 ${nav.total} 处` : `第 ${nav.at} / ${nav.total} 处`}
          </span>
          <StepButton label="上一处" glyph="‹" onClick={() => session.liveStep(-1)} />
          <StepButton label="下一处" glyph="›" onClick={() => session.liveStep(1)} />
          {nav.unseen > 0 && (
            <span className="px-2 text-[12px] text-[#a0958a]">
              还有 {nav.unseen} 处没看
            </span>
          )}
          <button
            type="button"
            onClick={session.liveExit}
            className="ml-1 rounded-full bg-[#f2eee8] px-3 py-1 text-[12px] text-[#5a5149] transition-colors hover:bg-[#e8e1d9]"
          >
            退出 live mode
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 前进 / 后退那两颗。
 *
 * **按到头也照样按得下去**，不置灰：按下去算作者接管了本轮（`liveMode.ts` 的 `stepped`
 * 抬头——哪怕这一下没地方可去）。置灰会把那件事悄悄吞掉，作者再也没法用这两颗按钮告诉
 * live「别抢我的屏幕了」。
 */
function StepButton({
  label,
  glyph,
  onClick,
}: {
  label: string;
  glyph: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-6 w-6 place-items-center rounded-full text-[15px] text-[#8d8278] transition-colors hover:bg-[#f2eee8] hover:text-[#5a5149]"
    >
      {glyph}
    </button>
  );
}
