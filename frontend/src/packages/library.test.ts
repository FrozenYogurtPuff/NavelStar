import { describe, expect, it } from "vitest";
import type { WriteStatus } from "../api/writeQueue";
import type { WriteFailure } from "../api/writes";
import { HISTORY_TITLE } from "../history/versions";
import {
  blockedBefore,
  canSwitchTo,
  HOME_SETTINGS_LABEL,
  EXIT_BLOCKED,
  leaveGate,
  SWITCH_BLOCKED,
  CREATE_ACTION,
  createdNotice,
  createFailureMessage,
  currentPackageSentence,
  displayPackageName,
  PACKAGE_SUFFIX,
  packageNameProblem,
  ROSTER_EMPTY,
  rosterEmptySentence,
  rosterFailureMessage,
  samePackage,
  switchConfirmPrompt,
  switchedNotice,
  switchFailureMessage,
  type SwitchGateInput,
} from "./library";
import { GENERAL_SETTINGS_TITLE, WORKS_CATEGORY_LABEL } from "../settings/panel";

/** ~~`SETTINGS_TITLE`~~：「项目设置」那个名字 11-15 起屏幕上没有了（常量随书里那个框一起删了），这里只当「不许再出现」的那几个字用。 */
const OLD_SETTINGS_TITLE = "项目设置";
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

  /**
   * **这一条补的是上面那条守不住的那一半。**
   *
   * 把 `if (!name.endsWith(PACKAGE_SUFFIX)) return name;` 整行拿掉，这个文件在补
   * 这条之前**一条都不会红**：所有不带后缀的样本（`巡夜录`、`第二部`、`巡夜录 II`）
   * 都比 `.navelstar` 这十个字符短，`slice(0, -10)` 削出来是空串，正好被下一行那句
   * `stem === "" ? name : stem` 接住，看上去和没削一样。**空串兜底把洞盖住了。**
   *
   * 洞漏出来要名字比后缀长。削过头的后果不是显示难看：盘上真有一部叫
   * `我的.navelstar` 的时候，`samePackage` 会把它和这个名字比成同一部，于是那颗
   * 「切换」对着一部**并不是当前**的作品灰下去，屏幕上一句解释都没有。
   */
  it("名字比后缀还长又不带后缀时，一个字都不许削——比后缀短的名字被空串兜底盖住了", () => {
    expect(displayPackageName("我的第一部长篇小说作品集")).toBe("我的第一部长篇小说作品集");
    // 削过头之后这两个会比成同一部。带上它，让这条同时钉住那个后果。
    expect(samePackage("我的第一部长篇小说作品集", "我的.navelstar")).toBe(false);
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
  it("选了另一部、没在切——这时候就能按（保存状态不再拦它）", () => {
    expect(canSwitchTo(ready)).toEqual({ can: true });
  });

  it("一个都没选，按不动，而且要说清楚差什么", () => {
    expect(because({ selected: null })).toContain("先在上面点一部作品");
  });

  it("选中的就是当前这一部，按不动——话里要有那部作品的名字", () => {
    expect(because({ selected: "巡夜录" })).toContain("巡夜录");
    expect(because({ selected: "巡夜录" })).toContain("现在开着的这一部");
  });

  it("已经在切的时候，别的话一句都不说——那些话这一刻都还在被改着", () => {
    expect(because({ busy: true, selected: null })).toContain("正在切换");
  });

  it("live mode 正画着 diff：选了另一部也按不动，说为什么、怎么解；没选的时候也先说这一句（作者 10-14）", () => {
    const locked = "正在预览提议，先不能切换。退出 live mode，或者把待处理的提议处理完。";
    expect(because({ liveLocked: true })).toBe(locked);
    // 排在「先点一部」前面：锁着时点哪一部都切不了，别让作者点完一部才发现还是灰的。
    expect(because({ liveLocked: true, selected: null })).toBe(locked);
    expect(canSwitchTo({ ...ready, liveLocked: false })).toEqual({ can: true });
  });
});

/**
 * ~~作者裁的第 4 节甲：切包前把队列排空，排空期间挡住切换。~~
 *
   * ~~**这一条是作者裁的**（2026-09-08）：那一幕原样端给他看过——正在写稿、屏幕上提~~
   * ~~示「保存失败」，去点「切换作品」，按钮是灰的；另外两条「让我切，但切之前警告~~
   * ~~我」和「直接让我切，什么都别拦」他也看过，选的是保持不让切。~~
   *
   * ~~守的是一次**没有任何提示的丢失**：切包那条路上 `resetConfirmed()` 会清掉~~
   * ~~`keepFailed`、收起失败的痕迹，于是那笔没存住但此刻还在屏幕上的改动，切完之后~~
   * ~~三头都没有。~~

 *
 * **2026-09-12 作者推翻了「保持不让切」**：「切换作品也和退出一样：没存完就显示『正在保存…』，存完
 * 自动切过去；存失败就停下、留在这本书里。」所以保存状态从那颗按钮上拿掉了（上面那一族不再问它），
 * 按下之后等、停、走由 `leaveGate` 定——**退出和切换问的是这同一个函数**。
 */
describe("离开这一部之前：等、停、走（退出和切换共用 leaveGate）", () => {
  it("四档保存状态 × 能不能重发 × 这一次等过没有，一张表对完", () => {
    const statuses: WriteStatus[] = ["idle", "saving", "saved", "error"];
    const table = statuses.map((saveStatus) => [
      saveStatus,
      leaveGate({ saveStatus, retryable: true, waited: false }),
      leaveGate({ saveStatus, retryable: false, waited: false }),
      leaveGate({ saveStatus, retryable: false, waited: true }),
    ]);
    expect(table).toEqual([
      ["idle", "go", "go", "go"],
      // 没存完：等，不是拦。
      ["saving", "wait", "wait", "wait"],
      ["saved", "go", "go", "go"],
      // 存失败：还能重发的停；这一次途中失败的也停；按下之前就挂着、已经退回的那种放行。
      ["error", "stop", "go", "stop"],
    ]);
  });

  it("被拦下时那两句说的是没存上，不是「等一下就好」——等下去它不会自己好", () => {
    for (const said of [EXIT_BLOCKED, SWITCH_BLOCKED]) {
      expect(said).toContain("有改动未保存");
      expect(said).not.toContain("等它保存好");
    }
  });

  // EXP-BATCH4 B8：导入、整书还原、两种导出拦下时的话和切换书是同一句（同一个 `blockedBefore`，不另写一份），只换动作和后果；切换那一句一字没变。
  it("导入 / 还原 / 导出被拦下时，话和切换书是同一句、只换动作和后果；切换那一句一字没变", () => {
    expect(SWITCH_BLOCKED).toBe("无法切换：有改动未保存。请先保存再切换，否则未保存的改动不会保留。");
    expect(blockedBefore("切换")).toBe(SWITCH_BLOCKED);
    expect(blockedBefore("导入")).toBe("无法导入：有改动未保存。请先保存再导入，否则未保存的改动会被覆盖，版本「导入前」中也不会有这些改动。");
    expect(blockedBefore("还原")).toBe("无法还原：有改动未保存。请先保存再还原，否则未保存的改动会被覆盖，版本「还原前」中也不会有这些改动。");
    expect(blockedBefore("导出")).toBe("无法导出：有改动未保存。请先保存再导出，否则导出的文件中不会有这些改动。");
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

describe("横幅和面板上的那几句话", () => {
  it("现在开着的是哪一部，说的是不带后缀的那个名字", () => {
    const said = currentPackageSentence(CURRENT);
    expect(said).toContain("「巡夜录」");
    expect(said).not.toContain(PACKAGE_SUFFIX);
  });

  it("切完那句横幅点名切到了哪一部，也不带后缀", () => {
    const said = switchedNotice("第二部.navelstar");
    expect(said).toContain("「第二部」");
    expect(said).not.toContain(PACKAGE_SUFFIX);
  });

  /**
   * 「新建之后直接切过去」这条是调度端定的，不在作者的裁决里。屏幕上唯一交代这件事
   * 的地方就这两处：按钮上那三个字，和建完这句横幅。少了任何一处，作者按下「新建」
   * 之后整页换掉，而没有一句话告诉过他会这样。
   */
  it("建完那句横幅要说清楚现在开着的已经是新那一部了", () => {
    const said = createdNotice("第二部.navelstar");
    expect(said).toContain("「第二部」");
    expect(said).toContain("现在开着的就是它");
    expect(said).not.toContain(PACKAGE_SUFFIX);
  });

  it("新建那颗按钮上必须写着它会打开新那一部", () => {
    expect(CREATE_ACTION).toContain("打开");
  });
});

describe("三条路由失败时怎么说", () => {
  /**
   * 后端在这三条路由上的 400 和 422，`detail` 是**英文内部话**（调度端给的契约原
   * 文：「400 和 422 的 `detail` 都是英文内部话，别直接显示给作者」）。这一格里最
   * 要紧的一条判据就是它一个字都不许上屏。
   */
  const ENGLISH = "package name must not contain path separators";

  const failed = (kind: string, detail: string) => ({
    ok: false as const,
    failure: { kind, detail } satisfies WriteFailure,
  });

  it("成功的时候三条都不说话——名单摆在屏幕上，横幅另有人说", () => {
    expect(rosterFailureMessage({ ok: true, value: { packages: [], current: null, details: [] } })).toBeNull();
    expect(createFailureMessage({ ok: true, value: { name: "第二部.navelstar" } })).toBeNull();
    expect(
      switchFailureMessage({ ok: true, value: { name: "第二部.navelstar", generation: 3 } }),
    ).toBeNull();
  });

  it("三句话各自说清是哪一步没成，不许三条路共用一句「失败了」", () => {
    expect(rosterFailureMessage(failed("unreachable", ""))).toContain("读取作品列表失败");
    expect(createFailureMessage(failed("unreachable", ""))).toContain("新建失败");
    expect(switchFailureMessage(failed("unreachable", ""))).toContain("切换失败");
  });

  it("400 的英文内部话一个字都不许上屏，新建和切换都是", () => {
    const created = createFailureMessage(failed("http_400", ENGLISH));
    const switched = switchFailureMessage(failed("http_400", ENGLISH));
    expect(created).not.toContain(ENGLISH);
    expect(switched).not.toContain(ENGLISH);
    expect(created).toContain("服务未接受这个名称");
    expect(switched).toContain("服务未接受这个名称");
  });

  it("重名那一条说人话，也不搬后端那句英文", () => {
    const said = createFailureMessage(failed("invalid_package", ENGLISH));
    expect(said).toContain("已经有一部作品了");
    expect(said).not.toContain(ENGLISH);
  });

  it("作品文件夹找不到了（409 works_root_missing）：后端那句是人话，原样带上", () => {
    // CONTROL 10-11：指定出来的作品文件夹不在，后端拒绝新建、不建文件夹；那句话说了路径和先改哪儿。选书页那时新建已经
    // 灰着，这一句是兜底（比如书里的「作品包」对话框，或者文件夹刚被挪走）。
    const detail = "作品文件夹 /Volumes/旧U盘/NavelStar/data 找不到了。先在「设置」里的「作品文件夹」换一个已有的文件夹，或者改回用 data，再新建。";
    expect(createFailureMessage(failed("works_root_missing", detail))).toBe(`新建失败：${detail}`);
  });

  it("盘上没有这一部时给的是下一步，不是让他对着灰按钮反复按", () => {
    const said = switchFailureMessage(failed("package_not_found", ENGLISH));
    expect(said).toContain("名单可能是旧的");
    expect(said).toContain("再打开一次");
    expect(said).not.toContain(ENGLISH);
  });

  /**
   * 切换失败特有的那半句。作者刚按下「切换」，屏幕没换——他分不清是**没切成**还是
   * **切成了但新那一部长得像**。这半句每一支都得在。
   */
  it("切换失败，无论哪一支都要说清楚现在开着的还是刚才那一部", () => {
    const kinds = [
      "package_not_found",
      "http_400",
      "http_500",
      "unreachable",
      "invalid_response",
      "某个没人见过的 slug",
    ];
    for (const kind of kinds) {
      expect(switchFailureMessage(failed(kind, "随便什么"))).toContain("仍停留在当前作品");
    }
  });

  it("连不上本机服务，三条路说的是同一件事", () => {
    expect(rosterFailureMessage(failed("unreachable", ""))).toContain("无法连接本机服务");
    expect(createFailureMessage(failed("unreachable", ""))).toContain("无法连接本机服务");
    expect(switchFailureMessage(failed("unreachable", ""))).toContain("无法连接本机服务");
  });

  it("200 但形状不对时，把 `checked()` 拼的那句中文原样带上", () => {
    const said = rosterFailureMessage(failed("invalid_response", "作品名单的响应形状不对。"));
    expect(said).toContain("作品名单的响应形状不对。");
  });

  /**
   * 名单这条路由**不收名字**，所以另外两条路上的两句具体话在这里都是假的：说「后端
   * 没有收下这个名字」——哪个名字？说「名单可能是旧的」——名单正是这一次没读回来的
   * 东西。这一条钉住 `rosterFailureMessage` 不去复用那两支。
   */
  it("名单读不回来时不搬另外两条路的话——这条路由不收名字", () => {
    expect(rosterFailureMessage(failed("http_400", ENGLISH))).not.toContain(
      "服务未接受这个名称",
    );
    expect(rosterFailureMessage(failed("package_not_found", ENGLISH))).not.toContain(
      "名单可能是旧的",
    );
  });
});

describe("名单是空的那一句", () => {
  /**
   * **判据 F8。** 空名单必须带出**下一步**。
   *
   * 作者在自己机器上撞见的就是这一句，然后就没有了：他不知道程序去哪儿找过，也不知
   * 道那件事在哪儿能改。这一条钉住那两个词，改回从前那句光秃秃的「这里一部作品都没
   * 有列出来。」就红。
   */
  /**
   * ~~「空名单那句要把作者送到『项目设置 › 作品文件夹』去」~~：2026-09-12 起这句话有两个场合、两个入口
   * 名——主页上那颗改叫「设置」（作者：「这个不应该是项目设置，应该是通用的吧？修改为设置即可」），
   * 书里面作品菜单那一项仍叫「项目设置」。句子只有一份（`rosterEmptySentence`），入口名是参数；两种
   * 场合各断一次。
   */
  /*
    ~~书里面送到「项目设置 › 作品文件夹」去~~——作者 11-15「设置也做成全局页面吧」：书里的入口是图标栏左下「设置」那一页，作品菜单里的「项目设置」
    没了。句子还指着「项目设置」就是指向一个不存在的名字（下面那一条的反面）。
  */
  it("空名单那句在书里面把作者送到「设置 › 作品文件夹」去（图标栏那一页），不提「项目设置」", () => {
    expect(ROSTER_EMPTY).toBe(rosterEmptySentence(GENERAL_SETTINGS_TITLE));
    expect(ROSTER_EMPTY).toContain(`「${GENERAL_SETTINGS_TITLE}」`);
    expect(ROSTER_EMPTY).toContain(`「${WORKS_CATEGORY_LABEL}」`);
    expect(ROSTER_EMPTY).not.toContain(OLD_SETTINGS_TITLE);
    // 屏幕上的字，不是常量名：这两个词必须是作者真能看见的那两个（图标栏那颗「设置」、设置页列表里那一类「作品文件夹」）。
    expect(GENERAL_SETTINGS_TITLE).toBe("设置");
    expect(WORKS_CATEGORY_LABEL).toBe("作品文件夹");
  });

  it("同一句在主页上把作者送到「设置 › 作品文件夹」去，主页上不出现「项目设置」", () => {
    const onHome = rosterEmptySentence(HOME_SETTINGS_LABEL);
    expect(onHome).toContain(`「${HOME_SETTINGS_LABEL}」`);
    expect(onHome).toContain(`「${WORKS_CATEGORY_LABEL}」`);
    expect(onHome).not.toContain(OLD_SETTINGS_TITLE);
    expect(HOME_SETTINGS_LABEL).toBe("设置");
  });

  /**
   * **这一屏仍然不出现绝对路径。**
   *
   * 真正生效的那条路径只有后端算得出来（`~` 展开、环境变量谁赢），在这儿印一条猜出
   * 来的比不印更坏——作者会照着一条错路径去找他的书。它就在那一格里等着。
   */
  it("这一句里不出现任何绝对路径", () => {
    expect(ROSTER_EMPTY).not.toContain("/");
    expect(ROSTER_EMPTY).not.toContain("~");
  });
});
