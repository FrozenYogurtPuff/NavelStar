import { useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AppChangelog } from "./api/appVersion";
import { LAYER } from "./layers";
import { ReleaseNotes } from "./settings/AboutPanel";
import { focusables, trapTarget } from "./settings/focusTrap";
import { ABOUT_NOTES_TITLE, ABOUT_VERSION_LABEL, aboutVersionText } from "./settings/panel";
import { Glyph } from "./ui";

/**
 * 升级提示上点「看看改了什么」开的框（EXP-BATCH46 第 2 条，作者 12-08 批）：这一版的更新说明，和设置里「关于」那一页同一份、同一个长相
 * （`ReleaseNotes`，协作栏那套 Markdown）。作者点了才开，所以是一个普通的框：Esc、点框外、右上角 × 关；开时焦点进来、关时还给「看看改了什么」那颗
 * （同 `SettingsModal` 的做法：Tab 绕在框里）。关了提示卡还在，作者照旧点「知道了」才记成看过。
 *
 * 关时还给谁由打开它的那一方交进来（`returnFocusTo`）：Safari 点按钮不给按钮焦点，开框那一刻的 `document.activeElement` 是 body，靠它还不回去。
 */
export function ReleaseNotesDialog({
  notes,
  onClose,
  returnFocusTo,
}: {
  notes: AppChangelog;
  onClose: () => void;
  returnFocusTo: RefObject<HTMLElement | null>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const back = returnFocusTo;
    const dialog = dialogRef.current;
    if (dialog !== null) (focusables(dialog)[0] ?? dialog).focus();
    return () => {
      const opener = back.current;
      if (opener !== null && opener.isConnected) opener.focus();
    };
  }, [returnFocusTo]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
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
  }, [onClose]);

  return createPortal(
    <div className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6`} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={ABOUT_NOTES_TITLE}
        tabIndex={-1}
        data-release-notes-dialog=""
        className="flex max-h-full w-[560px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="min-w-0">
            <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">{ABOUT_NOTES_TITLE}</div>
            <div className="mt-0.5 break-all text-[12px] text-(color:--c-978c82)">
              {ABOUT_VERSION_LABEL} {aboutVersionText(notes.version)}
            </div>
          </div>
          <button
            type="button"
            aria-label={`关闭${ABOUT_NOTES_TITLE}`}
            onClick={onClose}
            className="shrink-0 rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <ReleaseNotes text={notes.changelog} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
