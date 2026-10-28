import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 挪节拍（`beat.move`，只改 `position`）对**有范围的**那一拍看不出效果：章下节拍按正文位置排（作者 09-27「永远按照正文中的顺序
 * 显示」）。调度员 09-27 定：这种卡进 live 时树上不画「原位红 + X 后面绿」的挪动影子，卡上说一句人话；没定范围的那一拍照旧。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-panel-deck.test.tsx`）。
 */

afterEach(restoreScrollProbe);

const PINNED = "这一拍按正文位置排，挪动不会改变它显示的位置；要调先后请改范围";

const siblingsOf = (chapterId: string) =>
  [...(work.chapters.find((chapter) => chapter.id === chapterId)?.beats ?? [])]
    .sort((a, b) => a.position - b.position)
    .map((beat) => beat.id);

function move(id: string, beatId: string, chapterId: string, afterId: string | null): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "beat.move",
    target: { beatId },
    payload: { beatId, chapterId, afterId },
    rationale: "",
    base: { chapterId, siblings: siblingsOf(chapterId) },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 第 3 章的雨停 [0,37) 有范围，挪到未拆的信后面；第 1 章的名册没定范围，挪到最前。 */
function items(): ChangeItemView[] {
  return [move("ranged", "b4", "c3", "b5"), move("open", "b2", "c1", null)];
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
];

function stub(list: ChangeItemView[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(list.map((entry) => entry.id)));
      // 空体那一趟是探测模型配没配：回 400 = 配了。
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/items")) return json(list.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: 1 });
    }),
  );
}

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

const structure = () => screen.getAllByRole("complementary")[0];
const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const deck = () => within(screen.getByRole("group", { name: "live mode 导航" })).getByRole("group", { name: /^批阅/ });
const ghosts = () =>
  Array.from(structure().querySelectorAll<HTMLElement>("[data-live-ghost]")).map((one) => one.dataset.liveGhost);
const markOf = (beatId: string) =>
  structure().querySelector<HTMLElement>(`[data-live-mark][data-beat-row="${beatId}"]`)?.dataset.liveMark ?? null;
const notes = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-card-note="beat-move-pinned"]')).map((one) => one.textContent);

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
}

describe("挪节拍 · 有范围的那一拍按正文位置排（调度员 09-27）", () => {
  it("有范围的那一条进 live：树上没有挪动影子，只标出那一行；卡上那句话一字不差（没范围那张卡不说）。没范围的那一条：照旧原位红 + 新位置绿", async () => {
    stub(items());
    open();
    await enter(2);

    // 第 1 处：雨停（有范围）。
    await waitFor(() => expect(markOf("b4")).toBe("focus"));
    expect(ghosts()).toEqual([]);
    expect(structure().querySelectorAll('[data-live-mark="removed"]')).toHaveLength(0);
    // 卡在协作栏的清单里（live 面板上那一组只是批阅按钮）：两张卡里只有雨停那一张说这一句。
    expect(notes(sidebar())).toEqual([PINNED]);
    const card = sidebar().querySelector('[data-card-note="beat-move-pinned"]')?.closest("[data-card]");
    expect(card?.textContent).toContain("雨停");
    expect(card?.textContent).not.toContain("名册");

    // 第 2 处：名册（没定范围）。
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(position()).toBe("2/2"));
    await waitFor(() => expect(markOf("b2")).toBe("removed"));
    expect(ghosts()).toEqual(["名册"]);
  });
});
