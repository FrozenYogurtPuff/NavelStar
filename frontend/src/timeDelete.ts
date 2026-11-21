import { timeDeleteAccount, timeNodesInFolder, timeSubtreeIds, type TimeDeleteAccount } from "./model";
import type { Work } from "./types";

/**
 * 删一个时间点、或者连内容删一个文件夹，会带走什么（EXP-BATCH4 单 18：B1 + P1）——**作者自己在时间轴里删（确认框）、AI 提的删（卡上那几行、
 * 采纳前的确认框）都从这里说**，数的是同一把尺（`model.ts` 的 `timeDeleteAccount`，删完和服务端对账的也是它）。卡上和框里是同一组数、
 * 同一句话，作者在两处看到的不会是两种说法。
 *
 * ~~AI 提删卡上只写「时间点删除 · X / 整条 → 删除」、文件夹也叫时间点、采纳不问~~（P1）：采纳下去后端删整棵子树、那几刻的快照和字段值、
 * 清登场 / 退场、解开计划节点 / 对应正文 / 章的钉，卡上一个字没提。~~作者删文件夹只问「这会清空它们的引用与快照」~~：一个数都没有。
 *
 * `work` 是屏幕上那一份（章的钉已经合并了作者重新钉过的那一份：时间轴的 `currentWork`、接线层的 `planWork` 都是）。
 */
export type TimeDeleteImpact = {
  id: string;
  kind: "point" | "folder";
  title: string;
  /** 文件夹里一起删掉的时间点（树上先后），不含它自己；删一个时间点是空表。 */
  points: { id: string; title: string }[];
  /** 文件夹里一起删掉的下级文件夹（树上先后）。 */
  folders: { id: string; title: string }[];
  /** 整棵子树（它自己 + 里面全部）上的引用，同 `timeDeleteAccount`。 */
  account: TimeDeleteAccount;
};

export function timeDeleteImpact(work: Work, id: string): TimeDeleteImpact | undefined {
  const node = work.timeNodes.find((one) => one.id === id);
  if (node === undefined) return undefined;
  const inside = node.kind === "folder" ? timeNodesInFolder(work, id) : [];
  const named = (kind: "point" | "folder") =>
    inside.filter((one) => one.kind === kind).map((one) => ({ id: one.id, title: one.title }));
  return {
    id,
    kind: node.kind,
    title: node.title,
    points: named("point"),
    folders: named("folder"),
    account: timeDeleteAccount(work, timeSubtreeIds(work.timeNodes, id)),
  };
}

/** 一样后果：哪一样（卡上挂钩子用）、几个、那一句话。 */
export type TimeDeleteEffect = {
  key: "planNodes" | "textRefs" | "chapters" | "snapshots" | "values" | "bounds";
  count: number;
  text: string;
};

/**
 * 「会受影响」那几句，六样都给（0 的也给）：确认框六句照摆（作者对着 0 也知道这一样查过了）；卡上只摆不是 0 的（`count > 0`）。
 * 字段值那一句是 B1 加的：几张卡、一共几格。文件夹说「这几刻」。
 */
export function timeDeleteEffects(impact: TimeDeleteImpact): TimeDeleteEffect[] {
  return timeAccountEffects(impact.account, impact.kind === "folder" ? "这几刻" : "这一刻");
}

/**
 * 同上，按一份账说（`at` 是「这一刻」还是「这几刻」）。「全部应用」里一次删好几个时间点 / 文件夹（BATCHDELETE 第 0 步，`batchDeleteAsk.ts`）把几棵
 * 子树并成一份账再说——同一个时刻只数一次，文件夹里的时间点又单独提了删也不多数。
 */
export function timeAccountEffects(account: TimeDeleteAccount, at: "这一刻" | "这几刻"): TimeDeleteEffect[] {
  return [
    { key: "planNodes", count: account.planNodes.length, text: `${account.planNodes.length} 个计划节点的对应时间会被清空` },
    { key: "textRefs", count: account.textRefs.length, text: `${account.textRefs.length} 处对应正文的对应时间会被清空` },
    { key: "chapters", count: account.chapters.length, text: `${account.chapters.length} 个章节钉住的时间点会被清空` },
    {
      key: "snapshots",
      count: account.snapshotCards.length,
      text: `${account.snapshotCards.length} 张设定/关系卡在${at}的快照会被删除`,
    },
    {
      key: "values",
      count: account.valueCells,
      text: `${account.valueCards.length} 张设定/关系卡在${at}写的 ${account.valueCells} 格字段值会被删除`,
    },
    {
      key: "bounds",
      count: account.boundCards.length,
      text: `${account.boundCards.length} 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）`,
    },
  ];
}

/**
 * 文件夹里一起删掉的那几样：「里面的 5 个时间点一起删除：入司夜、名册被点、……；还有 1 个文件夹：青绫案发」。空文件夹说「里面没有时间点」。
 * 删一个时间点回 `null`。
 */
export function timeDeleteMembers(impact: TimeDeleteImpact): string | null {
  if (impact.kind !== "folder") return null;
  if (impact.points.length === 0 && impact.folders.length === 0) return "里面没有时间点";
  const points =
    impact.points.length === 0
      ? "里面没有时间点"
      : `里面的 ${impact.points.length} 个时间点一起删除：${impact.points.map((one) => one.title).join("、")}`;
  const folders =
    impact.folders.length === 0
      ? ""
      : `；还有 ${impact.folders.length} 个文件夹：${impact.folders.map((one) => one.title).join("、")}`;
  return `${points}${folders}`;
}

/** 删的时候卡的初始那一份（描述、字段值）不动：它们不属于哪一刻。 */
export const TIME_DELETE_KEEPS = "初始描述、初始字段值不受影响。";

/**
 * 删之前问作者的那一个框（`window.confirm` 的字）。作者在时间轴里点「删除」/「连内容删除」、采纳 AI 提的删时间点 / 删文件夹之前
 * （`remote.gate`，同删章），都是这一个。
 */
export function timeDeleteConfirmText(impact: TimeDeleteImpact): string {
  const members = timeDeleteMembers(impact);
  return [
    impact.kind === "folder" ? `连同「${impact.title}」里的全部时间点一起删除？` : `删除「${impact.title}」？`,
    ...(members === null ? [] : ["", `${members}。`]),
    "",
    "会受影响：",
    ...timeDeleteEffects(impact).map((effect) => `  ${effect.text}`),
    "",
    TIME_DELETE_KEEPS,
  ].join("\n");
}
