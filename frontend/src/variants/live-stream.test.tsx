import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import type { ChangeItemView } from "../api/writes";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * Live mode · L10：AI 一边回答，主界面自己一条接一条跳。
 *
 * ## 这一层问的是什么
 *
 * 「第 N 条提议到了」（`CollabThread` 上抛）和「这一条读到了、落点是这个」
 * （`ChangeListPanel` 上抛）是**两个信号**，会话把它们对上才入队。这个文件从会话那两
 * 个口子进去，问的是**对上之后那台状态机和屏幕的行为**：排队、到了就跳（~~最短停留~~，作者 2026-10-11 撤了）、去重、退出。
 *
 * 两个信号各自是怎么产生的（段流上认新 id、清单读回来逐条定位），由
 * `VariantAWrite.test.tsx` 那一条端到端的守着——那一条才证明线真的接上了。
 *
 * ## 时间
 *
 * 用假时钟。`await sleep(5000)` 那种写法在这里会把一条五秒的测试变成真的五秒。~~「4999 不跳、5000 跳」这种边界~~——最短停留
 * 2026-10-11 撤了；钟还用来问「隔了一会儿到的第二条，到的那一拍就切过去」「过一阵也不亮」。
 */

afterEach(restoreScrollProbe);

let current: Session | null = null;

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
    <SessionProvider work={work} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  /*
    作者在正在说的那一条上（提议就是从那一条流过来的）。live 的导航 2026-10-05 起是协作栏那张「live mode」卡的抬头（~~浮在三页上头
    的胶囊~~），那张卡在「正在说的那一条」那一片里——停在「历史」目录上时它跟着那一片藏着（`LiveHead.tsx` 抬头记着这一种）。
  */
  enterLiveThread();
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

/** 一条提议 → L2 的落点，走屏幕上那一份 `WorkText`（不另抄一份夹具）。 */
function targetOf(one: ChangeItemView): LiveTarget {
  const located = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(located)) throw new Error(`夹具坏了：定位不住（${located.unlocatable}）`);
  return located;
}

/** 改第 n 章的名字——每一条落在不同的章上，跳过去看得出跳的是哪一条。 */
function rename(id: string, chapterId: string, title: string): ChangeItemView {
  return item({
    id,
    kind: "chapter.rename",
    target: { chapterId },
    payload: { chapterId, title },
    base: { title: "旧名" },
  });
}

/**
 * 「在此基础上继续修改」`from` 那一条改出来的新一版（L7）：同一章、另一个名字，
 * 身上记着「由哪一版改出」。
 */
function derived(
  id: string,
  from: string,
  chapterId: string,
  title: string,
): ChangeItemView {
  return { ...rename(id, chapterId, title), derivedFromItemId: from };
}

/**
 * 两个信号都给足：这一条才该入队。
 *
 * `rank` 是它在**卡片从上往下那一份次序**里的名次（面板 `ordered` 的下标）。缺省 0：
 * 全给 0 就是「一律追加」，和加名次之前一模一样——这一族多数用例问的是别的事。
 * 次序本身由「排队按卡片的次序」那一组专门问，那里逐条写明名次。
 */
function arriveAndLocate(one: ChangeItemView, rank = 0) {
  const target = targetOf(one);
  act(() => {
    session().noteProposalArrived(one.id);
    session().noteProposalLocated(one.id, target, one.derivedFromItemId ?? null, rank, 1);
  });
}

/**
 * 胶囊上那三个数。那一句说明（`note`）另有断言，这里剥掉，免得每一条都得写一遍 `null`；「全部处理完」（`done`，作者 09-27）、光标那一条的
 * 状态（`status`，同日，胶囊按它换色）同理，它们的判据在 `liveMode.test.ts`、`live-capsule-done.test.tsx`、`live-capsule-tone.test.tsx`。
 */
const nav = () => {
  const held = session().liveNav;
  if (held === null) return null;
  const { note, done, status, ...numbers } = held;
  void note;
  void done;
  void status;
  return numbers;
};
const showingId = () => session().liveTarget?.itemId ?? null;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("提议自己流过来", () => {
  it("两个信号都到了才入队，只有一个的时候一条都不亮", () => {
    open();
    const one = rename("i1", "c1", "夜巡");

    // 只有「到了」：变更集这一刻可能还没落库，入了就是跳到一页什么都没有的屏幕。
    act(() => session().noteProposalArrived("i1"));
    expect(nav()).toBeNull();
    expect(showingId()).toBeNull();

    // 只有「读到了」：作者打开一根**旧**脉络时面板会把历史条目全读回来并逐条定位，
    // 照它们跳等于一开页面就被历史提议拽着走。
    act(() => session().noteProposalLocated("i2", targetOf(rename("i2", "c2", "名册二")), null, 1, 1));
    expect(nav()).toBeNull();

    /*
      对上了才入队，并且当场亮起来。预览这时还没开，所以**顺势进入、此刻算队列**（CONTROL
      2026-09-23）：这条对话里已经摆着的待处理 i2 也在这一次的队列里，总数是 2——但它不会
      自己亮，亮的是刚流到的 i1。
    */
    act(() => session().noteProposalLocated("i1", targetOf(one), null, 0, 1));
    expect(showingId()).toBe("i1");
    expect(nav()).toEqual({ at: 1, total: 2, unseen: 1 });
    act(() => void vi.advanceTimersByTime(20_000));
    expect(showingId()).toBe("i1");
  });

  it("定位不住的不进队列；预览中途变得定位不住的那一条留在原位，胶囊上说「失败」", () => {
    /*
      ~~定位不住的也占一格（总数照实），走到那一处胶囊上说「在侧栏里看」~~——作者 2026-09-24：「胶囊有时候出现的『在侧栏里看』是
      什么意思？看不懂，可以删掉。」定位不住 = 用不上，按 P1 是失败、不进队列（P6）。
    */
    open();
    act(() => {
      session().noteProposalArrived("i9");
      session().noteProposalLocated("i9", null, null, 0, 1);
    });
    // 没流进来：预览没被它拽开，也没有一格。
    expect(nav()).toBeNull();
    expect(showingId()).toBeNull();

    // 一条对得上的流过来：这一次的队列只有它。
    const one = rename("i1", "c1", "夜巡");
    arriveAndLocate(one, 1);
    expect(showingId()).toBe("i1");
    expect(nav()).toEqual({ at: 1, total: 1, unseen: 0 });
    expect(session().liveNav?.note).toBeNull();

    // 作品在它底下变了，它这会儿定位不住：原位留着、不画，胶囊上说「失败」——和卡上那个 badge 同一个词。
    act(() => session().noteProposalLocated("i1", null, null, 1, 2, true));
    expect(nav()).toEqual({ at: 1, total: 1, unseen: 0 });
    expect(session().liveNav?.note).toBe("失败");
    expect(showingId()).toBeNull();
    expect(session().liveLocked).toBe(false);
  });

  it("按产生顺序跳：先到的先亮，后到的一到就切过去", () => {
    // ~~后到的排在后面等（停够 5 秒才亮）~~——作者 2026-10-11 撤了最短停留：「只要下一条出来了就可以切换」。
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    expect(showingId()).toBe("i1");
    expect(nav()).toEqual({ at: 1, total: 1, unseen: 0 });
    arriveAndLocate(rename("i2", "c2", "名册二"));
    expect(showingId()).toBe("i2");
    expect(nav()).toEqual({ at: 2, total: 2, unseen: 0 });
  });

  it("两条相隔 100 毫秒流过来：第二条到了当场切过去，不等（作者 2026-10-11）", () => {
    /*
      ~~「最短停留：4999 毫秒不跳，5000 毫秒跳」~~——作者 2026-10-11：「没必要设置最低切换下一条的速度，只要下一条出来了就可以切换」。
      修之前这一条红在「i2 到了那一拍」：那时 i1 亮了才 100 毫秒，要等满 5 秒。
    */
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    expect(showingId()).toBe("i1");
    act(() => void vi.advanceTimersByTime(100));
    arriveAndLocate(rename("i2", "c2", "名册二"));
    // 不推钟：到的那一拍就切过去了。
    expect(showingId()).toBe("i2");
    expect(nav()).toEqual({ at: 2, total: 2, unseen: 0 });
    // 屏幕跟着换到第 2 章（`landAt`），不是只有胶囊上的数变了。
    expect(session().chapterId).toBe("c2");
  });

  /**
   * **排队的次序 == 卡片从上往下的次序**（作者 2026-09-20：「live mode 显示的顺序应该和
   * proposal 卡片从上往下看的顺序一致。后提出的 proposal 应该在对话显示的后面。」）。
   *
   * 名次（`rank`）由面板给——它owns那一份次序，卡片就是按它画的（`ChangeListPanel` 的
   * `ordered`，那一头的判据在「提议的次序 · 一份顺序两处共用」）。这一头只按名次插队，
   * **自己不排**：自己排就是第二份顺序，两处迟早分岔而且没人看得见。
   */
  describe("排队按卡片的次序", () => {
    /**
     * live 一步步走过去，把 itemId 按次序收下来。
     *
     * **先退到队首再走**：光标停在哪儿取决于这一批事件里谁最后亮过，而这一组问的是
     * 「整条队列是什么次序」。不退的话走出来的是「从光标往后那一截」——头一版就是这么
     * 写的，`i1 i2 i3` 那一条走出来是 `i2 i3`，看着像队列错了，其实是探针错了。
     */
    function walk(total: number): string[] {
      for (let guard = 0; guard < total + 2; guard += 1) {
        if (nav()?.at === 1) break;
        act(() => session().liveStep(-1));
      }
      const seen: string[] = [];
      for (let step = 0; step < total; step += 1) {
        const now = showingId();
        if (now !== null) seen.push(now);
        act(() => session().liveStep(1));
      }
      return seen;
    }

    it("晚定位的那一条回到它自己的名次上，不掉到队尾", () => {
      /*
        **这是作者报的那个毛病本身。** 先报「定位不住」、面板重读后再报「定得住」，是这条
        路上的正常时序（落点还没进作品、章还没载回来都会这样）。2026-09-20 复现过：卡片
        是 `i1 i2 i3`，而 live 走成 **`i2 i3 i1`**——队列当时按「谁先变得可用」排。
      */
      open();
      const items = [
        rename("i1", "c1", "一"),
        rename("i2", "c2", "二"),
        rename("i3", "c3", "三"),
      ];
      act(() => {
        for (const one of items) session().noteProposalArrived(one.id);
      });
      // i1 这一刻定位不住，另外两条先定住。
      act(() => {
        session().noteProposalLocated("i1", null, null, 0, 1);
        session().noteProposalLocated("i2", targetOf(items[1]), null, 1, 1);
        session().noteProposalLocated("i3", targetOf(items[2]), null, 2, 1);
      });
      // 过一会儿 i1 也定得住了（面板重读一次）。
      act(() => session().noteProposalLocated("i1", targetOf(items[0]), null, 0, 1));

      expect(nav()?.total).toBe(3);
      expect(walk(3)).toEqual(["i1", "i2", "i3"]);
    });

    it("次序整份倒过来，走过去的也整份倒过来 —— 不是碰巧按到达顺序对上的", () => {
      /*
        **反向那一刀**：名次按 `3 2 1` 给，走过去就得是 `i3 i2 i1`。

        少了这一条，「按名次排」和「按到达顺序排」在判据上分不开——上面那一条里两者
        恰好都给出 `i1 i2 i3`。
      */
      open();
      const items = [
        rename("i1", "c1", "一"),
        rename("i2", "c2", "二"),
        rename("i3", "c3", "三"),
      ];
      arriveAndLocate(items[0], 2);
      arriveAndLocate(items[1], 1);
      arriveAndLocate(items[2], 0);

      expect(walk(3)).toEqual(["i3", "i2", "i1"]);
    });

    it("后提出的那一条排在最后，不插到前面", () => {
      open();
      arriveAndLocate(rename("i1", "c1", "一"), 0);
      arriveAndLocate(rename("i2", "c2", "二"), 1);
      expect(nav()?.total).toBe(2);

      // 又提了一条，名次在最后。
      arriveAndLocate(rename("i3", "c3", "三"), 2);
      expect(walk(3)).toEqual(["i1", "i2", "i3"]);
    });

    it("在正看着的那一条前面插一条：胶囊上的「第几处」跟着挪，画的还是同一处", () => {
      /*
        `showing` 是队列里的**下标**，不是 id。在它前面插一条，它指的就不再是同一处了
        ——屏幕上画着 A，胶囊却说「第 2 处」而第 2 处已经是 B。两样只能一起算
        （`insertByRank`）。
      */
      open();
      arriveAndLocate(rename("i2", "c2", "二"), 1);
      expect(showingId()).toBe("i2");
      expect(nav()).toEqual({ at: 1, total: 1, unseen: 0 });
      /*
        作者按了一下「上一处」（已经在队首），本轮归他：晚到的那一条只插队、不亮。~~不按也不亮（停够 5 秒才轮到它）~~——2026-10-11 起
        到了就亮，那样屏幕上换成了它，问不出「画的还是同一处」。
      */
      act(() => session().liveStep(-1));

      // 名次 0 的那一条晚到，插到它前面。
      arriveAndLocate(rename("i1", "c1", "一"), 0);
      // 画的还是它，只是「第几处」从 1 变成 2。
      expect(showingId()).toBe("i2");
      expect(nav()).toEqual({ at: 2, total: 2, unseen: 1 });
    });
  });

  /**
   * **本轮走过的那几处留在屏幕上**（作者 2026-09-20：「应该保持前 T-1 个 step 和最新的
   * T step 同时显示」）。
   *
   * 这一组问的是**哪几处算走过的、按什么次序给**；「浅怎么叠」是影子那一层的事，判据在
   * `liveShadow.test.ts` 的「叠加 · 前面走过的那几处留在屏幕上」。
   */
  describe("叠加 · 屏幕上同时画着哪几层", () => {
    const ids = () => session().liveLayers.map((one) => one.target.itemId);
    const faints = () => session().liveLayers.map((one) => one.faint);

    /** 走到第 T 处：前 T-1 条都亮过一遍。 */
    function walkTo(count: number) {
      for (let step = 1; step < count; step += 1) {
        act(() => session().liveStep(1));
      }
    }

    it("走到第 3 处时，前两处仍在层里，而且只有当前这一处不是浅的", () => {
      open();
      arriveAndLocate(rename("i1", "c1", "一"), 0);
      arriveAndLocate(rename("i2", "c2", "二"), 1);
      arriveAndLocate(rename("i3", "c3", "三"), 2);
      walkTo(3);

      expect(showingId()).toBe("i3");
      // **次序就是队列的次序**（= 卡片从上往下那一份），当前这一条排在最后。
      expect(ids()).toEqual(["i1", "i2", "i3"]);
      expect(faints()).toEqual([true, true, false]);
    });

    it("还没走到的那几处不在层里 —— 叠的是「走过的」，不是「队列里全部」", () => {
      /*
        只按「在队列里」给的话，AI 刚提完一轮、作者一处都还没看，屏幕上就先铺满了几十条
        浅影。作者说的是「前 T-1 个 step」，走过才算。
      */
      open();
      arriveAndLocate(rename("i1", "c1", "一"), 0);
      // 作者接管本轮，后两条只排队（~~不接管也只排队、停够 5 秒才轮到~~——2026-10-11 起到了就亮，那时它们就是走过的了）。
      act(() => session().liveStep(-1));
      arriveAndLocate(rename("i2", "c2", "二"), 1);
      arriveAndLocate(rename("i3", "c3", "三"), 2);

      expect(showingId()).toBe("i1");
      expect(ids()).toEqual(["i1"]);
    });

    it("从 8/8 后退到 7/8：未来提议的 diff 和正文内容完全消失", () => {
      open();
      const first = rename("i1", "c1", "第七处");
      const second = rename("i2", "c2", "第八处");
      arriveAndLocate(first, 0);
      arriveAndLocate(second, 1);
      walkTo(2);
      expect(showingId()).toBe("i2");
      expect(ids()).toEqual(["i1", "i2"]);
      expect(document.body.textContent).toContain("第八处");

      act(() => session().liveStep(-1));
      expect(showingId()).toBe("i1");
      expect(ids()).toEqual(["i1"]);
      expect(faints()).toEqual([false]);
      expect(document.body.textContent).toContain("第七处");
      expect(document.body.textContent).not.toContain("第八处");
    });

    it("采纳其中一处：它退出屏幕，其余不受影响", () => {
      open();
      arriveAndLocate(rename("i1", "c1", "一"), 0);
      arriveAndLocate(rename("i2", "c2", "二"), 1);
      walkTo(2);
      expect(ids()).toEqual(["i1", "i2"]);

      // 处理掉第一处：它没有 diff 可画了，不留浅影（CONTROL 的口径）。
      act(() => session().noteProposalSettled("i1", "adopted", null, 0, 1));
      expect(ids()).toEqual(["i2"]);
      expect(showingId()).toBe("i2");
    });

    it("新一轮开始：层清空，不把上一轮的浅影带过来", () => {
      open();
      arriveAndLocate(rename("i1", "c1", "一"), 0);
      arriveAndLocate(rename("i2", "c2", "二"), 1);
      walkTo(2);
      expect(ids()).toEqual(["i1", "i2"]);

      /*
        **清空走的是 `enable`**（`liveInit` 从头开始），和「重新打开 live mode」同一条路
        ——累加的范围是「本轮」，这是 CONTROL 定的口径。`round` 那一支只恢复自动跳、
        不清队列，所以这里扳的是前者。
      */
      act(() => session().liveExit());
      expect(ids()).toEqual([]);
    });
  });

  it("同一条又来一次：合到原来那一条上，不排第二次", () => {
    open();
    const one = rename("i1", "c1", "夜巡");
    arriveAndLocate(one);
    expect(nav()?.total).toBe(1);

    /*
      去重**按 itemId**，不按标题：同一条提议改过一版之后标题会变（这里第二次来的是
      同一个 id、不同的新名字），按标题去重就会排成两条，作者被同一处拽着跳两回。
    */
    act(() =>
      session().noteProposalLocated("i1", targetOf(rename("i1", "c1", "改成别的名字")), null, 0, 1),
    );
    expect(nav()?.total).toBe(1);
    expect(showingId()).toBe("i1");
  });

  it("退出：队列清空，之后新到的不再自动亮", () => {
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    expect(showingId()).toBe("i1");

    act(() => session().liveExit());
    expect(nav()).toBeNull();
    expect(showingId()).toBeNull();

    // 退出之后新来的一条：不入队、不亮。普通模式没有这条队。
    arriveAndLocate(rename("i3", "c3", "青绫三"));
    expect(nav()).toBeNull();
    expect(showingId()).toBeNull();

    // 过一阵也不许把它亮出来（~~到点那一下：退出时计时器要拆掉~~——2026-10-11 起 live 不再挂计时器）。
    act(() => void vi.advanceTimersByTime(10000));
    expect(showingId()).toBeNull();
  });

  it("胶囊只显示当前位置，不显示「还有 N 处没看」", () => {
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    // 要有「没看过」的，得是作者接管本轮之后流过来的（2026-10-11 起自动跳开着时到了就亮）。
    act(() => session().liveStep(-1));
    arriveAndLocate(rename("i2", "c2", "名册二"));
    arriveAndLocate(rename("i3", "c3", "青绫三"));
    // 亮着第一条，剩下两条仍由状态机记录，但胶囊不显示提示。
    expect(nav()).toEqual({ at: 1, total: 3, unseen: 2 });
    expect(screen.queryByText("还有 2 处没看")).not.toBeInTheDocument();

    // ~~停够 5 秒自动走到第 2 处~~：作者自己按「下一处」。
    act(() => session().liveStep(1));
    expect(nav()).toEqual({ at: 2, total: 3, unseen: 1 });
    expect(screen.queryByText("还有 1 处没看")).not.toBeInTheDocument();
  });

  it("同一处的新一版并进那一处：胶囊上还是一处，主界面只画一版", () => {
    /*
      L7：作者在卡上写了「这段再收一点」，AI 照他那句话又出一版。两版说的是**同一处**
      （这里是同一章的名字），所以：

      - 「第几处」不变——各占一处的话胶囊会报「2/2」，而那两「处」指的是同一
        个地方；
      - 主界面上一次只画一版——两套红绿叠在同一处看不清，作者 09-17 选的就是这条。

      两版的新名字**一个字都不重**，不然「画的是哪一版」在 textContent 上分不开。
    */
    open();
    arriveAndLocate(rename("v1", "c1", "夜巡"));
    expect(nav()).toEqual({ at: 1, total: 1, unseen: 0 });
    expect(document.body.textContent).toContain("夜巡");

    arriveAndLocate(derived("v2", "v1", "c1", "青绫"));

    // 变异点：并进那一支去掉（当成队尾新来的一处），这里就是 `total: 2`。
    expect(nav()).toEqual({ at: 1, total: 1, unseen: 0 });
    expect(showingId()).toBe("v2");
    // 变异点：主界面同时画两版——旧那一版的名字会跟着留在屏幕上。
    expect(document.body.textContent).toContain("青绫");
    expect(document.body.textContent).not.toContain("夜巡");
  });

  it("胶囊上切回第 1 版，主界面画的就换回第 1 版", () => {
    open();
    arriveAndLocate(rename("v1", "c1", "夜巡"));
    arriveAndLocate(derived("v2", "v1", "c1", "青绫"));

    const capsule = screen.getByRole("group", { name: "live mode 导航" });
    // 只有一版的时候整格不画，所以这两颗的存在本身也是判据。
    expect(screen.getByRole("button", { name: "看第 2 版" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    act(() => {
      screen.getByRole("button", { name: "看第 1 版" }).click();
    });

    // 变异点：切版本之后画的还是原来那一版——这三条一起红。
    expect(showingId()).toBe("v1");
    expect(document.body.textContent).toContain("夜巡");
    expect(within(capsule).getByRole("button", { name: "看第 1 版" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("胶囊不再为未看提示预留或渲染可缩小的格子", () => {
    /*
      1024 档量出来的账（~~数字与量法写在 `LiveCapsule.tsx` 那段注释里~~，那个文件 2026-10-05 随浮着的胶囊删了，原文在 git 历史里）：
      满编要 452px，而正文那一列只给 396px。谁让位不能靠碰运气——改之前浏览器挑中的是「n/N」，把它折成三行，整枚胶囊撑成一坨。
      今天这一行在协作栏那张卡的抬头上，窄到 260 时折的是批阅那一组（`LiveHead.tsx` 抬头「一行放不下的时候」），这两格照旧不许让位。

      jsdom 不排版，量不出像素，所以这一条钉的是**那几个类**：哪一格不许折行、哪一格
      可以缩。拆掉任一处，1024 档的版面就回到改之前那个样子。
    */
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    arriveAndLocate(rename("i2", "c2", "名册二"));
    const capsule = screen.getByRole("group", { name: "live mode 导航" });

    const position = capsule.querySelector("[data-live-count]");
    expect(position?.className).toContain("shrink-0");
    expect(position?.className).toContain("whitespace-nowrap");

    // 不再有未看提示格；退出那一颗照旧 `shrink-0`，永远整颗在。
    expect(screen.queryByText(/还有 \d+ 处没看/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "退出 live mode" }).className).toContain("shrink-0");
  });

  it("只有一版时，胶囊上不摆「第几版」", () => {
    open();
    arriveAndLocate(rename("v1", "c1", "夜巡"));
    expect(screen.queryByRole("button", { name: "看第 1 版" })).not.toBeInTheDocument();
  });

  it("正文那一族自己流过来：切到那一章，正文上换成带颜色的那一份", () => {
    /*
      prd 验收第 1 条的正身：「AI 每产生一条提议，主界面就跳到这条提议所在的页面和位置，
      在原内容上叠加红删绿增」。

      **上面几条走的都是改章名**（落点是树上一行）。正文那一族是另一条落点分支：它要
      把人带到那一章，并且把正文整块换成预览那一份（`changePreview`）。这两族共用的
      只有排队那一层，落点各走各的——只测一族，另一族的落点断了照样全绿。
    */
    open();
    const chapters = session().planWork.chapters;
    const target = chapters[1];
    const anchor = target.text.slice(0, 6);
    expect(anchor.length).toBe(6);

    arriveAndLocate(
      item({
        id: "t1",
        kind: "text.replace",
        target: { chapter_id: target.id, anchor },
        payload: { text: "换上去的那一句。" },
        base: { exists: true, chapter_id: target.id, text: target.text },
      }),
    );

    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe(target.id);
    expect(showingId()).toBe("t1");
    // 正文上那一份是**换完之后**的整章：预览里有新那一句，原来那一截没了。
    const preview = session().changePreview;
    expect(preview?.chapterId).toBe(target.id);
    expect(preview?.text).toContain("换上去的那一句。");
    expect(preview?.text.includes(anchor)).toBe(false);
  });

  it("作者按过前进之后本轮不再自动跳；新一轮开始就恢复", () => {
    /*
      prd 第 38 行：「作者手动后退 / 前进后本轮不再自动跳，新提议排队显示「还有 N 处
      没看」，**下一轮恢复**」。

      L11 对账时发现：`liveMode` 里放开那道闸的是 `{kind:"round"}`，而**当时全仓没有
      一处发它**（同 `settled`）。也就是说作者按过一次前进，这一次打开里就再也不会自动
      跳了——而屏幕上没有一处会报错。这一条钉的就是那条线。
    */
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    act(() => {
      screen.getByRole("button", { name: "下一处" }).click();
    });

    // 接管之后：新到的只排队，不抢屏幕（过一阵也不亮）。
    arriveAndLocate(rename("i2", "c2", "名册二"));
    act(() => void vi.advanceTimersByTime(5000));
    expect(showingId()).toBe("i1");
    expect(nav()).toEqual({ at: 1, total: 2, unseen: 1 });

    // 新的一轮开始（`CollabThread` 在 `send` 发出去那一下上报）：当场跳到排着的那一条（~~再等 5 秒~~，2026-10-11）。
    act(() => session().noteRoundStart());
    expect(showingId()).toBe("i2");
  });

  it("换页不中止这一轮：人被带到创作页之后，下一条照旧自己跳", () => {
    /*
      这一轮的队伍活在会话上（LB 那个常驻协作格换页也不卸），所以跳转本身换了页
      也不打断它。起手停在故事计划页，第一条把人带到创作页，第二条照样到了就跳（~~按时跳~~，2026-10-11 撤了最短停留）。
    */
    open();
    expect(session().surface).toBe("plan");
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c1");

    arriveAndLocate(rename("i2", "c2", "名册二"));
    expect(showingId()).toBe("i2");
    expect(session().chapterId).toBe("c2");
  });
});

/**
 * 生成时的轮播（作者 2026-10-11：「上面proposal轮播可以提示正在轮播中，并且没必要设置最低切换下一条的速度，只要下一条出来了就可以切换。
 * 全部都生成结束，生成完成后，自动跳转回第一条等待用户审批。」）。
 *
 * 会话这一层：一轮的两头（`noteRoundStart` / `noteRoundEnd`，`CollabThread` 报上来的）进去，问胶囊下面那一句「轮播中」和光标停在哪。
 * 状态机那一层的判据在 `liveMode.test.ts`「生成时的轮播」「「轮播中」」「生成完跳回第一条待处理的」；一轮的两头是怎么报上来的在
 * `CollabThread.test.tsx`「一轮结束时报一次」；整条链（段流 → 会话 → 胶囊）在 `VariantAWrite.test.tsx`。
 */
describe("生成时的轮播（作者 2026-10-11）", () => {
  /** 胶囊下面那一句。 */
  const carousel = () => document.querySelector<HTMLElement>("[data-live-carousel]");
  /** 一轮里三条流过来（各落一章），光标停在第三条上。 */
  function threeStreamed() {
    open();
    act(() => session().noteRoundStart());
    arriveAndLocate(rename("i1", "c1", "夜巡"), 0);
    arriveAndLocate(rename("i2", "c2", "名册二"), 1);
    arriveAndLocate(rename("i3", "c3", "青绫三"), 2);
    expect(nav()).toEqual({ at: 3, total: 3, unseen: 0 });
  }

  it("「轮播中」：生成中、没手动翻时胶囊下面写着；点了「下一处」就没了；下一轮开始又有", () => {
    open();
    act(() => session().noteRoundStart());
    arriveAndLocate(rename("i1", "c1", "夜巡"), 0);
    arriveAndLocate(rename("i2", "c2", "名册二"), 1);
    expect(carousel()?.textContent).toContain("轮播中");
    // 和胶囊在同一张卡上（抬头下面那一格），不是别处另摆一份。
    expect(carousel()?.closest("[data-live-panel]")).not.toBeNull();

    // 已经在最后一处，「下一处」没地方去——按下去也算作者接管本轮（`stepped`），不再自动跳，这句跟着收。
    act(() => void screen.getByRole("button", { name: "下一处" }).click());
    // 变异点：`liveCarousel` 写成一直有（不看 `manual`），这里红。
    expect(carousel()).toBeNull();

    act(() => session().noteRoundStart());
    expect(carousel()?.textContent).toContain("轮播中");
  });

  it("这一轮生成完：「轮播中」收掉，光标跳回第 1 处、人跟着回到第 1 章", () => {
    threeStreamed();
    expect(carousel()?.textContent).toContain("轮播中");
    expect(session().chapterId).toBe("c3");

    act(() => session().noteRoundEnd());
    // 变异点：拿掉结束那一跳（`roundEnd` 只收「在生成」），这里还在 3/3。
    expect(nav()).toEqual({ at: 1, total: 3, unseen: 0 });
    expect(showingId()).toBe("i1");
    expect(session().chapterId).toBe("c1");
    // 变异点：`liveCarousel` 写成一直有（不看 `generating`），这里红。
    expect(carousel()).toBeNull();
  });

  it("第一条已经应用了：生成完跳到第二条（胶囊计数里最靠前的那条待处理）", () => {
    threeStreamed();
    act(() => session().noteProposalSettled("i1", "adopted", null, 0, 2));
    act(() => session().noteRoundEnd());
    expect(nav()).toEqual({ at: 2, total: 3, unseen: 0 });
    expect(showingId()).toBe("i2");
  });

  it("这一轮作者点过前进 / 后退：生成完不跳（他在自己翻）", () => {
    threeStreamed();
    act(() => void screen.getByRole("button", { name: "上一处" }).click());
    expect(nav()).toEqual({ at: 2, total: 3, unseen: 0 });
    act(() => session().noteRoundEnd());
    // 变异点：拿掉 `manual` 那道，这里跳到 1/3。
    expect(nav()).toEqual({ at: 2, total: 3, unseen: 0 });
    expect(showingId()).toBe("i2");
  });

  it("这一轮里一条提议都没流过来：生成完不动", () => {
    threeStreamed();
    act(() => session().noteRoundEnd());
    // 回到了第 1 处；作者点卡看第 3 处（点卡不算接管本轮），又问了一句，这一轮一条都没提就结束了。
    act(() => session().toggleChangePreview(targetOf(rename("i3", "c3", "青绫三"))));
    expect(nav()?.at).toBe(3);
    act(() => session().noteRoundStart());
    act(() => session().noteRoundEnd());
    expect(nav()?.at).toBe(3);
  });

  it("这一轮还有提议没读到（流一拍到底、面板那一趟读还没回来）：先不跳，读到了再跳回第 1 处", () => {
    open();
    act(() => session().noteRoundStart());
    arriveAndLocate(rename("i1", "c1", "夜巡"), 0);
    arriveAndLocate(rename("i2", "c2", "名册二"), 1);
    // 第三条段流上到了，面板还没读到它。
    act(() => session().noteProposalArrived("i3"));
    act(() => session().noteRoundEnd());
    // 变异点：结束那一下不等（`noteRoundEnd` 当场送），这里已经跳回 1/2，第三条随后到了又把光标拽到 3/3。
    expect(nav()).toEqual({ at: 2, total: 2, unseen: 0 });
    expect(carousel()?.textContent).toContain("轮播中");

    act(() => session().noteProposalLocated("i3", targetOf(rename("i3", "c3", "青绫三")), null, 2, 1));
    expect(nav()).toEqual({ at: 1, total: 3, unseen: 0 });
    expect(showingId()).toBe("i1");
    expect(carousel()).toBeNull();
  });

  it("那一条一直读不到：最多等 3 秒，照样结束、跳回第 1 处", () => {
    open();
    act(() => session().noteRoundStart());
    arriveAndLocate(rename("i1", "c1", "夜巡"), 0);
    arriveAndLocate(rename("i2", "c2", "名册二"), 1);
    act(() => session().noteProposalArrived("i3"));
    act(() => session().noteRoundEnd());

    act(() => void vi.advanceTimersByTime(2999));
    expect(nav()?.at).toBe(2);
    expect(carousel()?.textContent).toContain("轮播中");
    act(() => void vi.advanceTimersByTime(1));
    expect(nav()).toEqual({ at: 1, total: 2, unseen: 0 });
    expect(carousel()).toBeNull();
  });
});

/**
 * 胶囊跟到三页（2026-09-18）。
 *
 * ~~29 类提议里有 12 类落在故事计划 / 世界观。~~这个数 2026-09-20 复现不出来（按 live 落点数到 15，按只算设定卡那一栏数到 13），先去掉；要用这个数的地方请当场数。
 * 胶囊原先只挂在创作页里，落在那两页的那些类跳过去之后屏幕上就没有「n/N」、点不到前进
 * 后退了——而 live mode 的全部意思就是跨页跳。
 *
 * ## 这一层问的是什么
 *
 * **不是「三处各摆一枚」摆齐了没有**，是「三页上看到的是不是同一枚、同一份数」。所以
 * 每一条都跨页断：在创作页读一次数、跳到故事计划再读一次、再跳到世界观读一次，三次的
 * 「共几处」必须是同一个数，「第几处」必须连着往下走。各页各算一份的话，第二次读出来
 * 就会是「1/1」。
 */
describe("胶囊跟到三页", () => {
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

  /** 改卡面描述——落点在世界观页的设定卡（夹具 `concept:k1@t3`）。 */
  const describeCard = (id: string, description: string): ChangeItemView =>
    item({
      id,
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description },
      base: {
        exists: true,
        kind: "concept",
        id: "k1",
        at: "t3",
        description: "巡夜司夜官，已受伤。",
      },
    });

  /**
   * 屏幕上那一行 live 导航（协作栏「live mode」卡的抬头；~~浮着的那枚胶囊~~，2026-10-05 并进卡里）。**一行也不该多**：多出来的那一行
   * 就是第二份说法。认的是名字（「live mode 导航」），不认某个只有它才挂的标记——哪天又在别处摆一份，名字一样就数得到。
   */
  const capsules = () => document.querySelectorAll('[role="group"][aria-label="live mode 导航"]');
  const capsule = () => {
    expect(capsules()).toHaveLength(1);
    const found = capsules()[0] as HTMLElement;
    // 它在协作栏那张卡里，不在页面上别处。
    expect(found.closest("[data-live-panel]")).not.toBeNull();
    return found;
  };
  /** 胶囊上那句「n/N」原样读出来。 */
  /**
   * 胶囊上那一格位置读出来：作者定的写法是 `7/14`（2026-09-18），走开时退回「共 N 处」。
   *
   * **锚在这一格自己的元素上**，不去整枚胶囊的 textContent 里捞数字：旁边「版 1 2」那
   * 几颗按钮、「还有 N 处没看」里都是数字，正则一路捞过去迟早捞错一个，而红的时候报文
   * 指不出是哪一格。
   */
  const position = () => {
    const slot = capsule().querySelector("[data-live-count]");
    return slot === null ? null : (slot.textContent ?? "").trim();
  };

  it("三页都看得到同一枚胶囊，「n/N」一路连着数", () => {
    /*
      变异点（第 1 刀）：~~把 `<LiveCapsule />` 挪回创作页里（`VariantAWrite`）~~——2026-10-05 起这一行在协作栏那张卡上，协作那一格
      全书只挂一份、换页 portal 进各页侧栏；把那张卡改成只在创作页画（`surface === "write"` 才挂），第二段故事计划页那一下 `capsule()`
      当场找不到，这一条红。

      变异点（第 2 刀）：让故事计划页那一枚自己从 1 数起——「2/3」变成
      「1/1」，这一条红。
    */
    /*
      ~~三条一起到、每推 5 秒走一处~~——作者 2026-10-11 撤了最短停留：一条到了就跳过去，所以一条一条地到、到一条看一条。
    */
    open();
    arriveAndLocate(rename("i1", "c1", "夜巡"));

    // 第一条把人带到创作页。
    expect(session().surface).toBe("write");
    expect(position()).toBe("1/1");

    // 第二条落在故事计划页：**同一枚胶囊跟过来**，数接着往下走。
    arriveAndLocate(renameTime("i2", "初雪那夜"));
    expect(session().surface).toBe("plan");
    expect(showingId()).toBe("i2");
    expect(position()).toBe("2/2");

    // 第三条落在世界观页。
    arriveAndLocate(describeCard("i3", "巡夜司夜官，肩上带伤。"));
    expect(session().surface).toBe("world");
    expect(showingId()).toBe("i3");
    expect(position()).toBe("3/3");
  });

  it("前进 / 后退在非创作页上也走得动，该跳页就跳页", () => {
    /*
      光「胶囊在」不算数：那两颗按钮得真的换得动处，而下一处在另一页时要把人带过去。
      断的是**点了之后人在哪一页、亮的是哪一条**，不是按钮存在。
    */
    open();
    arriveAndLocate(renameTime("i1", "初雪那夜"));
    arriveAndLocate(describeCard("i2", "巡夜司夜官，肩上带伤。"));
    arriveAndLocate(rename("i3", "c1", "夜巡"));

    // 三条到了光标在第 3 处（2026-10-11 起到了就跳）：先按两下「上一处」回到故事计划页那一条上。
    act(() => void within(capsule()).getByRole("button", { name: "上一处" }).click());
    act(() => void within(capsule()).getByRole("button", { name: "上一处" }).click());
    expect(session().surface).toBe("plan");
    expect(position()).toBe("1/3");

    // 在故事计划页上点「下一处」：跳到世界观页那一条。
    act(() => void within(capsule()).getByRole("button", { name: "下一处" }).click());
    expect(showingId()).toBe("i2");
    expect(session().surface).toBe("world");
    expect(position()).toBe("2/3");

    // 再点一次：跳到创作页那一条，人跟着换页。
    act(() => void within(capsule()).getByRole("button", { name: "下一处" }).click());
    expect(showingId()).toBe("i3");
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c1");

    // 「上一处」在创作页上往回走，也走得回非创作页那一条。
    act(() => void within(capsule()).getByRole("button", { name: "上一处" }).click());
    expect(showingId()).toBe("i2");
    expect(session().surface).toBe("world");
    expect(position()).toBe("2/3");
  });

  it("不遮挡：三页各自的抬头，live 亮着时一个字不少", () => {
    /*
      **判据取的是「抬头上那几个字还在不在」**，不是像素——jsdom 不排版，量不出遮挡。
      能量的是这个：live 的导航是协作栏那张卡上流里的一行（不是 `fixed` / `absolute` 浮层；~~胶囊~~ 2026-10-05 并进卡里），
      所以它亮起来不会盖住谁。两件一起断：

      1. 三页各自抬头上那句只此一家的话，live 亮着时照旧在屏幕上；
      2. 那一行连同它那张卡**不是浮层**——`position` 写成 `fixed`/`absolute` 就红，而且它在协作栏那一格里（`data-context-dock`）。
         浮起来之后第 1 条在 jsdom 里照样绿（字还在 DOM 里，只是被盖住了），单靠它守不住。真浏览器里「三页抬头上的可点元素一个
         都没被盖住」在 `e2e/live-capsule-float.spec.ts`。
    */
    open();

    // 创作页：面包屑右边那一句「自动保存」——1024 档下上一版浮层盖住的就是它。
    arriveAndLocate(rename("i1", "c1", "夜巡"));
    expect(session().surface).toBe("write");
    expect(screen.getByText("自动保存")).toBeTruthy();

    // 故事计划页：四个分页那一排。
    arriveAndLocate(renameTime("i2", "初雪那夜"));
    expect(session().surface).toBe("plan");
    expect(screen.getByRole("button", { name: "时间轴" })).toBeTruthy();

    // 世界观页：两个分页那一排。
    arriveAndLocate(describeCard("i3", "巡夜司夜官，肩上带伤。"));
    expect(session().surface).toBe("world");
    expect(screen.getByRole("button", { name: "参考资料" })).toBeTruthy();

    // 它是协作栏那张卡里流着的一行，不是浮在谁上面的。
    const head = capsule();
    const card = head.closest<HTMLElement>("[data-live-panel]")!;
    expect(card.closest("[data-context-dock]")).not.toBeNull();
    for (const box of [head, card]) expect(["fixed", "absolute"]).not.toContain(getComputedStyle(box).position);
  });
});
