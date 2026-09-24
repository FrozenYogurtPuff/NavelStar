import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Fields } from "../changeList";
import { ProposedCard } from "./ProposedCard";

/**
 * 中间那一栏那张**提议中的卡**：用真卡片那套版式、在它之上标 diff、而且
 * **这一块里不存在任何能写到库里的路径**。
 *
 * 作者 2026-09-20：「参考资料的提议新增，应该界面和正常新增界面一样，在这个基础上显示
 * diff，将字段插入到正确的位置」。
 */

const MATERIAL: Fields = {
  title: { label: "标题", value: "南市火情备忘" },
  body: { label: "正文", value: "夜禁三刻落锁。" },
  useWhen: { label: "使用提示", value: "写火情" },
  afterId: { label: "排在谁后面", value: "巡夜司规矩" },
};

const CONCEPT: Fields = {
  cardType: { label: "类型", value: "人物" },
  title: { label: "标题", value: "程录事" },
  existsFrom: { label: "登场时间", value: "入司夜" },
  existsUntil: { label: "退场时间", value: null },
  description: { label: "描述", value: "巡夜司的录事，管名册。" },
};

const SOURCE = (name: string) =>
  readFileSync(join(__dirname, name), "utf8");

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * **「这一块里不存在任何能写到库里的路径」——三条一起，缺一条就漏。**
 *
 * CONTROL 2026-09-20 要的是「用真版式，但**在结构上就写不出去**——不是再加一道锁」，
 * 并且判据要能分辨：**没有可写的输入框** ≠ 有输入框但被禁用。
 *
 * 三条各管一件事，单拿任何一条都说不出「不存在」这句话：
 *
 * - **甲 · 结构**：那两个模块拿不到笔（不 import session / 写入链）。绕过它只要有人在
 *   同一个模块里加一行 import，所以它一个人不够。
 * - **乙 · 屏幕**：渲染出来一个可写控件都没有。它拦得住「有输入框但 `disabled`」，
 *   可拦不住一个没有 `<input>`、却挂着 `onClick={session.deleteMaterial}` 的按钮。
 * - **丙 · 行为**：把那一块里每一个节点都点一遍、敲一遍、粘一遍，**一条 HTTP 都不发**。
 *   它拦得住上面那一种，但只跑得到想得到的那几种交互。
 */
describe("提议中的那张卡 · 写不出去", () => {
  it("甲 · 那两个模块拿不到笔：不 import session，也不 import 写入链", () => {
    /*
      **判据落在「依赖」上，不是「行为」上**：拿不到 session 就没有「往哪写」这件事，
      这是类型和依赖层面的，不是运行时挡的。版式件（`CardLayout.tsx`）一起查——它收的
      是槽，自己也变不出一支笔。
    */
    for (const name of ["ProposedCard.tsx", "CardLayout.tsx"]) {
      /*
        **只看 import 那几行，不看整份源码。** 整份去 grep 的话，抬头那段解释「为什么不
        import 写入链」的注释自己就会把判据打红——头一版就是这么红的。注释里出现一个词
        不等于代码在用它（同 `grep` 数到删线注释那一类）。
      */
      const imports = SOURCE(name)
        .split("\n")
        .filter((line) => /^\s*import\b/.test(line))
        .join("\n");
      expect(imports, `${name} 摸到了 session`).not.toMatch(/session/);
      expect(imports, `${name} 摸到了写入链`).not.toMatch(/api\/writes|writeQueue/);
      // 前提：那几行真的读出来了——一行 import 都没有的话上面两句比的是空串。
      expect(imports.length, `${name} 一行 import 都没读到`).toBeGreaterThan(0);
    }
  });

  it("甲 · 版式件收不到回调 —— props 里没有任何函数类型", () => {
    /*
      「谁能写」完全由塞进去的那一份决定。版式件自己要是收得下一个 `onChange`，那就又有
      了一条「从版式往下写」的路——而它是两族共用的，一开口子两边都漏。
    */
    const source = SOURCE("CardLayout.tsx");
    const props = source.slice(source.indexOf("export function MaterialCardLayout"));
    expect(props, "版式件的 props 里出现了回调").not.toMatch(/\bon[A-Z]\w*\s*[?]?:/);
    expect(props, "版式件的 props 里出现了函数类型").not.toMatch(/=>\s*void/);
  });

  for (const [family, fields] of [
    ["material", MATERIAL],
    ["concept", CONCEPT],
  ] as const) {
    it(`乙 · ${family}：一个可写控件都没有 —— 断的是「没有」，不是「有但被禁用」`, () => {
      const { container } = render(
        <ProposedCard family={family} before={{}} after={fields} />,
      );
      const block = container.querySelector("[data-proposed-card]");
      expect(block).not.toBeNull();
      /*
        **数的是 0，不是「都 disabled」。** 这两件事作者看得出差别（一个是读物，一个是
        被按住的写字板），判据也该看得出：有输入框但禁用的那一版，这一句照样红。
      */
      expect(
        block?.querySelectorAll("input, textarea, select, [contenteditable]").length,
        "这一块里有可写控件",
      ).toBe(0);
    });

    it(`丙 · ${family}：把每一个节点都点一遍、敲一遍、粘一遍，一条 HTTP 都不发`, () => {
      const sent = vi.fn();
      vi.stubGlobal("fetch", sent);
      const { container } = render(
        <ProposedCard family={family} before={{}} after={fields} />,
      );
      const block = container.querySelector("[data-proposed-card]");
      if (block === null) throw new Error("这一块没画出来");
      /*
        **遍历的是每一个后代，不是挑几个**：挑的那几个永远是我想得到的那几个，而这条
        判据要拦的正是「哪天有人从别处传了一个能写的节点进来」。

        **名单先取下来再打，而且一个字都不许往 DOM 上写。** 头一版这里是
        `fireEvent.input(node, { target: { textContent: "改一个字" } })`——testing-library
        会把 `target` 上那几格**赋到节点上**，于是循环第一下就把整块的孩子全冲掉了
        （实测 `block.innerHTML` 只剩「改一个字」五个字），后面几十下全打在空气上。
        那时候往这一块里塞一颗真会发请求的按钮，这一条**照样绿**——探针自己把要探的东西
        砸了。
      */
      const nodes = [block, ...block.querySelectorAll("*")];
      for (const node of nodes) {
        fireEvent.click(node);
        fireEvent.keyDown(node, { key: "a" });
        fireEvent.input(node);
        fireEvent.paste(node);
        fireEvent.blur(node);
      }
      // 前提：打的是真的那一块，不是被自己砸剩下的残骸。
      expect(block.querySelectorAll("*").length, "这一块被探针砸空了").toBe(
        nodes.length - 1,
      );
      expect(sent, "这一块发出了一条请求").not.toHaveBeenCalled();
    });
  }
});

/**
 * 版式与 diff。两族各断一次，不共用一条——共用的话某一族画错了另一族替它绿着。
 */
describe("提议中的那张卡 · 版式与 diff", () => {
  /** 屏幕上从上往下读到的那几格标签。**按结构读，不是按截图。** */
  function labelsOf(container: HTMLElement): string[] {
    const block = container.querySelector("[data-proposed-card]");
    if (block === null) throw new Error("这一块没画出来");
    const marks = ["参考资料", "何时参考", "登场时间", "退场时间"];
    return [...block.querySelectorAll("*")]
      .map((one) => (one.childElementCount === 0 ? (one.textContent ?? "").trim() : ""))
      .filter((text) => marks.includes(text));
  }

  it("资料卡：用的是真卡片那套版式（抬头「参考资料」、「何时参考」在标题与正文之间）", () => {
    const { container } = render(
      <ProposedCard family="material" before={{}} after={MATERIAL} />,
    );
    expect(labelsOf(container)).toEqual(["参考资料", "何时参考"]);
    // 三格的值都在，而且「排在谁后面」**不在**——真卡片上没有这一格。
    const block = container.querySelector("[data-proposed-card]");
    expect(block?.textContent).toContain("南市火情备忘");
    expect(block?.textContent).toContain("写火情");
    expect(block?.textContent).toContain("夜禁三刻落锁。");
    expect(block?.textContent, "摆了真卡片上没有的那一格").not.toContain("巡夜司规矩");
    // Expand 属于真卡片正文编辑器，不属于只读版式槽；提议卡结构上拿不到这条回调。
    expect(
      block?.querySelector('[aria-label="展开参考资料正文全屏编辑"]'),
    ).toBeNull();
  });

  it("设定卡：类型在标题上面，登场 / 退场在描述上面 —— 照真卡片从上往下那一份", () => {
    const { container } = render(
      <ProposedCard family="concept" before={{}} after={CONCEPT} />,
    );
    expect(labelsOf(container)).toEqual(["登场时间", "退场时间"]);
    /*
      **顺序也断，不只断在不在**：`toEqual` 对顺序敏感，而屏幕上那几格就是按这个先后画的。
      类型那一格没有标签（真卡片上它是一颗胶囊），所以按**文档序**断它排在标题前面。
    */
    const block = container.querySelector("[data-proposed-card]");
    const text = block?.textContent ?? "";
    expect(text.indexOf("人物"), "类型没排在标题前面").toBeLessThan(text.indexOf("程录事"));
    expect(text.indexOf("程录事")).toBeLessThan(text.indexOf("入司夜"));
    expect(text.indexOf("入司夜")).toBeLessThan(text.indexOf("巡夜司的录事"));
  });

  it("整条新建：只摆新值，不摆「（无）→」", () => {
    /*
      `bc3e270` 定的规矩、`415f2f3` 推广到稿子那一族的那一条，这里是第六、七类，
      **用同一套说法**，不另起第三种长相。
    */
    const { container } = render(
      <ProposedCard family="concept" before={{}} after={CONCEPT} />,
    );
    const block = container.querySelector("[data-proposed-card]");
    expect(block?.textContent, "新建那几格摆了「（无）→」").not.toContain("（无）");
    // 而且没有划删除线的那一侧——新建只有「加进来的那一侧」。
    expect(block?.querySelectorAll(".line-through").length).toBe(0);
  });

  it("这一条这一格没提（after 是 null）：整格不画，不替它说「（无）」", () => {
    const { container } = render(
      <ProposedCard family="concept" before={{}} after={CONCEPT} />,
    );
    // `existsUntil` 的 value 是 null——标签还在（版式是固定的），但值那一格是空的。
    const block = container.querySelector("[data-proposed-card]");
    expect(block?.textContent).not.toContain("（无）");
  });
});
