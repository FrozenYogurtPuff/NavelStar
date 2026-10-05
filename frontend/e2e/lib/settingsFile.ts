import fs from "node:fs";
import path from "node:path";

import type { World } from "./world";

/**
 * 这一套世界的全局设置文件（`world.configHome/settings.json`，不是作者那份）读成对象；文件还没有时回 `null`。
 *
 * 直读，读到什么就是什么：解析不了照样抛，测试当场红。
 *
 * ~~**读到写了一半的那一份就隔一会儿再读**（只在 `SyntaxError` 时隔 50ms 再读，2 秒内一直解析不了才抛）。~~ —— 那一层是在
 * 下游擦：后端原来写这个文件是先截断再写（`O_TRUNC` 之后 `os.write`），e2e 并行跑、机器一忙，测试在后端写的那一瞬去读，
 * 读到空的或半截的 JSON（10-05 量 8 个 worker 那一轮，`model-select-restart.spec.ts` 红在「Unexpected end of JSON input」）。
 * 同一个毛病在产品里也会出，所以修在源头：后端改成写临时文件再 `os.replace` 换上去（`backend/settings.py` 的
 * `write_file_atomically`），旁人读到的不是旧的一整份就是新的一整份。源头修好之后再读到半截，就是后端又坏了——这一层要是
 * 还在，会把它洗成绿。
 */
export function readSettingsFile(world: Pick<World, "configHome">): Record<string, unknown> | null {
  const file = path.join(world.configHome, "settings.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
}
