import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// `chronology.ts` 从 `accd3ba` 进仓那天起，第 94 行那个哨兵 key 里躺着一个
// **裸的 0x00 字节**——不是 `\u0000` 这六个可见字符，是真的一个 NUL。
//
// git 判一个文件是不是二进制，看的就是前 8000 字节里有没有 NUL。所以那天起：
//
//   - 它的每一次 `git diff` 都只有一句
//     `Binary files a/... and b/... differ`，`--stat` 是
//     `Bin 11637 -> 11647 bytes` / `0 insertions(+), 0 deletions(-)`。
//     这个文件改过很多次，**没有一次的 +/- 是有人看得见的**。
//   - `grep -rn` 和 `git grep -n` 命中它只回一句
//     `Binary file frontend/src/chronology.ts matches`：没有行号，没有内容。
//     它**不是「没找到」**（`grep -c` 照旧数得出来），但凡是按
//     `路径:行号:内容` 往下切的管道，这个文件的命中会整个掉出去；全仓普查时
//     那一句混在几十行正常结果里，很容易当成噪声划过去。
//
// 两种写法在运行时是同一个字符串，所以这件事**一行行为都不影响**，只影响
// 工具链看不看得见。也正因为不影响运行，既有的任何一条测试都不会替我们发现
// 它——从进仓到今天，一条都没有。这道守卫就是专门替它们看这一眼。
//
// 判据不是「有一条关于 NUL 的断言」，是「把那个裸字节放回去，这条必须红，
// 而且红里要出现文件名」。

// 从这个文件自己所在的目录往下走，不写死绝对路径：换机器、换 worktree 都还在。
// 不用 `new URL(".", import.meta.url)`——vitest 这边 `import.meta.url` 不是
// `file:` scheme，`fileURLToPath` 会抛 `The URL must be of scheme file`。
const SRC_ROOT = __dirname;

function sourceFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("源文件字节", () => {
  it("frontend/src 底下一个裸 NUL 都没有", () => {
    const files = sourceFilesUnder(SRC_ROOT);

    // 扫空了下面那一句就恒真。这一行不是在测产品，是在测这道守卫自己还醒着：
    // 扫描根写错、`readdirSync` 的行为变了，都从这里露出来，而不是变成一句
    // 安静的绿。
    expect(files.length).toBeGreaterThan(100);

    // 收成文件名再断言，不是 `some(...)` 收成布尔：红的时候人要看见是哪个
    // 文件，而不是从一句 `expected true to be false` 开始重新查。
    const offenders = files
      .filter((path) => readFileSync(path).includes(0))
      .map((path) => relative(SRC_ROOT, path));

    expect(offenders).toEqual([]);
  });
});
