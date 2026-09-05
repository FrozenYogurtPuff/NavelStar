import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 页边协作那一格接得对不对 —— 只有从 `VariantAWrite` 这一头进来才问得出的三件事。
 *
 * `CollabThread.test.tsx` 问的是这一格自己的行为，props 是喂进去的。喂错了它测
 * 不出来：焦点标签写死成别的章、清单换成另一份、此刻传成一个已经删掉的 id ——
 * 三种都不会报错，只会让 agent 安静地读错东西。所以接线本身要单独有一条。
 */

type Sent = { headers: Record<string, string>; body: string };

/** `middle` 原样排进 `RUN_STARTED` 和 `RUN_FINISHED` 之间；默认一轮里什么都不发生。 */
function stubBackend(middle: Record<string, unknown>[] = []): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.includes("/agent/threads/")) {
        return new Response(JSON.stringify({ rounds: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/agent/chat")) {
        if (init?.body === undefined || init.body === null) {
          return new Response(JSON.stringify({ detail: "request body must be non-empty JSON" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        sent.push({ headers, body: String(init.body) });
        const events = [
          { type: "RUN_STARTED", threadId: headers["x-agent-thread-id"], runId: "r1" },
          ...middle,
          { type: "RUN_FINISHED", threadId: headers["x-agent-thread-id"], runId: "r1" },
        ];
        return new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      // 写入端点：沿用 test-setup 的形状。
      return new Response(JSON.stringify({ revision: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return sent;
}

function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  fireEvent.click(within(structure).getByRole("button", { name: new RegExp(shortTitle) }));
}

function openThreadTab() {
  fireEvent.click(screen.getByRole("button", { name: "协作脉络" }));
}

/** 「正在参考」那一格给作者看的那一段原文。 */
function previewedContextList(): string {
  fireEvent.click(screen.getByRole("button", { name: /正在参考/ }));
  if (screen.queryByLabelText("实际送出内容") === null) {
    fireEvent.click(screen.getByRole("button", { name: "预览实际上下文清单" }));
  }
  return screen.getByLabelText("实际送出内容").textContent ?? "";
}

async function ask(text: string) {
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("页边协作接进 MarginPanel", () => {
  it("钉住的是光标所在那一章，换一章就是另一条脉络", async () => {
    // 光看顶上那条横幅是不够的：横幅只要跟着章名走就变了，而**脉络**可能一直
    // 是同一条。实测过——把焦点写死成第一章，只比横幅的那一版照样绿。所以这里
    // 比的是真正送出去的 `x-agent-thread-id`，横幅只作为它的说明。
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    openThreadTab();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    const firstLabel = screen.getByText(/本条脉络钉在/).textContent;
    await ask("一");

    fireEvent.click(screen.getByRole("button", { name: /正在参考/ }));
    goToChapter("名册");
    openThreadTab();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("二");

    expect(sent).toHaveLength(2);
    expect(sent[0].headers["x-agent-thread-id"]).not.toBe(
      sent[1].headers["x-agent-thread-id"],
    );
    // 横幅说的和真的钉住的是同一章。
    expect(firstLabel).toContain("青绫纸");
    expect(screen.getByText(/本条脉络钉在/).textContent).toContain("名册");
  });

  it("送出去的清单就是「正在参考」给作者看的那一段，一个字不差", async () => {
    // 「作者确认的就是送出的」在设计里是字面成立的（父 design 2.4）：同一个
    // `renderContextList(list)`。照着它再拼一份，就变成了两份说法。
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    const preview = previewedContextList();

    openThreadTab();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("这一章还缺什么？");

    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body).forwardedProps.contextText).toBe(preview);
    expect(preview.length).toBeGreaterThan(0);
  });

  it("此刻跟着徽章走", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    // 第三章由计划节点标为「青绫抵司」，徽章上写的就是它。
    const badge = screen.getByRole("button", { name: /^当前故事时间：/ });
    // 徽章上画着一个字形前缀，可读名字里没有——比的是名字。
    const shown = (badge.getAttribute("aria-label") ?? "")
      .replace("当前故事时间：", "")
      .trim();

    openThreadTab();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("q");

    const nowTimeId = sent[0].headers["x-agent-now-time-id"];
    const node = work.timeNodes.find((item) => item.id === nowTimeId);
    expect(node?.title).toBe(shown);
    // 送出去的必须是个**时点**。文件夹的 id 在后端等同「初始」，模型会按初始
    // 作答而作者以为钉在某个时刻上，两边都不报错。
    expect(node?.kind).toBe("point");
  });

  it("时刻标题从这一头就接上了 —— 摘要里是标题，不是那个 id", async () => {
    // `CollabThread.test.tsx` 那条钉的是这一格自己那三层，查表是**喂**进去的：
    // 这一头忘了接、或者接了个 `() => null`，那边一条都不会红，而屏幕上只会
    // 从「读取时刻 · 青绫抵司」悄悄变成「读取时刻 · t3」——一个看着很正常的 id。
    // 所以这条从 `VariantAWrite` 进来，查的是真的 `session.planWork.timeNodes`。
    const point = work.timeNodes.find((item) => item.id === "t3");
    if (point === undefined) throw new Error("fixture broken: 时间轴上没有 t3");

    stubBackend([
      { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "read_timeline" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc1", delta: '{"at":"t3"}' },
      { type: "TOOL_CALL_END", toolCallId: "tc1" },
      { type: "TOOL_CALL_RESULT", messageId: "tm1", toolCallId: "tc1", content: '{"found":true}' },
      { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "那一刻青绫抵司。" },
      { type: "TEXT_MESSAGE_END", messageId: "am1" },
    ]);
    openWrite();
    goToChapter("青绫纸");
    openThreadTab();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("那个时刻发生了什么？");

    await waitFor(() =>
      expect(screen.getByText(`读取时刻 · ${point.title}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/读取时刻 · t3/)).not.toBeInTheDocument();
  });

  it("焦点头是那个稳定写法，脉络 id 从焦点算出来", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    openThreadTab();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("q");

    const focus = JSON.parse(sent[0].headers["x-agent-focus"]);
    expect(Object.keys(focus).sort()).toEqual(["id", "kind"]);
    expect(focus.kind).toBe("chapter");
    expect(sent[0].headers["x-agent-thread-id"]).toBe(`chapter:${focus.id}`);
    // 焦点里不许出现章的标题：作者改一次名就把整条脉络锁死了。
    //
    // 说清楚这一行的位置：**上面那两条先红**。往焦点里加一个 title 字段被键集
    // 那条挡下，把标题混进 kind 被 kind 那条挡下——我两种都试过。这一行兜的是
    // 它们俩都还接受、而标题混进了某个值的情况，是补位不是承重。
    //
    // 但**不给兜底值**。上一版写的是 `chapter?.title ?? "<某个占位>"`，而那个
    // 占位后来变成了一个 NUL 字节——任何字符串都不含 NUL，于是 `not.toContain`
    // 恒真，这一行等于没写。fixture 坏了就直接抛，不要用一个「安全」的默认值
    // 把断言悄悄变成永远成立。
    const chapter = work.chapters.find((item) => item.id === focus.id);
    if (chapter === undefined) throw new Error("fixture broken: 焦点指向的章不在作品里");
    expect(sent[0].headers["x-agent-focus"]).not.toContain(chapter.title);
  });
});
