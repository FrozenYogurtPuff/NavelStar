#!/usr/bin/env node
/**
 * e2e 里不许同步起子进程：`execFileSync` / `execSync` / `spawnSync` 一处都不许出现在用例里（`e2e/**\/*.spec.ts`）。
 *
 * 为什么要这一道：同步跑 python（造包、造提议）会把 playwright worker 的事件循环整段堵住——闲着 1–2 秒，并行跑满时 5–10 秒。worker 手里
 * 攥着 keep-alive 的连接（起世界时探服务那一下、用例自己发过的 `fetch`），堵着的这几秒里对面空闲 5 秒就把连接关了，这一头却不知道；堵完紧接着
 * 一句请求拿到的正是那条死连接，`TypeError: fetch failed`、`read ECONNRESET`，只在满负载时红（`e2e/README.md`「worker 不许堵事件循环」）。
 * 10-06 拆过 `lib/world.ts` 里那几个帮手，CONTROL 10-07 定过「python 帮手要 await」；10-27 fe 模式下拉那一轮门槛又红在一份用例里自己写的同步
 * 调用上（`paragraph-chain.spec.ts`，单子 order-be-e2e-async-python）——规矩写在文档里拦不住，所以这里查。用 `execFile` + `promisify` / `spawn`
 * 再 `await`。
 *
 * 认的是代码里的标识符（编译器自己的语法树），不是文本：注释、删线里提到这几个名字不算。
 *
 * `lib/` 里留着的那几处在 `ALLOWED` 里点名到函数、写明为什么不会堵到别人：都跑在任何连接打开之前。别的地方（包括这几个文件里别的函数）一律不许。
 *
 * 跑在 `npm run e2e`（`tsc -p e2e/tsconfig.json`、漂着的 Promise 那一道之后）和 `npm run verify` 里。找到一处就失败，列出文件:行。
 */
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const BANNED = new Set(["execFileSync", "execSync", "spawnSync"]);

/** 文件 → 允许的函数 → 为什么不会堵到别人。 */
const ALLOWED = {
  "e2e/lib/python.ts": {
    resolvePython:
      "解释器自检（import fastapi, uvicorn），一个进程只跑一次、结果记一份：globalSetup 里（runner 进程，还没有任何用例和连接），和每个 worker 头一次起世界的时候——那时这个 worker 还没发过一个请求，手里没有闲着的连接可以被堵死。",
  },
  "e2e/lib/guards.ts": {
    realUserSettingsPath:
      "问 user_settings_path()（安全线记指纹）：只在 globalSetup 里跑一次，runner 进程里、任何服务和用例起来之前，没有连接。",
  },
};

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(FRONTEND, "e2e/tsconfig.json");
const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
  },
});

/** 这个节点在哪个具名函数里（最近的那一层）；顶层（import 那几行）是 `null`。 */
function enclosingFunction(node) {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name !== undefined) return at.name.getText();
    if ((ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && ts.isVariableDeclaration(at.parent)) return at.parent.name.getText();
  }
  return null;
}

const found = [];
for (const fileName of parsed.fileNames) {
  const file = ts.createSourceFile(fileName, ts.sys.readFile(fileName) ?? "", ts.ScriptTarget.Latest, true);
  const name = relative(FRONTEND, fileName);
  const allowed = name.endsWith(".spec.ts") ? undefined : ALLOWED[name];
  const visit = (node) => {
    if (ts.isIdentifier(node) && BANNED.has(node.text)) {
      const inside = enclosingFunction(node);
      // 白名单里的文件：import 那一行（顶层）和点名的函数里可以；别处不行。
      const ok = allowed !== undefined && (inside === null ? ts.findAncestor(node, ts.isImportDeclaration) !== undefined : inside in allowed);
      if (!ok) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${name}:${line + 1}  ${node.text}${inside === null ? "" : `（在 ${inside} 里）`}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}

if (found.length > 0) {
  console.error(`e2e 里有 ${found.length} 处同步起子进程（会堵住 worker 的事件循环，满负载时下一句请求撞上死连接，见 e2e/README.md「worker 不许堵事件循环」）：`);
  for (const one of found) console.error(`  ${one}`);
  console.error("改成 execFile + promisify（或 spawn）再 await。lib/ 里确实要同步的，在 scripts/e2e-no-sync-exec.mjs 的 ALLOWED 里点名到函数、写明为什么不会堵到别人。");
  process.exit(1);
}
console.log(`e2e：${parsed.fileNames.length} 个文件，没有同步起子进程的（lib/ 里留着的 ${Object.keys(ALLOWED).length} 处见 ALLOWED）。`);
