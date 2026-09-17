import { render, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { emptyWork } from "../fixture";
import { markClass } from "../diff";
import { PreviewManuscript } from "./PreviewManuscript";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { VersionDiff } from "./VersionDiff";

/**
 * 铺在正文上的那一份。它自己没有状态、不发请求——问的就两件事：**颜色是不是那一套**，
 * **整章是不是还是整章**。
 */

const BEFORE = "开头改过甲乙丙结尾。";
const AFTER = "开头改过丁戊己结尾。";

/** 版本对照那一侧要有个时间点才画得出来；它没有更早的一版，比的就是 `description`。 */
const POINT = {
  id: "p1",
  parentId: null,
  position: 0,
  kind: "point" as const,
  title: "某一刻",
  description: "",
};

describe("正文预览 · 着色复用现成那一套", () => {
  it("和版本对照长成同一个样子——两边的「加了」「删了」类名相等", () => {
    /*
     * 判据 7 挪到正文上的那一半。同一个应用里「加了什么、删了什么」只该有一种长相；
     * 作者点开预览看到的颜色，和他在卡片版本对照里已经认熟的那一套，必须是同一套。
     *
     * 断的仍旧是**两处一致**，不是「等于某个写死的串」：把 `#dff0e2` 抄进测试里，
     * 改色的人只要顺手把测试里那份也改了，两侧分叉照样没人拦。所以同一份内容渲染
     * 两遍，让两边的 mark 出现在同一条断言的两侧。
     *
     * 也**不能靠 grep 颜色值**：`markClass` 的「删」里那个 `#9c4c4c` 是个前景色，
     * 仓里别处也写着它（见 `ChangeListPanel.tsx` 的 `WARN_NOTE`），数它的出现次数
     * 回答不了「这两处是不是同一套」。
     *
     * 前后一个字都不重合，逐字 diff 才会把它们各归成一整串——否则 LCS 会在中间挑出
     * 共用的字，断言就成了在测 diff 的分块而不是颜色。
     */
    const preview = render(<PreviewManuscript before={BEFORE} after={AFTER} />);
    const previewRemoved = within(preview.container).getByText("甲乙丙");
    const previewAdded = within(preview.container).getByText("丁戊己");

    const diff = render(
      <VersionDiff
        currentWork={{ ...emptyWork, timeNodes: [POINT] }}
        card={{ description: BEFORE, snapshots: { p1: AFTER }, existsFrom: null, existsUntil: null }}
        viewingId="p1"
      />,
    );
    const diffRemoved = within(diff.container).getByText("甲乙丙");
    const diffAdded = within(diff.container).getByText("丁戊己");

    expect(previewRemoved.className).toBe(diffRemoved.className);
    expect(previewAdded.className).toBe(diffAdded.className);

    // 上面两条只说「两边一样」。这两条挡的是「两边一起变成空」和「加删同色」——
    // 都能让上面全绿，而屏幕上什么也看不出来。
    expect(previewAdded.className).not.toBe("");
    expect(previewRemoved.className).not.toBe(previewAdded.className);
  });
});

describe("正文预览 · 整章还是整章", () => {
  it("keeps the paragraph breaks instead of running the chapter into one block", () => {
    /*
     * 逐字 diff 出来的是一串 `<span>`，塞进一个 `<div>` 里默认会把换行当成空白折掉：
     * 作者点开预览，看到的会是自己整章稿子糊成一坨的样子——他会当成这条提议要把
     * 分段全删了，而提议里一个换行都没动。
     *
     * 两头都要问：字里的换行**还在 DOM 里**（`diffChars` 没把它吞掉，也没有谁顺手
     * 去 `trim`），而且这一块**真的按原样排**。第二件事在 jsdom 里没有别的手可以摸
     * ——没有样式表，`getComputedStyle` 回不出 Tailwind 的 `white-space`——所以只能
     * 认那个类名。
     */
    const before = "第一段\n第二段";
    const after = "第一段\n第二段改过";
    const view = render(<PreviewManuscript before={before} after={after} />);
    const body = view.getByLabelText("正文预览");

    // 原样读 `textContent`：`toHaveTextContent` 会把换行归一成空格，正好把要问的
    // 那件事抹平。
    expect(body.textContent).toContain("第一段\n第二段");
    expect(body.className).toContain("whitespace-pre-wrap");
  });
});

/**
 * 「跳到那一处」（live L3）。
 *
 * 作者点侧栏一条正文提议，正文要**滚到改动的那一处**去，不是铺开整章就算完——一章
 * 几千字，改的那一句在第三屏上，铺完不滚等于没跳。
 *
 * jsdom 里所有 rect 都是 0、也不排版，**滚出来的距离在这里量不到**；能钉住的是
 * 「写的是哪个容器、量的是哪一行」（同 `scrollProbe.ts` 抬头那条规矩，以及
 * `PlainTextManuscript` 那两处滚动）。
 */
describe("正文预览 · 跳到改动那一处", () => {
  afterEach(restoreScrollProbe);

  const before = "前面一大段。\n改之前这一句。\n后面一大段。";
  const after = "前面一大段。\n改之后这一句。\n后面一大段。";

  it("给了令牌就滚，滚的是自己那个容器，量的是第一块带颜色的字", () => {
    const probe = recordScrolls();
    const view = render(
      <PreviewManuscript before={before} after={after} revealToken={1} />,
    );

    /*
     * **只有一个元素被滚过**，而且是预览自己那一层。`scrollIntoView` 会把每一个可滚
     * 的祖先都推一遍（作者 2026-09-09 实测撞上过），换回去这里当场空。
     */
    const body = view.getByLabelText("正文预览");
    expect(probe.written).toHaveLength(1);
    expect(probe.written[0].contains(body)).toBe(true);
    expect(probe.written[0].className).toContain("overflow-y-auto");

    /*
      量的是**第一块带颜色的字**。不写死那一块里印的是哪几个字——LCS 怎么切「改之前」
      和「改之后」是 `diff.ts` 自己的事（那件事在 `diff.test.ts`），写死就成了在测分块。
      从 DOM 上挑第一块非 `same` 的，落点算到别的行上这一条就红。
    */
    const spans = [...body.querySelectorAll("span")];
    const firstMark = spans.find((one) => one.className !== markClass("same"));
    expect(firstMark).toBeDefined();
    expect(probe.measured).toContain(firstMark);
  });

  it("没给令牌就不滚——普通模式点侧栏那一条，眼睛本来就在那一行上", () => {
    const probe = recordScrolls();
    render(<PreviewManuscript before={before} after={after} />);

    expect(probe.written).toEqual([]);
  });

  it("同一处再亮一次（令牌变了）就再滚一次；令牌没变不重复滚", () => {
    const probe = recordScrolls();
    const view = render(
      <PreviewManuscript before={before} after={after} revealToken={1} />,
    );
    expect(probe.written).toHaveLength(1);

    // 重渲染但令牌没变：前进 / 后退之外的每一次重画都不该把作者的位置推回去。
    view.rerender(
      <PreviewManuscript before={before} after={after} revealToken={1} />,
    );
    expect(probe.written).toHaveLength(1);

    // 前进 / 后退绕回同一条：号涨了一格，得重新滚一次。
    view.rerender(
      <PreviewManuscript before={before} after={after} revealToken={2} />,
    );
    expect(probe.written).toHaveLength(2);
  });

  it("整章一处没改就不滚——没有带颜色的字可落", () => {
    const probe = recordScrolls();
    render(<PreviewManuscript before={before} after={before} revealToken={1} />);

    expect(probe.written).toEqual([]);
  });
});
