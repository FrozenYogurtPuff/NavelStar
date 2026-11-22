import { fetchChapterDeleteImpact } from "./api/writes";
import { chapterHeading, chapterLabel, timeDeleteAccount, timeNodesInFolder, timeSubtreeIds } from "./model";
import { TIME_DELETE_KEEPS, timeAccountEffects } from "./timeDelete";
import type { Work } from "./types";

/**
 * 「全部应用」里一次删很多章 / 时间点时只问一次（BATCHDELETE 第 0 步「先止痛」，单子 `orders/order-batch-delete.md` 的「PLAN 回复」，
 * PLAN `worker-out/batch-delete/plan.md` 4.1、4.3）。
 *
 * ~~一条一个框~~：作者勾了 108 条删章按「全部应用」，108 个框一个一个点。现在一趟「一起采纳」（多选「全部应用」、胶囊 ✓✓、live 多选 ✓、
 * 卡上「连同它依赖的那几条一起采纳」）开跑之前，把这一趟里要问的那几条（删章、删时间点 / 连内容删文件夹——`remote.gate` 里弹框的两类）
 * 挑出来，**有两条以上**就在这里一次问完；作者点了「删除」照旧逐条采纳，问过的那几条不再弹框。只有一条要问的照旧走那一个框。
 *
 * **数在本地去重**（be 的批量影响面落地之前的本地版）：
 * - 对应正文、计划节点、节拍照屏幕上那一份书（`planWork`）数，一处对应正文两头钉在两章上只数一次（PLAN 第 6 节实测：逐章加 108 章数成 119
 *   处，实际 108 处）；
 * - 协作脉络前端数不出来（存在协作那一侧），照单章那个口子（`GET /chapters/{id}/delete-impact`）逐章问、加起来——一条脉络只钉一章，加起来
 *   不会重复；有一章没问回来，那一行就明说这次没能算出来，**不当成 0**（同删章那一个框的规矩）；
 * - 时间点几棵子树并成一份账（`timeDeleteAccount`），同一个时刻只数一次。
 */

/** 一趟里要问的那几条：删哪几章、删哪几个时间点 / 文件夹（提议上的 id），和这一趟里另外几条（不问的）有几条。 */
export type BatchDeleteAsk = {
  chapters: readonly string[];
  timeNodes: readonly string[];
  others: number;
};

/** 删这几章会带走的、前端数得出来的那三样（去重之后）。 */
export type ChapterBatchCounts = { textRefs: number; planNodes: number; beats: number };

export function chapterBatchCounts(work: Pick<Work, "nodes" | "chapters">, ids: readonly string[]): ChapterBatchCounts {
  const doomed = new Set(ids);
  let textRefs = 0;
  let planNodes = 0;
  for (const node of work.nodes) {
    const hit = node.textRefs.filter((ref) => doomed.has(ref.from.chapterId) || doomed.has(ref.to.chapterId)).length;
    textRefs += hit;
    if (hit > 0) planNodes += 1;
  }
  const beats = work.chapters.filter((chapter) => doomed.has(chapter.id)).reduce((sum, chapter) => sum + chapter.beats.length, 0);
  return { textRefs, planNodes, beats };
}

/**
 * 这几章有几条协作脉络钉着：逐章问单章那个口子、加起来。有一章没问回来回 `null`（不知道，不是 0）。
 */
export async function chapterBatchThreads(ids: readonly string[]): Promise<number | null> {
  const answers = await Promise.all(ids.map((id) => fetchChapterDeleteImpact(id)));
  let threads = 0;
  for (const answer of answers) {
    if (!answer.ok) return null;
    threads += answer.value.threads;
  }
  return threads;
}

/** 列名字：五项以内全列，多了列前五个、后面「等 N 个」。 */
const NAMES_LISTED = 5;
/** 章按号压成区间，区间超过这么多段只列前几段。 */
const RANGES_LISTED = 6;

/**
 * 删的是哪几章：五章以内列名字（「第3章 青绫纸」）；多了按号压成区间（「第 101–200 章、第 230 章」），号断开另起一段，超过六段只列前六段、
 * 后面写「等 108 章」。没有号的（不在章序里）列名字。
 */
export function chapterBatchNames(work: Work, ids: readonly string[]): string {
  if (ids.length <= NAMES_LISTED) return ids.map((id) => `「${chapterLabel(work, id)}」`).join("、");
  const numbers: number[] = [];
  const unnumbered: string[] = [];
  for (const id of ids) {
    const { number, name } = chapterHeading(work, id);
    if (number === "") unnumbered.push(`「${name}」`);
    else numbers.push(Number(number));
  }
  const sorted = [...new Set(numbers)].sort((left, right) => left - right);
  const runs: [number, number][] = [];
  for (const one of sorted) {
    const last = runs[runs.length - 1];
    if (last !== undefined && one === last[1] + 1) last[1] = one;
    else runs.push([one, one]);
  }
  const parts = [...runs.map(([from, to]) => (from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`)), ...unnumbered];
  return parts.length <= RANGES_LISTED ? parts.join("、") : `${parts.slice(0, RANGES_LISTED).join("、")} 等 ${ids.length} 章`;
}

/** 删的是哪几个时间点 / 文件夹：文件夹带上里面几个时间点（「文件夹「青绫案发」（里面 5 个时间点）」）。 */
export function timeBatchNames(work: Work, ids: readonly string[]): string {
  const named = ids.flatMap((id) => {
    const node = work.timeNodes.find((one) => one.id === id);
    if (node === undefined) return [];
    if (node.kind !== "folder") return [`「${node.title}」`];
    const points = timeNodesInFolder(work, id).filter((one) => one.kind === "point").length;
    return [`文件夹「${node.title}」（里面 ${points} 个时间点）`];
  });
  return named.length <= NAMES_LISTED ? named.join("、") : `${named.slice(0, NAMES_LISTED).join("、")} 等 ${named.length} 个`;
}

/**
 * 那一个框里的字（`ConfirmDeleteDialog` 的 `message`，换行照摆）。版式照删章那一个：标题、空行、删了什么、「会受影响：」、缩进两格的数（0 的也印）、
 * 空行、收尾一句。混着两类就分两段，每段一个小标题「章（108）」「时间点（2）」，各段自己的「会受影响：」和收尾；先章后时间点。这一趟里还有不问的，
 * 末尾说一句它们的后果写在各自的卡上。
 *
 * `threads` 是逐章问回来的协作脉络数，`null` 是这次没问回来。
 */
export function batchDeleteMessage(work: Work, ask: BatchDeleteAsk, threads: number | null): string {
  const chapters = ask.chapters;
  const timeNodes = ask.timeNodes.filter((id) => work.timeNodes.some((one) => one.id === id));
  const folders = timeNodes.some((id) => work.timeNodes.find((one) => one.id === id)?.kind === "folder");
  const chapterPart = (): string[] => {
    const counts = chapterBatchCounts(work, chapters);
    return [
      chapterBatchNames(work, chapters),
      "",
      "会受影响：",
      `  ${counts.textRefs} 处对应正文会消失`,
      `  ${counts.planNodes} 条计划安排会少掉它们的对应处`,
      `  ${counts.beats} 个节拍会跟着删掉`,
      threads === null ? "  有几条协作脉络会失去它钉着的章，这次没能算出来" : `  ${threads} 条协作脉络会失去它钉着的章`,
      "",
      "这些章的正文会一起删掉。协作脉络本身不删，还能读。",
    ];
  };
  const timePart = (): string[] => {
    const doomed = new Set<string>();
    for (const id of timeNodes) for (const one of timeSubtreeIds(work.timeNodes, id)) doomed.add(one);
    return [
      timeBatchNames(work, timeNodes),
      "",
      "会受影响：",
      ...timeAccountEffects(timeDeleteAccount(work, doomed), "这几刻").map((effect) => `  ${effect.text}`),
      "",
      TIME_DELETE_KEEPS,
    ];
  };
  const timeWord = folders ? "时间点和文件夹" : "时间点";
  const lines =
    timeNodes.length === 0
      ? [`删除这 ${chapters.length} 章？`, "", ...chapterPart()]
      : chapters.length === 0
        ? [folders ? `删除这 ${timeNodes.length} 项？` : `删除这 ${timeNodes.length} 个时间点？`, "", ...timePart()]
        : [
            `删除这 ${chapters.length + timeNodes.length} 项？`,
            "",
            `章（${chapters.length}）`,
            ...chapterPart(),
            "",
            `${timeWord}（${timeNodes.length}）`,
            ...timePart(),
          ];
  if (ask.others > 0) lines.push("", `另外 ${ask.others} 条的后果写在各自的卡上，这里不再列出。`);
  return lines.join("\n");
}
