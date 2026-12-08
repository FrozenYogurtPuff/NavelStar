// 按 caniuse-lite 的全球用量算一个特性「多少用户的浏览器完整支持 / 部分支持」。
const lite = require('caniuse-lite');
const bcd = require('@mdn/browser-compat-data');
const agents = lite.agents;
let TOTAL = 0;
for (const a of Object.keys(agents)) for (const v of Object.values(agents[a].usage_global)) TOTAL += v || 0;
function caniuse(id) {
  const packed = lite.features[id];
  if (!packed) return null;
  const f = lite.feature(packed);
  let y = 0, a = 0;
  for (const ag of Object.keys(f.stats)) for (const [ver, flag] of Object.entries(f.stats[ag])) {
    const u = (agents[ag] && agents[ag].usage_global[ver]) || 0;
    if (/\by\b/.test(flag) && !/\bx\b/.test(flag)) y += u; else if (/\by\b/.test(flag) || /\ba\b/.test(flag)) a += u;
  }
  return { id, title: f.title, full: +y.toFixed(2), partialOrPrefixed: +a.toFixed(2) };
}
// MDN 兼容数据 → caniuse 用量（UC / QQ / 百度 / KaiOS / Opera Mini 没有对应，一律当不支持，偏保守）
const MAP = { chrome: 'chrome', chrome_android: 'and_chr', edge: 'edge', firefox: 'firefox', firefox_android: 'and_ff', safari: 'safari', safari_ios: 'ios_saf', opera: 'opera', opera_android: 'op_mob', samsunginternet_android: 'samsung', webview_android: 'android', ie: 'ie' };
const num = (s) => parseFloat(String(s).replace('≤', '').split('-')[0]);
function firstPlain(entry) {
  const list = Array.isArray(entry) ? entry : [entry];
  return list.find((e) => e && !e.flags && !e.prefix && !e.alternative_name && !e.partial_implementation) || null;
}
function bcdNode(path) { return path.split('.').reduce((o, k) => (o ? o[k] : undefined), bcd); }
function mdn(path) {
  const node = bcdNode(path);
  if (!node || !node.__compat) return null;
  let y = 0;
  const added = {};
  for (const [b, ag] of Object.entries(MAP)) {
    const e = firstPlain(node.__compat.support[b]);
    const va = e && e.version_added;
    added[b] = va ?? null;
    if (!va || va === 'preview' || e.version_removed) continue;
    const min = va === true ? 0 : num(va);
    for (const [ver, u] of Object.entries(agents[ag].usage_global)) if (num(ver) >= min) y += u || 0;
  }
  return { path, full: +y.toFixed(2), added: { chrome: added.chrome, firefox: added.firefox, safari: added.safari, safari_ios: added.safari_ios } };
}
module.exports = { caniuse, mdn, TOTAL: +TOTAL.toFixed(2), lite, bcd };
