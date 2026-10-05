import fs from "node:fs";
import path from "node:path";

import type { World } from "./world";

const RETRY_MS = 50;
const GIVE_UP_MS = 2_000;

/**
 * 这一套世界的全局设置文件（`world.configHome/settings.json`，不是作者那份）读成对象；文件还没有时回 `null`。
 *
 * **读到写了一半的那一份就隔一会儿再读。** 后端写这个文件是先截断再写（`backend/settings.py` 的 `_write`：`O_TRUNC` 之后
 * `os.write`，不是写临时文件再换名），测试在界面上点了一下、正好在后端写的那一瞬去读，读到的是空的或半截的 JSON，
 * `JSON.parse` 抛「Unexpected end of JSON input」。e2e 并行跑起来、机器一忙就撞上过（2026-10-05 量 8 个 worker 那一轮，
 * `model-select-restart.spec.ts` 在 `expect.poll` 里读——poll 碰到抛错不再试，当场红）。
 *
 * 这不是那几条测试要问的事，所以**只在 `SyntaxError` 时**隔 50ms 再读，2 秒内一直解析不了照样抛：文件真坏了还是红。读不到
 * 文件（别的 IO 错）不重试，原样抛。
 *
 * 同步的：调它的那几处有的在 `expect.poll` 的回调里、有的在同步的小帮手里，改成 async 就得一路改上去。等那 50ms 用
 * `Atomics.wait`（测试进程里堵一下不碍事）。
 */
export function readSettingsFile(world: Pick<World, "configHome">): Record<string, unknown> | null {
  const file = path.join(world.configHome, "settings.json");
  const deadline = Date.now() + GIVE_UP_MS;
  for (;;) {
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, "utf8");
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch (error) {
      if (!(error instanceof SyntaxError) || Date.now() >= deadline) throw error;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
  }
}
