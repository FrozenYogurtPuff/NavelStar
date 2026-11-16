import { useEffect } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import type { ChangeItemView } from "../api/writes";
import { enterLiveThread, openProposalPopup } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";
import { openConversationTab } from "./conversationTab.testkit";

/**
 * ~~Live mode · L9：两处开关 + 退出要真的关掉它。~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的
 * 默认启用项，不再支持禁用。」设置里那一项、`collabStore` 里那两只手、会话订阅它的那一路一起拿掉了。
 *
 * ## 这一层问的是什么
 *
 * ~~开关那一格**跟人走、不跟书走**，住在 `GET/PUT /settings/collaboration` 里。这里问的是三件接线上的事：起手读它、退出落盘、以及「两处开关是
 * 同一份」。~~ 开关拿掉之后还在的几件事：老设置里还写着「关」也照样开着；胶囊上的「退出」只结束这一次预览，之后点卡、或者胶囊条上那颗「进入」
 * 重新进入时怎么算队列（待处理的全进、处理过的不复活、换对话不混进来）；live 的导航只有顶栏上那一条。
 *
 * 那一份设置本身怎么读怎么写，`settings/collab.test.tsx` 自己钉；这里不重测。
 */

afterEach(restoreScrollProbe);

/**
 * 后端那一份设置。`legacyLive` 给了，回包里就多带一个老后端的 `liveModeEnabled`（10-15 起后端不再回它，~~回包里的开关~~）。
 *
 * 别的请求一律回一个空 `200`：这一套里挂的是整个 `VariantA`，它起手会去读不少东西，而这条测试只关心设置那一条。~~这份桩要记住 PUT 写进来的值~~
 * ——没有开关可写了。
 */
function stubSettings(options: { legacyLive?: boolean } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/settings/collaboration")) {
        return new Response(
          JSON.stringify({
            collabNewThreadTimeoutMinutes: 30,
            collabNewThreadOnCrossChapterTimeout: false,
            ...(options.legacyLive === undefined ? {} : { liveModeEnabled: options.legacyLive }),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
}

let current: Session | null = null;
/*
 * ~~`seenEnabled`：每一次渲染时 `liveEnabled` 是什么，按先后记下来（「开机就是关着的」和「先亮了一下、再被订阅纠正回去」分得开它们的只有第一次
 * 渲染时的那个值）~~——作者 2026-10-15 开关拿掉了，`session.liveEnabled` 跟着没了。
 */

function Probe() {
  current = useSession();
  return null;
}

function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  // 右组新开一个对话标签：live 只跟看得见的对话标签（作者 11-16「回到主页就收掉」，`conversationTab.testkit.ts`）。
  openConversationTab();
}

/*
 * ~~`openWithPanel()`：连设置页那一格一起挂（屏幕上只剩设置页那一处开关）~~、~~`liveBox()`：屏幕上那颗开关~~——作者 2026-10-15 开关拿掉了。
 * 重新进入改从胶囊条上那颗「进入审阅提议」点（`liveEnter`，作者 10-15：「可以点击 进入 icon 按钮进入 livemode」）。
 */
const enterButton = () => screen.getByRole("button", { name: "进入审阅提议" });
// 提议条那一框里那一颗（横幅上那颗同名，作者 11-17 统一叫「退出审阅」）。
const exitButton = () => within(document.querySelector<HTMLElement>("[data-proposal-bar]")!).getByRole("button", { name: "退出审阅" });

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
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

/*
 * ~~「live mode 的全局开关」那一组里只问开关本身的几条~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，
 * 成为程序的默认启用项，不再支持禁用。」设置里那一项（`LIVE_MODE_LABEL`）、`currentLiveModeEnabled` / `setLiveModeEnabled`、`session.liveEnabled`
 * 和会话订阅它的那一路一起拿掉了，这几条没有对象：
 *
 * - ~~「设置里是 `false`：新提议不自动亮」~~、~~「设置里是 `true`：新提议自动亮」~~：合成下面第一条——设置里写着什么都照样亮；
 * - ~~「读不回来：按开着走，不崩」~~：会话不再读那一份，读不读得回来都没有分支可走；
 * - ~~「那一份已经读回来时，开机就是关着的——不先亮一下再被纠正」~~：开机那一格（`liveInit(currentLiveModeEnabled())`）没了，`liveInit()` 一律开着；
 * - ~~「存不上的时候，手上那一份和屏幕上那个开关都留在原样」~~：没有开关可存；
 * - ~~「退出：只退出当前预览，不发关闭设置 PUT，勾选仍在……」~~里「不发 PUT、勾选仍在」那半句：没有勾可取消；后半句（之后 AI 提了新的不自动进入）
 *   留成下面「退出之后」那一条。
 */
describe("live mode 永远开着；退出只结束这一次预览（作者 2026-10-15）", () => {
  it("老设置里还写着 `liveModeEnabled: false`：照样开着，新提议照样亮", async () => {
    /*
      10-15 之前关过开关的作者，设置文件里还留着那一格（后端不再读它；老后端还可能回它，前端不认、不报畸形）。先把那一份读回来（store 热着）
      再挂会话，起手读、订阅两种写法都躲不过。变异点：会话起手又按那一格走（~~`liveInit(currentLiveModeEnabled())`~~，或者订阅它、读回 `false`
      就关掉预览），这里 `liveActive` 是 false、一条都不亮。
    */
    stubSettings({ legacyLive: false });
    // ~~先把协作设置读回来（`reloadCollabSettings`，store 热着）~~：那一份连同 store 单 32 拿掉了，会话手上没有任何一处还能读到那一格；留一拍，同原来那一下的时机。
    await act(async () => undefined);

    open();
    expect(session().liveActive).toBe(true);
    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget?.itemId).toBe("i1");
  });

  it("退出之后又给 AI 发了消息、它提了新的：不自动进入预览；作者点一张卡才重新进入", () => {
    /*
      作者 2026-09-23：「你点「退出」离开预览后，如果又给 AI 发了消息、它提了新的卡，不自动进入预览。」~~新的一轮开始（`noteRoundStart`，发了消息）
      也不把它拉回来~~——那一下 10-15 随轮播拿掉了，一轮开始 live 本来就什么都不做。~~不发关闭设置 PUT，勾选仍在~~——没有勾了（作者 10-15）。
    */
    stubSettings();
    open();
    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget?.itemId).toBe("i1");

    fireEvent.click(exitButton());
    expect(session().liveActive).toBe(false);
    arrive(rename("i2", "c2", "名册二"));
    // 变异点：AI 新提的那一下不看 `active`（`fireReadyProposals` 里「预览没开就顺势进入」那一句去掉 `state.active`），退出之后新到的也顺势进入预览，这里亮着 i2。
    expect(session().liveTarget).toBeNull();
    expect(session().liveActive).toBe(false);
    expect(session().liveNav).toBeNull();

    // 点一张卡：重新进入，这条对话里待处理的两条一起进队，落在所点那一条上。
    act(() => session().toggleChangePreview(targetOf(rename("i2", "c2", "名册二"))));
    expect(session().liveActive).toBe(true);
    expect(session().liveNav).toMatchObject({ at: 2, total: 2 });
    expect(session().liveTarget?.itemId).toBe("i2");
  });

  it("换 thread 的清账不吞掉子组件同次提交的 located", () => {
    stubSettings();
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
    // ~~`reloadCollabSettings()`~~：会话不再读那一份设置（作者 10-15 开关拿掉了）。
    arrive(rename("old-item", "c2", "旧"));
    act(() => session().pinThread({ threadId: "new-thread" }));
    expect(session().liveNav).toBeNull();
    /*
      ~~设置里关掉再打开（`setLiveModeEnabled(false / true)`）：重新进入、此刻算队列~~——开关 10-15 拿掉了；重新进入走胶囊条上那颗「进入」那一下
      （`liveEnter`；这一套没挂 `VariantA`，没有那颗按钮，直接叫它）。变异点：换对话那一下的清账从 `useLayoutEffect` 换成 `useEffect`（父级的
      passive effect 跑在子组件报 located 之后），new-item 被清掉，这里进来之后一条都没有。
    */
    act(() => session().liveEnter());
    expect(session().liveTarget?.itemId).toBe("new-item");
    expect(session().liveNav?.total).toBe(1);
  });

  it("进入之后才定位的待处理仍入队、不自己亮；退出之后定位的不入队、再进入时一起算；换 thread 后不补亮历史", () => {
    stubSettings();
    open();
    act(() => session().noteProposalLocated("first", targetOf(rename("first", "c1", "头一条")), null, 0, 1));
    expect(session().liveNav).toBeNull();
    // ~~设置里关掉再打开（`setLiveModeEnabled(false / true)`）~~——开关 10-15 拿掉了；从胶囊条上那颗「进入」进来。
    fireEvent.click(enterButton());
    expect(session().liveNav).toMatchObject({ at: 1, total: 1 });
    /*
      这一条处理掉：光标停在已应用的那一格上，不在待处理的上——这时候晚到的那一条亮不亮才问得出来（光标停在待处理的上时，什么都不亮）。
      ~~重新打开时队列是空的、光标空着~~：开关拿掉之后进不了一个空队列（没有待处理的，胶囊条上没有「进入」）。
    */
    act(() => session().noteProposalSettled("first", "adopted", null, 0, 2));
    /*
      进入之后面板才读回来的那一条，**接进这一次的队列**（总数照实），但不会自己亮：它是这条对话里早就摆着的，不是刚流到的（`streamed`）。
      ~~当场亮起来~~——那一版把它当成了新到的提议。变异点：`restored` 也问 `lightFirst`、或者补进来的记成流过来的，这里亮着 late、2/2。
    */
    act(() => session().noteProposalLocated("late", targetOf(rename("late", "c2", "迟到")), null, 1, 1));
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });
    expect(session().liveTarget).toBeNull();
    act(() => session().liveStep(1));
    expect(session().liveTarget?.itemId).toBe("late");

    // ~~设置里关掉~~（10-15）：胶囊上「退出」。退出期间读到的那一条不进队。
    fireEvent.click(exitButton());
    act(() => session().noteProposalLocated("off", targetOf(rename("off", "c3", "关闭")), null, 2, 1));
    expect(session().liveNav).toBeNull();
    // 再进入：退出期间读到的那一条一起算进来，处理过的 first 不回来。
    fireEvent.click(enterButton());
    expect(session().liveNav?.total).toBe(2);
    act(() => session().pinThread({ threadId: "other-thread" }));
    act(() => session().noteProposalLocated("history", targetOf(rename("history", "c3", "历史")), null, 0, 1));
    expect(session().liveNav).toBeNull();
  });

  /*
    ~~「……、本轮不再自动跳」~~：名字里那半句是 10-15 之前的口径（点卡进来本轮停掉自动跳，`manual`）——作者 2026-10-15：「live mode不自动跳转，
    只要用户不点击，永远停留在第一条。」没有自动跳可停，判据（过一阵也不被拽去第一张）原样留着。
  */
  it("首次打开不补亮；点第二张卡进入 live：三条全进导航、选中所点那条，过一阵也不被拽去第一张", () => {
    stubSettings();
    open();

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
      // 作者点的是第二张：过一阵（~~五秒之后~~，最短停留 2026-10-11 撤了）也不该被拽去第一张。
      act(() => { vi.advanceTimersByTime(5000); });
      expect(session().liveTarget?.itemId).toBe("i2");
    } finally { vi.useRealTimers(); }

    // 再点同一对话里另一张：还是那三条，不累积。
    act(() => session().toggleChangePreview(targetOf(rename("i3", "c3", "三"))));
    expect(session().liveNav).toMatchObject({ at: 3, total: 3, unseen: 1 });
  });

  /*
    ~~「……；新一轮开始后它自动亮」~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」`noteRoundStart` 拿掉了，
    新到的那一条只排队；判据改成光标停在作者点的那一条上。
  */
  it("预览开着时 AI 又提了新的：接在队尾、总数 +1；光标停在作者点的那一条上，不跳过去", () => {
    stubSettings();
    open();
    act(() => {
      session().noteProposalLocated("i1", targetOf(rename("i1", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("i2", targetOf(rename("i2", "c2", "二")), null, 1, 1);
    });
    act(() => session().toggleChangePreview(targetOf(rename("i1", "c1", "一"))));
    expect(session().liveNav).toMatchObject({ at: 1, total: 2 });

    // 作者在预览里又说了一句，AI 提了一条新的。~~新一轮开始（`noteRoundStart`）~~——那一下 10-15 拿掉了。
    act(() => {
      session().noteProposalArrived("n");
      session().noteProposalLocated("n", targetOf(rename("n", "c3", "新到")), null, 2, 1);
    });
    // 变异点：新到的另起一队 / 不收——这里不是 3。
    expect(session().liveNav?.total).toBe(3);
    /*
      ~~自动跳的规矩照旧：刚流到的那一条亮起来——到的那一拍就亮~~——光标停在待处理的 i1 上，新到的只排队（作者 10-15）。变异点：照旧当场切过去
      （~~`advance`~~），这里亮着 n、3/3。
    */
    expect(session().liveTarget?.itemId).toBe("i1");
    expect(session().liveNav).toMatchObject({ at: 1, total: 3 });
  });

  it("记过结论的，旧面板（更早一次读的清单）再报一次「待处理」不算数：进入预览时它不回来", () => {
    /*
      每张卡底下各挂一个面板、各读各的清单。一张卡被采纳，只有它自己那个面板先重读；别的面板
      手里还是旧清单，作品一变就照旧清单再报一遍「它待处理」。这一份照收的话，刚处理的那一条
      就在目录里复活了——下一次进入预览它又回到队列里、总数多一格。
    */
    stubSettings();
    open();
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

  it("撤回之后真的回到待处理（更晚一次读的清单这么说）：认，进入预览时它回来", () => {
    /*
      作者 2026-09-23：「撤销后可以再应用」。撤回 = 回到采纳之前，后端把它放回 `pending`。
      「有结论之后又报待处理」从此分两种：旧清单的旧消息（上一条）和真的回来了（这一条），
      分它们的只有「清单是哪一次读的」。改回「记过结论就一律不认」这里就是 1/1。
    */
    stubSettings();
    open();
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

  it("胶囊退出后点非首张卡：三条全回导航、选中所点那条；已处理的不复活；再从胶囊条进入落在第一处；换对话不混进来", () => {
    stubSettings();
    open();
    act(() => {
      session().noteProposalLocated("i1", targetOf(rename("i1", "c1", "一")), null, 0, 1);
      session().noteProposalLocated("i2", targetOf(rename("i2", "c2", "二")), null, 1, 1);
      session().noteProposalLocated("i3", targetOf(rename("i3", "c3", "三")), null, 2, 1);
    });
    act(() => session().toggleChangePreview(targetOf(rename("i1", "c1", "一"))));
    expect(session().liveNav).toMatchObject({ at: 1, total: 3 });

    fireEvent.click(exitButton());
    // 退出只结束这一次预览（~~不写设置，勾照旧开着~~：作者 10-15 开关拿掉了）。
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
    fireEvent.click(exitButton());
    act(() => session().toggleChangePreview(targetOf(rename("i2", "c2", "二"))));
    expect(session().liveNav).toMatchObject({ at: 1, total: 2, unseen: 1 });
    expect(session().liveTarget?.itemId).toBe("i2");

    /*
      ~~设置里关掉再打开：同上，全部进导航，从第一处开始走~~——开关 10-15 拿掉了；退出之后从胶囊条上那颗「进入」进来，同上、落在第一处上。
      ~~计时器要在假时钟下挂上才推得动~~：live 早不挂计时器了（2026-10-11），假时钟只用来问「过一阵也不动」。
    */
    vi.useFakeTimers();
    try {
      fireEvent.click(exitButton());
      fireEvent.click(enterButton());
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

/*
 * ~~「开关只剩设置页那一处（2026-09-18 作者撤掉协作栏那一处）」那一组（2 条）~~：「协作栏里一颗都没有 —— 撤掉的是入口，不是开关本身」「设置页那一处
 * 改了，会话跟着变 —— 开关和会话读的是同一份」——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的
 * 默认启用项，不再支持禁用。」设置页那一处也撤了，开关本身没了，两条都没有对象（设置页那一格长什么样由 `settings/collab.test.tsx` 钉）。
 */

/**
 * ~~胶囊够宽才浮~~（作者 2026-09-20：「live mode 的胶囊仍然占高度，我希望它不改变原有的界面，是在上方float出现的，现在会将整体布局往下
 * 移动。」；CONTROL 裁的 D 案：够宽就浮，窄了退回占一行。这一组原来守的是那两种形态：宽了外层压成 `h-0`、窄了占一行、改窗宽跟着换）
 * ——**2026-10-05 胶囊并进协作栏那张「live mode」卡的抬头**（作者：「live mode的胶囊合并到侧边栏的 live mode section 中，拼到红框的
 * 地方里」），没有浮层、也就没有按窗宽分的两种形态。
 *
 * ~~换成守它现在的样子：不管窗多宽、改不改窗宽，live 的导航只有一行，就在那张卡里~~——**作者 2026-10-14 又把它挪到顶上**（「进入审阅提议 后，
 * live mode 胶囊显示位置改变：从上半栏中的顶栏（见图片绿框位置）移动到此处（见图片红框位置）」），那张卡改名「提议列表」、抬头只剩标题和收起箭头。
 * 守的换成：**不管窗多宽、改不改窗宽，live 的导航只有一行，是 `TopBar` 底下副标题那一行里的胶囊条（`LiveBar`），卡里一份都没有**。哪天又在卡里
 * 或者页面上别处另摆一份，「审阅提议导航」就数出两行。真浏览器里胶囊条和右边那一格一样宽、三页常驻在 `e2e/live-capsule-bar.spec.ts`。
 */
describe("live 导航只在那一条胶囊条里（~~顶栏~~ 协作栏最上面那一行；~~够宽才浮~~、~~在协作栏那张卡里~~）", () => {
  const setWidth = (width: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  };
  /** 页面上每一行「审阅提议导航」，连藏着的也数（多出来一份藏着也是第二份说法）。 */
  const navs = () => [...document.querySelectorAll<HTMLElement>('[role="group"][aria-label="审阅提议导航"]')];
  const expectOnlyInBar = () => {
    expect(navs()).toHaveLength(1);
    const bar = navs()[0];
    // ~~顶栏副标题那一行（`header [data-subtitle-row]`）~~：作者 11-14 批的左侧导航拆了顶栏，胶囊条挪进协作栏最上面那一行（`data-collab-head`）。
    expect(bar.closest("[data-collab-head] [data-live-bar]"), "那一行不是协作栏最上面那一行里的胶囊条").toBe(bar);
    // ~~那一行在 live 卡里、那张卡在协作栏那一格里~~（10-14 挪到顶上）。
    expect(bar.closest("[data-live-panel]"), "那一行还在「提议列表」那张卡里").toBeNull();
    // 计数也只有一格（「n/N」只说一遍）。
    expect(document.querySelectorAll("[data-live-count]")).toHaveLength(1);
  };

  for (const width of [1440, 1024]) {
    it(`窗宽 ${width}：live 的导航只有一行，在协作栏最上面那一行的胶囊条上（~~顶栏副标题那一行~~、~~在协作栏那张卡的抬头上~~）`, () => {
      setWidth(width);
      open();
      enterLiveThread();
      arrive(rename("i1", "c1", "夜巡"));
      // AI 顺势进的预览弹出栏收着（第二期 2c，`liveEnteredBy`）：胶囊条在那一栏最上面一格，先展开。
      openProposalPopup();
      expect(screen.getByRole("group", { name: "审阅提议导航" })).toBeVisible();
      expectOnlyInBar();
    });
  }

  it("改窗宽不换形态：还是同一行（同一个元素），还在顶栏上", () => {
    setWidth(1024);
    open();
    enterLiveThread();
    arrive(rename("i1", "c1", "夜巡"));
    openProposalPopup();
    const before = navs()[0];

    act(() => {
      setWidth(1440);
      window.dispatchEvent(new Event("resize"));
    });

    expectOnlyInBar();
    expect(navs()[0]).toBe(before);
  });
});
