import { describe, expect, it } from "vitest";
import { inkShade, inkTint, inkWash, LINE_TINT, setInkMapper, STATUS_INK, statusInk, themedInk } from "./statusWords";

/**
 * 墨点颜色（作者 2026-09-28：「修改现在墨点和对应背景的颜色：已采纳变成灰绿色，已拒绝变成深灰色，已撤销变成灰红色，待处理变成较明亮的
 * 绿灯色」）。色值写死一遍是有意的：这一条就是在守「改成了作者要的那几个色」；「长得像不像」另外按色相、饱和度、明暗各问一遍——光比色值
 * 的话，把「已采纳」也改成亮绿，只要顺手改掉这里的期望值就绿了。
 */

/** `#rrggbb` → 色相（度）、饱和度、亮度（0–1）。 */
function hsl(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return { h: (h + 360) % 360, s, l };
}

describe("墨点颜色", () => {
  it("四档是作者点名的新色；失败和另外几档照旧", () => {
    expect(STATUS_INK.pending).toBe("#22c55e");
    expect(STATUS_INK.adopted).toBe("#8da394");
    expect(STATUS_INK.rejected).toBe("#5f5a55");
    expect(STATUS_INK.reverted).toBe("#9e6f6b");
    expect(STATUS_INK.failed).toBe("#c98579");
    expect(STATUS_INK.superseded).toBe("#cdc5bb");
    expect(STATUS_INK.stale).toBe("#cdc5bb");
  });

  it("待处理是亮的绿灯色，已采纳是灰绿：同一路绿，饱和度、明暗都分得开", () => {
    const pending = hsl(STATUS_INK.pending);
    const adopted = hsl(STATUS_INK.adopted);
    // 两个都是绿（色相 90°–160°）。
    for (const one of [pending, adopted]) {
      expect(one.h).toBeGreaterThan(90);
      expect(one.h).toBeLessThan(160);
    }
    // 待处理亮而饱和；已采纳偏灰。
    expect(pending.s).toBeGreaterThan(0.6);
    expect(adopted.s).toBeLessThan(0.2);
    expect(pending.s - adopted.s).toBeGreaterThan(0.4);
    expect(Math.abs(pending.l - adopted.l)).toBeGreaterThan(0.1);
  });

  it("已拒绝是深灰；已撤回是灰红，比失败那一档更暗、更灰", () => {
    const rejected = hsl(STATUS_INK.rejected);
    expect(rejected.s).toBeLessThan(0.12);
    expect(rejected.l).toBeLessThan(0.4);

    const reverted = hsl(STATUS_INK.reverted);
    const failed = hsl(STATUS_INK.failed);
    expect(reverted.h < 20 || reverted.h > 340).toBe(true);
    expect(reverted.s).toBeGreaterThan(0.1);
    expect(reverted.s).toBeLessThan(0.35);
    expect(reverted.s).toBeLessThan(failed.s);
    expect(reverted.l).toBeLessThan(failed.l);
  });

  it("淡底跟着新墨点色走：同一个色值加透明度", () => {
    expect(inkTint("pending", LINE_TINT)).toBe("rgba(34, 197, 94, 0.14)");
    expect(inkTint("adopted", LINE_TINT)).toBe("rgba(141, 163, 148, 0.14)");
    expect(inkTint("rejected", LINE_TINT)).toBe("rgba(95, 90, 85, 0.14)");
    expect(inkTint("reverted", LINE_TINT)).toBe("rgba(158, 111, 107, 0.14)");
    expect(inkTint("failed", LINE_TINT)).toBe("rgba(201, 133, 121, 0.14)");
  });
});

describe("墨点色跟着主题（主题第 2 段：JS 里拿色值算的那一族，先按主题换色再算）", () => {
  it("没登记换法（单元测试、默认主题）：原样——色值、加透明度、混白、压黑都和原来一样", () => {
    expect(statusInk("pending")).toBe("#22c55e");
    expect(themedInk("ffffff")).toBe("#ffffff");
    expect(inkWash("adopted", 0.16)).toBe("rgb(237, 240, 238)");
    expect(inkShade("adopted", 0.4)).toBe("rgb(85, 98, 89)");
  });

  it("登记了换法（`theme/apply.ts` 开页时登记）：墨点色、混进去的「白底」都是换过的那一套", () => {
    const seen: string[] = [];
    setInkMapper((key) => {
      seen.push(key);
      return key.replace(/^#/, "") === "ffffff" ? "#101418" : "#808080";
    });
    try {
      expect(statusInk("pending")).toBe("#808080");
      expect(inkTint("pending", 0.5)).toBe("rgba(128, 128, 128, 0.5)");
      // 深色主题里的「白底」是深色卡面：混出来是深的，不是一块亮的。
      expect(inkWash("adopted", 0.16)).toBe("rgb(34, 37, 41)");
      expect(seen).toContain("#22c55e");
    } finally {
      setInkMapper((key) => (key.startsWith("#") ? key : `#${key}`));
    }
  });
});
