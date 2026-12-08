# 浏览器支持核查（CONTROL 10-20）

作者 10-20 定的标准：用到的 CSS / JS 特性，caniuse 全球「完整支持」≥ 95%；不到的要有特性检测 + 兜底（或 polyfill）。

重跑：
    cd 这个目录 && npm install --no-audit --no-fund caniuse-lite@latest browserslist@latest doiuse@latest @mdn/browser-compat-data@latest postcss@latest
    node audit-css.mjs <包>/app/web/assets/index-*.css      # doiuse 认得的 CSS 特性 → caniuse 覆盖率
    node markers.cjs   <同上 css>                            # doiuse 认不出的新写法（@property、color-mix、field-sizing、each-line……）
    node scan-api2.cjs <包>/app/web/assets/index-*.js 2>/dev/null   # 打包后 JS（含依赖）里 < 95% 的 API 名字命中；同名有 ≥95% 的接口就不算；命中要人工看上下文

cov.cjs 的 mdn() 把 UC / QQ / Opera Mini 等没有 MDN 数据的一律当不支持，比 caniuse 页面上的数低 0.5–1 个点（偏保守）。
10-20 那一次的结果是 *.txt（local-29 的包，b71639f）。ff109-probes/ 是在真 Firefox 109 / 158 里点的探针（selenium + geckodriver，见 memory old-browser-check-with-real-firefox）。
