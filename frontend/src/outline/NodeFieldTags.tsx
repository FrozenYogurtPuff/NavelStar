import { markClass } from "../diff";
import { nodeFieldTags, type NodeFieldTag, type NodeFieldValues } from "../fieldTemplates";
import type { FieldDef } from "../types";
import { LiveHit } from "../variants/liveShadowUi";

/**
 * 计划节点那一行的字段小标签（C2 B 步，作者 10-10）：作者看过的样子是 `└ 超市里的九条怜  [↘] [铺垫]`。
 *
 * - **单选 / 多选**的值画成小标签，一个选中的选项一枚（选项文字原样，`↘ 下行`）；
 * - **任意值**画成一枚淡色短签：长了截断，悬停看全（`title`）；
 * - 按节点所在那条线的节点模板次序画（`nodeFieldTags`），没填的格子不画，线没有模板整块不画。不画折线图。
 * - `change`：live 里这一行正亮着的「改字段值」（`plan.node.fields` 的 `values`）：改到的那几格画「旧的划掉、新的绿」，一枚一枚的（不是
 *   拼成一串再逐字比——「铺垫」→「转折」逐字画会读成两个字一红一绿），没改到的格子照常画。`before` 是提议那一刻那几格的值（base），
 *   `after` 的键就是改了哪几格；清掉那一格（after 是空值）就只有旧的划掉，原来没填就只有新的。
 *
 * 大纲那一行（`OutlineWorkbench` 的 `OutlineRowView`）和新添节点的绿影都用这一个，别处不另画一份。
 *
 * `spread`（大纲那一行、绿影那一行，作者 10-21：「tag标签显示不完的话，可以在第二行、第三行继续右对齐显示标签进行接续」）：外面那一层不成盒子
 * （`display: contents`），每一枚自己是那一行里的一格——放不下的一枚一枚往下折，不是整组一起折。这时 `className` 不用（那一层没有盒子），
 * 每一枚另挂 `tagClassName`（排位子、压淡：`opacity` 挂在不成盒子的那一层上不起作用）；live 里一格的「旧的划掉 + 新的绿」算一枚，一起折。
 */
export type NodeFieldsChange = { before: NodeFieldValues; after: NodeFieldValues; faint: boolean };

const OPTION_TAG = "inline-flex shrink-0 items-center rounded-md bg-(color:--c-ece5f1) px-1.5 text-[11.5px] leading-[18px] text-(color:--c-6a5a7e)";
const TEXT_TAG = "inline-block min-w-0 max-w-[9em] truncate rounded-md bg-(color:--c-f3efea) px-1.5 text-[11.5px] leading-[18px] text-(color:--c-a39689)";

function Tag({ tag, diff, faint = false, className = "" }: { tag: NodeFieldTag; diff?: "removed" | "added"; faint?: boolean; className?: string }) {
  return (
    <span
      data-node-field-tag={tag.kind}
      data-field-name={tag.name}
      data-diff={diff}
      title={`${tag.name}：${tag.text}`}
      className={`${tag.kind === "option" ? OPTION_TAG : TEXT_TAG} ${diff !== undefined ? markClass(diff, faint) : ""} ${className}`}
    >
      {tag.text}
    </span>
  );
}

export function NodeFieldTags({
  fields,
  values,
  change = null,
  className = "",
  spread = false,
  tagClassName = "",
}: {
  fields: readonly FieldDef[];
  values: NodeFieldValues;
  change?: NodeFieldsChange | null;
  className?: string;
  spread?: boolean;
  tagClassName?: string;
}) {
  if (fields.length === 0) return null;
  const parts = fields.map((field) => {
    const changed = change !== null && field.id in change.after;
    if (!changed) return { field, tags: nodeFieldTags([field], values), live: null };
    return {
      field,
      tags: [],
      live: {
        removed: nodeFieldTags([field], { [field.id]: change.before[field.id] ?? null }),
        added: nodeFieldTags([field], { [field.id]: change.after[field.id] }),
      },
    };
  });
  // 「旧的划掉」和「新的绿」逐枚比：同一枚（同一个选项文字）两边都有就是没动，照常画。
  const shown = parts.filter((part) => part.tags.length > 0 || (part.live !== null && (part.live.removed.length > 0 || part.live.added.length > 0)));
  if (shown.length === 0) return null;
  return (
    <span data-node-field-tags="" className={spread ? "contents" : `flex min-w-0 items-center gap-1 ${className}`}>
      {shown.map(({ field, tags, live }) =>
        live === null ? (
          tags.map((tag, at) => <Tag key={`${field.id}-${at}`} tag={tag} className={tagClassName} />)
        ) : (
          <LiveHit key={field.id} className={`inline-flex min-w-0 items-center gap-1 ${tagClassName}`}>
            <span data-live-field={field.name} className="inline-flex min-w-0 items-center gap-1">
              {live.removed
                .filter((tag) => !live.added.some((one) => one.text === tag.text))
                .map((tag, at) => (
                  <Tag key={`removed-${at}`} tag={tag} diff="removed" faint={change?.faint} />
                ))}
              {live.added.map((tag, at) =>
                live.removed.some((one) => one.text === tag.text) ? (
                  <Tag key={`kept-${at}`} tag={tag} />
                ) : (
                  <Tag key={`added-${at}`} tag={tag} diff="added" faint={change?.faint} />
                ),
              )}
            </span>
          </LiveHit>
        ),
      )}
    </span>
  );
}
