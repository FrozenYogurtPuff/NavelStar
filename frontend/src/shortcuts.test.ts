import { describe, expect, it } from "vitest";
import { REDO_KEYS, SHORTCUT_GROUPS, UNDO_KEYS, keysLabel } from "./shortcuts";

describe("快捷键怎么印（FINDWRITE 第 6 节）", () => {
  it("Mac 印 ⌘ ⇧ ⌥ 符号连写，别的印 Ctrl+Shift+…", () => {
    expect(keysLabel({ mod: true, key: "K" }, true)).toBe("⌘K");
    expect(keysLabel(REDO_KEYS, true)).toBe("⇧⌘Z");
    expect(keysLabel({ alt: true, key: "↑" }, true)).toBe("⌥↑");
    expect(keysLabel({ key: "Backspace" }, true)).toBe("Delete");
    expect(keysLabel({ mod: true, key: "K" }, false)).toBe("Ctrl+K");
    expect(keysLabel(REDO_KEYS, false)).toBe("Ctrl+Shift+Z");
    expect(keysLabel({ alt: true, key: "↑" }, false)).toBe("Alt+↑");
    expect(keysLabel({ shift: true, key: "Enter" }, false)).toBe("Shift+Enter");
    expect(keysLabel(UNDO_KEYS, false)).toBe("Ctrl+Z");
  });

  it("表里每一组、每一条都有键；同一组里没有重名的两条", () => {
    for (const group of SHORTCUT_GROUPS) {
      expect(group.rows.length).toBeGreaterThan(0);
      expect(new Set(group.rows.map((row) => row.action)).size).toBe(group.rows.length);
      for (const row of group.rows) expect(row.keys.length).toBeGreaterThan(0);
    }
  });
});
