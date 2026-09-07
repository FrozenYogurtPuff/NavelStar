import type { Fetched, PackageArtifact, PackageImported, WriteFailure } from "../api/writes";
import { HISTORY_TITLE } from "../history/versions";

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
 *  - **旧的那部整个留一份备份，但那份备份不在应用里。** `import_package` 仍旧先给
 *    旧包存一条 `source="before-import"` 的历史版本，然后把旧包**整个目录**改名挪到
 *    同一层的 `<原名>_backup-<年月日-时分秒>`（后端 `_backup_path`），原路径上换成新
 *    包。所以那条「导入前」跟着旧包一起进了备份目录：**活着的这部作品的历史版本，从
 *    导入那一刻起完全是新包带来的那一份**，列表里一条旧的都没有。
 *
 * 下面那几句话不是安慰，是这两件事的转述。第二句哪天会重新变成骗人的：后端不再留
 * 备份、或者备份不再放在同一层、或者名字里不再有那一截「_backup」——三样里任意一样
 * 变了，作者照着屏幕上的话去文件夹里就什么都找不到。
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
 * 备份目录名字后面多出来的那一截。
 *
 * **只写这一份。** 确认框那句（乙）和导入完成那句都要把这几个字摆给作者看，而作者是
 * 照着它去文件夹里认那个目录的——两处各写各的，改了一处，作者按另一处的说法就认不
 * 出来了。理由和原先那个 `BEFORE_IMPORT_TITLE` 一模一样，换了个对象。
 *
 * 对得上的是后端 `_backup_path`：`<原名>_backup-<年月日-时分秒>`。**这一行保证不了那
 * 一端不改名**，它只保证这一端两句话不会各说各的；后端哪天换了名字，这里跟着换，那
 * 两句话就一起跟上。
 */
const BACKUP_SUFFIX = "_backup";

/**
 * (甲) 这会覆盖你现在这部作品。
 *
 * **「连同历史版本」不是凑出来的一截。** 作者这次裁的就是这件事：导入之后历史版本
 * 列表完全是新包的，旧的那部连同它全部的还原点一起进了备份目录。少了这半句，作者会
 * 以为换掉的只是正文和卡片，而他自己攒的那些还原点还在。
 */
export const IMPORT_OVERWRITE_WARNING =
  `这会覆盖你现在这部作品：每一章正文、每一张卡、每一条计划，连同${HISTORY_TITLE}，都会换成你选的那个包里的那一份。`;

/**
 * (乙) 旧的那部整个留一份备份，在文件夹里，不在应用里。
 *
 * 这是作者按下那颗红按钮**之前看到的最后一句话**（`PackagePanel` 的确认框里只摆
 * `importConfirmPrompt` 和这一句），所以四件事一件都不能少：留不留、留在哪儿、留完
 * 之后应用里还剩什么、怎么拿回来。
 *
 * **不许再出现「${HISTORY_TITLE}里那条「导入前」」那种说法。** 那条确实还在存，但它跟
 * 着旧包进了备份目录，作者照着那句话去列表里找，找到的是空的——那正是这一单要拆掉的
 * 那句假话。
 */
export const IMPORT_SAFETY_NET =
  `导入之前，现在这部作品会整个留一份备份，就在同一个文件夹里，名字是原名后面多一截「${BACKUP_SUFFIX}」加上存下来的时间。导入之后，${HISTORY_TITLE}列表里就全是新包的了；要回到旧的那部，把那份备份的名字改回原来的就行。`;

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
 * 成功那句必须说清**旧的那部去哪儿了、怎么把它拿回来**。这一句比确认框那句更要命：
 * 它是作者**已经按下去之后**才看到的话，说错了他没有第二次机会。所以它不许再说「可
 * 以再撤销回去」——从这一刻起应用里没有那条路了，旧的那部整个躺在同一个文件夹里的备
 * 份目录中，而作者看不见 `os.rename` 这种东西，他只能照着这句话去文件夹里认。
 *
 * 失败那句**没有**「作品一个字都没动」这半句，虽然还原那边有。理由是后端这条路真
 * 会走到一半：它把旧包整个目录改名挪走、再把新包铺到原路径上，中途出错才回头把备份
 * 改名改回去——而**改回去这一步自己也是一次改名，它自己也可能失败**。别的失败（不是
 * zip、缺 `work.sqlite3`、路径非法）确实都发生在改名之前，但**这一句分不出是哪一
 * 种**，而分辨的唯一办法是去比对后端那几句中文，那是把后端的文案变成前端的判断依据。
 * 机制换了，说不出口的那半句照旧不说。
 */
export function importOutcomeMessage(result: Fetched<PackageImported>): string {
  return result.ok
    ? `已经导入这个作品包。原来那部作品整个留成了一份备份，就在同一个文件夹里，名字是原名后面多一截「${BACKUP_SUFFIX}」加上存下来的时间——要回到它，把名字改回原来的就行。`
    : `没能导入：${reasonOf(result.failure)}。`;
}
