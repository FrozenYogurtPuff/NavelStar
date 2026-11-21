import { act, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { DeleteUndoBar } from "./DeleteUndoBar";
import { DELETE_UNDO_DISMISS_MS, deleteWithUndo, latestDelete, resetDeleteUndo } from "./deleteUndo";

/*
  删完底下那一行 5 秒后自己收（作者 11-21「最下侧的删除后toast大概5秒后消失」；口径 CONTROL 定，单子 `orders/order-undo-toast.md`）：
  - 出来 5 秒后收 = 点 ×：这一叠放下、⌘Z 不再撤（一笔恢复都不发）；4.9 秒还在。
  - 指针停在上面 / 焦点在里面：不数；离开后从头数 5 秒。
  - 又删了一样：换成新那一句、从头数。
  - 撤回进行中不收；撤回完那一句（已撤回 / 失败 / 没删成）同样 5 秒后收。
  假时钟；删那一下直接记一笔（`deleteWithUndo`），撤回那一下的 `POST /tombstones/{id}/restore` 用假 fetch 接。
*/

type Restore = () => Promise<Response> | Response;

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

/** 假 fetch：恢复那一笔交给 `restore`，记下发了几次；重读整本回 500（`reloadWork` 读不到照样说「已撤回删除」，这里只看这一行）。 */
function stub(restore: Restore = () => json({ revision: 2 })): string[] {
  const restores: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && /\/tombstones\/[^/]+\/restore$/.test(url)) {
        restores.push(url);
        return restore();
      }
      if (url.endsWith("/work")) return json({ detail: "boom" }, 500);
      return json({ revision: 1 });
    }),
  );
  return restores;
}

const bar = () => document.querySelector<HTMLElement>("[data-delete-undo]");
const note = () => bar()?.querySelector("[data-delete-undo-note]")?.textContent ?? null;
const undoButton = (label: string) => within(bar()!).getByRole("button", { name: `撤回删除「${label}」` });

/** 删了一样：记一笔，墓碑 id 当场落定（`null` = 删除那一笔没存上）。 */
function record(label: string, tombstone: string | null = `tomb-${label}`) {
  act(() => {
    deleteWithUndo(label, (option) => {
      option.onTombstone?.(tombstone);
      return true;
    });
  });
}

/** 过 `ms` 毫秒（假时钟），中间该落定的 promise 一并落定。 */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** 时间不动，只把排着的 promise 走完（撤回那一串：冲写入链 → 恢复 → 重读）。 */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(0);
  });
}

const cmdZ = () => fireEvent.keyDown(document.body, { key: "z", metaKey: true });

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <DeleteUndoBar />
    </SessionProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => resetDeleteUndo());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("删完底下那一行：5 秒后自己收", () => {
  it("常数是 5 秒", () => {
    expect(DELETE_UNDO_DISMISS_MS).toBe(5000);
  });

  it("出来 4.9 秒还在；5 秒没了，等于点了 ×：这一叠放下，⌘Z 一笔恢复都不发", async () => {
    const restores = stub();
    open();
    record("第1章 入司");
    record("第2章 名册");
    expect(note()).toBe("已删除「第2章 名册」");
    await pass(4900);
    expect(note()).toBe("已删除「第2章 名册」");
    await pass(100);
    expect(bar()).toBeNull();
    // 收 = 点 ×：下面那一笔也一起放下（不冒出「已删除「第1章 入司」」）。
    expect(latestDelete()).toBeNull();
    cmdZ();
    await settle();
    expect(restores).toEqual([]);
    expect(bar()).toBeNull();
  });

  it("对照：收之前按 ⌘Z 照样撤（同一种按法，发一笔恢复，说「已撤回删除」）", async () => {
    const restores = stub();
    open();
    record("第2章 名册");
    await pass(4900);
    cmdZ();
    await settle();
    expect(restores).toHaveLength(1);
    expect(decodeURIComponent(restores[0])).toContain("/tombstones/tomb-第2章 名册/restore");
    expect(note()).toBe("已撤回删除「第2章 名册」。");
  });

  it("指针停在上面：过 10 秒还在；移开后从头数，4.9 秒还在、5 秒没了", async () => {
    stub();
    open();
    record("第2章 名册");
    await pass(3000);
    fireEvent.pointerEnter(bar()!);
    await pass(10_000);
    expect(note()).toBe("已删除「第2章 名册」");
    fireEvent.pointerLeave(bar()!);
    await pass(4900);
    expect(note()).toBe("已删除「第2章 名册」");
    await pass(100);
    expect(bar()).toBeNull();
  });

  it("焦点在这一行里（键盘到了「撤回删除」上）：过 10 秒还在；焦点出去后从头数 5 秒", async () => {
    stub();
    open();
    record("第2章 名册");
    await pass(2000);
    act(() => undoButton("第2章 名册").focus());
    await pass(10_000);
    expect(note()).toBe("已删除「第2章 名册」");
    // 在这一行里挪（撤回删除 → ×）：还在里面，照旧不数。
    act(() => within(bar()!).getByRole("button", { name: "关闭" }).focus());
    await pass(10_000);
    expect(bar()).not.toBeNull();
    act(() => (document.activeElement as HTMLElement).blur());
    await pass(4900);
    expect(note()).toBe("已删除「第2章 名册」");
    await pass(100);
    expect(bar()).toBeNull();
  });

  it("点 × 时指针正停在上面：下一次删完那一行照常 5 秒后收（「停在上面」没留下来）", async () => {
    stub();
    open();
    record("第1章 入司");
    fireEvent.pointerEnter(bar()!);
    fireEvent.click(within(bar()!).getByRole("button", { name: "关闭" }));
    expect(bar()).toBeNull();
    record("第2章 名册");
    await pass(5000);
    expect(bar()).toBeNull();
  });

  it("又删了一样：换成新那一句、从头数——第一句出来 3 秒时又删，再过 4.9 秒还在（说新那一句），5 秒没了", async () => {
    const restores = stub();
    open();
    record("第1章 入司");
    await pass(3000);
    record("第2章 名册");
    expect(note()).toBe("已删除「第2章 名册」");
    await pass(4900);
    expect(note()).toBe("已删除「第2章 名册」");
    await pass(100);
    expect(bar()).toBeNull();
    cmdZ();
    await settle();
    expect(restores).toEqual([]);
  });

  it("撤回进行中不收（过 10 秒还在）；撤回完那一句「已撤回删除」4.9 秒还在、5 秒没了，下面压着的那一笔一起放下", async () => {
    let answer: (value: Response) => void = () => {};
    const restores = stub(() => new Promise<Response>((done) => (answer = done)));
    open();
    // 压两笔：撤上面那一笔时下面那一笔还挂在这一行上（只有一笔时，撤回路上这一行本来就整行没了，等撤完才带着那一句回来——原来就这样）。
    record("第1章 入司");
    record("第2章 名册");
    fireEvent.click(undoButton("第2章 名册"));
    await settle();
    expect(restores).toHaveLength(1);
    expect(note()).toBe("已删除「第1章 入司」");
    expect(undoButton("第1章 入司")).toBeDisabled();
    await pass(10_000);
    expect(note()).toBe("已删除「第1章 入司」");
    answer(json({ revision: 2 }));
    await settle();
    expect(note()).toBe("已撤回删除「第2章 名册」。");
    await pass(4900);
    expect(note()).toBe("已撤回删除「第2章 名册」。");
    await pass(100);
    expect(bar()).toBeNull();
    expect(latestDelete()).toBeNull();
  });

  /*
    报错那几句不自己收（CONTROL 11-21，单子「交活回复」；~~失败那一句同样 5 秒后收~~）：一句自己消失的报错，作者回头看到的是一块空白，会读成撤回成了。
    等作者点 ×；点了这一叠一起放下，同别的时候点 ×。
  */
  it("撤回失败那一句不自己收：过 10 秒还在（指针、焦点都不在上面）；点 × 才没，下面压着的那一笔一起放下", async () => {
    stub(() => json({ error: "already_modified", detail: "删除之后这一章又被改过，无法按原样撤回。" }, 409));
    open();
    record("第1章 入司");
    record("第2章 名册");
    fireEvent.click(undoButton("第2章 名册"));
    await settle();
    expect(note()).toMatch(/^撤回删除失败：/);
    (document.activeElement as HTMLElement | null)?.blur();
    await pass(10_000);
    expect(note()).toMatch(/^撤回删除失败：/);
    expect(latestDelete()?.label).toBe("第1章 入司");
    fireEvent.click(within(bar()!).getByRole("button", { name: "关闭" }));
    expect(bar()).toBeNull();
    expect(latestDelete()).toBeNull();
  });

  it("对照：撤回失败之后又删了一样——换成「已删除」那一句，照旧 5 秒后收", async () => {
    stub(() => json({ error: "already_modified", detail: "删除之后这一章又被改过，无法按原样撤回。" }, 409));
    open();
    record("第2章 名册");
    fireEvent.click(undoButton("第2章 名册"));
    await settle();
    expect(note()).toMatch(/^撤回删除失败：/);
    await pass(10_000);
    record("第3章 青绫纸");
    expect(note()).toBe("已删除「第3章 青绫纸」");
    await pass(4900);
    expect(bar()).not.toBeNull();
    await pass(100);
    expect(bar()).toBeNull();
  });

  it("删除那一笔没存上（墓碑是 null）：「删除…保存失败，内容仍在。」也是报错，同样不自己收、点 × 才没", async () => {
    const restores = stub();
    open();
    record("第2章 名册", null);
    fireEvent.click(undoButton("第2章 名册"));
    await settle();
    expect(restores).toEqual([]);
    expect(note()).toBe("删除「第2章 名册」保存失败，内容仍在。");
    (document.activeElement as HTMLElement | null)?.blur();
    await pass(10_000);
    expect(note()).toBe("删除「第2章 名册」保存失败，内容仍在。");
    fireEvent.click(within(bar()!).getByRole("button", { name: "关闭" }));
    expect(bar()).toBeNull();
  });
});
