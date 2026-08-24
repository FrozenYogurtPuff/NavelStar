import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider, useSession } from "./session";

function TimeNodeCount() {
  const session = useSession();
  return <div data-testid="time-nodes">{session.planWork.timeNodes.length}</div>;
}

function FirstBeatRange() {
  const session = useSession();
  const beat = session.beatsByChapter["c3"]?.[0];
  return (
    <div data-testid="first-beat-range">
      {beat?.range === null || beat?.range === undefined
        ? "none"
        : `${beat.range.start}-${beat.range.end}`}
    </div>
  );
}

function Title() {
  const session = useSession();
  return <div>作品：{session.planWork.title}</div>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SessionProvider · reading the work at startup", () => {
  it("shows the book once the service answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ...work, title: "磁盘上的那一版" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    render(
      <SessionProvider>
        <Title />
      </SessionProvider>,
    );
    expect(screen.getByText("正在打开作品…")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("作品：磁盘上的那一版")).toBeInTheDocument(),
    );
  });

  it("says what to do when nothing is listening, instead of going blank", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    render(
      <SessionProvider>
        <Title />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText("连不上本机服务")).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.queryByText(/^作品：/)).not.toBeInTheDocument();
  });

  it("names a package that is too new rather than half-reading it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "unsupported_schema",
            detail: "package schema version 99 is newer than supported version 1",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    render(
      <SessionProvider>
        <Title />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText("这个包比本程序新")).toBeInTheDocument(),
    );
    expect(
      screen.getByText(
        "package schema version 99 is newer than supported version 1",
      ),
    ).toBeInTheDocument();
  });

  it("reads the service even with ?fixture=stress in the address bar", async () => {
    // The runtime bypass is gone: scale comes from a seeded package now
    // (`python3 -m backend.seed <path> --stress`), not from a query string
    // that let the app render a work it had never read.
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ...work, title: "磁盘上的那一版" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    window.history.replaceState({}, "", "/?fixture=stress");
    try {
      render(
        <SessionProvider>
          <TimeNodeCount />
        </SessionProvider>,
      );
      await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByTestId("time-nodes").textContent).toBe(
          String(work.timeNodes.length),
        ),
      );
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("keeps stored beat ranges exactly as served", async () => {
    // The backend stores ranges already aligned to paragraphs, so the read
    // path must not align them again (parent design 1.3). A range that would
    // not survive a second pass proves the pass is gone.
    const chapters = work.chapters.map((chapter) =>
      chapter.id === "c3"
        ? {
            ...chapter,
            beats: chapter.beats.map((beat, index) =>
              index === 0 ? { ...beat, range: { start: 3, end: 9 } } : beat,
            ),
          }
        : chapter,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ...work, chapters }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    render(
      <SessionProvider>
        <FirstBeatRange />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("first-beat-range").textContent).toBe("3-9"),
    );
  });

  it("does not read anything when a work is handed in directly", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(
      <SessionProvider work={work}>
        <Title />
      </SessionProvider>,
    );
    expect(screen.getByText(`作品：${work.title}`)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
