import type { Persona, PersonaDraft, PersonaSettings } from "../api/personas";

/**
 * 「智能体人设」那一类的话和判断（单子 `orders/order-fe-persona.md`；作者 11-12 改名，~~AI 人设~~，单子 `orders/order-persona-2.md`），一条 React 都不含。文案照 preamble「界面文案用常见软件的说法」。
 *
 * 作者 11-12 改「不要写死字段」：一个人设只有「名称」+「人设描述」（一个大的多行框，性格、语气、口头禅……都写在里面）。
 * 两格都必填。名称 1–20 字；人设描述**不设上限**（作者 11-12「人设应该允许长文本，不设置人设上限」，~~1–2000 字~~，单子 order-persona-2）。
 * 字数按字符数算（`Array.from`，同 Python `len`：一个汉字、一个 emoji 都算一个），名称前端先拦一道；后端还会拦，422 的话照样摆在表单里。
 * 前端拦的那几句和后端 422 `invalid_persona` 的 detail 一字不差（合同 `contracts/persona.json` 的 `settings.errors`）。
 */

// 作者 11-12「AI 人设改名为：智能体人设」（单子 order-persona-2）：设置里那一类和开关跟着改；说明那一句里的「AI」不动。
export const PERSONA_CATEGORY_LABEL = "智能体人设";

export const PERSONA_ENABLE_LABEL = "启用智能体人设";
export const PERSONA_EXPLANATION = "开启后，AI 会按选中的人设语气回复。人设只影响回复的说话方式，不会写进修改建议和正文。";
/**
 * 「未改写完成前显示原文」（作者 11-12「在智能体人设的选项里是个checkbox：未改写完成前显示原文」，缺省勾上）和它底下那一行灰字。
 * 原始回复那一版字色稍浅、气泡右下角「设定 / 原始」能切（`agent/persona.ts` 的 `personaView`；11-13 改名，单子 order-persona-3b）。勾选框那几个字不变。
 */
export const PERSONA_SHOW_ORIGINAL_LABEL = "未改写完成前显示原文";
export const PERSONA_SHOW_ORIGINAL_HINT = "人设回复还没生成时先显示原始回复（字色稍浅），开始改写后换成人设回复。点回复右下角的「设定 / 原始」可以随时切换。";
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

/** 「改写用的模型」那一节（作者 11-12 补；照「正文模型」那一节 `WriterSection.tsx` 的写法）。 */
export const PERSONA_MODEL_TITLE = "改写用的模型";
export const PERSONA_MODEL_PURPOSE = "按人设改写回复时用哪个模型。不选就用这一轮的对话模型。";
export const PERSONA_MODEL_NONE = "不选（使用对话模型）";
export const PERSONA_MODEL_LABEL = "改写模型";
/** 「智能体人设」那一页没有可用的模型时那一句：档案不在这一页的上方，在「模型」那一类里（CONTROL 11-12：共用那一句的「上面」在这里指错了地方）。 */
export const PERSONA_NO_MODELS = "暂无可用的模型。请先在「模型」中启用档案并勾选要用的模型。";
export const personaModelFailed = (reason: string): string => `更换改写模型失败：${reason}`;

export type PersonaField = "name" | "description";

export const FIELD_LABELS: Readonly<Record<PersonaField, string>> = {
  name: "名称",
  description: "人设描述",
};

/** 人设描述那一格的占位文字：举个例子，告诉作者什么都能往里写。 */
export const DESCRIPTION_PLACEHOLDER = "例如：说话冷静、话少，回答简短，偶尔反问；常说「且看」「罢了」。";
/** 人设描述那一格底下那一行灰字。 */
export const DESCRIPTION_HINT = "性格、语气、口头禅等都可以写在这里。";

/** 只有名称有上限；人设描述不设上限（作者 11-12，~~description: 2000~~）。 */
export const LIMITS = {
  name: 20,
} as const;

/** 字数：按字符算（同后端 Python `len`）。 */
export const charCount = (text: string): number => Array.from(text).length;

/** 表单里两格的原样。 */
export type PersonaForm = { name: string; description: string };

export const EMPTY_FORM: PersonaForm = { name: "", description: "" };

export const formOf = (persona: Persona): PersonaForm => ({ name: persona.name, description: persona.description });

/** 发出去的那一份：两格都去掉首尾空白（同后端）。 */
export const draftOf = (form: PersonaForm): PersonaDraft => ({ name: form.name.trim(), description: form.description.trim() });

/**
 * 每一格超没超、缺没缺：`null` 是这一格没问题。保存按钮在有任何一格不对时灰掉；后端照样会拦（重名以后端那一份为准）。
 * `others`：别的人设的名称（编辑时不含自己），重名先在前端说一声。
 */
export function formProblems(form: PersonaForm, others: readonly string[] = []): Readonly<Record<PersonaField, string | null>> {
  const draft = draftOf(form);
  const nameLength = charCount(draft.name);
  return {
    name:
      nameLength === 0
        ? "请输入人设名称。"
        : nameLength > LIMITS.name
          ? `人设名称不能超过 ${LIMITS.name} 个字。`
          : others.includes(draft.name)
            ? "已有同名的人设。"
            : null,
    // 不设上限，只管必填（作者 11-12，~~「人设描述不能超过 2000 个字。」~~）。
    description: draft.description === "" ? "请输入人设描述。" : null,
  };
}

/** 计数那一行：名称「3/20」；人设描述不设上限，只显示字数「1234 字」（~~「12/2000」~~，作者 11-12）。 */
export const counterOf = (field: PersonaField, form: PersonaForm): string => {
  const count = charCount(form[field].trim());
  return field === "name" ? `${count}/${LIMITS.name}` : `${count} 字`;
};

/** 列表里每一行名称下面那一句：人设描述开头一截（换行当空格），太长截断；空的写「未填写人设描述」。 */
export function personaSummary(persona: Pick<Persona, "description">, max = 40): string {
  const text = persona.description.replace(/\s+/g, " ").trim();
  if (text === "") return "未填写人设描述";
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

/** 顶上那一句：开着没选（也包括选中的那一个已经不在列表里）说「未选择人设」；关着不在顶上说（列表上方那一句管）。 */
export function noneSelected(settings: PersonaSettings): boolean {
  return settings.enabled && (settings.activeId === null || !settings.personas.some((one) => one.id === settings.activeId));
}
