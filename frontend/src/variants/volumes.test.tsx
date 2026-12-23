import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SessionProvider } from "../session";
import { work } from "../fixture";
import { manuscriptCharacterCount } from "../manuscript";
import { enterLiveThread } from "../test-setup";
import type { Work } from "../types";
import { recordScrolls, restoreScrollProbe, scrolledRow } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { railButton, railLabel } from "./railTestKit";

/**
 * 卷纲与章纲这一单的三处落点，作者的原话是一句：「故事计划里可以编辑，写作页的卷
 * 与章树可以看到第一行或者怎样的一个小字预览，点击右侧的箭头可以跳转到故事计划对
 * 应的卷与章的地方编辑。」
 *
 * 三件事各占这个文件的一节：树上那一行小字、右边那个箭头跳到哪里、以及「＋ 添加
 * 大纲」把别的卷别的章加进清单。编辑本身在故事计划的「卷与章」那一格里，写入那一
 * 半在 `session.test.tsx` 的「纲目的写入」一节。
 */

/**
 * 纲目的字数，用和产品代码同一把尺（`/\s/g`，不数空白）。
 *
 * 别换回 `.length`：样例书卷一那段纲目里有一个换行，两把尺差 1（36 / 35）。
 */
const outlineWords = (text: string) =>
  manuscriptCharacterCount(text, 0, text.length);

function openWrite(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  // ⑤-3c 起开页停在目录，上下文清单在正在说的那一条里：先进去（理由见 `test-setup`）。
  enterLiveThread();
}

/** 创作页左边那棵卷与章树。同 `VariantAWrite.test.tsx`：第一个 complementary。 */
const structure = () => screen.getAllByRole("complementary")[0];

/**
 * 一行的「名字那一格」——里面第一行是卷名 / 章名，第二行（有的话）才是纲目预览。
 *
 * 认的是名字**那一个文本节点**再往上取一层：行里挂着纲目预览之后，整行连起来的可
 * 访问名不再唯一（一段纲目里完全可以提到别的章的名字，样例书第一章的章纲就写着
 * 「青绫纸」）。
 */
function nameCell(title: string) {
  const label = within(structure()).getByText(title);
  // 章名和章节状态的记号包在同一层里（`data-chapter-name`，CHAPTERSTATE 第 1 节）：这一格是它外面那一层。
  const named = label.closest("[data-chapter-name]") ?? label;
  const cell = named.parentElement;
  if (cell === null) throw new Error(`「${title}」这一格没有外壳`);
  return cell;
}

/** 树上所有「去故事计划改…」的箭头。 */
const jumps = () =>
  within(structure()).queryAllByRole("button", {
    name: /^去故事计划改「/,
  });

/** 把 c7 / c8 从卷里摘出来，做出一个有「未分卷」那一桶的包。 */
const looseChapters: Work = {
  ...work,
  chapters: work.chapters.map((chapter) =>
    chapter.id === "c7" || chapter.id === "c8"
      ? { ...chapter, volumeId: null }
      : chapter,
  ),
};

describe("创作页 · 卷与章树上的纲目预览", () => {
  it("只取第一行", () => {
    openWrite();
    const [first, second] = work.volumes[0].outline.split("\n");
    // 前提先核：这条测的是「只取第一行」，卷一的纲目必须真有第二行。
    expect(second).not.toBe(undefined);

    expect(within(structure()).getByText(first)).toBeInTheDocument();
    expect(within(structure()).queryByText(second)).toBeNull();
  });

  it("没写纲目的那几行不画预览，也不写「还没写」", () => {
    openWrite();
    // 第一章写了章纲，第三章没写：一行两格，一行一格。
    expect(nameCell("入司").children).toHaveLength(2);
    expect(nameCell("青绫纸").children).toHaveLength(1);
    // 占位那一句在清单的角标上有（那里是在挑），树上没有（这里是在读）。
    expect(within(structure()).queryByText("还没写")).toBeNull();
  });
});

describe("创作页 · 卷与章树上的箭头", () => {
  it("每一卷、每一章都有一个，写没写过都有", () => {
    openWrite();
    expect(jumps()).toHaveLength(work.volumes.length + work.chapters.length);
    // 卷二没写卷纲、第三章没写章纲，两个都照样有路可走。
    expect(
      within(structure()).getByRole("button", {
        name: "去故事计划改「卷二 · 未名」的卷纲",
      }),
    ).toBeInTheDocument();
    expect(
      within(structure()).getByRole("button", {
        name: "去故事计划改「第3章 青绫纸」的章纲",
      }),
    ).toBeInTheDocument();
  });

  /**
   * 「未分卷」是 `volumeBuckets` 造出来的一个分组，不是包里的一个卷：它没有 id、
   * 没有纲目那一列，也就没有「去改它的卷纲」这个地方可以跳。画一个箭头在那里，作
   * 者按下去只会跳到一个不存在的东西上。
   */
  it("「未分卷」那一桶没有箭头，也没有纲目行", () => {
    openWrite(looseChapters);

    // 前提先核：这个包真的分出了那一桶。
    expect(within(structure()).getByText("未分卷")).toBeInTheDocument();

    const bucket = nameCell("未分卷").parentElement;
    if (bucket === null) throw new Error("「未分卷」那一行没有外壳");
    expect(within(bucket).queryAllByRole("button")).toHaveLength(0);
    expect(nameCell("未分卷").children).toHaveLength(1);

    // 桶里那两章仍然各有自己的箭头——没有卷的是这个分组，不是那两章。
    expect(jumps()).toHaveLength(
      work.volumes.length + looseChapters.chapters.length,
    );
    expect(
      within(structure()).getByRole("button", {
        name: "去故事计划改「第7章 旧档重启」的章纲",
      }),
    ).toBeInTheDocument();
  });
});

describe("创作页 → 故事计划 · 跳到那一段纲目", () => {
  const jumpTo = (name: string) =>
    fireEvent.click(within(structure()).getByRole("button", { name }));

  const box = (label: string) =>
    screen.getByRole("textbox", { name: label }) as HTMLTextAreaElement;

  it("落在故事计划的「卷与章」那一格，光标就在那一段的框里", () => {
    openWrite();
    jumpTo("去故事计划改「第1章 入司」的章纲");

    /*
      到的是故事计划页「大纲」那一格（`volumes-surface`）。~~从前认那一格抬头里那句说明~~（09-20 删了），~~后来认抬头上的「大纲」标题~~
      ——那一条抬头作者 10-06 整条去掉了（「去掉这一栏」），改认那一格本身。
    */
    expect(screen.getByTestId("volumes-surface")).toBeInTheDocument();
    expect(document.activeElement).toBe(box("章纲 · 第1章 入司"));
    expect(box("章纲 · 第1章 入司").value).toBe(work.chapters[0].outline);
  });

  it("卷纲那一头走的是同一条路", () => {
    openWrite();
    jumpTo("去故事计划改「卷二 · 未名」的卷纲");

    expect(document.activeElement).toBe(box("卷纲 · 卷二 · 未名"));
  });

  /**
   * **跳转是一个动作，不是一份长期状态。**
   *
   * `outlineTarget` 会一直挂在 session 上，而消费它的那一段每次重渲染都会跑。少了
   * 那道一次性闸门（`handledOutlineTargetRef` 认 `requestId`），作者跳过去之后在
   * 别的框里打一个字就触发一次渲染，光标当场被拽回原来那一行——一个字也打不下去。
   */
  it("吃过一次就不再吃：在别的框里打字，光标不会被拽回去", () => {
    openWrite();
    jumpTo("去故事计划改「第1章 入司」的章纲");
    expect(document.activeElement).toBe(box("章纲 · 第1章 入司"));

    const elsewhere = box("卷纲 · 卷一 · 青绫");
    elsewhere.focus();
    fireEvent.change(elsewhere, { target: { value: "改了一个字。" } });

    expect(elsewhere.value).toBe("改了一个字。");
    expect(document.activeElement).toBe(elsewhere);
  });

  it("再按一次同一个箭头，还是跳得回去", () => {
    // 一次性说的是「同一号只吃一次」，不是「同一行只跳一次」：新的一次跳转带的是
    // 新的 requestId。
    openWrite();
    jumpTo("去故事计划改「第1章 入司」的章纲");

    const elsewhere = box("卷纲 · 卷一 · 青绫");
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);

    fireEvent.click(railButton("正文"));
    jumpTo("去故事计划改「第1章 入司」的章纲");
    // 大纲那一页已经开着：切过去（作者 11-21「补 2」：点到已经开着的直接摆到最前；~~整书视图不弹小列表~~），落点照样落到那一段的框里。
    expect(document.querySelectorAll("[data-open-copy]")).toHaveLength(0);
    expect(document.activeElement).toBe(box("章纲 · 第1章 入司"));
  });
});

/**
 * 大纲这一格自己的两件事，都是作者 2026-09-09 实测报回来的：
 *
 * - 「大纲界面的卷可以折叠」；
 * - 「添加左侧栏可以快速切换卷和章，左侧栏参考故事线的设计」。
 */

function openOutlinePane(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(
    railButton(railLabel("大纲")),
  );
}

/**
 * 卷头那一整行就是折叠开关。
 *
 * 认的是 `aria-expanded`：左边那条快速道上同名的按钮有两颗（胶囊一颗、树的抬头一
 * 颗），只按名字取会撞上。折叠开关是这三颗里**唯一**有展开状态的那一颗——这也正是
 * 屏幕阅读器分得清它们的依据。
 */
function foldHeader(title: string): HTMLElement {
  const header = screen
    .getAllByRole("button", { name: new RegExp(`^${title}`) })
    .find((button) => button.hasAttribute("aria-expanded"));
  if (header === undefined) throw new Error(`「${title}」没有折叠开关`);
  return header;
}

const outlineBox = (label: string) =>
  screen.queryByRole("textbox", { name: label });

/** 左边那条快速道。右边那一摞里同名的按钮不止一颗，所以要限定进来。 */
const rail = () => screen.getByRole("complementary", { name: "卷与章" });

/*
  滚动的探针搬到了 `./scrollProbe`：时间轴那一格和选择器那一格现在也要用同一份
  （作者 2026-09-09 实测的第五波，同一个 `scrollIntoView` 的毛病三处都有）。三份
  一模一样的 `Element.prototype` 打桩没有第二个人看得住，所以只留一份。为什么这么
  打桩、断言该断什么，都在那个文件的开头。
*/
afterEach(restoreScrollProbe);

describe("故事计划 · 大纲 · 卷可以折叠", () => {
  /**
   * 折起来之后这一卷屏幕上只剩那一行，所以那一行上**必须还写着「6 章」**：折起来
   * 的人唯一还想知道的就是这里面有多少东西。把它跟着藏进去，这一行就成了一个没有
   * 分量的标题，作者得一卷卷展开才能找到自己要的那一卷——正好抵消掉折叠的用处。
   */
  it("折起来之后卷纲和章纲都不画，「N 章」还在", () => {
    openOutlinePane();
    expect(outlineBox("卷纲 · 卷一 · 青绫")).toBeInTheDocument();
    expect(outlineBox("章纲 · 第1章 入司")).toBeInTheDocument();

    fireEvent.click(foldHeader("卷一 · 青绫"));

    expect(outlineBox("卷纲 · 卷一 · 青绫")).toBeNull();
    expect(outlineBox("章纲 · 第1章 入司")).toBeNull();
    // 折起来那一行自己还在，「6 章」也还在。数字是从包里数出来的，不是抄的常数：
    // 样例书里卷一正好六章，这一条跟着包走。
    const header = foldHeader("卷一 · 青绫");
    expect(header).toHaveAttribute("aria-expanded", "false");
    const held = work.chapters.filter(
      (chapter) => chapter.volumeId === "v1",
    ).length;
    expect(header.textContent).toContain(`${held} 章`);
  });

  it("再点一次又摊开，别的卷从头到尾没被动过", () => {
    openOutlinePane();
    fireEvent.click(foldHeader("卷一 · 青绫"));

    // 折的是这一卷，不是这一格：卷二照旧摊着。
    expect(outlineBox("卷纲 · 卷二 · 未名")).toBeInTheDocument();
    expect(outlineBox("章纲 · 第7章 旧档重启")).toBeInTheDocument();

    fireEvent.click(foldHeader("卷一 · 青绫"));
    expect(outlineBox("章纲 · 第1章 入司")).toBeInTheDocument();
  });

  /**
   * **藏起来不算折起来。** 用 CSS 把那一摞盖住，框还在 DOM 里：Tab 走得进去、
   * 创作页按 ↗ 跳过来的那一段也照样找得到它并把光标塞进去——作者于是在一个屏幕上
   * 看不见的框里打字。所以这里问的是「取不取得到」，不是「看不看得见」。
   */
  it("折起来的框是真的不画，不是盖住", () => {
    openOutlinePane();
    fireEvent.click(foldHeader("卷一 · 青绫"));

    expect(
      document.querySelectorAll('textarea[aria-label^="章纲 · 第1章 入司"]'),
    ).toHaveLength(0);
  });
});

describe("故事计划 · 大纲 · 左边那条快速道", () => {
  // ~~一卷一颗胶囊、一条标题~~：作者 11-14 批的左侧导航，上面那排卷胶囊并进了分组标题（单子「原来顶上那排卷的小标签改成分组」），一卷一条标题。
  it("一卷一条分组标题（~~上面另有一颗胶囊~~），卷底下的章各一行", () => {
    openOutlinePane();

    // 一卷一颗：树里那一组的标题（点下去做的就是原来那颗胶囊做的事，同一个 `pickVolume`）。
    expect(
      within(rail()).getAllByRole("button", { name: "卷一 · 青绫" }),
    ).toHaveLength(1);
    expect(
      within(rail()).getByRole("button", { name: "第1章 入司" }),
    ).toBeInTheDocument();
    expect(
      within(rail()).getByRole("button", { name: "第7章 旧档重启" }),
    ).toBeInTheDocument();
  });

  it("点一章，右边滚到那一章那一格", () => {
    const probe = recordScrolls();
    openOutlinePane();

    fireEvent.click(
      within(rail()).getByRole("button", { name: "第5章 火班" }),
    );

    // 滚到的那一块里装着的正是那一章的章纲框——只断言「滚过」的话，滚到别处也绿。
    expect(
      within(scrolledRow(probe)).getByRole("textbox", {
        name: "章纲 · 第5章 火班",
      }),
    ).toBeInTheDocument();
  });

  /**
   * **被滚的只有右栏那一个容器。**
   *
   * 这一条钉的是作者 2026-09-09 报的那个「严重UI bug」：从前这里调 `scrollIntoView`，
   * 它按规范会滚目标每一个可滚祖先，连 `overflow: hidden` 的也滚——而那些 hidden 的
   * 祖先没有滚动条，作者滚不回来。所以这里断的不是「滚过」，是**只有它被滚过**，而且
   * 那一个正是装着所有章纲框的右栏。
   */
  it("只有右栏那一个容器被滚，别的祖先一个都没动", () => {
    const probe = recordScrolls();
    openOutlinePane();

    fireEvent.click(
      within(rail()).getByRole("button", { name: "第5章 火班" }),
    );

    expect(probe.written).toHaveLength(1);
    const pane = probe.written[0] as HTMLElement;
    expect(
      within(pane).getByRole("textbox", { name: "章纲 · 第5章 火班" }),
    ).toBeInTheDocument();
    expect(
      within(pane).getByRole("textbox", { name: "卷纲 · 卷二 · 未名" }),
    ).toBeInTheDocument();
    // 右栏在左边那条快速道**外面**：被滚的要是更外面那一层，快速道会跟着一起走。
    expect(pane.contains(rail())).toBe(false);
  });

  /**
   * **点进折着的那一卷，得先替作者展开。** 折着的时候右边那一卷底下一行都没画，
   * 滚过去只能停在卷头——作者点的是「火班」，屏幕上却停在卷一的抬头，而且
   * 看不出发生过什么。
   */
  it("点折着的那一卷里的一章，先展开再滚过去", () => {
    const probe = recordScrolls();
    openOutlinePane();
    fireEvent.click(foldHeader("卷一 · 青绫"));
    expect(outlineBox("章纲 · 第5章 火班")).toBeNull();

    fireEvent.click(
      within(rail()).getByRole("button", { name: "第5章 火班" }),
    );

    expect(outlineBox("章纲 · 第5章 火班")).toBeInTheDocument();
    expect(
      within(scrolledRow(probe)).getByRole("textbox", {
        name: "章纲 · 第5章 火班",
      }),
    ).toBeInTheDocument();
  });

  /**
   * **点一下是一个动作，不是一份状态。** 同一行连点两次，第二次也得滚——作者滚开
   * 之后再点回来，正是这个用法。少了那个号，`{key}` 两次一样，React 认不出第二次，
   * effect 不再跑，那一下毫无反应。
   */
  it("同一行连点两次，第二次照样滚", () => {
    const probe = recordScrolls();
    openOutlinePane();
    const entry = () =>
      within(rail()).getByRole("button", { name: "第5章 火班" });

    fireEvent.click(entry());
    fireEvent.click(entry());

    expect(probe.written).toHaveLength(2);
  });

  it("卷那一行点下去，滚到的是卷头那一块", () => {
    const probe = recordScrolls();
    openOutlinePane();

    fireEvent.click(
      within(rail()).getAllByRole("button", { name: "卷二 · 未名" })[0],
    );

    expect(
      within(scrolledRow(probe)).getByRole("textbox", {
        name: "卷纲 · 卷二 · 未名",
      }),
    ).toBeInTheDocument();
  });

  /*
    ~~一个卷一个章都没有的包不画这条道：一条空的快速道比没有更像坏了。~~——作者 11-14 批的左侧导航：列表栏常驻、七页一个骨架，这一栏照样在（页名
    「大纲」+「＋ 新增卷」），清单那一截只说一句「还没有卷和章。」——说清是空的，不像坏了；中间那一长句不在这里重复。
  */
  it("包里什么都没有：这一栏照样在，只说一句「还没有卷和章。」，一卷一章都不画", () => {
    openOutlinePane({ ...work, volumes: [], chapters: [] });

    const lane = screen.getByRole("complementary", { name: "卷与章" });
    expect(within(lane).getByText("还没有卷和章。")).toBeInTheDocument();
    expect(within(lane).getByRole("button", { name: "新增卷" })).toBeInTheDocument();
    expect(lane.querySelector("section")).toBeNull();
  });
});

/**
 * **一个字数只留一把尺。**
 *
 * 2026-09-09 那一单把这一格从 `chapter.wordCount`（服务端的 `len(text)`，空格空行
 * 换行全算）换成了 `manuscriptCharacterCount`（不计空白），好让它和创作页侧栏、正文
 * 抬头报同一个数——但当时这一格一条测试都没有，换回去照样全绿。这两条就是补上的那
 * 道闸门。
 *
 * 认的数字是 fixture 里第三章那段正文：`text.length` 是 303（六个空行），不计空白是
 * 291。两把尺在这一章上差 12，**所以这一章是唯一验得出来的那一章**——第一章那段没有
 * 空行，两把尺同一个数，拿它来钉等于没钉。
 */
describe("故事计划 · 大纲 · 章那一行的字数", () => {
  /** 一章那一块：章纲框的爹。 */
  const card = (title: string) => {
    const box = outlineBox(`章纲 · ${title}`);
    if (box === null) throw new Error(`「${title}」那一块没画出来`);
    return box.parentElement as HTMLElement;
  };

  it("读的是不计空白的那一把尺，不是服务端的 len(text)", () => {
    openOutlinePane();

    const third = within(card("第3章 青绫纸"));
    expect(third.getByText("291")).toBeInTheDocument();
    expect(third.queryByText("303")).toBeNull();
  });

  /** 作者 2026-09-09：「没有字数的时候不显示 -」。空章这一格整个不画。 */
  it("一个字都没有的章，这一格不画，也不画那根「—」", () => {
    openOutlinePane();

    const fourth = within(card("第4章 南市"));
    expect(fourth.queryByText("—")).toBeNull();
    expect(fourth.queryByText("0")).toBeNull();
  });
});

describe("上下文清单 · ＋ 添加大纲", () => {
  /** 上下文清单在「下一轮」卡里，默认收着（B8-4，D64）。 */
  const openNextRound = () => fireEvent.click(screen.getByRole("button", { name: /^上下文/ }));
  const openPicker = () => {
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加大纲" }));
    return screen.getByRole("dialog", { name: "添加卷纲与章纲" });
  };

  it("卷和章都能选，各自带上写了多少的小字", () => {
    openWrite();
    openNextRound();
    const picker = openPicker();

    const volume = within(picker).getByRole("button", {
      name: "选择 卷一 · 青绫",
    });
    expect(volume).toBeInTheDocument();
    expect(volume.textContent).toContain(
      `${outlineWords(work.volumes[0].outline)} 字`,
    );

    const chapter = within(picker).getByRole("button", {
      name: "选择 第5章 火班",
    });
    expect(chapter.textContent).toContain("还没写");
  });

  /**
   * 这一条同时钉着两处号，而那两处不是一家：按钮上那个由 `AddPicker` 的
   * `chapterLabel` 拼（这一单），清单那一格上那个由 `contextList.ts` 的
   * `buildOutlineEntry` 拼（102-BE 那一单）。两处各接各的，缺一头这里就红。
   */
  it("加进去的那一条出现在清单里", () => {
    openWrite();
    openNextRound();
    // 挑一条不会被自动带出来的：自动那两条是当前章和当前章所属的卷。
    expect(
      screen.queryByRole("group", { name: "章纲 · 第5章 火班" }),
    ).toBeNull();

    fireEvent.click(
      within(openPicker()).getByRole("button", { name: "选择 第5章 火班" }),
    );

    const added = screen.getByRole("group", { name: "章纲 · 第5章 火班" });
    expect(within(added).getByLabelText("手动添加")).toBeInTheDocument();
  });

  it("已经在清单里的那一条，选择器里选不动", () => {
    openWrite();
    openNextRound();
    fireEvent.click(
      within(openPicker()).getByRole("button", { name: "选择 第5章 火班" }),
    );

    const again = within(openPicker()).getByRole("button", {
      name: /^选择 第5章 火班 · /,
    });
    expect(again).toBeDisabled();
  });
});

/**
 * 大纲那一格的抬头：**只剩「大纲」两个字**。
 *
 * 作者 2026-09-20：「删除这个描述」——指的是抬头里那一行小字（「卷纲与章纲写在这里。
 * 创作页左边那棵树只给第一行的预览，改在这一格。」）。
 *
 * **删的是那一句，不是那一条抬头**：小标题留着（没有它这一栏顶上就没有落款了），
 * 也没有补一句新的说明文字顶替它。
 */
describe("故事计划 · 大纲 · 顶上那一条抬头", () => {
  it("那句说明不在屏幕上了", () => {
    openOutlinePane();

    /*
     * **按文案查**，不按 class 或结构查：换个写法、挪个地方重新写一遍，这一条照样要红。
     * 分两句各查一次，免得有人只删半句。
     */
    expect(screen.queryByText(/卷纲与章纲写在这里/)).toBeNull();
    expect(screen.queryByText(/只给第一行的预览/)).toBeNull();
  });

  /*
    ~~「『大纲』那个标题还在」~~（反向对照：当时只删那一句、留着抬头）——作者 10-06 在这一页上圈了那一条抬头：「去掉这一栏」，整条
    去掉了。反过来问：「大纲」小标题、全书「N 字」都不在那个位置了。
  */
  it("顶上那一条抬头整条去掉了：「大纲」小标题、全书「N 字」都不在那一格里", () => {
    openOutlinePane();
    const surface = screen.getByTestId("volumes-surface");
    // 「大纲」这两个字只剩视图切换那一颗按钮（不在这一格里）。
    expect(within(surface).queryByText("大纲")).toBeNull();
    const total = work.chapters.reduce((sum, chapter) => sum + manuscriptCharacterCount(chapter.text, 0, chapter.text.length), 0);
    expect(within(surface).queryByText(`${total} 字`)).toBeNull();
    // ~~这一格最上面直接是快速道那一行（左边「卷与章」），不是一条抬头~~：作者 11-14 批的左侧导航，快速道住进了常驻的列表栏（页名「大纲」在那一栏
    // 最上面），这一格里只剩右边那一块，最上面也不是一条抬头。
    expect(surface.querySelector('aside[aria-label="卷与章"]')).toBeNull();
    expect(document.querySelector('[data-list-column] aside[aria-label="卷与章"]')).not.toBeNull();
    expect(surface.querySelector("header")).toBeNull();
  });
});
