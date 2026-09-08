import type { WriteStatus } from "../api/writeQueue";
import { HISTORY_TITLE } from "../history/versions";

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
  /** 那条全应用唯一的写入链现在什么状态（`session.saveStatus`）。 */
  saveStatus: WriteStatus;
  /** 已经有一次切换在飞。 */
  busy: boolean;
};

/**
 * 那颗「切换」现在能不能按。
 *
 * **顺序是判断的一部分，不是排版。** 五条从「别的话这时候都不成立」往「最需要解
 * 释」排，作者看到的永远是当下最贴的那一句：
 *
 *  1. `busy` —— 已经在切了。这一刻队列状态、当前是哪一部，都正在被这次切换改着，
 *     底下四条说的话没有一句站得住。
 *  2. 一个都没选 —— 后面每一条都要拿选中的那个名字去比，没有名字就无从比起。
 *  3. 和当前那部是同一部 —— **压在队列前面**：切到自己身上这件事本身就不成立，跟
 *     队列排没排空毫无关系。先说队列，是把作者支使去做一件白做的事。
 *  4. `saving` —— 还有改动在飞。作者裁的第 4 节甲：切包前把队列排空，排空期间挡住
 *     切换。
 *  5. `error` —— 见下。
 *
 * **第 5 条是调度端加的，不在作者裁决里；我同意留着，理由是这个：** 切包走
 * `afterWorkReplaced` → `session.reloadWork()`，那条路上会 `resetConfirmed()`，
 * 而 `resetConfirmed` 自己的注释写明它要清 `keepFailed`、收起失败的痕迹。于是屏幕
 * 上那笔**没存住、但此刻还看得见**的改动，切完之后旧包里没有、新包里没有、屏幕上
 * 也没有——三头都没有，而且没有一句话告诉作者。
 *
 * 它也不能跟 `saving` 合成一句：`saving` 是「等一下」，`error` 是「等下去也不会
 * 好」。对着 `error` 说「等它保存好再切」，作者会一直等。
 */
export function canSwitchTo({
  selected,
  current,
  saveStatus,
  busy,
}: SwitchGateInput): SwitchGate {
  if (busy) return { can: false, because: "正在切换，等这一次切完。" };
  if (selected === null) return { can: false, because: "先在上面点一部作品。" };
  if (samePackage(selected, current)) {
    return {
      can: false,
      because: `「${displayPackageName(current)}」就是现在开着的这一部。`,
    };
  }
  if (saveStatus === "saving") {
    return { can: false, because: "还有改动正在保存，等它保存好再切。" };
  }
  if (saveStatus === "error") {
    return {
      can: false,
      because:
        "有改动没保存成功。先把它保存好再切——这一切过去，那笔东西旧包里没有、新包里也不会有，屏幕上也不再剩下。",
    };
  }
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
