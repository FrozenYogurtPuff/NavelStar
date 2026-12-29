import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { CollabManage, requestCollabManage, useCollabManageRequests } from "./CollabManage";

/**
 * 「协作对话管理」弹窗（EXP-BATCH15 单 35；合同 `contracts/collab-manage.json`）。
 *
 * 假后端照合同记状态：三条对话（显示中 `t-shown` 两轮、第 1 轮单删过；已归档 `t-arch`；整条删了的 `t-gone`，其中一轮在整条删之前单删过）；
 * 状态不对 409 `wrong_status`；撤回删除一轮回到原来的位置，整条已删除的话一起回到显示中。卡由外面画（`renderItem`），这里只问按轮分得对不对。
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Status = "shown" | "archived" | "deleted";
type StoredRound = { id: string; userMessage: string; deletedAt: string | null; itemIds: string[] };
/** `title`：AI 起的标题（作者 11-18）；不给就是从没起过（回 `null`）。 */
type StoredThread = { threadId: string; status: Status; rounds: StoredRound[]; title?: string };
type Sent = { method: string; url: string };

const AT = "2026-11-10T08:00:00Z";

function item(id: string, setId: string, position: number): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "没有月亮" },
    payload: { text: "一点月光都没有" },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: "没有月亮" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "adopted",
  };
}

function backend() {
  const threads: StoredThread[] = [
    {
      threadId: "t-shown",
      status: "shown",
      rounds: [
        { id: "r1", userMessage: "第 1 轮：删掉三年前", deletedAt: AT, itemIds: ["i1"] },
        // 一轮两条，后端回的先后和提的先后反着：按 `position` 排。
        { id: "r2", userMessage: "第 2 轮：夜色写重一点", deletedAt: null, itemIds: ["i3", "i2"] },
      ],
    },
    { threadId: "t-arch", status: "archived", rounds: [{ id: "r3", userMessage: "归档的那一条", deletedAt: null, itemIds: [] }] },
    {
      threadId: "t-gone",
      status: "deleted",
      rounds: [
        { id: "r4", userMessage: "整条删掉的那一条", deletedAt: null, itemIds: [] },
        { id: "r5", userMessage: "整条删之前就单删了的一轮", deletedAt: AT, itemIds: [] },
      ],
    },
  ];
  const positions: Record<string, number> = { i1: 0, i2: 0, i3: 1 };
  const sent: Sent[] = [];
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const find = (threadId: string) => threads.find((one) => one.threadId === threadId);
  const isDeleted = (thread: StoredThread, round: StoredRound) => thread.status === "deleted" || round.deletedAt !== null;
  const summary = (thread: StoredThread) => ({
    threadId: thread.threadId,
    status: thread.status,
    statusAt: AT,
    focus: { kind: "chapter", id: "c1" },
    createdAt: AT,
    updatedAt: AT,
    roundCount: thread.rounds.filter((round) => round.deletedAt === null).length,
    deletedRoundCount: thread.rounds.filter((round) => round.deletedAt !== null).length,
    firstMessage: thread.rounds[0]?.userMessage ?? null,
    // 同后端 `_MANAGED_SELECT`：最新一轮没单删的那一句（整条删了的那一条照样有）。
    lastMessage: [...thread.rounds].reverse().find((round) => round.deletedAt === null)?.userMessage ?? null,
    title: thread.title ?? null,
    titleAt: thread.title === undefined ? null : AT,
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://test.local");
      const method = (init?.method ?? "GET").toUpperCase();
      // 记的是去掉 `API_BASE`（缺省 `/api`）之后那一截，同合同里写的路由。
      const path = url.pathname.replace(/^\/api(?=\/)/, "");
      sent.push({ method, url: path + url.search });
      if (method === "GET" && path.endsWith("/agent/manage/threads")) {
        const status = url.searchParams.get("status");
        const q = url.searchParams.get("q");
        return json(
          threads
            .filter((one) => status === null || one.status === status)
            // 同后端：标题也搜（作者 11-18）。
            .filter((one) => q === null || (one.title ?? "").includes(q) || one.rounds.some((round) => round.userMessage.includes(q)))
            .map(summary),
        );
      }
      const roundRestore = /\/agent\/manage\/threads\/([^/]+)\/rounds\/([^/]+)\/restore$/.exec(path);
      if (method === "POST" && roundRestore !== null) {
        const thread = find(decodeURIComponent(roundRestore[1]));
        const round = thread?.rounds.find((one) => one.id === decodeURIComponent(roundRestore[2]));
        if (thread === undefined || round === undefined) return json({ detail: "没有" }, 404);
        if (round.deletedAt === null) return json({ error: "wrong_status", detail: "这一轮没有删" }, 409);
        round.deletedAt = null;
        if (thread.status === "deleted") thread.status = "shown";
        return json(summary(thread));
      }
      const move = /\/agent\/manage\/threads\/([^/]+)\/(archive|unarchive|restore)$/.exec(path);
      if (method === "POST" && move !== null) {
        const thread = find(decodeURIComponent(move[1]));
        if (thread === undefined) return json({ detail: "没有" }, 404);
        const from: Record<string, Status> = { archive: "shown", unarchive: "archived", restore: "deleted" };
        const to: Record<string, Status> = { archive: "archived", unarchive: "shown", restore: "shown" };
        if (thread.status !== from[move[2]]) return json({ error: "wrong_status", detail: "这条对话现在不是那一种" }, 409);
        thread.status = to[move[2]];
        return json(summary(thread));
      }
      const detail = /\/agent\/manage\/threads\/([^/]+)$/.exec(path);
      if (method === "GET" && detail !== null) {
        const thread = find(decodeURIComponent(detail[1]));
        if (thread === undefined) return json({ detail: "没有" }, 404);
        return json({
          threadId: thread.threadId,
          status: thread.status,
          statusAt: AT,
          focus: { kind: "chapter", id: "c1" },
          rounds: thread.rounds.map((round) => ({
            id: round.id,
            createdAt: AT,
            userMessage: round.userMessage,
            assistantText: `回答：${round.userMessage}`,
            deleted: isDeleted(thread, round),
            deletedAt: round.deletedAt,
          })),
          handoffs: [],
          modeChanges: [],
          title: thread.title ?? null,
          titleAt: thread.title === undefined ? null : AT,
        });
      }
      if (method === "GET" && path.endsWith("/change-sets")) {
        // 弹窗读的是连已删除一起的那一份：不带 `includeDeleted=true` 读到的就少了删掉的那几轮——那就是读错了路。
        const thread = find(url.searchParams.get("threadId") ?? "");
        const all = url.searchParams.get("includeDeleted") === "true";
        const sets: ChangeSetView[] = (thread?.rounds ?? [])
          .filter((round) => round.itemIds.length > 0 && (all || !isDeleted(thread!, round)))
          .map((round) => ({ id: `s-${round.id}`, threadId: thread!.threadId, roundId: round.id, createdAt: AT, status: "pending", deleted: isDeleted(thread!, round) }));
        return json(sets);
      }
      const items = /\/change-sets\/s-([^/]+)\/items$/.exec(path);
      if (method === "GET" && items !== null) {
        const round = threads.flatMap((one) => one.rounds).find((one) => one.id === decodeURIComponent(items[1]));
        return json((round?.itemIds ?? []).map((id) => item(id, `s-${round!.id}`, positions[id])));
      }
      return json({ detail: `测试没桩这一条：${method} ${path}` }, 404);
    }),
  );
  return { threads, sent };
}

function open(props: { threadId?: string | null; openBlocked?: string | null } = {}) {
  const onClose = vi.fn();
  const onOpenInSidebar = vi.fn();
  const onChanged = vi.fn();
  const renderItem = vi.fn((threadId: string, itemId: string) => <span data-test-card={itemId}>{`${threadId} 的卡 ${itemId}`}</span>);
  const { unmount } = render(
    <CollabManage
      threadId={props.threadId ?? null}
      onClose={onClose}
      renderItem={renderItem}
      onOpenInSidebar={onOpenInSidebar}
      openBlocked={props.openBlocked ?? null}
      onChanged={onChanged}
    />,
  );
  return { onClose, onOpenInSidebar, onChanged, renderItem, unmount, dialog: screen.getByRole("dialog", { name: "协作对话管理" }) };
}

const rows = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>("[data-manage-thread]")].map((one) => one.dataset.manageThread);
const roundOf = (dialog: HTMLElement, roundId: string) => dialog.querySelector<HTMLElement>(`[data-manage-round="${roundId}"]`);

describe("协作对话管理", () => {
  it("列表：三种状态都在；按状态筛只列那一种（问后端带 status）；搜索停手才问、带 q", async () => {
    const { sent } = backend();
    const { dialog } = open();
    await waitFor(() => expect(rows(dialog)).toEqual(["t-shown", "t-arch", "t-gone"]));
    const shownRow = dialog.querySelector<HTMLElement>('[data-manage-thread="t-shown"]')!;
    // 单 37：「显示中」不标；轮数、「已删除 N 轮」在右边那一栏。
    expect(shownRow).not.toHaveTextContent("显示中");
    expect(shownRow.querySelector("[data-manage-side] [data-manage-rounds]")).toHaveTextContent("1 轮");
    expect(shownRow.querySelector("[data-manage-side] [data-manage-deleted-rounds]")).toHaveTextContent("已删除 1 轮");

    const filters = within(dialog).getByRole("group", { name: "按状态筛" });
    expect(within(filters).getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(filters).getByRole("button", { name: "已删除" }));
    await waitFor(() => expect(rows(dialog)).toEqual(["t-gone"]));
    expect(within(filters).getByRole("button", { name: "已删除" })).toHaveAttribute("aria-pressed", "true");
    expect(sent.some((one) => one.url === "/agent/manage/threads?status=deleted")).toBe(true);
    fireEvent.click(within(filters).getByRole("button", { name: "已归档" }));
    await waitFor(() => expect(rows(dialog)).toEqual(["t-arch"]));
    fireEvent.click(within(filters).getByRole("button", { name: "全部" }));
    await waitFor(() => expect(rows(dialog)).toHaveLength(3));

    const before = sent.length;
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "搜索对话" }), { target: { value: "整条" } });
    // 敲完那一下不问：停手 250 ms 才问。
    expect(sent.length).toBe(before);
    await waitFor(() => expect(rows(dialog)).toEqual(["t-gone"]));
    expect(sent.at(-1)?.url).toBe(`/agent/manage/threads?q=${encodeURIComponent("整条")}`);
  });

  it("外层每一行（单 37）：没有 AI 标题时左边标题是第一轮那句、小字是最新一轮没单删的那句；只有一轮（小字就是标题那一句）、或者和标题一样时没有小字；状态只标已归档 / 已删除", async () => {
    const { threads } = backend();
    // t-shown 再添一轮（三轮：第 1 轮单删过）：小字是最新那一轮。
    threads[0].rounds.push({ id: "r6", userMessage: "第 3 轮：最后一句再收紧", deletedAt: null, itemIds: [] });
    const { dialog } = open();
    await waitFor(() => expect(rows(dialog)).toHaveLength(3));
    const rowOf = (id: string) => dialog.querySelector<HTMLElement>(`[data-manage-thread="${id}"]`)!;
    expect(rowOf("t-shown").querySelector("[data-manage-title]")).toHaveTextContent("第 1 轮：删掉三年前");
    expect(rowOf("t-shown").querySelector("[data-manage-subtitle]")).toHaveTextContent("第 3 轮：最后一句再收紧");
    expect(rowOf("t-shown").querySelector("[data-manage-rounds]")).toHaveTextContent("2 轮");
    // 只有一轮、没有 AI 标题的：小字就是标题那一句，不写。
    expect(rowOf("t-arch").querySelector("[data-manage-subtitle]")).toBeNull();
    // 状态：显示中不标；已归档、已删除标。
    expect(rowOf("t-shown")).not.toHaveTextContent(/显示中/);
    expect(rowOf("t-arch")).toHaveTextContent("已归档");
    expect(rowOf("t-gone")).toHaveTextContent("已删除");
    // 弹窗里没有那几句旧话。
    expect(dialog.textContent ?? "").not.toMatch(/另删掉|正在读|没能读到|还没说过话|按第一句搜/);
  });

  it("有 AI 起的标题（作者 11-18）：左边写标题，小字是最新一轮那句——只有一轮的也写；按标题搜得到；点进去抬头也是标题", async () => {
    const { threads, sent } = backend();
    threads[1].title = "归档那条的标题";
    const { dialog } = open();
    await waitFor(() => expect(rows(dialog)).toHaveLength(3));
    const row = dialog.querySelector<HTMLElement>('[data-manage-thread="t-arch"]')!;
    expect(row.querySelector("[data-manage-title]")).toHaveTextContent("归档那条的标题");
    expect(row.querySelector("[data-manage-subtitle]")).toHaveTextContent("归档的那一条");
    // 没有标题的那几条照旧：第一句。
    expect(dialog.querySelector('[data-manage-thread="t-shown"] [data-manage-title]')).toHaveTextContent("第 1 轮：删掉三年前");

    fireEvent.change(within(dialog).getByRole("searchbox", { name: "搜索对话" }), { target: { value: "那条的标题" } });
    await waitFor(() => expect(rows(dialog)).toEqual(["t-arch"]));
    expect(sent.at(-1)?.url).toBe(`/agent/manage/threads?q=${encodeURIComponent("那条的标题")}`);

    fireEvent.click(dialog.querySelector<HTMLElement>('[data-manage-thread="t-arch"]')!);
    await waitFor(() => expect(dialog.querySelector("[data-manage-detail-title]")).toHaveTextContent("归档那条的标题"));
  });

  it("小字和标题一样（两轮说的同一句）时不显示；一轮都没有的标题写「新对话」", async () => {
    const { threads } = backend();
    threads[1].rounds = [
      { id: "r7", userMessage: "同一句", deletedAt: null, itemIds: [] },
      { id: "r8", userMessage: "同一句", deletedAt: null, itemIds: [] },
    ];
    threads.push({ threadId: "t-empty", status: "shown", rounds: [] });
    const { dialog } = open();
    await waitFor(() => expect(rows(dialog)).toHaveLength(4));
    expect(dialog.querySelector('[data-manage-thread="t-arch"] [data-manage-subtitle]')).toBeNull();
    expect(dialog.querySelector('[data-manage-thread="t-empty"] [data-manage-title]')).toHaveTextContent("新对话");
  });

  it("点进一条：全部轮次都在，删掉的那一轮标「已删除」、有「撤回删除」；每一轮下面是它自己的卡，按提的先后（连删掉那一轮的卡一起读）", async () => {
    const { sent } = backend();
    const { dialog, renderItem } = open();
    await waitFor(() => expect(rows(dialog)).toContain("t-shown"));
    fireEvent.click(dialog.querySelector('[data-manage-thread="t-shown"]')!);
    await waitFor(() => expect(roundOf(dialog, "r1")).not.toBeNull());
    expect(dialog.querySelector("[data-manage-thread-status]")).toHaveTextContent("显示中");

    const deleted = roundOf(dialog, "r1")!;
    expect(deleted).toHaveAttribute("data-manage-round-deleted", "true");
    expect(deleted).toHaveTextContent("已删除");
    expect(within(deleted).getByRole("button", { name: "撤回删除" })).toBeEnabled();
    const kept = roundOf(dialog, "r2")!;
    expect(kept).toHaveAttribute("data-manage-round-deleted", "false");
    expect(within(kept).queryByText("已删除")).toBeNull();
    expect(within(kept).queryByRole("button", { name: "撤回删除" })).toBeNull();

    await waitFor(() => expect(deleted.querySelectorAll("[data-test-card]")).toHaveLength(1));
    expect([...deleted.querySelectorAll<HTMLElement>("[data-proposed-item-id]")].map((one) => one.dataset.proposedItemId)).toEqual(["i1"]);
    expect([...kept.querySelectorAll<HTMLElement>("[data-proposed-item-id]")].map((one) => one.dataset.proposedItemId)).toEqual(["i2", "i3"]);
    expect(renderItem).toHaveBeenCalledWith("t-shown", "i1");
    expect(sent.some((one) => one.url === "/change-sets?threadId=t-shown&includeDeleted=true&includeItems=true")).toBe(true);
    expect(sent.some((one) => one.url === "/change-sets/s-r1/items?includeDeleted=true")).toBe(true);
  });

  it("撤回删除一轮：发那一笔、交回是哪一条（协作栏去重读）；重读后那一轮不再标已删除", async () => {
    const { sent } = backend();
    const { dialog, onChanged } = open({ threadId: "t-shown" });
    await waitFor(() => expect(roundOf(dialog, "r1")).not.toBeNull());
    fireEvent.click(within(roundOf(dialog, "r1")!).getByRole("button", { name: "撤回删除" }));
    await waitFor(() => expect(roundOf(dialog, "r1")).toHaveAttribute("data-manage-round-deleted", "false"));
    expect(sent.filter((one) => one.method === "POST").map((one) => one.url)).toEqual(["/agent/manage/threads/t-shown/rounds/r1/restore"]);
    expect(onChanged).toHaveBeenCalledWith("t-shown");
    expect(within(dialog).getByRole("status")).toHaveTextContent("已撤回删除");
  });

  it("整条已删除的那一条：没有「在协作栏打开」，只有「撤回删除」（单 37：~~「恢复」~~）；整条删时一起删的那一轮不另给，之前单删的那一轮有；撤回删除 → 显示中", async () => {
    backend();
    const { dialog, onChanged } = open({ threadId: "t-gone" });
    await waitFor(() => expect(dialog.querySelector("[data-manage-thread-status]")).toHaveTextContent("已删除"));
    expect(within(dialog).queryByRole("button", { name: "在协作栏打开" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "归档" })).toBeNull();
    expect(within(roundOf(dialog, "r4")!).queryByRole("button", { name: "撤回删除" })).toBeNull();
    expect(roundOf(dialog, "r4")).toHaveTextContent("撤回整条删除时一并恢复");
    expect(within(roundOf(dialog, "r5")!).getByRole("button", { name: "撤回删除" })).toBeInTheDocument();

    expect(within(dialog).queryByRole("button", { name: "恢复" })).toBeNull();
    fireEvent.click(dialog.querySelector<HTMLElement>('[data-manage-action="restore"]')!);
    expect(dialog.querySelector('[data-manage-action="restore"]')).toHaveTextContent("撤回删除");
    await waitFor(() => expect(dialog.querySelector("[data-manage-thread-status]")).toHaveTextContent("显示中"));
    expect(onChanged).toHaveBeenCalledWith("t-gone");
    expect(within(dialog).getByRole("button", { name: "在协作栏打开" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "归档" })).toBeInTheDocument();
  });

  it("归档 / 取消归档；已归档的能「在协作栏打开」（交出去、关窗）；正在回答时按不下去、说为什么", async () => {
    const { threads } = backend();
    const first = open({ threadId: "t-shown" });
    await waitFor(() => expect(within(first.dialog).getByRole("button", { name: "归档" })).toBeEnabled());
    fireEvent.click(within(first.dialog).getByRole("button", { name: "归档" }));
    await waitFor(() => expect(first.dialog.querySelector("[data-manage-thread-status]")).toHaveTextContent("已归档"));
    expect(threads[0].status).toBe("archived");
    fireEvent.click(within(first.dialog).getByRole("button", { name: "取消归档" }));
    await waitFor(() => expect(first.dialog.querySelector("[data-manage-thread-status]")).toHaveTextContent("显示中"));
    expect(first.onChanged).toHaveBeenCalledTimes(2);

    // 别处（另一个标签页）已经归档过：按钮还是旧样子时点下去，后端回 409，说那一句、什么都没改。
    threads[0].status = "archived";
    fireEvent.click(within(first.dialog).getByRole("button", { name: "归档" }));
    await waitFor(() => expect(within(first.dialog).getByRole("status")).toHaveTextContent("这条对话现在不是那一种"));
    expect(first.onChanged).toHaveBeenCalledTimes(2);

    fireEvent.click(within(first.dialog).getByRole("button", { name: "关闭协作对话管理" }));
    expect(first.onClose).toHaveBeenCalled();
  });

  it("已归档那一条点「在协作栏打开」：交出 thread id、关窗；`openBlocked` 时灰着、悬停说为什么", async () => {
    backend();
    const blocked = open({ threadId: "t-arch", openBlocked: "正在回答，等它说完再换对话" });
    await waitFor(() => expect(within(blocked.dialog).getByRole("button", { name: "在协作栏打开" })).toBeDisabled());
    expect(within(blocked.dialog).getByRole("button", { name: "在协作栏打开" })).toHaveAttribute("title", "正在回答，等它说完再换对话");
    blocked.unmount();

    const free = open({ threadId: "t-arch" });
    await waitFor(() => expect(within(free.dialog).getByRole("button", { name: "在协作栏打开" })).toBeEnabled());
    fireEvent.click(within(free.dialog).getByRole("button", { name: "在协作栏打开" }));
    expect(free.onOpenInSidebar).toHaveBeenCalledWith("t-arch");
    expect(free.onClose).toHaveBeenCalled();
  });

  it("Esc 关窗；按 thread id 开（单 31 那个口子）：`requestCollabManage` 交到听着的那一层", async () => {
    backend();
    const { onClose } = open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();

    const heard: (string | null)[] = [];
    function Listener() {
      useCollabManageRequests((threadId) => heard.push(threadId));
      return null;
    }
    render(<Listener />);
    act(() => requestCollabManage("t-gone"));
    act(() => requestCollabManage(null));
    expect(heard).toEqual(["t-gone", null]);
  });

  it("哪里都没有「彻底删除」：列表四种筛法、三种状态的那一条点进去", async () => {
    backend();
    const { dialog } = open();
    const nowhere = () => {
      expect(document.body.textContent ?? "").not.toContain("彻底删除");
      expect(document.body.querySelector('[aria-label*="彻底"], [title*="彻底"]')).toBeNull();
    };
    await waitFor(() => expect(rows(dialog)).toHaveLength(3));
    for (const filter of ["显示中", "已归档", "已删除", "全部"]) {
      fireEvent.click(within(dialog).getByRole("button", { name: filter }));
      await waitFor(() => expect(within(dialog).getByRole("button", { name: filter })).toHaveAttribute("aria-pressed", "true"));
      nowhere();
    }
    await waitFor(() => expect(rows(dialog)).toHaveLength(3));
    for (const threadId of ["t-shown", "t-arch", "t-gone"]) {
      fireEvent.click(dialog.querySelector(`[data-manage-thread="${threadId}"]`)!);
      await waitFor(() => expect(dialog.querySelector("[data-manage-round]")).not.toBeNull());
      nowhere();
      fireEvent.click(within(dialog).getByRole("button", { name: "全部对话" }));
      await waitFor(() => expect(rows(dialog)).toHaveLength(3));
    }
  });
});
