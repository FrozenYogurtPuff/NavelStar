import { execFileSync } from "node:child_process";

/**
 * 这一套要起的是**真后端**，所以第一件事是确认手上这个解释器真能起它。
 *
 * **不通就抛，不降级、不跳过。** 一套会自己跳过的 e2e 在任何地方都是绿的，而它
 * 一条都没跑过——那种绿比红贵得多，因为它会让人以为这条链有人看着。
 */

/** 已知能起后端的那条路径，写进错误里，好让人一行命令就修好。 */
export const KNOWN_GOOD_PYTHON =
  "/Users/froyo/.local/share/mise/installs/python/3.11.15/bin/python3";

/** 变量名只写一次；判据 5 要在失败信息里看到它。 */
export const PYTHON_ENV_VAR = "NAVELSTAR_PYTHON";

let checked: string | null = null;

/**
 * 解释器自检。缺省 `python3`，`NAVELSTAR_PYTHON` 覆盖。
 *
 * 自检做的是 `import fastapi, uvicorn`——不是「这个文件存在吗」。存在的解释器里
 * 有一大半起不了这个后端，而那种失败会在半分钟后以「连不上 127.0.0.1」的样子
 * 出现，指向完全错误的方向。
 *
 * 结果记一份：同一次跑里每个世界都要问一遍，问的却是同一件事。
 */
export function resolvePython(): string {
  if (checked !== null) return checked;
  const python = process.env[PYTHON_ENV_VAR] ?? "python3";
  try {
    execFileSync(python, ["-c", "import fastapi, uvicorn"], { stdio: "pipe" });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      [
        `起不了后端：解释器 ${JSON.stringify(python)} 跑不了 import fastapi, uvicorn。`,
        "",
        `换一个解释器：设环境变量 ${PYTHON_ENV_VAR}。`,
        `本机已知能用的那条是：${KNOWN_GOOD_PYTHON}`,
        `例如：${PYTHON_ENV_VAR}=${KNOWN_GOOD_PYTHON} npm run e2e`,
        "",
        "这里不降级也不跳过：这一套的全部意义是每一次请求都真的走到 uvicorn。",
        "",
        `原始错误：${detail}`,
      ].join("\n"),
    );
  }
  checked = python;
  return python;
}
