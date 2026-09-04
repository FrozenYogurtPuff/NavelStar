import type { Fetched, PackageArtifact, PackageImported, WriteFailure } from "../api/writes";
import { HISTORY_TITLE, versionTitle } from "../history/versions";

/**
 * 「导出 / 导入作品包」背后的全部判断，一条 React 都不含。
 *
 * 分出来的理由和 `history/versions.ts` 一模一样：确认框该说什么、失败该说什么、
 * 什么时候那颗按钮才该能按，都是能有答案对错的判断，埋在组件里就只能靠点一遍界面
 * 去验，而那种测试问的是渲染、答的是渲染。
 *
 * ## 这一格只有两句话必须为真，两句都不是文案
 *
 *  - **导入会覆盖现在这部作品。** 后端 `import_package` 换掉的是 `work.sqlite3`
 *    连同可携带的那几个文件，不是往里合并。
 *  - **导入之前会自动存一个可以回去的点。** `import_package` 的第一件事就是
 *    `before_import_hook(package)`（在校验和覆盖之前），它落成一条
 *    `source="before-import"` 的历史版本。所以下面那句话不是安慰，是后端行为的
 *    转述——它哪天不再先存那一下，这句话就变成了骗人的。
 */

// ---------------------------------------------------------------------------
// 措辞
// ---------------------------------------------------------------------------

/** 面板与入口共用的那个词。**只有这一份**，改名字只改这里。 */
export const TRANSFER_TITLE = "导出 / 导入作品包";

export const EXPORT_ACTION = "导出作品包";
export const IMPORT_ACTION = "导入并覆盖";
/** 选文件那个控件说给读屏听的名字。 */
export const CHOOSE_LABEL = "要导入的作品包文件";

export const EXPORT_EXPLANATION =
  "把这部作品整个存成一个 .zip 文件：可以拷走当备份，也可以拿到别的机器上导入回来。";

/**
 * 导入之前后端自动存下的那一条，在历史版本列表里显示成什么。
 *
 * **取自面板自己那份措辞**，不在这里再写一遍「导入前」三个字：作者读完下面那句话
 * 之后要去列表里把那一行认出来，两处各写各的，改了一处就认不出来了。
 */
const BEFORE_IMPORT_TITLE = versionTitle({
  id: "",
  createdAt: "",
  label: "",
  packageTitle: "",
  source: "before-import",
});

/** (甲) 这会覆盖你现在这部作品。 */
export const IMPORT_OVERWRITE_WARNING =
  "这会覆盖你现在这部作品：每一章正文、每一张卡、每一条计划都会换成你选的那个包里的那一份。";

/** (乙) 导入之前会自动存一个可以回去的点。 */
export const IMPORT_SAFETY_NET =
  `导入之前会自动存一个可以回去的点：${HISTORY_TITLE}里那条「${BEFORE_IMPORT_TITLE}」。`;

// ---------------------------------------------------------------------------
// 失败怎么说
// ---------------------------------------------------------------------------

/**
 * 一次失败的「为什么」。
 *
 * **`invalid_package` 那一支必须把 `detail` 原样交出去。** 后端那几句中文
 * （「导入产物缺少 work.sqlite3」「导入产物不是合法 zip」「导入产物包含非法路径」
 * …）说的是**这个包哪里不对**，而作者手上就是那个文件，他能照着去看。把它们吞成
 * 一句「导入失败」，等于把唯一一条可行动的信息扔掉。
 *
 * 不复用 `history/versions.ts` 里那个同名函数：它带 `not_found`
 * 「它已经不在了」、`invalid_snapshot`「它的快照读不出来」这两支——说的是历史版本
 * 里的一份，这一格根本没有那个东西。同一个函数说两件不同的事，比两句话更贵。
 */
function reasonOf(failure: WriteFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return "连不上本机服务（后端没起来？）";
    // `invalid_package` 是后端 `PackageError` 那一族（导出、导入都归它）；
    // `invalid_response` 是 200 但形状不对，`writes.ts` 的 `checked()` 拼的那句。
    // 没有 `invalid_request` 一支：这两条路由都不收 JSON body，凑不出那种失败，
    // 而留一支到不了的分支，下一个人会以为它是活的。
    case "invalid_package":
    case "invalid_response":
      return failure.detail;
    default: {
      const status = /^http_(\d+)$/.exec(failure.kind)?.[1];
      if (status === undefined) return `服务返回了错误：${failure.detail}`;
      return `服务返回了 ${status}：${failure.detail}`;
    }
  }
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

export function exportOutcomeMessage(result: Fetched<PackageArtifact>): string {
  return result.ok
    ? `已经把作品包交给浏览器下载：${result.value.filename}。`
    : `没能导出：${reasonOf(result.failure)}。作品没有变。`;
}

// ---------------------------------------------------------------------------
// 导入
// ---------------------------------------------------------------------------

/** 选了哪个文件。没选的时候也要说话，否则那颗灰着的按钮没有理由。 */
export function importChoiceLabel(file: File | null): string {
  if (file === null) return "还没有选文件。";
  return `已选择：${file.name}`;
}

/** 后端拿到空请求体只会回一句「导入产物不是合法 zip」，所以按钮先拦一道。 */
export function canImport(file: File | null, busy: boolean): boolean {
  return file !== null && !busy;
}

/**
 * 最后一步问的那句话。
 *
 * **两边都点名。** 只说「确定要导入吗」，作者答的是「对，我要导入」——那不是他要
 * 确认的事；他要确认的是**用这个文件**换掉**这部作品**。选错文件和选错作品是这一
 * 格里仅有的两种严重错误，所以两个名字都得摆在他眼前。
 *
 * 作品还没起名（新建之后一直没改）的时候不硬塞一对空书名号：`WorkTitleField` 那
 * 边的占位符是界面上的事，这里退回一句普通话就够了。
 */
export function importConfirmPrompt(fileName: string, workTitle: string): string {
  const named = workTitle.trim();
  const target = named === "" ? "现在这部还没起名的作品" : `《${named}》`;
  return `要用「${fileName}」整个覆盖${target}吗？`;
}

/**
 * 导入之后跟作者说什么。
 *
 * 成功那句必须带「可以再撤销回去」并且说清楚去哪儿撤销：那正是导入前那个自动
 * 存档点存在的意义，而作者看不见 `source="before-import"` 这种东西。
 *
 * 失败那句**没有**「作品一个字都没动」这半句，虽然还原那边有。理由是后端这条路真
 * 会走到一半：`_replace_portable_files` 换文件的过程中出 `OSError`，它会尽力把读
 * 在手里的旧字节写回去，然后抛「导入产物覆盖失败」——尽力不是保证。别的失败（不是
 * zip、缺 `work.sqlite3`、路径非法）确实都发生在覆盖之前，但**这一句分不出是哪一
 * 种**，而分辨的唯一办法是去比对后端那几句中文，那是把后端的文案变成前端的判断依据。
 * 说不出口的那半句就不说。
 */
export function importOutcomeMessage(result: Fetched<PackageImported>): string {
  return result.ok
    ? `已经导入这个作品包。导入前的样子存在${HISTORY_TITLE}里那条「${BEFORE_IMPORT_TITLE}」，可以再撤销回去。`
    : `没能导入：${reasonOf(result.failure)}。`;
}
