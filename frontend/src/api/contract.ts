import type { Work } from "../types";
import type { operations } from "./schema";

/**
 * The consistency layer between the two halves of the contract (parent design
 * 3.5): the generated transport DTO in `schema.ts`, and the hand-written
 * domain model in `types.ts`. Types only — nothing here reaches the bundle.
 */

/** The transport shape of `GET /work`, read out of the generated schema. */
export type WorkDto =
  operations["get_work_work_get"]["responses"][200]["content"]["application/json"];

type Assert<T extends true> = T;

/**
 * True only for a bare open object — the type you get when a schema says
 * "an object" and nothing else.
 */
type IsBareOpenObject<T> = [T] extends [{ [key: string]: unknown }]
  ? [{ [key: string]: unknown }] extends [T]
    ? true
    : false
  : false;

/**
 * What design 3.5 asks for: the domain model must fit the shape the server
 * sends, and `npm run typecheck` goes red the day they part company.
 */
type _WorkFitsTheTransportShape = Assert<Work extends WorkDto ? true : false>;

/**
 * …and the reason the line above cannot do that job yet, stated out loud
 * instead of passing vacuously.
 *
 * `backend/app.py` declares `GET /work` as returning `dict[str, Any]` and the
 * backend has no response models at all, so its OpenAPI document describes the
 * response as an object with no properties. The generated DTO is therefore
 * `{ [key: string]: unknown }`, which every `Work` satisfies and which would
 * keep satisfying it after any drift.
 *
 * This assertion holds *only while that is true*. Give `GET /work` a response
 * model on the backend and this line stops compiling — which is the prompt to
 * delete it, because by then `_WorkFitsTheTransportShape` above has teeth.
 */
type _TransportShapeIsStillUntyped = Assert<IsBareOpenObject<WorkDto>>;
