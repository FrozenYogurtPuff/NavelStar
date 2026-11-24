import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work as sample } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { Work } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 有范围的「新添一拍」，live 预览里树上的绿影按**正文起点**摆，不照模型给的 `afterId`（调度员 09-27）：章下节拍按正文位置显示
 * （作者 09-27「永远按照正文中的顺序显示」），预览要和采纳之后一个样。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-deck.test.tsx`）。
 */

afterEach(restoreScrollProbe);

/**
 * 样例书第 3 章：雨停 [0,37)、未拆的信 [39,103)、南市火光 [105,242)。把「未拆的信」的范围腾掉（它于是排到最后），第二段空出来给新拍。
 */
const book: Work = {
  ...sample,
  chapters: sample.chapters.map((chapter) =>
    chapter.id === "c3"
      ? { ...chapter, beats: chapter.beats.map((beat) => (beat.id === "b5" ? { ...beat, range: null } : beat)) }
      : chapter,
  ),
};

/** 新添「旧纸」压着第二段；**模型给的 `afterId` 是南市火光**——正文里它在最后，和第二段对不上。 */
const addItem: ChangeItemView = {
  id: "add1",
  versionRootId: "add1",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "beat.add",
  target: { chapterId: "c3", afterId: "b6" },
  payload: {
    beatId: "b9",
    chapterId: "c3",
    afterId: "b6",
    title: "旧纸",
    rangeStart: 39,
    rangeEnd: 103,
    color: "#b45309",
    tailFollowing: false,
  },
  rationale: "",
  base: {},
  variantGroup: "g-add1",
  variantIndex: 1,
  editedByAuthor: false,
  status: "pending",
};

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
];

function stub(items: ChangeItemView[]) {
  let remoteBook: Work | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const pathOnly = new URL(url, "http://localhost").pathname;
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT" || method === "POST") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (method === "GET" && pathOnly === "/api/work" && remoteBook !== undefined) return json(remoteBook);
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      // 空体那一趟是探测模型配没配：回 400 = 配了。
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-27T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (method === "POST" && pathOnly === "/api/change-items/adopt") {
        const [itemId] = (JSON.parse(raw ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        const target = items.find((entry) => entry.id === itemId);
        if (target !== undefined) {
          target.status = "adopted";
          target.application = {
            kind: "beatAdd",
            beatId: "b9",
            chapterId: "c3",
            afterId: "b6",
            title: "旧纸",
            rangeStart: 39,
            rangeEnd: 103,
            color: "#b45309",
            tailFollowing: false,
          } as ChangeItemView["application"];
        }
        remoteBook = {
          ...book,
          chapters: book.chapters.map((chapter) =>
            chapter.id !== "c3"
              ? chapter
              : {
                  ...chapter,
                  beats: [
                    ...chapter.beats,
                    { id: "b9", title: "旧纸", position: 3, range: { start: 39, end: 103 }, color: "#b45309", tailFollowing: false },
                  ],
                },
          ),
        };
        return json({
          results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }],
          stoppedAt: null,
          revision: 2,
          historyVersionId: "h1",
        });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: 1 });
    }),
  );
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const structure = () => screen.getAllByRole("complementary")[0];
const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;

/**
 * 树上第 3 章底下那一串，**真的节拍和绿影一起、照 DOM 的先后**：真的写节拍名，绿影写「+名字」。
 */
function c3Rows(session: Session): string[] {
  const holder = structure().querySelector<HTMLElement>('[data-tree-row="c3"]');
  if (holder === null) throw new Error("第 3 章那一块不在树上");
  const titleOf = (id: string) =>
    session.planWork.chapters.find((one) => one.id === "c3")?.beats.find((beat) => beat.id === id)?.title ?? `?${id}`;
  return [...holder.querySelectorAll<HTMLElement>("[data-beat-row], [data-live-ghost]")].map((one) =>
    one.dataset.liveGhost !== undefined ? `+${one.dataset.liveGhost}` : titleOf(one.dataset.beatRow ?? ""),
  );
}

describe("有范围的新添一拍 · 绿影按正文起点摆（调度员 09-27）", () => {
  it("模型给的 afterId 指着正文最后那一拍：预览里绿影摆在正文位置（雨停和南市火光之间）；采纳之后真的那一拍就在同一处", async () => {
    stub([{ ...addItem }]);
    const session = open();
    await waitFor(() => expect(screen.getByText("1 条待处理")).toBeInTheDocument());
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
    await waitFor(() => expect(position()).toBe("1/1"));

    // 预览：照 `afterId` 摆会是「雨停、南市火光、+旧纸、未拆的信」。
    await waitFor(() => expect(c3Rows(session())).toContain("+旧纸"));
    const preview = c3Rows(session());
    expect(preview).toEqual(["雨停", "+旧纸", "南市火光", "未拆的信"]);

    // 采纳：写下去的照旧是提议里的 `afterId`（position 排在南市火光后面），显示按正文。
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() =>
      expect(session().planWork.chapters.find((one) => one.id === "c3")?.beats.some((beat) => beat.id === "b9")).toBe(true),
    );
    await waitFor(() => expect(c3Rows(session())).toEqual(["雨停", "旧纸", "南市火光", "未拆的信"]));
    // 同一处：预览里绿影前后是谁，采纳之后真的那一拍前后还是谁。
    expect(c3Rows(session()).map((one) => one.replace(/^\+/, ""))).toEqual(preview.map((one) => one.replace(/^\+/, "")));
    expect(
      session()
        .planWork.chapters.find((one) => one.id === "c3")
        ?.beats.find((beat) => beat.id === "b9")?.position,
    ).toBe(3);
  });
});
