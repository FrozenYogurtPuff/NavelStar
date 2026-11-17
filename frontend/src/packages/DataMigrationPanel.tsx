import { useEffect, useRef, useState } from "react";
import {
  cancelDataImport,
  commitDataImport,
  exportAllData,
  stageDataImport,
  type DataImportSummary,
} from "../api/writes";
import { LAYER } from "../layers";
import { LiveLockedStep } from "../session";
import { Glyph, Rule } from "../ui";
import { saveBlob } from "./download";
import {
  CHOOSE_MIGRATION_LABEL,
  closedTheBook,
  COMMIT_IMPORT_ACTION,
  EXPORT_ALL_EXPLANATION,
  EXPORT_ALL_TITLE,
  EXPORTING,
  exportAllOutcome,
  IMPORT_ALL_ACTION,
  IMPORT_ALL_EXPLANATION,
  IMPORT_ALL_TITLE,
  IMPORT_RULES,
  importedMessage,
  importFailureMessage,
  IMPORTING,
  KEY_WARNING,
  LEGACY_HINT,
  MIGRATION_TITLE,
  REPLACES_MARK,
  stageFailureMessage,
  STAGING,
  summaryBooksTitle,
  summaryHeadline,
  summarySettingsLine,
  summarySkillsLine,
  UNSAVED_BEFORE_IMPORT,
} from "./migration";

/**
 * 「数据迁移」框（作者 10-11）：导出全部数据、导入全部数据。字和判断都在 `migration.ts`；壳子、按钮样式照「导出 / 导入作品包」
 * （`PackagePanel`）。两个入口开的是这同一个框：作品菜单里那一项，和选书页右上角那一颗（新版本第一次打开是选书页，一本书都没有，
 * 没有作品菜单——只放菜单里，换版本这件事就走不到，CONTROL 补的）。
 *
 * 导入是两步：选文件 → 后端整个解开、校验，回一份摘要（这一步什么都不动）→ 作者看过点「导入」才真的导；点「取消」或者关框，
 * 暂存清掉。导入完后端关掉了开着的那本书：`onDataReplaced` 交给调用点回选书页、书单读新的，框里接着说那一句结果。
 */
type Phase =
  | { kind: "idle" }
  | { kind: "exporting" }
  | { kind: "staging" }
  | { kind: "summary"; summary: DataImportSummary }
  | { kind: "importing"; summary: DataImportSummary }
  | { kind: "done"; message: string };

export function DataMigrationPanel({
  onClose,
  onDataReplaced,
  settleWrites,
  initialOutcome = null,
  liveLocked = false,
}: {
  onClose: () => void;
  /**
   * 后端已经关掉了开着的那本书、data 换过了（导入做完；或者换到一半失败、书也已经关了）。**回选书页、书单读新的是调用点的事**：
   * 在作品里是退回选书页（带着这句话，选书页把这个框接着开着说它），在选书页上是把书单、作品文件夹再读一次。
   */
  onDataReplaced: (message: string) => void;
  /**
   * 在作品里打开时给：导入之前先让写入链落定（`session.settleWrites`）。落定是 `false`（有改动没存上）就不导、说为什么——
   * 导入会关掉这一部，带着没存上的字走，字就没了。选书页上没有开着的书，不给。
   */
  settleWrites?: () => Promise<boolean> | null;
  /** 一打开就显示的那句结果：在作品里导入完、退回选书页之后，选书页开这个框接着说。 */
  initialOutcome?: string | null;
  /**
   * live mode 正画着 diff（`session.liveLocked`，作品菜单那个入口给；选书页上没开书、没有 live，不给）。导出、选文件看摘要照常，
   * **只有「导入」按不下去**，旁边说为什么（`liveLockedStep`）：导入会关掉这一部、换掉整个 data，live 手上那一条指向何处说不准。
   * 框开着时 live 可能变（下一条流进来、作者退出），所以每次渲染跟着它走，按下那一刻再问一次（`runCommit`）。
   */
  liveLocked?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>(
    initialOutcome === null ? { kind: "idle" } : { kind: "done", message: initialOutcome },
  );
  const [notice, setNotice] = useState<string | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  /**
   * 框还在不在：导出、读文件回来时框已经关了，就什么都不做（导出那份也不存）。挂上时要置回 `true`：开发时的 `StrictMode` 会先卸一次
   * 再挂（main.tsx），只在卸的时候置 `false`，框明明开着却当它关了——回来的摘要被当成没人要，转手就取消了（e2e 撞上的）。
   */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const busy = phase.kind === "exporting" || phase.kind === "staging" || phase.kind === "importing";
  const pending = phase.kind === "summary" ? phase.summary.token : null;

  /** 关框。看着摘要时关掉 = 取消：暂存清掉。正在做的那一下不许关（关了作者就看不到它成没成）。 */
  const close = () => {
    if (busy) return;
    if (pending !== null) void cancelDataImport(pending);
    onClose();
  };

  const runExport = async () => {
    if (busy) return;
    setNotice(null);
    setPhase({ kind: "exporting" });
    const result = await exportAllData();
    if (!alive.current) return;
    // 取回来了才交给浏览器；失败那一路什么都不存，只说话。
    if (result.ok) saveBlob(result.value.blob, result.value.filename);
    setNotice(exportAllOutcome(result));
    setPhase({ kind: "idle" });
  };

  const runStage = async (file: File) => {
    if (busy) return;
    setNotice(null);
    setPhase({ kind: "staging" });
    const result = await stageDataImport(file);
    if (!alive.current) {
      if (result.ok) void cancelDataImport(result.value.token);
      return;
    }
    if (!result.ok) {
      setNotice(stageFailureMessage(result.failure));
      setPhase({ kind: "idle" });
      return;
    }
    setPhase({ kind: "summary", summary: result.value });
  };

  const runCancel = () => {
    if (pending === null) return;
    void cancelDataImport(pending);
    setNotice(null);
    setPhase({ kind: "idle" });
  };

  const runCommit = async () => {
    if (phase.kind !== "summary" || liveLocked) return;
    const { summary } = phase;
    setNotice(null);
    setPhase({ kind: "importing", summary });
    const settling = settleWrites?.() ?? null;
    if (settling !== null && !(await settling)) {
      if (!alive.current) return;
      setNotice(UNSAVED_BEFORE_IMPORT);
      setPhase({ kind: "summary", summary });
      return;
    }
    const result = await commitDataImport(summary.token);
    if (result.ok) {
      const message = importedMessage(result.value);
      if (alive.current) setPhase({ kind: "done", message });
      onDataReplaced(message);
      return;
    }
    const message = importFailureMessage(result.failure);
    if (closedTheBook(result.failure)) {
      if (alive.current) setPhase({ kind: "done", message });
      onDataReplaced(message);
      return;
    }
    if (!alive.current) return;
    setNotice(message);
    // 什么都没动的那几种（在跑、作品文件夹不在、备份没写成……）：暂存还在，摘要留着，等一下可以再点一次。暂存不在了就回到选文件。
    setPhase(result.failure.kind === "migration_not_found" ? { kind: "idle" } : { kind: "summary", summary });
  };

  return (
    <div
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={MIGRATION_TITLE}
        className="relative flex max-h-full w-[520px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">{MIGRATION_TITLE}</div>
          <button
            type="button"
            aria-label={`关闭${MIGRATION_TITLE}`}
            disabled={busy}
            onClick={close}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb) disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto">
          <section aria-label={EXPORT_ALL_TITLE} className="px-6 py-5">
            <div className="font-serif text-[14px] font-semibold text-(color:--c-273331)">{EXPORT_ALL_TITLE}</div>
            <p className="mt-1 text-[13px] leading-6 text-(color:--c-6b6058)">{EXPORT_ALL_EXPLANATION}</p>
            <p className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">{KEY_WARNING}</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runExport()}
              className="mt-3 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
            >
              <Glyph name="export" className="mr-2 text-[13px]" />
              {phase.kind === "exporting" ? "正在打包…" : EXPORT_ALL_TITLE}
            </button>
            {phase.kind === "exporting" && (
              <p role="status" className="mt-2 text-[12px] leading-5 text-(color:--c-8d8277)">{EXPORTING}</p>
            )}
          </section>

          <Rule />

          <section aria-label={IMPORT_ALL_TITLE} className="px-6 py-5">
            <div className="font-serif text-[14px] font-semibold text-(color:--c-273331)">{IMPORT_ALL_TITLE}</div>
            <p className="mt-1 text-[13px] leading-6 text-(color:--c-6b6058)">{IMPORT_ALL_EXPLANATION}</p>
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[13px] leading-6 text-(color:--c-3f3934)">
              {IMPORT_RULES.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
            <p className="mt-2 text-[12px] leading-5 text-(color:--c-8d8277)">{LEGACY_HINT}</p>
            <input
              ref={chooser}
              type="file"
              accept=".zip,application/zip"
              aria-label={CHOOSE_MIGRATION_LABEL}
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                // 清掉选过的：同一个文件再选一次也要触发（取消之后作者常常就是选回同一个）。
                event.target.value = "";
                if (file !== null) void runStage(file);
              }}
            />
            {(phase.kind === "summary" || phase.kind === "importing") ? (
              <ImportSummary
                summary={phase.summary}
                importing={phase.kind === "importing"}
                liveLocked={liveLocked}
                onCancel={runCancel}
                onConfirm={() => void runCommit()}
              />
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => chooser.current?.click()}
                className="mt-3 rounded-lg bg-(color:--c-7c2d12) px-4 py-2 text-[13px] text-(color:--c-fdf1e6) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
              >
                <Glyph name="import" className="mr-2 text-[13px]" />
                {phase.kind === "staging" ? STAGING : IMPORT_ALL_ACTION}
              </button>
            )}
          </section>

          {phase.kind === "done" && (
            <p
              role="status"
              data-migration-outcome=""
              className="mx-6 mb-5 break-words rounded-lg bg-(color:--c-eef3ef) px-3 py-2 text-[13px] leading-6 text-(color:--c-2f4f4a)"
            >
              {phase.message}
            </p>
          )}
          {notice !== null && (
            <p
              role="status"
              className="mx-6 mb-5 break-words rounded-lg bg-(color:--c-f0ece6) px-3 py-2 text-[13px] leading-6 text-(color:--c-5c554e)"
            >
              {notice}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 选好文件之后那一份摘要：是什么、哪几本书（同名的标出来）、设置、技能、提醒；底下「取消」「导入」。
 * 「导入」是红的，同「导入并覆盖」：这颗会换掉东西。
 */
function ImportSummary({
  summary,
  importing,
  liveLocked,
  onCancel,
  onConfirm,
}: {
  summary: DataImportSummary;
  importing: boolean;
  /** live mode 正画着 diff：「导入」灰着，旁边说为什么（照「作品包」里「切换」旁边那一句的摆法）。 */
  liveLocked: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div data-migration-summary="" className="mt-3 rounded-xl border border-(color:--c-e1d8ce) bg-white px-4 py-3">
      <p className="text-[13px] leading-6 text-(color:--c-3f3934)">{summaryHeadline(summary)}</p>
      <p className="mt-2 text-[13px] leading-6 text-(color:--c-3f3934)">{summaryBooksTitle(summary)}</p>
      {summary.books.length > 0 && (
        <ul aria-label="要导入的书" className="max-h-40 overflow-y-auto pl-1 text-[13px] leading-6">
          {summary.books.map((book) => (
            <li key={book.name} className="flex items-baseline gap-2">
              <span className="min-w-0 truncate text-(color:--c-3f3934)">《{book.title}》</span>
              {book.replaces && <span className="shrink-0 text-[12px] text-(color:--c-9a5a00)">{REPLACES_MARK}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[13px] leading-6 text-(color:--c-3f3934)">{summarySettingsLine(summary)}</p>
      <p className="text-[13px] leading-6 text-(color:--c-3f3934)">{summarySkillsLine(summary)}</p>
      {summary.warnings.map((warning) => (
        <p key={warning} className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
          {warning}
        </p>
      ))}
      <div className="mt-3 flex items-center justify-end gap-2">
        {liveLocked && (
          <span data-live-locked-reason="" className="mr-auto min-w-0 text-[12px] leading-5 text-(color:--c-a1968b)">
            <LiveLockedStep what="导入" />
          </span>
        )}
        <button
          type="button"
          disabled={importing}
          onClick={onCancel}
          className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
        >
          取消
        </button>
        <button
          type="button"
          disabled={importing || liveLocked}
          onClick={onConfirm}
          className="shrink-0 rounded-lg bg-(color:--c-7c2d12) px-4 py-2 text-[13px] text-(color:--c-fdf1e6) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
        >
          {importing ? "正在导入…" : COMMIT_IMPORT_ACTION}
        </button>
      </div>
      {importing && <p role="status" className="mt-2 text-[12px] leading-5 text-(color:--c-8d8277)">{IMPORTING}</p>}
    </div>
  );
}
