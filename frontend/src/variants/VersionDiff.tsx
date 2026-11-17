import { useState } from "react";
import { diffChars, markClass } from "../diff";
import { markNewlines } from "../diffMarks";
import { previousPointId, timeTitle, versionAt } from "../model";
import type { Tensed, Work } from "../types";
import { Chevron } from "../ui";

/**
 * What this version changed, against the one it replaced.
 *
 * A card's own version is only meaningful as a change — «沈砚 at 青绫抵司» says
 * nothing on its own; «沈砚 at 青绫抵司, and here is what he was before» is the
 * whole point of keeping versions. Reading both and comparing in your head is
 * exactly the work the app should be doing.
 */
export function VersionDiff({
  currentWork,
  card,
  viewingId,
}: {
  currentWork: Work;
  card: Tensed;
  viewingId: string | null;
}) {
  // Open to begin with: a version only means something against the one it
  // replaced, so hiding the comparison behind a click hides the point.
  const [open, setOpen] = useState(true);
  if (viewingId === null) return null;

  const before = previousPointId(currentWork, viewingId);
  const previous = versionAt(currentWork, card, before);
  const now = card.snapshots[viewingId] ?? "";

  // Nothing preceded it: this is the card's first words, not a revision.
  const isFirst = previous.asOf === null && card.description.trim() === "";
  const parts = diffChars(previous.text, now);
  const changed = parts.some((part) => part.kind !== "same");

  return (
    <div className="mt-3 rounded-xl border border-(color:--c-e8e1d9) bg-(color:--c-faf7f1)">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13px] text-(color:--c-8b8177) transition hover:text-(color:--c-5a5149)"
      >
        <Chevron open={open} className="text-(color:--c-a79b8d)" />
        {isFirst
          ? "这是它第一次被写下"
          : `对照上一版 · ${timeTitle(currentWork, previous.asOf)}`}
        {!isFirst && !changed && (
          <span className="ml-auto text-[12px] text-(color:--c-b0a498)">与上一版相同</span>
        )}
      </button>

      {open && (
        <div className="border-t border-(color:--c-eee5da) px-4 py-3">
          {isFirst ? (
            <p className="text-[13px] leading-6 text-(color:--c-8b8177)">
              它之前没有任何版本，所以没有可对照的内容。
            </p>
          ) : (
            <p data-version-diff="" className="whitespace-pre-wrap break-words font-serif text-[16px] leading-8 text-(color:--c-5a5149)">
              {parts.map((part, index) => (
                <span key={index} className={markClass(part.kind)}>
                  {markNewlines(part.text, part.kind)}
                </span>
              ))}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
