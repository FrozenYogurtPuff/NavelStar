import { useId, useState } from "react";
import {
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  setContextWindow,
  type ContextWindowSource,
  type ProviderProfile,
  type QualifiedModel,
} from "../api/settings";
import { imeComposing } from "../ime";
import { reloadModelSettings } from "./store";

/**
 * 设置 → 模型 → 一档里每个模型「能接多长」那一行（EXP-BATCH13 单 33 第一步，作者 11-10 批；合同 `contracts/long-chat-1.json`）。
 *
 * - 只列这一档**存下来的**启用模型（`profile.enabledModels`）：刚勾上还没保存的那个，后端还不认它（`PUT …/context-window` 回 400），保存了才出一行。
 * - 数和来历读后端算好的（`models[]` 那一项的 `contextWindow` / `contextWindowSource`），这一侧不自己查表、不猜 128k。这一档停用着时 `models[]`
 *   里没有它：只写得出作者填过的那几个（`profile.contextWindows`），别的说一句停用着。
 * - 改：就地一格，单位千 token（作者看到的数是「128k」，填的也是这个数）；作者填过的、撞过「太长」记下的，能「用回默认」（发 `null`，
 *   回到内置的表 / 128k）。每一行自己存，不跟这一档下面那颗「保存」走——那颗存的是地址、key、勾选，和这一条是两条路。
 */

const SOURCE_NOTE: Readonly<Record<ContextWindowSource, string>> = {
  setting: "你填的",
  table: "按内置的表",
  default: "不认得这个模型，先按 128k 算",
  learned: "撞过一次「太长」，往下调到这里",
};

/** 「128k」「1.05M」「98.3k」：千以上按 k，百万以上按 M；去掉末尾的 0。 */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${trim(tokens / 1_000_000, 2)}M`;
  return `${trim(tokens / 1000, 1)}k`;
}

function trim(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)));
}

/** 框里那个数（千 token）→ token。认不出来、出了范围是 `null`。 */
export function tokensFromInput(typed: string): number | null {
  const text = typed.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const tokens = Math.round(Number(text) * 1000);
  return tokens >= CONTEXT_WINDOW_MIN && tokens <= CONTEXT_WINDOW_MAX ? tokens : null;
}

export const CONTEXT_WINDOW_RANGE_NOTE = `填 ${CONTEXT_WINDOW_MIN / 1000} 到 ${CONTEXT_WINDOW_MAX / 1000} 之间的数（单位：千 token）。`;

type Row = { model: string; tokens: number | null; source: ContextWindowSource | null };

function rowsOf(profile: ProviderProfile, models: readonly QualifiedModel[]): Row[] {
  return profile.enabledModels.map((model) => {
    const option = models.find((one) => one.profileId === profile.id && one.model === model);
    if (option !== undefined && option.contextWindow !== null) {
      return { model, tokens: option.contextWindow, source: option.contextWindowSource };
    }
    const authored = profile.contextWindows[model];
    return authored === undefined ? { model, tokens: null, source: null } : { model, tokens: authored, source: "setting" };
  });
}

export function ContextWindowSection({ profile, models }: { profile: ProviderProfile; models: readonly QualifiedModel[] }) {
  const rows = rowsOf(profile, models);
  const headingId = useId();
  if (rows.length === 0) return null;
  return (
    <div data-context-windows="" className="border-t border-[#ebe3d9] pt-3">
      <div id={headingId} className="text-[13px] font-medium text-[#3f3934]">
        能接多长
      </div>
      <p className="mb-2 mt-0.5 text-[12px] leading-5 text-[#a09585]">
        每个模型一次能读多长的对话。不认得的模型先按 128k 算，撞过一次「太长」会往下调；你填的数优先。
      </p>
      <ul aria-labelledby={headingId} className="space-y-1">
        {rows.map((row) => (
          <ContextWindowRow key={row.model} profileId={profile.id} profileEnabled={profile.enabled} row={row} />
        ))}
      </ul>
    </div>
  );
}

function ContextWindowRow({ profileId, profileEnabled, row }: { profileId: string; profileEnabled: boolean; row: Row }) {
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  /** 失败那一句（范围不对、后端没存下）。留着，不自己消失：消失了作者会读成存上了。 */
  const [failure, setFailure] = useState<string | null>(null);

  const open = () => {
    setTyped(row.tokens === null ? "" : trim(row.tokens / 1000, 1));
    setFailure(null);
    setEditing(true);
  };
  const write = async (tokens: number | null) => {
    setSaving(true);
    setFailure(null);
    const result = await setContextWindow(profileId, row.model, tokens);
    if (!result.ok) {
      setSaving(false);
      setFailure(`没能保存：${result.reason}`);
      return;
    }
    // 读回来之后再收起：收起那一下屏幕上已经是新的数和来历（同这一页「保存」那颗「读回来之后才锁」）。
    await reloadModelSettings();
    setSaving(false);
    setEditing(false);
  };
  const submit = () => {
    const tokens = tokensFromInput(typed);
    if (tokens === null) {
      setFailure(CONTEXT_WINDOW_RANGE_NOTE);
      return;
    }
    void write(tokens);
  };
  const resettable = row.source === "setting" || row.source === "learned";

  return (
    <li data-context-window={row.model} className="rounded-lg px-2 py-1.5 text-[13px] text-[#3f3934] hover:bg-[#f5f1eb]">
      {/* 来历那一句在模型名底下（第二行）：放在同一行，句子长短不一，几行的数就对不齐。 */}
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block truncate">{row.model}</span>
          <span data-context-window-source="" className="block text-[12px] leading-5 text-[#a09585]">
            {row.source !== null ? SOURCE_NOTE[row.source] : profileEnabled ? "保存之后算出来" : "这一档停用着，启用之后算出来"}
          </span>
        </span>
        {!editing && (
          <>
            <span data-context-window-value="" className="shrink-0 text-right tabular-nums text-[#3f3934]">
              {row.tokens === null ? "—" : `${formatTokens(row.tokens)} token`}
            </span>
            <button
              type="button"
              aria-label={`改「${row.model}」能接多长`}
              onClick={open}
              className="shrink-0 rounded-md px-2 py-0.5 text-[12px] text-[#5c554e] transition hover:bg-[#ece5db]"
            >
              改
            </button>
          </>
        )}
        {editing && (
          <span className="flex shrink-0 items-center gap-1.5">
            <input
              value={typed}
              inputMode="decimal"
              autoFocus
              aria-label={`「${row.model}」能接多长（千 token）`}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (imeComposing(event)) return;
                if (event.key === "Enter") submit();
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setEditing(false);
                }
              }}
              disabled={saving}
              className="w-20 rounded-md border border-[#d8cfc4] bg-white px-2 py-1 text-right text-[13px] tabular-nums outline-none"
            />
            <span className="text-[12px] text-[#8a8078]">k token</span>
            <button
              type="button"
              onClick={submit}
              disabled={saving}
              className="rounded-md bg-[#172c2a] px-2.5 py-1 text-[12px] text-[#f6e7b0] transition disabled:bg-[#c9c2b8]"
            >
              存
            </button>
            {resettable && (
              <button
                type="button"
                onClick={() => void write(null)}
                disabled={saving}
                className="rounded-md border border-[#d8cfc4] bg-white px-2 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:text-[#c9c2b8]"
              >
                用回默认
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={saving}
              className="rounded-md px-2 py-1 text-[12px] text-[#8a8078] transition hover:text-[#5c554e] disabled:text-[#c9c2b8]"
            >
              取消
            </button>
          </span>
        )}
      </div>
      {failure !== null && (
        <p role="status" className="mt-1 text-[12px] leading-5 text-[#9a5a00]">
          {failure}
        </p>
      )}
    </li>
  );
}
