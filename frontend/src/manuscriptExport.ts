import type { Fetched, ManuscriptArtifact, WriteFailure } from "./api/writes";
import { failedLine, failureReason } from "./failureReason";

/**
 * 「导出整书」背后的那点判断：这颗按钮叫什么、成功和失败各说哪一句。一条 React
 * 都不含，理由和 `packages/transfer.ts`、`history/versions.ts` 一样——「失败该说什
 * 么」是能有答案对错的事，埋在组件里就只能靠点一遍界面去验。
 *
 * ## 和「导出作品包」不是同一件事
 *
 * 作品包是 `.zip`，是**备份与搬家**：里面有正文、卡、计划、协作、历史，导回来能还原
 * 出同一部作品。整书是 `.txt`，是**交出去给人读的那一份**：后端 `manuscript_export`
 * 只渲染作品名、卷名、章名和正文，大纲、节拍、id、协作记录一个字都不进去。所以这两
 * 颗按钮不能互相代替，措辞也不共用——把它们说成一件事，作者迟早会拿 `.txt` 当备份。
 */

/** 菜单里那颗按钮。**只有这一份**，改名字只改这里。 */
export const MANUSCRIPT_EXPORT_ACTION = "导出整书";

/**
 * 一次失败的「为什么」。
 *
 * 不复用 `packages/transfer.ts` 里那个同名函数，理由与它自己不复用
 * `history/versions.ts` 那个的理由一字不差：它带 `invalid_package`
 * 「这个包哪里不对」和 `invalid_response`「200 但形状不对」两支，而这条路上两支都
 * 到不了——后端 `export_manuscript_text` 不抛 `PackageError`，回来的也不是 JSON，
 * 没有形状可校验。留一支到不了的分支，下一个人会以为它是活的。
 *
 * 这条路真到得了的是：连不上（没起后端）、`package_not_found`（404，包被挪走或删
 * 了）、`unsupported_schema`（409，包是更新版本的程序写的）。三支都把后端那句中文
 * 原样交出去——它们说的是**作者机器上此刻的那个包**怎么了，他照着能去看。
 */
function reasonOf(failure: WriteFailure): string {
  /*
    单 copy-pass A 段补 2：~~各支各说、兜底「服务返回了错误：{detail}」「服务返回了 {码}：{detail}」~~——并进共用那一份（`failureReason.ts`）：
    `package_not_found` / `unsupported_schema` 那两句中文照旧原样，连不上同各处一句，英文 / 空的说通用一句。
  */
  return failureReason(failure);
}

/**
 * 导完跟作者说什么。
 *
 * 成功那句**把文件名说出来**：这一格里浏览器把文件存到哪儿、叫什么，前端一概看不
 * 见，作者唯一能拿去在下载目录里认的东西就是这个名字。而且它来自后端那次回话
 * （见 `writes.ts` 的 `utf8FilenameOf`），所以这句话顺带也是「存下去的确实是那部
 * 作品」的凭据。
 *
 * 失败那句带「作品没有变」：这条路只读不写，说得出口。
 */
export function manuscriptExportMessage(
  result: Fetched<ManuscriptArtifact>,
): string {
  return result.ok
    ? `已经把整书交给浏览器下载：${result.value.filename}。`
    : `${failedLine("导出整书失败：", reasonOf(result.failure))}作品未改动。`;
}
