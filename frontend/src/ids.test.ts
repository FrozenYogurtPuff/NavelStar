import { afterEach, describe, expect, it, vi } from "vitest";

import { isUlid, ulid } from "./ids";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ulid", () => {
  it("mints 26 Crockford base32 characters", () => {
    const id = ulid();
    expect(id).toHaveLength(26);
    expect(isUlid(id)).toBe(true);
    expect(id).not.toMatch(/[ILOU]/);
  });

  it("does not repeat, which the old counter scheme could not promise", () => {
    const minted = new Set(Array.from({ length: 5000 }, () => ulid()));
    expect(minted.size).toBe(5000);
  });

  it("sorts in creation order even inside one millisecond", () => {
    // Several nodes can be inserted before React paints, and reading a burst
    // back in the order it was made is worth the monotonic factory.
    const burst = Array.from({ length: 200 }, () => ulid(1_700_000_000_000));
    expect([...burst].sort()).toEqual(burst);
  });

  it("sorts by time across milliseconds", () => {
    const earlier = ulid(1_700_000_000_000);
    const later = ulid(1_700_000_000_001);
    expect(earlier < later).toBe(true);
  });

  it("stays strictly increasing when the clock moves backwards", () => {
    const first = ulid(1_800_000_000_000);
    const second = ulid(1_799_000_000_000);
    expect(first < second).toBe(true);
  });

  it("advances the timestamp when the random half overflows", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues(bytes: Uint8Array) {
        bytes.fill(255);
        return bytes;
      },
    });
    vi.resetModules();
    const isolated = await import("./ids");
    const first = isolated.ulid(1_900_000_000_000);
    const second = isolated.ulid(1_900_000_000_000);
    expect(first < second).toBe(true);
    expect(isolated.isUlid(second)).toBe(true);
  });

  it("rejects the id shapes it replaced", () => {
    expect(isUlid("n7")).toBe(false);
    expect(isUlid("t-new-3")).toBe(false);
    expect(isUlid("ref-n1-1")).toBe(false);
    // Right length, wrong alphabet: Crockford drops I, L, O and U.
    expect(isUlid("0".repeat(25) + "U")).toBe(false);
  });
});
