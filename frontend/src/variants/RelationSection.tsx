import { ghostsAfter, liveShadowOf } from "../liveShadow";
import { project, relationFacing, relationsOf, versionAt } from "../model";
import { useSession } from "../session";
import type { Concept, Work } from "../types";
import { CategoryTag, RelationArrow } from "./cardCategoryUi";
import { DIFF_SIDE } from "../diff";
import { LiveCell, LiveGhostRow, liveMarkClass, liveMarkLabel } from "./liveShadowUi";
import { usePicker } from "./PickerHost";
import { ProposedFieldValues } from "./ProposedCard";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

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
  // 这一页只能看（单子 order-fix-readonly-import）：判锁的那几颗按钮灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const session = useSession();
  const openPicker = usePicker();
  const related = relationsOf(currentWork, concept.id);
  /**
   * 画着影子的时候这一段写不出去（L7）。判据同世界观页别处——`session.liveLocked`。
   */
  const locked = session.writeLocked;
  /**
   * 这一段上的影子。**认的是「这张卡是不是它的一端」**，不是排第几——关系不排序，
   * 而同一条关系在两端的卡上都要画得出来。
   */
  const shadow = liveShadowOf(
    session.liveLayers,
    { in: "relations", cardId: concept.id },
    (id) => currentWork.concepts.find((one) => one.id === id)?.title,
  );

  const addRelation = () => {
    if (locked) return;
    openPicker({
      kind: "concept",
      title: `「${concept.title}」和谁有关系`,
      current: null,
      exclude: [concept.id],
      onPick: (otherId) => {
        // 框开着的时候 live 才亮起来也拦得住：闸问的是按下那一刻的状态。
        if (session.writeLocked) return;
        session.setRelationId(session.insertRelation(concept.id, otherId));
        session.setSettingView("relation");
      },
    });
  };

  return (
    <div className="mt-8">
      <div className="mb-3 flex items-center justify-between">
        <div className="text-[14px] font-medium text-(color:--c-4f4842)">
          关系
          <span className="ml-2 text-[13px] font-normal text-(color:--c-978c82)">
            {related.length}
          </span>
        </div>
        <button disabled={elsewhere} title={elsewhere ? elsewhereStep("新建关系") : undefined}
          type="button"
          onClick={addRelation}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-6d6258) transition hover:border-(color:--c-c69745)"
        >
          ＋ 新建关系
        </button>
      </div>

      {/*
        新建那一条的绿影。**摆在最前**：关系不排序（`LiveSlot` 的 `relations` 那一支），
        所以这一族的绿影一律落在「这一组最前」那一格上。它排在「还没有关系」那句话
        之前也成立——那句话说的是真实那一份，候选不改它。
      */}
      {ghostsAfter(shadow, null).map((ghost, at) =>
        /*
          新建那一条带着字段值（C2 B 步，`relation.add` 的 `values`）：绿影底下照卡片上那一格画出来（`ProposedFieldValues`，同新建设定卡那张
          预览卡），整格新的绿。没带字段值的照旧只有那一行绿影。
        */
        ghost.fieldCells === undefined || ghost.fieldCells.length === 0 ? (
          <LiveGhostRow key={`rel-head-${at}`} ghost={ghost} indent="mb-2" />
        ) : (
          // 整块是新版那一侧（这条关系还不在书里，`DIFF_SIDE.after`）：显示旧版时连同底下那几格一起不画。
          <div key={`rel-head-${at}`} data-ghost-relation-fields="" className={`${DIFF_SIDE.after} mb-2`}>
            <LiveGhostRow ghost={ghost} indent="" />
            <div className="rounded-lg border border-dashed border-(color:--c-a8cdb4) bg-(color:--c-f2faf4) px-3 py-2">
              <ProposedFieldValues
                after={Object.fromEntries(ghost.fieldCells.map((cell) => [cell.key, { label: cell.label, value: cell.value }]))}
              />
            </div>
          </div>
        ),
      )}

      {related.length === 0 ? (
        <p className="rounded-xl border border-dashed border-(color:--c-ded5cb) px-4 py-6 text-center text-[13px] text-(color:--c-978c82)">
          还没有关系连着这张卡。
        </p>
      ) : (
        <div className="space-y-2">
          {related.map((relation) => {
            const mark = shadow.rows[relation.id];
            const markLabel = liveMarkLabel(mark, session.liveRecalled !== null);
            const facing = relationFacing(currentWork, relation, concept.id);
            const state = project(currentWork, relation, viewingId).state;
            return (
              <button
                type="button"
                key={relation.id}
                aria-label={`打开关系 ${facing.value} ${facing.otherTitle}`}
                onClick={() => {
                  session.setRelationId(relation.id);
                  session.setSettingView("relation");
                }}
                /*
                  有 live 记号就只给记号那一套，没记号才是白底（同设定卡那一行）。~~`bg-white … ${liveMarkClass(mark)}`~~：`bg-white` 在样式表里排在
                  记号那几色后面，量出来一直是白的（10-05，live 改关系卡的在场区间、切到沈砚那张卡看）。
                */
                className={`w-full rounded-xl border border-(color:--c-e4ddd5) px-4 py-3 text-left transition hover:border-(color:--c-c69745) ${mark !== undefined ? liveMarkClass(mark) : "bg-white"}`}
              >
                {/*
                  从这张卡看过去：值写在箭头上面（作者 10-06），箭头朝那一端（有向、这张卡是 a 端）或指回这张卡（这张卡是 b 端），无向就是一根线。
                  ~~「怀疑 → 程录事」，`type` 当线上的字摆在箭头前面~~。分类那颗小标签跟在后面（空就不挂）。
                */}
                <span className="flex items-center gap-2 text-[14px] text-(color:--c-4d4540)">
                  <RelationArrow
                    value={facing.value}
                    directed={relation.directed}
                    pointing={facing.arrow === "←" ? "left" : "right"}
                    live={
                      mark?.of === "changed" && mark.fields.some((one) => one.key === "value") ? (
                        <LiveCell mark={mark} field="value">
                          {facing.value}
                        </LiveCell>
                      ) : undefined
                    }
                  />
                  <span>{facing.otherTitle}</span>
                  <CategoryTag kind="relation" name={relation.type} mark={mark} />
                  {markLabel !== undefined && (
                    <span className="rounded bg-white/70 px-1.5 text-[11px] text-(color:--c-7c6f63)">
                      {markLabel}
                    </span>
                  )}
                  {state !== "active" && (
                    <span className="ml-auto text-[12px] text-(color:--c-a66060)">
                      {STATE_NOTE[state]}
                    </span>
                  )}
                </span>
                <span className="mt-1 line-clamp-2 text-[13px] leading-5 text-(color:--c-978c82)">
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
