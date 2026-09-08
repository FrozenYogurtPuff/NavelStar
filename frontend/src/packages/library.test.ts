import { describe, expect, it } from "vitest";
import type { WriteStatus } from "../api/writeQueue";
import { HISTORY_TITLE } from "../history/versions";
import {
  canSwitchTo,
  displayPackageName,
  PACKAGE_SUFFIX,
  packageNameProblem,
  samePackage,
  switchConfirmPrompt,
  type SwitchGateInput,
} from "./library";
import { IMPORT_OVERWRITE_WARNING } from "./transfer";

/**
 * 判断层的测试。每一条都要能红——写完把被守的那一行逐条改坏跑过一遍。
 */

/** 现在开着的那一部，形状照 `contracts/context-list-golden.json:4`：**带后缀**。 */
const CURRENT = "巡夜录.navelstar";

/** 一次能切的输入。每条测试只改自己要问的那一个字段。 */
const ready: SwitchGateInput = {
  selected: "第二部",
  current: CURRENT,
  saveStatus: "idle",
  busy: false,
};

const because = (input: Partial<SwitchGateInput>): string => {
  const gate = canSwitchTo({ ...ready, ...input });
  if (gate.can) throw new Error("这一格本来该拦住的，它放行了");
  return gate.because;
};

describe("屏幕上的名字和磁盘上的名字", () => {
  it("目录名去掉后缀才是作者认得的那个名字", () => {
    expect(displayPackageName("巡夜录.navelstar")).toBe("巡夜录");
  });

  it("已经不带后缀的名字原样留着——列目录那条路由回哪一种都对", () => {
    expect(displayPackageName("巡夜录")).toBe("巡夜录");
  });

  it("只削末尾那一截，名字中间那一截照旧是名字的一部分", () => {
    expect(displayPackageName("巡夜录.navelstar.navelstar")).toBe("巡夜录.navelstar");
  });

  it("目录就叫 `.navelstar` 时不削成空的——名单里一行空白谁也认不出", () => {
    expect(displayPackageName(PACKAGE_SUFFIX)).toBe(PACKAGE_SUFFIX);
  });

  it("同一个名字的两种 Unicode 写法算同一个", () => {
    // 「é」：预组合 U+00E9 与 基字符 e + 组合记号 U+0301。macOS 上两种都会落到
    // 磁盘上，字节不等而指的是同一个目录。
    expect(displayPackageName("café")).toBe(displayPackageName("café"));
  });

  /**
   * **这一条是这个文件里最要紧的一条。**
   *
   * 「和当前那部相同 → 不能切」是唯一一道拦着作者对自己已经开着的那一部按下「切
   * 换」的闸。名单回不带后缀的名字、`work.packageName` 带后缀，两串字一比就不等，
   * 这道闸整条失效——而屏幕上什么异常都看不出来，只有真按下去才发作。
   */
  it("名单回不带后缀的名字，照样认得出那就是当前这一部", () => {
    expect(samePackage("巡夜录", CURRENT)).toBe(true);
    expect(samePackage(CURRENT, CURRENT)).toBe(true);
    expect(samePackage("巡夜录", "巡夜录")).toBe(true);
  });

  it("两部不同的作品不会被认成同一部", () => {
    expect(samePackage("第二部", CURRENT)).toBe(false);
    expect(samePackage("第二部.navelstar", CURRENT)).toBe(false);
  });
});

describe("那颗「切换」什么时候才能按", () => {
  it("选了另一部、队列静着、没在切——这时候才能按", () => {
    expect(canSwitchTo(ready)).toEqual({ can: true });
    expect(canSwitchTo({ ...ready, saveStatus: "saved" })).toEqual({ can: true });
  });

  it("一个都没选，按不动，而且要说清楚差什么", () => {
    expect(because({ selected: null })).toContain("先在上面点一部作品");
  });

  it("选中的就是当前这一部，按不动——话里要有那部作品的名字", () => {
    expect(because({ selected: "巡夜录" })).toContain("巡夜录");
    expect(because({ selected: "巡夜录" })).toContain("现在开着的这一部");
  });

  /** 作者裁的第 4 节甲：切包前把队列排空，排空期间挡住切换。 */
  it("还有改动正在保存时按不动", () => {
    expect(because({ saveStatus: "saving" })).toContain("等它保存好再切");
  });

  /**
   * 调度端加的第三条。守的是一次**没有任何提示的丢失**：切包那条路上
   * `resetConfirmed()` 会清掉 `keepFailed`、收起失败的痕迹，于是那笔没存住但此刻
   * 还在屏幕上的改动，切完之后三头都没有。
   */
  it("有改动没保存成功时按不动，而且不许说成「等一下就好」", () => {
    const said = because({ saveStatus: "error" });
    expect(said).toContain("有改动没保存成功");
    // `saving` 那句在这一档是空话——等下去它不会自己好。
    expect(said).not.toContain("等它保存好再切");
  });

  it("已经在切的时候，别的话一句都不说——那些话这一刻都还在被改着", () => {
    const said = because({ busy: true, selected: null, saveStatus: "error" });
    expect(said).toContain("正在切换");
  });

  it("切到自己身上这件事压在队列前面——别把作者支使去做一件白做的事", () => {
    const said = because({ selected: "巡夜录", saveStatus: "saving" });
    expect(said).toContain("现在开着的这一部");
    expect(said).not.toContain("等它保存好再切");
  });

  it("没选中任何一部时不去问队列——没有名字就没得比", () => {
    expect(because({ selected: null, saveStatus: "error" })).toContain("先在上面点一部作品");
  });

  it("四档保存状态里，只有 saving 和 error 拦得住", () => {
    const statuses: WriteStatus[] = ["idle", "saving", "saved", "error"];
    const blocked = statuses.filter(
      (saveStatus) => !canSwitchTo({ ...ready, saveStatus }).can,
    );
    expect(blocked).toEqual(["saving", "error"]);
  });
});

describe("切之前给作者看的那句话", () => {
  it("两部都点名，而且用的是名单上那个名字，不是《书名》", () => {
    const said = switchConfirmPrompt(CURRENT, "第二部");
    expect(said).toContain("「巡夜录」");
    expect(said).toContain("「第二部」");
  });

  it("从哪一部、到哪一部，顺序不许倒过来", () => {
    const said = switchConfirmPrompt(CURRENT, "第二部");
    expect(said.indexOf("「巡夜录」")).toBeLessThan(said.indexOf("「第二部」"));
    expect(said).toContain("从「巡夜录」切到「第二部」");
  });

  it("名字带不带后缀，摆到作者眼前的都是不带的那个", () => {
    expect(switchConfirmPrompt(CURRENT, "第二部.navelstar")).toContain("「第二部」");
    expect(switchConfirmPrompt(CURRENT, "第二部.navelstar")).not.toContain(PACKAGE_SUFFIX);
  });

  /**
   * 反着问的那一半。这句话和导入那句红字落在同一块面板上，隔着几行——不把「谁都不
   * 会被覆盖」说出来，作者会拿上面那句去理解这一句。
   */
  it("必须说明白切包不吃掉任何一部，而且不许把导入那句吓人的话搬过来", () => {
    const said = switchConfirmPrompt(CURRENT, "第二部");
    expect(said).toContain("两部作品都还在");
    expect(said).toContain("不会被覆盖");
    expect(said).not.toContain(IMPORT_OVERWRITE_WARNING);
    expect(said).not.toContain("这会覆盖你现在这部作品");
  });

  it("说清楚屏幕上会整个换掉，历史版本那一格也在其中", () => {
    const said = switchConfirmPrompt(CURRENT, "第二部");
    expect(said).toContain(HISTORY_TITLE);
    expect(said).toContain("整个换成那一部的");
  });
});

describe("新建作品的名字，这一侧看得出来的毛病", () => {
  it("一个正常的名字放行", () => {
    expect(packageNameProblem("第二部")).toBeNull();
    expect(packageNameProblem("巡夜录 II")).toBeNull();
  });

  it("空的、全是空白的，都要说「先起个名字」", () => {
    expect(packageNameProblem("")).toContain("起个名字");
    expect(packageNameProblem("   ")).toContain("起个名字");
    expect(packageNameProblem("\t\n ")).toContain("起个名字");
  });

  it("名字里有斜杠——两种斜杠都要挡，而且要说清这里填的不是路径", () => {
    expect(packageNameProblem("a/b")).toContain("不是一条路径");
    expect(packageNameProblem("a\\b")).toContain("不是一条路径");
  });

  it("绝对路径和 `..` 都被上面两条盖住，不需要各自一条", () => {
    expect(packageNameProblem("/etc/x")).not.toBeNull();
    expect(packageNameProblem("../../tmp/x")).not.toBeNull();
    expect(packageNameProblem("..")).not.toBeNull();
    expect(packageNameProblem(".")).not.toBeNull();
  });

  it("以点开头的名字挡下来，理由是作者以后看不见它", () => {
    expect(packageNameProblem(".巡夜录")).toContain("隐藏");
  });

  /**
   * 作者自己写了后缀那一条，话术是单子上钉死的：**后缀由程序加上，不用自己写**。
   *
   * 反着问的那一半在下面那条：不许静悄悄替他去掉。悄悄 trim 的话，他打的名字和磁
   * 盘上的名字从第一天起就不是同一个，而他永远不会知道。
   */
  it("自己写了 `.navelstar` 要说清楚后缀由程序加上", () => {
    const said = packageNameProblem("巡夜录.navelstar");
    expect(said).toContain(PACKAGE_SUFFIX);
    expect(said).toContain("后缀由程序加上");
  });

  it("`.NAVELSTAR` 是同一个笔误，一样挡", () => {
    expect(packageNameProblem("巡夜录.NAVELSTAR")).toContain("后缀由程序加上");
  });

  it("名字中间写了后缀也挡——挡的是「自己写了后缀」，不是「结尾是后缀」", () => {
    expect(packageNameProblem("巡夜录.navelstar备份")).toContain("后缀由程序加上");
  });

  it("前后的空格不挡，也不替他去掉", () => {
    // 「巡夜录 」是个建得出来的目录，不是错的。这一条钉住的是**不静悄悄改他的输
    // 入**：这个函数只回话，从不回一个「改好了的名字」。
    expect(packageNameProblem("巡夜录 ")).toBeNull();
    expect(packageNameProblem(" 巡夜录")).toBeNull();
  });

  it("重名、works root、磁盘满一律不在这一侧——这里挡不住就不假装挡住", () => {
    // 和当前这一部同名，这一侧照样放行：磁盘上有没有这个目录，前端不知道。
    // 后端说「已经有一部叫这个名字了」，那句话原样显示，不在这里编一句。
    expect(packageNameProblem("巡夜录")).toBeNull();
  });
});
