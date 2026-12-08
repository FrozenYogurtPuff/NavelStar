import type { WriteStatus } from "../api/writeQueue";
import type {
  Fetched,
  PackageList,
  PackageName,
  PackageSelection,
  SamplePackage,
  WriteFailure,
} from "../api/writes";
import type { WorksRoot } from "../api/settings";
import { HISTORY_TITLE } from "../history/versions";
import { failedLine, failureReason } from "../failureReason";
import { liveLockedStep } from "../liveMode";
import { GENERAL_SETTINGS_TITLE, WORKS_CATEGORY_LABEL } from "../settings/panel";

/**
 * 「当前作品」这一格背后的全部判断，一条 React 都不含。
 *
 * 分法和同目录的 `transfer.ts` 一样，理由也一样（写死在 `PackagePanel.tsx` 抬头
 * 那段）：那颗「切换」什么时候才能按、切之前给作者看哪句话、新建的名字哪几种当场
 * 就不该收——都是有对错的判断，埋进组件里就只能靠点一遍界面去验，而那种测试问的是
 * 渲染、答的也是渲染。
 *
 * **不并进 `transfer.ts`。** 那个文件抬头把自己的范围写死成「导出 / 导入作品包」，
 * 而这一格既不导出也不导入：它换的是**现在开着的是哪一部**，两部作品都还在。
 *
 * ## 这一格必须为真的两件事
 *
 *  - **切包不覆盖任何东西。** 换掉的只是「默认打开哪一个包」，旧的那部一个字节都
 *    没动。这句话得和导入那一格的「会覆盖」当面分开——两段摆在同一块面板上，作者
 *    读到切换这一段时，刚被上面那句红字吓过一次。
 *  - **这一侧挡住的每一条，都是这一侧真的知道的。** 重名、works root 建不出来、
 *    磁盘满，这里一概不知道，也就一概不装作知道：等后端说话，把它的话原样显示。
 */

// ---------------------------------------------------------------------------
// 措辞
// ---------------------------------------------------------------------------

/** 面板上这一段的抬头。**只有这一份。** */
export const LIBRARY_TITLE = "当前作品";

export const SWITCH_ACTION = "切换";

/**
 * 新建那颗按钮上的字。
 *
 * **「并打开」这三个字不许省。** 新建之后直接切过去（这一条是调度端定的，不在作者
 * 的裁决里），于是按下它屏幕会整个换一次。按钮上只写「新建」，作者按的是「多一部
 * 作品」，得到的是「眼前这一部没了」——他会以为自己弄丢了什么。
 */
export const CREATE_ACTION = "新建并打开";

/** 名单那一组说给读屏听的名字。 */
export const ROSTER_LABEL = "这台机器上的作品";
/** 新建输入框说给读屏听的名字。 */
export const CREATE_LABEL = "新作品的名字";

export const SWITCH_EXPLANATION =
  "换成另一部来写。两部作品都留在原处，谁都不会被覆盖。";

/**
 * 新建那一段的说明。
 *
 * 「放在哪儿由程序决定」和 `packageNameProblem` 里那句是同一件事说两遍——**故意
 * 的**：那一句只有作者真打了斜杠才看得到，而这一句在他动手之前就在。**新建这一屏
 * 仍然不出现任何绝对路径**，理由照旧：这一屏问的是「叫什么」，一条路径摆在这儿只会
 * 让他以为还得先决定放哪儿。
 *
 * ~~屏幕上任何地方都不出现绝对路径。~~ 这半句**被作者 2026-09-08 的裁决推翻了**：
 * 他的书在 `navelstar-demo` 里，而这一波只去另一个文件夹找，于是名单空了、连切回他
 * 正开着的那一部都是 404——而屏幕上一个字都没说程序去哪儿找过。他选的是「设置里我自
 * 己填个文件夹」。所以路径现在**有一个地方出现**：`项目设置 › 作品文件夹`，那一格
 * 里有输入框，也有一行「现在去这儿找」。留着这一句是因为它当初的理由（别在起名的时
 * 候谈路径）到今天还成立，被推翻的只是「任何地方」这三个字。
 */
export const CREATE_EXPLANATION =
  "建一部空的新作品，建好直接打开它。只填名字，放在哪儿由程序决定。";

/**
 * 名单读回来是空的。理论上至少有现在开着的这一部，所以这句话本身就是个信号。
 *
 * **信号之后要有下一步。** 作者在自己机器上撞见的就是这一句，然后就没有了：他不知
 * 道程序去哪儿找过，也不知道那件事在哪儿能改。所以这句话必须把他送到那一格去——
 * 「项目设置」和「作品文件夹」两个词都从那一侧 import，不在这儿再抄一份，否则改一次
 * 名字就会留下一句指向不存在分类的指路话。
 *
 * **这一句里仍然不出现绝对路径**：真正生效的那条路径只有后端算得出来（`~` 展开、环
 * 境变量谁赢），在这儿印一条猜出来的，比不印更坏。它就在那一格里等着。
 */
export function rosterEmptySentence(settingsEntry: string): string {
  return `这里一部作品都没有列出来。请前往「${settingsEntry}」里的「${WORKS_CATEGORY_LABEL}」，查看程序在哪里查找作品。`;
}

/**
 * 书里面（「作品包」对话框）那一句：那里的入口是图标栏左下的「设置」那一页（作者 11-15「设置也做成全局页面吧」）。~~作品菜单里的「项目设置」~~——
 * 那一项没了，这句再说「去『项目设置』里……」就指向一个屏幕上不存在的名字。
 *
 * **入口的名字是参数，句子只有上面那一份**（2026-09-12）：主页上那颗改叫「设置」之后（见
 * `HOME_SETTINGS_LABEL`），同一句话在主页上得说「去『设置』里……」；11-15 起书里面也叫「设置」，两处同一句。调度端 136：「别复制成两句几乎
 * 一样的字」——复制出来的第二句，下一次改措辞只会改到一句。
 */
export const ROSTER_EMPTY = rosterEmptySentence(GENERAL_SETTINGS_TITLE);

/**
 * 主页（书架）上那颗设置的字，也是它的可访问名。
 *
 * 作者 2026-09-12 对着主页上那颗「⚙ 项目设置」：「这个不应该是项目设置，应该是通用的吧？修改为设置即
 * 可」——主页上没有打开着的项目，叫「项目设置」不对。~~只改主页这一颗：作品里「作品菜单」那一项仍叫「项目设置」，设置框自己的抬头也还是
 * `SETTINGS_TITLE`~~——作者 11-15 起书里的设置是图标栏「设置」那一页，「项目设置」那个名字（`SETTINGS_TITLE`）和书里那个框一起删了；
 * 书架上这颗开的框抬头也是「设置」。
 */
export const HOME_SETTINGS_LABEL = GENERAL_SETTINGS_TITLE;


/** 现在开着的是哪一部。 */
export function currentPackageSentence(current: string): string {
  return `现在开着的是「${displayPackageName(current)}」。`;
}

/**
 * 切完之后横幅上那句话。
 *
 * 走的是 `afterWorkReplaced`，和还原、导入、导入 txt 同一条路——那条路上
 * `undoInHistory` 给 `false`：**切包不是一次可以撤销的改动**，它什么都没改，撤销
 * 无从谈起，而摆一句「可以在历史版本里撤回去」会让作者去找一条不存在的路。
 */
export function switchedNotice(to: string): string {
  return `已经切到「${displayPackageName(to)}」。`;
}

/** 新建并切过去之后横幅上那句话。 */
export function createdNotice(name: string): string {
  return `已经建好「${displayPackageName(name)}」，现在开着的就是它。`;
}

/**
 * 新建之后等写入落定的途中这本书被整个换过一次（还原、导入之后重读，fe-stale ③）：没切过去时那一句。
 *
 * **拦下，不照切**：那一下还原 / 导入是作者刚做的事，这时自动切走，就把它的结果藏到了另一部后面；新建的那一部已经建好、在名单里，
 * 点一下就过去。~~一句话都没有~~（拦下的那句从前只在保存状态是 `error` 时才画，而换世界那一下把状态清成了 `idle`）。
 */
export function switchReplacedNotice(name: string): string {
  return `没有切过去：新建的这会儿，这本书被整个换过一次（还原或导入）。「${displayPackageName(name)}」已经建好，在上面的名单里，看一眼这本书再切过去。`;
}

// ---------------------------------------------------------------------------
// 失败怎么说
// ---------------------------------------------------------------------------

/**
 * 两条路由共用的那几支。
 *
 * **400 那一支必须把 `detail` 咽下去。** 后端在这三条路由上的 400 和 422 的
 * `detail` 是英文内部话（调度端给的契约原文：「400 和 422 的 `detail` 都是英文内部
 * 话，别直接显示给作者」），而 `failureOf` 给没有 `error` 槽的 400 取的名字是
 * `http_400`——正好落进 `transfer.ts` 那个 `reasonOf` 的兜底里，会把那句英文原样拼
 * 到屏幕上。所以这一格不复用那个函数，自己认这一支。
 *
 * 咽下去之后剩下的话确实薄：「后端没有收下这个名字」——它没说是哪儿不对。这是老实
 * 的：这一侧真的不知道。`packageNameProblem` 已经把这一侧知道的四条挡在前面了，走到
 * 这里的是它没料到的那一种，而唯一能说清楚的那句话是英文。
 */
function sharedReason(failure: WriteFailure): string {
  // 400 / 422 那一支照旧咽下 detail（英文内部话）。别的走共用那一份（`failureReason.ts`，单 copy-pass A 段补 2）：连不上同各处一句，
  // `invalid_response`（`checked()` 拼的中文）原样，~~「服务返回了 {码}：{detail}」「服务返回了错误：{detail}」~~ 换成中文原样 / 英文说通用一句。
  if (/^http_4\d\d$/.test(failure.kind)) return "服务未接受这个名称。";
  return failureReason(failure);
}

/**
 * 新建失败的「为什么」。
 *
 * `invalid_package` 在这条路由上只有一个意思：**同名的已经有一部了**（契约原文：
 * 「已经有一部同名 → 422 `{"error":"invalid_package", ...}`」）。这里把一个 slug
 * 翻成一句具体的话，代价写明白：**后端哪天在这条路由上拿同一个 slug 说别的事，这句
 * 话就开始骗人**，而这一侧看不出来——它唯一能分辨的那个 `detail` 是英文，不许上屏。
 * 换掉这句话的条件因此不是「文案不好」，是后端这条路由的 422 多了第二种含义。
 */
function createReason(failure: WriteFailure): string {
  if (failure.kind === "invalid_package") {
    return "这个名字已经有一部作品了，换一个。";
  }
  // 指定出来的作品文件夹不在（CONTROL 10-11）：后端那句已经是人话（路径、先改哪儿），原样用。
  if (failure.kind === "works_root_missing") return failure.detail;
  return sharedReason(failure);
}

/**
 * 切换失败的「为什么」。
 *
 * `package_not_found` 是名单过期：名单是打开面板那一刻读的，作者在别处删掉或改名了
 * 其中一部，屏幕上那一行还在。所以这句话得给他下一步——重新读一次名单，而不是让他
 * 对着一个点不动的名字反复按。
 */
function switchReason(failure: WriteFailure): string {
  if (failure.kind === "package_not_found") {
    return "盘上没有这一部作品了。名单可能是旧的——关掉这块面板再打开一次。";
  }
  return sharedReason(failure);
}

/**
 * 名单读不回来时说什么。**没有成功那一句**：名单读回来了就摆在屏幕上，它自己就是
 * 那句话；再补一句「已经读到 3 部」是拿一个数字复述作者眼前正数得出来的东西。
 */
export function rosterFailureMessage(result: Fetched<PackageList>): string | null {
  if (result.ok) return null;
  // 这条路由不收名字，所以 `sharedReason` 里那句「服务未接受这个名称」在这里说不通：直接走共用那一份（单 copy-pass A 段补 2）。
  return failedLine("读取作品列表失败：", failureReason(result.failure));
}

/**
 * 新建失败时说什么。**成功不由这里说**——成功之后紧接着就切过去了，那句话由
 * `createdNotice` 在换完世界的横幅上说，这里再说一句就成了两句先后矛盾的话（这一句
 * 会先出现在还没换掉的旧界面上）。
 */
export function createFailureMessage(result: Fetched<PackageName>): string | null {
  if (result.ok) return null;
  return failedLine("新建失败：", createReason(result.failure));
}

/** 「打开示例书」没成（造书那一步）：原因同新建那几种（作品文件夹找不到了是后端那句原话）。打开那一步没成走 `openFailureMessage`。 */
export function sampleFailureMessage(result: Fetched<SamplePackage>): string | null {
  if (result.ok) return null;
  return failedLine("打开示例书失败：", createReason(result.failure));
}

/** 切换失败时说什么。理由同上：成功那句在横幅上。 */
export function switchFailureMessage(
  result: Fetched<PackageSelection>,
): string | null {
  if (result.ok) return null;
  return `${failedLine("切换失败：", switchReason(result.failure))}仍停留在当前作品。`;
}

// ---------------------------------------------------------------------------
// 名字：屏幕上的那个，和磁盘上的那个
// ---------------------------------------------------------------------------

/**
 * 包目录名后面那一截。
 *
 * 和 `backend/storage.py:19` 的 `PACKAGE_SUFFIX` 是同一个常量的两份。这一行保证
 * 不了那一端不改名，它只保证这一端不会几处各写各的。
 */
export const PACKAGE_SUFFIX = ".navelstar";

/**
 * 屏幕上称呼一部作品用的名字：磁盘上那个目录名去掉后缀。
 *
 * **为什么非有这一层不可。** 这一格里的「名字」有两个来源，而它们的形状对不上：
 *
 *  - `work.packageName` **带后缀**。它是后端从路径派生的目录名
 *    （`backend/storage.py:723` 的 `_package_root(...).name`），
 *    `contracts/context-list-golden.json:4` 把它 golden 成了 `巡夜录.navelstar`。
 *  - 作者在新建框里打的名字**不带后缀**，而且照 `packageNameProblem`，他要是自己
 *    写了后缀还得被挡回去。
 *
 * 列目录那条路由回的是哪一种，`design.md` 8.3 说不死：「只回名字里以 `.navelstar`
 * 结尾的目录」「只回名字，不回绝对路径」——`巡夜录` 和 `巡夜录.navelstar` 两种读法
 * 都通得过那两句。所以这一侧不去赌：**两头都先过这个函数**，后端回哪一种都对。
 *
 * 赌错的代价不是显示难看。是 `canSwitchTo` 里「和当前那部相同 → 不能切」整条失
 * 效：作者会对着自己已经开着的那一部按下「切换」，然后被整页换一次。
 *
 * 目录名就叫 `.navelstar`（去完后缀什么都不剩）时原样交回去——空字符串摆在名单
 * 里，作者看见的是一行空白，认不出那是什么。
 *
 * NFC 归一是给 macOS 付的账：同一个名字可能一边是预组合字符、一边是基字符加组合
 * 记号，两串字节不相等而指的是同一个目录。不归一的话，上一段那条闸照样会漏。
 */
export function displayPackageName(raw: string): string {
  const name = raw.normalize("NFC");
  if (!name.endsWith(PACKAGE_SUFFIX)) return name;
  const stem = name.slice(0, -PACKAGE_SUFFIX.length);
  return stem === "" ? name : stem;
}

/** 这两个名字指的是不是同一部作品。带不带后缀都行，见 `displayPackageName`。 */
export function samePackage(a: string, b: string): boolean {
  return displayPackageName(a) === displayPackageName(b);
}

// ---------------------------------------------------------------------------
// 能不能切
// ---------------------------------------------------------------------------

/** 能切就只有一个 `true`；不能切必须带一句给作者看的话——灰着的按钮不许没有理由。 */
export type SwitchGate = { can: true } | { can: false; because: string };

export type SwitchGateInput = {
  /** 名单里选中的那个名字。一个都没选是 `null`。 */
  selected: string | null;
  /** 现在开着的那一部：`work.packageName`，带后缀。 */
  current: string;
  // ~~`saveStatus`：那条全应用唯一的写入链现在什么状态（`session.saveStatus`）。~~ 2026-09-12 起
  // 这颗按钮不看保存状态，见下面 `canSwitchTo` 头上的新裁决。
  /** 已经有一次切换在飞。 */
  busy: boolean;
  /** 锁着是因为在看历史修改（已处理的卡 ↗，`Session.liveRecalled`）：那一句照那一种说（`liveLockedStep`）。不给 = 预览提议。 */
  recalled?: boolean;
  /**
   * live mode 正画着 diff（`session.liveLocked`）。切过去换掉的是屏幕上整部作品，live 手上那一条指向何处说不准（L8 那条理由）。
   * 不给当 `false`。
   */
  liveLocked?: boolean;
};

/**
 * 那颗「切换」现在能不能按。
 *
 * **顺序是判断的一部分，不是排版。** ~~五条~~三条从「别的话这时候都不成立」往「最需要解
 * 释」排，作者看到的永远是当下最贴的那一句：
 *
 *  1. `busy` —— 已经在切了。这一刻队列状态、当前是哪一部，都正在被这次切换改着，
 *     底下四条说的话没有一句站得住。
 *  2. 一个都没选 —— 后面每一条都要拿选中的那个名字去比，没有名字就无从比起。
 *  3. 和当前那部是同一部 —— ~~**压在队列前面**：切到自己身上这件事本身就不成立，跟
 *     队列排没排空毫无关系。先说队列，是把作者支使去做一件白做的事。~~（队列那两条已经不在
 *     这里了，「压在前面」随之作废；它就是最后一条。）
 *  ~~4. `saving` —— 还有改动在飞。作者裁的第 4 节甲：切包前把队列排空，排空期间挡住~~
 *     ~~切换。~~
 *  ~~5. `error` —— 见下。~~
 *
 * ~~**第 5 条是作者裁的**（2026-09-08）。端到他面前的是这一幕：正在写稿，屏幕上提示~~
 * ~~「保存失败」——有一笔改动没存进去；这时候去点「切换作品」，那颗按钮是灰的，这样对~~
 * ~~吗？同时摆着的另外两条是「让我切，但切之前警告我」和「直接让我切，什么都别拦」。~~
 * ~~他选的是**保持不让切**：按钮灰着，旁边写明为什么。~~
 *
 * ~~那两条为什么落选，作者没说。把它们记在这儿，是免得以后有人把这一格读成「没人想过~~
 * ~~还能怎么办」：「切之前警告我」只是把这件事降成一次点头，点完头那笔改动照样走下面~~
 * ~~那条路，三头都没有；「什么都别拦」连那一次点头都不留。**别拿「作者没解释」当成可~~
 * ~~以改回去的理由**——要改，得把那一幕再端给他一次。~~
 *
 * ~~**这条裁决的理由**（它原本是调度端的自辩，作者裁下来之后成了裁决自己的理由）：切~~
 * ~~包走 `afterWorkReplaced` → `session.reloadWork()`，那条路上会 `resetConfirmed()`，~~
 * ~~而 `resetConfirmed` 自己的注释写明它要清 `keepFailed`、收起失败的痕迹。于是屏幕~~
 * ~~上那笔**没存住、但此刻还看得见**的改动，切完之后旧包里没有、新包里没有、屏幕上~~
 * ~~也没有——三头都没有，而且没有一句话告诉作者。~~
 *
 * ~~它也不能跟 `saving` 合成一句：`saving` 是「等一下」，`error` 是「等下去也不会~~
 * ~~好」。对着 `error` 说「等它保存好再切」，作者会一直等。~~
 *
 * **2026-09-12 作者推翻了上面那条「保持不让切」。** 调度端问：「『退出作品』和『切换作品』碰到还
 * 没保存完时，现在一个等、一个拦。要不要统一？」作者选「都改成『等存完再走』」，原话：
 *
 * > 「切换作品也和退出一样：没存完就显示『正在保存…』，存完自动切过去；存失败就停下、留在这本书里。」
 *
 * 所以看保存状态的那两道（原第 4、5 条）**从这颗按钮上拿掉了**，按钮不再因为保存状态灰着。按下、
 * 确认之后，`PackagePanel` 先 `flushAllWrites()`，再和「退出作品」问**同一个** `leaveGate`：`wait`
 * 盖一层「正在保存…」，`stop` 停下、留在这本书里、说为什么（带「重试保存」），`go` 才发切换请求。
 *
 * 被推翻的是「拦」这个做法，不是那条理由：划掉的「这条裁决的理由」——没存住、但此刻还看得见的改动，
 * 切过去就旧包里没有、新包里没有、屏幕上也没有——原样成了 `leaveGate` 里 `stop` 的理由。
 */
export function canSwitchTo({
  selected,
  current,
  busy,
  liveLocked = false,
  recalled = false,
}: SwitchGateInput): SwitchGate {
  if (busy) return { can: false, because: "正在切换，等这一次切完。" };
  // 排在「先点一部」前面：锁着的时候点哪一部都切不了，先说这一句，作者不用点完一部才发现还是灰的。
  if (liveLocked) return { can: false, because: liveLockedStep("切换", recalled) };
  if (selected === null) return { can: false, because: "先在上面点一部作品。" };
  if (samePackage(selected, current)) {
    return {
      can: false,
      because: `「${displayPackageName(current)}」就是现在开着的这一部。`,
    };
  }
  // ~~`saving` →「还有改动正在保存，等它保存好再切。」~~
  // ~~`error` →「有改动没保存成功。先把它保存好再切——……」~~
  // 2026-09-12 起这两句不在按钮旁边说了：没存完是**等**（`SWITCH_SAVING`），存失败是按下之后**停下
  // 说**（`SWITCH_BLOCKED`），判断在 `leaveGate`。
  return { can: true };
}

/**
 * 切之前给作者看的那句话。
 *
 * **两部都点名**，理由和 `importConfirmPrompt` 一样：作者要确认的不是「我要切
 * 换」——那是他刚按的那颗按钮上写的字；他要确认的是**从这一部，切到那一部**。
 *
 * **「不覆盖」这半句不能省。** 这句话和 `IMPORT_OVERWRITE_WARNING`（「这会覆盖你
 * 现在这部作品」）落在同一块面板上，隔着几行。少了这半句，作者会拿上面那句去理解
 * 这一句，以为切一次就要吃掉一部。
 *
 * 两头都用**包的名字**，不用作品标题。名单上摆的是包名，作者点的是包名——中途换成
 * 《书名》，他没法把确认框里那个名字和自己刚点的那一行对上。
 */
export function switchConfirmPrompt(from: string, to: string): string {
  return `要从「${displayPackageName(from)}」切到「${displayPackageName(to)}」吗？屏幕上这些——正文、卡片、时间轴，连同${HISTORY_TITLE}——会整个换成那一部的。两部作品都还在，谁都不会被覆盖。`;
}

// ---------------------------------------------------------------------------
// 新建的名字
// ---------------------------------------------------------------------------

/**
 * 新建作品的名字，这一侧当场就看得出来的毛病。没毛病返回 `null`。
 *
 * **`null` 不等于「后端会收」。** 重名、works root 建不出来、磁盘满，这一侧一概不
 * 知道；那几种一律等后端说话，把它的话原样显示。这个函数只干一件事：把**不用问后
 * 端就知道不行**的几种，在作者按下「新建」之前说清楚。
 *
 * 挡的四条和 `design.md` 8.2 那条守卫是同一件事的两侧（那一侧是硬的，这一侧是早
 * 的）：`..` 和纯点号被「以 `.` 开头」盖住，绝对路径被「有斜杠」盖住。
 *
 * **前后的空格不挡，也不替他去掉。** 「巡夜录 」是个建得出来的目录，不是错的；悄
 * 悄替他 trim 掉，等于他打的名字和磁盘上的名字从第一天起就不是同一个。要挡它，得
 * 先有人说它是错的。
 */
export function packageNameProblem(name: string): string | null {
  if (name.trim() === "") return "先给这部作品起个名字。";
  if (name.includes("/") || name.includes("\\")) {
    return "名字里不能有斜杠。这里填的是一个名字，不是一条路径——放在哪儿由程序决定。";
  }
  if (name.startsWith(".")) {
    return "名字不能用「.」开头。以点开头的文件夹是隐藏的，建出来你就看不见它了。";
  }
  // 大小写一并认：`.NAVELSTAR` 是同一个笔误，而后端那边 `path.suffix` 的比较是
  // 分大小写的，放它过去只会换来一句更难懂的拒绝。
  if (name.toLowerCase().includes(PACKAGE_SUFFIX)) {
    return `名字里不用写「${PACKAGE_SUFFIX}」，后缀由程序加上。`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 作品选择主页 · 退出作品（作者 2026-09-12）
// ---------------------------------------------------------------------------

/**
 * 作品选择主页的抬头。
 *
 * 作者 2026-09-12：「启动时默认加载上次选择，但也可以选择退出回到主页的作品选择界面。」落到
 * 这一页的只有两条路：后端一部都没开着（`GET /work` 回 409 `no_package_selected`），或者作者
 * 从作品菜单里「退出作品」。
 */
export const HOME_TITLE = "选择作品";

/**
 * 主页那一句说明。**点一本就打开**，不再多一颗「打开」按钮：这一页除了挑书没有别的事，
 * 对话框里那套「先选中、再按『切换』、再确认」是因为那一下要把开着的那一部整个换掉，
 * 而主页上没有开着的东西可换。
 *
 * ~~「点一部就打开它。」~~ 2026-09-12 主页换成了书架（作者：「上面的作品就是书」），说法跟着换成「一本」。
 *
 * ~~`export const HOME_EXPLANATION = "点一本就打开它。";`~~ 同一天作者对着标题下面那一行说：「删除」——
 * 书架本身已经说明了点书就打开。那一行连同这个常量一起删了；上面这段留着，是那一行当初为什么在的来历。
 */

/**
 * 书架最后一格那本空书下面的字，也是它说给读屏听的名字，也是点开之后那个起名小窗的抬头
 * （作者 2026-09-12：「书架最后一个空元素是添加按钮，点击可以新建作品」）。
 */
export const NEW_WORK_LABEL = "新建作品";

/**
 * 书架上「新建作品」旁边那一格（EXP-BATCH46 第 2 条，作者 12-08 批）：在作品文件夹里造一本示例书《巡夜录》并打开；已经有了就打开那一本。
 * 也是它说给读屏听的名字。
 */
export const SAMPLE_BOOK_LABEL = "打开示例书";

/** 名单那一行正在打开时，那一行后面跟的字。 */
export const OPENING = "正在打开…";

/**
 * 作品菜单里那一项。
 *
 * **不叫「切换作品」**：切换在「作品包」对话框里，是「从这一部换到那一部」~~，而且保存没完成
 * 不让切（作者 2026-09-08「保持不让切」）~~；这一项是「合上这一部，回到挑书的地方」~~，保存没完成
 * 是**等**它完成（作者 2026-09-12「若未保存完成的作品退出时会 loading 等待保存完成后退出到
 * 主界面」）。两件事、两种对待，名字也得是两个~~。
 *
 * 2026-09-12 作者把两件事统一成「都改成『等存完再走』」（见 `canSwitchTo` 头上），「两种对待」那半句
 * 作废；名字仍是两个——做的事不一样：一个合上这一部，一个换成另一部。
 */
export const EXIT_ACTION = "退出作品";

/** 退出时还有改动在保存：盖在屏幕上的那句话。 */
export const EXIT_SAVING = "正在保存…保存好就回到作品列表。";

/**
 * 退出时保存失败：**停下，留在这本书里**。~~现成的那条保存失败横条（带「重试保存」）还在屏幕上，
 * 这一句只说「为什么没退」。~~（作者要是之前点掉了那条横条，它就不在了——2026-09-12 起这一句自己
 * 带一颗「重试保存」，见 `LeaveNotice.tsx`。）理由和~~ `canSwitchTo` 第 5 条~~ `leaveGate` 里 `stop`
 * 同一件事：带着没存上的东西退出去，那一笔磁盘上没有，回主页之后屏幕上也不再剩下。
 */
// 单 copy-pass B 段：同 `blockedBefore` 那一个说法（~~没有退出：有改动没保存成功。先把它保存好再退——现在退出去，那一笔磁盘上没有，屏幕上也不再剩下。~~）。
export const EXIT_BLOCKED = "无法退出：有改动未保存。请先保存再退出，否则未保存的改动不会保留。";

/**
 * 切到另一部时还有改动在保存（作者 2026-09-12：「没存完就显示『正在保存…』，存完自动切过去」）。
 * 和 `EXIT_SAVING` 同一族：前半句一样，后半句说存完之后去哪儿。
 */
export const SWITCH_SAVING = "正在保存…保存好就切过去。";

/** 切到另一部时保存失败：停下，留在这本书里（作者 2026-09-12：「存失败就停下、留在这本书里」）。 */
/**
 * 有改动没保存成功、被拦下时那一句（EXP-BATCH4 B8，作者 11-03「先拦住」，和切换书一样）：切换、导入、整书还原、两种导出说的是同一句话——这一个模板，
 * 只换做的是什么、现在做了会怎样。~~导入 / 还原 / 导出不拦~~：导入、还原以后屏幕和写入链换成新的那一份，那几笔没存上的字跟着没了、「导入前」「还原前」那一份
 * 里也没有它们；导出照样报成功、少了它们。
 */
export type LeaveVerb = "切换" | "导入" | "还原" | "导出" | "恢复" | "替换" | "撤回删除" | "删除";
/**
 * 单 copy-pass B 段（作者 11-12 采纳的统一叫法 + preamble 常见软件说法）：~~「没有{verb}：有改动没保存成功。先把它保存好再{again}——{now}。」~~
 * → 「无法{verb}：有改动未保存。请先保存再{verb}，{后果}。」；~~「拿回」「拿回删除」~~ 跟着叫法并成「恢复」（只恢复当前章 / 当前项）、「撤回删除」（底下那一条、时间线上那一条）。
 */
const LEAVE_BLOCKED: Record<LeaveVerb, string> = {
  // 删完当场「撤回删除」/ ⌘Z（单 31 第一步，`DeleteUndoBar`），历史时间线上那一条删除也是这一颗：撤回以后整份重读，没存上的那一笔跟着没了。
  撤回删除: "否则未保存的改动会被覆盖",
  // 作者自己多选删一批（BATCHDELETE 第 4 步，`useBatchDelete`）：一个事务删完整份重读，同撤回删除——没存上的那一笔跟着没了。
  删除: "否则未保存的改动会被覆盖",
  切换: "否则未保存的改动不会保留",
  导入: "否则未保存的改动会被覆盖，版本「导入前」中也不会有这些改动",
  还原: "否则未保存的改动会被覆盖，版本「还原前」中也不会有这些改动",
  导出: "否则导出的文件中不会有这些改动",
  // 「只恢复当前章 / 当前项」（EXP-BATCH4 B2）：同还原——恢复以后屏幕和写入链换成恢复来的那一份，没存上的那一笔跟着没了，恢复之前先存的「还原前」里也没有它。
  恢复: "否则未保存的改动会被覆盖，版本「还原前」中也不会有这些改动",
  // 全书替换（EXP-BATCH11 单 30）：换完整份重读，没存上的那一笔跟着没了，「替换前」那一份里也没有它。
  替换: "否则未保存的改动会被覆盖，版本「替换前」中也不会有这些改动",
};
export const blockedBefore = (verb: LeaveVerb): string => `无法${verb}：有改动未保存。请先保存再${verb}，${LEAVE_BLOCKED[verb]}。`;

export const SWITCH_BLOCKED = blockedBefore("切换");

/**
 * 那颗重试上的字。失败横条上那一颗（`VariantA` 的 `WriteErrorNotice`）和被拦下时那两句里的那一颗
 * （`LeaveNotice.tsx`）都用它，按下去走的也是同一个 `session.retryWrite`。
 */
export const RETRY_SAVE_ACTION = "重试保存";

/** ~~`ExitGate`~~：2026-09-12 起切换也问它，名字改成中性的。 */
export type LeaveGate = "wait" | "stop" | "go";

/**
 * 要离开这一部——按下「退出作品」，或者在「作品包」里确认切到另一部——、把合并器里等着的写入推出去
 * （`flushAllWrites`）之后，这一刻该做什么。**两处问的是这同一个函数**（~~`exitGate`~~，作者
 * 2026-09-12 把两件事统一成「等存完再走」之后改的名）；各写一份，迟早一处等、一处不等。
 *
 * 读的是 `session.saveStatus`——**整条写入链自己算出来的那一个档位**，量过它当得起「全部落盘」
 * 的信号（`api/writeQueue.ts`）：
 *
 * - 往合并器里压一笔、或者链上发出一笔，**当场**就是 `saving`（`slotPatch` 与 `submit` 里那两句
 *   `status("saving")`）；
 * - 只有**链上一笔都不剩、合并器也空、而且没有挂着的失败**才落回 `saved`（`submit` 的 `finally`）；
 * - 失败是 `error`，一句迟到的成功盖不掉它。
 *
 * `VariantAWrite` 里 `onFlushWrites` 那段注释说它「要先见到 `saving` 再见到落定才敢信」——那是
 * 因为那一处只能在 `send` 里同步调一次、没法跨几次渲染去看跳变。这里能：`flushAllWrites()` 和
 * 「开始退出」在同一次点击里调，React 把两次 `setState` 合进同一次渲染，下一次渲染读到的档位
 * 已经是推完之后的——有东西在飞就是 `saving`，是 `idle` / `saved` 就说明链和合并器都是空的。
 * 和「作品包」对话框切换前那次排空（`PackagePanel` 的 `draining`）是同一个办法。
 *
 * **fe-writeq 核过（2026-09-24）**：这里认的是档位本身（`saving` 就等，别的就判），不是跳变——回包抢在渲染前面、两档并成
 * 一次，读到的也是落定之后那一档，不会像从前的提议卡那样挂住。靠「见过 `saving`」的只有 `waited`（这次失败是不是途中出的）：
 * 退出是点击里直接调的，那一次渲染一定抢在任何回包前面；**新建之后紧跟的那次切换**是在 `await createPackage` 之后调的，
 * 两档可能并成一次，那时途中一次回滚型失败会被当成按下之前的旧失败、照走不停——屏幕已经退回盘上的样子，不丢字，只是那句
 * 横条跟着这一部一起没了。~~没改，报给了调度端。~~fe-frozen ④ 治了：那一次不再问这里，等的是写入链自己的落定
 * （`settleWrites`，`PackagePanel` 的 `beginSwitch`），途中失败就拦下、留在这本书里说明。显式切换与退出照旧问这里。
 */
/*
 * **什么时候 `stop`**（量过，2026-09-12，135）。只看 `error` 不行：
 *
 * - 写入链只有正文那一条 job（连同同走它的 `setBeatRanges`）是 `failureMode: "keep"`——失败了那几个字
 *   留在屏幕上、压回合并器，`retryable` 为真。这正是「没存住、但此刻还看得见」的那一种，走了就三头都没有。
 * - 其余写入（设定卡标题、描述、资料、计划……）一律默认回滚：失败的那一刻屏幕已经退回磁盘上那个样子，
 *   合并器是空的，`retryable` 为假；可 `saveStatus` 会一直停在 `error`，直到下一笔写成功。
 *
 * 所以分两种：
 *
 * 1. **这一次离开的途中失败的**（`waited`：这一次先等过 `saving`，落回来是 `error`）——**不管能不能
 *    重发都停**。作者刚改的那一笔没存上，他得在这本书里看见那句话：能重发就给重试；回滚了，由失败横条
 *    说清退回了什么。直接走掉，那句话就和这本书一起没了。
 * 2. **按下之前就挂着的旧失败**（没等过就是 `error`）——**只有还能重发的才停**。回滚过的那一种，那一笔
 *    早就退回了、那句话作者早就看过，屏幕上没有没存住的东西；这时候拦他，说「有改动没保存成功」是假话，
 *    又没有重试可按，唯一的出路是再去改一笔——等于把他关在书里。
 *
 * `waited` 由两个调用方各自记（每次按下清零，见过一次 `wait` 置真），判断只在这里。
 */
export function leaveGate({
  saveStatus,
  retryable,
  waited,
}: {
  saveStatus: WriteStatus;
  /** 失败的那几笔还压在合并器里、按「重试保存」能再发一次（`session.retryWrite !== null`）。 */
  retryable: boolean;
  /** 这一次离开已经等过一次 `saving`：落回来的 `error` 是途中出的事。 */
  waited: boolean;
}): LeaveGate {
  if (saveStatus === "saving") return "wait";
  if (saveStatus === "error" && (retryable || waited)) return "stop";
  return "go";
}

/**
 * 导入、整书还原、两种导出按下去那一刻（EXP-BATCH4 B8）：同切换那一道——把等着的推出去、等它们落定（`settleWrites`），再问同一个 `leaveGate`。`"stop"`
 * 就不做、照 `blockedBefore` 说为什么（带「重试保存」）；`"go"` 照做。落定之前有一笔是失败收场的，这一次就是「等过、途中失败」，一律停。
 */
export async function settleBeforeLeaving(hands: {
  flushAllWrites: () => void;
  settleWrites: () => Promise<boolean> | null;
  retryable: () => boolean;
}): Promise<LeaveGate> {
  hands.flushAllWrites();
  const settling = hands.settleWrites();
  const settled = settling === null ? null : await settling;
  return leaveGate({ saveStatus: settled === false ? "error" : "saved", retryable: hands.retryable(), waited: settling !== null });
}

/** 主页上打开一部失败时说什么。理由那半句和切换失败是同一套（`switchReason`）。 */
export function openFailureMessage(result: Fetched<PackageSelection>): string | null {
  if (result.ok) return null;
  return failedLine("打开失败：", switchReason(result.failure));
}

// ---------------------------------------------------------------------------
// 作品文件夹找不到了（选书那一页）
// ---------------------------------------------------------------------------

/**
 * 那颗按钮上的字。按下去是 `PUT /settings/works-root` 传空串：把设置里那条作品文件夹删掉，退回运行文件夹的 data
 * （同设置里「作品文件夹」那一格清空再保存）。
 */
export const WORKS_ROOT_BACK_TO_DATA = "改回用 data";

/**
 * 选书那一页上，作品文件夹找不到时说的那句话；`offer` 为真时后面跟一颗「改回用 data」。`createBlocked` 是「新建作品」那一格
 * 为什么点不动（CONTROL 10-11：指定出来的作品文件夹不在，新建不许把它建出来，后端也拒）。
 */
export type WorksRootGone = { sentence: string; offer: boolean; createBlocked: string };

/**
 * 作品文件夹指着一个不存在的地方时，选书那一页说什么（作者朋友 10-11 换版本时撞上的，CONTROL 派单）。
 *
 * 旧设置里的作品文件夹是一条绝对路径，跟着 data 复制到新版之后照旧指着旧的地方；那里没了，书单一本都没有。屏幕上原来
 * 只有那句泛泛的「一部都没有列出来，去设置里看看」，要点进设置才看得到「这个文件夹现在不存在」，而且没人告诉他书其实就在
 * 新版的 data 里——他以为书丢了。
 *
 * - 文件夹在：`null`，这一页照旧。
 * - 默认的 data 不在：也是 `null`（CONTROL 10-11）。那不是「找不到了」，是还没建过；新建会把它建出来（09-02 设计 §8.1）。
 * - 不在、是设置里填的、data 里有书：说出路径和 data 里的本数，问要不要改回去（`offer`）。
 * - 别的不在：只说找不到。data 里没书时改回去也是空的；环境变量指的（`source` 是 `env`），删设置里那一项也不生效。
 *
 * 不是 `null` 的这几种，「新建作品」都点不动（`createBlocked` 说为什么）：后端同样拒，不在那条路径上建文件夹。
 *
 * **不自动改设置、不挪书**：只说，由作者点。路径用后端那一份 `effective`（`~` 展开过，程序真去找的那一条）。
 */
export function worksRootGone(root: WorksRoot): WorksRootGone | null {
  if (root.exists || root.source === "default") return null;
  const missing = `作品文件夹 ${root.effective} 找不到了。`;
  // 环境变量指的：改设置、改回用 data 都不生效，只能把那个文件夹建好（开发时才会有）。
  const createBlocked =
    root.source === "env"
      ? "作品文件夹找不到了，先把它建好，才能新建。"
      : "作品文件夹找不到了，请改回用 data 或前往设置换一个，才能新建。";
  if (root.source === "settings" && root.defaultPackageCount > 0) {
    return {
      sentence: `${missing}这台电脑上 data 里有 ${root.defaultPackageCount} 本书，要改回用 data 吗？`,
      offer: true,
      createBlocked,
    };
  }
  return { sentence: missing, offer: false, createBlocked };
}

/** 「改回用 data」没存上：后端那句原样带上（同设置里那一格的「没能保存：…」）。 */
export function backToDataFailureMessage(failure: WriteFailure): string {
  return `没能改回用 data：${failure.detail}`;
}
