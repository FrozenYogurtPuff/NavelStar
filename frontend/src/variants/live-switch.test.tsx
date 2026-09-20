import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { CollabPanel } from "../settings/CollabPanel";
import {
  currentLiveModeEnabled,
  reloadCollabSettings,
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
    session().noteProposalLocated(one.id, target, one.derivedFromItemId ?? null, 0);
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

  it("退出：落盘一条把这一格置 false 的 PUT，之后新提议不再自动亮", async () => {
    const sent = stubSettings({ live: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));
    arrive(rename("i1", "c1", "夜巡"));
    expect(session().liveTarget?.itemId).toBe("i1");

    act(() => session().liveExit());
    /*
      **退出 = 关掉那个全局开关**（prd 第 48 行）。只收内存里那一队的话，刷新之后它
      又自己亮起来——而作者刚做的动作是「别再管我」。
    */
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    expect(JSON.parse(puts(sent)[0].body ?? "{}").liveModeEnabled).toBe(false);

    arrive(rename("i2", "c2", "名册二"));
    expect(session().liveTarget).toBeNull();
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

  it("重新打开：此刻之后的才亮，之前那一批不补亮", async () => {
    const sent = stubSettings({ live: true });
    openWithPanel();
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    arrive(rename("i1", "c1", "夜巡"));
    act(() => session().liveExit());
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    // 关着的这段时间里又来了一条：它连队都没排上。
    arrive(rename("i2", "c2", "名册二"));

    // 在设置页那一处打开（2026-09-18 起只剩这一处）。
    fireEvent.click(liveBox());
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    /*
      **之前那一批不补亮**：作者关掉它的那段时间里错过的，他已经用脚投过票了；
      重新打开时一屏弹出五处 diff 是抢屏。
    */
    expect(session().liveNav).toBeNull();

    // 此刻之后的那一条照旧会亮。
    arrive(rename("i3", "c3", "青绫三"));
    expect(session().liveTarget?.itemId).toBe("i3");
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
  const wrapper = () =>
    document.querySelector("[data-live-capsule]")?.parentElement ?? null;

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
