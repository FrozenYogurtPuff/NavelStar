import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import type { CardRef } from "../cardRef";
import { cardsBook } from "../cardTemplates.testkit";
import { withoutIds } from "../contextList";
import { work } from "../fixture";
import { bindFloatLayoutBook, createWindow, minimizeWindow, openCardInTab, updateFloatLayout } from "../floatLayout";
import { relationLabel } from "../model";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { VariantA } from "../variants/VariantA";

/**
 * 页边协作那一格接得对不对 —— 只有从 `VariantAWrite` 这一头进来才问得出的十六件事。
 *
 * `CollabThread.test.tsx` 问的是这一格自己的行为，props 是喂进去的。喂错了它测
 * 不出来：焦点标签写死成别的章、清单换成另一份、此刻传成一个已经删掉的 id ——
 * 三种都不会报错，只会让 agent 安静地读错东西。所以接线本身要单独有一条。
 *
 * 中间九件钉的是**四个查表回调**（`lookupTimePointTitle` / `lookupCardLabel` /
 * `lookupChapterName` / `lookupPlanNodeDescendantCount`）。`lookupCardLabel` 一个人占
 * 五条——它认得出的四支（概念 / 关系 / 计划节点 / 资料）各一条，外加「别族查到了要当
 * 没查到」那一条；`lookupPlanNodeDescendantCount` 占两条（接上了没有 + 口径对不对），
 * 另外两个各一条。（「焦点头是那个稳定写法」那一条夹在中间，它问的不是查表。）
 *
 * 这四个查表同一个病：这一头忘了接、或者接了个 `() => null`，
 * `CollabThread.test.tsx` 和 `toolSummary.test.ts` 一条都不会红——那两边的查表
 * 都是夹具，只认得几个编出来的 id。屏幕上的后果是一行**看着很正常、但指不到
 * 东西**的字。这件事量过两次，都记在这里，因为两次量的是不同那天的仓库：
 * 一次是 `lookupCardLabel` 还只有三支、全量 1329 条的那天——把那三支挨个删掉、把
 * `lookupChapterName` 改成恒为 `null`，一条不红；一次是 2026-09-11 补上第四支（资料
 * 卡）的时候——把 `VariantAWrite.tsx` 里 `planWork.materials` 那两行删掉、或者把
 * `kind` 报成别族，`src/agent` 全部 530 条一条不红。下面「资料卡的标题从这一头就接
 * 上了」和「别族查到了要当没查到」两条就是为这几条变异写的。
 *
 * 最后一个查表（`lookupPlanNodeDescendantCount`）比另外三个多带一件事：**它不是接上
 * 就完，还有一个口径。** `model.ts` 的 `subtreeOf` 是含自己的，接线那一侧写的是
 * `subtreeOf(work, node).length - 1`——少减那一次，屏幕上每一个数都大一。
 * `toolSummary.test.ts` 那边的查表是张写死的表（`n1 → 2`），减不减那一下在那边根本
 * 看不见；只有这一头接的是真的 `session.planWork`。
 *
 * 最后三件是同一个病的第二发作处：「这一条改的是**哪一刻**那一份描述」。判定在
 * `changeList.ts` 里是纯函数，`changeList.test.ts` 喂的是字面量 `cardTextAt` 和
 * 字面量 `base`——`ChangeListTab` 把 `cardTextAt` 接成 `() => undefined`、把
 * 「取那一刻在场的那一份」写成「永远取初始那一份」、或者把 `apply.at` 丢掉改写
 * 初始那一份，那边一条都不会红。三件事都只在这一头看得见：查表接的是真的
 * `session.planWork`，采纳落的是真的 `session.writeCardText`。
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

function openWrite(book: Work = work) {
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  // ⑤-3c 起开页停在目录：这一族问的是接线，先进正在说的那一条（理由见 `test-setup`）。
  enterLiveThread();
}

/**
 * 章那一行。认的是章名**那一个节点**：松筛整行的可访问名会连纲目预览（一段纲目里
 * 可以出现别的章的名字）和右边那颗「去故事计划改…的章纲」的箭头一起捞到。
 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

/**
 * 这一轮送出去的那一段清单原文，**从屏幕上读**。
 *
 * 原来读的是「预览实际上下文清单」那颗按钮摊开的 `<pre aria-label="实际送出内容">`（作者 2026-09-09 删了那颗按钮），后来
 * 读「展开本轮明细 → 本轮上下文清单」（作者 2026-09-15 删了那一块，D61）。现在是「过程」第 1 步「带上了这一轮的材料」
 * 底下那一段：摆的是那一轮真的送出去的那一份（`round.contextText`）。有好几轮时取最后一轮。
 */
function shownContextList(): string {
  const bodies = document.querySelectorAll<HTMLElement>('li[data-step-kind="context"] [data-step-description]');
  const body = bodies[bodies.length - 1];
  if (body === undefined) throw new Error("「过程」里没有带上的材料那一步");
  return body.textContent ?? "";
}

/**
 * 「下一轮」卡（原来的「正在参考」，B8-4）里此刻勾着的行的标题，按屏幕上的顺序。卡默认收着，先摊开。
 *
 * **关系那些行取不出来，所以不取。** 面板上写的是 `沈砚 →怀疑→ 程录事`，送出的原文
 * 里写的是 `沈砚对程录事（怀疑）`——同一条关系的两种写法，本来就不是同一串字。拿面板
 * 那一串去 `toContain` 送出的那一份，红的不是接线错了，是这两种写法不同。所以这里只
 * 收不带箭头的那些行；关系接得对不对由别处问（下面那四个查表各有自己的用例）。
 */
function checkedTitles(): string[] {
  const toggle = screen.getByRole("button", { name: /^上下文/ });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  return screen
    .getAllByRole("group")
    .filter((row) => {
      const box = within(row).queryByRole("checkbox");
      return box !== null && (box as HTMLInputElement).checked;
    })
    .map((row) => row.getAttribute("aria-label") ?? "")
    .filter((title) => !title.includes("→"));
  /*
    ~~「前情提要」那一条例外（勾着却不进 `contextText`）~~：那一格 2026-09-23 从面板上撤了（作者），不再有这个例外。
  */
}

/** 浮窗里开几个窗口，每个窗口一张卡（F5：它们是清单的第三个来源）。写进浮窗那一层读的同一个模块级 store。 */
function openFloatCards(windows: readonly { card: CardRef; minimized: boolean }[]) {
  bindFloatLayoutBook(work.packageName);
  updateFloatLayout((layout) =>
    windows.reduce((next, { card, minimized }) => {
      const made = createWindow(next, { width: 1600, height: 1000 });
      const tab = made.layout.windows.at(-1)!.tabs[0];
      const opened = openCardInTab(made.layout, made.windowId, tab.id, card, `${card.kind}:${card.id}`);
      return minimized ? minimizeWindow(opened, made.windowId) : opened;
    }, layout),
  );
}

async function ask(text: string) {
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * 把屏幕上每一轮都切到「过程」页签。
 *
 * ~~把工具块挨个点开~~——协作栏换成原型 D 之后，工具调用那一步住在每一轮的「过程 · N 步」页签里，默认在
 * 「回复」（`CollabRound`）。下面几条问的还是原来那件事——「这四个查表分别接上了没有」——只是读摘要之前先得
 * 切过去。
 */
async function openProcessTabs() {
  await waitFor(() =>
    expect(screen.getAllByRole("tab", { name: /^过程 · / }).length).toBeGreaterThan(0),
  );
  for (const tab of screen.getAllByRole("tab", { name: /^过程 · / })) {
    // 只切还没切过去的那些。「默认在回复」归 `CollabThread.test.tsx` / `CollabRound.test.tsx` 守，这一句让默认
    // 哪天换了，红的还是该红的那一条。
    if (tab.getAttribute("aria-selected") !== "true") fireEvent.click(tab);
  }
}

/**
 * 一轮里只发生一次工具调用，跑完把摘要那一行留在屏幕上。
 *
 * 事件形状照抄上面「时刻标题从这一头就接上了」那一条：`TOOL_CALL_ARGS` 的
 * `delta` 是一整串 JSON。工具名和 args 由调用方给，因为下面八条要问的正是
 * 「**各支查表分别接上了没有**」，args 是唯一的入口。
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
  await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
  await ask("这一处改一下。");
  await openProcessTabs();
}

describe("页边协作接进 MarginPanel", () => {
  it("换一章**不**换对话——焦点跟着光标走，对话留在原地", async () => {
    /*
      ~~钉住的是光标所在那一章，换一章就是另一条脉络~~ —— ⑤（作者 2026-09-16）取消了对话与章的
      归属关系，接续规则第三条又明写「换了章、但离上一句没超过超时时间，**还是这一条**」。钉子
      按章失效的话，换一章光标一落对话就已经换掉了，规则连判的机会都没有。所以这一条反过来钉住：
      **对话不许跟着光标换**。

      ~~两句之间没有超时（同一个测试里连着发），所以走的是规则三那一支~~——单 32（作者 11-10）删了「跨章 + 超时另开」：开着哪一条就进哪一条，
      换章、隔多久都一样。

      比的是真正送出去的两个头。**焦点那一条不能省**：只断 thread id 相同的话，`goToChapter`
      哪天不灵了，这一条会因为「根本没换章」而恒绿。
    */
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("一");

    // 这里原来先切到「正在参考」再切回来，为的是逼「协作」那一格重挂一次。折叠段落
    // 里换章不需要这一下：`threadId` 是 prop，换章就变，`CollabThread` 自己那条
    // `[threadId]` 的 effect 会重跑。
    goToChapter("名册");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("二");

    expect(sent).toHaveLength(2);
    // 对话留在原地。
    expect(sent[0].headers["x-agent-thread-id"]).toBe(sent[1].headers["x-agent-thread-id"]);
    // 而光标确实换了章：焦点跟着它走。
    expect(sent[0].headers["x-agent-focus"]).not.toBe(sent[1].headers["x-agent-focus"]);
    // ~~横幅说的和真的钉住的是同一章（连号一起钉）~~ —— 横幅没了，只断它不回来。
    expect(screen.queryByText(/本条脉络钉在/)).toBeNull();
  });

  it("送出去的清单和屏幕上那一段，一个字不差", async () => {
    // 「作者确认的就是送出的」在设计里是字面成立的（父 design 2.4）：同一个
    // `renderContextList(list)`。照着它再拼一份，就变成了两份说法。
    //
    // 换了一扇窗户：原来读的是发送**之前**侧栏里那颗预览按钮摊开的一段，那颗按钮
    // 作者点名删了。现在读的是发完之后「过程」第 1 步底下那一段（D61）。问的还是同一件事。
    //
    // **这一条咬不住 `params` 那个引用陷阱，别指望它。** 实测过：把
    // `CollabThread.tsx` 里那四行改回 `params.current = { … }`（agent 手里从此是挂载
    // 那一刻的旧对象），这一条照样绿——它中间只换了章，而换章连 `threadId` 一起换，
    // agent 本身就重建了，旧对象跟着没了。咬那件事的是
    // `VariantAWrite.test.tsx` 里「上下文清单 · 手动添加 / 送出」那几条：同一条脉络
    // 里改清单再发。
    const sent = stubBackend();
    /*
      「笔记」那一段（09-30）也在这一条逐行钉的范围里：书里两张笔记，一张作者从「＋ 添加笔记」手动挑进来，一张开在浮窗里。两行一样
      要一字不差进送出去的那一段——笔记那一段不进 `contextText`、或者拼进去的标题和屏幕上的不是同一句，下面那个循环红。
    */
    const note = (id: string, body: string) => ({ ...cardsBook.notes[0], id, body });
    const book: Work = {
      ...work,
      notes: [note("nt-hand", "手动加的那张\n巡夜用鼓还是用铃？"), note("nt-float", "浮窗里那张\n程录事知道多少")],
    };
    // 浮窗里开着的卡（F5）也是屏幕上勾着的行：一个开着的窗口、一个最小化的窗口，各开一张自动那一半不带的卡。它们一样要一字
    // 不差进送出去的那一段——浮窗那几行不进 `contextText` 的话，下面那个循环红。
    openFloatCards([
      { card: { kind: "line", id: "l2" }, minimized: false },
      { card: { kind: "timeNode", id: "t4" }, minimized: true },
      { card: { kind: "note", id: "nt-float" }, minimized: false },
    ]);
    openWrite(book);
    goToChapter("青绫纸");
    checkedTitles();
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加笔记" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "添加笔记" })).getByRole("button", { name: "选择 手动加的那张" }),
    );
    const confirmed = checkedTitles();
    // 地基：浮窗那三行、手动加的那张笔记确实在屏幕上、勾着（不然这一条问的不是这件事）。
    const floating = [...document.querySelectorAll("[data-context-float]")].map(
      (chip) => chip.closest("[data-context-entry]")?.getAttribute("aria-label") ?? "",
    );
    expect(floating).toEqual(["故事线 · 北衙旧案", "时间点 · 南市火后", "浮窗里那张"]);
    for (const title of floating) expect(confirmed).toContain(title);
    const notes = within(screen.getByRole("region", { name: "笔记" }))
      .getAllByRole("group")
      .map((row) => row.getAttribute("aria-label"));
    expect(notes).toEqual(["手动加的那张", "浮窗里那张"]);
    expect(confirmed).toContain("手动加的那张");

    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("这一章还缺什么？");

    expect(sent).toHaveLength(1);
    const forwarded = JSON.parse(sent[0].body).forwardedProps.contextText;
    expect(forwarded.length).toBeGreaterThan(0);

    const processTabs = screen.getAllByRole("tab", { name: /^过程 · / });
    fireEvent.click(processTabs[processTabs.length - 1]);
    // 屏幕那一份摘掉 id 和每段行首的段号 `[N] `（`withoutIds`，单子 order-be-paragraph-markers），别的一字不差；送出去的那一份带着段号。
    expect(forwarded).toMatch(/^\[1\] /m);
    const shown = shownContextList();
    expect(shown).not.toMatch(/^\[\d+\] /m);
    expect(shown).toBe(withoutIds(forwarded));

    // 屏幕上那一段和请求体一致还不够：那两份都在「协作」那一格里，一起错了就一起绿。
    // 所以再把作者**确认的地方**——「正在参考」里勾着的那些行——钉进去一遍。
    expect(confirmed.length).toBeGreaterThan(0);
    for (const title of confirmed) expect(forwarded).toContain(title);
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
    // 从「读取时间点 · 青绫抵司」悄悄变成「读取时间点 · t3」——一个看着很正常的 id。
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
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("那个时刻发生了什么？");
    await openProcessTabs();

    await waitFor(() =>
      expect(screen.getByText(`读取时间点 · ${point.title}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/读取时间点 · t3/)).not.toBeInTheDocument();
  });

  it("焦点头是那个稳定写法，焦点里不许有章的标题", async () => {
    const sent = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("q");

    const focus = JSON.parse(sent[0].headers["x-agent-focus"]);
    expect(Object.keys(focus).sort()).toEqual(["id", "kind"]);
    expect(focus.kind).toBe("chapter");
    /*
      ~~脉络 id 从焦点算出来~~ 那不是通则：⑤ 之后一章可以有好几条对话、一条对话还可以跨章。
      ~~`threadIdForFocus` 只剩「这一章一条都没有」时认的那一条，这个桩的目录就是空的，所以这里
      仍然成立~~ —— ⑤-3c 起开页钉的是一条当场 mint 的空对话（`newThreadId`：
      `chapter:<章 id>~<ULID>`），而**那一下发生在挂载那一刻、光标还在第一章**，之后换章按设计
      一个字都不动它（「对话不属于任何章」）。所以这一句和焦点章 `c3` 没有关系了：前半截记的是
      开页那一刻站着的那一章。

      留下的判据是**形状**：它仍然是一个可见 ASCII、没有 `/` 的串（进 `x-agent-thread-id` 那个
      header 的硬约束，`activeThread.test.ts` 那三条守的是同一件事）。这一条本来问的就是**焦点头**，
      id 只是顺带；不把它改成一个跟着夹具漂的字面量。
    */
    const threadId = sent[0].headers["x-agent-thread-id"];
    expect(threadId).toMatch(/^chapter:[^~/]+~[0-9A-Z]+$/);
    expect(threadId).toMatch(/^[\x21-\x7e]+$/);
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
   * 下面这一批各钉一支查表回调。其中五条（概念卡 / 关系卡 / 计划节点 / 资料卡 /
   * 章节名）形状一样：
   *
   * 1. 断**名字在屏幕上**——查表接上了；
   * 2. 断**裸 id 不在屏幕上**——这一条是关键。只断名字的话，查表退化成 `null`
   *    之后句式恰好还印得出别的什么，测试照样绿。
   *
   * 夹在中间的「带 N 个子节点」/「叶子后面不缀括号」两条不是这个形状：它们钉的是
   * `lookupPlanNodeDescendantCount` 的**口径**，各自带着自己的注释。
   *
   * 夹具坏了一律直接抛，不给兜底值：理由和上面那条焦点头里写的一样，一个
   * 「安全」的默认值会把断言悄悄变成永远成立。
   */

  it("概念卡的标题从这一头就接上了 —— 摘要里是「沈砚」，不是 k1", async () => {
    const concept = work.concepts.find((item) => item.id === "k1");
    if (concept === undefined) throw new Error("fixture broken: 作品里没有概念卡 k1");

    await askWithTool("propose_card", {
      action: "set_description",
      id: "k1",
      description: "巡夜司夜官。已认出青绫纸来自北衙内库。",
      rationale: "第三章里他已经认出来了。",
    });

    await waitFor(() =>
      expect(
        screen.getByText(`概念描述修改 · ${concept.title} · 在「初始」`),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/概念描述修改 · k1/)).not.toBeInTheDocument();
  });

  it("关系卡的标签从这一头就接上了 —— 摘要里是那一串，不是 rel1", async () => {
    const relation = work.relations.find((item) => item.id === "rel1");
    if (relation === undefined) throw new Error("fixture broken: 作品里没有关系卡 rel1");
    // **不手写那一串。** 关系卡没有标题，标签由 `relationLabel` 拼；拼法一改，
    // 手写的那一份就变成第二种说法，测试会假红在一件没坏的事上。
    const label = relationLabel(work, relation);

    await askWithTool("propose_card", {
      action: "set_description",
      id: "rel1",
      description: "沈砚由纸推出北衙内库，开始怀疑名册上有人留了记号。",
      rationale: "第三章末尾这条线才立起来。",
    });

    await waitFor(() =>
      expect(screen.getByText(`关系描述修改 · ${label} · 在「初始」`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/关系描述修改 · rel1/)).not.toBeInTheDocument();
    // 类名跟着反查回来的 `kind` 走（`KIND_NAMES` 的 `card.description` 分概念 / 关系两个名字）：
    // 反查那一侧要是把关系写成 `"concept"`，名字照样对得上，只有类名会变成「概念描述修改」。
    expect(screen.queryByText(/概念描述修改/)).not.toBeInTheDocument();
  });

  it("计划节点的标题从这一头就接上了 —— 而且前缀跟着**查到的是什么**走", async () => {
    // 这一条比另外四条多断一件事：**前缀**。反查回来的 `kind` 要是全被写成
    // `"concept"`，名字照样对得上（还是「名册第三十七行」），只有前缀会从
    // 「计划节点描述修改」变成「概念描述修改」——只断名字的话这一条会绿。
    const node = work.nodes.find((item) => item.id === "n2");
    if (node === undefined) throw new Error("fixture broken: 计划树里没有 n2");

    await askWithTool("propose_plan_node", {
      action: "edit_body",
      id: "n2",
      body: "让读者先看见墨点，第三十七行是谁留的先不点破。",
      rationale: "这一节现在解释得太早。",
    });

    await waitFor(() =>
      expect(screen.getByText(`计划节点描述修改 · ${node.title}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/计划节点描述修改 · n2/)).not.toBeInTheDocument();
    // 前缀那一半：查到的是计划节点，就不许印成设定卡。
    expect(
      screen.queryByText(new RegExp(`概念描述修改 · ${node.title}`)),
    ).not.toBeInTheDocument();
  });

  it("资料卡的标题从这一头就接上了 —— 摘要里是标题，不是 m1", async () => {
    // `lookupCardLabel` 的第四支（124-FE 补的那一支）。它和上面三支不同的地方：另外
    // 三支哪怕接线断了，`toolSummary.test.ts` 的族过滤那一批还各自有一条在夹具查表上
    // 守着；资料卡这一支的接线（`VariantAWrite.tsx` 里 `planWork.materials` 那两行）
    // 在这一条之前**全仓没有一条测试盖得住**——实测过：那两行整个删掉、或者把
    // `kind: "material"` 写成 `"concept"`，`src/agent` 全部 530 条一条不红。
    const material = work.materials.find((item) => item.id === "m1");
    if (material === undefined) throw new Error("fixture broken: 作品里没有资料卡 m1");

    await askWithTool("read_material", { title_or_id: "m1" });

    await waitFor(() =>
      expect(screen.getByText(`读取参考资料 · ${material.title}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/读取参考资料 · m1/)).not.toBeInTheDocument();
  });

  it("笔记的标题从这一头就接上了 —— 摘要里是正文第一行，不是那条笔记的 id", async () => {
    // `lookupCardLabel` 的第五支（2026-10-05，`read_note`），理由同上一条：族过滤那几条在 `toolSummary.test.ts` 的夹具查表上，
    // 接线（`VariantAWrite.tsx` 里 `planWork.notes` 那两行）只有这一条盖得住。笔记没有单独的标题，名字是正文第一行（`noteTitle`）。
    const id = "01ARZ3NDEKTSV4RRFFQ69G5FN1";
    const book: Work = {
      ...work,
      notes: [{ id, body: "\n  青绫纸的来历  \n纸背有墨点。", createdAt: "2026-10-05T00:00:00Z", updatedAt: "2026-10-05T00:00:00Z", folderId: null }],
    };
    stubBackend([
      { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "read_note" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc1", delta: JSON.stringify({ title_or_id: id }) },
      { type: "TOOL_CALL_END", toolCallId: "tc1" },
      { type: "TOOL_CALL_RESULT", messageId: "tm1", toolCallId: "tc1", content: '{"ok":true}' },
      { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "看过了。" },
      { type: "TEXT_MESSAGE_END", messageId: "am1" },
    ]);
    openWrite(book);
    goToChapter("青绫纸");
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await ask("看看我那条笔记。");
    await openProcessTabs();

    await waitFor(() => expect(screen.getByText("读取笔记 · 青绫纸的来历")).toBeInTheDocument());
    expect(screen.queryByText(new RegExp(`读取笔记 · ${id}`))).not.toBeInTheDocument();
  });

  it("「带 N 个子节点」里那个数是整棵子树的后代数 —— 不含自己", async () => {
    // 这一条断的不是「接上了没有」，是**口径**。`subtreeOf` 含自己，接线那一侧的
    // `- 1` 少减一次，这一行就印成「带 3 个子节点」——一个只差一的数，而它正是作者
    // 按「采纳」之前读到的最后一句话：它说的是这一删会连带几个节点一起没。
    const node = work.nodes.find((item) => item.id === "n1");
    if (node === undefined) throw new Error("fixture broken: 计划树里没有 n1");
    // 夹具里 n1 → n2 → n7 是三层。**数的是整棵子树铺开的全部层级，不是直接子女**
    // （直接子女只有 n2 一个，写成「只数一层」这一条也会红），口径对齐后端
    // `change_set.py` 里 `plan.node.remove` 的 `descendants`。
    expect(work.nodes.filter((item) => item.parentId === "n1").map((item) => item.id)).toEqual([
      "n2",
    ]);
    expect(work.nodes.filter((item) => item.parentId === "n2").map((item) => item.id)).toEqual([
      "n7",
    ]);

    await askWithTool("propose_plan_node", {
      action: "remove",
      id: "n1",
      rationale: "这一节和下一节说的是同一件事。",
    });

    await waitFor(() =>
      expect(
        screen.getByText(`计划节点删除 · ${node.title}（带 2 个子节点）`),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/（带 3 个子节点）/)).not.toBeInTheDocument();
    expect(screen.queryByText(/（带 1 个子节点）/)).not.toBeInTheDocument();
  });

  it("叶子后面不缀括号 —— 没有连带可警告的时候那半句就该消失", async () => {
    // 接线那一侧对叶子给的是 `0`（不是 `null`）：查得到、就是没有后代。这一条钉的是
    // 「0 不印」这个决定真的走到了屏幕上——照印的话每一个叶子后面都挂着一句噪音。
    const node = work.nodes.find((item) => item.id === "n6");
    if (node === undefined) throw new Error("fixture broken: 计划树里没有 n6");
    expect(work.nodes.filter((item) => item.parentId === "n6")).toEqual([]);

    await askWithTool("propose_plan_node", {
      action: "remove",
      id: "n6",
      rationale: "这一节还没写到，先撤。",
    });

    await waitFor(() =>
      expect(screen.getByText(`计划节点删除 · ${node.title}`)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/带 0 个子节点/)).not.toBeInTheDocument();
  });

  it("章节名从这一头就接上了 —— 摘要里是「第2章 名册」，不是 c2", async () => {
    await askWithTool("propose_text_change", {
      chapter_id: "c2",
      action: "replace_exact",
      exact_text: "墨点",
      new_text: "墨点压过一层",
      rationale: "这里要让读者停一下。",
    });

    // 号在里面：这一行小字是一整句，旁边没有画号的格子。号从前搭着标题的便车
    // 来（那时 c2 就叫「第二章 名册」），号归系统管之后由 `lookupChapterName`
    // 走 `chapterLabel` 拼——所以这里写死「第2章 名册」，不去读 `chapter.title`。
    await waitFor(() =>
      expect(screen.getByText("正文修改 · 第2章 名册 · 「墨点」")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/正文修改 · c2/)).not.toBeInTheDocument();
  });

  /*
   * 族过滤的另一半，也只有从这一头才问得出：**别族查到了，要当没查到。**
   *
   * 上面那几条守的是「查到了就得印名字」。这一条守的是反面：`read_card` 报了
   * 一张**资料卡**的 id——后端那一支查的是 `_cards`，那一次其实什么都没找到（而且不抛
   * 异常），所以屏幕上必须退回裸 `m1`，不许把那张资料卡现在的标题印出来。
   *
   * `toolSummary.test.ts` 里族过滤那一批（F1–F4 / B1–B4）全跑在夹具查表上，认的是几个
   * 编出来的 id；真的 `session.planWork.materials` 那一头，在这一条之前一条都没进去过。
   *
   * **和上面那条资料卡的用例各管一件事，不要合并成一条。** 把接线里 `materials` 那两行
   * 删掉（查表回 `null`），这一条会保持绿——退回裸 id 本来就是对的；咬那件事的是上面
   * 那一条。这一条咬的是 `toolSummary.ts` 里 `SETTING_CARD_KINDS` 那张族表：往里加一个
   * `"material"`，红的就是这一条。
   */
  it("别族查到了要当没查到 —— 拿资料卡 id 问设定卡，摘要里是裸 m1", async () => {
    const material = work.materials.find((item) => item.id === "m1");
    if (material === undefined) throw new Error("fixture broken: 作品里没有资料卡 m1");
    // 夹具地基：`m1` 不许同时是设定卡那一族里的东西，否则这一条问的就不是族过滤了。
    if (work.concepts.some((item) => item.id === "m1"))
      throw new Error("fixture broken: m1 同时是概念卡，这一条测不出族过滤");
    if (work.relations.some((item) => item.id === "m1"))
      throw new Error("fixture broken: m1 同时是关系卡，这一条测不出族过滤");

    await askWithTool("read_card", { id: "m1" });

    await waitFor(() => expect(screen.getByText("读取设定卡 · m1")).toBeInTheDocument());
    expect(screen.queryByText(`读取设定卡 · ${material.title}`)).not.toBeInTheDocument();
  });

  /*
   * 下面三条钉清单面板的接线：**卡的描述有好几份，这一条动的是哪一份。**
   *
   * `changeList.test.ts` 里 `cardTextAt` 是个查表函数、`base` 是字面量，所以接线
   * 那一头断成什么样它都绿。这三条从 `VariantAWrite` 进来，查的是真的
   * `session.planWork`，采纳落的是真的 `session.writeCardText`。
   */

  type Wire = { url: string; method: string; body: string | null };

  /**
   * 清单面板要的四条：列变更集、列条目、采纳前打历史点、记条目状态。
   *
   * 这四条原来是右栏「变更清单」那一格发的；那一格 2026-09-09 整格撤了，面板跟着
   * 提议卡长在「协作」身体里，请求一条没变。
   *
   * 其余照 `stubBackend` 的形状回，但**每一条都记进 `wire`**——卡片正文那条
   * `PUT /cards/{kind}/{id}/text` 就在里头，采纳到底落到哪一刻只有它说了算。
   */
  function stubChangeList(items: ChangeItemView[]): Wire[] {
    const wire: Wire[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = init?.method ?? "GET";
        const body =
          init?.body === undefined || init.body === null ? null : String(init.body);
        wire.push({ url, method, body });
        const json = (value: unknown) =>
          new Response(JSON.stringify(value), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        // 这条脉络上得真有一轮 `propose_*`，那张清单卡才长得出来——它是这一格今天
        // 唯一的入口（右栏「变更清单」那一格 2026-09-09 撤了）。见
        // `storedThreadWithProposals`。
        if (url.includes("/agent/threads/")) {
          return json(storedThreadWithProposals(items.map((item) => item.id)));
        }
        if (url.includes("/history")) {
          // 文案归后端（`history.py:322` 的 `before-apply` 那一档）。
          return json({
            id: "h1",
            createdAt: "2026-09-05T00:00:00Z",
            label: "应用变更前",
            packageTitle: "某本书",
            source: "before-apply",
          });
        }
        if (url.includes("/change-items/")) {
          const target = items.find((entry) => url.includes(entry.id));
          if (target !== undefined) {
            target.status = JSON.parse(body ?? "{}")["status"];
          }
          return json(target);
        }
        if (url.includes("/items")) return json(items);
        if (url.includes("/change-sets")) {
          // 筛脉络是服务端的事，这里把问的那一根原样回回去——写死一根的话，换章
          // 之后这份清单就成了别人的。
          const asked = new URL(url, "http://x").searchParams.get("threadId") ?? "";
          return json([
            {
              id: "s1",
              threadId: asked,
              roundId: "r1",
              createdAt: "2026-09-05T00:00:00Z",
              status: "pending",
            },
          ]);
        }
        return json({ revision: 1 });
      }),
    );
    return wire;
  }

  /**
   * 卡 `k1` 的两份描述。**夹具坏了直接抛**：这三条全部压在「初始那份和 t3 那份
   * 不是同一段字」上，两份一样的话它们会一起变成永远成立。
   */
  function k1Texts(): { origin: string; atT3: string } {
    const card = work.concepts.find((item) => item.id === "k1");
    if (card === undefined) throw new Error("fixture broken: 作品里没有概念卡 k1");
    const atT3 = card.snapshots["t3"];
    if (atT3 === undefined) throw new Error("fixture broken: k1 在 t3 没有自己的一份描述");
    if (atT3 === card.description) {
      throw new Error("fixture broken: k1 的初始描述和 t3 那份一模一样，这三条测不出东西");
    }
    return { origin: card.description, atT3 };
  }

  const PROPOSED = "巡夜司夜官。已认出青绫纸来自北衙内库，决定越界。";

  /** 一条改 `k1` 描述的提议。`base` 由调用方给——`description` 和 `at` 是承重的两个。 */
  function cardItem(base: Record<string, unknown>): ChangeItemView {
    return {
      id: "i1",
      versionRootId: "i1",
      versionNumber: 1,
      setId: "s1",
      position: 0,
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description: PROPOSED },
      rationale: "第三章末尾他已经拿定主意了。",
      base: { exists: true, kind: "concept", id: "k1", ...base },
      variantGroup: "g1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    };
  }

  /**
   * 挂起来，站到 `chapter` 那一章。「协作」那一段一进来就是摊开的，清单面板跟着
   * 那一轮 `propose_*` 底下的卡一起长出来，一个点击都不用。
   *
   * 先经第三章是照上面那条换章测试的走法（一上来展开的是第一章，它的节拍里也有
   * 「名册」两个字，直接找会撞上两个按钮）。
   *
   * 这里从前点过两次，两次都不用了：先是点「变更清单」把那一格切出来——折叠段落里
   * 那一下是**收起**，会把要看的清单卸掉；再是那一格 2026-09-09 整个撤了，连收起的
   * 对象都没有了。
   */
  function openChangeList(chapter: string, base: Record<string, unknown>): Wire[] {
    const wire = stubChangeList([cardItem(base)]);
    openWrite();
    goToChapter("青绫纸");
    if (chapter !== "青绫纸") goToChapter(chapter);
    return wire;
  }

  it("采纳落到 agent 说的那一刻：交给后端（POST /change-items/adopt），页面不自己写那一刻的描述", async () => {
    // 判据 B3。作者站在第二章（`t2`），提议说的是 `t3`：这两个数**必须不一样**，否则「跟着 agent 走」和「跟着作者站的地方走」看不出分别。
    //
    // ~~断 `session.writeCardText` 的第三个实参（再往外一跳就是那条 `PUT` 的 `timePointId`）~~：卡片描述第 3 批搬到了后端（单子 order-adopt-b3），
    // 写哪一刻由后端照判定交出来的 `apply.at` 写（`backend/adopt_cells.py`；`apply.at` 等于 `base.at` 由合同 `contracts/adopt-cases.json` 的
    // card.description 那几条、`test_adopt_b3.py` 钉着）。这里钉页面这一头：只交给后端那一趟，一笔卡片正文的 PUT 都不发（发了就是两边各写一次）。
    const { atT3 } = k1Texts();
    const wire = openChangeList("名册", { description: atT3, at: "t3" });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));

    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))).toBe(true));
    const adopt = wire.find((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"));
    expect(JSON.parse(adopt?.body ?? "{}").itemIds).toHaveLength(1);
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/cards/concept/k1/text"))).toBe(false);
  });

  it("卡片这一头真的查得到 —— 查表断了就成了「目标已经找不到」", async () => {
    // 判据 B4。`ChangeListTab` 把 `cardTextAt` 接成 `() => undefined`（或者干脆
    // 忘了接），判定就一路掉进 `missing`：作者看见的是「目标已经找不到」，而那张
    // 卡好端端地在作品里。`changeList.test.ts` 喂的是自己写的查表，它一条不红。
    const { origin } = k1Texts();
    openChangeList("青绫纸", { description: origin, at: null });

    // ~~「这一段可以照原样替换」「目标已经找不到」~~（判定句删了，作者 2026-09-23）：判得出是 ready = 摆得出「应用」、不是「失败」。
    expect(await screen.findByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(screen.queryByText("失败")).not.toBeInTheDocument();
  });

  it("比的是那一刻在场的那一份 —— 不是永远拿初始那一份去比", async () => {
    // 判据 B5。提议是照 `t3` 那一份提的（`base.description` 就是那一份）。接线那
    // 一头把 `at === null ? 初始 : versionAt(…)` 写成永远取 `card.description`，
    // 判定就会拿初始那份去比，比出一段其实没人改过的落差——屏幕上从「可以照原样
    // 替换」变成「已经变过 · 描述」，作者会以为自己改过这张卡。
    //
    // 这一条和上一条的分别全在夹具：上一条 `at` 是 `null`（初始那份，两种接法
    // 答案一样），这一条 `at` 是 `t3`。
    const { atT3 } = k1Texts();
    openChangeList("青绫纸", { description: atT3, at: "t3" });

    // ~~「这一段可以照原样替换」/「已经变过 · 描述」~~ → ready 摆「应用」，没有「原文已变」那一句。
    expect(await screen.findByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(screen.queryByText("原文已变")).not.toBeInTheDocument();
  });
});
