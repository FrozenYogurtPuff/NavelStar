import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { getAppearance } from "../appearance";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { TOOLBAR_ACTION_CLASS } from "../ManuscriptToolbar";
import { SessionProvider, useSession, type Session } from "../session";
import { reloadCollabSettings } from "../settings/collabStore";
import { TypographyPanel } from "../TypographyPanel";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * 章纲 / 卷纲 / 参考资料正文的单编抬头上那颗「字」（作者 2026-10-01：「章纲卷纲、参考资料等编辑器页面也应该有工具栏上的那些
 * 字体、布局调整的按钮」）。
 *
 * 每一处问三件事：按钮在、点开是那六样；改字号 → 这一页的编辑区当场换字号；**回到正文页也是这个字号**（同一份设置，不是另开
 * 一份「文档排版」）。
 *
 * 「同一个组件」不靠比输出：`TypographyPanel` 整个模块换成包着真实现的 `vi.fn`（行为一点不变），问单编抬头和正文按钮条各调没调
 * ——逐字抄一份面板塞进单编，输出一模一样，只有这一刀分得出来（同 `beatRangeQuote.test.ts`）。`vi.mock` 管整个文件，所以单放一份。
 */

vi.mock("../TypographyPanel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../TypographyPanel")>();
  return { ...actual, TypographyPanel: vi.fn(actual.TypographyPanel) };
});

const panelSpy = vi.mocked(TypographyPanel);

/** 单编抬头那一颗（往左长）各渲染过几次。 */
const headerCalls = () => panelSpy.mock.calls.filter(([props]) => props.align === "end");
/** 正文按钮条那一颗（默认往右长，样子是按钮条那一份）。 */
const toolbarCalls = () =>
  panelSpy.mock.calls.filter(
    ([props]) => props.align === undefined && props.buttonClassName === TOOLBAR_ACTION_CLASS,
  );

beforeEach(() => {
  panelSpy.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

function mount(surface: "plan" | "world" | "write") {
  current = null;
  render(
    <SessionProvider work={work} initialSurface={surface}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const SIX = ["字体", "字号", "宽度", "背景", "首行缩进", "段距"];

/** 在这一块里打开「字」，挑 24 号，回来时那一片还开着。 */
function pickSize24In(region: HTMLElement) {
  const button = within(region).getByRole("button", { name: "排版设置" });
  expect(button.className).toBe(`${TOOLBAR_ACTION_CLASS} `);
  fireEvent.click(button);
  const panel = within(region).getByRole("group", { name: "排版" });
  expect(SIX.map((name) => within(panel).getByRole("group", { name }) !== null)).toEqual(SIX.map(() => true));
  fireEvent.click(within(within(panel).getByRole("group", { name: "字号" })).getByRole("button", { name: "24" }));
}

/** 回到创作页，正文编辑区的字号。 */
function manuscriptFontSizeAfterGoingToWrite(): string {
  panelSpy.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "创作" }));
  const manuscript = screen.getByRole("textbox", { name: "章节正文" });
  // 正文页那一颗也是同一个组件——两处各调一次，才算「同一颗」。
  expect(toolbarCalls().length).toBeGreaterThan(0);
  return manuscript.style.fontSize;
}

describe("单编抬头上的「字」：同一个组件、同一份设置", () => {
  it("章纲单编：按钮在、六样都在，改字号这一章的章纲当场变，回到正文页也是这个字号", () => {
    mount("plan");
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    // 总览里没有单编抬头，这一颗还没画过。
    expect(headerCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "展开第1章全屏编辑" }));
    const region = screen.getByRole("region", { name: "第1章章纲文档" });
    expect(headerCalls().length).toBeGreaterThan(0);

    const editor = within(region).getByRole("textbox", { name: "第1章章纲" });
    expect(editor.style.fontSize).toBe("20px");
    pickSize24In(region);

    expect(editor.style.fontSize).toBe("24px");
    expect(getAppearance().fontSize).toBe(24);
    expect(manuscriptFontSizeAfterGoingToWrite()).toBe("24px");
  });

  it("卷纲单编：同上", () => {
    mount("plan");
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    fireEvent.click(screen.getByRole("button", { name: "展开卷一 · 青绫卷纲全屏编辑" }));
    const region = screen.getByRole("region", { name: "卷一 · 青绫卷纲文档" });
    expect(headerCalls().length).toBeGreaterThan(0);

    const editor = within(region).getByRole("textbox", { name: "卷一 · 青绫卷纲" });
    expect(editor.style.fontSize).toBe("20px");
    pickSize24In(region);

    expect(editor.style.fontSize).toBe("24px");
    expect(getAppearance().fontSize).toBe(24);
    expect(manuscriptFontSizeAfterGoingToWrite()).toBe("24px");
  });

  it("参考资料正文单编：同上", () => {
    mount("world");
    fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
    expect(headerCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
    const region = screen.getByRole("region", { name: "参考资料正文文档" });
    expect(headerCalls().length).toBeGreaterThan(0);

    const editor = within(region).getByRole("textbox", { name: "参考资料正文" });
    expect(editor.style.fontSize).toBe("20px");
    pickSize24In(region);

    expect(editor.style.fontSize).toBe("24px");
    expect(getAppearance().fontSize).toBe(24);
    expect(manuscriptFontSizeAfterGoingToWrite()).toBe("24px");
  });

  it("反过来：正文页调了字号，进单编也是这个字号", () => {
    mount("write");
    const toolbar = screen.getByRole("toolbar", { name: "正文编辑" });
    fireEvent.click(within(toolbar).getByRole("button", { name: "排版设置" }));
    fireEvent.click(within(screen.getByRole("group", { name: "字号" })).getByRole("button", { name: "28" }));

    fireEvent.click(screen.getByRole("button", { name: "故事计划" }));
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    fireEvent.click(screen.getByRole("button", { name: "展开第1章全屏编辑" }));
    const region = screen.getByRole("region", { name: "第1章章纲文档" });
    expect(within(region).getByRole("textbox", { name: "第1章章纲" }).style.fontSize).toBe("28px");
    // 单编抬头那一片里亮着的也是 28：两颗读的是同一份。
    fireEvent.click(within(region).getByRole("button", { name: "排版设置" }));
    expect(
      within(within(region).getByRole("group", { name: "字号" })).getByRole("button", { name: "28" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

describe("单编抬头上的「字」：Esc 只收这一片", () => {
  it("开着「字」按 Esc：收起这一片、人还在单编里，焦点回到「字」；再按一次才退出单编", () => {
    mount("plan");
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    fireEvent.click(screen.getByRole("button", { name: "展开第1章全屏编辑" }));
    const region = screen.getByRole("region", { name: "第1章章纲文档" });
    const button = within(region).getByRole("button", { name: "排版设置" });
    fireEvent.click(button);
    const size = within(within(region).getByRole("group", { name: "字号" })).getByRole("button", { name: "22" });
    size.focus();
    fireEvent.click(size);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(within(region).queryByRole("group", { name: "排版" })).toBeNull();
    expect(screen.getByRole("region", { name: "第1章章纲文档" })).toBe(region);
    expect(button).toHaveFocus();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "第1章章纲文档" })).toBeNull();
  });
});

/**
 * live 正画着这一篇纲的 diff：单编的编辑区整块换成预览（`DocumentEditorMode` 的 `body`）。正文页在预览时整条按钮条不画
 * （`VariantAWrite` 的 `!previewing`），这里照着来——那一屏是提议改完的样子，不是作者的稿子。
 */
describe("单编被提议预览占着时，「字」不画（照正文页那条规矩）", () => {
  function stubLiveOn() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/settings/collaboration")) {
          return new Response(
            JSON.stringify({ collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: false, liveModeEnabled: true }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  }

  function outlineItem(chapterId: string, text: string): ChangeItemView {
    return {
      id: "o1",
      versionRootId: "o1",
      versionNumber: 1,
      setId: "s1",
      position: 0,
      rationale: "因为",
      variantGroup: "g-o1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
      kind: "chapter.outline",
      target: { chapter_id: chapterId },
      payload: { outline: text },
      base: { exists: true, chapter_id: chapterId, outline: work.chapters.find((one) => one.id === chapterId)?.outline ?? "" },
    };
  }

  function targetOf(one: ChangeItemView): LiveTarget {
    const target = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
    if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
    return target;
  }

  it("预览这一章章纲时抬头上没有「字」；预览一走，「字」回来", async () => {
    stubLiveOn();
    mount("plan");
    await act(async () => {
      await reloadCollabSettings();
    });
    // ~~`expect(session().liveEnabled).toBe(true)`~~：live mode 永远开着（作者 2026-10-15），会话上没有这一格了。
    // 作者自己先开着这一章的单编（live 开的那一篇预览一走会被收回去，那样就没有「回来」可看了）。
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    fireEvent.click(screen.getByRole("button", { name: "展开第3章全屏编辑" }));
    const region = () => screen.getByRole("region", { name: "第3章章纲文档" });
    // 对照：没有预览时「字」在——下面那条不是因为这一页压根没有它才绿的。
    expect(within(region()).getByRole("button", { name: "排版设置" })).toBeInTheDocument();

    const item = outlineItem("c3", "沈砚认出了青绫纸。");
    act(() => session().noteProposalLocated(item.id, targetOf(item), null, 0, 1));
    act(() => session().toggleChangePreview(targetOf(item)));

    // 前提：编辑区真的被预览占着（编辑器不在、diff 在）。
    await waitFor(() => expect(within(region()).queryByRole("textbox")).toBeNull());
    expect(within(region()).getByText("沈砚认出了青绫纸。")).toBeInTheDocument();
    expect(within(region()).queryByRole("button", { name: "排版设置" })).toBeNull();

    act(() => session().toggleChangePreview(targetOf(item)));
    await waitFor(() => expect(within(region()).getByRole("textbox", { name: "第3章章纲" })).toBeInTheDocument());
    expect(within(region()).getByRole("button", { name: "排版设置" })).toBeInTheDocument();
  });
});
