import type { Conflict } from "../api/writeQueue";
import { useSession } from "../session";
import { Glyph } from "../ui";

/*
 * 保存时撞上「这一格在你编辑期间已被其他地方修改」（409 `base_changed`，BASECHECK，`Session.conflicts`）：作者那一份留在屏幕上、扣着没存，
 * 这里说一句发生了什么，给两颗钮。横条（`ConflictNotices`，挂在外壳上、失败横条下面）每一格一行；正文、章纲、卷纲、描述那几个框上头另有原地那一行
 * （`ConflictInline`），说的是同一句。没选之前那一格接着打字也不存（写入链扣着，`api/writeQueue.ts` 的 `holdConflict`）。
 *
 * 字照常见软件的说法写（作者 11-11），截图给作者看，作者要改字再改。
 */

/** 〔保留我的修改〕：拿书里现在那一份当底稿，把屏幕上作者那一份再存一次（盖过去）。 */
export const KEEP_MINE = "保留我的修改";
/** 〔改用最新内容〕：丢掉没存的修改，屏幕上换成书里现在那一份。 */
export const TAKE_LATEST = "改用最新内容";

/** 那一句：哪一格、发生了什么、作者的字在哪。不说一定是 AI——也可能是另一个浏览器窗口（单子「要做到的」第三条）。 */
export function conflictSentence(label: string): string {
  return `${label}在你编辑期间已被其他地方修改（可能是 AI，也可能是另一个窗口），你的修改还没有保存。`;
}

const HINT = "保留我的修改会用你屏幕上的内容覆盖；改用最新内容会放弃你没保存的修改。";

const BUTTON = "shrink-0 rounded-lg px-2 py-1 text-[12px] transition";
const KEEP_CLASS = `${BUTTON} bg-(color:--c-b87819) text-white hover:bg-(color:--c-8b5716)`;
const LATEST_CLASS = `${BUTTON} text-(color:--c-69543a) hover:bg-(color:--c-f3e8d6)`;

function Choices({ conflict }: { conflict: Conflict }) {
  const session = useSession();
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button type="button" className={KEEP_CLASS} onClick={() => session.keepMine(conflict.key)}>
        {KEEP_MINE}
      </button>
      <button type="button" className={LATEST_CLASS} onClick={() => session.takeLatest(conflict.key)}>
        {TAKE_LATEST}
      </button>
    </div>
  );
}

/** 横条：每一格一行。挂在外壳上（`VariantA` 的 notices），哪一页都看得见。 */
export function ConflictNotices() {
  const session = useSession();
  if (session.conflicts.length === 0) return null;
  return (
    <div
      role="alert"
      data-conflicts=""
      className="mx-6 mt-4 shrink-0 space-y-2 rounded-xl border border-(color:--c-ead9c0) bg-(color:--c-fdf8ef) px-4 py-3"
    >
      {session.conflicts.map((conflict) => (
        <section key={conflict.key} data-conflict={conflict.cell} className="flex items-start justify-between gap-4">
          <p className="flex-1 text-[13px] leading-6 text-(color:--c-69543a)">
            <Glyph name="write" className="mr-1 inline text-(color:--c-b87819)" />
            {conflictSentence(conflict.label)}
          </p>
          <Choices conflict={conflict} />
        </section>
      ))}
      <p className="text-[12px] leading-5 text-(color:--c-8a7a66)">{HINT}</p>
    </div>
  );
}

/**
 * 原地那一行：正文、章纲、卷纲、描述那几个框上头。`cell` 同写入链那一笔的 `BaseCheck.cell`（`chapterText:c3`、`chapterOutline:c3`、`volumeOutline:v1`、
 * `cardText:concept:k1:`……）。这一格没撞上就什么都不画。
 */
export function ConflictInline({ cell, className = "" }: { cell: string; className?: string }) {
  const session = useSession();
  const conflict = session.conflicts.find((one) => one.cell === cell);
  if (conflict === undefined) return null;
  return (
    <div
      role="status"
      data-conflict-inline={cell}
      className={`flex items-start justify-between gap-3 rounded-lg border border-(color:--c-ead9c0) bg-(color:--c-fdf8ef) px-3 py-2 ${className}`}
    >
      <p className="flex-1 text-[12px] leading-5 text-(color:--c-69543a)">
        <Glyph name="write" className="mr-1 inline text-(color:--c-b87819)" />
        {conflictSentence(conflict.label)}
      </p>
      <Choices conflict={conflict} />
    </div>
  );
}
