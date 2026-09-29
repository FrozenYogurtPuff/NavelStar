import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

import { REPO_ROOT } from "./paths";
import { resolvePython } from "./python";

/**
 * 这一套里唯一一件比所有判据都重要的事：**e2e 绝不许碰作者真实的全局设置。**
 *
 * `backend/settings.py` 的 `user_settings_path()` 在没有 `NAVELSTAR_CONFIG_HOME`
 * 时落在仓库（运行文件夹）的 `data/settings.json`（2026-09-29 之前是 `~/.config/navelstar/`）——**作者真实的 provider 档案和真实的
 * API key 就在那个文件里**。一套会起真后端、界面上又点得到设置面板的 e2e，只要
 * 继承了空环境，就会把作者的真 key 改写掉。
 *
 * 所以这里有三道，各自守不同的东西：
 *
 * 1. `realUserSettingsPath()` + `fingerprint()`：起任何进程之前，先把那份真文件的
 *    指纹记下来（`globalSetup`）；
 * 2. `assertConfigHome()`：后端起来之后，**问它自己**要它将要写的那条路径，断言它
 *    落在本次的临时目录里（`GET /settings/model` 的 `configPath`）；
 * 3. `assertRealSettingsUntouched()`：整套跑完再对一次指纹（`globalTeardown`）。
 *
 * 第 2 道是**正面**证据：它证明「后端确实被指到了临时目录」，而不是「我记得设过」。
 * 第 1、3 道是**绊线**：万一第 2 道自己被绕过去了，它们会在事后把这件事喊出来。
 * 两种都要，因为它们坏的方式不一样——守卫存在不等于守卫守得住。
 */

export type Fingerprint =
  | { readonly present: false; readonly path: string }
  | {
      readonly present: true;
      readonly path: string;
      readonly sha256: string;
      readonly size: number;
    };

/**
 * 那份真文件在哪。
 *
 * **不在这里用 TypeScript 把 `user_settings_path()` 的规则抄一遍。** 抄一遍就有了
 * 两份说法，而这条规则改动的那一天，绊线会安安静静地盯着一个没人写的路径——
 * 那正是「守卫存在但守不住」的标准形状。所以直接问那份源码本身。
 *
 * **这一句只读不写**：`user_settings_path()` 是一个纯函数，拼一条路径出来，不碰
 * 磁盘。而且要故意**不带** `NAVELSTAR_CONFIG_HOME` 地问——我们要问的正是「不设它
 * 会落到哪」。
 */
export function realUserSettingsPath(): string {
  const env = { ...process.env };
  delete env.NAVELSTAR_CONFIG_HOME;
  // 运行文件夹也不能带：要问的是这一份仓库自己的 data/settings.json。
  delete env.NAVELSTAR_HOME;
  const printed = execFileSync(
    resolvePython(),
    ["-c", "from backend.settings import user_settings_path; print(user_settings_path())"],
    { cwd: REPO_ROOT, env, encoding: "utf8" },
  );
  const path = printed.trim();
  if (path === "") throw new Error("问不出 user_settings_path()：后端打印了一个空串");
  return path;
}

export function fingerprint(path: string): Fingerprint {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // 文件不存在是**正常状态**之一（作者还没配过 provider），照样要能对得上：
    // 「本来没有，跑完还是没有」和「本来是这些字节，跑完还是这些字节」是同一件事。
    if (code === "ENOENT") return { present: false, path };
    throw error;
  }
  return {
    present: true,
    path,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
}

/**
 * 跑完再看一眼。
 *
 * **失败信息里一个字节都不许带出来。** 那份文件里有作者真实的 API key（PRD 5.2：
 * key 不进日志、不进错误、不进任何本地缓存）。所以这里只说「变了 / 从无到有 / 从
 * 有到无」，连长度差都不说得更细。
 */
export function assertRealSettingsUntouched(before: Fingerprint): void {
  const after = fingerprint(before.path);
  const head = [
    "**e2e 动到了作者真实的全局设置。**",
    `那份文件是：${before.path}`,
    "它装着作者真实的 provider 档案和真实的 API key。",
    "起后端那一步必须设 NAVELSTAR_CONFIG_HOME 指向本次的临时目录——去看 e2e/lib/world.ts。",
    "（这里不打印文件内容：那正是不能泄出去的东西。）",
  ];
  if (before.present !== after.present) {
    throw new Error([...head, `变化：${before.present ? "本来在，现在没了" : "本来没有，现在被创建了"}`].join("\n"));
  }
  if (before.present && after.present && before.sha256 !== after.sha256) {
    throw new Error([...head, "变化：内容被改写了"].join("\n"));
  }
}

/**
 * 判据 6 的正主：**后端自己说出它要写哪个文件**。
 *
 * `GET /settings/model` 回的 `configPath` 就是那个进程里 `user_settings_path()` 的
 * 结果（`backend/settings.py` 的 `model_view`）。断在它上面，断的是**那个进程拿到
 * 的环境**，不是我这一侧手里的那个对象——后者永远和我刚写下的那一行一致，问它等于
 * 问「我记得设了吗」。
 */
export async function assertConfigHome(backendBase: string, expected: string): Promise<void> {
  const response = await fetch(`${backendBase}/settings/model`);
  if (!response.ok) {
    throw new Error(`安全线查不了：GET ${backendBase}/settings/model 回了 ${response.status}`);
  }
  const body = (await response.json()) as { configPath?: unknown };
  const configPath = body.configPath;
  if (configPath !== expected) {
    // 这里可以放心打印：`configPath` 是一条路径，不是设置内容。而它**恰好**是
    // 泄漏时最该被看见的那一样东西。
    throw new Error(
      [
        "**安全线破了：后端写设置的地方不在本次的临时目录里。**",
        `本次应该是：${expected}`,
        `后端说它会写：${String(configPath)}`,
        "如果上面那一行指向仓库的 data/settings.json，那就是作者真实的 API key 所在。",
        "起后端的那一步漏了 NAVELSTAR_CONFIG_HOME——去看 e2e/lib/world.ts。",
      ].join("\n"),
    );
  }
}
