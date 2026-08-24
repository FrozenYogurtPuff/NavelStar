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
 * What design 3.5 asks for: the domain model must fit the shape the server
 * sends, and `npm run typecheck` goes red the day they part company.
 */
type _WorkFitsTheTransportShape = Assert<Work extends WorkDto ? true : false>;
