import type { ReactNode } from "react";
import { project, timeTitle, versionAt } from "../model";
import { useSession, type CardKind } from "../session";
import type { Tensed, Work } from "../types";
import { useExistenceGate } from "./ExistenceHost";
import { usePicker } from "./PickerHost";
import { VersionDiff } from "./VersionDiff";
import { VersionRail } from "./VersionRail";

/**
 * Everything below a tensed card's heading: when it is on stage, the moment
 * strip, and what it says at the moment being viewed.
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
  heading,
}: {
  currentWork: Work;
  kind: CardKind;
  id: string;
  card: Tensed;
  viewingId: string | null;
  nowId: string | null;
  onView: (timeId: string | null) => void;
  /** The card's own top matter, which differs between a concept and a relation. */
  heading: ReactNode;
}) {
  const session = useSession();
  const existenceGate = useExistenceGate();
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
    unbound: "initial" | "forever",
  ) =>
    openPicker({
      kind: "time",
      title,
      current,
      unbound,
      // 落点一：作者自己在这张卡上改。不直接写下去——收窄区间会让区间外的版本
      // 当场读不到，那道门先去问一句会有几份，有代价才拦。变更清单里的「采纳」
      // 走的是同一道门（`VariantAWrite` 的 `applyToWork`）：作者按采纳和自己
      // 来点这颗按钮，后果一模一样，不该只有一条路上有话说。
      onPick: (picked) => {
        void existenceGate(kind, id, { [field]: picked });
      },
    });

  return (
    <>
      {/* The rail sits above everything, including the card's own name: it is
          the lens the rest of the card is read through, not a field on it. */}
      <VersionRail
        currentWork={currentWork}
        card={card}
        viewingId={viewingId}
        nowId={nowId}
        onView={onView}
      />

      {/* The name and the stretch it exists for read as one statement — 「沈砚，
          自始至终」 — so they share a line. The row is built here rather than
          asked of the caller: a concept heading and a relation heading differ,
          and neither should have to know where the range goes. Bottom-aligned,
          so the range sits beside the title itself rather than the tag above
          it. */}
      <div className="mt-7 flex items-end gap-6">
        <div className="min-w-0 flex-1">{heading}</div>

        {/* On stage before what it says: the range decides whether there is
            anything to read at all. */}
        <div className="flex w-1/2 shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-xl border border-[#e0d6c9] bg-[#faf7f1] px-4 py-3">
          <span className="flex items-center gap-2.5">
            <span className="text-[13px] text-[#a0958a]">登场时间</span>
            <button
              type="button"
              aria-label="登场时间"
              onClick={() =>
                pickBoundary("existsFrom", "从哪一刻起登场", card.existsFrom, "initial")
              }
              className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[13px] text-[#504840] transition hover:border-[#c69745]"
            >
              {card.existsFrom ? timeTitle(currentWork, card.existsFrom) : "初始"}
            </button>
          </span>
          <span className="text-[#c2b6a9]">→</span>
          <span className="flex items-center gap-2.5">
            <span className="text-[13px] text-[#a0958a]">退场时间</span>
            <button
              type="button"
              aria-label="退场时间"
              onClick={() =>
                pickBoundary("existsUntil", "到哪一刻退场", card.existsUntil, "forever")
              }
              className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[13px] text-[#504840] transition hover:border-[#c69745]"
            >
              {card.existsUntil ? timeTitle(currentWork, card.existsUntil) : "结束"}
            </button>
          </span>
        </div>
      </div>

      {state !== "active" ? (
        /* Outside its range the card has nothing to say, so the box shuts
           rather than showing words that do not apply here. */
        <div className="mt-4 grid h-56 w-full place-items-center rounded-xl border border-dashed border-[#ded5cb] bg-[#f4f1ec] px-6 text-center">
          <div>
            <div className="text-[15px] text-[#8b8177]">
              {`此刻这个${kind === "relation" ? "关系" : "设定"}${
                state === "not-yet" ? "尚未登场" : "已经退场"
              }`}
            </div>
            <div className="mt-1.5 text-[13px] text-[#b0a498]">
              {state === "not-yet"
                ? `登场时间是「${timeTitle(currentWork, card.existsFrom)}」`
                : `退场时间是「${timeTitle(currentWork, card.existsUntil)}」`}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="relative mt-4">
            {/* Words carried forward from an earlier moment: say where they were
                written, inside the box that is showing them, and make it the way
                there. This is navigation — 「去看这一版是从哪儿来的」 — and it is
                deliberately not the 更新当前版本 button below the box, which is an
                edit. Reading and forking are different intents and get different
                controls. */}
            {inherited && (
              <button
                type="button"
                onClick={() => onView(inForce.asOf)}
                className="absolute left-4 top-4 rounded-md border border-[#e0d6c9] bg-white/85 px-2 py-1 text-[12px] text-[#8b7f72] transition hover:border-[#c69745] hover:text-[#5a5149]"
              >
                跳转到当前版本起始位置{" "}
                <span className="text-[#8b5716]">
                  {timeTitle(currentWork, inForce.asOf)}
                </span>
              </button>
            )}
            <textarea
              aria-label="描述"
              readOnly={inherited}
              value={inForce.text}
              onChange={(event) =>
                session.writeCardText(kind, id, viewingId, event.target.value)
              }
              className={`h-56 w-full resize-none rounded-xl border font-serif text-[19px] leading-9 outline-none ${
                inherited
                  ? // Room for the marker sitting over the corner of the box.
                    "px-5 pb-5 pt-16 border-[#e8e1d9] bg-[#f7f4ef] text-[#7b736c]"
                  : "p-5 border-[#e4ddd5] bg-white text-[#3b3631] focus:border-[#c69745]"
              }`}
            />
          </div>

          {/* Viewing a moment this card has no words of its own at, the author
              is reading an inherited version. Letting them type here would fork
              a version they never asked for — the timeline would show a change
              and the reference count would rise, and they were only looking.
              One click buys out a whole class of accidents. */}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#a0958a]">
            {inherited ? (
              <>
                <span>沿用 {timeTitle(currentWork, inForce.asOf)} 版本</span>
                <button
                  type="button"
                  onClick={() =>
                    session.writeCardText(kind, id, viewingId, inForce.text)
                  }
                  className="font-medium text-[#9a5a00] hover:underline"
                >
                  更新当前版本
                </button>
              </>
            ) : viewingId === null ? (
              <span>这是初始版本，早于全部时间点。</span>
            ) : (
              <>
                {/* Same shape as the inherited row above: a plain word saying
                    what this moment is, then the one thing you can do about it
                    picked out in weight. */}
                <span>更新</span>
                <button
                  type="button"
                  onClick={() => session.clearCardVersion(kind, id, viewingId)}
                  className="font-medium text-[#a66060] hover:underline"
                >
                  删除当前版本
                </button>
              </>
            )}
          </div>

          {own && (
            <VersionDiff
              currentWork={currentWork}
              card={card}
              viewingId={viewingId}
            />
          )}
        </>
      )}
    </>
  );
}
