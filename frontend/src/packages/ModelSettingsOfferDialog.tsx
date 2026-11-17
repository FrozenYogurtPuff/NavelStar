import type { ImportedModelSettingsOffer } from "../api/writes";
import { MODEL_SETTINGS_ADD, MODEL_SETTINGS_OFFER_NOTE, MODEL_SETTINGS_OFFER_TITLE, MODEL_SETTINGS_SKIP, modelSettingsOfferPrompt } from "./transfer";

/**
 * 导入的作品包里带着模型设置：先问作者要不要添加到本机，点了才添加（EXP-BATCH15 单 34；后端只给个数和领取码，**不装、不加**）。
 *
 * 这时书已经换成包里那一部了（导入那一步已经落地），只是还没交给应用（`PackagePanel` 等这一问答完才调 `onImported`）。所以这个框只有两条出路：
 * 「添加」「不添加」；关面板也算「不添加」（`PackagePanel` 的 `close`），不许让作者停在一部已经被换掉、屏幕上还是旧样子的书上。
 */
export function ModelSettingsOfferDialog({
  offer,
  adding,
  onAdd,
  onSkip,
}: {
  offer: ImportedModelSettingsOffer;
  adding: boolean;
  onAdd: () => void;
  onSkip: () => void;
}) {
  return (
    <div role="dialog" aria-modal="true" aria-label={MODEL_SETTINGS_OFFER_TITLE} className="absolute inset-0 z-10 grid place-items-center bg-(color:--c-172c2a)/35 p-6">
      <div className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
        <div className="font-serif text-[15px] font-semibold text-(color:--c-273331)">{MODEL_SETTINGS_OFFER_TITLE}</div>
        <p className="mt-1 text-[14px] leading-6 text-(color:--c-3f3934)">{modelSettingsOfferPrompt(offer)}</p>
        <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">{MODEL_SETTINGS_OFFER_NOTE}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onSkip}
            disabled={adding}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
          >
            {MODEL_SETTINGS_SKIP}
          </button>
          <button
            type="button"
            onClick={onAdd}
            disabled={adding}
            className="rounded-lg bg-(color:--c-2f4f4a) px-4 py-2 text-[13px] text-(color:--c-f2f7f5) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
          >
            {adding ? "正在添加…" : MODEL_SETTINGS_ADD}
          </button>
        </div>
      </div>
    </div>
  );
}
