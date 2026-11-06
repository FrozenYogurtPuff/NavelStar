import type {
  Fetched,
  LineVerdict,
  ManuscriptDraft,
  ManuscriptImported,
  ManuscriptPreview,
  PreviewChapter,
  RejectedLine,
  SkippedVolume,
  WriteFailure,
} from "./api/writes";
import { HISTORY_TITLE, versionTitle } from "./history/versions";

/**
 * 「导入 TXT」背后的那点判断：字节怎么解成中文、那一行总账怎么说、每颗按钮叫什么、
 * 失败说哪一句。**一条 React 都不含**，理由和 `manuscriptExport.ts`、
 * `packages/transfer.ts`、`history/versions.ts` 一样——这些都是有对错的事，埋在组件
 * 里就只能靠点一遍界面去验。
 *
 * ## 这里**没有一个正则**，一行也不判断像不像标题
 *
 * 一行是不是章、是不是卷，只有后端说了算（`backend/txt_import.py` 里那套
 * `_candidate`）。前端一旦也写一套，作者在预览里看见的就不再是他将要得到的东西，
 * 而这件事**在界面上看不出来**——两套规矩要到某一份真稿子上才第一次分家，那时候
 * 他已经把书导进去了。所以这个文件里出现的每一个数字、每一条理由，都是后端那次
 * 回话里原样带上来的。
 *
 * 唯一的例外是**编码**，见下面 `decodeManuscript`：那是「这堆字节是什么字」，不是
 * 「这一行是什么」。
 */

// ---------------------------------------------------------------------------
// 字节 → 中文
// ---------------------------------------------------------------------------

/**
 * 认不出编码时说的那句。**不塞一屏乱码让作者自己猜**——乱码看起来像「这个程序坏
 * 了」，而真相是「这个文件我读不了」，两者他该做的事完全不同。
 */
export const TXT_UNREADABLE_ENCODING =
  "这个文件的编码我认不出来。它多半不是 UTF-8 也不是 GBK/GB18030——先用别的软件另存成 UTF-8 再来。";

/**
 * 把一份 TXT 的字节解成中文。解不出来回 `null`。
 *
 * **两步，次序是定死的。** 先用 `utf-8` 且 `fatal: true` 试：`fatal` 是这一步的全
 * 部意义——不带它，一份 GBK 的稿子会被 UTF-8 解码器一路吞成 `�`，函数「成功」返回
 * 一屏乱码，而调用方无从分辨。抛了就退到 `gb18030`：中文 TXT 大量是 GBK/GB18030，
 * 它是 WHATWG Encoding 标准里的必备标签，浏览器都有，`gb18030` 是 GBK 的超集，用
 * 它一条就够。
 *
 * `gb18030` 这一步**同样 `fatal`**。不然它永远不抛（无效字节变 `�`），上面那句
 * 「认不出来」就是一条到不了的死支，作者拿到的还是乱码，只是换了个解码器产的。
 *
 * BOM 自己摘：`TextDecoder` 只对 `utf-8` 摘 BOM，而 Windows 的记事本存 GBK 时不写
 * BOM、存 UTF-8 时写——两条路上作者都不该在第一章标题前面看见一个看不见的字符。
 *
 * 解码放在前端是上游定的：后端 Python 的 `gb18030` 编解码器其实更全，但那样两条
 * 路由就得收字节、走 multipart，「预览和导入发同一份 body」那条不变式立刻变浑。
 */
export function decodeManuscript(bytes: ArrayBuffer): string | null {
  for (const encoding of ["utf-8", "gb18030"]) {
    try {
      return stripBom(new TextDecoder(encoding, { fatal: true }).decode(bytes));
    } catch {
      // 这一种不是它。换下一种；两种都不是就回 null，由调用方说那句话。
    }
  }
  return null;
}

function stripBom(text: string): string {
  return text.startsWith("﻿") ? text.slice(1) : text;
}

// ---------------------------------------------------------------------------
// Word 文档（作者 2026-09-29：「做一个从word文档导入的功能，解析方案可以和txt保持类似。word文档包括doc、docx和wps」）
// ---------------------------------------------------------------------------

/** docx 是 zip：头四个字节 `PK\x03\x04`。 */
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
/** .doc（以及金山 WPS 的 .wps，同一个格式）是 OLE 复合文档：头八个字节固定。 */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const WORD_EXTENSION = /\.(docx|doc|wps)$/i;

function startsWith(head: Uint8Array, magic: number[]): boolean {
  return magic.every((byte, index) => head[index] === byte);
}

/**
 * 这个文件要不要先交给后端读成字。
 *
 * **先看内容，再看后缀。** 头几个字节是 zip 或 OLE 的，不管叫什么名字都是 Word 那条路——一份 docx 被人改成了 .txt，拿
 * `TextDecoder` 去解只会是一屏乱码或者「编码认不出来」，那句话把作者往错的方向领。反过来，后缀是 .doc / .docx / .wps 而
 * 内容不是的（网上下的「.doc」常常其实是网页或者纯文本），也交给后端：它认不出来会说一句「这个文件不是 Word 文档……」，比
 * 前端悄悄拿 TXT 那一套去解、作者以为自己导的是 Word 要实在。
 *
 * 剩下的——后缀不是 Word、内容也不是 zip / OLE——走 TXT 那条路，和加这一单之前一个字节都不差。
 *
 * 这里只分路，**不认格式**：是不是 Word、是哪一版、有没有密码，都是后端 `word_import.py` 按内容认的（同上面「一行是不是
 * 章只有后端说了算」那条）。
 */
export function isWordFile(filename: string, bytes: ArrayBuffer): boolean {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, OLE_MAGIC.length));
  return startsWith(head, ZIP_MAGIC) || startsWith(head, OLE_MAGIC) || WORD_EXTENSION.test(filename);
}

/** 文件选择框收哪些。后缀给文件选择框，MIME 给不认后缀的那些（金山 WPS 的 .wps 两种 MIME 都有人发）。 */
export const MANUSCRIPT_ACCEPT = [
  ".txt",
  ".doc",
  ".docx",
  ".wps",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-works",
  "application/kswps",
].join(",");

/** 把 Word 读成字那几秒说的话。大部头的 .doc 要读一两秒，这中间屏幕上不能什么都没有。 */
export const WORD_READING = "正在读取 Word 文档…";

// ---------------------------------------------------------------------------
// 措辞
// ---------------------------------------------------------------------------

/**
 * 菜单里那颗按钮，以及面板的标题。**只有这一份**，改名字只改这里。
 *
 * ~~`"导入 TXT"`~~ → 把 Word 也说进去（2026-09-29 加了 Word 导入：按钮上只写 TXT，作者手里只有 .docx 的时候不会去点它）。
 */
export const TXT_IMPORT_ACTION = "导入 TXT / Word";

/** 选文件那个控件说给读屏听的名字。~~`"要导入的 TXT 文件"`~~，同上。 */
export const TXT_CHOOSE_LABEL = "要导入的 TXT 或 Word 文件";

/** ~~「选一份简体中文的 .txt 稿子。」~~，同上。 */
export const TXT_CHOOSE_EXPLANATION =
  "选一份简体中文的稿子：.txt，或者 Word 文档（.docx、.doc，WPS 存的 .wps 也行）。选完先看一遍预览，确认切得对再导——这一步不会改动作品。";

/**
 * 被否掉的那些行摆在哪儿、为什么要看。
 *
 * 这一句和下面那行总账里的 K 是**同一件事的两半**：K 告诉作者有多少行没认，这一句
 * 告诉他去哪儿看、看了能做什么。少了任何一半，漏切就只能靠他自己一章章数出来。
 */
export const TXT_REJECTED_TITLE = "像标题但没认的行";

export const TXT_REJECTED_EXPLANATION =
  "下面每一行都写着没认它的原因。看着该认的，就点「提为章」或「提为卷」——会重新切一遍。";

export const TXT_TREE_TITLE = "认出来的卷和章";

/**
 * 一行总账。
 *
 * **K 必须是数出来的**，不是写死的：这是作者能发现「漏切了」的唯一一处。他手里那
 * 份稿子有没有被切碎、有没有整卷被吞掉，界面上没有第二个地方说得出来——真正会伤到
 * 他的不是切错，是**切错了而他不知道**。
 */
export function previewTally(preview: ManuscriptPreview): string {
  return `认出 ${preview.volumes.length} 卷 ${preview.chapters.length} 章，另有 ${preview.rejected.length} 行像标题但没认。`;
}

/** 这一次不建的那几卷；老回包（dc17872 之前的后端）没有这一格就是一卷都没跳过。 */
export function skippedVolumesOf(preview: ManuscriptPreview): SkippedVolume[] {
  return preview.skippedVolumes ?? [];
}

/**
 * 这一次稿子里的卷不建时说的那一句（EXP-BATCH3 单 8 · T2，作者 11-06 定「甲」；合同 `contracts/txt-import-placement.json` 的 `sentence`）。
 *
 * 书里已有「未分卷」的章、这一份稿子带卷：后端这一次不建卷，章全部不分卷、接在「未分卷」那几章后面（`placement.looseBook`），回包
 * `volumes` 是空的、稿子里认出来的卷名在 `skippedVolumes`。树上不画卷那几行是回包本来就没有；**不说这一句，作者看见的是自己稿子里的
 * 「第一卷」凭空没了**。没有跳过的卷（`skippedVolumes` 空、或老后端没发这一格）就不说，回 `null`。
 *
 * 用哪一句看书里现在有没有卷（`bookHasVolumes`，调用点拿 `work.volumes` 算）：一卷都没有是 `allLoose`，有卷是 `mixed`。卷数是跳过了几卷，
 * 章数是这一次导进来几章。合同那一句没有句号，屏幕上补一个（同这一层别的整句）。
 */
export function skippedVolumesSentence(preview: ManuscriptPreview, bookHasVolumes: boolean): string | null {
  const volumes = skippedVolumesOf(preview).length;
  if (volumes === 0) return null;
  const chapters = preview.chapters.length;
  return bookHasVolumes
    ? `书里有的章在「未分卷」里，这一次的 ${volumes} 卷不建，${chapters} 章接在「未分卷」那几章后面；要分卷，导入以后在卷章页里建。`
    : `书里原有的章都没有分卷，这一次的 ${volumes} 卷不建，${chapters} 章接在它们后面；要分卷，导入以后在卷章页里建。`;
}

/** K 不为 0 时那句话要显眼。由界面拿它决定摆成哪一种底色，不在这里拼样式。 */
export function hasMissedLines(preview: ManuscriptPreview): boolean {
  return preview.rejected.length > 0;
}

/**
 * 树上那一条、候选列表那一条，说给读屏听的名字。
 *
 * 都带**行号和原文**：一份稿子里同名的章不稀奇（「第一章」在多卷书里能出现十几
 * 次），只说标题的话，读屏的作者听见的十几个按钮一模一样。
 */
export function promoteLabel(row: RejectedLine, verdict: "chapter" | "volume"): string {
  return `把第 ${row.line} 行「${row.text}」提为${verdict === "chapter" ? "章" : "卷"}`;
}

export function demoteLabel(line: number, title: string): string {
  return `把第 ${line} 行「${title}」降为正文`;
}

/** 候选列表那两颗按钮上写的字。 */
export const PROMOTE_CHAPTER = "提为章";
export const PROMOTE_VOLUME = "提为卷";
export const DEMOTE_TO_PROSE = "降为正文";

/**
 * 作者按了「提为章 / 提为卷」，重新切完这一行**还在被否的名单里**。
 *
 * 这一句当初不是保险起见加的，是量出来的：那时 `backend/txt_import.py` 的
 * `overrides` 只在 `_candidate()` 已经认出来的那些行上生效，而头部那条伪条目
 * （「第一个标题之前的内容，默认不导入…」）根本不是候选，「编号回退后又接回原序
 * 列」那一支又是在 overrides 那个循环**跑完之后**才回头否的——两种行上强提都是空
 * 转，切出来的树和不加 override 完全相同。
 *
 * **那两支后来都被补上了，这段话得跟着更新：**
 *
 *  - 「编号回退后又接回原序列」在 `7f706f2` 上开了口子：那一支现在先看这一行在不
 *    在 `overrides` 里，作者点过就不再回头否它。
 *  - 头部伪条目在 `d5f7451` 上不再钉死在第 1 行，改成指向第一个标题之前**第一条
 *    非空行**——而 override 那个注入循环接的正是「`_normal_line()` 非空」的行，于
 *    是它落在了能被接住的位置上。
 *
 * 在 `eeb6a8a`（后端停在 `d5f7451`）上拿 `split_manuscript` 重新比过三种输入：头
 * 部伪条目第 1 行非空、头部伪条目第 1 行空白（伪条目落在第 2 行）、编号回退那一
 * 支。**三种 override 都生效，切出来的树都变了，没有一处空转。**
 *
 * 所以这一句现在是一根绊线，不是一句常挂在屏幕上的话：**目前没有已知的输入能走到
 * 它**。留着的理由是代价为零而反面很贵——「预览和导入发同一份 body」那条不变式让
 * 「按了但没被采纳」在数据上是明摆着的（这一行带着 override，却又回到了 `rejected`
 * 里），后端哪天再多一条不认 override 的路，这里会说出来；说不出来的话，作者面对
 * 的是一颗按下去毫无反应的按钮，而他只会以为是自己没点中。
 *
 * 还有一种空转这一侧看不见也不必看见：override 落在 `_normal_line()` 为空的行上
 * （纯空白或只有装饰符）会被后端直接丢掉，而那种行压根不进 `rejected`，界面上也就
 * 没有那两颗按钮——作者按不到它。
 */
export const TXT_OVERRIDE_IGNORED =
  "按了，但后端还是没认它——这一行的写法它接不了，只能留在正文里。";

/** 哪几行按了「提为章 / 提为卷」却还在被否的名单里。 */
export function ignoredPromotions(
  preview: ManuscriptPreview,
  overrides: ManuscriptDraft["overrides"],
): number[] {
  return preview.rejected
    .map((row) => row.line)
    .filter((line) => {
      const verdict = overrides[String(line)];
      return verdict === "chapter" || verdict === "volume";
    });
}

/**
 * 改一行的裁定。`null` 是撤回，把这一行还给后端的自动判定。
 *
 * 回的是**新对象**，旧的一份不动：`ManuscriptDraft` 是要原样发两次的那个东西，就地
 * 改它等于让「上一次预览发的是什么」变得没法回答。
 */
export function withVerdict(
  overrides: ManuscriptDraft["overrides"],
  line: number,
  verdict: LineVerdict | null,
): ManuscriptDraft["overrides"] {
  const next = { ...overrides };
  if (verdict === null) delete next[String(line)];
  else next[String(line)] = verdict;
  return next;
}

/**
 * 确认那颗按钮上写的字。**必须说出这是追加**。
 *
 * 「导入」两个字在这个程序里已经被作品包那条路占了，而那一条是**覆盖**。同一个词
 * 指着两件相反的事，作者迟早会拿它当覆盖用——或者反过来，怕它覆盖而不敢按。所以这
 * 里连数字一起说：接几章、接在几章后面。
 *
 * `existing` 是作品里现有的章数。为 0 时不说「接在现有内容后面」——那时候没有「现
 * 有内容」，说了是句假话。
 */
export function importActionLabel(preview: ManuscriptPreview, existing: number): string {
  const coming = preview.chapters.length;
  return existing === 0
    ? `把这 ${coming} 章导进来`
    : `把这 ${coming} 章接在现有的 ${existing} 章后面`;
}

/**
 * 导入前那条自动存档点在历史版本列表里显示成什么。
 *
 * 和 `packages/transfer.ts` 一样是**算出来的**，不是把「导入前」三个字再写一遍：
 * 作者读完这句话之后要去列表里把那一行认出来，两处各写各的、改了一处就认不出来
 * 了。后端两条导入路走的是同一个 `before_import()`，所以这里算出来的和那边是同一
 * 个字符串——这不是巧合，是同一个来源。
 */
const BEFORE_IMPORT_TITLE = versionTitle({
  id: "",
  createdAt: "",
  label: "",
  packageTitle: "",
  source: "before-import",
});

/** 按下去之前就要看见的那句：这是追加，而且有还原点。 */
export const TXT_IMPORT_SAFETY_NET =
  `导入不会动你已经写好的东西——新的卷章接在后面。开始之前还会自动存一个可以回去的点：${HISTORY_TITLE}里那条「${BEFORE_IMPORT_TITLE}」。`;

// ---------------------------------------------------------------------------
// 失败怎么说
// ---------------------------------------------------------------------------

/**
 * 一次失败的「为什么」。
 *
 * 不复用 `manuscriptExport.ts` 那一份：那条路回的是纯文本，`invalid_response`
 * 在它那里产生不出来。这两条路回的是 JSON、而且形状是这一层**自己声明**的（后端
 * 的 `TxtPreviewResponse` 三个字段都是 `list[dict[str, object]]`，生成的类型里一
 * 个条目字段都没有），所以「200 但读不懂」这一支在这里是真到得了的，而且必须说
 * 话——静悄悄显示成「一章都没认出来」，作者会以为是他的稿子有问题。
 */
function reasonOf(failure: WriteFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return "连不上本机服务（后端没起来？）";
    case "package_not_found":
    case "unsupported_schema":
    case "invalid_response":
      return said(failure.detail);
    default: {
      const status = /^http_(\d+)$/.exec(failure.kind)?.[1];
      if (status === undefined) return `服务返回了错误：${said(failure.detail)}`;
      return `服务返回了 ${status}：${said(failure.detail)}`;
    }
  }
}

/**
 * 后端那句话原样用，只把句末那个「。」摘掉。
 *
 * 来源的标点不齐：`checked()` 自己拼的那句是带句号的，后端 `{error, detail}` 里的
 * 不带。这一层末尾统一补一个，不摘就会出现「。。」。同 `search.ts` 里那一份。
 */
function said(detail: string): string {
  return detail.replace(/。$/, "");
}

/**
 * 预览切不出来。
 *
 * 带「什么都还没导进去」：这条路由是纯函数、一个字节都不落盘，这半句说得出口。
 *
 * ~~「没能切分这份 TXT」~~ → 「这份稿子」：Word 读出来的字走的也是这一条，对着一份 .docx 说「这份 TXT」是句错话。
 */
export function txtPreviewFailureMessage(failure: WriteFailure): string {
  return `没能切分这份稿子：${reasonOf(failure)}。什么都还没导进去。`;
}

/**
 * Word 读不出来。
 *
 * **后端认出来、说了为什么读不了的（不是 Word、设了密码、Word 95、Works、一个字都没有、坏了），那句话原样给**——它自己
 * 就说清了该怎么办（「在 Word / WPS 里另存为 docx 再导入」），前面再套一层「没能读取：」只会把那句要紧的挤到后半截。
 * 认法：这一层自己起的名字只有 `unreachable`、`invalid_response` 和 `http_<状态码>`；带着别的 `error` 回来的，
 * `detail` 就是后端写给作者的那一句（`word_import.py` 以后多一种，这里不用跟着改）。
 *
 * 其余照 `reasonOf` 说，同样带「什么都还没导进去」：extract 只读不写，不存历史点。
 */
export function wordReadFailureMessage(failure: WriteFailure): string {
  const ours =
    failure.kind === "unreachable" ||
    failure.kind === "invalid_response" ||
    /^http_\d+$/.test(failure.kind);
  if (!ours) return failure.detail;
  return `没能读取这份 Word 文档：${reasonOf(failure)}。什么都还没导进去。`;
}

/**
 * 导完跟作者说什么。
 *
 * 成功那句**把数字说出来**：接进来几卷几章是他唯一能拿去和预览对账的东西。后面
 * 跟着去哪儿撤销——「导入前」那条自动存档点存在的全部意义就是这个，而作者看不见
 * `source="before-import"` 这种东西。
 *
 * 失败那句**没有**「作品一个字都没动」这半句。后端那条路把整份卷章写在一个 SQLite
 * 事务里（`import_manuscript` 的 `with _write_package(...)`），失败会整体回滚——可
 * 失败也可能发生在 `before_import()` 建完还原点之后，那时候历史版本列表里已经多了
 * 一条。说「一个字都没动」是句会被作者当场看穿的话。
 */
export function txtImportOutcomeMessage(result: Fetched<ManuscriptImported>): string {
  return result.ok
    ? `已经接进来 ${result.value.volumes} 卷 ${result.value.chapters} 章。导入前的样子存在${HISTORY_TITLE}里那条「${BEFORE_IMPORT_TITLE}」，可以再撤销回去。`
    : `没能导入：${reasonOf(result.failure)}。`;
}

// ---------------------------------------------------------------------------
// 树上那一条
// ---------------------------------------------------------------------------

/**
 * 树上一条可点的行。**卷和章摆成同一种东西**，因为作者对它们要做的事只有一件：
 * 降为正文。
 *
 * `line` 是可选的，原因见 `writes.ts` 里 `PreviewChapter` 那段：整份稿子一个标题
 * 都没认出来时，后端把全文当一章、拿文件名做标题，那一章没有行号。**没有行号就
 * 没法降为正文**（`overrides` 的键就是行号），界面据此不给它那颗按钮——给了也是
 * 颗按下去没有目标的按钮。
 */
export type TreeRow = {
  level: "volume" | "chapter";
  title: string;
  line?: number;
  /** 章才有：这一章切出来多少字、正文第一行长什么样。卷是空的。 */
  wordCount?: number;
  firstLine?: string;
};

/**
 * 把回包摊成一棵可以直接画的树。
 *
 * **顺序照后端给的**：卷按 `volumes` 的下标，卷里的章按 `volumeIndex` 归位，没有
 * 卷的章按 `chapters` 的下标摆在最前面。这一层不排序、不合并、不去重——和搜索那一
 * 单同一条规矩，前端再排一次就有了第二个顺序，而哪一个是「对的」没有任何测试问得
 * 出来。
 *
 * 不用后端 `volumes[i].chapters` 那一份：它和顶层 `chapters` 是**同一批对象**
 * （`txt_import.py` 里 `current_volume["chapters"].append(chapter)` append 的就是
 * 那个 dict），两份都读等于同一件事读两遍，早晚各漂各的。
 */
export function previewRows(preview: ManuscriptPreview): TreeRow[] {
  const rows: TreeRow[] = [];
  const chaptersOf = (volumeIndex: number | null) =>
    preview.chapters.filter((chapter) => (chapter.volumeIndex ?? null) === volumeIndex);

  for (const chapter of chaptersOf(null)) rows.push(chapterRow(chapter));
  preview.volumes.forEach((volume, index) => {
    rows.push({ level: "volume", title: volume.title, line: volume.line });
    for (const chapter of chaptersOf(index)) rows.push(chapterRow(chapter));
  });
  return rows;
}

function chapterRow(chapter: PreviewChapter): TreeRow {
  return {
    level: "chapter",
    title: chapter.title,
    line: chapter.line,
    wordCount: chapter.wordCount,
    firstLine: chapter.firstLine,
  };
}

/** 一章的小字：多少字，以及正文第一行。 */
export function chapterGloss(row: TreeRow): string {
  const count = row.wordCount ?? 0;
  const first = (row.firstLine ?? "").trim();
  return first === "" ? `${count} 字` : `${count} 字 · ${first}`;
}
