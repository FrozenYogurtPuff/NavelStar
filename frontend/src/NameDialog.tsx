import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { imeComposing } from "./ime";
import { LAYER } from "./layers";
import { focusables, trapTarget } from "./settings/focusTrap";

/**
 * 起一个名字的小窗：一格输入，「取消 / 确认」两颗。
 *
 * 从「+ 新增卷」那个窗（`VariantAWrite.tsx` 的 `NewVolumeDialog`，129）里**原样拆出来**的，给书架
 * 最后一格「新建作品」（136，`packages/PackageRoster.tsx` 的 `NewPackageDialog`）共用——调度端 136：
 * 「照 129 那个『+ 新增卷』弹窗的样子和键盘行为」。长相和键盘只有这一份；两个调用方各自只给：这个窗
 * 叫什么、那一格叫什么、名字有什么毛病、确认之后交出去的是什么。
 *
 * **不是第三种长相。** 仓库里的弹窗是两族，这里两族各照一半，一样都没新造（这段话原来写在
 * `NewVolumeDialog` 头上，随外壳一起搬过来）：
 *
 * - **外壳和键盘照 `SettingsModal`**：`createPortal` 到 `document.body`、`fixed inset-0` 那层
 *   遮罩（点遮罩 = 取消）、`role="dialog"` + `aria-modal`、打开时焦点搬进来（落在那一格上）、
 *   关掉时原样还给开框的那颗按钮、Esc 关、Tab 圈在框里——圈的是 `settings/focusTrap.ts` 那两个
 *   函数，同一份。
 * - **卡片和按钮照 `ExistenceHost` / `PackagePanel` 那几个确认框**：`w-[420px]` 的 `rounded-2xl`
 *   白卡、右下角「取消 / 确认」两颗，按钮的 class 一个都没改（不是红的——这一下不毁任何东西，
 *   同 `PackagePanel` 的 `SwitchConfirmDialog` 那句理由）。
 *
 * 为什么不整个照那几个确认框：它们没有键盘那一半（没有 Esc、焦点不搬进来），而这一个框里有一个
 * 要打字的输入框——作者点完开框的那颗按钮，手该直接落在名字上。
 *
 * 回车确认、按不下去时回车也不算数；输入法正在拼字的那一下回车是在选候选词，不是确认。
 */
export function NameDialog({
  title,
  explanation,
  fieldLabel,
  placeholder,
  confirmLabel = "确认",
  problem,
  showProblem = false,
  busy = false,
  onCancel,
  onConfirm,
}: {
  /** 窗的抬头，也是它说给读屏听的名字。 */
  title: string;
  /** 抬头底下一句说明。不给就没有。 */
  explanation?: string;
  /** 那一格说给读屏听的名字。 */
  fieldLabel: string;
  placeholder?: string;
  confirmLabel?: string;
  /** 这个名字当场看得出的毛病；`null` 就是能确认。空名也由它说——空名按不下去。 */
  problem: (value: string) => string | null;
  /**
   * 把毛病那一句摆在框底下吗。卷名那个窗从来不摆（空名按不下去就够了，它今天也只有这一条毛病）；
   * 作品名那个摆，说的就是 `packageNameProblem` 那一句（斜杠、点号开头、自己写了后缀……）。
   */
  showProblem?: boolean;
  /** 确认之后正在忙（比如正在新建）：确认按不下去，免得连按两下。 */
  busy?: boolean;
  onCancel: () => void;
  /** **原样**交出去，不 trim——要不要 trim 是调用方的事（卷名 trim，作品名不 trim，见各自那一格）。 */
  onConfirm: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trouble = problem(value);
  const ready = trouble === null && !busy;
  const confirm = () => {
    if (!ready) return;
    onConfirm(value);
  };

  // 打开时焦点落在那一格上，关掉时还给开框的那颗按钮。`isConnected` 那一道同 `SettingsModal`。
  useEffect(() => {
    const opener = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // Esc 与 Tab，挂在 `document` 上——理由同 `SettingsModal`：焦点不在框里的那一刻最需要它们。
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
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">{title}</div>
        {explanation !== undefined && (
          <p className="mt-1 text-[13px] leading-6 text-(color:--c-6b6058)">{explanation}</p>
        )}
        <input
          ref={inputRef}
          aria-label={fieldLabel}
          value={value}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // 输入法正在拼字的那一下回车是在选候选词，不是确认（同协作输入框那一条）。~~只认 `isComposing`~~：Safari 选字确认那一下
            // 只剩 keyCode 229，见 `ime.ts`。
            if (imeComposing(event)) return;
            event.preventDefault();
            confirm();
          }}
          className="mt-4 w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[14px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b4a99e) focus:border-(color:--c-b99a6f)"
        />
        {showProblem && trouble !== null && (
          <p className="mt-2 text-[12px] leading-5 text-(color:--c-a1968b)">{trouble}</p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={confirm}
            className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c) disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
