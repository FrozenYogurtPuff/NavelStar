import type { components } from "./schema";
import { request, type WriteFailure } from "./writes";

/**
 * `/skills` 那三条的读写（技能，`docs/skills-design.md` §5）。
 *
 * **类型从生成的 `schema.ts` 取**（后端 `response_models.py` 的 `SkillSummary` /
 * `SkillListResponse` / `SkillDetailResponse`），不在这里再写一份：两份迟早各漂各的，而
 * `api:check` 只守得住生成的那一份。生成的类型只管编译期，下面的解析器照旧在运行时验形状。
 *
 * 和 `settings.ts` 同一条：**不返回 `revision`，也不重新拉 `/work`**。技能跟着人走、不跟着
 * 书走（启用与否存在全局设置里），开关一次技能作品一个字都没变，所以走 `request`，不走
 * `writes.ts` 的 `send`。
 */

type Schemas = components["schemas"];

/** 写作守则那一项的 id（设计 §3）。「过程」里那一步要认得它，把这串英文换成「写作守则」。 */
export const WRITING_RULES_SKILL_ID = "managed:writing-rules";

/**
 * 清单上的一项。
 *
 * - `source`：`"file"` 是 `skills/<文件夹>` 里的那种（作者放的）；`"builtin"` 是随程序一起发的
 *   内置技能（同一个文件夹名作者也放了一份时，后端只列作者那份）；`"managed"` 是系统替作者管着的
 *   那种（今天只有一个：写作守则，id `managed:writing-rules`）。
 * - `error`：认不出时那一句人话（「缺少说明（description）」……）；认得出是 `null`。**原样显示**，
 *   前端不另写一句——哪里不对只有后端读过那个文件。
 * - `manageIn`：这一项在哪一栏管（写作守则那一项是 `"writing-rules"`）；文件技能是 `null`。
 * - `ruleCount`：写作守则那一项上「本书启用了几条」；别的是 `null`。
 */
export type SkillSummary = Schemas["SkillSummary"];

/**
 * `root` 是技能文件夹的绝对路径。**一个字都不在前端拼**：`data` 在哪儿只有后端进程知道
 * （便携包里跟着运行文件夹走）。
 */
export type SkillList = Schemas["SkillListResponse"];

/**
 * `body` 是 `SKILL.md` 去掉开头那段之后的正文（开头那段坏了时后端给整份原文）；写作守则那一项
 * 是启用的守则照发出去的样子。`files` 是文件夹里除 `SKILL.md` 以外的文件，相对路径；写作守则
 * 那一项是空的。
 */
export type SkillDetail = Schemas["SkillDetailResponse"];

export type SkillListLoad = { ok: true; list: SkillList } | { ok: false; failure: WriteFailure };
export type SkillDetailLoad = { ok: true; skill: SkillDetail } | { ok: false; failure: WriteFailure };
export type SkillToggle = { ok: true; skill: SkillSummary } | { ok: false; reason: string };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

/**
 * **畸形就拒绝整份**，不补默认值——理由同 `settings.ts` 的 `parseWorksRoot`：猜 `enabled:
 * true` 是把作者关掉的技能说成在用，猜 `false` 是冤枉一个在用的；两个方向都是错说。
 *
 * `source` / `mode` / `manageIn` 收成联合类型，不留裸字符串：这一栏按它们分支（有没有开关、
 * 「去管理」跳哪儿），认不出的值画成哪一种都是猜。
 */
function parseSummary(value: unknown): SkillSummary | null {
  const held = record(value);
  if (held === null) return null;
  const { id, name, description, source, folder, enabled, mode, error, manageIn, ruleCount } = held;
  if (typeof id !== "string" || typeof name !== "string" || typeof description !== "string") return null;
  if (source !== "file" && source !== "builtin" && source !== "managed") return null;
  if (!isNullableString(folder) || !isNullableString(error)) return null;
  if (typeof enabled !== "boolean") return null;
  if (mode !== "on-demand" && mode !== "always") return null;
  if (manageIn !== "writing-rules" && manageIn !== null) return null;
  if (ruleCount !== null && typeof ruleCount !== "number") return null;
  return { id, name, description, source, folder, enabled, mode, error, manageIn, ruleCount };
}

function parseList(payload: unknown): SkillList | null {
  const held = record(payload);
  if (held === null) return null;
  if (typeof held.root !== "string" || typeof held.rootExists !== "boolean") return null;
  if (!Array.isArray(held.skills)) return null;
  const skills = held.skills.map(parseSummary);
  // 一项坏了整份拒绝：挑出好的、扔掉坏的，清单会悄悄少一行，而没有任何地方说过它少了。
  if (skills.some((skill) => skill === null)) return null;
  return { root: held.root, rootExists: held.rootExists, skills: skills as SkillSummary[] };
}

function parseDetail(payload: unknown): SkillDetail | null {
  const held = record(payload);
  if (held === null) return null;
  const { id, name, description, body, files } = held;
  if (typeof id !== "string" || typeof name !== "string" || typeof description !== "string") return null;
  if (typeof body !== "string") return null;
  if (!Array.isArray(files) || !files.every((file) => typeof file === "string")) return null;
  return { id, name, description, body, files };
}

const path = (id: string) => `/skills/${encodeURIComponent(id)}`;

export async function fetchSkills(): Promise<SkillListLoad> {
  const answered = await request("/skills", "GET");
  if (!answered.ok) return answered;
  const list = parseList(answered.payload);
  return list === null
    ? { ok: false, failure: { kind: "invalid_response", detail: "GET /skills 的响应不是技能清单的形状。" } }
    : { ok: true, list };
}

export async function fetchSkill(id: string): Promise<SkillDetailLoad> {
  const answered = await request(path(id), "GET");
  if (!answered.ok) return answered;
  const skill = parseDetail(answered.payload);
  return skill === null
    ? { ok: false, failure: { kind: "invalid_response", detail: "GET /skills/{id} 的响应不是技能正文的形状。" } }
    : { ok: true, skill };
}

/**
 * 开关失败时这一侧自己的话。
 *
 * 422（写作守则那一项、认不出的那一项）后端的 `detail` 是人话，原样转给作者；404 后端回的是
 * 普通的「没有这个技能」（不带 `error`，所以按 `http_404` 认），换成多说一步怎么办的那一句——
 * 多半是他刚在 Finder 里把那个文件夹挪走了。
 */
export const SKILL_TOGGLE_MISSING = "这个技能已经不在了——可能刚从文件夹里挪走了。按「重新读取」看看。";
export const SKILL_TOGGLE_FAILED = "没能改这个技能的启用状态。";

/** 只发 `{enabled}`。回来的是更新后的那一项，屏幕上整行换成它。 */
export async function setSkillEnabled(id: string, enabled: boolean): Promise<SkillToggle> {
  const body: Schemas["SkillEnabledBody"] = { enabled };
  const answered = await request(`${path(id)}/enabled`, "PUT", body);
  if (!answered.ok) {
    const missing = answered.failure.kind === "http_404";
    return { ok: false, reason: missing ? SKILL_TOGGLE_MISSING : answered.failure.detail || SKILL_TOGGLE_FAILED };
  }
  const skill = parseSummary(answered.payload);
  return skill === null ? { ok: false, reason: SKILL_TOGGLE_FAILED } : { ok: true, skill };
}
