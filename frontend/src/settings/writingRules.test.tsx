import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { organizerStatus } from "./organizerStatus.fixture";
import {
  RULES_ADD_LABEL,
  RULES_CATEGORY_LABEL,
  RULES_DRAFT_LABEL,
  RULES_SUBMIT_LABEL,
} from "./panel";
import { SettingsModal } from "./SettingsModal";
import { renderSettingsPage } from "./settingsPageKit";
import { WritingRulesPanel } from "./WritingRulesPanel";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 写作守则那一栏（C1，设计稿 `design-rules-aliases-steps.md` §3.1–§3.4、§6.1）。
 *
 * 两件事分开问：
 *
 * - **这一栏在不在**（跟着书走：主页上整栏不画）。断在**渲染出来的框**上，不是断在
 *   `SETTINGS_CATEGORIES` 那个数组上——数组那一半在 `panel.test.ts` 里另有一条。只断数组，
 *   组件照样可能把整份数组画上去；只断渲染，判断挪个地方就没人守。
 * - **改动真的发出去了**。判据是**出到线上的那一份**（方法、路径、请求体逐字段），不是屏幕
 *   上那一行变没变：本地状态是乐观改的，屏幕会立刻变，包里可能什么都没有。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 「模型」那一类一挂上就去读这两样；这个文件问的不是它们。 */
const MODEL_SETTINGS = {
  models: [],
  model: null,
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: null,
  configPath: null,
  profiles: [],
};

function stubSettings() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/settings/model")) return json(200, MODEL_SETTINGS);
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      return json(200, {});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("写作守则 · 这一栏在哪儿画", () => {
  it("写作守则 · 主页上的设置里没有这一栏", async () => {
    stubSettings();
    render(<SettingsModal onClose={() => {}} />);

    const nav = await screen.findByRole("navigation", { name: "设置分类" });
    expect(
      within(nav).queryByRole("button", { name: RULES_CATEGORY_LABEL }),
    ).toBeNull();
    // 左边那一列整个没画出来的话，上面那一句也成立——所以再钉一类留下的。
    expect(within(nav).getByRole("button", { name: "模型" })).toBeInTheDocument();
  });

  it("写作守则 · 在一本书里面（设置页，~~项目设置框~~）这一栏在，在「本书」那一组", async () => {
    // 上面那条的反面。少了这一条，「把整类删掉」和「按 scope 滤掉」在判据里长得一模一样。
    stubSettings();
    renderSettingsPage({ category: "model" });

    const nav = await screen.findByRole("navigation", { name: "设置分类" });
    expect(within(within(nav).getByRole("group", { name: "本书" })).getByRole("button", { name: new RegExp(RULES_CATEGORY_LABEL) })).toBeInTheDocument();
    expect(
      within(nav).getByRole("button", { name: RULES_CATEGORY_LABEL }),
    ).toBeInTheDocument();
  });
});

describe("写作守则 · 增删改走的是写入队列", () => {
  const RULE = {
    id: "rule-1",
    text: "先写场景，再写心理。",
    enabled: true,
    createdAt: "2026-09-15T01:00:00.000Z",
    updatedAt: "2026-09-15T01:00:00.000Z",
    sourceChangeItemId: null,
    scope: [],
  };
  const book: Work = { ...work, writingRules: [RULE] };

  type Sent = { url: string; method: string; body: unknown };

  /** 记下**每一笔非 GET**，不只 `/writing-rules` 那些：多发了一笔别处的，这里也看得见。 */
  function mountPanel(): Sent[] {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method !== "GET") {
          const body = init?.body;
          sent.push({
            url,
            method,
            body: body === undefined || body === null ? null : withoutBase(JSON.parse(String(body))),
          });
        }
        return json(200, { revision: 7 });
      }),
    );
    render(
      <SessionProvider work={book}>
        <WritingRulesPanel />
      </SessionProvider>,
    );
    return sent;
  }

  /** 写入链走的是 promise 链；同步断言会赶在请求真的出去之前跑完。 */
  const settle = async () => {
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
  };

  it("写作守则 · 新增 / 改正文 / 停用 / 删除各走一次写入，请求体逐字段对", async () => {
    const sent = mountPanel();

    // ① 新增。**正文修剪过再发**：服务端自己也 `strip()`，不修剪的话本地那一份和包里那一份
    //    差着首尾空白。
    fireEvent.click(screen.getByRole("button", { name: RULES_ADD_LABEL }));
    fireEvent.change(screen.getByLabelText(RULES_DRAFT_LABEL), {
      target: { value: "  对话多一点，别大段描写心理。  " },
    });
    fireEvent.click(screen.getByRole("button", { name: RULES_SUBMIT_LABEL }));
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url.endsWith("/writing-rules")).toBe(true);
    expect(sent[0].body).toEqual({
      id: expect.any(String),
      text: "对话多一点，别大段描写心理。",
      // 作者手写的这一条没有来源。这一格是它和「AI 提议采纳来的那一条」唯一的分别，
      // 省掉它就分不出哪条守则是 AI 提的。
      sourceChangeItemId: null,
    });

    // ② 改正文。失焦即提交（同资料那一栏），不等防抖那 300 毫秒。
    sent.length = 0;
    const first = screen.getByLabelText("第 1 条写作守则");
    fireEvent.change(first, { target: { value: "先写场景，再写心理，别解释。" } });
    fireEvent.blur(first);
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("PATCH");
    expect(sent[0].url.endsWith(`/writing-rules/${RULE.id}`)).toBe(true);
    // 只带改了的那一格：请求体是 `extra="forbid"` 的，多一格是 422 而不是悄悄丢掉。
    expect(sent[0].body).toEqual({ text: "先写场景，再写心理，别解释。" });

    // ③ 停用。打勾不是打字，当场发。
    sent.length = 0;
    fireEvent.click(screen.getByLabelText("启用第 1 条写作守则"));
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("PATCH");
    expect(sent[0].url.endsWith(`/writing-rules/${RULE.id}`)).toBe(true);
    expect(sent[0].body).toEqual({ enabled: false });

    // ④ 删除。
    sent.length = 0;
    fireEvent.click(screen.getByLabelText("删除第 1 条写作守则"));
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("DELETE");
    // 作者从界面删的都带墓碑（单 31 第一步），删完底下能「撤回删除」/ ⌘Z。
    expect(sent[0].url.endsWith(`/writing-rules/${RULE.id}?tombstone=1`)).toBe(true);
    expect(sent[0].body).toBeNull();
  });

  it("写作守则 · 适用范围：点一下小签当场存，整份发出去；「全部」清掉所有勾；勾了的那一条挪到它那一组（作者 10-21 使用意见第 8 条）", async () => {
    const sent = mountPanel();
    const scopes = () => screen.getByRole("group", { name: "第 1 条写作守则的适用范围" });
    expect(within(scopes()).getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "写作守则 · 全部" })).toContainElement(screen.getByLabelText("第 1 条写作守则"));

    fireEvent.click(within(scopes()).getByRole("button", { name: "设定" }));
    await settle();
    fireEvent.click(within(scopes()).getByRole("button", { name: "正文" }));
    await settle();
    // 一次点一档就发一次，发的是改完之后的整份（按四档的先后，不按点的先后）。
    expect(sent.map((one) => [one.method, one.body])).toEqual([
      ["PATCH", { scope: ["setting"] }],
      ["PATCH", { scope: ["text", "setting"] }],
    ]);
    expect(within(scopes()).getByRole("button", { name: "正文" })).toHaveAttribute("aria-pressed", "true");
    expect(within(scopes()).getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "false");
    // 勾了两档的只在第一档那一组出现一次（同一条守则不摆两个能打字的框）。
    expect(screen.queryByRole("region", { name: "写作守则 · 全部" })).toBeNull();
    expect(screen.getByRole("region", { name: "写作守则 · 正文" })).toContainElement(screen.getByLabelText("第 1 条写作守则"));
    expect(screen.queryByRole("region", { name: "写作守则 · 设定" })).toBeNull();
    expect(screen.getAllByLabelText("第 1 条写作守则")).toHaveLength(1);

    sent.length = 0;
    fireEvent.click(within(scopes()).getByRole("button", { name: "全部" }));
    await settle();
    expect(sent.map((one) => [one.method, one.body])).toEqual([["PATCH", { scope: [] }]]);
    expect(screen.getByRole("region", { name: "写作守则 · 全部" })).toContainElement(screen.getByLabelText("第 1 条写作守则"));
  });

  it("写作守则 · 停用的那一条灰着留在原处，不挪到最后", async () => {
    // §8.1 第 2 条：停用多半是暂时的，位置不动才找得回来。
    mountPanel();

    fireEvent.click(screen.getByRole("button", { name: RULES_ADD_LABEL }));
    fireEvent.change(screen.getByLabelText(RULES_DRAFT_LABEL), {
      target: { value: "第二条。" },
    });
    fireEvent.click(screen.getByRole("button", { name: RULES_SUBMIT_LABEL }));
    await settle();

    fireEvent.click(screen.getByLabelText("启用第 1 条写作守则"));
    await settle();

    // 停用之后它还是第 1 条，正文一个字没动。
    expect(screen.getByLabelText("启用第 1 条写作守则")).not.toBeChecked();
    expect(screen.getByLabelText("第 1 条写作守则")).toHaveValue(RULE.text);
    expect(screen.getByLabelText("第 2 条写作守则")).toHaveValue("第二条。");
  });

  it("写作守则 · 改了正文马上删：先发出那一笔改动，再发删除", async () => {
    /*
      判据是**出到线上的顺序**，不是「两笔都发了」。

      改正文那一笔压在 300 毫秒的合并器里。删除要是先到，那一笔改动回来就是 404——
      顺序不对，不是内容不对（规格 2.4，同 `deleteMaterial` / `deleteConcept`）。
      `deleteWritingRule` 开头那句 `queue.flush()` 管的就是这件事，拿掉它这一条必须红。

      **故意不碰失焦**：`onBlur` 自己会 flush，先失焦再删就变成「手动提交过了再删」，
      删除路径上那道 flush 反而没人守——而那正是要守的东西。
    */
    const sent = mountPanel();

    const first = screen.getByLabelText("第 1 条写作守则");
    fireEvent.change(first, { target: { value: "改到一半就删。" } });
    // 这一刻那一笔还在合并器里躺着，一个请求都没出去；不先钉这一句，下面的顺序
    // 断言在「改动本来就立刻发出去」的实现上也会绿。
    await settle();
    expect(sent).toEqual([]);

    fireEvent.click(screen.getByLabelText("删除第 1 条写作守则"));
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent.map((one) => one.method)).toEqual(["PATCH", "DELETE"]);
    expect(sent[0].url.endsWith(`/writing-rules/${RULE.id}`)).toBe(true);
    expect(sent[0].body).toEqual({ text: "改到一半就删。" });
    expect(sent[1].url.endsWith(`/writing-rules/${RULE.id}?tombstone=1`)).toBe(true);
  });
});
