import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";
import { focusables, trapTarget } from "../settings/focusTrap";

/**
 * 浮窗里删东西之前那一问：删笔记文件夹（CONTROL 定：连里面一起删，删之前弹确认、说清数目）、删笔记（卡上「删除」、目录笔记行的「···」
 * → 删除，两处都是这一个框）。长相照仓库里那几个确认框（`NameDialog` / `PackagePanel`）：盖住整页的遮罩、420 宽的白卡、右下角
 * 「取消 / 删除」。**不用 `window.confirm`**：那个框截不到图、也不能自己摆字号。
 *
 * 一打开焦点在「取消」上（这一下要毁东西，手滑的回车不该就是删）；Esc、点遮罩 = 取消；Tab 圈在框里；关掉之后焦点还给打开之前在的地方
 * （多半是正文）。
 */
export function ConfirmDeleteDialog({
  title,
  message,
  onCancel,
  onConfirm,
  confirmLabel = "删除",
  tone = "danger",
  busy = false,
  lines = false,
}: {
  /** 读屏名（「删除文件夹」「删除笔记」）。 */
  title: string;
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
  /** 右下角那颗动手的按钮上的字；删有值的字段那一问用「删掉」（C2 spec 的说法），缺省「删除」。 */
  confirmLabel?: string;
  /**
   * 那颗动手的按钮什么颜色：缺省红的（要毁东西）；`"plain"` 是深色、同 `NameDialog` 的确认——不毁东西、能撤回的那几问（和下一章合并，EXP-BATCH10 单 29）。
   */
  tone?: "danger" | "plain";
  /** 确认之后正在做（等它落定）：那颗按不下去，免得连按两下。 */
  busy?: boolean;
  /**
   * `message` 里的换行、行首缩进照摆，太长就在框里滚（「全部应用」一次删好几章那一问：标题、删了什么、「会受影响：」下面缩进两格的几行数，
   * 混着两类分两段，BATCHDELETE 第 0 步）。缺省照旧一段字。
   */
  lines?: boolean;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const messageId = useId();

  useEffect(() => {
    const opener = document.activeElement;
    cancelRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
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
  }, [onCancel]);

  return createPortal(
    <div
      data-confirm-delete=""
      className={`fixed inset-0 ${LAYER.confirm} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={messageId}
        tabIndex={-1}
        className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <p
          id={messageId}
          className={`text-[14px] leading-6 text-(color:--c-3f3934)${lines ? " max-h-[60vh] overflow-y-auto whitespace-pre-wrap" : ""}`}
        >
          {message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={
              tone === "plain"
                ? "rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c) disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
                : "rounded-lg bg-(color:--c-9b4f45) px-4 py-2 text-[13px] text-white transition hover:bg-(color:--c-86433a) disabled:cursor-not-allowed disabled:opacity-60"
            }
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
