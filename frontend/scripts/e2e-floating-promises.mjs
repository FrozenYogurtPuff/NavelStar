#!/usr/bin/env node
/**
 * e2e 里不许有「漂着的 Promise」：返回 Promise 的调用单独成句，前面没有 `await` / `void`、也没有被 `return` 出去。
 *
 * 为什么要这一道：`e2e/lib/world.ts` 里造包、造提议、造历史的那几个帮手（`proposeToolRounds` 之类）10-06 起是异步的——同步跑
 * python 会把 playwright worker 的事件循环堵上好几秒，worker 手里的 keep-alive 连接在这几秒里被对面关掉、这一头却不知道，
 * 下一句请求撞上 `read ECONNRESET`（`e2e/README.md`「worker 不许堵事件循环」）。改成异步之后，漏写一个 `await` 的坏法换成了
 * 另一种偶发红：用例在包还没造好的时候就往下走了。`tsc` 只管「`await` 写在非 async 函数里」，管不到「该 `await` 没写」，
 * 所以这里用编译器自己的类型信息找一遍。
 *
 * 跑在 `npm run e2e` 里、`tsc -p e2e/tsconfig.json` 之后。找到一处就失败，列出文件:行。
 */
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(FRONTEND, "e2e/tsconfig.json");
const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
  },
});
const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();

const floating = [];
for (const file of program.getSourceFiles()) {
  if (file.isDeclarationFile || !parsed.fileNames.includes(file.fileName)) continue;
  const visit = (node) => {
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const type = checker.typeToString(checker.getTypeAtLocation(node.expression));
      if (type.startsWith("Promise<")) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        floating.push(`${relative(FRONTEND, file.fileName)}:${line + 1}  ${node.expression.getText().split("\n")[0]}  → ${type}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}

if (floating.length > 0) {
  console.error(`e2e 里有 ${floating.length} 处返回 Promise 的调用没有 await（用例会在它做完之前往下走）：`);
  for (const one of floating) console.error(`  ${one}`);
  process.exit(1);
}
console.log(`e2e：${parsed.fileNames.length} 个文件，没有漂着的 Promise。`);
