import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { getConfig } from "@testing-library/react";
import { describe, expect, it } from "vitest";

/**
 * 测试里不许写死一个比全局还短的等待上限（`findBy*` / `waitFor` 的 `{ timeout: N }`，N 小于 `test-setup.ts` 里那个 `asyncUtilTimeout`）。
 *
 * 10-06 门槛并行跑满时反复偶发红的那两条（`change-apply` 章纲 / 卷纲「撤回」、`live-panel-deck`「✎ 多选」）都是这么红的：全局早在
 * 09-17 就按满负载量过、放到了 5000（`d70d07e`），可那两处各自单写了一个 3000 的上限——那个 3000 是 09-08 全局还是 1000 时为了
 * 「多等一会儿」写的（`9e6e6ce`），全局放宽之后它反过来成了「比全局还急」，后来的测试又照着抄，到 10-06 抄了 155 处。10-07 全局
 * 再放到 15000（理由和量出来的数在 `test-setup.ts` 那一句上），单写 5000 的那 8 处（其中 `collab-dock` 的 `PATIENT` 是一个常量、用了 12 次）也就成了同一类，
 * 一起拿掉。
 *
 * 等多久只该有一个旋钮。单处要比它短，就是在断言「这件事必须在 N 毫秒内发生」——那是需求，写进 `NEEDS_TO_BE_FAST`、说清楚是谁要的。
 */

/** 真的是需求、要比全局短的那几处：文件 → 允许的值和理由。 */
const NEEDS_TO_BE_FAST: Record<string, { readonly ms: number; readonly why: string }> = {
  "src/variants/capsule-first-entry.test.tsx": { ms: 500, why: "第一次进入 live mode 后 500ms 内胶囊上三颗按钮都在（这一条问的就是快）" },
};

const SRC = join(import.meta.dirname, ".");

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    return /\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("等待上限只有一个旋钮", () => {
  it("没有哪一处写死的 timeout 比全局 asyncUtilTimeout 还短（需求白名单除外）", () => {
    const budget = getConfig().asyncUtilTimeout;
    expect(budget).toBeGreaterThanOrEqual(15000);
    const tooShort: string[] = [];
    for (const path of testFiles(SRC)) {
      const name = `src/${relative(SRC, path)}`;
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((line, at) => {
        for (const match of line.matchAll(/\btimeout:\s*([\d_]+)/g)) {
          const ms = Number(match[1].replaceAll("_", ""));
          if (ms >= budget) continue;
          if (NEEDS_TO_BE_FAST[name]?.ms === ms) continue;
          tooShort.push(`${name}:${at + 1}  timeout: ${ms}`);
        }
      });
    }
    expect(tooShort, `比全局 ${budget}ms 还短的等待上限`).toEqual([]);
  });

  it("白名单里的每一条都还在（删掉了就把它从白名单里拿掉，免得它悄悄放行别的）", () => {
    for (const [name, { ms }] of Object.entries(NEEDS_TO_BE_FAST)) {
      const text = readFileSync(join(SRC, name.replace(/^src\//, "")), "utf8");
      expect(text, name).toMatch(new RegExp(`\\btimeout:\\s*${ms}\\b`));
    }
  });
});
