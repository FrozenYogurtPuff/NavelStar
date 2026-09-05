import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { relationLabel } from "../model";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 页边协作那一格接得对不对 —— 只有从 `VariantAWrite` 这一头进来才问得出的七件事。
 *
 * `CollabThread.test.tsx` 问的是这一格自己的行为，props 是喂进去的。喂错了它测
 * 不出来：焦点标签写死成别的章、清单换成另一份、此刻传成一个已经删掉的 id ——
 * 三种都不会报错，只会让 agent 安静地读错东西。所以接线本身要单独有一条。
 *
 * 后四件是**四个查表回调**（`lookupTimePointTitle` / `lookupCardLabel` 的三支 /
 * `lookupChapterName`）。它们同一个病：这一头忘了接、或者接了个 `() => null`，
 * `CollabThread.test.tsx` 和 `toolSummary.test.ts` 一条都不会红——那两边的查表
 * 都是夹具，只认得几个编出来的 id。屏幕上的后果是一行**看着很正常、但指不到
 * 东西**的字。实测过：把 `lookupCardLabel` 的三支挨个删掉、把 `lookupChapterName`
 * 改成恒为 `null`，全量 1329 条一条不红。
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

/**
 * 一轮里只发生一次工具调用，跑完把摘要那一行留在屏幕上。
 *
 * 事件形状照抄上面「时刻标题从这一头就接上了」那一条：`TOOL_CALL_ARGS` 的
 * `delta` 是一整串 JSON。工具名和 args 由调用方给，因为下面四条要问的正是
 * 「**这四个查表分别接上了没有**」，args 是唯一的入口。
 */
async function askWithTool(toolCallName: string, args: Record<string, unknown>) {
  stubBackend([
    { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName },
    { type: "TOOL_CALL_ARGS", toolCallId: "tc1", delta: JSON.stringify(args) },
    { type: "TOOL_CALL_END", toolCallId: "tc1" },
    { type: "TOOL_CALL_RESULT", messageId: "tm1", toolCallId: "tc1", content: '{"ok":true}' },
    { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "提好了，你看看。" },
    { type: "TEXT_MESSAGE_END", messageId: "am1" },
  ]);
  openWrite();
  goToChapter("青绫纸");
  openThreadTab();
  await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
  await ask("这一处改一下。");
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

  /*
   * 下面四条各钉一个查表回调，形状一样：
   *
   * 1. 断**名字在屏幕上**——查表接上了；
   * 2. 断**裸 id 不在屏幕上**——这一条是关键。只断名字的话，查表退化成 `null`
   *    之后句式恰好还印得出别的什么，测试照样绿。
   *
   * 夹具坏了一律直接抛，不给兜底值：理由和上面那条焦点头里写的一样，一个
   * 「安全」的默认值会把断言悄悄变成永远成立。
   */

  it("概念卡的标题从这一头就接上了 —— 摘要里是「沈砚」，不是 k1", async () => {
    const concept = work.concepts.find((item) => item.id === "k1");
    if (concept === undefined) throw new Error("fixture broken: 作品里没有概念卡 k1");

    await askWithTool("propose_description_change", {
      target: { kind: "concept", id: "k1" },
      new_description: "巡夜司夜官。已认出青绫纸来自北衙内库。",
      rationale: "第三章里他已经认出来了。",
    });

    await waitFor(() =>
      expect(
        screen.getByText(`提议改设定卡描述 · ${concept.title} · 在「初始」`),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/提议改设定卡描述 · k1/)).not.toBeInTheDocument();
  });

  it("关系卡的标签从这一头就接上了 —— 摘要里是那一串，不是 rel1", async () => {
    const relation = work.relations.find((item) => item.id === "rel1");
    if (relation === undefined) throw new Error("fixture broken: 作品里没有关系卡 rel1");
    // **不手写那一串。** 关系卡没有标题，标签由 `relationLabel` 拼；拼法一改，
    // 手写的那一份就变成第二种说法，测试会假红在一件没坏的事上。
    const label = relationLabel(work, relation);

    await askWithTool("propose_description_change", {
      target: { kind: "relation", id: "rel1" },
      new_description: "沈砚由纸推出北衙内库，开始怀疑名册上有人留了记号。",
      rationale: "第三章末尾这条线才立起来。",
    });

    await waitFor(() =>
      expect(screen.getByText(`提议改设定卡描述 · ${label} · 在「初始」`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/提议改设定卡描述 · rel1/)).not.toBeInTheDocument();
  });

  it("计划节点的标题从这一头就接上了 —— 而且前缀跟着**查到的是什么**走", async () => {
    // 这一条比另外三条多断一件事：**前缀**。反查回来的 `kind` 要是全被写成
    // `"concept"`，名字照样对得上（还是「名册第三十七行」），只有前缀会从
    // 「提议改计划节点描述」变成「提议改设定卡描述」——只断名字的话这一条会绿。
    const node = work.nodes.find((item) => item.id === "n2");
    if (node === undefined) throw new Error("fixture broken: 计划树里没有 n2");

    await askWithTool("propose_description_change", {
      target: { type: "plan.node", id: "n2" },
      new_description: "让读者先看见墨点，第三十七行是谁留的先不点破。",
      rationale: "这一节现在解释得太早。",
    });

    await waitFor(() =>
      expect(screen.getByText(`提议改计划节点描述 · ${node.title}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/提议改计划节点描述 · n2/)).not.toBeInTheDocument();
    // 前缀那一半：查到的是计划节点，就不许印成设定卡。
    expect(
      screen.queryByText(new RegExp(`提议改设定卡描述 · ${node.title}`)),
    ).not.toBeInTheDocument();
  });

  it("章节名从这一头就接上了 —— 摘要里是「第二章 名册」，不是 c2", async () => {
    const chapter = work.chapters.find((item) => item.id === "c2");
    if (chapter === undefined) throw new Error("fixture broken: 作品里没有 c2");

    await askWithTool("propose_text_change", {
      chapter_id: "c2",
      anchored_text: "墨点",
      new_text: "墨点压过一层",
      rationale: "这里要让读者停一下。",
    });

    await waitFor(() =>
      expect(screen.getByText(`提议改 ${chapter.title} · 「墨点」`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/提议改 c2/)).not.toBeInTheDocument();
  });
});
