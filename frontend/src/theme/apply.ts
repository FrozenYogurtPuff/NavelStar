import { getAppearance, setAppearance, subscribeAppearance } from "../appearance";
import { clampBgOpacity } from "./choice";
import { setInkMapper } from "../statusWords";
import { customFrom, DEFAULT_BG_OPACITY, isDarkChoice, themeCss, themeValue, type ThemeChoice } from "./engine";
import { loadBackgroundImage, prepareBackgroundImage, removeBackgroundImage, saveBackgroundImage, type PreparedImage } from "./themeImage";

/**
 * 把外观设置里的主题挂到页面上：`<head>` 末尾一个 `<style data-theme-vars>`，内容是 `engine.ts` 的 `themeCss`。切主题、改自定义那几项时当场重写这一段
 * （单子第 5 节：切主题不用刷新、改动立刻生效）；开页时在挂 React 之前先挂一次（`main.tsx`），不先闪一下默认的颜色。
 *
 * `<html>` 上记两样给测试和样式看：`data-theme`（哪一套 / custom）、`data-theme-dark`（深色时有）。
 */
let styleEl: HTMLStyleElement | null = null;
let lastCss: string | null = null;
let started = false;

/** 背景图：读出来的原图（`undefined` = 还没读过）、按哪个透明度淡好的那一张。 */
let original: Blob | null | undefined;
let prepared: { opacity: number; image: PreparedImage } | null = null;
let preparing = 0;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
const imageListeners = new Set<() => void>();

function wantsImage(choice: ThemeChoice): number | null {
  return choice.id === "custom" && choice.custom.bg !== null ? choice.custom.bg.opacity : null;
}

function write(): void {
  const choice = getAppearance().theme;
  const opacity = wantsImage(choice);
  const image = opacity !== null && prepared !== null ? prepared.image : null;
  const css = themeCss(choice, image === null ? null : { opacity: prepared?.opacity ?? opacity ?? 0, darkest: image.darkest, lightest: image.lightest }, image?.url ?? null);
  const root = document.documentElement;
  root.setAttribute("data-theme", choice.id);
  if (isDarkChoice(choice)) root.setAttribute("data-theme-dark", "");
  else root.removeAttribute("data-theme-dark");
  if (css === lastCss) return;
  lastCss = css;
  if (styleEl === null || !styleEl.isConnected) {
    styleEl = document.createElement("style");
    styleEl.setAttribute("data-theme-vars", "");
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = css;
}

function dropImage(): void {
  if (prepared !== null) URL.revokeObjectURL(prepared.image.url);
  prepared = null;
  imageListeners.forEach((listener) => listener());
}

/** 背景图要按 `opacity` 淡一张（拖滑杆时只做最后那一下：等 120ms 没再变才做）。 */
function ensureImage(opacity: number): void {
  if (prepared !== null && prepared.opacity === opacity) return;
  if (pendingTimer !== null) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const token = ++preparing;
    void (async () => {
      if (original === undefined) original = await loadBackgroundImage();
      if (token !== preparing) return;
      if (original === null) {
        dropImage();
        write();
        return;
      }
      const image = await prepareBackgroundImage(original, opacity);
      if (token !== preparing) {
        if (image !== null) URL.revokeObjectURL(image.url);
        return;
      }
      if (prepared !== null) URL.revokeObjectURL(prepared.image.url);
      prepared = image === null ? null : { opacity, image };
      write();
      imageListeners.forEach((listener) => listener());
    })();
  }, prepared === null ? 0 : 120);
}

function apply(): void {
  const opacity = wantsImage(getAppearance().theme);
  if (opacity === null) {
    if (prepared !== null) dropImage();
  } else ensureImage(opacity);
  write();
}

/** 开页时挂一次、之后跟着外观设置变（`main.tsx`，挂 React 之前）。 */
export function startTheme(): void {
  if (started) return;
  started = true;
  // 状态墨点色那一族在 JS 里按主题换色（`statusWords.ts` 的 `themedInk`）。
  setInkMapper((key) => themeValue(getAppearance().theme, key, undefined, false));
  apply();
  subscribeAppearance(apply);
}

/** 只给测试：忘掉挂过的那一段（下一条用例重新挂）。 */
export function resetThemeForTests(): void {
  styleEl?.remove();
  styleEl = null;
  lastCss = null;
  original = undefined;
  prepared = null;
  started = false;
}

/** 换一张背景图：存进 IndexedDB，主题记成「自定义」、带上透明度（原来有就照旧，没有就是缺省 15%）。 */
export async function setBackgroundImage(file: Blob): Promise<void> {
  await saveBackgroundImage(file);
  original = file;
  if (prepared !== null) URL.revokeObjectURL(prepared.image.url);
  prepared = null;
  const base = customFrom(getAppearance().theme);
  setAppearance({ theme: { id: "custom", custom: { ...base, bg: { opacity: base.bg?.opacity ?? DEFAULT_BG_OPACITY } } } });
  apply();
}

/** 移除背景图。 */
export async function clearBackgroundImage(): Promise<void> {
  const theme = getAppearance().theme;
  setAppearance({ theme: { ...theme, custom: { ...theme.custom, bg: null } } });
  original = null;
  dropImage();
  write();
  await removeBackgroundImage();
}

export function setBackgroundOpacity(opacity: number): void {
  const theme = getAppearance().theme;
  if (theme.custom.bg === null) return;
  setAppearance({ theme: { ...theme, custom: { ...theme.custom, bg: { opacity: clampBgOpacity(opacity) } } } });
}

/** 外观页那张小缩略图：淡好的那一张（没有就是 `null`）。 */
export function preparedBackgroundUrl(): string | null {
  return prepared?.image.url ?? null;
}

export function subscribeBackgroundImage(listener: () => void): () => void {
  imageListeners.add(listener);
  return () => imageListeners.delete(listener);
}
