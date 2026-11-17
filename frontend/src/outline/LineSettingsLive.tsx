import { markClass } from "../diff";
import type { LiveLayer } from "../liveShadow";
import { LiveHit } from "../variants/liveShadowUi";
import { liveLineSettingsChange } from "./liveOutline";

/**
 * live 里改一条故事线的作用描述 / 节点模板（`story_line.settings`，C2 B 步）：画在大纲里那条线的抬头底下，一样一行——「作用描述」旧的划掉、
 * 新的绿；「节点模板」旧模板名 → 新模板名；「字段」旧的字段表 → 新的；换模板会清掉节点上的值时再说一句「采纳后会清掉 N 个节点上的值：……」。
 * 线那一栏的胶囊照影子那一套罩「改了」的底色（`liveShadowOf` 的 `changed`）；名字没改，胶囊上不搬这几行字（窄，放不下）。
 *
 * **整格换，不逐字**：模板名、字段表逐字画会读成一串碎红碎绿（同字段值那几格，`CardFieldValues` 的 `WholeDiff`）。只读，没有任何写入口。
 * 已采纳的那一条照现有规矩不淡画（`liveAppliedTargetOf` 只画正文那几族）。
 */
export function LineSettingsLive({ layers, lineId }: { layers: readonly LiveLayer[]; lineId: string }) {
  const change = liveLineSettingsChange(layers, lineId);
  if (change === null) return null;
  const faint = change.faint;
  return (
    <LiveHit className="mb-2 block w-full">
      <span
        data-live-line-settings=""
        data-live-current={faint ? undefined : ""}
        className={`block rounded-lg border border-dashed px-3 py-1.5 text-[12.5px] leading-6 text-(color:--c-5a5149) ${
          faint ? "border-(color:--c-e6d3ae)/50 bg-(color:--c-fdf7ec)/40" : "border-(color:--c-e6d3ae) bg-(color:--c-fdf7ec)"
        }`}
      >
        {change.rows.map((row) => (
          <span key={row.key} data-live-line-setting={row.key} className="flex flex-wrap items-baseline gap-x-2">
            <span className="shrink-0 text-[12px] text-(color:--c-8b8177)">{row.label}</span>
            {row.before !== "" && (
              <span data-diff="removed" className={`px-0.5 ${markClass("removed", faint)}`}>
                {row.before}
              </span>
            )}
            {row.after !== "" ? (
              <span data-diff="added" className={`px-0.5 ${markClass("added", faint)}`}>
                {row.after}
              </span>
            ) : (
              <span className="text-(color:--c-a79b8d)">（清空）</span>
            )}
          </span>
        ))}
        {change.note !== null && (
          <span data-live-line-settings-note="" className="block text-[12px] text-(color:--c-9a6b2f)">
            采纳后{change.note}
          </span>
        )}
      </span>
    </LiveHit>
  );
}
