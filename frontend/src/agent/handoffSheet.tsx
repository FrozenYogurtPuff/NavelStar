import type { ReactNode } from "react";
import type { Handoff } from "../api/handoffs";
import { HANDOFF_LABELS, handoffRows } from "./handoff";
import { EDIT_HINTS, editable, LOCKED_HINT, type Draft } from "./handoffEdit";
import { Bullets, FIELD, GrowingField, Paragraphs } from "./handoffParts";
import { ParagraphLink } from "./paragraphLinks";
import { handoffPlaceJump, handoffRef, handoffRefJump, handoffWhere, type HandoffWhere, type LookupChapterName } from "./toolSummary";

/**
 * 交接单那几格，分「任务 / 人物 / 约束 / 交接笔记」四组（作者 10-28「重新设计一下交接单卡」；单子 order-fe-handoff-redesign）。**对话框里、卡上展开都画这
 * 一份**（返修 fix1，作者：「尽可能降低用户看的门槛，类似章纲一样在小窗里也能看，但是也能打开modal」）：一个组件、两种密度——
 *
 * - `dialog`：组名 13px、每格标题 13px 粗一档；要完成什么 14px、行距松（同读书）；人物两格宽的时候并排两栏；格与格 16px。
 * - `card`：卡上小窗里，字号收一档——正文一律 13px，标题 12px 粗一档，组名同对话框的样子小一号；不并排；格与格 12px。
 *
 * 成段的两格（要完成什么、思路）每段首字缩进两个字；一条一条的圆点悬挂缩进；要照应的前文每一处是段号链接（`ParagraphLink`，挂在哪一层就照哪一层跳：对话框里
 * 先关框再跳，卡上直接跳）。「写在哪」是「任务」那一组的第一格（作者 10-28 返修 fix2：「第3章 青绫纸•在第2段后插入 这部分可以展示在交接单里，而不是表头」；
 * ~~对话框在头部、卡上在抬头下面那一行~~）：说在哪的那一句（`handoffWhere`，章名可点、照上面那一路跳），段落开头那几个字退成下面一行淡色小字。
 *
 * 改（`edit`，只有对话框里给）：每一格就在它的位置变成框，组、标题、先后、间距不动；能改的空格子也摆出来，摆在它本来的先后上；「要照应的前文」照旧显示，
 * 旁边一句「跟 AI 说才能改」。409 之后现在那一版和框里不一样的那几格，框下面一行「现在那一版：…」。
 *
 * 交回四组（几个 `<section>`，空组不出）；组与组之间多远由外面那一层定。
 */

export type SheetDensity = "dialog" | "card";

/** 改的时候：框里的字、409 之后现在那一版（没冲突是 `null`）、改了哪一格。 */
export type SheetEdit = {
  readonly draft: Draft;
  readonly current: Draft | null;
  readonly onChange: (key: keyof Draft) => (event: { target: { value: string } }) => void;
};

/** 四组和每组里那几格（`HANDOFF_LABELS` 的键）。 */
const GROUPS: readonly { id: string; label: string; keys: readonly (keyof typeof HANDOFF_LABELS)[]; pair?: boolean }[] = [
  { id: "task", label: "任务", keys: ["place", "goal", "length"] },
  { id: "people", label: "人物", keys: ["viewpoint", "characters"], pair: true },
  { id: "rules", label: "约束", keys: ["avoid", "refs", "details"] },
  { id: "notes", label: "交接笔记", keys: ["approach", "open_questions"] },
];

/**
 * 交接单那颗「复制」复制的字（单子 order-fe-copy-everywhere 第 2 条）：第一行「交接单（第 N 版）」，下面照四组的先后一格一行「写在哪：…」「要完成什么：…」，
 * 一条一条的那几格先一行「不许写的：」、下面一条一行「· …」；空格子不出（同 `handoffRows`）。「写在哪」是卡上、框里那一句（`handoffWhere`），段落开头那几个字
 * 不带。成段的格子（要完成什么、思路）里 AI 的换行照留。
 */
export function handoffCopyText(handoff: Handoff, lookupChapterName: LookupChapterName): string {
  const rows = handoffRows(handoff.handoff, lookupChapterName);
  const where = handoffWhere(handoff.handoff, lookupChapterName);
  const lines = GROUPS.flatMap((group) => group.keys).flatMap((key) => {
    const row = rows.find((one) => one.key === key);
    if (row === undefined) return [];
    if ("items" in row) return [`${row.label}：`, ...row.items.map((item) => `· ${item}`)];
    return [`${row.label}：${key === "place" && where !== null ? where.place : row.text}`];
  });
  return [`交接单（第 ${handoff.version} 版）`, ...lines].join("\n");
}

/** 两种密度各自的样子。字号、粗细写成行内样式：vitest 按算出来的断。 */
const LOOK: Readonly<
  Record<SheetDensity, { title: { fontSize: string; fontWeight: number }; group: { fontSize: string; fontWeight: number }; cells: string; groupGap: string }>
> = {
  dialog: { title: { fontSize: "13px", fontWeight: 500 }, group: { fontSize: "13px", fontWeight: 600 }, cells: "mt-3 space-y-4", groupGap: "mt-3" },
  card: { title: { fontSize: "12px", fontWeight: 500 }, group: { fontSize: "12px", fontWeight: 600 }, cells: "mt-2 space-y-3", groupGap: "mt-2" },
};

/** 「要完成什么」在对话框里是整张单子的主文：大一号、行距松一点（同读书）；卡上收一档同别的格。框里字号行高同显示时。 */
export const sheetTextClass = (key: string, density: SheetDensity): string =>
  density === "dialog" && key === "goal" ? "text-[14px] leading-[1.85]" : "text-[13px] leading-6";

export function HandoffSheet({
  handoff,
  lookupChapterName,
  density,
  edit,
}: {
  handoff: Handoff;
  lookupChapterName: LookupChapterName;
  density: SheetDensity;
  edit: SheetEdit | null;
}) {
  const look = LOOK[density];
  const rows = handoffRows(handoff.handoff, lookupChapterName);
  const where = handoffWhere(handoff.handoff, lookupChapterName);
  const whereJump = handoffPlaceJump(handoff.handoff, lookupChapterName);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const refs = handoff.handoff.refs.flatMap((ref) => {
    const label = handoffRef(ref, lookupChapterName);
    if (label === null) return [];
    const jump = handoffRefJump(ref);
    return [jump === null ? label : <ParagraphLink chapterId={jump.chapterId} from={jump.from} to={jump.to} label={label} />];
  });

  const cell = (key: keyof typeof HANDOFF_LABELS): ReactNode => {
    const row = byKey.get(key);
    const editing = edit !== null && editable(key);
    if (!editing && row === undefined) return null;
    const hint = edit === null ? null : editing ? EDIT_HINTS[key as keyof Draft] : LOCKED_HINT;
    return (
      <div key={key} data-handoff-row={key}>
        <dt className="flex flex-wrap items-baseline gap-x-2">
          <span className="leading-5 text-(color:--c-5c554e)" style={look.title}>
            {HANDOFF_LABELS[key]}
          </span>
          {hint !== null && (
            <span data-handoff-row-hint="" className="text-[11px] leading-4 text-(color:--c-a0958a)">
              {hint}
            </span>
          )}
        </dt>
        <dd className={`mt-0.5 break-words text-(color:--c-3f3934) ${sheetTextClass(key, density)}`} style={{ whiteSpace: "pre-wrap" }}>
          {editing && edit !== null ? (
            <EditBox
              keyName={key as keyof Draft}
              label={hint === null ? HANDOFF_LABELS[key] : `${HANDOFF_LABELS[key]}（${hint}）`}
              value={edit.draft[key as keyof Draft]}
              current={edit.current?.[key as keyof Draft] ?? null}
              textClass={sheetTextClass(key, density)}
              onChange={edit.onChange(key as keyof Draft)}
            />
          ) : key === "place" && where !== null ? (
            <WhereText where={where} jump={whereJump} />
          ) : key === "refs" ? (
            <Bullets items={refs} />
          ) : row === undefined ? null : "text" in row ? (
            key === "goal" || key === "approach" ? <Paragraphs text={row.text} /> : row.text
          ) : (
            <Bullets items={row.items} />
          )}
        </dd>
      </div>
    );
  };

  return (
    <>
      {GROUPS.map((group) => {
        const cells = group.keys.map(cell).filter((one) => one !== null);
        if (cells.length === 0) return null;
        const pair = group.pair === true && density === "dialog";
        return (
          <section key={group.id} data-handoff-group={group.id} data-density={density} aria-label={group.label}>
            <SheetGroupTitle density={density}>{group.label}</SheetGroupTitle>
            <dl className={pair ? `${look.groupGap} grid gap-x-6 gap-y-4 min-[560px]:grid-cols-2` : look.cells}>{cells}</dl>
          </section>
        );
      })}
    </>
  );
}

/**
 * 「写在哪」那一格的字：「第3章 青绫纸 · 插在第 2 段之后」，章名是段号链接（落点那一段）；下面一行淡色小字「第 2 段开头：「…」」。
 */
function WhereText({ where, jump }: { where: HandoffWhere; jump: ReturnType<typeof handoffPlaceJump> }) {
  return (
    <>
      <span data-handoff-where="">
        {jump !== null && where.place.startsWith(jump.label) ? (
          <>
            <ParagraphLink chapterId={jump.chapterId} from={jump.from} to={jump.to} label={jump.label} />
            {where.place.slice(jump.label.length)}
          </>
        ) : (
          where.place
        )}
      </span>
      {where.opening !== null && (
        <span data-handoff-opening="" className="mt-0.5 block text-[11px] leading-4 text-(color:--c-978c82)">
          {where.opening}
        </span>
      )}
    </>
  );
}

/** 组名：淡一档、下面一条细线（对话框里还没放进提议列表那一组也用它；~~没记进清单~~）。 */
export function SheetGroupTitle({ density, children }: { density: SheetDensity; children: ReactNode }) {
  return (
    <h3 data-handoff-group-title="" className="border-b border-(color:--c-ece3d6) pb-1 leading-5 text-(color:--c-8d8277)" style={LOOK[density].group}>
      {children}
    </h3>
  );
}

/** 原位的框：视点、字数一行的 `input`（同原来；字数是短格，框也短），别的跟着字长高（`GrowingField`）。409 之后现在那一版和框里不一样，框下面写一行。 */
function EditBox({
  keyName,
  label,
  value,
  current,
  textClass,
  onChange,
}: {
  keyName: keyof Draft;
  label: string;
  value: string;
  current: string | null;
  textClass: string;
  onChange: (event: { target: { value: string } }) => void;
}) {
  return (
    <>
      {keyName === "viewpoint" || keyName === "length" ? (
        <input
          aria-label={label}
          inputMode={keyName === "length" ? "numeric" : undefined}
          className={`${FIELD} ${textClass} ${keyName === "length" ? "max-w-[10em]" : ""}`}
          value={value}
          onChange={onChange}
        />
      ) : (
        <GrowingField label={label} value={value} textClass={textClass} onChange={onChange} />
      )}
      {current !== null && current !== value && (
        <p data-handoff-current="" className="mt-0.5 text-[12px] leading-5 text-(color:--c-9a5a00)">
          现在那一版：{current === "" ? "（空着）" : current}
        </p>
      )}
    </>
  );
}
