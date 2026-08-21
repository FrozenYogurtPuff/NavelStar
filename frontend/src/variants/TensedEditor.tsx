import { project, timeTitle, versionAt } from "../model";
import { useSession, type CardKind } from "../session";
import type { Tensed, Work } from "../types";
import { usePicker } from "./PickerHost";
import { VersionRail } from "./VersionRail";

const STATE_WORD = {
  active: "成立",
  "not-yet": "尚未出现",
  ended: "已不成立",
} as const;

/**
 * Everything below a tensed card's heading: the moment strip, the description
 * for the moment being viewed, and the existence range.
 *
 * Concepts and relations render the same instance of this. The PRD asks that
 * an author "learn it once and know both" — the way to guarantee that is to
 * make divergence structurally impossible, not to remember not to diverge.
 * `project()` exists once in the model for the same reason.
 */
export function TensedEditor({
  currentWork,
  kind,
  id,
  card,
  viewingId,
  nowId,
  onView,
}: {
  currentWork: Work;
  kind: CardKind;
  id: string;
  card: Tensed;
  viewingId: string | null;
  nowId: string | null;
  onView: (timeId: string | null) => void;
}) {
  const session = useSession();
  const openPicker = usePicker();

  const inForce = versionAt(currentWork, card, viewingId);
  const own = viewingId !== null && viewingId in card.snapshots;
  // 初始 is always the card's own words, so it is never inherited.
  const inherited = viewingId !== null && !own;
  const state = project(currentWork, card, viewingId).state;

  const pickBoundary = (
    field: "existsFrom" | "existsUntil",
    title: string,
    current: string | null,
  ) =>
    openPicker({
      kind: "time",
      title,
      current,
      onPick: (picked) => session.setCardExistence(kind, id, { [field]: picked }),
    });

  return (
    <>
      <div className="mt-6">
        <VersionRail
          currentWork={currentWork}
          card={card}
          viewingId={viewingId}
          nowId={nowId}
          onView={onView}
        />
      </div>

      <textarea
        aria-label="描述"
        readOnly={inherited}
        value={inForce.text}
        onChange={(event) =>
          session.writeCardText(kind, id, viewingId, event.target.value)
        }
        className={`mt-4 h-56 w-full resize-none rounded-xl border p-5 font-serif text-[19px] leading-9 outline-none ${
          inherited
            ? "border-[#e8e1d9] bg-[#f7f4ef] text-[#7b736c]"
            : "border-[#e4ddd5] bg-white text-[#3b3631] focus:border-[#c69745]"
        }`}
      />

      {/* Viewing a moment this card has no words of its own at, the author is
          reading an inherited version. Letting them type here would fork a new
          version they never asked for — the timeline would show a change, the
          reference count would go up, and they were only looking. One click
          buys out a whole class of accidents. */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#a0958a]">
        {inherited ? (
          <>
            <span>
              这一刻沿用《{timeTitle(currentWork, inForce.asOf)}》的版本
            </span>
            <button
              type="button"
              onClick={() =>
                session.writeCardText(kind, id, viewingId, inForce.text)
              }
              className="font-medium text-[#9a5a00] hover:underline"
            >
              从这一刻起改写
            </button>
          </>
        ) : viewingId === null ? (
          <span>这是初始版本，早于全部时刻。</span>
        ) : (
          <>
            <span>这一版从《{timeTitle(currentWork, viewingId)}》起</span>
            <button
              type="button"
              onClick={() => session.clearCardVersion(kind, id, viewingId)}
              className="text-[#a66060] hover:underline"
            >
              删除这一刻的版本
            </button>
          </>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-[#e0d6c9] bg-[#faf7f1] px-4 py-3">
        <span className="text-[13px] text-[#a0958a]">存在区间</span>
        <button
          type="button"
          aria-label="存在起点"
          onClick={() =>
            pickBoundary("existsFrom", "从哪一刻起成立", card.existsFrom)
          }
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#504840] transition hover:border-[#c69745]"
        >
          自 {card.existsFrom ? timeTitle(currentWork, card.existsFrom) : "初始"} 起
        </button>
        <button
          type="button"
          aria-label="存在终点"
          onClick={() =>
            pickBoundary("existsUntil", "到哪一刻为止", card.existsUntil)
          }
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#504840] transition hover:border-[#c69745]"
        >
          至 {card.existsUntil ? timeTitle(currentWork, card.existsUntil) : "一直"} 止
        </button>
        {/* The range itself is abstract; what the author wants to know is
            whether the moment they are looking at counts. */}
        <span
          className={`ml-auto text-[13px] ${
            state === "active" ? "text-[#6f8a76]" : "text-[#a66060]"
          }`}
        >
          这一刻（{timeTitle(currentWork, viewingId)}）：{STATE_WORD[state]}
        </span>
      </div>
    </>
  );
}
