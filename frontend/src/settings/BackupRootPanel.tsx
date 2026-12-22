import { useEffect, useRef, useState } from "react";
import { fetchBackupRoot, runBackups, saveBackupRoot, type BackupRoot } from "../api/settings";
import {
  BACKUP_NOW_LABEL,
  BACKUP_NOW_RUNNING,
  BACKUP_ROOT_EFFECTIVE_LABEL,
  BACKUP_ROOT_EXPLANATION,
  BACKUP_ROOT_KEEP_NOTE,
  BACKUP_ROOT_LABEL,
  BACKUP_ROOT_MISSING,
  BACKUP_ROOT_PLACEHOLDER,
  BACKUP_ROOT_TITLE,
  backupNowBlocked,
  backupRunSentence,
} from "./panel";

/**
 * 「备份文件夹」这一格（EXP-BATCH46 第 1 条，作者 12-08 批；后端 `backend/auto_backup.py`）——放在「作品文件夹」那一页、作品文件夹那一格下面。
 *
 * 书、历史版本、协作对话都在作品文件夹里：文件夹被误删、盘坏了就一起没。这一格让作者指一个别的地方（另一块盘、网盘同步的文件夹），
 * 书有改动时自动备一份过去（BACKUP2：按内容比对，一直在写每小时一份、停笔 10 分钟补一份）；旁边「立即备份」不等，书架上每一本马上各备一次。
 * 拿回来走书架上的「从备份恢复」（RESTORE，恢复成一本新书）。
 *
 * 和 `WorksRootPanel` 同几条规矩：
 * - **路径、在不在都用后端回来的那一份**（`effective` / `exists`），这里一个字不拼。
 * - **不替作者建文件夹**：找不到只说一声，不拦保存、不问要不要建。
 * - **保存失败时输入框里的字不清。**
 *
 * 「立即备份」按**存下来的**那一份判断能不能点（`backupNowBlocked`）：没设、找不到时灰着，旁边说为什么。做完照实说几本成功、哪本没成功、
 * 为什么（`backupRunSentence`，原因是后端给的那一句）。
 *
 * `land`（书架上「未设置备份文件夹」那一句后面的「设置」开的，SHELFSEARCHBOLD 第 1 条）：读回来、路径框画出来那一下，这一格滚到中间那一栏的顶上、
 * 光标放进路径框——作者点的是「设置备份文件夹」，不该再自己往下找。只落一次。
 */

type Loading = { state: "loading" } | { state: "ready"; root: BackupRoot } | { state: "failed"; detail: string };

type Notice = { kind: "saved" } | { kind: "failed"; detail: string };

export function BackupRootPanel({ land = false }: { land?: boolean }) {
  const [load, setLoad] = useState<Loading>({ state: "loading" });
  const sectionRef = useRef<HTMLElement>(null);
  const pathRef = useRef<HTMLInputElement>(null);
  const landed = useRef(false);
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);

  /*
    作者动过这一格没有（BACKUP2 收尾，CONTROL 12-22）：~~读回来一律 `setTyped`~~——开发版是 StrictMode，挂上时读两次，第一次回来画出输入框、
    作者开始打字，第二次晚到把打好的字冲成存着的那一份（e2e 满负载时填好的路径被冲成空的，「保存」存进去的是空串）。改成：动过以后，晚到的
    首读只更新 `load`（「立即备份」照旧按存下来的那一份判断），不动输入框；保存成功后照旧整份换成后端回的那一份。
  */
  const touched = useRef(false);

  const applyLoaded = (root: BackupRoot, { keepTyped = false }: { keepTyped?: boolean } = {}) => {
    setLoad({ state: "ready", root });
    if (!keepTyped) setTyped(root.backupRoot);
  };

  useEffect(() => {
    void (async () => {
      const result = await fetchBackupRoot();
      if (result.ok) applyLoaded(result.backupRoot, { keepTyped: touched.current });
      else setLoad({ state: "failed", detail: result.failure.detail });
    })();
  }, []);

  useEffect(() => {
    if (!land || landed.current || load.state !== "ready") return;
    landed.current = true;
    /*
      只滚这一格所在的那一栏（设置框中间那一块，`overflow-y-auto`），不用 `scrollIntoView`：它连带滚外面会滚的每一层，设置框本身是 `overflow-hidden`
      （隐形的滚动容器，App.tsx 文件头那一段：被它滚走过顶栏）。量不出来（jsdom 不排版）就不滚，光标照放。
    */
    const section = sectionRef.current;
    const column = section?.closest<HTMLElement>("[data-settings-scroll]") ?? null;
    if (section !== null && column !== null) {
      const offset = section.getBoundingClientRect().top - column.getBoundingClientRect().top;
      column.scrollTop += offset;
    }
    pathRef.current?.focus({ preventScroll: true });
  }, [land, load.state]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    const result = await saveBackupRoot(typed);
    setSaving(false);
    if (!result.ok) {
      setNotice({ kind: "failed", detail: result.failure.detail });
      return;
    }
    applyLoaded(result.backupRoot);
    setNotice({ kind: "saved" });
    // 换了文件夹，上一次「立即备份」那句说的是旧文件夹：收起来。
    setOutcome(null);
  };

  const backUpNow = async () => {
    if (running) return;
    setRunning(true);
    setOutcome(null);
    const result = await runBackups();
    setRunning(false);
    setOutcome(result.ok ? backupRunSentence(result.results) : `备份失败：${result.failure.detail}`);
    // 文件夹可能刚被拔掉（409 backup_root_missing）：在不在再问一次后端，按钮和那一句跟着变。
    if (!result.ok) {
      const again = await fetchBackupRoot();
      if (again.ok) setLoad({ state: "ready", root: again.backupRoot });
    }
  };

  const root = load.state === "ready" ? load.root : null;
  const blocked = root === null ? null : backupNowBlocked(root);

  return (
    <section ref={sectionRef} data-backup-root="" className="mt-8 flex flex-col gap-4 border-t border-(color:--c-e1d8ce) pt-6">
      <h2 className="text-[15px] font-semibold text-(color:--c-3f3934)">{BACKUP_ROOT_TITLE}</h2>
      <p className="text-[12px] leading-5 text-(color:--c-978c82)">
        {BACKUP_ROOT_EXPLANATION}
        {BACKUP_ROOT_KEEP_NOTE}
      </p>

      {load.state === "failed" ? (
        <p role="status" className="text-[13px] leading-5 text-(color:--c-5c554e)">
          无法读取备份文件夹设置：{load.detail}
        </p>
      ) : null}

      {root === null ? null : (
        <>
          <div>
            <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">{BACKUP_ROOT_LABEL}</div>
            <div className="flex items-center gap-3">
              <input
                ref={pathRef}
                value={typed}
                onChange={(event) => {
                  touched.current = true;
                  setTyped(event.target.value);
                }}
                placeholder={BACKUP_ROOT_PLACEHOLDER}
                aria-label={BACKUP_ROOT_LABEL}
                className="w-full min-w-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
              />
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving}
                className="shrink-0 rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
              >
                保存
              </button>
            </div>
            {notice === null ? null : (
              <p role="status" className="mt-1.5 text-[12px] leading-5 text-(color:--c-5c554e)">
                {notice.kind === "saved" ? "已保存。" : `保存失败：${notice.detail}`}
              </p>
            )}
          </div>

          {root.effective === "" ? null : (
            <div className="flex flex-wrap items-baseline gap-2 text-[13px]">
              <span className="font-medium text-(color:--c-3f3934)">{BACKUP_ROOT_EFFECTIVE_LABEL}</span>
              <span data-backup-effective="" className="min-w-0 break-all text-(color:--c-5c554e)">
                {root.effective}
              </span>
            </div>
          )}
          {root.effective !== "" && !root.exists ? (
            <p className="text-[12px] leading-5 text-(color:--c-978c82)">{BACKUP_ROOT_MISSING}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button
              type="button"
              onClick={() => void backUpNow()}
              disabled={running || blocked !== null}
              className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-3f3934) transition hover:bg-(color:--c-f2ede5) disabled:cursor-not-allowed disabled:bg-(color:--c-f2ede5) disabled:text-(color:--c-b5aca2)"
            >
              {running ? BACKUP_NOW_RUNNING : BACKUP_NOW_LABEL}
            </button>
            {blocked !== null ? (
              <span data-backup-blocked="" className="text-[12px] leading-5 text-(color:--c-978c82)">
                {blocked}
              </span>
            ) : outcome !== null ? (
              <span role="status" data-backup-outcome="" className="min-w-0 text-[12px] leading-5 text-(color:--c-5c554e)">
                {outcome}
              </span>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
