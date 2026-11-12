import { request, type Fetched, type WriteFailure } from "./writes";

/**
 * AI 人设那几条路由（单子 `orders/order-fe-persona.md`、`orders/order-be-persona.md`「存储和接口」；合同 `contracts/persona.json`，be 的 PERSONA IFACE）。
 *
 * - 人设存在这台电脑的用户设置里（同模型档案），跟着人走、不跟着书走：主页和书里都能改。
 * - **后端回的那一份说了算**：开关、选中哪一个、每一条的内容，一律照回包画（读、写的回包都是整份 `{enabled, activeId, personas}`）。改完不在前端拼
 *   新状态——删掉正在用的那一个以后 `activeId` 变成 `null`、名称去重、上限，都只有后端说得准。
 * - 写的几条走 `request`（同 `api/settings.ts` 那几条）：设置不是作品内容，没有 `revision`，也不重读 `/work`。
 *
 * 路由照合同 `contracts/persona.json`（be PERSONA IFACE 28febd2）。作者 11-12 改「不要写死字段」：一个人设只有名称 + 人设描述（自由写的一段）。
 */

export type Persona = {
  readonly id: string;
  readonly name: string;
  /** 人设描述：性格、语气、口头禅……都写在这一段里，作者自由写。 */
  readonly description: string;
  readonly updatedAt: string;
};

/** 改写用的模型那一格的状态（同正文模型 `writerModelStatus`）：选了却用不了时 `usable: false`、`reason` 是后端那一句。 */
export type PersonaModelStatus = { readonly usable: boolean; readonly reason: string | null };

export type PersonaSettings = {
  readonly enabled: boolean;
  readonly activeId: string | null;
  readonly personas: readonly Persona[];
  /**
   * 改写用的模型（作者 11-12 补：「重写部分可以设置一个单独的模型，不设置的话也是用默认对话的模型」）：限定名（档案 id:模型名，同 `writerModel`），
   * `null` = 不选、用这一轮的对话模型（合同 `contracts/persona.json` 的 `settings.rewriteModel`，be IFACE 第三版 81f9256）。
   */
  readonly rewriteModel: string | null;
  readonly rewriteModelStatus: PersonaModelStatus;
  /**
   * 「未改写完成前显示原文」（作者 11-12，单子 order-persona-3；be PERSONA3 6c35d0d 的 `showOriginalWhileRewriting`，缺省 `true`）：勾上时一轮里先显示原回复、
   * 改写开始后切到人设回复；没勾时一直是人设回复（主请求期间「正在生成回复…」）。每一轮开跑时后端把那一刻的值带在 `waiting` 那一块里。
   */
  readonly showOriginalWhileRewriting: boolean;
};

/** 新建 / 编辑表单发出去的那几格。 */
export type PersonaDraft = {
  readonly name: string;
  readonly description: string;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const MALFORMED: WriteFailure = { kind: "invalid_response", detail: "人设设置的响应形状不对。" };

function parsePersona(value: unknown): Persona | null {
  if (!isObject(value)) return null;
  const { id, name, description, updatedAt } = value;
  if (typeof id !== "string" || typeof name !== "string" || typeof description !== "string") return null;
  return { id, name, description, updatedAt: typeof updatedAt === "string" ? updatedAt : "" };
}

const USABLE: PersonaModelStatus = { usable: true, reason: null };

function parseModelStatus(value: unknown): PersonaModelStatus | null {
  if (value === undefined || value === null) return USABLE;
  if (!isObject(value) || typeof value.usable !== "boolean") return null;
  const reason = value.reason;
  if (reason !== null && reason !== undefined && typeof reason !== "string") return null;
  return { usable: value.usable, reason: typeof reason === "string" ? reason : null };
}

export function parsePersonaSettings(value: unknown): PersonaSettings | null {
  if (!isObject(value)) return null;
  const { enabled, activeId, personas, rewriteModel } = value;
  if (typeof enabled !== "boolean") return null;
  if (activeId !== null && typeof activeId !== "string") return null;
  if (!Array.isArray(personas)) return null;
  const parsed = personas.map(parsePersona);
  if (parsed.some((one) => one === null)) return null;
  // 改写用的模型：没带这一格（老后端）当不选、能用。
  if (rewriteModel !== undefined && rewriteModel !== null && typeof rewriteModel !== "string") return null;
  const rewriteModelStatus = parseModelStatus(value.rewriteModelStatus);
  if (rewriteModelStatus === null) return null;
  // 「未改写完成前显示原文」：没带这一格（老后端）当缺省值勾上；带了不是布尔就是形状不对。
  const showOriginal = value.showOriginalWhileRewriting;
  if (showOriginal !== undefined && typeof showOriginal !== "boolean") return null;
  return {
    enabled,
    activeId,
    personas: parsed as Persona[],
    rewriteModel: typeof rewriteModel === "string" ? rewriteModel : null,
    rewriteModelStatus,
    showOriginalWhileRewriting: showOriginal ?? true,
  };
}

export async function fetchPersonas(): Promise<Fetched<PersonaSettings>> {
  const answered = await request("/settings/personas", "GET");
  if (!answered.ok) return answered;
  const parsed = parsePersonaSettings(answered.payload);
  return parsed === null ? { ok: false, failure: MALFORMED } : { ok: true, value: parsed };
}

/**
 * 写的那几条（合同 `contracts/persona.json` 的 `settings.routes`）：回包一律是整份 `{enabled, activeId, personas}`（新建那一条另带新建那一个的 `id`），
 * 屏幕照回包画，不再另读一遍。422 `invalid_persona`（上限、重名）、404 `persona_not_found` 的 `detail` 是上屏的那一句，原样显示。
 */
async function settingsOf(answered: Awaited<ReturnType<typeof request>>): Promise<Fetched<PersonaSettings>> {
  if (!answered.ok) return answered;
  const parsed = parsePersonaSettings(answered.payload);
  return parsed === null ? { ok: false, failure: MALFORMED } : { ok: true, value: parsed };
}

/** 「未改写完成前显示原文」那一格（be 6c35d0d：`PUT /settings/personas/show-original {showOriginalWhileRewriting}`，回包整份）。 */
export async function setPersonaShowOriginal(showOriginalWhileRewriting: boolean): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request("/settings/personas/show-original", "PUT", { showOriginalWhileRewriting }));
}

/** 开关：关掉不删人设，也不清选中的那一个。 */
export async function setPersonaEnabled(enabled: boolean): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request("/settings/personas/enabled", "PUT", { enabled }));
}

/** 用哪一个（同一时间只用一个）；`null` 是一个都不用。 */
export async function setActivePersona(activeId: string | null): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request("/settings/personas/active", "PUT", { activeId }));
}

/** 新建：不自动选用、不动开关。 */
export async function createPersona(draft: PersonaDraft): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request("/settings/personas", "POST", { name: draft.name, description: draft.description }));
}

/** 编辑：整份换成这一次给的（id 不变）。 */
export async function updatePersona(id: string, draft: PersonaDraft): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request(`/settings/personas/${encodeURIComponent(id)}`, "PUT", { name: draft.name, description: draft.description }));
}

/** 改写用的模型：限定名放在 `model`（认法同 `PUT /settings/writer`）或 `null`（不选、用对话模型）。回包同样是整份。 */
export async function setPersonaModel(model: string | null): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request("/settings/personas/model", "PUT", { model }));
}

/** 删掉正在用的那一个 → `activeId` 变 `null`（开关不动）。 */
export async function deletePersona(id: string): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request(`/settings/personas/${encodeURIComponent(id)}`, "DELETE"));
}
