import type {
  Beat,
  Chapter,
  Material,
  PlanNode,
  TextRef,
  TimeNode,
  Work,
} from "../types";
import type { operations } from "./schema";
import type {
  BeatCreateBody,
  BeatPatchBody,
  ChapterTextBody,
  MaterialCreateBody,
  MaterialPatch,
  PlanNodeCreateBody,
  PlanNodeOrderBody,
  PlanNodePatchBody,
  TextRefCreateBody,
  TextRefPatchBody,
  TimeNodeCreateBody,
  TimeNodeLocationBody,
  TimeNodePatchBody,
} from "./writes";

/**
 * The consistency layer between the two halves of the contract (parent design
 * 3.5): the generated transport DTO in `schema.ts`, and the hand-written
 * domain model in `types.ts`. Types only — nothing here reaches the bundle.
 */

/** The transport shape of `GET /work`, read out of the generated schema. */
export type WorkDto =
  operations["get_work_work_get"]["responses"][200]["content"]["application/json"];

type Assert<T extends true> = T;

/** True only when `T` has no members left. Wrapped so a naked `never` cannot
 * distribute the conditional away and answer `never` instead of `true`. */
type Empty<T> = [T] extends [never] ? true : false;

/** Mutual assignability, for shapes with no domain counterpart to lean on. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * What design 3.5 asks for: the domain model must fit the shape the server
 * sends, and `npm run typecheck` goes red the day they part company.
 */
type _WorkFitsTheTransportShape = Assert<Work extends WorkDto ? true : false>;

/**
 * The same guarantee for the write half (design 5.1), and the reason it needs
 * saying separately: `writes.ts` reads every request body out of `schema.ts`,
 * but a `Body<O>` alias on its own **cannot fail**. Rename a field on a backend
 * model and the alias renames with it; a wrapper that forwards its argument
 * goes on compiling, and so does every caller that does not exist yet. The
 * check has to be pinned to something that did not move — the domain model —
 * or the acceptance criterion「后端改一个字段就当场红」is decoration.
 *
 * So: creates are pinned by whether the domain object can still *be* the body,
 * patches by whether every key they name is still a field the model has, and
 * the two order-shaped bodies — which have no domain counterpart — by their own
 * shape, exactly, so an added key is red too.
 */

// --- 创建：领域对象仍然能当这个端点的 body 用 -------------------------------

type _MaterialFitsItsCreateBody = Assert<
  Material extends MaterialCreateBody ? true : false
>;
type _BeatFitsItsCreateBody = Assert<Beat extends BeatCreateBody ? true : false>;
type _TextRefFitsItsCreateBody = Assert<
  TextRef extends TextRefCreateBody ? true : false
>;
type _TimeNodeFitsItsCreateBody = Assert<
  TimeNode extends TimeNodeCreateBody ? true : false
>;

/**
 * Minus its nested collection, which the write contract is explicit about: a
 * new node has no 对应正文, and one that did would still build each ref through
 * `POST /plan-nodes/{id}/text-refs`. The `Omit` is the point of the assertion —
 * it says the two differ by exactly that.
 */
type _PlanNodeFitsItsCreateBody = Assert<
  Omit<PlanNode, "textRefs"> extends PlanNodeCreateBody ? true : false
>;

/**
 * And the far side must keep refusing the key. A server that started accepting
 * `textRefs` would answer 200 for refs it never stored — the silent failure the
 * contract calls out as costing more than a loud one.
 */
type _PlanNodeCreateTakesNoNestedRefs = Assert<
  Empty<Extract<keyof PlanNodeCreateBody, "textRefs">>
>;

/** The chapter body is the text and nothing else; `wordCount` is derived. */
type _ChapterTextIsJustTheText = Assert<
  Pick<Chapter, "text"> extends ChapterTextBody ? true : false
>;

// --- 补丁：每个键都还是领域模型真有的字段 -----------------------------------

type _MaterialPatchNamesMaterialFields = Assert<
  keyof MaterialPatch extends keyof Material ? true : false
>;
type _BeatPatchNamesBeatFields = Assert<
  keyof BeatPatchBody extends keyof Beat ? true : false
>;
type _PlanNodePatchNamesPlanNodeFields = Assert<
  keyof PlanNodePatchBody extends keyof PlanNode ? true : false
>;
type _TextRefPatchNamesTextRefFields = Assert<
  keyof TextRefPatchBody extends keyof TextRef ? true : false
>;
type _TimeNodePatchNamesTimeNodeFields = Assert<
  keyof TimeNodePatchBody extends keyof TimeNode ? true : false
>;

/**
 * And the values each key still takes are the domain's own. `Patch<>` in
 * `writes.ts` decides nullability from the domain but keeps the wire's type
 * otherwise, so this is where a backend field that changed *type* rather than
 * name goes red — nothing else would notice until a caller exists.
 */
type _MaterialPatchTakesMaterialValues = Assert<
  Pick<Material, keyof MaterialPatch & keyof Material> extends Required<MaterialPatch>
    ? true
    : false
>;
type _BeatPatchTakesBeatValues = Assert<
  Pick<Beat, keyof BeatPatchBody & keyof Beat> extends Required<BeatPatchBody>
    ? true
    : false
>;
type _PlanNodePatchTakesPlanNodeValues = Assert<
  Pick<PlanNode, keyof PlanNodePatchBody & keyof PlanNode> extends Required<PlanNodePatchBody>
    ? true
    : false
>;
type _TextRefPatchTakesTextRefValues = Assert<
  Pick<TextRef, keyof TextRefPatchBody & keyof TextRef> extends Required<TextRefPatchBody>
    ? true
    : false
>;
type _TimeNodePatchTakesTimeNodeValues = Assert<
  Pick<TimeNode, keyof TimeNodePatchBody & keyof TimeNode> extends Required<TimeNodePatchBody>
    ? true
    : false
>;

/**
 * The timeline's first hard rule (write contract, 时间轴): `PATCH` may not move
 * a node. Moving crosses parents, so it needs the target parent *and* that
 * parent's complete new order together — a patch that could set `parentId`
 * alone would land a reparent with no sibling order. `parentId` and `position`
 * are both real `TimeNode` fields, so the assertion above cannot catch this
 * one; it needs its own.
 */
type _TimeNodePatchCannotMoveANode = Assert<
  Empty<Extract<keyof TimeNodePatchBody, "parentId" | "position">>
>;

// --- 重排与移动：整组完整顺序，不是「挪到第 N 位」 ---------------------------

type _PlanNodeOrderCarriesAWholeSiblingOrder = Assert<
  Same<PlanNodeOrderBody, { parentId: string | null; nodeIds: string[] }>
>;

type _TimeNodeLocationCarriesParentAndWholeOrder = Assert<
  Same<
    TimeNodeLocationBody,
    { parentId: string | null; orderedSiblingIds: string[] }
  >
>;
