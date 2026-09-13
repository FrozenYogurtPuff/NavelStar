import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * 三个固定路径，只在这里算一次。
 *
 * 用 `import.meta.url` 往上数，不用 `process.cwd()`：这套东西会被
 * `npm run e2e`（cwd 是 `frontend/`）、编辑器的 playwright 插件（cwd 常常是仓库根）
 * 和证伪时的游离工作树各跑一次，cwd 三种都不一样，而这三个路径一种都不该跟着变。
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** `frontend/e2e/` */
export const E2E_DIR = path.resolve(here, "..");

/** `frontend/` —— vite 的 root，也是 `node_modules/.bin` 所在。 */
export const FRONTEND_DIR = path.resolve(E2E_DIR, "..");

/** 仓库根 —— `python3 -m backend` 必须从这里跑，否则 `backend` 包不在 sys.path 上。 */
export const REPO_ROOT = path.resolve(FRONTEND_DIR, "..");
