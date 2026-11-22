import { describe, expect, it } from "vitest";
import { mirrorPieces } from "./MentionMirror";

/**
 * 输入框底下那一层镜像切成几截（单子 order-mention-link 第 3 步，`MentionMirror`）：普通字、链接、正在拼的那一截（画虚线）。真浏览器里逐像素对齐那一条在
 * `e2e/mention-link.spec.ts`。
 */
const beiya = { kind: "concept" as const, targetId: "k4", label: "北衙", start: 2, end: 5 };

describe("mirrorPieces", () => {
  it("普通字和链接按先后切开；对不上的链接当普通字", () => {
    expect(mirrorPieces("看看@北衙那边", [beiya], null)).toEqual([
      { kind: "text", text: "看看", composing: false },
      { kind: "mention", mention: beiya },
      { kind: "text", text: "那边", composing: false },
    ]);
    expect(mirrorPieces("看看@北门那边", [beiya], null)).toEqual([{ kind: "text", text: "看看@北门那边", composing: false }]);
  });

  it("正在拼的那一截单拎出来（链接后面拼、跨在普通字中间都对）；长度 0 不拎", () => {
    expect(mirrorPieces("看看@北衙zai", [beiya], { start: 5, length: 3 })).toEqual([
      { kind: "text", text: "看看", composing: false },
      { kind: "mention", mention: beiya },
      { kind: "text", text: "zai", composing: true },
    ]);
    const later = { ...beiya, start: 4, end: 7 };
    expect(mirrorPieces("看ni看@北衙", [later], { start: 1, length: 2 })).toEqual([
      { kind: "text", text: "看", composing: false },
      { kind: "text", text: "ni", composing: true },
      { kind: "text", text: "看", composing: false },
      { kind: "mention", mention: later },
    ]);
    expect(mirrorPieces("看看@北衙", [beiya], { start: 5, length: 0 }).every((one) => one.kind === "mention" || !one.composing)).toBe(true);
  });
});
