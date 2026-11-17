import { useEffect, useState } from "react";
import { fetchExportParts, type ExportPart, type ExportParts, type ExportPick, type WriteFailure } from "../api/writes";
import {
  defaultExportPick,
  EXPORT_ACTION,
  EXPORT_PART_LABELS,
  EXPORT_PART_ORDER,
  EXPORT_PARTS_LOADING,
  EXPORT_PICK_CONFIRM,
  EXPORT_PICK_PROMPT,
  EXPORT_SIZE_NOTE,
  exportPartNote,
  exportPartsFailedNote,
  exportPickToSend,
  formatBytes,
} from "./transfer";

/**
 * 导出作品包之前那个框：勾选带哪几样（EXP-BATCH15 单 34，作者 11-10 批；合同 `contracts/export-pick.json`）。
 *
 * - 正文和设定必带：勾着、灰着，不能取消。别的几勾的缺省照后端（`defaultIncluded`）。
 * - 每一勾旁边写这一样多大（`GET /packages/export/parts`，没压缩的字节数）。读不回来照样能勾、照样能导，缺省照合同、不写大小，说一句。
 * - 已删除的协作对话只在带协作对话时算数：去掉「包含协作对话」它跟着灰下去、不勾（`exportPickToSend`）。
 * - 模型设置那一勾说的是这台电脑上几个档案、几个含 API 密钥（作者 11-10：**不写「永远不带密钥」那一类话**）。这台电脑上一档都没有时灰着。
 *
 * 形状同这块面板里的导入确认框（`PackagePanel` 的 `ConfirmDialog`）：盖在面板上，不另开一层。
 */
type Read = { state: "loading" } | { state: "ready"; parts: ExportParts } | { state: "failed"; failure: WriteFailure };

export function ExportPickDialog({
  exporting,
  onCancel,
  onExport,
}: {
  exporting: boolean;
  onCancel: () => void;
  onExport: (pick: ExportPick) => void;
}) {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [pick, setPick] = useState<ExportPick>(() => defaultExportPick(null));
  useEffect(() => {
    let alive = true;
    void fetchExportParts().then((answer) => {
      if (!alive) return;
      if (answer.ok) {
        setRead({ state: "ready", parts: answer.value });
        setPick(defaultExportPick(answer.value));
      } else {
        setRead({ state: "failed", failure: answer.failure });
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const parts = read.state === "ready" ? read.parts : null;
  const sizeOf = (key: ExportPart["key"]) => parts?.parts.find((one) => one.key === key)?.bytes ?? null;
  const order = parts === null ? EXPORT_PART_ORDER : [...parts.parts.map((one) => one.key), ...EXPORT_PART_ORDER.filter((key) => !parts.parts.some((one) => one.key === key))];
  const noProfiles = parts !== null && parts.modelSettings.profiles === 0;

  return (
    <div role="dialog" aria-modal="true" aria-label={EXPORT_ACTION} className="absolute inset-0 z-10 grid place-items-center bg-(color:--c-172c2a)/35 p-6">
      <div className="w-[440px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
        <div className="font-serif text-[15px] font-semibold text-(color:--c-273331)">{EXPORT_ACTION}</div>
        <p className="mt-1 text-[13px] leading-6 text-(color:--c-6b6058)">{EXPORT_PICK_PROMPT}</p>
        <ul className="mt-3 space-y-1" data-export-parts="">
          {order.map((key) => {
            const required = key === "core";
            const checked = required ? true : key === "deletedCollab" ? pick.collab && pick.deletedCollab : pick[key];
            const disabled = required || exporting || (key === "deletedCollab" && !pick.collab) || (key === "modelSettings" && noProfiles);
            const note = exportPartNote(key, parts);
            const size = sizeOf(key);
            return (
              <li key={key} data-export-part={key}>
                <label className={`flex items-start gap-2.5 rounded-lg px-2 py-1.5 ${disabled ? "" : "hover:bg-(color:--c-f5f1eb)"}`}>
                  <input
                    type="checkbox"
                    className="mt-1"
                    aria-label={EXPORT_PART_LABELS[key]}
                    checked={checked}
                    disabled={disabled}
                    onChange={(event) => {
                      if (required) return;
                      const on = event.target.checked;
                      setPick((held) => ({ ...held, [key]: on }));
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className={`block text-[13px] leading-6 ${disabled && !required ? "text-(color:--c-b5aca2)" : "text-(color:--c-3f3934)"}`}>{EXPORT_PART_LABELS[key]}</span>
                    {note !== null && <span className="block text-[12px] leading-5 text-(color:--c-a09585)">{note}</span>}
                  </span>
                  {size !== null && (
                    <span data-export-size="" className="shrink-0 pt-0.5 text-[12px] tabular-nums text-(color:--c-8a8078)">
                      {formatBytes(size)}
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-[12px] leading-5 text-(color:--c-a09585)">
          {read.state === "failed" ? exportPartsFailedNote(read.failure) : read.state === "loading" ? EXPORT_PARTS_LOADING : EXPORT_SIZE_NOTE}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={exporting}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
          >
            取消
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => onExport(exportPickToSend({ ...pick, modelSettings: pick.modelSettings && !noProfiles }))}
            className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
          >
            {exporting ? "正在导出…" : EXPORT_PICK_CONFIRM}
          </button>
        </div>
      </div>
    </div>
  );
}
