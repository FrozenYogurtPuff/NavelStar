import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WRITE_DELAY } from "../api/writeQueue";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { OutlineWorkbench } from "./OutlineWorkbench";
import { stubPlanServer } from "./planServer.testkit";

/*
  大纲每一行画一次就调一次 `useFieldSizingFallback(titleRef, node.title, { width: true })`（`OutlineRowView` 的标题框）：包一层探针（真实现照跑），
  按标题记下每一次——记下来的就是这一拍画了哪几行。只记 `width: true` 那一种（别处的一行标题框 `OneLineTitle` 不带它）。
*/
const drawn = vi.hoisted(() => ({ titles: [] as string[] }));
vi.mock("../fieldSizingFallback", async (importOriginal) => {
  const real = await importOriginal<typeof import("../fieldSizingFallback")>();
  return {
    ...real,
    useFieldSizingFallback: (...args: Parameters<typeof real.useFieldSizingFallback>) => {
      if (args[2]?.width === true) drawn.titles.push(args[1]);
      real.useFieldSizingFallback(...args);
    },
  };
});

/*
  锁那一颗里的图标（`LockButton` → `Glyph`，名字 lock / lockOpen / lockPartial）每画一次数一下：`LockToggle` 订阅着会话、每打一个字都画，
  里面那颗按钮样子没变就不该再画（`LockButton` 是 memo 的，EXP-BATCH4 单 20 · B3）。
*/
const glyphs = vi.hoisted(() => ({ lock: 0 }));
vi.mock("../ui", async (importOriginal) => {
  const real = await importOriginal<typeof import("../ui")>();
  return {
    ...real,
    Glyph: (props: Parameters<typeof real.Glyph>[0]) => {
      if (/^lock/.test(props.name)) glyphs.lock += 1;
      return real.Glyph(props);
    },
  };
});

/*
  订阅着会话的那一颗锁（`LockToggle`）给节点画了几次：大纲每一行那颗锁由大纲那一层递（`RowContext.lockView`），不该有一颗是它——~~每一行一颗 `LockToggle`~~
  跟着会话每一次换（作者每打一个字、每一次「保存中 / 已保存」）1,500 颗全画（EXP-BATCH4 单 20 · B3）。
*/
const toggles = vi.hoisted(() => ({ planNode: 0 }));
vi.mock("../variants/LockToggle", async (importOriginal) => {
  const real = await importOriginal<typeof import("../variants/LockToggle")>();
  return {
    ...real,
    LockToggle: (props: Parameters<typeof real.LockToggle>[0]) => {
      if (props.target.kind === "plan_node") toggles.planNode += 1;
      return real.LockToggle(props);
    },
  };
});

/*
  摘要预览那一格（`LiveValuePreview` / `LiveValuePreviewOf`）给哪几个节点画了：大纲每一行的那一格由大纲那一层递 live 那几层（`RowContext.layers`），
  只跟着那一行重画；~~每一行一格订阅会话的 `LiveValuePreview`~~——作者每打一个字 1,500 格全画（EXP-BATCH2 单 5，接单 20 B3）。两样都记。
*/
const previews = vi.hoisted(() => ({ subjects: [] as string[] }));
vi.mock("../variants/liveShadowUi", async (importOriginal) => {
  const real = await importOriginal<typeof import("../variants/liveShadowUi")>();
  return {
    ...real,
    LiveValuePreview: (props: Parameters<typeof real.LiveValuePreview>[0]) => {
      previews.subjects.push(props.subject);
      return real.LiveValuePreview(props);
    },
    LiveValuePreviewOf: (props: Parameters<typeof real.LiveValuePreviewOf>[0]) => {
      previews.subjects.push(props.subject);
      return real.LiveValuePreviewOf(props);
    },
  };
});

/**
 * 故事线大纲每打一个字**只重画那一行和它的上级**（EXP-BATCH4 单 20 · B3）。行是 `memo` 的、行对象按节点共享（`outlineModel.outlineView`），
 * 但行里只要还订阅着会话（~~`useLiveRecalled()`~~），作者每打一个字会话换一份，所有行照样全重画——真浏览器里 1,500 行打 5 个字，行那一层 2 秒。
 *
 * 种子里主线（l1）：1 沈砚入巡夜司（n1）> 1.1 名册第三十七行（n2）> 1.1.1 墨点是谁点的（n7）；2 青绫私信（n3）> 2.1 南市放火（n4）；3 当众揭穿（n6）。
 * 北衙旧案（l2）：1 北衙抄档旧事（n5）、2 核心诡计 · 青绫辨伪（n8）。在 1.1.1 上打字：画的只该是它、1.1、1。
 */
describe("故事线大纲打一个字只重画那一行和它的上级（EXP-BATCH4 单 20 · B3）", () => {
  it("在 1.1.1 的标题上打字：这一拍、写进去落定那一拍，画的都只有 1.1.1、1.1、1（~~每一行都重画~~）", async () => {
    stubPlanServer(work);
    render(
      <SessionProvider work={work} initialSurface="plan">
        <OutlineWorkbench />
      </SessionProvider>,
    );
    const outline = screen.getByRole("tree", { name: "故事线大纲" });
    const field = within(within(outline).getByRole("region", { name: "主线" })).getByRole("textbox", { name: "1.1.1 标题" }) as HTMLTextAreaElement;
    const rows = within(outline).getAllByRole("textbox", { name: / 标题$/ }).length;
    expect(rows).toBeGreaterThan(5);
    // 先点进去：选中那一行、光标落到那一行，这一下本来就要全画（选中的是哪一行变了）。量的是之后打字那几下。
    act(() => {
      field.focus();
    });
    fireEvent.click(field);
    const was = field.value;

    drawn.titles.length = 0;
    glyphs.lock = 0;
    toggles.planNode = 0;
    // 摘要预览那一格：先确认这几行平时是画着的（不然下面那一句「没有别的」问不出东西）。
    expect(previews.subjects).toEqual(expect.arrayContaining(["n3", "n4", "n5"]));
    previews.subjects.length = 0;
    fireEvent.change(field, { target: { value: `${was}雨` } });
    expect(new Set(drawn.titles)).toEqual(new Set([`${was}雨`, "名册第三十七行", "沈砚入巡夜司"]));
    // 每一行那颗锁：样子没变，一颗都不重画（~~订阅会话的那一层一画，里面的按钮、图标跟着全画~~）。
    expect(document.querySelectorAll('[data-lock-target^="plan_node:"]').length).toBeGreaterThan(5);
    expect(glyphs.lock).toBe(0);
    expect(toggles.planNode).toBe(0);
    // 摘要预览那一格：只跟着那三行（1.1.1 正改着标题、选中着，不画预览；1.1、1 的那一格跟着它们的行重画），别的节点一格都不画。
    expect(previews.subjects.filter((subject) => !["n7", "n2", "n1"].includes(subject))).toEqual([]);

    // 写进去、落定（合并器那一拍过去、回包回来）：落定那一下也不该把别的行重画一遍。
    drawn.titles.length = 0;
    await act(() => new Promise((resolve) => setTimeout(resolve, WRITE_DELAY + 50)));
    await act(async () => {
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    });
    expect(drawn.titles.filter((title) => ![`${was}雨`, "名册第三十七行", "沈砚入巡夜司"].includes(title))).toEqual([]);
  });
});

/**
 * 改的是一个**带子节点**的节点：只重画它自己那一行（它没有上级），底下那几行一行都不画（EXP-BATCH2 单 5 · M4 查出来的）。~~孩子那几行跟着全画~~——
 * `OutlineRowView` 里面那个函数也叫 `OutlineRowView` 时，摆孩子那一句指的是没 memo 的那一个（真浏览器：在一幕的标题上打字，每个字画 41 行）。
 * 上面那一条在叶子（1.1.1）上打字，问不出这件事。
 */
describe("故事线大纲在带子节点的那一行上打字（EXP-BATCH2 单 5 · M4）", () => {
  it("在「1 沈砚入巡夜司」的标题上打字：只画 1，1.1、1.1.1 一行都不画", () => {
    stubPlanServer(work);
    render(
      <SessionProvider work={work} initialSurface="plan">
        <OutlineWorkbench />
      </SessionProvider>,
    );
    const outline = screen.getByRole("tree", { name: "故事线大纲" });
    const field = within(within(outline).getByRole("region", { name: "主线" })).getByRole("textbox", { name: "1 标题" }) as HTMLTextAreaElement;
    act(() => {
      field.focus();
    });
    fireEvent.click(field);
    const was = field.value;
    drawn.titles.length = 0;
    fireEvent.change(field, { target: { value: `${was}雨` } });
    expect(drawn.titles).toContain(`${was}雨`);
    expect(drawn.titles.filter((title) => title !== `${was}雨`)).toEqual([]);
  });
});

/**
 * 那一行的锁改由大纲那一层递（`RowContext.lockView` / `toggleLock`，~~每一行一颗 `LockToggle`~~）之后，点它照旧是那一下：发一笔 `POST /locks/toggle`
 * （同 `LockToggle`：`{kind, id, versionKey: null}`），在途时就照点完的样子画（`aria-pressed`），回包到了画成自己锁着的那一种。
 */
describe("故事线大纲那一行的锁（EXP-BATCH4 单 20 · B3：由大纲那一层递）", () => {
  it("点「3 当众揭穿」那一行的锁：发一笔锁定、在途就画成锁着，落定后是自己锁着的那一种", async () => {
    stubPlanServer(work);
    const base = globalThis.fetch;
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/locks/toggle")) {
          const body = JSON.parse(String(init?.body)) as { kind: string; id: string; versionKey: string | null };
          sent.push(body);
          return new Response(JSON.stringify({ revision: 99, locks: [body] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return base(input, init);
      }),
    );
    render(
      <SessionProvider work={work} initialSurface="plan">
        <OutlineWorkbench />
      </SessionProvider>,
    );
    const button = () => document.querySelector<HTMLButtonElement>('[data-lock-target="plan_node:n6"]')!;
    expect(button()).toHaveAttribute("data-lock", "none");
    expect(button()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button());
    expect(button()).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(sent).toEqual([{ kind: "plan_node", id: "n6", versionKey: null }]);
    expect(button()).toHaveAttribute("data-lock", "own");
    expect(button()).toHaveAttribute("aria-pressed", "true");
  });
});
