import type { Handoff, HandoffShape } from "../api/handoffs";

/**
 * 作者在交接单上直接改的那几格（作者 10-26：「用户可以查看和编辑」；10-28 起在对话框里原位改，单子 order-fe-handoff-redesign）：框里的字和它们怎么
 * 并回整份交接单。能改的是写的内容那几格——要完成什么、视点、出场的人、字数、不许写的、交接笔记三格；「写在哪」「要照应的前文」是段号和章，改错了
 * 正文模型就写到别处去，要换跟 AI 说（它重写一版）。
 */
export type Draft = {
  goal: string;
  viewpoint: string;
  characters: string;
  length: string;
  avoid: string;
  approach: string;
  details: string;
  open_questions: string;
};

export function draftOf(handoff: Handoff): Draft {
  const sheet = handoff.handoff;
  return {
    goal: sheet.goal,
    viewpoint: sheet.viewpoint ?? "",
    characters: sheet.characters.join("、"),
    length: sheet.length === null ? "" : String(sheet.length),
    avoid: sheet.avoid.join("\n"),
    approach: sheet.notes.approach,
    details: sheet.notes.details.join("\n"),
    open_questions: sheet.notes.open_questions.join("\n"),
  };
}

/** 两份框里的字一样不一样（有没有没存的改动）。 */
export function sameDraft(a: Draft, b: Draft): boolean {
  return (Object.keys(a) as (keyof Draft)[]).every((key) => a[key] === b[key]);
}

/** 一行一条（不许写的、细节、拿不准的）：空行不算。成段的格拆段（`Paragraphs`）也是这一刀：空行不算一段、段首段尾的空白去掉。 */
export const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one !== "");

/** 出场的人：顿号、逗号、空白都算分隔。 */
const names = (text: string): string[] =>
  text
    .split(/[、，,\s]+/)
    .map((one) => one.trim())
    .filter((one) => one !== "");

/** 作者改过的几格并回整份交接单（没改的格子原样，`PATCH` 是整份替换）。字数不是正整数就不给（`null`），后端照没写字数处理。 */
export function sheetFrom(handoff: Handoff, draft: Draft): HandoffShape {
  const length = Number.parseInt(draft.length, 10);
  return {
    ...handoff.handoff,
    goal: draft.goal.trim(),
    viewpoint: draft.viewpoint.trim() === "" ? null : draft.viewpoint.trim(),
    characters: names(draft.characters),
    length: Number.isInteger(length) && length > 0 ? length : null,
    avoid: lines(draft.avoid),
    notes: { approach: draft.approach.trim(), details: lines(draft.details), open_questions: lines(draft.open_questions) },
  };
}

/** 改的时候标题旁边那一句小字（同原来框上面写的那几句）。 */
export const EDIT_HINTS: Readonly<Record<keyof Draft, string | null>> = {
  goal: null,
  viewpoint: null,
  characters: "用顿号隔开",
  length: "大约多少字",
  avoid: "一行一条",
  approach: null,
  details: "一行一条",
  open_questions: "一行一条",
};
const EDITABLE_KEYS: ReadonlySet<string> = new Set(Object.keys(EDIT_HINTS));
export const editable = (key: string): key is keyof Draft => EDITABLE_KEYS.has(key);

/** 改不了的那两格（写在哪、要照应的前文）改的时候标题旁边那一句。 */
export const LOCKED_HINT = "跟 AI 说才能改";
