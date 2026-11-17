import type { ReactNode } from "react";

const LINE = "flex items-center gap-2 text-[11px] leading-4 text-(color:--c-a99e93)";

/**
 * 两轮之间那一行的画法（换档、换模型、继续抽卡折成的那一行共用这一份，别另写）：小一号、淡色、左右两条细线。窄侧栏里字能折行、不冲出去（模型名常是
 * 一长串不带空格的，`overflow-wrap: anywhere`）；两条细线至少留 12px，字再长也看得出是一行分隔。
 *
 * 给了 `onClick` 是点得动的那一种（继续抽卡那一轮，作者 10-28：「直接显示第2轮·版本2就行」；单子 order-fe-reroll-version-deck-fix1 第 4 条）：
 * 整行一颗按钮，悬停字下划线、指针变手；`after` 画在行尾那条细线后面（那一轮的「▾」）。这一份原来长在 `CollabThread` 里，卡组那边
 * （`VersionDeck`）也要用、又不能反过来引 `CollabThread`，挪成单独一份。
 */
export function ChangeLine({
  text,
  attrs = {},
  onClick,
  after,
}: {
  text: string;
  attrs?: Readonly<Record<`data-${string}`, string>>;
  onClick?: () => void;
  after?: ReactNode;
}) {
  const rule = <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-(color:--c-ebe4da)" />;
  if (onClick === undefined) {
    return (
      <p {...attrs} className={LINE}>
        {rule}
        <span className="min-w-0 text-center [overflow-wrap:anywhere]">{text}</span>
        {rule}
      </p>
    );
  }
  return (
    <div {...attrs} className="flex items-center gap-1.5">
      <button type="button" className={`${LINE} group min-w-0 flex-1 cursor-pointer transition hover:text-(color:--c-7d7268)`} onClick={onClick}>
        {rule}
        <span className="min-w-0 text-center underline-offset-2 [overflow-wrap:anywhere] group-hover:underline">{text}</span>
        {rule}
      </button>
      {after}
    </div>
  );
}
