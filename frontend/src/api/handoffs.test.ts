import { describe, expect, it, vi } from "vitest";
import { discardHandoff, fetchHandoffs, HANDOFFS_UNREADABLE, parseHandoff, recordHandoff, restoreHandoff, saveHandoff } from "./handoffs";

/*
  交接单那几条接口的解析（作者 10-26 再改，形状照 be 单子「10-26 再改」第 5 条）：认不出的就具名拒绝，不画一张空卡；PATCH 回新的那一份、409 带上现在那一份。
*/

const SHEET = {
  action: "insert_after", chapter_id: "c3", after_paragraph: 2, from_paragraph: null, to_paragraph: null, head: "信是用旧年的青绫纸封的。",
  volume_id: null, after_id: null, title: null, goal: "收在他没拆", viewpoint: "沈砚", characters: ["沈砚"], length: 300, avoid: [],
  refs: [], notes: { approach: "先写手", details: ["信封是青绫纸"], open_questions: [] }, rationale: "接着写",
};
const HANDOFF = {
  id: "h1", threadId: "t1", version: 2, editedBy: "ai", status: "pending", createdRoundId: "r1", updatedRoundId: "r1", handoff: SHEET, proposalItemId: null,
  lastError: null, approvedBy: null, unrecordedProse: null,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("一张交接单的形状", () => {
  it("照收：几格原样（改了几格以后整份替换回去）", () => {
    const parsed = parseHandoff(HANDOFF);
    expect(parsed?.handoff).toEqual(SHEET);
    expect(parsed?.handoff.notes.details).toEqual(["信封是青绫纸"]);
    expect(parsed?.lastError).toBeNull();
    expect(parseHandoff({ ...HANDOFF, lastError: { message: "停了" } })?.lastError).toEqual({ message: "停了" });
    // 谁批的（三个模式，作者 10-26）：三种照收，还没批是 `null`。
    for (const approvedBy of ["author", "continuous", "auto"] as const) {
      expect(parseHandoff({ ...HANDOFF, status: "written", approvedBy })?.approvedBy).toBe(approvedBy);
    }
  });

  it.each([
    ["status 认不出", { status: "approved" }],
    ["editedBy 认不出", { editedBy: "someone" }],
    ["version 不是整数", { version: "2" }],
    ["id 空", { id: "" }],
    ["proposalItemId 不是字符串", { proposalItemId: 9 }],
    ["lastError 没有 message", { lastError: {} }],
    ["笔记缺了 details", { handoff: { ...SHEET, notes: { approach: "a", open_questions: [] } } }],
    ["goal 不是字符串", { handoff: { ...SHEET, goal: null } }],
    ["characters 不是一串字", { handoff: { ...SHEET, characters: "沈砚" } }],
    ["缺了 rationale", { handoff: { ...SHEET, rationale: undefined } }],
    ["refs 里一处缺段号", { handoff: { ...SHEET, refs: [{ chapter_id: "c3", paragraph_start: 0 }] } }],
    ["length 不是数", { handoff: { ...SHEET, length: "300" } }],
    ["createdRoundId 是 null", { createdRoundId: null }],
    ["approvedBy 认不出", { approvedBy: "someone" }],
    ["缺了 approvedBy", { approvedBy: undefined }],
    // 哪条对话的、写好了还没放进提议列表的正文（单子 order-be-keep-unrecorded-prose）：缺了、类型不对整张不认。
    ["缺了 threadId", { threadId: undefined }],
    ["threadId 空", { threadId: "" }],
    ["缺了 unrecordedProse", { unrecordedProse: undefined }],
    ["unrecordedProse 不是字符串", { unrecordedProse: 3 }],
  ])("拒：%s", (_what, defect) => {
    expect(parseHandoff({ ...HANDOFF, ...defect })).toBeNull();
  });
});

describe("读、改、不要了", () => {
  it("读：回的是一个数组；404（这条对话还没存下）是一张都没有；有一张认不出整份不认", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, [HANDOFF])));
    expect(await fetchHandoffs("t1")).toMatchObject({ kind: "ok", handoffs: [{ id: "h1", version: 2 }] });
    vi.stubGlobal("fetch", vi.fn(async () => json(404, { detail: "Not Found" })));
    expect(await fetchHandoffs("t1")).toEqual({ kind: "ok", handoffs: [] });
    vi.stubGlobal("fetch", vi.fn(async () => json(200, [HANDOFF, { ...HANDOFF, status: "?" }])));
    expect(await fetchHandoffs("t1")).toEqual({ kind: "failed", message: HANDOFFS_UNREADABLE });
  });

  it("改：回的是新的那一份；409 回 `{error, detail, current}`——那一句是 `detail`，现在那一份是 `current`", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { ...HANDOFF, version: 3, editedBy: "author" })));
    expect(await saveHandoff("t1", "h1", 2, SHEET)).toMatchObject({ kind: "saved", handoff: { version: 3, editedBy: "author" } });
    vi.stubGlobal("fetch", vi.fn(async () => json(409, { error: "handoff_conflict", detail: "这张交接单现在是第 5 版，改的是第 2 版：先看一眼现在这一份", current: { ...HANDOFF, version: 5 } })));
    expect(await saveHandoff("t1", "h1", 2, SHEET)).toMatchObject({
      kind: "conflict",
      message: "这张交接单现在是第 5 版，改的是第 2 版：先看一眼现在这一份",
      current: { version: 5 },
    });
    vi.stubGlobal("fetch", vi.fn(async () => json(409, { error: "handoff_conflict", detail: "这张交接单正在写，不能再改", current: { ...HANDOFF, status: "?" } })));
    expect(await saveHandoff("t1", "h1", 2, SHEET)).toMatchObject({ kind: "conflict", current: null });
  });

  it("改：请求体恰好是 `{version, handoff}`；后端不收的那一句原样", async () => {
    const seen: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        seen.push(JSON.parse(String(init?.body)));
        return json(422, { error: "invalid_handoff", detail: "交接笔记的思路和细节都得写。" });
      }),
    );
    expect(await saveHandoff("t1", "h1", 2, SHEET)).toEqual({ kind: "refused", message: "交接笔记的思路和细节都得写。" });
    expect(seen).toEqual([{ version: 2, handoff: SHEET }]);
  });

  it("不要了：`POST …/discard`；没成那一句原样", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        urls.push(`${init?.method} ${String(url)}`);
        return json(409, { error: "handoff_conflict", detail: "只有待批准的能不要", current: HANDOFF });
      }),
    );
    expect(await discardHandoff("t 1", "h1")).toEqual({ kind: "failed", message: "只有待批准的能不要" });
    expect(urls).toEqual(["POST /api/agent/threads/t%201/handoffs/h1/discard"]);
  });

  it("加入提议列表（~~再记一次~~）：`POST …/record`；加成了回写好了的那一份；加不进去回那一句和现在那一份；后端没给那一句、认不出、连不上都照按钮名说（~~没记进去~~）", async () => {
    const urls: string[] = [];
    const written = { ...HANDOFF, status: "written", proposalItemId: "i-1" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        urls.push(`${init?.method} ${String(url)}`);
        return json(200, written);
      }),
    );
    expect(await recordHandoff("t 1", "h1")).toMatchObject({ kind: "recorded", handoff: { status: "written", proposalItemId: "i-1" } });
    expect(urls).toEqual(["POST /api/agent/threads/t%201/handoffs/h1/record"]);

    const kept = { ...HANDOFF, lastError: { message: "第 6 段对不上。" }, unrecordedProse: "写好的正文" };
    vi.stubGlobal("fetch", vi.fn(async () => json(422, { error: "invalid_target", detail: "第 6 段对不上。", current: kept })));
    expect(await recordHandoff("t1", "h1")).toEqual({ kind: "refused", message: "第 6 段对不上。", current: kept });

    // 后端那一句（`app.RECORD_READONLY`，作者 10-28 起说「加入提议列表」）。
    vi.stubGlobal("fetch", vi.fn(async () => json(409, { error: "readonly", detail: "只读锁定中，换到「允许修改」才能加入提议列表。", current: kept })));
    expect(await recordHandoff("t1", "h1")).toMatchObject({ kind: "refused", message: "只读锁定中，换到「允许修改」才能加入提议列表。" });

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    expect(await recordHandoff("t1", "h1")).toEqual({ kind: "refused", message: "连不上后端，没加进提议列表。", current: null });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    expect(await recordHandoff("t1", "h1")).toEqual({ kind: "refused", message: "没加进提议列表。", current: null });

    vi.stubGlobal("fetch", vi.fn(async () => json(200, { ...HANDOFF, status: "recorded" })));
    expect(await recordHandoff("t1", "h1")).toEqual({ kind: "refused", message: "加进提议列表了，可读回来的那一份认不出。", current: null });
  });

  it("撤回放弃：`POST …/restore`；成了回待批准的那一份（写好的正文还在）；不是放弃了的回那一句和现在那一份；认不出、连不上都算没撤回", async () => {
    const urls: string[] = [];
    const restored = { ...HANDOFF, unrecordedProse: "写好的正文" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        urls.push(`${init?.method} ${String(url)}`);
        return json(200, restored);
      }),
    );
    expect(await restoreHandoff("t 1", "h1")).toEqual({ kind: "restored", handoff: restored });
    expect(urls).toEqual(["POST /api/agent/threads/t%201/handoffs/h1/restore"]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(409, { error: "handoff_conflict", detail: "这张交接单待批准，不是放弃了的，没有可撤回的", current: HANDOFF })),
    );
    expect(await restoreHandoff("t1", "h1")).toEqual({ kind: "refused", message: "这张交接单待批准，不是放弃了的，没有可撤回的", current: HANDOFF });

    vi.stubGlobal("fetch", vi.fn(async () => json(200, { ...HANDOFF, status: "restored" })));
    expect(await restoreHandoff("t1", "h1")).toEqual({ kind: "refused", message: "撤回了，可读回来的那一份认不出。", current: null });

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    expect(await restoreHandoff("t1", "h1")).toEqual({ kind: "refused", message: "连不上后端，没撤回。", current: null });
  });
});
