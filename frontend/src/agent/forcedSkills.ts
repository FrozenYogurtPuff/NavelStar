import type { SkillSummary } from "../api/skills";

/**
 * 本轮直接带上的技能（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口，选中的话会默认本轮直接注入这个skill」）。
 *
 * 作者在协作栏「上下文」里点名几项（`NextRoundCard` 那一行），按下发送时随这一轮走（`forwardedProps.forcedSkillIds`，`transport.ts` 的
 * `SendOnce`），后端把正文附在这一轮的那一段里；这一轮被后端收下之后选中的清空——只管这一轮。这一轮记着带了哪几项，「过程」第一步写出来。
 */

/** 点名的一项：id 随请求走，名字画在小签上、「过程」那一步上。 */
export type ForcedSkill = { readonly id: string; readonly name: string };

/** 一轮最多带几项（后端同一个数，`backend/skills.py` 的 `FORCED_SKILLS_LIMIT`）。 */
export const FORCED_SKILLS_LIMIT = 3;

/** 已经点满还想点第 4 项时那一句（同后端 422 那句话）。 */
export const FORCED_SKILLS_FULL = `一轮最多带 ${FORCED_SKILLS_LIMIT} 项技能`;

/**
 * 下拉里列哪几项：开着、认得出的技能（内置的、作者文件夹里的，同设置面板那一份），**写作守则不列**——它本来每一轮都整段带着。
 * 先后照后端给的（按名字排）。
 */
export function pickableSkills(skills: readonly SkillSummary[]): SkillSummary[] {
  return skills.filter((skill) => skill.source !== "managed" && skill.enabled && skill.error === null);
}

/** 「过程」那一步的标题：带上技能「卷纲规划」、「审稿」。 */
export function forcedSkillsLine(skills: readonly ForcedSkill[]): string {
  return `带上技能${skills.map((skill) => `「${skill.name}」`).join("、")}`;
}

/** 库里读回来的那一轮带了哪几项（`GET /agent/threads/{id}` 的 `forcedSkills`）。形状不对的那一项丢掉，整格不对当没带。 */
export function parseForcedSkills(value: unknown): ForcedSkill[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const record = typeof entry === "object" && entry !== null ? (entry as { id?: unknown; name?: unknown }) : {};
    return typeof record.id === "string" && typeof record.name === "string" ? [{ id: record.id, name: record.name }] : [];
  });
}
