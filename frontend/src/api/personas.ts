import { request, type Fetched, type WriteFailure } from "./writes";

/**
 * AI 人设那几条路由（单子 `orders/order-fe-persona.md`、`orders/order-be-persona.md`「存储和接口」；合同 `contracts/persona.json`，be 的 PERSONA IFACE）。
 *
 * - 人设存在这台电脑的用户设置里（同模型档案），跟着人走、不跟着书走：主页和书里都能改。
 * - **后端回的那一份说了算**：开关、选中哪一个、每一条的内容，一律照回包画（读、写的回包都是整份 `{enabled, activeId, personas}`）。改完不在前端拼
 *   新状态——删掉正在用的那一个以后 `activeId` 变成 `null`、名称去重、上限，都只有后端说得准。
 * - 写的几条走 `request`（同 `api/settings.ts` 那几条）：设置不是作品内容，没有 `revision`，也不重读 `/work`。
 *
 * 路由照合同 `contracts/persona.json`（be PERSONA IFACE 28febd2）。
 */

export type Persona = {
  readonly id: string;
  readonly name: string;
  readonly personality: string;
  readonly tone: string;
  readonly catchphrases: readonly string[];
  readonly notes: string;
  readonly updatedAt: string;
};

export type PersonaSettings = {
  readonly enabled: boolean;
  readonly activeId: string | null;
  readonly personas: readonly Persona[];
};

/** 新建 / 编辑表单发出去的那几格。 */
export type PersonaDraft = {
  readonly name: string;
  readonly personality: string;
  readonly tone: string;
  readonly catchphrases: readonly string[];
  readonly notes: string;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const MALFORMED: WriteFailure = { kind: "invalid_response", detail: "人设设置的响应形状不对。" };

function parsePersona(value: unknown): Persona | null {
  if (!isObject(value)) return null;
  const { id, name, personality, tone, catchphrases, notes, updatedAt } = value;
  if (typeof id !== "string" || typeof name !== "string") return null;
  if (typeof personality !== "string" || typeof tone !== "string" || typeof notes !== "string") return null;
  if (!Array.isArray(catchphrases) || !catchphrases.every((one) => typeof one === "string")) return null;
  return { id, name, personality, tone, catchphrases, notes, updatedAt: typeof updatedAt === "string" ? updatedAt : "" };
}

export function parsePersonaSettings(value: unknown): PersonaSettings | null {
  if (!isObject(value)) return null;
  const { enabled, activeId, personas } = value;
  if (typeof enabled !== "boolean") return null;
  if (activeId !== null && typeof activeId !== "string") return null;
  if (!Array.isArray(personas)) return null;
  const parsed = personas.map(parsePersona);
  if (parsed.some((one) => one === null)) return null;
  return { enabled, activeId, personas: parsed as Persona[] };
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
  return settingsOf(await request("/settings/personas", "POST", { ...draft, catchphrases: [...draft.catchphrases] }));
}

/** 编辑：整份换成这一次给的（id 不变）。 */
export async function updatePersona(id: string, draft: PersonaDraft): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request(`/settings/personas/${encodeURIComponent(id)}`, "PUT", { ...draft, catchphrases: [...draft.catchphrases] }));
}

/** 删掉正在用的那一个 → `activeId` 变 `null`（开关不动）。 */
export async function deletePersona(id: string): Promise<Fetched<PersonaSettings>> {
  return settingsOf(await request(`/settings/personas/${encodeURIComponent(id)}`, "DELETE"));
}
