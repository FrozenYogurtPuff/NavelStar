import fs from 'node:fs';
import postcss from 'postcss';
import doiuse from 'doiuse';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { caniuse } = require('./cov.cjs');
const css = fs.readFileSync(process.argv[2], 'utf8');
const hits = new Map();
await postcss([doiuse({ browsers: ['ie 11', 'firefox 50', 'chrome 50', 'safari 10'], onFeatureUsage(u) {
  const h = hits.get(u.feature) || { n: 0, sample: u.message };
  h.n++; hits.set(u.feature, h);
} })]).process(css, { from: undefined });
const rows = [...hits].map(([id, h]) => ({ ...caniuse(id), n: h.n, sample: h.sample.replace(/^.*?: /, '').slice(0, 90) }));
rows.sort((a, b) => a.full - b.full);
for (const r of rows) console.log(`${String(r.full).padStart(6)}%  +${String(r.partialOrPrefixed).padStart(5)}  ${r.id.padEnd(32)} x${r.n}  ${r.title}`);
