import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fingerprint, realUserSettingsPath, type Fingerprint } from "./guards";

/**
 * 绊线的两头（`globalSetup` 记、`globalTeardown` 对）要跨进程说上话，所以指纹落在
 * 一个文件里。
 *
 * **不放 `test-results/`**：playwright 会在跑之前清那个目录，而记指纹这件事必须发生
 * 在更早的时候——放进去等于记完就被扫掉，绊线于是永远「没记录可对」，安安静静地不
 * 报警。这正是守卫存在但守不住的样子。
 */
const STASH = path.join(os.tmpdir(), "navelstar-e2e-real-settings-fingerprint.json");

export function recordRealSettings(): Fingerprint {
  const taken = fingerprint(realUserSettingsPath());
  fs.writeFileSync(STASH, JSON.stringify(taken), "utf8");
  return taken;
}

/**
 * 取回起跑前记下的那一份。
 *
 * 取不到就抛。「没记录可对」不是「没事」——它是「这条绊线这一次根本没在岗」，而这
 * 条绊线守的是作者真实的 API key。
 */
export function recallRealSettings(): Fingerprint {
  let raw: string;
  try {
    raw = fs.readFileSync(STASH, "utf8");
  } catch {
    throw new Error(
      [
        "对不了安全线：起跑前记下的那份指纹不见了。",
        `它本该在：${STASH}`,
        "这不等于没事——它等于这一次没人看着作者真实的全局设置。",
      ].join("\n"),
    );
  }
  return JSON.parse(raw) as Fingerprint;
}
