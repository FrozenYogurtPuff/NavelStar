import type { ReplaceCategory, ReplacePreview } from "../bookReplace";
import { request, type Fetched, type WriteFailure } from "./writes";

/**
 * 全书替换后端那三条路（EXP-BATCH11 单 30；be-replace）。**暂定**：路由、请求体、回包的键在 REPLACE IFACE 到之前是照 `orders/order-be-book-replace.md`
 * 和 fe 提给 be 的那一版（CONTROL 转）写的；IFACE 到了照合同 + `schema.ts` 改这一个文件，`bookReplace.ts` / `BookReplace.tsx` 认的形状不动。
 */

export type ReplaceAsk = {
  readonly find: string;
  readonly replace: string;
  readonly matchCase: boolean;
  readonly categories: readonly ReplaceCategory[];
};

/** 替换那一下回的：撤回要的那个 id、换了几处。 */
export type ReplaceDone = { readonly undoId: string; readonly replaced: number };

/** 撤回一步回的：撤不了的那几样（替换之后又改过的）——作者认得出的名字。 */
export type ReplaceUndone = { readonly notUndone: readonly string[] };

/** 替换回 409（预览之后书变了）：调用方重新预览。 */
export type ReplaceOutcome = { ok: true; done: ReplaceDone } | { ok: false; stale: true } | { ok: false; stale: false; failure: WriteFailure };

export async function previewReplace(ask: ReplaceAsk): Promise<Fetched<ReplacePreview>> {
  const answered = await request("/replace/preview", "POST", ask);
  if (!answered.ok) return answered;
  return { ok: true, value: answered.payload as ReplacePreview };
}

export async function runReplace(ask: ReplaceAsk, revision: number, keys: readonly string[]): Promise<ReplaceOutcome> {
  const answered = await request("/replace", "POST", { ...ask, revision, include: keys });
  if (answered.ok) return { ok: true, done: answered.payload as ReplaceDone };
  if (answered.failure.kind === "stale_preview" || answered.failure.kind === "revision_conflict") return { ok: false, stale: true };
  return { ok: false, stale: false, failure: answered.failure };
}

export async function undoReplace(undoId: string): Promise<Fetched<ReplaceUndone>> {
  const answered = await request(`/replace/${encodeURIComponent(undoId)}/undo`, "POST");
  if (!answered.ok) return answered;
  return { ok: true, value: answered.payload as ReplaceUndone };
}
