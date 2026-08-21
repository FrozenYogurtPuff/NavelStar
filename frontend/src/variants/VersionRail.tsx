import { useEffect, useState } from "react";
import { firstPointIn, versionRail } from "../versionRail";
import type { Tensed, Work } from "../types";

/**
 * The moment strip along the top of a tensed card. Solid dot = this card says
 * something of its own here; hollow = it carries the earlier version forward.
 *
 * Clicking a moment views it. Clicking a collapsed folder opens it at its first
 * moment — the chips are navigation, not a second kind of selection.
 */
export function VersionRail({
  currentWork,
  card,
  viewingId,
  nowId,
  onView,
}: {
  currentWork: Work;
  card: Tensed;
  viewingId: string | null;
  nowId: string | null;
  onView: (timeId: string | null) => void;
}) {
  // The last moment actually visited, so stepping onto 初始 does not fold the
  // rail up and lose the author's place.
  const [anchor, setAnchor] = useState<string | null>(viewingId ?? nowId);
  useEffect(() => {
    if (viewingId !== null) setAnchor(viewingId);
  }, [viewingId]);

  const stops = versionRail(currentWork, card, viewingId, nowId, anchor);
  // 「回到此刻」 only means something once a 此刻 has been derived; until then
  // it would be a button that walks you somewhere arbitrary.
  const adrift = nowId !== null && viewingId !== nowId;

  return (
    <div className="rounded-xl border border-[#e4ddd5] bg-[#faf7f1] px-3 py-2.5">
      <div
        role="group"
        aria-label="版本轴"
        className="flex min-w-0 items-stretch gap-1 overflow-x-auto pb-1"
      >
        {stops.map((stop) => {
          if (stop.kind === "folder") {
            if (stop.open) {
              return (
                <span
                  key={stop.id}
                  className="flex shrink-0 items-center px-1.5 text-[12px] font-medium text-[#a0958a]"
                >
                  {stop.title}
                </span>
              );
            }
            return (
              <button
                key={stop.id}
                type="button"
                aria-label={`展开 ${stop.title}`}
                onClick={() => {
                  const first = firstPointIn(currentWork, stop.id);
                  if (first) onView(first);
                }}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-[#e4ddd5] bg-white px-2 py-1 text-[12px] text-[#8b8177] transition hover:border-[#c69745]"
              >
                {stop.title}
                <span className="text-[11px] text-[#b7aca1]">
                  {stop.versions > 0 ? `${stop.versions}/${stop.points}` : stop.points}
                </span>
              </button>
            );
          }

          const id = stop.kind === "initial" ? null : stop.id;
          const title = stop.kind === "initial" ? "初始" : stop.title;
          const now = stop.kind === "point" && stop.now;
          return (
            <button
              key={stop.kind === "initial" ? "initial" : stop.id}
              type="button"
              aria-label={`查看 ${title}${stop.hasVersion ? " · 有自己的版本" : ""}`}
              onClick={() => onView(id)}
              className={`flex shrink-0 flex-col items-center gap-1 rounded-lg px-2 py-1 transition ${
                stop.viewing
                  ? "bg-white shadow-sm ring-1 ring-[#c69745]"
                  : "hover:bg-white/70"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2.5 w-2.5 rounded-full border ${
                  stop.hasVersion
                    ? "border-[#8b5716] bg-[#b87819]"
                    : "border-[#c2b6a9] bg-transparent"
                }`}
              />
              <span
                className={`whitespace-nowrap text-[12px] ${
                  stop.viewing ? "font-medium text-[#4a4139]" : "text-[#8b8177]"
                }`}
              >
                {title}
              </span>
              {now && (
                <span className="whitespace-nowrap text-[10px] text-[#9a5a00]">
                  此刻
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#a0958a]">
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-[#b87819]" />
            这一刻有自己的版本
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full border border-[#c2b6a9]" />
            沿用前一版
          </span>
        </span>
        {adrift && (
          <button
            type="button"
            onClick={() => onView(nowId)}
            className="rounded-md px-2 py-0.5 text-[#9a5a00] transition hover:bg-white"
          >
            ⟳ 回到此刻
          </button>
        )}
      </div>
    </div>
  );
}
