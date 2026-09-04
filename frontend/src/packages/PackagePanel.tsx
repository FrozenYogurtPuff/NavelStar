import { useState } from "react";
import { exportPackage, importPackage } from "../api/writes";
import { Glyph, Rule } from "../ui";
import { saveBlob } from "./download";
import {
  canImport,
  CHOOSE_LABEL,
  EXPORT_ACTION,
  EXPORT_EXPLANATION,
  exportOutcomeMessage,
  IMPORT_ACTION,
  IMPORT_OVERWRITE_WARNING,
  IMPORT_SAFETY_NET,
  importChoiceLabel,
  importConfirmPrompt,
  importOutcomeMessage,
  TRANSFER_TITLE,
} from "./transfer";

/**
 * 作品级的「导出 / 导入作品包」面板：一个导出，一个导入。
 *
 * **判断不在这里。** 确认框该说什么、失败该说什么、那颗按钮什么时候才能按，全在
 * `transfer.ts`，那边一条 React 都不含（和 `history/HistoryPanel.tsx` 同一个分法，
 * 同一个理由：界面点得动、判断验不动）。
 *
 * ## 为什么导入要多一道确认框
 *
 * 导入是这个程序里破坏性最强的一个动作——它换掉的是整部作品，不是一章、一张卡。
 * 「历史版本」的还原已经有一道确认框，而还原至少换回的是这部作品自己的过去；导入
 * 换进来的是**另一份东西**，选错文件的后果没有上限。所以这里的形状和还原一样：
 * 选文件不会导入，按「导入并覆盖」也不会导入，只有确认框里那颗才会。
 */

function ConfirmDialog({
  fileName,
  workTitle,
  importing,
  onCancel,
  onConfirm,
}: {
  fileName: string;
  workTitle: string;
  importing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入确认"
      className="absolute inset-0 z-10 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        <p className="text-[14px] leading-6 text-[#3f3934]">
          {importConfirmPrompt(fileName, workTitle)}
        </p>
        {/* 「还回得来」那一句摆在最后一步上，位置和还原确认框里的
            `RESTORE_REASSURANCE` 一样：作者是在这一刻决定要不要按下去的。 */}
        <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">{IMPORT_SAFETY_NET}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={onConfirm}
            className="rounded-lg bg-[#7c2d12] px-4 py-2 text-[13px] text-[#fdf1e6] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
          >
            {importing ? "正在导入…" : "导入"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PackagePanel({
  workTitle,
  onClose,
  onImported,
}: {
  /** 要被覆盖掉的那部作品，用在确认框里。 */
  workTitle: string;
  onClose: () => void;
  /**
   * 导入成功之后。**调用点必须把整个应用的状态换掉**——磁盘上的包已经是另一份了，
   * 屏幕和写入链手里却还是导入前那个世界，理由与还原那条路一字不差，见 `VariantA`
   * 里 `afterRestore` 那段注释。
   *
   * `message` 是已经组装好的那句回执（含「可以再撤销回去」）。和还原一样，**送到
   * 作者眼前是调用点的事**：这个面板会在同一拍被关掉，或者整页重载一次，两条路都会
   * 把它连同它自己那句提示一起带走。
   */
  onImported: (message: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const runExport = async () => {
    if (busy) return;
    setBusy(true);
    const result = await exportPackage();
    // 取回来了才交给浏览器；失败那一路什么都不存，只说话。
    if (result.ok) saveBlob(result.value.blob, result.value.filename);
    setNotice(exportOutcomeMessage(result));
    setBusy(false);
  };

  const runImport = async (chosen: File) => {
    if (busy) return;
    setBusy(true);
    const result = await importPackage(chosen);
    const message = importOutcomeMessage(result);
    setNotice(message);
    setConfirming(false);
    setBusy(false);
    if (result.ok) {
      // 同一句话，一个组装点：这里拼一次，面板里显示一次，交出去一次。
      onImported(message);
    }
  };

  /** 正在问的是哪个文件。没在问、或者手里没有文件，都不问。 */
  const asking = confirming ? file : null;

  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TRANSFER_TITLE}
        className="relative flex max-h-full w-[520px] max-w-full flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-[#273331]">
            {TRANSFER_TITLE}
          </div>
          <button
            type="button"
            aria-label={`关闭${TRANSFER_TITLE}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="px-6 py-5">
          <p className="text-[13px] leading-6 text-[#6b6058]">{EXPORT_EXPLANATION}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runExport()}
            className="mt-3 rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
          >
            <Glyph name="export" className="mr-2 text-[13px]" />
            {busy ? "正在导出…" : EXPORT_ACTION}
          </button>
        </div>

        <Rule />

        <div className="px-6 py-5">
          {/* 「会覆盖」这一句摆在选文件**之前**：作者该在打开文件选择框之前就知道
              这颗按钮是干什么的，而不是在最后一步才被吓一跳。 */}
          <p className="rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
            {IMPORT_OVERWRITE_WARNING}
          </p>
          <input
            type="file"
            accept=".zip,application/zip"
            aria-label={CHOOSE_LABEL}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            className="mt-3 block w-full text-[13px] text-[#5c554e] file:mr-3 file:rounded-lg file:border file:border-[#d8cfc4] file:bg-white file:px-3 file:py-1.5 file:text-[13px] file:text-[#5c554e]"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[12px] text-[#a1968b]">
              {importChoiceLabel(file)}
            </span>
            <button
              type="button"
              disabled={!canImport(file, busy)}
              onClick={() => setConfirming(true)}
              className="shrink-0 rounded-lg bg-[#7c2d12] px-4 py-2 text-[13px] text-[#fdf1e6] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
            >
              {IMPORT_ACTION}
            </button>
          </div>
        </div>

        {notice !== null && (
          <p
            role="status"
            className="mx-6 mb-5 rounded-lg bg-[#f0ece6] px-3 py-2 text-[13px] leading-6 text-[#5c554e]"
          >
            {notice}
          </p>
        )}

        {asking !== null && (
          <ConfirmDialog
            fileName={asking.name}
            workTitle={workTitle}
            importing={busy}
            onCancel={() => setConfirming(false)}
            onConfirm={() => void runImport(asking)}
          />
        )}
      </div>
    </div>
  );
}
