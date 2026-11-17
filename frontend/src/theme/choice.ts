import {
  BG_OPACITY_RANGE,
  DEFAULT_THEME,
  type AccentChoice,
  type CustomTheme,
  type PaperChoice,
  type RailChoice,
  type ThemeChoice,
} from "./engine";
import { DEFAULT_PRESET_ID, PRESETS, type PresetId } from "./presets";

/**
 * 存下的主题选择逐项过筛（同 `appearance.ts` 的 `sanitize`：localStorage 里那串字可能是上一版写的、也可能是手改的），外加「正文背景」那一格的搬家。
 *
 * ## 「字」里的正文背景并进主题的「正文纸面」（单子补：report-vars 第 4 条「外观的正文纸色和主题的正文纸面合成一处」）
 * ~~`appearance.background`：纸白 / 纯白 / 米黄 / 豆绿 / 夜间，每一档连着墨色~~——两样管的是同一块（正文写字那一栏的底色），分两处存就有两个答案。现在只有主题的
 * 「正文纸面」一处：「字」里那一排色块是它的快捷入口（`TypographyPanel`），挑一块就是「自定义」里的正文纸面（从当时那一套出发）。墨色不再一档一档配，
 * 按纸面自己的深浅算（单子第 3 节「纸面上的字按纸面自己的深浅配」）。老的那一格读到时搬一次：纸白 = 没动过；纯白 = 正文纸面「白色」；米黄 / 豆绿 / 夜间 =
 * 「自选」那个颜色（`PAPER_SWATCHES`）。存着主题的（新版写过的）不看老的那一格。
 */
export const PAPER_SWATCHES = [
  { id: "plain", label: "纯白", paper: { mode: "white" } },
  { id: "rice", label: "米黄", paper: { mode: "custom", color: "#f7f0e2" } },
  { id: "eye", label: "豆绿", paper: { mode: "custom", color: "#e9f0e6" } },
  { id: "night", label: "夜间", paper: { mode: "custom", color: "#2c2b29" } },
] as const satisfies readonly { id: string; label: string; paper: PaperChoice }[];

/** 外观页「主配色」后面那几个常用色点（原型 a2 那一排）。 */
export const MAIN_SWATCHES = ["#f5f1eb", "#e8edf2", "#dfe9df", "#f1e6e6", "#e9e4f0", "#2b2f36", "#1f2a2a"] as const;

const HEX = /^#[0-9a-f]{6}$/i;
const isHex = (value: unknown): value is string => typeof value === "string" && HEX.test(value);
const isPreset = (value: unknown): value is PresetId => PRESETS.some((one) => one.id === value);

function paperOf(raw: unknown): PaperChoice | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const v = raw as Record<string, unknown>;
  if (v.mode === "derived" || v.mode === "white") return { mode: v.mode };
  if (v.mode === "custom" && isHex(v.color)) return { mode: "custom", color: v.color.toLowerCase() };
  return undefined;
}

function railOf(raw: unknown): RailChoice | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const v = raw as Record<string, unknown>;
  if (v.mode === "follow" || v.mode === "dark") return { mode: v.mode };
  if (v.mode === "custom" && isHex(v.color)) return { mode: "custom", color: v.color.toLowerCase() };
  return undefined;
}

function accentOf(raw: unknown): AccentChoice | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const v = raw as Record<string, unknown>;
  if (v.mode === "auto") return { mode: "auto" };
  if (v.mode === "custom" && isHex(v.color)) return { mode: "custom", color: v.color.toLowerCase() };
  return undefined;
}

export function clampBgOpacity(value: number): number {
  return Math.min(BG_OPACITY_RANGE.max, Math.max(BG_OPACITY_RANGE.min, Math.round(value * 100) / 100));
}

function customOf(raw: unknown): CustomTheme {
  if (typeof raw !== "object" || raw === null) return DEFAULT_THEME.custom;
  const v = raw as Record<string, unknown>;
  const bg = v.bg as Record<string, unknown> | null | undefined;
  const custom: CustomTheme = {
    from: isPreset(v.from) ? v.from : DEFAULT_PRESET_ID,
    bg: typeof bg === "object" && bg !== null && typeof bg.opacity === "number" && Number.isFinite(bg.opacity) ? { opacity: clampBgOpacity(bg.opacity) } : null,
  };
  if (isHex(v.main)) custom.main = v.main.toLowerCase();
  const paper = paperOf(v.paper);
  if (paper !== undefined) custom.paper = paper;
  const rail = railOf(v.rail);
  if (rail !== undefined) custom.rail = rail;
  const accent = accentOf(v.accent);
  if (accent !== undefined) custom.accent = accent;
  return custom;
}

/** 存着的那一格（`theme`）过筛；没有的话看老的正文背景（`background`）要不要搬。 */
export function sanitizeTheme(raw: unknown, legacyBackground: unknown): ThemeChoice {
  if (typeof raw === "object" && raw !== null) {
    const v = raw as Record<string, unknown>;
    const id = v.id === "custom" || isPreset(v.id) ? (v.id as ThemeChoice["id"]) : DEFAULT_PRESET_ID;
    return { id, custom: customOf(v.custom) };
  }
  const swatch = PAPER_SWATCHES.find((one) => one.id === legacyBackground);
  if (swatch === undefined) return DEFAULT_THEME;
  return { id: "custom", custom: { from: DEFAULT_PRESET_ID, paper: swatch.paper, bg: null } };
}

export function sameTheme(a: ThemeChoice, b: ThemeChoice): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
