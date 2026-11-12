import type { Persona, PersonaDraft, PersonaSettings } from "../api/personas";

/**
 * 「AI 人设」那一类的话和判断（单子 `orders/order-fe-persona.md`），一条 React 都不含。文案照 preamble「界面文案用常见软件的说法」。
 *
 * 上限同后端（be 单子「存储和接口」）：名称 1–20 字、性格 ≤200、语气 ≤200、口头禅 ≤10 条 × 每条 ≤30 字、补充说明 ≤1000。
 * 字数按字符数算（`Array.from`，同 Python `len`：一个汉字、一个 emoji 都算一个），前端先拦一道；后端还会拦，422 的话照样摆在表单里。
 * 前端拦的那几句和后端 422 `invalid_persona` 的 detail 一字不差（合同 `contracts/persona.json` 的 `settings.errors`）。
 */

export const PERSONA_CATEGORY_LABEL = "AI 人设";

export const PERSONA_ENABLE_LABEL = "启用 AI 人设";
export const PERSONA_EXPLANATION = "开启后，AI 会按选中的人设语气回复。人设只影响回复的说话方式，不会写进修改建议和正文。";
/** 开关关着：列表照常能编辑，说一句现在不起作用。 */
export const PERSONA_OFF_NOTE = "关闭时 AI 按默认方式回复。";
/** 开着但一个都没选（也包括删掉了正在用的那一个）。 */
export const PERSONA_NONE_SELECTED = "未选择人设，AI 按默认方式回复。";
export const PERSONA_EMPTY = "还没有人设。";
export const PERSONA_NEW = "新建人设";
export const PERSONA_USE = "使用";
export const PERSONA_IN_USE = "使用中";
export const PERSONA_EDIT = "编辑";
export const PERSONA_DELETE = "删除";
export const PERSONA_SAVE = "保存";
export const PERSONA_CANCEL = "取消";
export const PERSONA_LIST_LABEL = "人设列表";
export const PERSONA_FORM_NEW_TITLE = "新建人设";
export const PERSONA_FORM_EDIT_TITLE = "编辑人设";
export const PERSONA_SAVED = "已保存。";
export const personaDeleteTitle = "删除人设";
export const personaDeleteMessage = (name: string): string => `确定删除人设「${name}」吗？删除后无法恢复。`;
export const personaLoadFailed = (reason: string): string => `无法读取人设：${reason}`;
export const personaWriteFailed = (reason: string): string => `保存失败：${reason}`;

export type PersonaField = "name" | "personality" | "tone" | "catchphrases" | "notes";

export const FIELD_LABELS: Readonly<Record<PersonaField, string>> = {
  name: "名称",
  personality: "性格",
  tone: "语气",
  catchphrases: "口头禅",
  notes: "补充说明",
};

/** 输入框底下那一行灰字（只有要说明格式的那几格）。 */
export const FIELD_HINTS: Readonly<Partial<Record<PersonaField, string>>> = {
  catchphrases: "每行一个。",
  notes: "其他想让 AI 注意的说话习惯。",
};

export const LIMITS = {
  name: 20,
  personality: 200,
  tone: 200,
  catchphraseCount: 10,
  catchphraseLength: 30,
  notes: 1000,
} as const;

/** 字数：按字符算（同后端 Python `len`）。 */
export const charCount = (text: string): number => Array.from(text).length;

/** 口头禅那一格（每行一个）拆成一条条：去掉首尾空白，空行不算。 */
export function catchphrasesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** 表单里各格的原样（口头禅那一格是一整段字，每行一个）。 */
export type PersonaForm = { name: string; personality: string; tone: string; catchphrases: string; notes: string };

export const EMPTY_FORM: PersonaForm = { name: "", personality: "", tone: "", catchphrases: "", notes: "" };

export function formOf(persona: Persona): PersonaForm {
  return {
    name: persona.name,
    personality: persona.personality,
    tone: persona.tone,
    catchphrases: persona.catchphrases.join("\n"),
    notes: persona.notes,
  };
}

export function draftOf(form: PersonaForm): PersonaDraft {
  return {
    name: form.name.trim(),
    personality: form.personality.trim(),
    tone: form.tone.trim(),
    catchphrases: catchphrasesOf(form.catchphrases),
    notes: form.notes.trim(),
  };
}

/**
 * 每一格超没超、缺没缺：`null` 是这一格没问题。保存按钮在有任何一格不对时灰掉；后端照样会拦（重名只有后端知道）。
 * `others`：别的人设的名称（编辑时不含自己），重名先在前端说一声。
 */
export function formProblems(form: PersonaForm, others: readonly string[] = []): Readonly<Record<PersonaField, string | null>> {
  const draft = draftOf(form);
  const nameLength = charCount(draft.name);
  const longPhrase = draft.catchphrases.find((one) => charCount(one) > LIMITS.catchphraseLength);
  return {
    name:
      nameLength === 0
        ? "请输入人设名称。"
        : nameLength > LIMITS.name
          ? `人设名称不能超过 ${LIMITS.name} 个字。`
          : others.includes(draft.name)
            ? "已有同名的人设。"
            : null,
    personality: charCount(draft.personality) > LIMITS.personality ? `性格不能超过 ${LIMITS.personality} 个字。` : null,
    tone: charCount(draft.tone) > LIMITS.tone ? `语气不能超过 ${LIMITS.tone} 个字。` : null,
    catchphrases:
      draft.catchphrases.length > LIMITS.catchphraseCount
        ? `口头禅最多 ${LIMITS.catchphraseCount} 条。`
        : longPhrase !== undefined
          ? `每条口头禅不能超过 ${LIMITS.catchphraseLength} 个字。`
          : null,
    notes: charCount(draft.notes) > LIMITS.notes ? `补充说明不能超过 ${LIMITS.notes} 个字。` : null,
  };
}

/** 计数那一行：「12/200」；口头禅说条数「3/10 条」。 */
export function counterOf(field: PersonaField, form: PersonaForm): string {
  if (field === "catchphrases") return `${catchphrasesOf(form.catchphrases).length}/${LIMITS.catchphraseCount} 条`;
  const limit = field === "name" ? LIMITS.name : field === "notes" ? LIMITS.notes : LIMITS[field];
  return `${charCount(form[field].trim())}/${limit}`;
}

/** 列表里每一行名称下面那一句：性格 · 语气，空的那一格不写；都空写「未填写性格和语气」。太长截断。 */
export function personaSummary(persona: Pick<Persona, "personality" | "tone">, max = 40): string {
  const parts = [persona.personality.trim(), persona.tone.trim()].filter((one) => one !== "");
  if (parts.length === 0) return "未填写性格和语气";
  const text = parts.join(" · ");
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

/** 顶上那一句：开着没选（也包括选中的那一个已经不在列表里）说「未选择人设」；关着不在顶上说（列表上方那一句管）。 */
export function noneSelected(settings: PersonaSettings): boolean {
  return settings.enabled && (settings.activeId === null || !settings.personas.some((one) => one.id === settings.activeId));
}
