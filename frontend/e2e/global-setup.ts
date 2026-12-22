import type { FullConfig } from "@playwright/test";
import { recordRealSettings } from "./lib/tripwire";
import { resolvePython } from "./lib/python";
import { buildWebForRun, WEB_DEV } from "./lib/web";

/**
 * 跑任何一条用例之前做两件事，都是「先失败在这里，别失败在半路」。
 *
 * 1. 解释器自检。不通就在这里抛，错误里点名 `NAVELSTAR_PYTHON`——比在第三条用例
 *    里以「连不上 127.0.0.1」的样子出现要清楚得多。
 * 2. 把作者真实的全局设置记一份指纹（绊线的前半截）。这一步必须在**任何进程起来
 *    之前**：起完再记，记下的就已经是被改过的那一份了。
 * 3. 从当前源码打包页面（`lib/web.ts`，单子 GATEFAST）。打不出来就在这里抛，整套一条都不跑。`NAVELSTAR_E2E_DEV=1` 时不打，世界起开发服务器。
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  resolvePython();
  const taken = recordRealSettings();
  // 只说在不在，不说内容——那份文件里有作者真实的 API key（PRD 5.2）。
  console.log(
    `[安全线] 作者真实的全局设置：${taken.path}（${taken.present ? "存在，已记指纹" : "不存在，已记下「本来就没有」"}）`,
  );
  if (WEB_DEV) {
    console.log("[页面] NAVELSTAR_E2E_DEV=1：不打包，每个世界起 vite 开发服务器");
    return;
  }
  // 打进 playwright 的输出目录：它在 globalSetup 之前整个清空，里面只可能是这一次打的（`lib/web.ts` 文件头）。
  const outputDir = config.projects[0]?.outputDir;
  if (outputDir === undefined) throw new Error("配置里没有 project，不知道输出目录在哪");
  await buildWebForRun(outputDir);
}
