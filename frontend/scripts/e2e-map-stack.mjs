#!/usr/bin/env node
/**
 * 把浏览器测试报错里的打包位置换回源码位置（单子 GATEFAST：e2e 跑的是打包好的页面，红了要还能读）。
 *
 *   node scripts/e2e-map-stack.mjs [打包产物目录] < 报错.txt
 *   pbpaste | node scripts/e2e-map-stack.mjs
 *
 * 读进来的字里每一处 `…/assets/<文件>.js:行:列`（页面报错的调用栈、trace 控制台那一栏、`pageerror`），在后面补上
 * `→ src/….tsx:行:列（函数名）`，别的字原样打出来。产物目录缺省找 `test-results/.web-*\/default`（最新的那一份；跑完没清掉的就是这一次的），
 * 打包时带的 source map 就在旁边（`lib/web.ts` 打的时候给了 `--sourcemap`）。
 *
 * 用 Node 自带的 `module.SourceMap`，不装别的。查问题更省事的路：`NAVELSTAR_E2E_DEV=1` 切回开发服务器重跑那一条（`e2e/README.md`）。
 */
import fs from "node:fs";
import { SourceMap } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function latestBuild() {
  const results = path.join(FRONTEND, "test-results");
  const runs = fs.existsSync(results)
    ? fs
        .readdirSync(results)
        .filter((name) => name.startsWith(".web-"))
        .map((name) => path.join(results, name, "default"))
        .filter((dir) => fs.existsSync(path.join(dir, "index.html")))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    : [];
  if (runs.length === 0) {
    console.error("找不到打包产物：test-results/.web-*/default 没有。把产物目录写在第一个参数上。");
    process.exit(2);
  }
  return runs[0];
}

const root = process.argv[2] ? path.resolve(process.argv[2]) : latestBuild();
const maps = new Map();
function mapOf(file) {
  if (!maps.has(file)) {
    const at = path.join(root, "assets", `${file}.map`);
    maps.set(file, fs.existsSync(at) ? new SourceMap(JSON.parse(fs.readFileSync(at, "utf8"))) : null);
  }
  return maps.get(file);
}

const input = fs.readFileSync(0, "utf8");
const output = input.replace(/\/assets\/([\w.-]+\.js):(\d+):(\d+)/g, (whole, file, line, column) => {
  const map = mapOf(file);
  // SourceMap 的行列从 0 数；栈里的从 1 数。
  const entry = map?.findEntry(Number(line) - 1, Number(column) - 1);
  if (entry === undefined || entry === null || !("originalSource" in entry) || entry.originalSource === undefined) return whole;
  const source = path.relative(FRONTEND, path.resolve(root, "assets", entry.originalSource));
  const name = entry.name ? `（${entry.name}）` : "";
  return `${whole} → ${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}${name}`;
});
process.stdout.write(output);
