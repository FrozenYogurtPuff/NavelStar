import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../session";
import { work } from "../fixture";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 卷纲与章纲这一单的三处落点，作者的原话是一句：「故事计划里可以编辑，写作页的卷
 * 与章树可以看到第一行或者怎样的一个小字预览，点击右侧的箭头可以跳转到故事计划对
 * 应的卷与章的地方编辑。」
 *
 * 三件事各占这个文件的一节：树上那一行小字、右边那个箭头跳到哪里、以及「＋ 添加
 * 大纲」把别的卷别的章加进清单。编辑本身在故事计划的「卷与章」那一格里，写入那一
 * 半在 `session.test.tsx` 的「纲目的写入」一节。
 */

function openWrite(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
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
  const cell = label.parentElement;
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
        name: "去故事计划改「第三章 青绫纸」的章纲",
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
        name: "去故事计划改「第七章 旧档重启」的章纲",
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
    jumpTo("去故事计划改「第一章 入司」的章纲");

    // 到的是故事计划页的「卷与章」那一格：那一格自己那句话在，别的格没有。
    expect(
      screen.getByText(/卷纲与章纲写在这里/),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(box("章纲 · 第一章 入司"));
    expect(box("章纲 · 第一章 入司").value).toBe(work.chapters[0].outline);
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
    jumpTo("去故事计划改「第一章 入司」的章纲");
    expect(document.activeElement).toBe(box("章纲 · 第一章 入司"));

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
    jumpTo("去故事计划改「第一章 入司」的章纲");

    const elsewhere = box("卷纲 · 卷一 · 青绫");
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);

    fireEvent.click(screen.getByRole("button", { name: "创作" }));
    jumpTo("去故事计划改「第一章 入司」的章纲");
    expect(document.activeElement).toBe(box("章纲 · 第一章 入司"));
  });
});

describe("上下文清单 · ＋ 添加大纲", () => {
  const openPicker = () => {
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加大纲" }));
    return screen.getByRole("dialog", { name: "添加卷纲与章纲" });
  };

  it("卷和章都能选，各自带上写了多少的小字", () => {
    openWrite();
    const picker = openPicker();

    const volume = within(picker).getByRole("button", {
      name: "选择 卷一 · 青绫",
    });
    expect(volume).toBeInTheDocument();
    expect(volume.textContent).toContain(`${work.volumes[0].outline.length} 字`);

    const chapter = within(picker).getByRole("button", {
      name: "选择 第五章 火班",
    });
    expect(chapter.textContent).toContain("还没写");
  });

  it("加进去的那一条出现在清单里", () => {
    openWrite();
    // 挑一条不会被自动带出来的：自动那两条是当前章和当前章所属的卷。
    expect(
      screen.queryByRole("group", { name: "章纲 · 第五章 火班" }),
    ).toBeNull();

    fireEvent.click(
      within(openPicker()).getByRole("button", { name: "选择 第五章 火班" }),
    );

    const added = screen.getByRole("group", { name: "章纲 · 第五章 火班" });
    expect(within(added).getByLabelText("手动添加")).toBeInTheDocument();
  });

  it("已经在清单里的那一条，选择器里选不动", () => {
    openWrite();
    fireEvent.click(
      within(openPicker()).getByRole("button", { name: "选择 第五章 火班" }),
    );

    const again = within(openPicker()).getByRole("button", {
      name: /^选择 第五章 火班 · /,
    });
    expect(again).toBeDisabled();
  });
});
