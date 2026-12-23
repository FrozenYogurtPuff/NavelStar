import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";
import {
  fitManuscriptExportChoice,
  loadManuscriptExportChoice,
  MANUSCRIPT_EXPORT_ACTION,
  MANUSCRIPT_EXPORT_CONFIRM,
  MANUSCRIPT_EXPORT_FILES_NOTE,
  MANUSCRIPT_FILES_LABELS,
  MANUSCRIPT_FORMAT_LABELS,
  MANUSCRIPT_SCOPE_LABELS,
  manuscriptExportProblem,
  saveManuscriptExportChoice,
  type ExportVolumeRow,
  type ManuscriptExportChoice,
  type ManuscriptFiles,
  type ManuscriptFormat,
  type ManuscriptScope,
} from "../manuscriptExport";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";

/**
 * 「导出整书」那个小框（EXPORTUSE）：格式（TXT / Word）、范围（整本 / 选卷 / 第几章到第几章）、文件（一个 / 每章一个）。
 * 打开时是上次选的（这台电脑的浏览器里记着，`manuscriptExport.ts`），缺省 TXT、整本、一个文件。点「导出」先记下这一次选的、关框，
 * 导不导得成照旧由 `VariantA` 那一条去说（有改动没存成功不导，同原来那一道）。判断都在 `manuscriptExport.ts`，这里只画。
 */
export function ManuscriptExportDialog({
  volumes,
  chapterCount,
  onCancel,
  onExport,
}: {
  volumes: readonly ExportVolumeRow[];
  chapterCount: number;
  onCancel: () => void;
  onExport: (choice: ManuscriptExportChoice) => void;
}) {
  const [choice, setChoice] = useState<ManuscriptExportChoice>(() =>
    fitManuscriptExportChoice(loadManuscriptExportChoice(), volumes, chapterCount),
  );
  const [startText, setStartText] = useState(String(choice.start ?? 1));
  const [endText, setEndText] = useState(String(choice.end ?? chapterCount));
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog !== null) (focusables(dialog)[0] ?? dialog).focus();
    return () => {
      if (opener !== null && opener.isConnected) opener.focus();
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

  const problem = manuscriptExportProblem(choice, chapterCount);
  const set = (patch: Partial<ManuscriptExportChoice>) => setChoice((held) => ({ ...held, ...patch }));
  const number = (text: string): number | null => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null);

  return createPortal(
    <div className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6`} onClick={onCancel}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={MANUSCRIPT_EXPORT_ACTION}
        tabIndex={-1}
        data-manuscript-export-dialog=""
        className="flex max-h-full w-[440px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="font-serif text-[15px] font-semibold text-(color:--c-273331)">{MANUSCRIPT_EXPORT_ACTION}</div>
          <button
            type="button"
            aria-label={`关闭${MANUSCRIPT_EXPORT_ACTION}`}
            onClick={onCancel}
            className="shrink-0 rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          <Choices<ManuscriptFormat>
            label="格式"
            name="manuscript-export-format"
            value={choice.format}
            options={["txt", "docx"]}
            labels={MANUSCRIPT_FORMAT_LABELS}
            onChange={(format) => set({ format })}
          />
          <Choices<ManuscriptScope>
            label="范围"
            name="manuscript-export-scope"
            value={choice.scope}
            options={["all", "volumes", "range"]}
            labels={MANUSCRIPT_SCOPE_LABELS}
            disabled={(scope) => scope === "volumes" && volumes.length === 0}
            onChange={(scope) => set({ scope })}
          >
            {choice.scope === "volumes" && (
              <ul data-export-volumes="" className="mt-2 max-h-[200px] space-y-0.5 overflow-y-auto rounded-lg border border-(color:--c-e6dcc8) p-1.5">
                {volumes.map((volume) => (
                  <li key={volume.id}>
                    <label className="flex items-center gap-2.5 rounded-md px-2 py-1 hover:bg-(color:--c-f5f1eb)">
                      <input
                        type="checkbox"
                        /* 同别处的勾选框那一档强调色（`TextSettings`、`AppearancePanel`），不用系统蓝（CONTROL 12-23 看 EXPORTUSE 截图）。 */
                        className="h-3.5 w-3.5 cursor-pointer accent-(color:--c-b87819)"
                        checked={choice.volumeIds.includes(volume.id)}
                        onChange={(event) => {
                          const on = event.target.checked;
                          const keep = new Set(choice.volumeIds);
                          if (on) keep.add(volume.id);
                          else keep.delete(volume.id);
                          set({ volumeIds: volumes.filter((one) => keep.has(one.id)).map((one) => one.id) });
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-(color:--c-3f3934)">{volume.label}</span>
                      <span className="shrink-0 text-[12px] tabular-nums text-(color:--c-a09585)">{volume.chapters} 章</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {choice.scope === "range" && (
              <div data-export-range="" className="mt-2 flex items-center gap-1.5 text-[13px] text-(color:--c-3f3934)">
                <span>第</span>
                <input
                  aria-label="从第几章"
                  inputMode="numeric"
                  value={startText}
                  onChange={(event) => {
                    setStartText(event.target.value);
                    set({ start: number(event.target.value) });
                  }}
                  className="w-16 rounded-md border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-center tabular-nums outline-none focus:border-(color:--c-c69745)"
                />
                <span>章 到 第</span>
                <input
                  aria-label="到第几章"
                  inputMode="numeric"
                  value={endText}
                  onChange={(event) => {
                    setEndText(event.target.value);
                    set({ end: number(event.target.value) });
                  }}
                  className="w-16 rounded-md border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-center tabular-nums outline-none focus:border-(color:--c-c69745)"
                />
                <span>章</span>
                <span className="ml-1 text-[12px] text-(color:--c-a09585)">共 {chapterCount} 章</span>
              </div>
            )}
          </Choices>
          <Choices<ManuscriptFiles>
            label="文件"
            name="manuscript-export-files"
            value={choice.files}
            options={["one", "chapters"]}
            labels={MANUSCRIPT_FILES_LABELS}
            onChange={(files) => set({ files })}
          >
            {choice.files === "chapters" && (
              <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-a09585)">{MANUSCRIPT_EXPORT_FILES_NOTE}</p>
            )}
          </Choices>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-(color:--c-e1d8ce) px-6 py-3.5">
          {problem !== null && (
            <span role="status" data-export-problem="" className="mr-auto text-[12px] text-(color:--c-9a5b4f)">
              {problem}
            </span>
          )}
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          <button
            type="button"
            disabled={problem !== null}
            onClick={() => {
              saveManuscriptExportChoice(choice);
              onExport(choice);
            }}
            className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
          >
            {MANUSCRIPT_EXPORT_CONFIRM}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Choices<T extends string>({
  label,
  name,
  value,
  options,
  labels,
  disabled,
  onChange,
  children,
}: {
  label: string;
  name: string;
  value: T;
  options: readonly T[];
  labels: Readonly<Record<T, string>>;
  disabled?: (option: T) => boolean;
  onChange: (option: T) => void;
  children?: ReactNode;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[12px] font-medium text-(color:--c-8a8078)">{label}</legend>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const off = disabled?.(option) ?? false;
          const on = option === value;
          return (
            <label
              key={option}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] transition ${
                off
                  ? "cursor-not-allowed border-(color:--c-e6dcc8) text-(color:--c-b5aca2)"
                  : on
                    ? "border-(color:--c-2f4f4a) bg-(color:--c-f2f7f5) text-(color:--c-273331)"
                    : "border-(color:--c-d8cfc4) bg-white text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec)"
              }`}
            >
              <input
                type="radio"
                name={name}
                checked={on}
                disabled={off}
                onChange={() => onChange(option)}
                className="accent-(color:--c-2f4f4a)"
              />
              {labels[option]}
            </label>
          );
        })}
      </div>
      {children}
    </fieldset>
  );
}
