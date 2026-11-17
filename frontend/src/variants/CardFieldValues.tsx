import { markClass } from "../diff";
import { valueDisplay } from "../fieldTemplates";
import type { LiveFaint, LiveFieldDiff } from "../liveShadow";
import type { FieldDef, FieldValue } from "../types";
import { LiveHit } from "./liveShadowUi";

/**
 * 卡上那几格字段值（C2，作者 10-10）的样子：卡片、浮窗、列表行都用这一个，别处不另画一份。
 *
 * - `values` 是**这一刻**的值（`model.ts` 的 `fieldValuesAt`，每个字段各自取最近一次）；字段表是卡分类上的那一份（`fieldsOfCategory`）。
 * - `live`：变更清单里正亮着的那一条改的这几格（`liveFieldsOf` 里 key 是 `fieldLiveKey(字段 id)` 的那几条，标签是字段名、前后是显示的字）。
 *   画法是作者定的「旧的划掉、新的绿」——**整格**换，不逐字（「正派」→「反派」逐字画会读成「正反派」）。
 * - `compact`：列表行那一种，只摆填了的那几格的值、一行（「正派 · 金丹」），字段名放进 `title` 里悬停看；没填的、没字段的整格不画。
 */
export const FIELD_LIVE_KEY_PREFIX = "field:";
export const fieldLiveKey = (fieldId: string): string => `${FIELD_LIVE_KEY_PREFIX}${fieldId}`;

/** `liveFieldsOf` 回的那一串里，字段值那几条（别的 key 是登场退场、分类、关系的值那几格）。 */
export function fieldLiveDiffs<T extends LiveFieldDiff>(diffs: readonly T[]): T[] {
  return diffs.filter((diff) => diff.key.startsWith(FIELD_LIVE_KEY_PREFIX));
}

type LiveDiff = LiveFieldDiff & Partial<LiveFaint>;

/**
 * 一格的前后，**整格**换：旧的划掉、新的绿（作者 10-10 定的字段值画法）。设定卡上别的短格（登场 / 退场那两头、分类那一格）live 时也画这一种
 * ——它们和字段值一样是一个值换成另一个值，逐字画会读成拼起来的一个词（「正派」→「反派」读成「正反派」）。
 */
export function LiveWholeDiff({ diff }: { diff: LiveDiff }) {
  const faint = diff.faint === true;
  return (
    <LiveHit className="inline" faint={faint}>
      {diff.before !== "" && (
        <span data-diff="removed" className={`px-0.5 ${markClass("removed", faint)}`}>
          {diff.before}
        </span>
      )}
      {diff.before !== "" && diff.after !== "" && " "}
      {diff.after !== "" && (
        <span data-diff="added" className={`px-0.5 ${markClass("added", faint)}`}>
          {diff.after}
        </span>
      )}
    </LiveHit>
  );
}

export function CardFieldValues({
  fields,
  values,
  live = [],
  compact = false,
}: {
  fields: readonly FieldDef[];
  values: Record<string, FieldValue>;
  live?: readonly LiveDiff[];
  compact?: boolean;
}) {
  if (fields.length === 0) return null;
  const liveOf = (field: FieldDef) => live.find((diff) => diff.key === fieldLiveKey(field.id));

  if (compact) {
    const shown = fields
      .map((field) => ({ field, text: valueDisplay(field, values[field.id]), diff: liveOf(field) }))
      .filter((one) => one.text !== "" || one.diff !== undefined);
    if (shown.length === 0) return null;
    return (
      <span data-card-field-values="compact" className="truncate text-[12px] text-(color:--c-8a7f75)">
        {shown.map(({ field, text, diff }, at) => (
          <span key={field.id} data-field-name={field.name} title={`${field.name}：${text}`}>
            {at > 0 && <span className="px-1 text-(color:--c-c9bfb5)">·</span>}
            {diff !== undefined ? <LiveWholeDiff diff={diff} /> : text}
          </span>
        ))}
      </span>
    );
  }

  return (
    <dl data-card-field-values="full" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px] leading-6">
      {fields.map((field) => {
        const diff = liveOf(field);
        const text = valueDisplay(field, values[field.id]);
        return (
          <div key={field.id} data-field-name={field.name} className="contents">
            <dt className="text-(color:--c-8a7f75)">{field.name}</dt>
            <dd className="min-w-0 text-(color:--c-3d3530)">
              {diff !== undefined ? <LiveWholeDiff diff={diff} /> : text === "" ? <span className="text-(color:--c-c9bfb5)">未填</span> : text}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
