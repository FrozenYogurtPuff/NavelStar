const fs = require('fs');
const { caniuse, mdn } = require('./cov.cjs');
const css = fs.readFileSync(process.argv[2], 'utf8');
const M = [
  ['@property', /@property\s/g, ['caniuse', 'mdn-css_at-rules_property'], ['mdn', 'css.at-rules.property']],
  ['color-mix()', /color-mix\(/g, ['caniuse', 'mdn-css_types_color_color-mix'], ['mdn', 'css.types.color.color-mix']],
  ['oklch()/oklab()', /okl(ch|ab)\(/g, ['caniuse', 'css-lch-lab']],
  ['media range (width>=)', /@media[^{]*\((width|height)\s*[<>]=?/g, ['caniuse', 'css-media-range-syntax']],
  ['CSS nesting &', /\{[^{}]*&[^{}]*\{/g, ['caniuse', 'css-nesting']],
  ['translate/scale/rotate prop', /[;{](translate|scale|rotate):/g, ['mdn', 'css.properties.translate']],
  ['text-wrap balance/pretty', /text-wrap(-style)?:\s*(balance|pretty)/g, ['caniuse', 'css-text-wrap-balance']],
  ['@starting-style', /@starting-style/g, ['mdn', 'css.at-rules.starting-style']],
  ['field-sizing', /field-sizing/g, ['mdn', 'css.properties.field-sizing']],
  ['dvh/svh/lvh', /\d(dvh|svh|lvh|dvw|svw)\b/g, ['caniuse', 'viewport-unit-variants']],
  ['lh unit', /\d+(\.\d+)?lh\b/g, ['mdn', 'css.types.length.lh']],
  ['light-dark()', /light-dark\(/g, ['mdn', 'css.types.color.light-dark']],
  ['@supports selector()', /@supports\s+selector/g, ['mdn', 'css.at-rules.supports.selector']],
  ['scrollbar-gutter', /scrollbar-gutter/g, ['mdn', 'css.properties.scrollbar-gutter']],
  ['overflow: clip', /overflow(-[xy])?:\s*clip/g, ['mdn', 'css.properties.overflow.clip']],
  ['content-visibility', /content-visibility/g, ['mdn', 'css.properties.content-visibility']],
  [':where()', /:where\(/g, ['mdn', 'css.selectors.where']],
  ['inset shorthand', /[;{]inset:/g, ['mdn', 'css.properties.inset']],
  ['aspect-ratio', /aspect-ratio/g, ['mdn', 'css.properties.aspect-ratio']],
  ['flex gap', /[;{]gap:/g, ['caniuse', 'flexbox-gap']],
  ['rgb() space/slash syntax', /rgb\(\d+\s+\d+\s+\d+\s*\//g, ['mdn', 'css.types.color.rgb.space_separated_parameters']],
  ['color-scheme', /color-scheme/g, ['mdn', 'css.properties.color-scheme']],
  ['accent-color', /accent-color/g, ['mdn', 'css.properties.accent-color']],
  ['::backdrop', /::backdrop/g, ['mdn', 'css.selectors.backdrop']],
  ['@container', /@container/g, ['caniuse', 'css-container-queries']],
  [':has()', /:has\(/g, ['caniuse', 'css-has']],
  ['text-indent each-line', /each-line/g, ['mdn', 'css.properties.text-indent.each-line']],
  ['hyphens', /hyphens:/g, ['mdn', 'css.properties.hyphens']],
  ['-webkit-line-clamp', /-webkit-line-clamp/g, ['mdn', 'css.properties.-webkit-line-clamp']],
  ['mask-image unprefixed', /[;{]mask-image/g, ['mdn', 'css.properties.mask-image']],
  ['-webkit-mask-image', /-webkit-mask-image/g, ['mdn', 'css.properties.mask-image']],
  ['clip-path inset()', /clip-path:\s*inset/g, ['mdn', 'css.properties.clip-path.basic_shape']],
  ['width fit-content', /:\s*fit-content/g, ['mdn', 'css.properties.width.fit-content']],
  ['font-family ui-*', /ui-(serif|sans-serif|monospace)/g, ['mdn', 'css.properties.font-family.ui-serif']],
  ['attr() in content', /content:\s*attr\(/g, ['mdn', 'css.types.attr']],
  ['round()/mod()/rem()', /\b(round|mod|rem)\(/g, ['mdn', 'css.types.round']],
  ['@scope', /@scope/g, ['mdn', 'css.at-rules.scope']],
  ['anchor positioning', /anchor-name|position-anchor/g, ['mdn', 'css.properties.anchor-name']],
  ['view-transition', /view-transition/g, ['mdn', 'css.properties.view-transition-name']],
  ['backdrop-filter unprefixed', /[;{]backdrop-filter/g, ['mdn', 'css.properties.backdrop-filter']],
  ['-webkit-backdrop-filter', /-webkit-backdrop-filter/g, ['mdn', 'css.properties.backdrop-filter']],
  ['text-decoration shorthand w/ style', /text-decoration:\s*\S+\s+(wavy|dotted|dashed|double)/g, ['caniuse', 'mdn-text-decoration-shorthand']],
  ['mix-blend-mode', /mix-blend-mode/g, ['caniuse', 'css-mixblendmode']],
  ['columns', /[;{](columns|column-count|break-inside|column-gap)/g, ['caniuse', 'multicolumn']],
  ['resize', /[;{]resize:/g, ['caniuse', 'css-resize']],
];
for (const [name, re, ...refs] of M) {
  const n = (css.match(re) || []).length;
  if (!n) continue;
  const c = refs.map(([k, id]) => (k === 'caniuse' ? caniuse(id) : mdn(id))).filter(Boolean)[0];
  console.log(`${String(c ? c.full : '?').padStart(6)}%  ${name.padEnd(34)} x${n}  ${c && c.added ? JSON.stringify(c.added) : ''}`);
}
