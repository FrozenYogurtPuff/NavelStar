import { isIdentity, mapRgb, type ThemeParams } from "./mapper";
import { contrast, luminance, oklch2rgb, over, parseHex, rgb2oklch, toHex, type Rgb } from "./oklch";
import { ALIASES, PALETTE, ROLES, TAILWIND_BUILTINS, type PaletteEntry } from "./palette";
import { DEFAULT_PRESET_ID, presetById, PRESETS, type PresetId } from "./presets";

/**
 * 主题 = 一组参数，颜色由它算出来（单子 order-themes 第 2 节）。这里把「选了哪一套 / 自定义五项」算成一段样式：`:root` 上每一格调色板的值，外加几块
 * 区域（图标栏、列表栏、正文纸面）各自的一组值。默认主题一行都不出（单子：默认主题一个像素都不变）。
 *
 * ## 自定义五项（第 3 节）怎么变成参数
 * 照原型 `mapper.mjs` 的 `paramsFromChoice`，差一处：**没动过的那一项跟着「从哪一套出发」那一套走**（`undefined` = 没动过）。单子「点「自定义」时五项先填成
 * 当前那一套的值」——要是五项一填就照原型那条公式重算，填进去的值算回来和那一套并不一样（原型那条公式只从一种颜色推参数），一点「自定义」屏幕就跳一下；
 * 没动过的跟着原来那一套，点进来是原样，动哪一项变哪一项。
 *
 * ## 对比度兜底（第 3 节）
 * 每一块区域各自按它自己的底色算：前景那几格（默认主题里在纸面上对比 ≥ 2.5 的：字、图标、强调色字）对这一块的几层底（纸面、窗口底、列表栏、图标栏、白卡）
 * 取最差的那一层，要够 `clamp(默认主题里的对比, 3, 4.5)`——正文、标题够 4.5，提示字够 3，默认主题里本来就没到 4.5 的不要求比默认更高。不够就在 OKLCH 里
 * 只挪明暗（往离底色远的方向），色相、浓淡不动。框线不在里面：默认主题的框线对纸面只有 1.3–1.6，按 3:1 兜会把整套框线压成深色，换了样子（报告里写）。
 * 开着背景图时这几层底再加上「底色叠上图最亮 / 最暗那一块」的样子一起算（单子第 5 节：背景图开到 50% 字照样过对比度）。
 */
export type PaperChoice = { mode: "derived" } | { mode: "white" } | { mode: "custom"; color: string };
export type RailChoice = { mode: "follow" } | { mode: "dark" } | { mode: "custom"; color: string };
export type AccentChoice = { mode: "auto" } | { mode: "custom"; color: string };

export type CustomTheme = {
  /** 从哪一套出发（点「自定义」那一刻选着的那一套）。 */
  from: PresetId;
  main?: string;
  paper?: PaperChoice;
  rail?: RailChoice;
  accent?: AccentChoice;
  /** 背景图（图本身存在 IndexedDB，`themeImage.ts`）：`null` = 没有。 */
  bg: { opacity: number } | null;
};

export type ThemeChoice = { id: PresetId | "custom"; custom: CustomTheme };

export const DEFAULT_BG_OPACITY = 0.15;
export const BG_OPACITY_RANGE = { min: 0, max: 0.5 } as const;

export const DEFAULT_THEME: ThemeChoice = { id: DEFAULT_PRESET_ID, custom: { from: DEFAULT_PRESET_ID, bg: null } };

/** 主配色对的是列表栏那一层（调色板 `f5f1eb`）、纸面对 `fffdf9`、最左栏对 `ece5dc`（原型的锚，`paramsFromChoice`）。写的是调色板的键。 */
export const ANCHOR = { main: "f5f1eb", paper: "fffdf9", rail: "ece5dc" } as const;
const ANCHOR_L = { main: 0.96, paper: 0.994, rail: 0.924 } as const;

/** 几块区域在页面上认哪一个元素。区域之间不嵌套。 */
export const ZONE_SELECTORS = {
  /** 最左边那条图标栏（`variants/IconRail.tsx`）。 */
  rail: "nav[data-icon-rail]",
  /** 砚台：图标栏 + 列表栏（`variants/LeftRail.tsx` 的 `ListColumn`）+ 侧栏收起后那一条竖条（`tabs/ListStrip.tsx`，作者 11-21：它就是列表栏收窄了，同列表栏一色）。 */
  left: "nav[data-icon-rail], [data-list-column], [data-list-strip]",
  /** 正文页写字那一栏（含本章总览，`VariantAWrite` 的 `<main>`）。 */
  paper: '[data-theme-zone="paper"]',
} as const;

type Zone = { name: keyof typeof ZONE_SELECTORS; params: ThemeParams };

const clamp = (x: number, a: number, c: number): number => Math.min(c, Math.max(a, x));
const hexRgb = (hex: string): Rgb => parseHex(hex) ?? [0, 0, 0];

function accentFrom(color: string): ThemeParams {
  const [L, C, H] = rgb2oklch(...hexRgb(color));
  return { ah: H, ak: C / 0.102, adL: L - 0.504 };
}

function autoAccent(main: string): ThemeParams {
  const [, C, H] = rgb2oklch(...hexRgb(main));
  return C < 0.012 ? { ah: 66.4, ak: 1, adL: 0 } : { ah: H, ak: clamp(C / 0.02, 0.9, 1.5), adL: -0.03 };
}

/** 一种颜色当作某一层的锚 → 这一块的中性参数（原型 `paramsFromChoice` 的 `surface`）。 */
function surfaceFrom(color: string, anchorL: number): ThemeParams {
  const [L, C, H] = rgb2oklch(...hexRgb(color));
  if (L < 0.5) return { dark: true, nh: H, nk: Math.min(C / 0.006, 3), dL: clamp(L - (1.13 - 0.96 * anchorL), -0.08, 0.14) };
  return { dark: false, nh: H, nk: Math.min(C / 0.006, 4), sc: C, sL: clamp(L - anchorL, -0.14, 0.03) };
}

const ACCENT_KEYS = ["ah", "ak", "adL"] as const;
const pickAccent = (P: ThemeParams): ThemeParams => Object.fromEntries(ACCENT_KEYS.filter((k) => P[k] !== undefined).map((k) => [k, P[k]]));
const omitAccent = (P: ThemeParams): ThemeParams => Object.fromEntries(Object.entries(P).filter(([k]) => !(ACCENT_KEYS as readonly string[]).includes(k)));

/**
 * 要改自定义的某一项时从哪一份改起：已经是「自定义」就是它；还在某一套预设上，就是「从这一套出发、五项都没动过」（单子第 3 节：点「自定义」时五项先填成
 * 当前那一套的值）。以前改过的自定义不接着用——作者已经换回预设，再点「自定义」是从眼前这一套出发。
 */
export function customFrom(choice: ThemeChoice): CustomTheme {
  return choice.id === "custom" ? choice.custom : { from: choice.id, bg: null };
}

/** 自定义那五项「没动过」时外观页上填的值：那一套里列表栏的颜色、纸面跟主配色、最左栏跟主配色（砚台是深色）、强调色自动。 */
export function seedOf(from: PresetId): { main: string; paper: PaperChoice; rail: RailChoice; accent: AccentChoice } {
  const preset = presetById(from) ?? PRESETS[0];
  return {
    main: toHex(mapRgb(preset.params, hexRgb(`#${ANCHOR.main}`))),
    paper: { mode: "derived" },
    rail: preset.left !== undefined ? { mode: "dark" } : { mode: "follow" },
    accent: { mode: "auto" },
  };
}

/** 选择 → 整页那一组参数 + 几块区域各自的参数。 */
export function themeZones(choice: ThemeChoice): { params: ThemeParams; zones: Zone[] } {
  if (choice.id !== "custom") {
    const preset = presetById(choice.id) ?? PRESETS[0];
    return { params: preset.params, zones: preset.left !== undefined ? [{ name: "left", params: preset.left }] : [] };
  }
  const custom = choice.custom;
  const preset = presetById(custom.from) ?? PRESETS[0];
  const accentTouched = custom.accent?.mode === "custom" || custom.main !== undefined;
  const A: ThemeParams =
    custom.accent?.mode === "custom" ? accentFrom(custom.accent.color) : custom.main !== undefined ? autoAccent(custom.main) : pickAccent(preset.params);
  const N: ThemeParams = custom.main !== undefined ? surfaceFrom(custom.main, ANCHOR_L.main) : omitAccent(preset.params);
  const params: ThemeParams = { ...N, ...A };
  const main = custom.main ?? seedOf(custom.from).main;
  const [, mC, mH] = rgb2oklch(...hexRgb(main));
  const zones: Zone[] = [];
  const rail = custom.rail;
  if (rail === undefined) {
    if (preset.left !== undefined) zones.push({ name: "left", params: accentTouched ? { ...preset.left, ...A } : preset.left });
  } else if (rail.mode === "dark") {
    zones.push({ name: "rail", params: { dark: true, nh: mH, nk: Math.min(mC / 0.006, 2.5), ...A, dL: 0.02 } });
  } else if (rail.mode === "custom") {
    zones.push({ name: "rail", params: { ...surfaceFrom(rail.color, ANCHOR_L.rail), ...A } });
  }
  const paper = custom.paper;
  if (paper?.mode === "white") {
    // ~~原型：sL 0~~——那样纸面是去了色的 `#fdfdfd`，不是白的；挪 +0.006 正好到 `#ffffff`。
    zones.push({ name: "paper", params: { dark: false, nh: mH, nk: 0, sc: 0, sL: 0.006, ...A, adL: Math.min(A.adL ?? 0, 0.04) } });
  } else if (paper?.mode === "custom") {
    zones.push({ name: "paper", params: { ...surfaceFrom(paper.color, ANCHOR_L.paper), ...A } });
  }
  return { params, zones };
}

/** 一块区域里的几层底（对比度兜底按它们里最差的那一层算）。 */
const SURFACE_KEYS = ["fffdf9", "f7f3ee", "f5f1eb", "ece5dc"] as const;
const WHITE: Rgb = [255, 255, 255];
const PAPER: Rgb = [255, 253, 249];

const byKey = new Map(PALETTE.map((entry) => [entry.key, entry] as const));
const surfacesOf = (map: (rgb: Rgb) => Rgb): Rgb[] => [...SURFACE_KEYS.map((key) => map(byKey.get(key)?.rgb ?? PAPER)), map(WHITE)];

/**
 * 这一格算不算前景（字、图标、强调色字）：默认主题里对纸面对比 ≥ 2.5 的；加上「字」那一组（`index.css` 里 `ink` 底下，照用法分的）里偏深的——章号、
 * 圆点、「↗」那些淡字默认主题里对纸面只有 1.6–2.5，单子要提示字够 3:1，主题里把它们也兜到 3（默认主题一个像素不动，那几处报告里单列）。
 * `ink` 里浅的那几格（深底上的白字）不算：往深里挪反而看不清。
 */
export function isForeground(entry: Pick<PaletteEntry, "rgb" | "alpha" | "family">): boolean {
  if (entry.alpha !== 1 || entry.family === "shadow") return false;
  return contrast(entry.rgb, PAPER) >= 2.5 || (entry.family === "ink" && luminance(entry.rgb) < 0.6);
}

/**
 * 前景那一格在主题里至少要多少对比：默认主题里它在纸面上的对比，夹在 [3, 4.5]——纸面上够 4.5 的（正文、标题、标签上的字），主题里对每一层底都兜到
 * 4.5；没到的（提示字）兜到 3。~~取默认主题里它对几层底最差的那个数~~：图标栏那一层偏深，标签栏的字在默认里对它只有 4.2，要求就定低了，主题里落在标签栏
 * 自己的底上成了 4.48（对比度检查量出来的）。
 */
export function contrastTarget(rgb: Rgb): number {
  return clamp(contrast(rgb, PAPER), 3, 4.5);
}

/**
 * 只挪明暗，直到对这几层底都够 `target`。两头都试（往深、往浅），挑挪得少的那一头；两头都到不了就挑对比最高的那个。~~按字比底色亮还是暗定方向~~：
 * 底色是中等亮度时（主配色挑正红，纸面 L .85 上下）字往浅里挪到白也只有 1.9:1，往深里挪才够（`theme.test.ts` 极端那一条）。
 */
export function ensureContrast(rgb: Rgb, surfaces: readonly Rgb[], target: number): Rgb {
  const worst = (c: Rgb) => Math.min(...surfaces.map((s) => contrast(c, s)));
  if (worst(rgb) >= target) return rgb;
  const [L, C, H] = rgb2oklch(...rgb);
  let best = rgb;
  let bestRatio = worst(rgb);
  for (let delta = 0.01; delta <= 1; delta += 0.01) {
    for (const next of [L - delta, L + delta]) {
      if (next < 0 || next > 1) continue;
      const candidate = oklch2rgb(next, C, H);
      const ratio = worst(candidate);
      if (ratio >= target) return candidate;
      if (ratio > bestRatio) {
        best = candidate;
        bestRatio = ratio;
      }
    }
  }
  return best;
}

/** 背景图最亮、最暗那一块（`themeImage.ts` 量的），和透明度。 */
export type ImageLook = { opacity: number; darkest: Rgb; lightest: Rgb };

const zoneCache = new Map<string, Map<string, string>>();

function zoneValues(params: ThemeParams, image: ImageLook | null): Map<string, string> {
  const cacheKey = JSON.stringify([params, image]);
  const cached = zoneCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const values = computeZoneValues(params, image);
  if (zoneCache.size > 64) zoneCache.clear();
  zoneCache.set(cacheKey, values);
  return values;
}

function computeZoneValues(params: ThemeParams, image: ImageLook | null): Map<string, string> {
  const values = new Map<string, string>();
  if (isIdentity(params) && image === null) return values;
  const map = (rgb: Rgb) => mapRgb(params, rgb);
  let surfaces = surfacesOf(map);
  if (image !== null) {
    // 底色上叠着背景图：（1 − 透明度）× 底色 + 透明度 × 图（`themeCss` 那一段的画法）。图最亮、最暗那一块各算一遍。
    surfaces = surfaces.flatMap((s) => [s, over(s, 1 - image.opacity, image.darkest), over(s, 1 - image.opacity, image.lightest)]);
  }
  for (const entry of PALETTE) {
    if (entry.family === "shadow" && params.dark === true && entry.rgb.every((x) => x <= 120)) {
      // 深色主题的阴影：原来那几种暖褐色的半透明阴影在深底上看不出，换成黑的、浓一点（单子第 2 节「阴影改成深色系看得出的样子」）。
      values.set(entry.key, `rgba(0,0,0,${clamp(entry.alpha * 2.5, 0.25, 0.6).toFixed(2)})`);
      continue;
    }
    let rgb = map(entry.rgb);
    if (isForeground(entry)) rgb = ensureContrast(rgb, surfaces, contrastTarget(entry.rgb));
    values.set(entry.key, entry.alpha === 1 ? toHex(rgb) : `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${entry.alpha})`);
  }
  for (const builtin of TAILWIND_BUILTINS) {
    // 黑色在深色主题里也是黑的：用它的是遮罩、阴影那几处（`bg-black/40` 那种），倒过来成了白的会把整页蒙白。
    if (builtin.name === "black") {
      values.set("tw:black", toHex(builtin.rgb));
      continue;
    }
    // 拿来当字的那几种（设定分类小签的 `text-emerald-800`、`text-rose-700` 那些）也兜对比度：深色主题里中等深的绿只提亮 .08，压在深底上不够（对比度检查量出来的）。
    let rgb = map(builtin.rgb);
    if (contrast(builtin.rgb, PAPER) >= 2.5) rgb = ensureContrast(rgb, surfaces, contrastTarget(builtin.rgb));
    values.set(`tw:${builtin.name}`, toHex(rgb));
  }
  return values;
}

/** 深色主题（或深色那一块）里数据色往白里混多少：作者给的线色、节拍色只调明暗、色相不动（单子第 1 节；`dataColor.ts`）。 */
export const DARK_DATA_LIFT = "22%";

function declarations(values: Map<string, string>, params: ThemeParams, withRoles: boolean, zoneHasOwnScheme: boolean): string {
  const lines: string[] = [];
  for (const [key, value] of values) lines.push(key.startsWith("tw:") ? `--color-${key.slice(3)}:${value}` : `--c-${key}:${value}`);
  if (withRoles) for (const { role, key } of ROLES) lines.push(`--color-${role}:var(--c-${key})`);
  // 颜色合并的别名同角色名：`:root` 上解开的是整页那一套，这一块里要重新指一遍。
  if (withRoles) for (const { key, target } of ALIASES) lines.push(`--c-${key}:var(--c-${target})`);
  if (params.dark === true) lines.push("color-scheme:dark", `--data-lift:${DARK_DATA_LIFT}`);
  else if (zoneHasOwnScheme) lines.push("color-scheme:light", "--data-lift:0%");
  return lines.join(";");
}

/**
 * 背景图那一段（第 3 节 5：铺满整个窗口，叠在颜色上面、字和按钮下面）。画法：每一个画浅色底的元素（`bg-(color:--c-<浅色>)`、`bg-white`、带
 * `data-theme-bg-key` 的那几处行内底色）在自己的底色上面铺那张图（`background-attachment: fixed`：所有元素铺的是窗口同一个位置的那一块，拼起来就是
 * 一整张）。图是**事先按透明度淡好的**（`themeImage.ts` 在画布上按透明度画一遍、带透明通道存下）：叠在底色上就是「（1 − 透明度）× 底色 + 透明度 × 图」，
 * 字、按钮都在图上面；悬停换的底色照样透得出来；弹层、吸顶那几条底下的内容透不过来（每一层自己铺一遍图）。
 * ~~图上再盖一层自己底色的半透明纱~~：纱的颜色只能按类名写死，悬停时换的底色被图盖住看不出来。
 * 浮窗调了透明度的（`[data-float-alpha]`）里面不铺：那里的底色本来就是半透明的，再铺一层图透明度就不对了。
 */
function imageRules(): string {
  const light = PALETTE.filter((entry) => entry.alpha === 1 && entry.family !== "shadow" && luminance(entry.rgb) > 0.7).map((entry) => entry.key);
  // 并进浅色那几格的别名也铺（类名还是原来那一格的名字）。
  const lightKeys = [...light, ...ALIASES.filter((one) => light.includes(one.target)).map((one) => one.key)];
  const selectors = [...lightKeys.flatMap((key) => [`.bg-\\(color\\:--c-${key}\\)`, `[data-theme-bg-key="${key}"]`]), ".bg-white"];
  return `:is(${selectors.join(",")}):not(:where([data-float-alpha] *)){background-image:var(--theme-bg-image);background-size:cover;background-position:center;background-attachment:fixed}`;
}

/** 选择 → 样式（挂在 `<style data-theme-vars>` 里）。默认主题、没有背景图：空串。 */
export function themeCss(choice: ThemeChoice, image: ImageLook | null = null, imageUrl: string | null = null): string {
  const { params, zones } = themeZones(choice);
  const look = image !== null && imageUrl !== null ? image : null;
  const root = zoneValues(params, look);
  const blocks: string[] = [];
  const rootDecl = declarations(root, params, false, false);
  const urlDecl = look !== null && imageUrl !== null ? `--theme-bg-image:url("${imageUrl}")` : "";
  // `html:root`：比 `index.css` 里调色板那一块的 `:root` 多一级，不靠谁的 `<style>` 排在后面。
  if (rootDecl !== "" || urlDecl !== "") blocks.push(`html:root{${[rootDecl, urlDecl].filter((one) => one !== "").join(";")}}`);
  for (const zone of zones) {
    const values = zoneValues(zone.params, look);
    blocks.push(`${ZONE_SELECTORS[zone.name]}{${declarations(values, zone.params, true, params.dark === true || zone.params.dark === true)}}`);
  }
  if (look !== null) blocks.push(imageRules());
  return blocks.join("\n");
}

/** 这一套是不是深色（外观页卡片上标「深色」；`color-scheme`）。 */
export function isDarkChoice(choice: ThemeChoice): boolean {
  return themeZones(choice).params.dark === true;
}

/** 一套主题下某一格调色板（或 Tailwind 自带色）的值——外观页卡片上那张小缩略图、状态墨点色那几处在 JS 里换色要它。 */
export function themedColor(params: ThemeParams, hex: string): string {
  const rgb = parseHex(hex);
  return rgb === null ? hex : toHex(mapRgb(params, rgb));
}

/**
 * 一套主题下某一格调色板的值（带对比度兜底，和挂到页面上的是同一个数）。`key`：调色板的键（`fffdf9`，不带 `#`；不在调色板里的色值也认，按规则现算、
 * 不兜对比度）。`zone`：那一块区域（正文纸面、图标栏、列表栏）里的值；没有那一块就是整页的值。外观页卡片上的小缩略图、「字」里正文纸面那一排色块、
 * 状态墨点色那几处在 JS 里换色要它。默认主题原样返回（`#` + 键）。
 */
export function themeValue(choice: ThemeChoice, key: string, zone?: "rail" | "list" | "paper", followAlias = true): string {
  const bare = key.replace(/^#/, "").toLowerCase();
  // 颜色合并的别名：按调色板的键取的（外观页的缩略图、「字」里那一排）取它指着的那一格。`followAlias: false`：传进来的是一个色值、不是调色板里的一格
  // （状态墨点色那一族在 JS 里换色，`statusWords.ts`）——撞上同名的别名也不解开，不然 live 胶囊那一档金色（`#f3e6cf`）、混白用的白（`#ffffff`）会被换成
  // 它们在调色板里并进去的那一格（落定那一版和预览比，胶囊条差了 7，量出来的）。
  const hex = `#${(followAlias ? ALIASES.find((one) => one.key === bare)?.target : undefined) ?? bare}`;
  const { params, zones } = themeZones(choice);
  // 图标栏：自定义的「最左栏」那一块或者砚台左边那一块；列表栏：只有砚台左边那一块管它；正文纸面：自定义的正文纸面。
  const own = zone === undefined ? undefined : zones.find((one) => one.name === zone || (zone !== "paper" && one.name === "left"));
  const P = own?.params ?? params;
  const values = zoneValues(P, null);
  if (values.size === 0) return hex;
  return values.get(hex.slice(1)) ?? themedColor(P, hex);
}
