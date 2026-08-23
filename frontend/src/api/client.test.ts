import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { fetchWork } from "./client";

function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchWork", () => {
  it("returns the work when the service answers", async () => {
    respondWith(200, work);
    const result = await fetchWork();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.work.title).toBe(work.title);
    expect(result.work.chapters).toHaveLength(work.chapters.length);
  });

  it("tells a missing package apart from a package that is too new", async () => {
    respondWith(404, { error: "package_not_found", detail: "没有那个包" });
    const missing = await fetchWork();
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.failure).toEqual({
      kind: "package_not_found",
      detail: "没有那个包",
    });

    respondWith(409, { error: "unsupported_schema", detail: "版本 99" });
    const future = await fetchWork();
    expect(future.ok).toBe(false);
    if (future.ok) return;
    expect(future.failure).toEqual({
      kind: "unsupported_schema",
      detail: "版本 99",
    });
  });

  it("reads a refused connection as an absent service, not a broken one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const result = await fetchWork();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.kind).toBe("unreachable");
  });

  it("reads a gateway status the same way — the dev proxy answers for it", async () => {
    respondWith(503, { error: "backend_unreachable", detail: "ECONNREFUSED" });
    const result = await fetchWork();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toEqual({
      kind: "unreachable",
      detail: "ECONNREFUSED",
    });
  });

  it("refuses a 200 that cannot fill a Work rather than crashing later", async () => {
    const { chapters, ...missingChapters } = work;
    respondWith(200, missingChapters);
    const result = await fetchWork();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.kind).toBe("invalid_package");
  });

  it("keeps an unexpected status distinguishable, with its number", async () => {
    respondWith(418, { detail: "茶壶" });
    const result = await fetchWork();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toEqual({
      kind: "unexpected",
      status: 418,
      detail: "茶壶",
    });
  });
});
