import type { SkillSummary } from "../api/skills";
import type { PickerRow } from "../pickers";
import { overviewFirst, type SkillKind } from "../settings/panel";

/**
 * 本轮直接带上的技能（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口，选中的话会默认本轮直接注入这个skill」）。
 *
 * 作者在协作栏「上下文」里点名几项（摊开时「写作守则」下面那一块「技能」，点它底下的「＋ 添加内置技能」「＋ 添加外部技能」开全局框；
 * 收着时摘要里一行，
 * 见 `VariantAWrite.tsx` 的 `NextRoundCard` / `ForcedSkillsBlock`），按下发送时随这一轮走（`forwardedProps.forcedSkillIds`，`transport.ts` 的
 * `SendOnce`），后端把正文附在这一轮的那一段里；这一轮被后端收下之后选中的清空——只管这一轮。这一轮记着带了哪几项，「过程」第一步写出来。
 */

/** 点名的一项：id 随请求走，名字画在小签上、「过程」那一步上。 */
export type ForcedSkill = { readonly id: string; readonly name: string };

/** 一轮最多带几项（后端同一个数，`backend/skills.py` 的 `FORCED_SKILLS_LIMIT`）。**内置的、外部的合起来算**：小签只有一排、请求里只有一串。 */
export const FORCED_SKILLS_LIMIT = 3;

/**
 * 「添加内置技能」「添加外部技能」框里点不动的那几行，各自的理由（作者 10-10 23:5x：「选技能部分也弹出一个全局modal」，CONTROL 定的字）。
 *
 * - 已经带上的那几项：再点一次没有意思，「已经带上了」；
 * - 点满 3 项时其余的：「一轮最多带 3 项」——两类合起来满 3，两个框里都灰（框里每一行都是技能，不再说「技能」两个字；后端 422 那一句另写在 `backend/skills.py`）。
 *
 * 两个理由同时出现在一把框里，所以走一行一个理由的那一种（`PickerRow.unavailable`），不走整把一个理由的 `unavailable: {ids, reason}`。
 */
export const FORCED_SKILL_TAKEN = "已经带上了";
export const FORCED_SKILLS_FULL = `一轮最多带 ${FORCED_SKILLS_LIMIT} 项`;

/**
 * 技能那一块底下那两颗和各自点开的框（`PickerHost` 的 `kind: "skills"`，`source` 分两类）。按钮上的词和框的抬头同一个动词，同
 * `CARD_PICKERS`。~~一颗「＋ 添加技能」~~：作者 10-11「「添加技能」改为「添加内置技能」，旁边再加上「添加外部技能」」。
 */
export const SKILL_PICKERS: Record<SkillKind, { readonly button: string; readonly title: string; readonly placeholder: string }> = {
  builtin: { button: "＋ 添加内置技能", title: "添加内置技能", placeholder: "搜索内置技能…" },
  file: { button: "＋ 添加外部技能", title: "添加外部技能", placeholder: "搜索外部技能…" },
};

/**
 * 这一类的框里列哪几项：这一类里开着、认得出的技能（内置框只有内置的、外部框只有作者文件夹里的），**写作守则不列**——它本来每一轮
 * 都整段带着，也不属于哪一类。先后照后端给的（按名字排），内置那一类「内置技能总览」在最前面（`overviewFirst`，同设置那一栏）。
 */
export function pickableSkills(skills: readonly SkillSummary[], kind: SkillKind): SkillSummary[] {
  return overviewFirst(
    kind,
    skills.filter((skill) => skill.source === kind && skill.enabled && skill.error === null),
  );
}

/**
 * 这一类的框里的行：一项技能一行，名字 + 说明（说明折在名字下面，`PickerRow.description`）。已经带上的、点满之后其余的，照旧
 * 在原位、灰掉、说理由（`FORCED_SKILL_TAKEN` / `FORCED_SKILLS_FULL`）——不拿掉：作者找得到它，才知道它为什么点不动。满没满按已经带上的
 * **全部**算（`picked` 两类都有），不按这一类算：一轮最多 3 项是两类合起来的数（后端 `forcedSkillIds` 只有一个上限）。
 */
export function skillPickerRows(skills: readonly SkillSummary[], picked: readonly ForcedSkill[], kind: SkillKind): PickerRow[] {
  const taken = new Set(picked.map((skill) => skill.id));
  const full = picked.length >= FORCED_SKILLS_LIMIT;
  return pickableSkills(skills, kind).map((skill) => {
    const reason = taken.has(skill.id) ? FORCED_SKILL_TAKEN : full ? FORCED_SKILLS_FULL : null;
    return {
      id: skill.id,
      label: skill.name,
      depth: 0,
      selectable: true,
      hint: "",
      expandable: false,
      ...(skill.description === "" ? {} : { description: skill.description }),
      ...(reason === null ? {} : { unavailable: reason }),
    };
  });
}

/** 点了一项：接在已经带上的后面。已经带上了、或者已经满 3 项，原样不动（框里那几行本来就点不动，这里再挡一道）。 */
export function withForcedSkill(picked: readonly ForcedSkill[], skill: ForcedSkill): readonly ForcedSkill[] {
  if (picked.some((one) => one.id === skill.id) || picked.length >= FORCED_SKILLS_LIMIT) return picked;
  return [...picked, skill];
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
