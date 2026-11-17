import { createPortal } from "react-dom";
import { LAYER } from "../layers";
import { RETRY_SAVE_ACTION } from "./library";

/**
 * 离开这一部——「退出作品」或者在「作品包」里切到另一部——碰到还没存完时的那两样：等着的那一层，
 * 和停下时那一句。
 *
 * 作者 2026-09-12：两件事「都改成『等存完再走』」（「切换作品也和退出一样：没存完就显示『正在
 * 保存…』，存完自动切过去；存失败就停下、留在这本书里。」）。所以这两处的判断是同一个
 * （`library.ts` 的 `leaveGate`），长相也是同一份，放在这里；两处各写一份，改一处另一处就走样。
 */

/**
 * 还有改动在保存：盖住、挡住手，等链见底。
 *
 * `contained`：画在所在那个定位盒子里（「作品包」对话框里那一层，和它的确认框同一个办法），不给
 * 就盖满整个窗口（退出——那一下要离开的是整本书）。
 */
export function LeaveSavingOverlay({
  message,
  contained = false,
}: {
  message: string;
  contained?: boolean;
}) {
  const layer = (
    <div
      role="status"
      aria-live="polite"
      className={`${
        contained ? "absolute z-20" : `fixed ${LAYER.confirm}`
      } inset-0 grid place-items-center bg-(color:--c-172c2a)/35 backdrop-blur-[2px]`}
    >
      <div className="rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) px-6 py-4 text-[14px] text-(color:--c-3f3934) shadow-2xl">
        {message}
      </div>
    </div>
  );
  return contained ? layer : createPortal(layer, document.body);
}

/**
 * 保存失败、被拦下了：一句为什么，一颗「重试保存」，一颗「知道了」。
 *
 * **「重试保存」走的就是失败横条上那一颗的同一个 `session.retryWrite`**（`VariantA` 的
 * `WriteErrorNotice`），不另写一条：作者要是之前点掉了那条横条上的「知道了」，这里是他手边唯一
 * 一颗重试（调度端 135 报的那个死角）。
 *
 * 按了重试**不自动接着退出 / 切换**：存好之后这一句自己消失（调用方只在保存状态还是 `error`
 * 时画它），作者看见存好了再自己点一次。
 *
 * 第三个用它的地方（145-FE）：发起协作时写入没存上、这一句先不发——协作输入框上面那一句
 * （`agent/CollabThread.tsx` 的 `UNSAVED_BEFORE_ASK`）。同一个方向（「等存完再走」）、同一颗重试、同一个
 * 「存好了自己消失」，所以是同一个组件，不另写一份。
 */
export function LeaveBlockedNotice({
  message,
  retryWrite,
  onDismiss,
  className = "",
}: {
  message: string;
  retryWrite: (() => void) | null;
  onDismiss: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={`flex shrink-0 items-start gap-3 rounded-xl border border-(color:--c-e0c0b6) bg-(color:--c-fbf0ec) px-4 py-3 ${className}`}
    >
      <span className="flex-1 text-[13px] leading-6 text-(color:--c-8f4a3c)">{message}</span>
      {retryWrite !== null && (
        <button
          type="button"
          onClick={retryWrite}
          className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-(color:--c-a4685c) transition hover:bg-(color:--c-f2e0da)"
        >
          {RETRY_SAVE_ACTION}
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-(color:--c-a4685c) transition hover:bg-(color:--c-f2e0da)"
      >
        知道了
      </button>
    </div>
  );
}
