import { recordRealSettings } from "./lib/tripwire";
import { resolvePython } from "./lib/python";

/**
 * 跑任何一条用例之前做两件事，都是「先失败在这里，别失败在半路」。
 *
 * 1. 解释器自检。不通就在这里抛，错误里点名 `NAVELSTAR_PYTHON`——比在第三条用例
 *    里以「连不上 127.0.0.1」的样子出现要清楚得多。
 * 2. 把作者真实的全局设置记一份指纹（绊线的前半截）。这一步必须在**任何进程起来
 *    之前**：起完再记，记下的就已经是被改过的那一份了。
 */
export default async function globalSetup(): Promise<void> {
  resolvePython();
  const taken = recordRealSettings();
  // 只说在不在，不说内容——那份文件里有作者真实的 API key（PRD 5.2）。
  console.log(
    `[安全线] 作者真实的全局设置：${taken.path}（${taken.present ? "存在，已记指纹" : "不存在，已记下「本来就没有」"}）`,
  );
}
