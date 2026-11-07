import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";

/*
  每一轮画一次就印一次它抬头上的时间（`relativeTime(round.createdAt, …)`）：记下这一拍印了哪几轮的时间 = 画了哪几轮（同 `agent/long-chat-renders.test.tsx`）。
  库里读回来的那几轮各有自己的 `createdAt`。
*/
const seen = vi.hoisted(() => ({ times: [] as string[], listed: 0, rails: 0 }));
/*
  另两个探针（单子 order-fe-small-leftovers 第 4 条）：画全部轮的那一段（`RoundList`）每画一次，逐轮问一次「这一轮抬头上印不印钉在哪」（`showsFocusAt`）——数它
  被调了几次 = 那一段画了几轮；跳转轨（`JumpRail`）画一次记一次。
*/
vi.mock("../agent/rounds", async (importOriginal) => {
  const real = await importOriginal<typeof import("../agent/rounds")>();
  return {
    ...real,
    showsFocusAt: (...args: Parameters<typeof real.showsFocusAt>) => {
      seen.listed += 1;
      return real.showsFocusAt(...args);
    },
  };
});
vi.mock("../agent/JumpRail", async (importOriginal) => {
  const real = await importOriginal<typeof import("../agent/JumpRail")>();
  return {
    ...real,
    JumpRail: (props: Parameters<typeof real.JumpRail>[0]) => {
      seen.rails += 1;
      return <real.JumpRail {...props} />;
    },
  };
});
vi.mock("../agent/collabOutcome", async (importOriginal) => {
  const real = await importOriginal<typeof import("../agent/collabOutcome")>();
  return {
    ...real,
    relativeTime: (iso: string, now: Date) => {
      seen.times.push(iso);
      return real.relativeTime(iso, now);
    },
  };
});

const STORED_TIMES = Array.from({ length: 6 }, (_, at) => `2026-11-0${at + 1}T08:00:00.000Z`);
const STORED = {
  rounds: STORED_TIMES.map((createdAt, at) => ({
    id: `srv-${at}`,
    userMessage: `第 ${at + 1} 轮的问题`,
    assistantText: `## 第${at}节\n\n- **要点${at}**：说明文字，带一点 \`代码\` 和 *强调*。\n`,
    toolCalls: [],
    ended: null,
    createdAt,
  })),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stub() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(STORED);
      if (url.includes("/change-sets")) return json([]);
      return json({ revision: 1 });
    }),
  );
}

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};
const storedDrawn = () => seen.times.filter((iso) => STORED_TIMES.includes(iso));

async function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  await waitFor(() => expect(screen.getByText("第 6 轮的问题")).toBeInTheDocument());
}

/** 作者在正打开的那一章末尾打一个字（同编辑器那一下：`setDraftText`）。 */
function typeOne(char: string) {
  const id = session().chapterId;
  if (id === null) throw new Error("没有打开的章");
  const text = session().drafts[id] ?? session().bookWork.chapters.find((one) => one.id === id)?.text ?? "";
  act(() => {
    session().setDraftText(id, `${text}${char}`);
  });
  return { id, text: `${text}${char}` };
}

/**
 * 开着长对话在正文里打字（EXP-BATCH3 单 14 · U3 顺带）：协作那一格每一轮照 props memo，递下去的查表（章名、节拍名、卡名……）**按名字认**、合并那一份只递给提了
 * 改动的那几轮。~~查表依赖整本书~~——作者每打一个字它们都换身份，对话里几百轮全画一遍（153 轮那一条开着，正文里每个字约 360 ms，真浏览器开发构建）。
 */
describe("开着长对话在正文里打字：对话里的轮一轮都不重画（EXP-BATCH3 单 14 · U3）", () => {
  it("打三个字：库里那几轮一轮都不重画；正文是打的字", async () => {
    stub();
    await open();
    expect(storedDrawn().length).toBeGreaterThanOrEqual(STORED_TIMES.length);
    seen.times.length = 0;
    typeOne("雨");
    typeOne("夜");
    const typed = typeOne("灯");
    expect(session().drafts[typed.id]).toBe(typed.text);
    expect(storedDrawn()).toEqual([]);
  });

  it("打三个字：画全部轮的那一段一次都不重画（一轮都不逐轮过），跳转轨也不重画（单子 order-fe-small-leftovers 第 4 条）", async () => {
    stub();
    await open();
    // 先确认探针接着：开对话那一下那一段画过、跳转轨画过。
    expect(seen.listed).toBeGreaterThanOrEqual(STORED_TIMES.length);
    expect(seen.rails).toBeGreaterThan(0);
    seen.listed = 0;
    seen.rails = 0;
    typeOne("雨");
    typeOne("夜");
    const typed = typeOne("灯");
    expect(session().drafts[typed.id]).toBe(typed.text);
    expect(seen.listed).toBe(0);
    expect(seen.rails).toBe(0);
  });

  it("对照：改一章的名字（查表查得出来的那几样变了），库里那几轮跟着重画（显示的是现在的名字）", async () => {
    stub();
    await open();
    seen.times.length = 0;
    act(() => {
      session().renameChapter("c1", "改过名的第一章");
    });
    await waitFor(() => expect(storedDrawn().length).toBeGreaterThanOrEqual(STORED_TIMES.length));
  });
});
