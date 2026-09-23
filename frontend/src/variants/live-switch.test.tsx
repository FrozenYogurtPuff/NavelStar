import { useEffect } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { CollabPanel } from "../settings/CollabPanel";
import {
  currentLiveModeEnabled,
  reloadCollabSettings,
  setLiveModeEnabled,
} from "../settings/collabStore";
import { LIVE_MODE_LABEL } from "../settings/panel";
import { SessionProvider, useSession, type Session } from "../session";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import type { ChangeItemView } from "../api/writes";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * Live mode · L9：两处开关 + 退出要真的关掉它。
 *
 * ## 这一层问的是什么
 *
 * 开关那一格**跟人走、不跟书走**，住在 `GET/PUT /settings/collaboration` 里。这里问的是
 * 三件接线上的事：起手读它、退出落盘、以及「两处开关是同一份」。
 *
 * 那一份设置本身怎么读怎么写，`settings/collab.test.tsx` 自己钉；这里不重测。
 */

afterEach(restoreScrollProbe);

type Sent = { url: string; method: string; body: string | null };

/**
 * 后端那一份设置。`live` 是回包里的 `liveModeEnabled`；`getFails` 让那一趟读砸掉。
 *
 * 别的请求一律回一个空 `200`：这一套里挂的是整个 `VariantA`，它起手会去读不少东西，
 * 而这条测试只关心设置那一条。
 */
let stubbedSent: Sent[] = [];

function stubSettings(
  options: { live?: boolean; getFails?: boolean; putFails?: boolean } = {},
): Sent[] {
  const sent: Sent[] = [];
  stubbedSent = sent;
  /*
    **这份桩要记住 PUT 写进来的值。** 不记的话「退出之后落了盘」那一条会当场被自己
    打翻：退出 → PUT false → 前端重读一次 → 桩照旧回 true → 会话跟着又打开了。
    真后端会记住，桩不记就是在测一个不存在的世界。
  */
  let live = options.live ?? true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, method, body });
      if (url.includes("/settings/collaboration")) {
        if (method === "GET" && options.getFails === true) {
          return new Response("{}", { status: 500 });
        }
        if (method === "GET") {
          return new Response(
            JSON.stringify({
              collabNewThreadTimeoutMinutes: 30,
              collabNewThreadOnCrossChapterTimeout: false,
              liveModeEnabled: live,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (options.putFails === true) return new Response("{}", { status: 500 });
        const asked = body === null ? null : (JSON.parse(body) as { liveModeEnabled?: boolean });
        if (typeof asked?.liveModeEnabled === "boolean") live = asked.liveModeEnabled;
        return new Response(JSON.stringify({ saved: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return sent;
}

let current: Session | null = null;
/**
 * 每一次渲染时 `liveEnabled` 是什么，按先后记下来。
 *
 * 「开机就是关着的」和「先亮了一下、再被那个订阅纠正回去」在**最终状态**上一模一样
 * ——只断最终状态的话，把开机那一格写死成 `true` 照样绿。分得开它们的只有第一次
 * 渲染时的那个值。
 */
let seenEnabled: boolean[] = [];

function Probe() {
  current = useSession();
  seenEnabled.push(current.liveEnabled);
  return null;
}

function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

function open() {
  current = null;
  seenEnabled = [];
  render(
    <SessionProvider work={work} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

/**
 * 连设置页那一格一起挂。
 *
 * **2026-09-18 起屏幕上只剩这一处开关**：协作栏那一处作者撤掉了（「这个移动到设置里吧，
 * 现在在这里太丑了」）。要从界面上开关它，就得把设置页那一格也挂上——直接调
 * `setLiveModeEnabled` 也能改状态，但那样测的是 store，不是作者按得到的那颗。
 */
function openWithPanel() {
  current = null;
  seenEnabled = [];
  render(
    <SessionProvider work={work} initialSurface="write">
      <Probe />
      <VariantA />
      <CollabPanel />
    </SessionProvider>,
  );
}

/** 屏幕上那颗（只剩一处，所以是 `getByLabelText` 不是 `getAllByLabelText`）。 */
const liveBox = () => screen.getByLabelText(LIVE_MODE_LABEL) as HTMLInputElement;

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

function targetOf(one: ChangeItemView): LiveTarget {
  const located = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(located)) throw new Error(`夹具坏了：定位不住（${located.unlocatable}）`);
  return located;
}

const rename = (id: string, chapterId: string, title: string): ChangeItemView =>
  item({ id, kind: "chapter.rename", target: { chapterId }, payload: { chapterId, title }, base: { title: "旧名" } });

/** 一条提议到了、也读到了：两个信号都给足，该入队的就会入队（L10）。 */
function arrive(one: ChangeItemView) {
  const target = targetOf(one);
  act(() => {
    session().noteProposalArrived(one.id);
    session().noteProposalLocated(one.id, target, one.derivedFromItemId ?? null, 0, 1);
  });
}

const puts = (sent: Sent[]) =>
  sent.filter((one) => one.method === "PUT" && one.url.includes("/settings/collaboration"));

describe("live mode 的全局开关", () => {
  it("设置里是 `false`：新提议不自动亮", async () => {
    stubSettings({ live: false });
    open();
    // 那一趟读回来之前是 `true`（读不到按开着走），读回来之后跟着它关掉。
    await waitFor(() => expect(session().liveEnabled).toBe(false));

    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveNav).toBeNull();
    expect(session().liveTarget).toBeNull();
  });

  it("设置里是 `true`：新提议自动亮", async () => {
    stubSettings({ live: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget?.itemId).toBe("i1");
  });

  it("读不回来：按开着走，不崩", async () => {
    /*
      按关着走的话，作者没关过任何东西、屏幕却不再自己跳了，他说不清为什么。
    */
    stubSettings({ getFails: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget?.itemId).toBe("i1");
  });

  it("退出：只退出当前预览，不发关闭设置 PUT，勾选仍在；之后又给 AI 发了消息、它提了新的，不自动进入预览", async () => {
    /*
      作者 2026-09-23：「你点「退出」离开预览后，如果又给 AI 发了消息、它提了新的卡，不自动进入预览。」
      新的一轮开始（`noteRoundStart`，发了消息）也不把它拉回来；作者点一张卡才重新进入。
    */
    const sent = stubSettings({ live: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget?.itemId).toBe("i1");

    act(() => session().liveExit());
    expect(puts(sent)).toHaveLength(0);
    expect(session().liveEnabled).toBe(true);
    expect(session().liveActive).toBe(false);
    act(() => session().noteRoundStart());
    arrive(rename("i2", "c2", "名册二"));
    expect(session().liveTarget).toBeNull();
    expect(session().liveActive).toBe(false);
    expect(session().liveNav).toBeNull();
  });

  it("那一份已经读回来时，开机就是关着的——不先亮一下再被纠正", async () => {
    /*
      **这一条钉的是 `liveInit(currentLiveModeEnabled())` 那一句。** 挂会话之前先把那
      一份读回来（store 热着），会话起手就该按它走。

      判据是**第一次渲染时的那个值**，不是最终状态：写死成 `true` 的话最终也会被那个
      订阅纠正回 `false`，只断最终状态两边一样绿（CONTROL 2026-09-18 指出的那一处）。
    */
    stubSettings({ live: false });
    await act(async () => {
      await reloadCollabSettings();
    });
    expect(currentLiveModeEnabled()).toBe(false);

    open();
    expect(seenEnabled[0]).toBe(false);
    expect(seenEnabled.every((one) => one === false)).toBe(true);
  });

  it("存不上的时候，手上那一份和屏幕上那个开关都留在原样", async () => {
    /*
      存不上却把屏幕改了，作者看到的是一个「已经关了」的开关，而下次重开软件它还开着。
      所以 `setLiveModeEnabled` 存不成就**不重读**——手上那一份不动。
    */
    stubSettings({ live: true, putFails: true });
    openWithPanel();
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    // 设置页那一格要等它自己把那一份读回来才画得出这颗勾。
    await waitFor(() => expect(liveBox().checked).toBe(true));

    const gets = () =>
      stubbedSent.filter(
        (one) => one.method === "GET" && one.url.includes("/settings/collaboration"),
      ).length;
    const before = gets();

    fireEvent.click(liveBox());
    await waitFor(() => expect(puts(stubbedSent)).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(currentLiveModeEnabled()).toBe(true);
    expect(liveBox().checked).toBe(true);
    /*
      **还要断「没多发那一趟读」。** 只断「开关还是原样」的话，`if (!result.ok)` 那一句
      改成「存不上也重读一遍」照样绿——后端根本没改，重读拿回来的还是旧值（试过）。
      分得开这两种写法的是：存不上就**什么都不做**，不去问一遍一定没变的东西。
    */
    expect(gets()).toBe(before);
  });

  it("换 thread 的清账不吞掉子组件同次提交的 located", async () => {
    stubSettings({ live: true });
    function LocatedPanel() {
      const s = useSession();
      const id = s.threadPin?.threadId;
      useEffect(() => {
        if (id === "new-thread") {
          s.noteProposalLocated("new-item", targetOf(rename("new-item", "c1", "新")), null, 0, 1);
        }
      }, [id]);
      return null;
    }
    render(<SessionProvider work={work} initialSurface="write"><Probe /><LocatedPanel /></SessionProvider>);
    await act(async () => { await reloadCollabSettings(); });
    arrive(rename("old-item", "c2", "旧"));
    act(() => session().pinThread({ threadId: "new-thread" }));
    expect(session().liveNav).toBeNull();
    await act(async () => { await setLiveModeEnabled(false); });
    await act(async () => { await setLiveModeEnabled(true); });
    expect(session().liveTarget?.itemId).toBe("new-item");
    expect(session().liveNav?.total).toBe(1);
  });

  it("重开后才定位的 pending 仍入队，退出及换 thread 后不补亮历史", async () => {
    stubSettings({ live: true });
    openWithPanel();
    await act(async () => { await reloadCollabSettings(); });
    await act(async () => { await setLiveModeEnabled(false); });
    await act(async () => { await setLiveModeEnabled(true); });
    /*
      重新打开之后面板才读回来的那一条，**接进这一次的队列**（总数照实），但不会自己亮：它是
      这条对话里早就摆着的，不是刚流到的。~~当场亮起来~~——那一版把它当成了新到的提议。
    */
    act(() => session().noteProposalLocated("late", targetOf(rename("late", "c1", "迟到")), null, 0, 1));
    expect(session().liveNav).toMatchObject({ at: 0, total: 1 });
    act(() => session().liveStep(1));
    expect(session().liveTarget?.itemId).toBe("late");
    await act(async () => { await setLiveModeEnabled(false); });
    act(() => session().noteProposalLocated("off", targetOf(rename("off", "c2", "关闭")), null, 1, 1));
    expect(session().liveNav).toBeNull();
    await act(async () => { await setLiveModeEnabled(true); });
    expect(session().liveNav?.total).toBe(2);
    act(() => session().pinThread({ threadId: "other-thread" }));
    act(() => session().noteProposalLocated("history", targetOf(rename("history", "c3", "历史")), null, 0, 1));
    expect(session().liveNav).toBeNull();
  });

  it("首次打开不补亮；点第二张卡进入 live：三条全进导航、选中所点那条、本轮不再自动跳", async () => {
    stubSettings({ live: true });
    openWithPanel();
    await act(async () => { await reloadCollabSettings(); });
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    // 这三条只有面板报上来的「定位」，没有「到达」：它们是这条对话里的历史待处理。
    act(() => {
      session().noteProposalLocated("i1", targetOf(rename("i1", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("i2", targetOf(rename("i2", "c2", "二")), null, 1, 1);
      session().noteProposalLocated("i3", targetOf(rename("i3", "c3", "三")), null, 2, 1);
    });
    /*
      **首次打开不自动跳、不出胶囊**（CONTROL 2026-09-23 第 5 条）。~~live 开着时首次加载的
      pending 定位立即形成完整导航~~——Codex 09-22 那一版，一打开就被历史提议拽着走、正文被锁。
    */
    expect(session().liveNav).toBeNull();
    expect(session().liveLocked).toBe(false);

    vi.useFakeTimers();
    try {
      act(() => session().toggleChangePreview(targetOf(rename("i2", "c2", "二"))));
      // 总数是全部，不是 1/1；选中的是所点那一条，不是第一条。
      expect(session().liveNav).toMatchObject({ at: 2, total: 3, unseen: 2 });
      expect(session().liveTarget?.itemId).toBe("i2");
      // 前面那一条没被「顺路」亮一下：它不在屏幕上，也就没有浅影。
      expect(session().liveLayers.map((one) => one.target.itemId)).toEqual(["i2"]);
      // 作者点的是第二张：五秒之后不该被拽去第一张。
      act(() => { vi.advanceTimersByTime(5000); });
      expect(session().liveTarget?.itemId).toBe("i2");
    } finally { vi.useRealTimers(); }

    // 再点同一对话里另一张：还是那三条，不累积。
    act(() => session().toggleChangePreview(targetOf(rename("i3", "c3", "三"))));
    expect(session().liveNav).toMatchObject({ at: 3, total: 3, unseen: 1 });
  });

  it("预览开着时 AI 又提了新的：接在队尾、总数 +1；新一轮开始后它自动亮", async () => {
    stubSettings({ live: true });
    openWithPanel();
    await act(async () => { await reloadCollabSettings(); });
    act(() => {
      session().noteProposalLocated("i1", targetOf(rename("i1", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("i2", targetOf(rename("i2", "c2", "二")), null, 1, 1);
    });
    vi.useFakeTimers();
    try {
      act(() => session().toggleChangePreview(targetOf(rename("i1", "c1", "一"))));
      expect(session().liveNav).toMatchObject({ at: 1, total: 2 });

      // 作者在预览里又说了一句：新一轮开始，AI 提了一条新的。
      act(() => session().noteRoundStart());
      act(() => {
        session().noteProposalArrived("n");
        session().noteProposalLocated("n", targetOf(rename("n", "c3", "新到")), null, 2, 1);
      });
      // 变异点：新到的另起一队 / 不收——这里不是 3。
      expect(session().liveNav?.total).toBe(3);
      // 自动跳的规矩照旧：当前这一处停满 5 秒，刚流到的那一条亮起来。
      act(() => { vi.advanceTimersByTime(5000); });
      expect(session().liveTarget?.itemId).toBe("n");
      expect(session().liveNav).toMatchObject({ at: 3, total: 3 });
    } finally { vi.useRealTimers(); }
  });

  it("记过结论的，旧面板（更早一次读的清单）再报一次「待处理」不算数：进入预览时它不回来", async () => {
    /*
      每张卡底下各挂一个面板、各读各的清单。一张卡被采纳，只有它自己那个面板先重读；别的面板
      手里还是旧清单，作品一变就照旧清单再报一遍「它待处理」。这一份照收的话，刚处理的那一条
      就在目录里复活了——下一次进入预览它又回到队列里、总数多一格。
    */
    stubSettings({ live: true });
    openWithPanel();
    await act(async () => { await reloadCollabSettings(); });
    act(() => {
      session().noteProposalLocated("a", targetOf(rename("a", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("b", targetOf(rename("b", "c2", "二")), null, 1, 1);
    });
    act(() => {
      session().noteProposalSettled("a", "adopted", null, 0, 2);
      // 旧面板那一份：它还以为 a 待处理。
      session().noteProposalLocated("a", targetOf(rename("a", "c1", "一")), null, 0, 1);
    });

    act(() => session().toggleChangePreview(targetOf(rename("b", "c2", "二"))));
    // 变异点：旧消息照收——这里会是 2/2。
    expect(session().liveNav).toMatchObject({ at: 1, total: 1 });
  });

  it("撤回之后真的回到待处理（更晚一次读的清单这么说）：认，进入预览时它回来", async () => {
    /*
      作者 2026-09-23：「撤销后可以再应用」。撤回 = 回到采纳之前，后端把它放回 `pending`。
      「有结论之后又报待处理」从此分两种：旧清单的旧消息（上一条）和真的回来了（这一条），
      分它们的只有「清单是哪一次读的」。改回「记过结论就一律不认」这里就是 1/1。
    */
    stubSettings({ live: true });
    openWithPanel();
    await act(async () => { await reloadCollabSettings(); });
    act(() => {
      session().noteProposalLocated("a", targetOf(rename("a", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("b", targetOf(rename("b", "c2", "二")), null, 1, 1);
    });
    act(() => session().noteProposalSettled("a", "adopted", null, 0, 2));
    // 撤回之后面板重读（第 3 次读）：a 回到待处理。
    act(() => session().noteProposalLocated("a", targetOf(rename("a", "c1", "一")), null, 0, 3));
    // 还拿着第 2 次读那一份（「已采纳」）的面板再报一遍：不许把它按回去。
    act(() => session().noteProposalSettled("a", "adopted", null, 0, 2));

    act(() => session().toggleChangePreview(targetOf(rename("b", "c2", "二"))));
    expect(session().liveNav).toMatchObject({ at: 2, total: 2 });
  });

  it("胶囊退出后点非首张卡：三条全回导航、选中所点那条；已处理的不复活；换对话不混进来", async () => {
    const sent = stubSettings({ live: true });
    openWithPanel();
    await act(async () => { await reloadCollabSettings(); });
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    act(() => {
      session().noteProposalLocated("i1", targetOf(rename("i1", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("i2", targetOf(rename("i2", "c2", "二")), null, 1, 1);
      session().noteProposalLocated("i3", targetOf(rename("i3", "c3", "三")), null, 2, 1);
    });
    act(() => session().toggleChangePreview(targetOf(rename("i1", "c1", "一"))));
    expect(session().liveNav).toMatchObject({ at: 1, total: 3 });

    act(() => session().liveExit());
    // 退出只结束这一次预览：不写设置，勾照旧开着。
    expect(puts(sent)).toHaveLength(0);
    expect(session().liveEnabled).toBe(true);
    expect(session().liveActive).toBe(false);
    expect(session().liveNav).toBeNull();

    act(() => session().toggleChangePreview(targetOf(rename("i3", "c3", "三"))));
    expect(session().liveActive).toBe(true);
    expect(session().liveNav).toMatchObject({ at: 3, total: 3, unseen: 2 });
    expect(session().liveTarget?.itemId).toBe("i3");

    // i1 有了结论（面板每次重读都会再报一遍，报两次也一样）：之后再进入，它不回来。
    act(() => {
      session().noteProposalSettled("i1", "adopted", null, 0, 1);
      session().noteProposalSettled("i1", "adopted", null, 0, 1);
    });
    act(() => session().liveExit());
    act(() => session().toggleChangePreview(targetOf(rename("i2", "c2", "二"))));
    expect(session().liveNav).toMatchObject({ at: 1, total: 2, unseen: 1 });
    expect(session().liveTarget?.itemId).toBe("i2");

    // 设置里关掉再打开：同上，全部进导航，从第一处开始走。计时器要在假时钟下挂上才推得动。
    vi.useFakeTimers();
    try {
      await act(async () => { await setLiveModeEnabled(false); });
      await act(async () => { await setLiveModeEnabled(true); });
      expect(session().liveNav).toMatchObject({ at: 1, total: 2, unseen: 1 });
      expect(session().liveTarget?.itemId).toBe("i2");
      /*
        落在第一处上，**不自己往下走**：这一批都是早就摆着的卡，不是刚流到的（`streamed`）。
        ~~设置里打开是「开始 live」，照旧自动往下走~~——那一版把整批旧卡当成了新到的提议。
      */
      act(() => { vi.advanceTimersByTime(20_000); });
      expect(session().liveTarget?.itemId).toBe("i2");
    } finally { vi.useRealTimers(); }

    // 换一条对话：上一条的待处理一条都不带过来，点那边的卡也只有那边的。
    act(() => session().pinThread({ threadId: "another-thread" }));
    expect(session().liveNav).toBeNull();
    act(() => session().noteProposalLocated("j1", targetOf(rename("j1", "c1", "别处")), null, 0, 1));
    expect(session().liveNav).toBeNull();
    act(() => session().toggleChangePreview(targetOf(rename("j1", "c1", "别处"))));
    expect(session().liveNav).toMatchObject({ at: 1, total: 1, unseen: 0 });
  });
});

describe("开关只剩设置页那一处（2026-09-18 作者撤掉协作栏那一处）", () => {
  it("协作栏里一颗都没有 —— 撤掉的是入口，不是开关本身", async () => {
    /*
      作者原话：「这个移动到设置里吧，现在在这里太丑了」。

      **断的是「协作栏里没有」，不是「屏幕上只有一颗」**：后者在这个 render 里也绿，
      因为这里根本没挂设置页那一格——那样把 `CollabPanel` 一起删掉它照样绿。
      这里只挂 `VariantA`（协作栏在里面），所以这一条问的就是协作栏那一处在不在。
    */
    stubSettings({ live: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    expect(screen.queryAllByLabelText(LIVE_MODE_LABEL)).toHaveLength(0);
  });

  it("设置页那一处改了，会话跟着变 —— 开关和会话读的是同一份", async () => {
    /*
      原来这一条叫「在协作栏那一处改，设置页那一处跟着变」，问的是两处是不是同一份 store。
      入口只剩一处之后那个问法没了着落，但**底下那件事还在**：那一处和会话读的是不是同一份。
      各存一份的话，勾掉之后屏幕上是关的、而 live 照样自己跳。
    */
    stubSettings({ live: true });
    openWithPanel();
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    await waitFor(() => expect(liveBox().checked).toBe(true));

    fireEvent.click(liveBox());
    await waitFor(() => expect(liveBox().checked).toBe(false));
    await waitFor(() => expect(session().liveEnabled).toBe(false));

    // 关着的时候新提议不自动亮（会话真的跟着关了，不只是那颗勾变了样子）。
    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget).toBeNull();
  });
});

/**
 * 胶囊够宽才浮（作者 2026-09-20：「live mode 的胶囊仍然占高度，我希望它不改变原有的
 * 界面，是在上方float出现的，现在会将整体布局往下移动。」；CONTROL 裁的是 D 案：
 * 够宽就浮，窄了退回今天的占一行）。
 *
 * **jsdom 量不出「盖没盖住谁」**（那边没有排版），所以这里守的是**形态**：宽了不占高度、
 * 窄了占一行。真的「三页抬头零重叠」在 `e2e/live-capsule-float.spec.ts` 里量。
 */
describe("live 胶囊 · 够宽才浮", () => {
  const setWidth = (width: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  };
  /*
    外面那一层按它自己的标记找。~~`[data-live-capsule]` 的父元素~~：胶囊下面多了一格批阅框
    （2026-09-23）之后，那一行和外层之间隔着一层，按层级猜会猜到中间那一层上。
  */
  const wrapper = () =>
    document.querySelector("[data-live-capsule]")?.closest("[data-live-capsule-shell]") ?? null;

  it("够宽：浮着——那一层不占高度，位置不变", () => {
    setWidth(1440);
    open();
    arrive(rename("i1", "c1", "夜巡"));

    const shell = wrapper();
    expect(shell, "胶囊没亮，这一条问的不是它该问的事").not.toBeNull();
    /*
      「浮」在这一版的做法是**把外层压成 0 高**，不是绝对定位：位置和占一行时一模一样，
      只是不再把下面那一屏往下推。所以判据就是那一格在不在（`data-live-capsule-float`），
      外加它真的带着 `h-0`。
    */
    expect(shell).toHaveAttribute("data-live-capsule-float");
    expect((shell as HTMLElement).className).toMatch(/\bh-0\b/);
  });

  it("窄了：退回占一行——不浮，也就不会盖住谁", () => {
    setWidth(1024);
    open();
    arrive(rename("i1", "c1", "夜巡"));

    const shell = wrapper();
    expect(shell).not.toBeNull();
    // 窄档退回今天的行为：占一行、把内容往下推。今天那样本来就能用，不是坏的。
    expect(shell).not.toHaveAttribute("data-live-capsule-float");
    expect((shell as HTMLElement).className).not.toMatch(/\bh-0\b/);
    expect((shell as HTMLElement).className).toMatch(/\bpt-3\b/);
  });

  it("改窗宽会跟着换形态 —— 这是 D 案认下的那一处跳", () => {
    setWidth(1024);
    open();
    arrive(rename("i1", "c1", "夜巡"));
    expect(wrapper()).not.toHaveAttribute("data-live-capsule-float");

    act(() => {
      setWidth(1440);
      window.dispatchEvent(new Event("resize"));
    });

    // 换页不跳（三页共用这一枚），改窗宽才跳——这一条把那个取舍钉下来。
    expect(wrapper()).toHaveAttribute("data-live-capsule-float");
  });
});
