import { project, relationFacing, relationsOf, versionAt } from "../model";
import { useSession } from "../session";
import type { Concept, Work } from "../types";
import { usePicker } from "./PickerHost";

const STATE_NOTE = {
  active: "",
  "not-yet": "此刻尚未出现",
  ended: "此刻已不成立",
} as const;

/**
 * The relations one concept takes part in, listed on its own card.
 *
 * A relation is not owned by either end — it is maintained from whichever card
 * the author happens to have open, and shows up on both. That is the whole
 * point: writing 「他怀疑程录事」 into 沈砚's description leaves 程录事's card
 * silent, and writing it into both leaves two copies to keep in step.
 */
export function RelationSection({
  currentWork,
  concept,
  viewingId,
}: {
  currentWork: Work;
  concept: Concept;
  viewingId: string | null;
}) {
  const session = useSession();
  const openPicker = usePicker();
  const related = relationsOf(currentWork, concept.id);

  const addRelation = () =>
    openPicker({
      kind: "concept",
      title: `「${concept.title}」和谁有关系`,
      current: null,
      exclude: [concept.id],
      onPick: (otherId) => {
        session.setRelationId(session.insertRelation(concept.id, otherId));
        session.setSettingView("relation");
      },
    });

  return (
    <div className="mt-8">
      <div className="mb-3 flex items-center justify-between">
        <div className="text-[14px] font-medium text-[#4f4842]">
          关系
          <span className="ml-2 text-[13px] font-normal text-[#a0958a]">
            {related.length}
          </span>
        </div>
        <button
          type="button"
          onClick={addRelation}
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#6d6258] transition hover:border-[#c69745]"
        >
          ＋ 新建关系
        </button>
      </div>

      {related.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[#ded5cb] px-4 py-6 text-center text-[13px] text-[#b0a498]">
          还没有关系连着这张卡。
        </p>
      ) : (
        <div className="space-y-2">
          {related.map((relation) => {
            const facing = relationFacing(currentWork, relation, concept.id);
            const state = project(currentWork, relation, viewingId).state;
            return (
              <button
                type="button"
                key={relation.id}
                aria-label={`打开关系 ${facing.type} ${facing.otherTitle}`}
                onClick={() => {
                  session.setRelationId(relation.id);
                  session.setSettingView("relation");
                }}
                className="w-full rounded-xl border border-[#e4ddd5] bg-white px-4 py-3 text-left transition hover:border-[#c69745]"
              >
                <span className="flex items-center gap-2 text-[14px] text-[#4d4540]">
                  <span className="font-medium">{facing.type}</span>
                  <span className="text-[#a79b8d]">{facing.arrow}</span>
                  <span>{facing.otherTitle}</span>
                  {state !== "active" && (
                    <span className="ml-auto text-[12px] text-[#a66060]">
                      {STATE_NOTE[state]}
                    </span>
                  )}
                </span>
                <span className="mt-1 block line-clamp-2 text-[13px] leading-5 text-[#978c82]">
                  {versionAt(currentWork, relation, viewingId).text ||
                    "还没有写这条关系"}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
