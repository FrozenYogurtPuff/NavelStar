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
    session().noteProposalLocated(one.id, target, one.derivedFromItemId ?? null);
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
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    const gets = () =>
      stubbedSent.filter(
        (one) => one.method === "GET" && one.url.includes("/settings/collaboration"),
      ).length;
    const before = gets();

    const box = screen.getAllByLabelText(LIVE_MODE_LABEL)[0] as HTMLInputElement;
    fireEvent.click(box);
    await waitFor(() => expect(puts(stubbedSent)).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(currentLiveModeEnabled()).toBe(true);
    expect((screen.getAllByLabelText(LIVE_MODE_LABEL)[0] as HTMLInputElement).checked).toBe(true);
    /*
      **还要断「没多发那一趟读」。** 只断「开关还是原样」的话，`if (!result.ok)` 那一句
      改成「存不上也重读一遍」照样绿——后端根本没改，重读拿回来的还是旧值（试过）。
      分得开这两种写法的是：存不上就**什么都不做**，不去问一遍一定没变的东西。
    */
    expect(gets()).toBe(before);
  });

  it("重新打开：此刻之后的才亮，之前那一批不补亮", async () => {
    const sent = stubSettings({ live: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    arrive(rename("i1", "c1", "夜巡"));
    act(() => session().liveExit());
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    // 关着的这段时间里又来了一条：它连队都没排上。
    arrive(rename("i2", "c2", "名册二"));

    // 在协作栏那一处打开。
    fireEvent.click(screen.getAllByLabelText(LIVE_MODE_LABEL)[0]);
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

describe("两处开关是同一份", () => {
  it("在协作栏那一处改，设置页那一处跟着变", async () => {
    stubSettings({ live: true });
    current = null;
    render(
      <SessionProvider work={work} initialSurface="write">
        <Probe />
        <VariantA />
        {/* 设置页那一格直接挂在旁边：两处同时在屏幕上，才问得出「是不是同一份」。 */}
        <CollabPanel />
      </SessionProvider>,
    );
    await waitFor(() => expect(screen.getAllByLabelText(LIVE_MODE_LABEL)).toHaveLength(2));
    const boxes = () => screen.getAllByLabelText(LIVE_MODE_LABEL) as HTMLInputElement[];
    await waitFor(() => expect(boxes().every((one) => one.checked)).toBe(true));

    /*
      **各存一份的话，改一处另一处不动，而两边都不报错。** 这里改的是协作栏那一处，
      断的是设置页那一处也跟着关了——它们读的是同一份模块级 store。
    */
    fireEvent.click(boxes()[0]);
    await waitFor(() => expect(boxes().every((one) => !one.checked)).toBe(true));
  });
});

/**
 * 胶囊上那颗「退出」在非创作页上也要真的退出（2026-09-18，胶囊跟到三页之后）。
 *
 * 胶囊挪到三页外面那一层之后，作者会在故事计划 / 世界观页上按到这颗按钮——29 类里有
 * 12 类落在那两页。`liveExit` 是**收队列 + 落盘**两件事，两件都不许因为「人不在创作页」
 * 就少做一件：少了落盘，刷新之后 live 又自己亮起来，而作者刚做的动作是「别再管我」。
 */
describe("非创作页上的退出", () => {
  /** 改时刻的名字——落点在故事计划页的时间轴（夹具 `t1` 入司夜）。 */
  const renameTime = (id: string, title: string): ChangeItemView =>
    item({
      id,
      kind: "time.point.rename",
      target: { id: "t1" },
      payload: { title },
      base: {
        exists: true,
        title: "入司夜",
        description: "沈砚第一次值夜。世界按旧例运转。",
      },
    });

  it("在故事计划页上点胶囊的「退出」：队列收掉，那一格也落了盘", async () => {
    /*
      变异点（第 3 刀）：让非创作页上的「退出」只收队列、不落盘（比如按 `surface` 分岔
      成两条路）——`puts` 那一条当场红，而「这一屏不画了」照样绿。所以两件分开断，不能
      只断屏幕。
    */
    const sent = stubSettings({ live: true });
    open();
    await waitFor(() => expect(session().liveEnabled).toBe(true));

    // 先让 live 把人带到故事计划页，再在那一页上按退出。
    arrive(renameTime("i1", "初雪那夜"));
    expect(session().surface).toBe("plan");
    const capsule = document.querySelector("[data-live-capsule]") as HTMLElement | null;
    expect(capsule).not.toBeNull();

    fireEvent.click(
      within(capsule as HTMLElement).getByRole("button", { name: "退出 live mode" }),
    );

    // 一、这一屏收了：胶囊没了，新提议不再自动亮。
    await waitFor(() => expect(document.querySelector("[data-live-capsule]")).toBeNull());
    arrive(rename("i2", "c2", "名册二"));
    expect(session().liveTarget).toBeNull();

    // 二、落了盘：那一格被置成 false（和创作页上退出是同一条路）。
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    expect(JSON.parse(puts(sent)[0].body ?? "{}").liveModeEnabled).toBe(false);
  });
});
