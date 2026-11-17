import { Fragment, type ReactNode } from "react";
import { diffChars, diffParagraphs, diffText, markClass, type LaidPart } from "../diff";
import { authorRanges, hunksOf, laidWithAuthorEdits, undoHunk } from "../diffEdit";
import { BOX_STACK_GAP, markNewlines, StackGap, stackedSideProps } from "../diffMarks";
import type { EditState } from "../agent/proposalEdits";
import { EDIT_SKIP, hunkMarks, useEditableHost, useHunkBubble } from "./diffEditing";
import type { TextCellEdit } from "./proposalCellEdit";

/**
 * 一格能直接改的 diff（作者 10-15 第 4 条）：详情那一框的摘要、设定卡描述、资料正文、守则、笔记、书名、标题……`LiveCharDiff` 带着 `editable`
 * 时、而且认得出这一格是哪一条提议的哪一格（`useTextCellEdit`）才换成它；认不出照旧只读。
 *
 * - 画的是「书里现在的字」（`before`）对作者手上这一份（打字时先于存下去）。AI 原来那几处照现在的画法（长字段按段按句排）；**作者自己改出来
 *   的那几截原位标红绿**（`laidWithAuthorEdits`：不套用「交错时先红后绿分开摆」，作者 10-15 当面确认）。
 * - 悬停一处改动出一颗「撤销这一处」（`useHunkBubble`）：那一处回到书里的字，别处不动。气泡出着时那一处整处底色加深一档（`hunkMarks`）。
 * - 存不上那一格底下说一句（`EditState` 的 `failed`）；在等停手 / 正在存挂在 `data-edit-state` 上（不另画一行：打字时一闪一闪的字比没有还碍事）。
 */
export function EditableLiveDiff({
  before,
  after,
  oneLine,
  edit,
}: {
  before: string;
  after: string;
  oneLine: boolean;
  edit: TextCellEdit;
}) {
  const host = useEditableHost({ value: after, enabled: true, oneLine, onChange: edit.save });
  const text = host.text;
  const laid: LaidPart[] = oneLine
    ? diffChars(before, text).map((part) => ({ ...part, side: null, block: false }))
    : laidWithAuthorEdits(diffParagraphs(diffText(before, text)), authorRanges(edit.ai, text));
  const { hunks, of } = hunksOf(laid);
  const bubble = useHunkBubble((index) => {
    const hunk = hunks[index];
    if (hunk !== undefined) host.replace(undoHunk(before, text, hunk));
  });
  const { onKeyDown, ...rest } = host.props;
  return (
    <>
      <span
        key={host.key}
        {...rest}
        {...bubble.hostHandlers}
        data-diff-edit-cell={edit.path.join(".")}
        data-edit-state={edit.state?.of}
        // 外面那一层多半是 `LiveHit`（点一下回侧栏看那张卡、回车 / 空格也是）：在这里打字、点着落光标都不往外冒。
        onKeyDown={(event) => {
          event.stopPropagation();
          onKeyDown?.(event);
        }}
        onClick={(event) => event.stopPropagation()}
        className={`${oneLine ? "" : "block"} cursor-text outline-none`}
      >
        {laid.map((part, at) => (
          <Fragment key={at}>{editablePart(part, of[at], bubble.hovered)}</Fragment>
        ))}
        {/* 删光了也要有地方落光标（只在这一格空了的时候挂：平时挂着会多出一个看不见的字，读这一格字的地方都得跳过它）。 */}
        {text === "" && host.anchor}
      </span>
      <EditFailure state={edit.state} />
      {bubble.bubble}
    </>
  );
}

/** 一片：没动的、加上的能打字（换行记号除外）；删掉的那一截整块不算字、光标落不进去。`hovered`：气泡出着的那一处。 */
function editablePart(part: LaidPart, hunk: number | null, hovered: number | null): ReactNode {
  if (part.kind === "same") return <span>{part.text}</span>;
  const marks = { "data-diff": part.kind, ...hunkMarks(hunk, hovered), ...stackedSideProps(part) };
  if (part.kind === "removed") {
    return (
      <span {...EDIT_SKIP} {...marks} className={markClass("removed")}>
        {markNewlines(part.text, "removed", { keepBreak: part.side === "before" })}
      </span>
    );
  }
  return (
    <>
      {part.side === "after" && part.block && <StackGap height={BOX_STACK_GAP} skip />}
      <span {...marks} className={markClass("added")}>
        {markNewlines(part.text, "added", { skip: true })}
      </span>
    </>
  );
}

/** 存不上那一句（照旧能接着改；改了会再存）。 */
export function EditFailure({ state }: { state: EditState | null }) {
  if (state?.of !== "failed") return null;
  return (
    <span role="alert" data-edit-failure="" className="mt-1 block text-[12px] leading-5 text-(color:--c-9c4c4c)">
      {state.failure}
    </span>
  );
}
