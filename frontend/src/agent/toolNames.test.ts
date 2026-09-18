import { describe, expect, it } from "vitest";
import { TOOL_NAMES_IN_CHINESE, toolDisplayName } from "./toolNames";
// 合同正文，不是 fixture：仓库根 `contracts/` 下那一份由**后端生成**（它 introspect
// pydantic-ai 的注册表），前后端读的是同一个文件。`?raw` 而非 JSON import —— tsconfig
// 没开 resolveJsonModule，先例是 `toolSummary.test.ts` 读这同一份合同那处。
import agentToolsRaw from "../../../contracts/agent-tools.json?raw";

/**
 * 工具中文名那张表。
 *
 * **齐不齐不靠人数数。** 名单的权威在 `contracts/agent-tools.json`——后端生成的那
 * 一份，`backend/tests/test_agent.py` 拿整字典相等钉着它。这里遍历它的每一个键去查
 * 表，所以后端加一个工具而这一侧没跟上，是一条会红的测试，不是一条要靠谁记得的约定。
 *
 * 手抄一份二十个名字的清单再比对，就把「合同说有哪些工具」这件事复制成了两份，而
 * 抄的那一份不会自己更新——它只能证明我抄得和自己一致。
 */
describe("工具中文名", () => {
  const contract = JSON.parse(agentToolsRaw) as Record<string, readonly string[]>;

  /** 判据 1 · 合同 → 表：合同上的每一个工具都得有中文名。 */
  it("合同里的每一个工具都查得到中文名", () => {
    const missing = Object.keys(contract).filter(
      (name) => toolDisplayName(name) === name,
    );
    // 报的是缺了哪几个，不是「缺了 3 个」——红的时候直接看得见要补什么。
    expect(missing).toEqual([]);
    // 合同不是空的。上面那条对着一份读空了的合同也会绿（没有键就没有缺的），
    // 而读空的路真实存在：`?raw` 拿到空串、路径写错、JSON 解析出个 `{}`。
    expect(Object.keys(contract).length).toBeGreaterThan(0);
  });

  /**
   * 反过来也要对：表里不许有合同上没有的名字。
   *
   * 后端删掉一个工具、或者改了名，这里留下的那条就成了一个**永远不会出现在屏幕上
   * 的中文名**。它不会让任何东西变红，只是让人以为这一族还认得那个工具。
   */
  it("表里没有合同之外的名字", () => {
    const extra = Object.keys(TOOL_NAMES_IN_CHINESE).filter(
      (name) => !(name in contract),
    );
    expect(extra).toEqual([]);
  });

  /** 中文名不许撞车：两个工具同名，作者就分不出模型调的是哪一个。 */
  it("二十个中文名两两不同", () => {
    const names = Object.values(TOOL_NAMES_IN_CHINESE);
    expect(new Set(names).size).toBe(names.length);
  });

  /**
   * 判据 2 · 认不出退回英文。
   *
   * 这是这一族早就写下的规矩（`toolSummary` 的兜底、`ToolLine` 的注释）：不认识的
   * 工具**编一个像模像样的中文名比留着英文更糟，它看起来像知道**。后端上了新工具
   * 而前端还没跟上的那段窗口里，作者该看见的就是那个英文名。
   */
  it("表里没有的名字原样退回英文", () => {
    expect(toolDisplayName("some_new_tool")).toBe("some_new_tool");
    expect(toolDisplayName("")).toBe("");
  });

  /**
   * `Object.prototype` 上那几个名字不算「查得到」。
   *
   * 一张普通对象当查找表用，`toolDisplayName("constructor")` 会摸到原型链上的函数，
   * 屏幕上就出现一段 `function Object() { [native code] }`。这一条不是假想：模型
   * 名字是它自己吐的，后端只是原样转发。
   */
  it("原型链上的名字不当中文名用", () => {
    expect(toolDisplayName("constructor")).toBe("constructor");
    expect(toolDisplayName("toString")).toBe("toString");
    expect(toolDisplayName("__proto__")).toBe("__proto__");
  });

  /**
   * 中文名和摘要句得是同一套说法。
   *
   * 摘要句（`toolSummary.ts`）说「读取设定卡 · 沈砚」，中文名要是叫「读取概念卡」，
   * 同一屏上下两行就在用两个词指同一样东西——那比英文名还难认。作者举的例子里两者
   * 也是同一套字：「读取计划节点 · 南市放火」。
   */
  it("挑几条对着摘要句的说法核一遍", () => {
    expect(toolDisplayName("read_plan_node")).toBe("读取计划节点");
    // T7 R3：四个读卡工具合成 `read_card`，说法不变。
    expect(toolDisplayName("read_card")).toBe("读取设定卡");
    expect(toolDisplayName("read_timeline")).toBe("读取时间点");
    expect(toolDisplayName("read_context_list")).toBe("重算上下文清单");
  });

  /** 一个英文字母都不许留在中文名里——留了就是漏抄了半截。 */
  it("每个中文名都是中文", () => {
    for (const [name, chinese] of Object.entries(TOOL_NAMES_IN_CHINESE)) {
      expect(chinese, name).not.toMatch(/[A-Za-z_]/);
      expect(chinese.length, name).toBeGreaterThan(1);
    }
  });
});
