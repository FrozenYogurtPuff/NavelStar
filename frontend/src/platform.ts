/**
 * 这台机器是不是苹果那一家（Mac / iPad / iPhone）：快捷键印 ⌘ 还是 Ctrl、认 ⌘ 还是 Ctrl，都问这一句。
 *
 * 依次看三处，先有先用：
 *
 * 1. `navigator.userAgentData.platform`——Chromium 系（Chrome / Edge）的新接口，给的是「macOS」「Windows」「Linux」；
 * 2. `navigator.platform`——老接口（标了过时，但各家都还给），「MacIntel」「Win32」「Linux x86_64」；
 * 3. `navigator.userAgent`——前两样都是空串时的兜底（Safari 在「Macintosh」里）。
 *
 * **只认苹果、别的一律当 Ctrl 那一边**：Windows、Linux、ChromeOS 上这一类快捷键都是 Ctrl，说错的代价是作者按不出来，
 * 而苹果那一边写错了，Ctrl+K 会被抢走——Mac 上它是正文里「删到行尾」的编辑键。
 */
export function isApplePlatform(nav: Navigator | undefined = typeof navigator === "undefined" ? undefined : navigator): boolean {
  if (nav === undefined) return false;
  const hinted = (nav as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  const said = hinted || nav.platform || nav.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(said);
}

/**
 * 按下去的是不是「⌘K / Ctrl+K」：苹果那一边只认 ⌘（不认 Ctrl，理由见上），别的只认 Ctrl。
 * 多按了 ⇧ / ⌥ 的不算——那是别的键；输入法正在拼字时也不算，那一下是输入法的。
 */
export function isAccelKey(event: KeyboardEvent, key: string, apple = isApplePlatform()): boolean {
  if (event.isComposing || event.shiftKey || event.altKey) return false;
  if (event.key.toLowerCase() !== key) return false;
  return apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** 按钮上印的那几个字：苹果「⌘ K」，别的「Ctrl+K」。 */
export function accelLabel(key: string, apple = isApplePlatform()): string {
  return apple ? `⌘ ${key.toUpperCase()}` : `Ctrl+${key.toUpperCase()}`;
}
