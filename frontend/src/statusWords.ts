/**
 * 一条提议此刻是哪一档、在屏幕上怎么说——**一张表**：提议卡首行第一个 badge（`ChangeListPanel` 的 `CardFrame`）、合成那一行的状态句、
 * live 胶囊上那一句都读它（作者 2026-09-23 / 09-24：~~待你处理~~ → 待处理，~~已放弃~~ → 已拒绝，用不上的是「失败」；胶囊上
 * ~~「在侧栏里看」~~ 也改说「失败」）。
 *
 * 放在一个不带任何依赖的文件里：`liveMode.ts` 是纯状态机，不该为了一张词表去引一个组件文件。
 *
 * `failed` 是显示层的一档，后端没有这个状态（仍是 `pending`）：判「找不到 / 认不出」、主界面上也定位不住的待处理（`changeList.ts` 的
 * `failedProposals`）。
 */
export type CardStatus = "pending" | "failed" | "adopted" | "rejected" | "superseded" | "stale" | "reverted";

export const STATUS_WORD: Readonly<Record<CardStatus, string>> = {
  pending: "待处理",
  failed: "失败",
  adopted: "已采纳",
  rejected: "已拒绝",
  // 被同组另一版顶掉的：卡上标签后面一颗「看那一版」指过去。
  superseded: "已作废",
  stale: "已过期",
  // 作者 2026-09-23「撤销后可以再应用」之后撤回就回到待处理；这一档只剩那之前撤回的老条目（库里还是 `reverted`，不迁）。
  reverted: "已撤回",
};
