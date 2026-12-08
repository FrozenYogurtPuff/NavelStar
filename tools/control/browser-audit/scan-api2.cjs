const fs = require('fs');
const { mdn, bcd } = require('./cov.cjs');
const js = fs.readFileSync(process.argv[2], 'utf8');
// 每个成员名在所有接口 / 内建对象上的最高覆盖率：只要有一处 ≥ 95% 的同名成员，名字命中就说明不了什么。
const best = new Map(); const low = new Map();
function visit(prefix, node, depth) {
  for (const [k, child] of Object.entries(node)) {
    if (k === '__compat' || !child || typeof child !== 'object') continue;
    const path = `${prefix}.${k}`;
    if (child.__compat && !/_/.test(k)) {
      const c = mdn(path); const v = c ? c.full : 0;
      const key = depth === 1 ? `G:${k}` : `M:${k}`;
      best.set(key, Math.max(best.get(key) ?? 0, v));
      if (v < 95 && v > 0 && !child.__compat.status?.deprecated) (low.get(key) || low.set(key, []).get(key)).push({ path, v, added: c.added });
    }
    if (depth < 2) visit(path, child, depth + 1);
  }
}
visit('javascript.builtins', bcd.javascript.builtins, 1);
visit('api', bcd.api, 1);
// DOM 元素上的 HTML 属性 / CSS 属性也按名字算一遍「有没有普遍支持的同名」：style.xxx、元素属性
for (const [k, child] of Object.entries(bcd.css.properties)) { const c = mdn(`css.properties.${k}`); const cam = k.replace(/-([a-z])/g, (_, x) => x.toUpperCase()); if (c) best.set(`M:${cam}`, Math.max(best.get(`M:${cam}`) ?? 0, c.full)); }
const rows = [];
for (const [key, list] of low) {
  if ((best.get(key) ?? 0) >= 95) continue;
  const name = key.slice(2); if (name.length < 4) continue;
  const re = key[0] === 'G' ? new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`, 'g') : new RegExp(`\\.${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
  const n = (js.match(re) || []).length;
  if (n) rows.push({ name: key, n, best: best.get(key), paths: list.map((x) => `${x.path}(${x.v})`).slice(0, 3).join(' '), added: list[0].added });
}
rows.sort((a, b) => a.best - b.best);
for (const r of rows) console.log(`${String(r.best).padStart(6)}%  x${String(r.n).padEnd(4)} ${r.name.padEnd(34)} ${r.paths.slice(0, 120)}  ${JSON.stringify(r.added)}`);
console.error('rows', rows.length);
