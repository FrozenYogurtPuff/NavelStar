import type { OutlineDraft } from "./outlineModel";

/**
 * 大纲的撤回（⌘Z）——原型里只在内存里撤：每一步留着改之前那一份树。
 *
 * 连着打字算一步：同一个节点的同一格（`coalesce` 一样）接着改，只换掉眼前这一份、不另压一层，撤一下回到开始打字之前，而不是撤掉
 * 一个字。换了一格、做了别的（回车、Tab……）、或者离开过那个框（`endTyping`），下一次打字重新起一步。
 */
export type FocusTarget = {
  id: string;
  field: "title" | "body";
  /** 光标落在第几个字后面；`"end"` 是末尾。 */
  caret: number | "end";
};

type Entry = { draft: OutlineDraft; focus: FocusTarget | null };

export type OutlineHistory = {
  past: Entry[];
  present: OutlineDraft;
  future: Entry[];
  /** 上一步是不是一段还没断开的打字；是的话记着是哪一格。 */
  coalesce: string | null;
};

export function startHistory(present: OutlineDraft): OutlineHistory {
  return { past: [], present, future: [], coalesce: null };
}

/**
 * 记一步。`focus` 是**做这一步之前**光标在哪：撤回这一步时光标回到那里。
 */
export function commit(
  history: OutlineHistory,
  next: OutlineDraft,
  options: { focus: FocusTarget | null; coalesce?: string | null },
): OutlineHistory {
  const coalesce = options.coalesce ?? null;
  if (coalesce !== null && coalesce === history.coalesce) {
    return { ...history, present: next, future: [] };
  }
  return {
    past: [...history.past, { draft: history.present, focus: options.focus }],
    present: next,
    future: [],
    coalesce,
  };
}

/** 这一段打字到此为止（离开了那个框）：下一次再打，哪怕还是同一格，也另起一步。 */
export function endTyping(history: OutlineHistory): OutlineHistory {
  return history.coalesce === null ? history : { ...history, coalesce: null };
}

export function undo(history: OutlineHistory): { history: OutlineHistory; focus: FocusTarget | null } | null {
  const entry = history.past[history.past.length - 1];
  if (entry === undefined) return null;
  return {
    history: {
      past: history.past.slice(0, -1),
      present: entry.draft,
      future: [{ draft: history.present, focus: entry.focus }, ...history.future],
      coalesce: null,
    },
    focus: entry.focus,
  };
}

export function redo(history: OutlineHistory): { history: OutlineHistory; focus: FocusTarget | null } | null {
  const [entry, ...rest] = history.future;
  if (entry === undefined) return null;
  return {
    history: {
      past: [...history.past, { draft: history.present, focus: entry.focus }],
      present: entry.draft,
      future: rest,
      coalesce: null,
    },
    focus: entry.focus,
  };
}
