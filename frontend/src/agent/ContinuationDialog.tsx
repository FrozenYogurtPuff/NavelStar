import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";
import { focusables, trapTarget } from "../settings/focusTrap";

/**
 * 「这一句接着当前这条说，还是另开一条？」
 *
 * 作者 ⑤ 的原话：「若当前处于某对话，上一条chat选区不在本章，且两条对话时间跨度大于超时时间，
 * **弹出对话框询问本次是继续在当前对话还是创建新对话**。」只在设置里那个开关**关着**时才走到
 * 这里（开着 = 直接开新的，不问）。
 *
 * **不造第三种弹窗**（`NameDialog.tsx` 抬头把仓库里那两族写清楚了）：
 *
 * - **长相**照 `ExistenceHost` 那个确认框：`role="dialog"` + `aria-modal` + 遮罩，`w-[420px]` 的
 *   `rounded-2xl` 白卡，右下角两颗。主键**不是红的**——这一下不毁任何东西（同 `PackagePanel` 的
 *   `SwitchConfirmDialog`）。
 * - **键盘**照 `NameDialog` / `SettingsModal`：Esc 关、打开时焦点搬进来、关掉时原样还给开框那处、
 *   Tab 圈在框里，圈的是 `settings/focusTrap.ts` 那两个函数、同一份。`ExistenceHost` 那个框没有
 *   键盘这一半，所以只照它的长相、不照它的键盘。
 *
 * **两颗按钮的字是作者自己那一句里的词**：「继续在当前对话」「创建新对话」。~~「接着这条说」
 * 「＋ 新对话」~~——前者随只读那一层一起从产品里删掉了（⑤-3a），拿一个屏幕上已经不存在的词
 * 当按钮名正是 D67 要避免的事。
 *
 * **取消没有按钮**：Esc / 点遮罩，同 `NameDialog` 那族。取消之后那句话还在输入框里——靠的是
 * 「没兑现 `true` 就不清框」那条现成的规矩（`CollabThread` 的 `Composer.submit`），不是这里把它
 * 放回去。
 */

export type ContinuationAnswer = "continue" | "new" | "cancel";

export function ContinuationDialog({
  lastChapterName,
  chapterName,
  when,
  onAnswer,
}: {
  /** 这条对话上一次说的那一章；认不出（章删了）时调用方给 `已删除的章`。 */
  lastChapterName: string;
  /** 这一句落在哪一章。 */
  chapterName: string;
  /** 距上一次多久（`relativeTime` 的结果）；`null` = 读不出来，那半句整个不说，不编一个时间。 */
  when: string | null;
  onAnswer: (answer: ContinuationAnswer) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  // 打开时焦点搬进来，关掉时**原样**还给开框的那处。`isConnected` 那一道同 `SettingsModal`：
  // 开框的控件可能在框开着的时候被卸掉，往一个脱离文档的节点 `focus()` 是无声的空操作。
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog !== null) (focusables(dialog)[0] ?? dialog).focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // Esc 与 Tab，**挂在 `document` 上**：焦点有可能不在框里（点了遮罩），而那正是最需要它们的
  // 时刻——挂在框上的监听器那一刻收不到任何按键。理由同 `SettingsModal`。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onAnswer("cancel");
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onAnswer]);

  return createPortal(
    <div
      className={`fixed inset-0 ${LAYER.confirm} grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]`}
      onClick={() => onAnswer("cancel")}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="接着哪条对话"
        tabIndex={-1}
        className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-[14px] leading-6 text-[#3f3934]">
          这条对话上一次说的是〈{lastChapterName}〉{when === null ? "" : `，${when}`}。这一句在〈
          {chapterName}〉，要继续在当前对话，还是创建新对话？
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => onAnswer("continue")}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            继续在当前对话
          </button>
          <button
            type="button"
            onClick={() => onAnswer("new")}
            className="rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition hover:bg-[#22403c]"
          >
            创建新对话
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
