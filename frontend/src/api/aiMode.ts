import { API_BASE } from "./client";
import type { components } from "./schema";
import { request, type WriteFailure } from "./writes";

/**
 * 三个模式（作者 10-26，调研 `docs/调研-正文模型与交接-20261026.md` 第十一节；单子 order-fe-ai-modes，后端 be 那一单）：
 *
 * | 下拉 | 子选项 | `mode` | 这一档 AI 能做到哪一步 |
 * |---|---|---|---|
 * | 只读锁定 | | `readonly` | 只查阅、讨论；不提议，不起草交接单；已有提议的「应用」都灰着 |
 * | 允许修改 > | 正文需复核 | `review` | 能提议；起草交接单，经作者批准后才撰写正文 |
 * | | 连贯修改 | `continuous` | 能提议；交接单起草后直接撰写正文，不等批准；写出的正文仍是提议 |
 * | 全自动模式 | | （不存） | 原来左下角的自动模式；它是「跑一次」，跑的那几轮请求里带 `forwardedProps.auto`，后端照 `continuous` 放行 |
 *
 * 前三档存在书里，整本书、所有对话一个档（`GET` / `PUT /ai-mode`，替掉原来的 `GET` / `PUT /global-lock`）。`editMode` 是上一次选的「允许修改」子选项：
 * 直接点「允许修改」（不点 >）沿用它，第一次是 `review`。
 *
 * **生成的类型**（`schema.ts` 的 `AiModeState` / `AgentModeChange` / `AgentRound.mode`，be `478ca40`）：~~这一侧照 be 单子「接口形状」手写的那一份~~（这一单从
 * main `40b0517` 起时那里还没有这几格），挪到 `afe0df5` 以后换成生成的，键名、取值对不对由编译器管。下面几个解析器照它一格一格核过才交出去。
 */
export type AiModeState = Readonly<components["schemas"]["AiModeState"]>;
export type AiMode = AiModeState["mode"];
export type EditMode = AiModeState["editMode"];
/** 一轮记下的档：书里存的那三档，加上全自动模式那几轮的 `auto`。旧轮没有，是 `null`。 */
export type RoundMode = NonNullable<components["schemas"]["AgentRound"]["mode"]>;
/** 下拉上此刻停在哪：书里存的那一档，或者选了「全自动模式」（还没开跑、正在跑都算）。 */
export type ModeChoice = AiMode | "auto";

/** 换档那一刻（对话顶层的 `modeChanges`）：`from` / `to` 只会是书里存的那三档。 */
export type ModeChange = Readonly<components["schemas"]["AgentModeChange"]>;

/** 读不到（老后端、连不上）时当这一档：同原来「读不到只读锁定就当关着」。后端照它自己存的那一档放行，这里只管下拉画什么。 */
export const DEFAULT_AI_MODE: AiModeState = { mode: "review", editMode: "review", updatedAt: null };

const AI_MODES: readonly AiMode[] = ["readonly", "review", "continuous"];
const ROUND_MODES: readonly RoundMode[] = [...AI_MODES, "auto"];

const isAiMode = (value: unknown): value is AiMode => AI_MODES.includes(value as AiMode);
const isEditMode = (value: unknown): value is EditMode => value === "review" || value === "continuous";

/**
 * 收起时按钮上的字（作者 10-26 定）。气泡上的档、换档那一行「从「A」换到「B」」也用这一套叫法——同一件事一个名字。
 * ~~「允许修改 · 连贯修改」~~是 CONTROL 先提的，作者定成「允许修改·连贯」。
 */
export const MODE_LABEL: Readonly<Record<ModeChoice, string>> = {
  readonly: "只读锁定",
  review: "允许修改·复核",
  continuous: "允许修改·连贯",
  auto: "全自动模式",
};

/** 下拉第一层「允许修改」那一项（后面带 >）、子菜单两项的名字（作者原话：「正文需复核」「连贯修改」）。 */
export const EDIT_LABEL = "允许修改";
export const SUB_LABEL: Readonly<Record<EditMode, string>> = { review: "正文需复核", continuous: "连贯修改" };

/**
 * 每一项下面那一行小字，收起时按钮上悬停也是这一句。作者 10-27 给的说法，照抄（单子 order-fe-mode-menu-copy）；~~「AI 只能查阅、讨论，不提议，
 * 也不起草交接单」那一套~~（order-fe-ai-modes 照单子写的那一版）。
 */
export const MODE_HINT: Readonly<Record<ModeChoice, string>> = {
  readonly: "AI 只能阅读、讨论，不能发起修改",
  review: "AI 提供交接单，经你审核通过后修改正文",
  continuous: "AI 提供交接单，无需批准即可发起修改正文提议",
  auto: "设置目标，AI 自主决策撰写小说",
};

/**
 * 第一层「允许修改」那一行的小字：固定这一句（作者 10-27）。~~「直接点沿用「正文需复核」」，跟着 editMode 变~~。直接点「允许修改」照旧换到上一次
 * 选的那一种，只是这一行字不再说。
 */
export const EDIT_HINT = "AI 可以阅读、讨论并发起修改";

/** 认一份 `AiModeState`；形状不对是 `null`（不编一个档）。 */
export function parseAiModeState(value: unknown): AiModeState | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!isAiMode(record.mode) || !isEditMode(record.editMode)) return null;
  const updatedAt = typeof record.updatedAt === "string" && record.updatedAt !== "" ? record.updatedAt : null;
  return { mode: record.mode, editMode: record.editMode, updatedAt };
}

/** 一轮的 `mode`（整条对话里的 `rounds[]`、`…/runs/{run_id}/meta`）。缺了、`null`、认不出都是 `null`：气泡上什么都不标。 */
export function parseRoundMode(value: unknown): RoundMode | null {
  return ROUND_MODES.includes(value as RoundMode) ? (value as RoundMode) : null;
}

/** 对话顶层的 `modeChanges`。缺了（老后端）是空的；认不出的那一条跳过，不拖累别的。 */
export function parseModeChanges(value: unknown): ModeChange[] {
  if (!Array.isArray(value)) return [];
  const changes: ModeChange[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.at !== "string" || record.at === "" || !isAiMode(record.from) || !isAiMode(record.to)) continue;
    changes.push({ at: record.at, from: record.from, to: record.to });
  }
  return changes;
}

/** 换档那一行的字：「从「允许修改·复核」换到「允许修改·连贯」」。 */
export function modeChangeText(change: Pick<ModeChange, "from" | "to">): string {
  return `从「${MODE_LABEL[change.from]}」换到「${MODE_LABEL[change.to]}」`;
}

/** 开书时读一次（和 `/work` 一起，同原来的 `fetchGlobalLock`）。读不到当 `DEFAULT_AI_MODE`。 */
export async function fetchAiMode(signal?: AbortSignal): Promise<AiModeState> {
  try {
    const response = await fetch(`${API_BASE}/ai-mode`, { signal });
    if (!response.ok) return DEFAULT_AI_MODE;
    return parseAiModeState(await response.json().catch(() => null)) ?? DEFAULT_AI_MODE;
  } catch {
    return DEFAULT_AI_MODE;
  }
}

export type AiModeWrite = { readonly ok: true; readonly state: AiModeState } | { readonly ok: false; readonly failure: WriteFailure };

/**
 * 换档（`PUT /ai-mode`，body `{mode}`）：回换完的那一份。走写入那一条（`writes.ts` 的 `request`：代次头、连不上叫 `unreachable`，同别的写入一样说）。
 * 回包认不出算写入失败（同 `send` 少 revision 那一条：照着一份对不上的档画，比报错更糟）。不回 revision：换档不改作品。
 */
export async function putAiMode(mode: AiMode): Promise<AiModeWrite> {
  const answered = await request("/ai-mode", "PUT", { mode });
  if (!answered.ok) return answered;
  const state = parseAiModeState(answered.payload);
  return state === null
    ? { ok: false, failure: { kind: "bad_response", detail: `PUT /ai-mode 回包认不出：${JSON.stringify(answered.payload)}` } }
    : { ok: true, state };
}
