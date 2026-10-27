import { EFFORT_LABELS } from "../settings/panel";
import type { RoundModelInfo } from "./roundUsage";

/**
 * 换模型、换思维链强度那一行（作者 10-27：「从「允许修改·连贯」换到「允许修改·复核」 这个很好。现在切换模型，切换思维链强度的时候，也要加这种分隔符」；
 * 单子 order-fe-model-change-line，CONTROL 定）。
 *
 * **不另记，按相邻两轮比**：每一轮已经记下作者选的档案、模型、强度（`round_model`，前端 `RoundModelInfo`）。这一轮和上一条有记录的那一轮选的不一样，就在
 * 这一轮上面画一行。所以只有真的用新的发过话以后才有这一行——下拉里来回点、没发话不留线；旧对话里换过的地方也补得上。不加表、不动后端。
 *
 * - **比的是作者选的**（`profileName` / `model` / `reasoningEffort`），不是实际回话的（`responded` / `sentEfforts`）：回话的跟选的不一样，气泡抬头已经写了
 *   （`modelLabel` 的「选的 X · 实际 Y」），这一行只管作者换没换。
 * - 一样一样比，各记各的「上一条有记录的」：哪一边没有记录（`null`，老轮次从存档推的那种只有回话的模型名）那一样不比；都不比就不画。
 * - 模型名一样、档案换了：模型那一格写成「档案名 · 模型名」，看得出换了。
 */

/** 比的那几格：作者选的档案、模型、强度。 */
export type PickedModel = Pick<RoundModelInfo, "profileName" | "model" | "reasoningEffort">;

/** 强度用底栏那五个词（low / mid / high / xhigh / max）；认不出的照原样。 */
const effortWord = (effort: string): string => (EFFORT_LABELS as Record<string, string>)[effort] ?? effort;

/**
 * 两轮之间那一行的字；没换（或者换的那几样都比不了）是 `null`。
 * - 只换模型：「模型从「A」换到「B」」；只换强度：「思维链强度从「mid」换到「high」」；两样都换：一行，中间一个逗号。
 */
export function modelChangeText(before: PickedModel | null, after: PickedModel | null): string | null {
  if (before === null || after === null) return null;
  const parts: string[] = [];
  if (before.model !== null && after.model !== null) {
    if (before.model !== after.model) {
      parts.push(`模型从「${before.model}」换到「${after.model}」`);
    } else if (before.profileName !== null && after.profileName !== null && before.profileName !== after.profileName) {
      parts.push(`模型从「${before.profileName} · ${before.model}」换到「${after.profileName} · ${after.model}」`);
    }
  }
  if (before.reasoningEffort !== null && after.reasoningEffort !== null && before.reasoningEffort !== after.reasoningEffort) {
    parts.push(`思维链强度从「${effortWord(before.reasoningEffort)}」换到「${effortWord(after.reasoningEffort)}」`);
  }
  return parts.length === 0 ? null : parts.join("，");
}

/**
 * 第 i 轮（屏幕上的下标）上面那一行的字。键只会是 1 起；没换就没有那个键。模型（连档案）、强度各记各的上一条有记录的值：中间夹着一轮老轮次（没记录），
 * 照样跟再前面那一轮比。
 */
export function modelChangesBeforeRounds(rounds: readonly { readonly model?: RoundModelInfo | null }[]): ReadonlyMap<number, string> {
  const placed = new Map<number, string>();
  let lastModel: Pick<RoundModelInfo, "profileName" | "model"> | null = null;
  let lastEffort: string | null = null;
  rounds.forEach((round, index) => {
    const info = round.model ?? null;
    if (info === null) return;
    const before: PickedModel = { profileName: lastModel?.profileName ?? null, model: lastModel?.model ?? null, reasoningEffort: lastEffort };
    const text = modelChangeText(before, info);
    if (text !== null) placed.set(index, text);
    if (info.model !== null) lastModel = { profileName: info.profileName, model: info.model };
    if (info.reasoningEffort !== null) lastEffort = info.reasoningEffort;
  });
  return placed;
}
