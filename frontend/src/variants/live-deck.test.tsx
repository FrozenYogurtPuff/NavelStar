import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { decideCard, REROLL_DEFAULT } from "../agent/cardDecisions";
import { work } from "../fixture";
import { textBackend, type TextBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, getCardJumps, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/*
  **模块探针**：把真实现包成 `vi.fn`，问侧栏那张卡和胶囊各调没调它。只比结果拦不住
  「胶囊里逐字抄了一份」——抄的那一份结果一模一样，调的却不是这一个函数。
*/
vi.mock("../agent/cardDecisions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/cardDecisions")>();
  return { ...actual, decideCard: vi.fn(actual.decideCard) };
});
/*
  ~~`RejectNote` 的模块探针（胶囊底下开的理由框就是侧栏卡上那一个组件）~~——理由框作者 2026-10-11 撤了，组件一起删了。
*/

/**
 * live 预览的队列与胶囊上批阅（作者 2026-09-23）。
 *
 * 「只做待处理模式。可以理解成一个队列。当在这个胶囊中时，顶栏胶囊也会携带应用、拒绝、基于 xx
 * 修改这种侧边的选项，可以直接在胶囊中进行批阅。完成的卡片不自动从队列中去除……但是当每次离开
 * preview，重新进入时，会计算新的待处理队列，已经决策的卡片就会消失在队列中了。」
 *
 * 这一份挂的是真组合：`VariantA` + 真的协作栏和清单面板 + 真胶囊，只把网络换成桩。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.mocked(decideCard).mockClear();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

/** 第 3 章里的一处改写。三条互不重叠，次序就是正文里的先后。 */
function rewrite(
  id: string,
  setId: string,
  position: number,
  anchor: string,
  text: string,
): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/**
 * 同一段对话两轮，共三条待处理：第 1 轮两条（`a`、`b`），第 2 轮一条（`c`）。
 *
 * `b` 改完会**变长**，把排在它后面的 `c` 往后推——判据 D 要的正是这个夹具：`c` 要是还拿
 * 应用 `b` 之前的那份正文当底，屏幕上会把刚应用的那一截画成「要撤回」。
 */
function threeInTwoRounds(): ChangeItemView[] {
  return [
    rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", "s1", 1, "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("c", "s2", 0, "南市方向有火光", "南边坊里有火光"),
  ];
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
];

type Call = { url: string; method: string; body: Record<string, unknown> | null };

/**
 * 后端那一侧的桩：清单、对话、历史点、改状态、撤回。**状态和采纳记录真记下来**——「已应用」
 * 那一份淡的是照采纳记录画的，撤回判定也读它。
 */
function stub(items: ChangeItemView[]): Call[] & { backend: TextBackend } {
  const calls: Call[] = [];
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      /*
        写作品那几趟晚一拍回来，同真网络。立刻回的话写入链的「保存中 → 已保存」两次状态合成
        一次，面板只看得到「已保存」、看不到这一笔开过头，采纳链就一直等着它开头（面板那一份
        测试是一档一档手喂的，碰不到这件事）。
      */
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      }
      if (url.includes("/agent/chat")) {
        // 空体那一趟是探测模型配没配：回 400 = 配了（同 `VariantAWrite.test` 那份桩）。
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        // 真发了一句话（「继续抽卡」发出去的那一句）：回一轮什么都没提的回答。
        const threadId = (init?.headers as Record<string, string> | undefined)?.["x-agent-thread-id"];
        return new Response(
          [
            { type: "RUN_STARTED", threadId, runId: "r-sent" },
            { type: "RUN_FINISHED", threadId, runId: "r-sent" },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/history")) {
        return json({
          id: `h${calls.length}`,
          createdAt: "2026-09-23T00:00:00Z",
          label: "应用变更前",
          packageTitle: "巡夜录",
          source: "before-apply",
        });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && url.endsWith("/revert")) {
          // 真后端（`revert_status`）：撤回 = 回到采纳之前，状态回 `pending`、采纳记录清掉。
          target.status = "pending";
          target.application = null;
          target.revertedAt = "2026-09-23T00:00:00Z";
        } else if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
          if (typeof patch["outcomeNote"] === "string") target.outcomeNote = patch["outcomeNote"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) {
        return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      }
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: backend.bump() });
    }),
  );
  // 后端那本书（替身写的就是它）跟着交出去：写成了什么照它看（第 4 批，~~`PUT …/text` 的体~~）。
  return Object.assign(calls, { backend });
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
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

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
/**
 * 对话那一片（卡在这里）：认卡上那个「已采纳」只在这里头找——输入框上面那一栏（`ProposalBar`）处理过的那一行也写「已采纳」（~~「已应用」~~，作者 11-16「这一行也写「已采纳」」，
 * order-tabs2-fixups ②B），在整条侧栏里按字找就是两处。
 */
const transcript = () => sidebar().querySelector<HTMLElement>('[data-collab-view="live"]')!;
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
/** 胶囊上那一格「i/N」。 */
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
/**
 * 侧栏里还能点开预览的那几张：卡头 ↗（作者 10-28；~~待处理的卡的抬头~~，标题现在只是字），认标题名（章的 `label`）。
 * 已处理的卡的 ↗ 是「滚到这条」，数不进来（同原来它们的抬头不是按钮）。~~名字是判定那句「这一段可以照原样替换」~~——那句挪到抬头下面一行了。
 */
const pendingHeads = () =>
  getCardJumps(sidebar(), "第3章 青绫纸");
/**
 * 第 2 条改的那一截的原文（「浆色也对不上」那半句；~~那一整段~~——作者 10-07 起只有改得碎的那一句先红后绿，同一段前后两句没动；~~那一句
 * 「这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。」~~——作者 10-14 起按半句切，同一句前面那两个半句没动，也不进那一块）。
 */
const LETTER_SENTENCE = "浆色也对不上。";
/** 正文预览上被划掉的那几截（红删）。 */
const struck = () =>
  [...(screen.queryByLabelText("正文预览")?.querySelectorAll(".line-through") ?? [])].map(
    (node) => node.textContent,
  );

/** 等清单读回来、三张卡都画出来，并且面板已经把它们报给会话。 */
async function threeCards() {
  await waitFor(() => expect(pendingHeads()).toHaveLength(3));
  await act(async () => undefined);
}

describe("live 预览 · 这一次的队列：进入时算一次，处理过的留在原位", () => {
  it("两轮共三条：点第二张 → 2/3；胶囊上应用 → 侧栏那张变已采纳、跳到下一条待处理的 3/3，以新正文为底；退回 2/3 画淡一档", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await threeCards();

    fireEvent.click(pendingHeads()[1]);
    await waitFor(() => expect(position()).toBe("2/3"));
    expect(session().liveTarget?.itemId).toBe("b");

    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    // 侧栏那张卡变成「已采纳」：两边始终是同一份状态。
    await waitFor(() => expect(within(transcript()).getByText("已采纳")).toBeInTheDocument());
    /*
      记下之后跳到下一条待处理的（作者 2026-09-27：「胶囊上审批当前条目后会自动跳转到下一个需要审批的条目」）。~~仍 2/3、切到它的
      正式页面~~（作者 2026-09-26）——正式页面只在没有下一条时才停，见 `live-formal.test.tsx`。总数不变（处理过的不离队）：变异「应用之后
      离队 / 总数减一」时这里是 2/2。
    */
    await waitFor(() => expect(position()).toBe("3/3"));
    expect(session().liveTarget?.itemId).toBe("c");
    expect(session().liveFormalPlace).toBeNull();
    /*
      **判据 D**：第 3 条以应用过第 2 条之后的正文为底来画。拿旧快照当底的话，第 2 条改掉的
      那一截会被画成红删（「浆色怎么也仿不出来」被划掉）、而它原来的字画成绿增。
    */
    expect(screen.getByLabelText("正文预览")).toHaveTextContent("浆色怎么也仿不出来");
    // 底就是应用过第 2 条之后的正文：变异「照旧拿快照」时底里还是「浆色也对不上」。
    expect(session().changePreview?.base).toContain("浆色怎么也仿不出来");
    expect(session().changePreview?.base).not.toContain("浆色也对不上");
    expect(struck().join("")).not.toMatch(/[对仿出来怎么]/);
    expect(screen.getByLabelText("正文预览").querySelector("[data-faint]")).toBeNull();

    // 往回退：第 2 条画淡的那一份（走开再回来看它，就是「已应用」的样子）。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    expect(position()).toBe("2/3");
    // ~~胶囊上说「已应用」~~：作者 2026-09-27 改成整枚胶囊变绿、不摆那颗小签（`data-live-adopted`，见 `live-capsule-done.test.tsx`）。
    expect(capsule()).toHaveAttribute("data-live-adopted", "");
    // 应用过的那一条，胶囊上不再给「应用」「放弃」。
    expect(within(capsule()).queryByRole("button", { name: "应用" })).toBeNull();
    expect(within(capsule()).queryByRole("button", { name: "放弃" })).toBeNull();
    // 正文上方那一句也跟着换：「还没有采纳」这时候是反话。
    expect(screen.getByText("已写进稿子。淡色的是当时改动的地方。")).toBeInTheDocument();
    expect(screen.queryByText("预览提议")).toBeNull();
    // 画的是它自己记下的前后两版，淡一档；照样锁着（画的是预览，不是编辑器）。
    expect(screen.getByLabelText("正文预览").querySelector("[data-faint]")).not.toBeNull();
    /*
      划掉的是它自己那一句，不是别处。~~逐字比：「对」「上」两截~~——「也对不上」→「怎么也仿不出来」三处改动、夹缝各一个字，这一句判
      先红后绿：~~划掉的是那一整段原文~~（按段判，作者 10-06）作者 10-07 起按句判，划掉的是那一句原句（淡一档），紧跟着改后那一句。
    */
    expect(struck()).toEqual([LETTER_SENTENCE]);
    expect(session().liveLocked).toBe(true);
    expect(session().liveFormalPlace).toBeNull();
  });

  it("应用排在后面的一条之后（绕回第 1 处），前面那条也以新正文为底", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await threeCards();

    fireEvent.click(pendingHeads()[2]);
    await waitFor(() => expect(position()).toBe("3/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    // 最后一处之后没有了：绕回第一条待处理的（第 1 处）。
    await waitFor(() => expect(position()).toBe("1/3"));

    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    expect(position()).toBe("2/3");
    expect(session().liveTarget?.itemId).toBe("b");
    // 第 2 条的位置没挪（它在第 3 条前面），只有底变了：底里得有刚应用的那一句。
    expect(screen.getByLabelText("正文预览")).toHaveTextContent("南边坊里有火光");
    expect(session().changePreview?.base).toContain("南边坊里有火光");
    expect(struck()).toEqual([LETTER_SENTENCE]);
  });

  it("胶囊上放弃：点一下就放弃，不开框、请求里没有理由那一格；跳到下一条待处理的；那一条留在原位、标「已拒绝」（~~已放弃~~）、不画不锁", async () => {
    const calls = stub(threeInTwoRounds());
    const session = open();
    await threeCards();

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));

    /*
      作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」。~~胶囊底下开的是侧栏卡上那一个理由框（`RejectNote`），
      写的那句送到后端~~。点下去那一拍就没有框（变异「✕ 恢复开框」这里红），请求体只有状态一格。
    */
    expect(document.querySelector("[data-live-deck-dialog]")).toBeNull();
    expect(document.querySelector("[data-live-panel] textarea")).toBeNull();
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === "PATCH" && call.url.includes("/change-items/a/status"))
          ?.body,
      ).toEqual({ status: "rejected" }),
    );
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "a" }),
      { kind: "reject" },
    );
    // 卡上那一枚「已拒绝」（~~整条侧栏里找那两个字~~：弹出栏那一行也写「已拒绝 · 撤回」，第二期 5.2 补）。
    await waitFor(() => expect(within(sidebar()).getByText("已拒绝", { selector: "[data-status-badge]" })).toBeInTheDocument());
    expect(within(sidebar()).queryByText(/放弃理由：/)).toBeNull();
    // 记下之后跳到下一条待处理的（作者 2026-09-27，同 ✓）。~~留在 1/3~~。
    await waitFor(() => expect(position()).toBe("2/3"));
    // 那一条留在原位（总数不变）：退回去看，它是已拒绝的（胶囊整枚淡红、读屏说「已拒绝」，~~标一颗「已拒绝」小签~~，作者 09-27）、不画不锁。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    expect(position()).toBe("1/3");
    expect(capsule()).toHaveAttribute("data-live-tone", "rejected");
    expect(capsule().querySelector("[data-live-status]")?.textContent).toBe("已拒绝");
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(session().liveLocked).toBe(false);
  });

  /*
    ~~层级（CONTROL 09-30，`layers.ts`）：批阅框长在胶囊外面那一层里……关了落回去~~——~~2026-10-05 胶囊并进协作栏那张卡，批阅框**在卡里、抬头下面
    那一格展开**，不弹出来：不 portal、不带层级、不 `fixed` / `absolute`~~——作者 2026-10-14 胶囊挪到页面顶上，「抬头下面那一格」跟着胶囊走（CONTROL：
    「摆成贴着胶囊、浮在页面上的一块，不推下面的布局、不被裁」）：portal 到 `<body>`、`fixed`、`popup` 那一档（`LiveHead.tsx` 的
    `data-live-below`），不在「提议列表」那张卡里。
  */
  /*
    ~~「贴着胶囊条底下浮着：portal 到 body、fixed、popup 那一档」~~——第二期 2c（作者 11-15，单子 order-tabs 5.2）：胶囊在输入框上面那一条弹出来那一栏最上面一格，
    胶囊下面那一格排在胶囊下面、跟着那一栏滚（`LiveBar` 的 `inline`）——浮着就压在下面那一串提议上。
  */
  it("批阅框（「继续抽卡」那一个，~~放弃的理由~~）排在胶囊格下面：在弹出栏里、不在下面那一串（提议列表）里；Esc 关了收掉", async () => {
    stub(threeInTwoRounds());
    open();
    await threeCards();
    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "继续抽卡" }));
    const box = document.querySelector<HTMLElement>("[data-live-deck-dialog]");
    expect(box).not.toBeNull();
    // 不在下面那一串里；在胶囊下面那一格里，那一格在弹出栏最上面一格（`data-collab-head`）里、排在胶囊后面（~~`<body>` 的直接孩子、`fixed`、`popup`~~）。
    expect(box!.closest("[data-live-panel]"), "框在提议列表那一串里").toBeNull();
    const below = box!.closest<HTMLElement>("[data-live-below]");
    expect(below, "框不在胶囊下面那一格里").not.toBeNull();
    expect(below!.closest("[data-proposal-popup] [data-collab-head]")).not.toBeNull();
    expect(capsule().compareDocumentPosition(below!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(below!.classList.contains("fixed")).toBe(false);
    fireEvent.keyDown(within(box!).getByLabelText("继续抽卡"), { key: "Escape" });
    expect(document.querySelector("[data-live-deck-dialog]")).toBeNull();
  });

  it("胶囊上的「继续抽卡」框：Esc 取消什么都不发；空着按 ⌘Enter 也发得出去，发的是替作者说的那一句", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await threeCards();

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "继续抽卡" }));
    fireEvent.keyDown(screen.getByLabelText("继续抽卡"), { key: "Escape" });
    expect(document.querySelector("[data-live-deck-dialog]")).toBeNull();
    // Esc 什么都没发。
    expect(vi.mocked(decideCard).mock.calls.filter(([, , decision]) => decision.kind === "revise")).toEqual([]);

    // ~~没写字发不出去~~（作者 2026-10-11：「点击时输入可选文本框」）。
    fireEvent.click(within(capsule()).getByRole("button", { name: "继续抽卡" }));
    fireEvent.keyDown(screen.getByLabelText("继续抽卡"), { key: "Enter", metaKey: true });
    let asked: Session["pendingAsk"] = null;
    await waitFor(() => {
      asked = session().pendingAsk;
      expect(asked).toMatchObject({ derivedFromItemId: "a" });
    });
    expect((asked as Session["pendingAsk"])?.text).toBe(REROLL_DEFAULT);
  });

  it("退出再进来：重新算队列，这一次里处理过的就不在了（总数 N-1）", async () => {
    stub(threeInTwoRounds());
    open();
    await threeCards();

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    // 记下之后跳到下一条待处理的（作者 2026-09-27）。
    await waitFor(() => expect(position()).toBe("2/3"));

    fireEvent.click(within(capsule()).getByRole("button", { name: "退出审阅" }));
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();

    await waitFor(() => expect(pendingHeads()).toHaveLength(2));
    fireEvent.click(pendingHeads()[1]);
    // 变异点：进入时照旧把处理过的算进去——这里会是 3/3。
    await waitFor(() => expect(position()).toBe("2/2"));
  });

  it("侧栏里处理了：胶囊上那一格马上跟着变（反过来胶囊上处理的，侧栏也变——见第一条）", async () => {
    stub(threeInTwoRounds());
    open();
    await threeCards();

    fireEvent.click(pendingHeads()[1]);
    await waitFor(() => expect(position()).toBe("2/3"));
    const card = pendingHeads()[1].closest("li");
    if (card === null) throw new Error("那一条的卡不在 li 里");
    fireEvent.click(within(card).getByRole("button", { name: "应用" }));

    /*
      ~~胶囊停在 2/3、整枚变绿~~——作者 2026-10-11 起卡上的「应用」和胶囊上的 ✓ 一样：记下之后跳到下一条待处理的（第 3 处，「点击对话中
      的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」）。胶囊上那一格照样跟着变：退回第 2 处，它是已采纳那一档。
    */
    await waitFor(() => expect(position()).toBe("3/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    expect(capsule()).toHaveAttribute("data-live-adopted", "");
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "b" }),
      expect.objectContaining({ kind: "adopt" }),
    );
  });

  it("胶囊和侧栏卡上的「应用」是同一个函数（`decideCard`），两处各算一次", async () => {
    stub(threeInTwoRounds());
    open();
    await threeCards();

    // 侧栏卡上应用第 1 条（直接在卡上按，不开预览）。
    const first = pendingHeads()[0].closest("li");
    if (first === null) throw new Error("那一条的卡不在 li 里");
    fireEvent.click(within(first).getByRole("button", { name: "应用" }));
    // 等「已采纳」回来（不是等「少一张待处理」：改写一落进正文锚点就没了，比记账早）。
    await within(transcript()).findByText("已采纳", undefined);
    const adopts = () =>
      vi.mocked(decideCard).mock.calls.filter(([, , decision]) => decision.kind === "adopt");
    expect(adopts().map(([, item]) => item.id)).toEqual(["a"]);

    // 胶囊上应用第 2 条。
    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/2"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    // 变异点：胶囊自己抄一份采纳（不经 `decideCard`）——这里只数得到一次。
    await waitFor(() => expect(adopts().map(([, item]) => item.id)).toEqual(["a", "b"]));
  });

  it("胶囊上「继续抽卡」画的是重试那个环（`reroll`），不是 ✎；和「撤销」那颗的图标不是同一个", async () => {
    stub(threeInTwoRounds());
    open();
    await threeCards();

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    /*
      作者 2026-10-11：「笔的icon改为重试的icon」。断的是**渲染出来的那个图标**（`data-icon`），不只是名字：变异「名字换了、图标还是 ✎」
      这里红。
    */
    const reroll = within(capsule()).getByRole("button", { name: "继续抽卡" });
    expect(reroll.querySelector("svg")?.getAttribute("data-icon")).toBe("reroll");
    expect(reroll.textContent).not.toContain("✎");
    expect(capsule().textContent).not.toContain("✎");
    expect(within(capsule()).queryByRole("button", { name: /在此基础上/ })).toBeNull();

    // 和「撤销」那一颗分得开（CONTROL：两颗可能同时在一排）：应用一条、退回去看它，撤销那一颗画的是 `undo`，形状不是同一份。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    const undo = await within(capsule()).findByRole("button", { name: "撤销" });
    const undoIcon = undo.querySelector("svg");
    expect(undoIcon?.getAttribute("data-icon")).toBe("undo");
    expect(undoIcon?.innerHTML).not.toBe(reroll.querySelector("svg")?.innerHTML);
  });

  it("胶囊上「继续抽卡」（~~「在此基础上修改」~~）：发出去的和在卡上发的是同一句、同一条路", async () => {
    stub(threeInTwoRounds());
    const session = open();
    await threeCards();

    fireEvent.click(pendingHeads()[2]);
    await waitFor(() => expect(position()).toBe("3/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "继续抽卡" }));
    const dialog = document.querySelector<HTMLElement>("[data-live-deck-dialog]");
    expect(dialog).not.toBeNull();
    const box = within(dialog!).getByLabelText("继续抽卡");
    // 空着也按得下去（作者 2026-10-11：可选文本框）。~~`toBeDisabled()`~~。
    expect(within(dialog!).getByRole("button", { name: "继续抽卡" })).toBeEnabled();
    fireEvent.change(box, { target: { value: "这段再收一点" } });
    fireEvent.click(within(dialog!).getByRole("button", { name: "继续抽卡" }));

    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "c" }),
      { kind: "revise", text: "这段再收一点", lead: "" },
    );
    // 和卡上那个框发出去的一样：那句话挂到「继续抽卡」（~~「在此基础上继续修改」~~）那一条路上，带着是哪一条。
    // 那句话交到对话那一侧就会被取走、发出去（`pendingAsk` 随即清空），所以在见到它的那一刻记下来。
    let asked: Session["pendingAsk"] = null;
    await waitFor(() => {
      asked = session().pendingAsk;
      expect(asked).toMatchObject({ derivedFromItemId: "c" });
    });
    expect((asked as Session["pendingAsk"])?.text).toContain("这段再收一点");
  });

  it("胶囊上撤销：和侧栏卡的撤回同一条路；撤完它回到待处理、留在原位，两边都按待处理画，能再应用", async () => {
    /*
      ~~撤完那一条留在原位、标「已撤回」~~（撤回曾是终态）。作者 2026-09-23：「撤销后可以再应用，
      这个没关系的。」撤销 = 回到采纳之前：胶囊和侧栏都照待处理的样子画，按钮是应用 / 放弃 /
      继续抽卡（~~在此基础上修改~~），diff 恢复成正常画法（不淡、不说「已撤回」）。
    */
    // 撤回前先问一句（`UNDO_CONFIRM`，侧栏那一颗也问）：作者按「是」。
    const asked = vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = stub(threeInTwoRounds());
    open();
    await threeCards();

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    // 记下之后跳到下一条待处理的（作者 2026-09-27）；退回第 1 处去撤。
    await waitFor(() => expect(position()).toBe("2/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("1/3"));
    await waitFor(() =>
      expect(within(capsule()).getByRole("button", { name: "撤销" })).toBeInTheDocument(),
    );
    fireEvent.click(within(capsule()).getByRole("button", { name: "撤销" }));

    // 正文撤回搬到了后端（第 4 批，单子 order-adopt-b4）：判、写回、记账一趟在后端（`POST …/undo`，~~写回正文再 `POST …/revert` 记账~~）。
    await waitFor(() =>
      expect(
        calls.some((call) => call.method === "POST" && call.url.endsWith("/change-items/a/undo")),
      ).toBe(true),
    );
    expect(calls.some((call) => call.url.endsWith("/change-items/a/revert"))).toBe(false);
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "a" }),
      { kind: "undo" },
    );
    expect(asked).toHaveBeenCalledTimes(1);
    // 胶囊上：按待处理的样子给三颗（变异「撤回仍是终态」/「会话不认回到待处理」时这里一颗 `应用` 都没有）。
    const deck = () => within(capsule()).getByRole("group", { name: "批阅" });
    await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeInTheDocument());
    expect(within(deck()).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(within(deck()).getByRole("button", { name: "继续抽卡" })).toBeInTheDocument();
    expect(within(deck()).queryByRole("button", { name: "撤销" })).toBeNull();
    // 留在原位，总数不变；不说「已撤回」「已应用」，也不画淡的那一份。
    expect(position()).toBe("1/3");
    expect(capsule().querySelector("[data-live-note]")).toBeNull();
    expect(screen.getByLabelText("正文预览").querySelector("[data-faint]")).toBeNull();
    // 侧栏那张卡也回到待处理：三张卡的抬头都又点得开了，没有「已撤回」。
    expect(pendingHeads()).toHaveLength(3);
    expect(within(sidebar()).queryByText("已撤回")).toBeNull();

    // 再应用一次：同一条路，真的再记一次采纳。
    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(within(transcript()).getByText("已采纳")).toBeInTheDocument());
    // 第 4 批：照 `POST …/adopt` 数（~~`PATCH …/status` 带 `adopted`~~）——两趟都是这一条，后端那本书里是改过的字。
    const adoptions = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url.endsWith("/change-items/adopt") &&
        (call.body?.["itemIds"] as string[] | undefined)?.includes("a") === true,
    );
    expect(adoptions).toHaveLength(2);
    expect(calls.backend.book.chapters.find((one) => one.id === "c3")?.text).toContain("被雨气浸透了半边");
    // 再应用也是批阅：记下之后跳到下一条待处理的（作者 2026-09-27）。
    await waitFor(() => expect(position()).toBe("2/3"));
    asked.mockRestore();
  });

  it("胶囊停在已拒绝的那一条上也有「撤销」：撤完回到待处理、留在原位，能再应用（不问确认、不写作品）", async () => {
    /*
      CONTROL 2026-10-11 定（作者问「那撤销按钮是干什么的」）：~~撤回只管已应用的~~。放弃点一下就生效、之后 AI 还要能替作者拒绝，误点和
      读错得有回头路。撤回 = 回到拒绝之前：同已应用撤回之后一样能再应用 / 放弃。拒绝没碰过作品，所以不问「作品会改回采纳之前的样子」那一句。
    */
    const asked = vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = stub(threeInTwoRounds());
    open();
    await threeCards();

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-tone", "rejected"));
    const deck = () => within(capsule()).getByRole("group", { name: "批阅" });
    // 变异「已拒绝的不给撤销」：这里等不到。
    fireEvent.click(await within(deck()).findByRole("button", { name: "撤销" }));

    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/change-items/a/revert"))).toBe(true),
    );
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "a" }), { kind: "undo" });
    expect(asked).not.toHaveBeenCalled();
    // 撤回拒绝不写作品：没有 PUT。「开着哪条」那一笔（`PUT /agent/open-thread`，单 32：进到新对话界面那一下就写）只进协作库、不写作品，不算。
    expect(calls.filter((call) => call.method === "PUT" && !call.url.endsWith("/agent/open-thread"))).toEqual([]);
    await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeInTheDocument());
    expect(within(deck()).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(within(deck()).queryByRole("button", { name: "撤销" })).toBeNull();
    expect(position()).toBe("1/3");
    expect(capsule()).toHaveAttribute("data-live-tone", "plain");
    expect(pendingHeads()).toHaveLength(3);

    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(within(transcript()).getByText("已采纳")).toBeInTheDocument());
    asked.mockRestore();
  });

  it("胶囊停着的那一条卡没画出来（它那一轮切到了「过程」）：应用 / 放弃 / 继续抽卡照样在；点「应用」真的写进正文、记上，切回「回复」那张卡已采纳", async () => {
    /*
      CONTROL 2026-09-23 返修 R1。~~登记挂在卡上，卡画出来才有~~：一轮切到「过程」页签，回复连同
      卡一起卸掉，胶囊停在它那一条上就一颗按钮都没有。预览开着时 `LiveDeckHost` 把这条对话每一条都
      登记一遍兜底。拿掉那一处（只剩卡上登记），这里一颗「应用」都等不到。
    */
    const calls = stub(threeInTwoRounds());
    open();
    await threeCards();

    fireEvent.click(pendingHeads()[1]);
    await waitFor(() => expect(position()).toBe("2/3"));
    // 第 2 张卡那一轮切到「过程」：卡卸掉了，侧栏只剩另外两张。
    fireEvent.click(within(sidebar()).getAllByRole("tab", { name: /^过程 · / })[1]);
    await waitFor(() => expect(pendingHeads()).toHaveLength(2));
    await act(async () => undefined);
    expect(position()).toBe("2/3");

    const deck = () => within(capsule()).getByRole("group", { name: "批阅" });
    await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeInTheDocument());
    expect(within(deck()).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(within(deck()).getByRole("button", { name: "继续抽卡" })).toBeInTheDocument();

    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    /*
      真的落盘：这一条交给了后端、后端写进了正文、记成已采纳。~~写正文那一笔（`PUT …/text`）带着改过的字出了门，之后才记「已采纳」（`PATCH …/status`）~~
      ——正文采纳搬到了后端（第 4 批，单子 order-adopt-b4），先写后记在后端那一趟里，这一头看的是那一趟发没发、书里有没有改过的字、条目记没记上。
    */
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.url.endsWith("/change-items/adopt") &&
            (call.body?.["itemIds"] as string[] | undefined)?.includes("b") === true,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(calls.backend.book.chapters.find((one) => one.id === "c3")?.text, "正文没写进去").toContain("浆色怎么也仿不出来"));
    expect(calls.some((call) => call.method === "PUT" && call.url.includes("/chapters/"))).toBe(false);
    // 记下之后跳到下一条待处理的（作者 2026-09-27）。
    await waitFor(() => expect(position()).toBe("3/3"));

    // 切回「回复」：那张卡是已采纳。
    fireEvent.click(within(sidebar()).getAllByRole("tab", { name: "回复" })[1]);
    await waitFor(() => expect(within(transcript()).getByText("已采纳")).toBeInTheDocument());
  });

  it("卡还在的时候，胶囊用的是卡上那一份：按胶囊上的「应用」，转圈的是侧栏那张卡", async () => {
    /*
      兜底那一份（`LiveDeckHost`）也登记着同一条；会话登记表按「卡优先」取。反过来（兜底优先），采纳在
      一个不画东西的面板里走，侧栏那张卡上的按钮一下都不变灰，作者看不见它在忙。
    */
    const calls = stub(threeInTwoRounds());
    open();
    await threeCards();
    const reads = () =>
      calls.filter((call) => call.method === "GET" && call.url.includes("/change-sets/s2/items")).length;
    const readsBefore = reads();

    fireEvent.click(pendingHeads()[1]);
    await waitFor(() => expect(position()).toBe("2/3"));
    // 等兜底那一份真的登记上：它挂上就读一遍清单，读回来才登记。没等到就点，考的只是「只有卡那一份」。
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const card = pendingHeads()[1].closest("li");
    if (card === null) throw new Error("那一条的卡不在 li 里");
    // 看「放弃」：写进正文之后判定跟着变，「应用」那一颗会直接消失，看不出忙没忙。
    const cardReject = within(card).getByRole("button", { name: "放弃" });
    expect(cardReject).not.toBeDisabled();

    fireEvent.click(
      within(within(capsule()).getByRole("group", { name: "批阅" })).getByRole("button", {
        name: "应用",
      }),
    );
    await waitFor(() => expect(cardReject).toBeDisabled());
    await waitFor(() => expect(within(transcript()).getByText("已采纳")).toBeInTheDocument());
  });

  /*
    ~~不在预览里时点一张已处理的卡：进入预览，队列 = 待处理 + 这一张，落在它身上~~——作者 2026-09-23：「点击已采纳/已放弃的
    卡片时可以跳转到该卡片，但是不再进入审阅提议」。~~点它只在侧栏里滚到它、闪一下~~：作者 10-28 起点卡身是展开 / 收起，这一条点的是卡身；
    10-29 起卡头 ↗ 进 live 看它当时的改动（`variants/card-jump-return.test.tsx`、`copy-everywhere.test.tsx`），不进这一次的队列。
  */
  it("点一张已采纳的卡：不进入预览（胶囊不出现、正文不锁）；预览开着时点它，光标也不挪到它身上", async () => {
    stub(threeInTwoRounds());
    open();
    await threeCards();

    // 直接在卡上应用第 2 条（不开预览）。
    const second = pendingHeads()[1].closest("li");
    if (second === null) throw new Error("那一条的卡不在 li 里");
    fireEvent.click(within(second).getByRole("button", { name: "应用" }));
    await within(transcript()).findByText("已采纳", undefined);
    const settled = sidebar().querySelector<HTMLElement>("li[data-settled]");
    if (settled === null) throw new Error("已采纳的那张卡不在");

    fireEvent.click(settled);
    await act(async () => undefined);
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(within(sidebar()).queryByRole("button", { name: "在主界面看" })).toBeNull();

    // 从一张待处理的卡进预览：这一次的队列只有待处理的两条。再点那张已采纳的——光标不动。
    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/2"));
    fireEvent.click(settled);
    await act(async () => undefined);
    expect(position()).toBe("1/2");
    expect(capsule()).not.toHaveAttribute("data-live-adopted");
  });

  /*
    作者 2026-09-24（P6）：「胶囊有时候出现的『在侧栏里看』是什么意思？看不懂，可以删掉。」定位不住 = 用不上 = 失败（P1），进入预览
    时不排它；**预览中途**变得用不上的那一条留在原位，胶囊上说「失败」——和卡首行那个 badge 同一个词。
  */
  it("预览中途变得用不上的那一条：胶囊上写「失败」，不给应用 / 放弃；侧栏那张卡也是失败", async () => {
    // 两轮各一条，第 2 条要改的「浸透一角」就在第 1 条要换掉的那一截里：第 1 条一应用，第 2 条就找不到了。
    stub([
      rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s2", 0, "浸透一角", "浸透了一角"),
    ]);
    const session = open();
    await waitFor(() => expect(pendingHeads()).toHaveLength(2));
    await act(async () => undefined);

    fireEvent.click(pendingHeads()[0]);
    await waitFor(() => expect(position()).toBe("1/2"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-adopted", ""));
    await waitFor(() =>
      expect(
        sidebar().querySelector('[data-proposed-item-id="x"] li[data-fold-block]'),
      ).toHaveAttribute("data-card-status", "failed"),
    );

    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    // 位置照旧（它还在这一次的队列里，总数不变），画不出来、不锁。
    expect(position()).toBe("2/2");
    // 读屏说「失败」（~~胶囊上一颗「失败」小签~~，作者 09-27：不再显示状态小签）；两条都有了结论，胶囊是全部处理完那一套。
    expect(capsule().querySelector("[data-live-status]")?.textContent).toBe("失败");
    expect(capsule().querySelector("[data-live-note]")).toBeNull();
    expect(within(capsule()).queryByText(/在侧栏里看/)).toBeNull();
    expect(session().liveTarget).toBeNull();
    expect(session().liveLocked).toBe(false);
    // 卡上一颗按钮都没有，胶囊上也不摆。
    for (const name of ["应用", "放弃", "继续抽卡"]) {
      expect(within(capsule()).queryByRole("button", { name })).toBeNull();
    }
  });
});
