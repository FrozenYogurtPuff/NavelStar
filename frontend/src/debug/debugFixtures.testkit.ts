import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DebugRound } from "../api/debug";

/**
 * 调试页测试用的后端回包样例（be-debug 8b01c97 交的 `worker-out/debug-be/samples/`，同一条对话五轮：一轮旧的、一轮带工具调用（作者贴了假 key，换成了「〔密钥已隐去〕」）、
 * 两轮长的、压缩以后一轮）。`round-tools.json` / `round-compressed.json` 的工具清单裁到前 4 个（原样 42 个、25 万字），别的一个字不改。只给测试用。
 */
export function debugFixture<T = DebugRound>(name: "threads.json" | "rounds.json" | "round-tools.json" | "round-compressed.json" | "round-before.json"): T {
  return JSON.parse(readFileSync(join(import.meta.dirname, "../test-fixtures/debug", name), "utf-8")) as T;
}
