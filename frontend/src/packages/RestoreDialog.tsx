import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  fetchBackupCopy,
  fetchBackups,
  restoreBackup,
  type BackupBook,
  type BackupCopyFacts,
  type BackupList,
} from "../api/backups";
import type { Fetched } from "../api/writes";
import { imeComposing } from "../ime";
import { LAYER } from "../layers";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import { packageNameProblem } from "./library";
import {
  BOOKS_LABEL,
  CANCEL,
  copyMoment,
  COPIES_LABEL,
  copySize,
  defaultRestoreName,
  factsFailureMessage,
  factsLine,
  initialFolder,
  listFailureMessage,
  LOADING,
  NO_BACKUPS,
  NOT_ON_SHELF,
  neverBackedUpNote,
  RESTORE_CONFIRM,
  RESTORE_HINT,
  RESTORE_NAME_LABEL,
  RESTORE_TITLE,
  restoreFailureMessage,
  RESTORING,
} from "./restore";

/**
 * 「从备份恢复」那个框（RESTORE）：左边备份文件夹里认得的每一本（书架上已经没有的也列，标「书架上没有」），右边那一本的各份（日期、时间、大小，
 * 最新的在上）；点中一份，底下说那一份里几卷几章、多少字。名字默认「<书名>（<月>-<日> 备份）」，能改；按「恢复」恢复成一本**新书**，任何情况都不覆盖、
 * 不改动现有的书（后端 `backend/backup_restore.py`）。恢复成了交回新书的盘上名字（`onRestored`），书架那边重读、把那张卡亮出来，不打开它。
 *
 * `shelfName`：从书架上一本书的菜单打开时是那一本（停在认它的那一栏；它还没备份过就说一句）；书架头上那一颗打开是 `null`（停在第一本）。
 */
export function RestoreDialog({
  shelfName,
  shelfTitle,
  onClose,
  onRestored,
}: {
  shelfName: string | null;
  /** 从一本书的菜单打开时它的书名（「还没有备份」那一句用）。 */
  shelfTitle: string | null;
  onClose: () => void;
  onRestored: (name: string) => void;
}) {
  const [list, setList] = useState<Fetched<BackupList> | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [facts, setFacts] = useState<Record<string, Fetched<BackupCopyFacts>>>({});
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const alive = useRef(true);

  const books = list !== null && list.ok && list.value.state === "ok" ? list.value.books : [];
  const book: BackupBook | null = books.find((one) => one.folder === folder) ?? null;
  const copy = book?.copies.find((one) => one.file === file) ?? null;
  const factKey = book !== null && copy !== null ? `${book.folder}/${copy.file}` : null;
  const shown = factKey === null ? undefined : facts[factKey];

  useEffect(() => {
    alive.current = true;
    void fetchBackups().then((result) => {
      if (!alive.current) return;
      setList(result);
      if (result.ok && result.value.state === "ok") {
        const start = initialFolder(result.value, shelfName);
        const first = result.value.books.find((one) => one.folder === start) ?? null;
        setFolder(start);
        setFile(first?.copies[0]?.file ?? null);
        if (first !== null && first.copies[0] !== undefined) setName(defaultRestoreName(first, first.copies[0]));
      }
    });
    return () => {
      alive.current = false;
    };
    // 只在打开框时读一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 点中一份就读它里面有什么（读过的记着，点回来不再读）。
  useEffect(() => {
    if (book === null || copy === null || factKey === null || facts[factKey] !== undefined) return;
    let current = true;
    void fetchBackupCopy(book.folder, copy.file).then((result) => {
      if (current && alive.current) setFacts((held) => ({ ...held, [factKey]: result }));
    });
    return () => {
      current = false;
    };
  }, [book, copy, factKey, facts]);

  const close = () => {
    if (!restoring) onClose();
  };

  // 打开时焦点进框，关掉时还给开框的那颗按钮；Esc、Tab 挂在 `document` 上（同 `NameDialog`）。
  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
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
  });

  const pickBook = (next: BackupBook) => {
    setFolder(next.folder);
    const first = next.copies[0] ?? null;
    setFile(first?.file ?? null);
    setFailure(null);
    if (!nameEdited && first !== null) setName(defaultRestoreName(next, first));
  };

  const pickCopy = (next: string) => {
    setFile(next);
    setFailure(null);
    const picked = book?.copies.find((one) => one.file === next) ?? null;
    if (!nameEdited && book !== null && picked !== null) setName(defaultRestoreName(book, picked));
  };

  const problem = packageNameProblem(name);
  const unusable = shown !== undefined && !shown.ok;
  const ready = book !== null && copy !== null && problem === null && !restoring && !unusable;

  const runRestore = async () => {
    if (!ready || book === null || copy === null) return;
    setRestoring(true);
    setFailure(null);
    const result = await restoreBackup(book.folder, copy.file, name);
    if (!alive.current) return;
    setRestoring(false);
    if (!result.ok) {
      setFailure(restoreFailureMessage(result));
      return;
    }
    onRestored(result.value.name);
  };

  const now = new Date();
  const listProblem = list === null ? null : !list.ok ? listFailureMessage(list) : list.value.state !== "ok" ? list.value.detail : null;
  const mineMissing = list !== null && list.ok && list.value.state === "ok" && shelfName !== null && folder === null;

  return createPortal(
    <div
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={close}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={RESTORE_TITLE}
        tabIndex={-1}
        data-restore-dialog=""
        className="relative flex max-h-full w-[760px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">{RESTORE_TITLE}</div>
          <button
            type="button"
            aria-label={`关闭${RESTORE_TITLE}`}
            disabled={restoring}
            onClick={close}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb) disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Glyph name="close" />
          </button>
        </div>

        {list === null ? (
          <p className="px-6 py-8 text-[13px] text-(color:--c-8d8277)">{LOADING}</p>
        ) : listProblem !== null ? (
          <p data-restore-problem="" className="px-6 py-8 text-[13px] leading-6 text-(color:--c-5c554e)">{listProblem}</p>
        ) : books.length === 0 ? (
          <p className="px-6 py-8 text-[13px] leading-6 text-(color:--c-5c554e)">{NO_BACKUPS}</p>
        ) : (
          <>
            {mineMissing && (
              <p data-restore-never="" className="mx-6 mt-4 rounded-lg bg-(color:--c-f0ece6) px-3 py-2 text-[13px] leading-6 text-(color:--c-5c554e)">
                {neverBackedUpNote(shelfTitle ?? "")}
              </p>
            )}
            <div className="flex min-h-0 flex-1 gap-0 px-6 pt-4">
              <div role="radiogroup" aria-label={BOOKS_LABEL} className="w-[248px] shrink-0 overflow-y-auto rounded-l-lg border border-(color:--c-e1d8ce) bg-white" style={{ maxHeight: 340 }}>
                {books.map((one) => {
                  const picked = one.folder === folder;
                  return (
                    <button
                      key={one.folder}
                      type="button"
                      role="radio"
                      aria-checked={picked}
                      onClick={() => pickBook(one)}
                      className={`flex w-full items-center gap-2 border-b border-(color:--c-f0ece6) px-3 py-2.5 text-left text-[13px] transition last:border-b-0 ${picked ? "bg-(color:--c-f0ece6) text-(color:--c-273331)" : "text-(color:--c-3f3934) hover:bg-(color:--c-f7f3ec)"}`}
                    >
                      <span className="min-w-0 flex-1 truncate">{one.title}</span>
                      {one.shelfName === null && (
                        <span data-not-on-shelf="" className="shrink-0 rounded bg-(color:--c-fdf1e6) px-1.5 text-[11px] leading-5 text-(color:--c-9a5a00)">
                          {NOT_ON_SHELF}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div role="radiogroup" aria-label={COPIES_LABEL} className="min-w-0 flex-1 overflow-y-auto rounded-r-lg border border-l-0 border-(color:--c-e1d8ce) bg-white" style={{ maxHeight: 340 }}>
                {book === null ? null : book.copies.map((one) => {
                  const picked = one.file === file;
                  return (
                    <button
                      key={one.file}
                      type="button"
                      role="radio"
                      aria-checked={picked}
                      onClick={() => pickCopy(one.file)}
                      className={`flex w-full items-center gap-3 border-b border-(color:--c-f0ece6) px-3 py-2.5 text-left text-[13px] tabular-nums transition last:border-b-0 ${picked ? "bg-(color:--c-f0ece6) text-(color:--c-273331)" : "text-(color:--c-3f3934) hover:bg-(color:--c-f7f3ec)"}`}
                    >
                      <span className="min-w-0 flex-1 truncate">{copyMoment(one, now)}</span>
                      <span className="shrink-0 text-[12px] text-(color:--c-8d8277)">{copySize(one)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="min-h-[44px] px-6 pt-3">
              {copy !== null && (
                <p data-restore-facts="" className={`text-[13px] leading-6 ${unusable ? "text-(color:--c-9a5a00)" : "text-(color:--c-5c554e)"}`}>
                  {shown === undefined ? LOADING : shown.ok ? factsLine(shown.value) : factsFailureMessage(shown)}
                </p>
              )}
            </div>
            <div className="px-6 pb-2">
              <label className="flex items-center gap-3">
                <span className="shrink-0 text-[13px] text-(color:--c-5c554e)">{RESTORE_NAME_LABEL}</span>
                <input
                  type="text"
                  value={name}
                  disabled={book === null}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameEdited(true);
                    setFailure(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || imeComposing(event)) return;
                    event.preventDefault();
                    void runRestore();
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none focus:border-(color:--c-b99a6f)"
                />
              </label>
              <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-8d8277)">{book !== null && problem !== null ? problem : RESTORE_HINT}</p>
            </div>
          </>
        )}

        {failure !== null && (
          <p role="status" data-restore-failure="" className="mx-6 mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
            {failure}
          </p>
        )}
        <div className="mt-3 flex shrink-0 justify-end gap-2 border-t border-(color:--c-e1d8ce) px-6 py-4">
          <button
            type="button"
            disabled={restoring}
            onClick={close}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed"
          >
            {CANCEL}
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={() => void runRestore()}
            className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c) disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
          >
            {restoring ? RESTORING : RESTORE_CONFIRM}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
