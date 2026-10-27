/**
 * 长得像编号：ULID（26 位 Crockford base32）、UUID、`0x…`（作者 2026-10-15：「删除一切莫名其妙出现的编号、主键等uuid系乱码，这些内容
 * 出现在步骤中只会让用户困惑。」）。
 *
 * 用在「查不到名字时退回原值」那几处：原值是 AI 照写的标题、样书里的短 id（`k1`）照旧原样；长得像编号的换成一句作者认得的话。
 * 「过程」那一行（`agent/toolSummary.ts`）、提议卡上在场区间那一支（`changeList.ts` 的 `existenceEnds`）共用这一份。守卫测试
 * （`agent/no-ids-in-steps.test.ts`）的判据另写一份，不借这里：借了的话这里漏一种样子，那边跟着一起漏。
 */
// 32 位十六进制：写作守则的 id（`backend/writing_rules.py` 的 `uuid4().hex`，单子 order-be-paragraph-markers；作者 10-27「写作守则不要显示 id 乱码」）。
const ID_LIKE =
  /\b[0-9A-HJKMNP-TV-Z]{26}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{32}\b|\b0x[0-9a-f]+\b/i;

export function looksLikeId(text: string): boolean {
  return ID_LIKE.test(text);
}

const ID_LIKE_ALL = new RegExp(ID_LIKE.source, "gi");

/**
 * 一段要给作者看的话里夹着的编号换成「…」：后端「没找到」那几句会把 AI 传进去的那一格原样嵌进去（`章节「{chapter_id}」`、`时间点 {time_id}`），
 * AI 传的是 ULID 时那句话就带着一串乱码上屏。「过程」里每一步底下那一行（`agent/stepDescription.ts`）出门前过一遍。
 */
export function withoutIds(text: string): string {
  return text.replace(ID_LIKE_ALL, "…");
}

/**
 * 同 `withoutIds`，只是先问一句「这个编号是不是这条对话里还待处理的提议新铸的那一样」（单子 fe-pending-names）：是就换成它的名字，不是照旧「…」。
 */
export function namingIds(text: string, nameOf: (id: string) => string | undefined): string {
  return text.replace(ID_LIKE_ALL, (id) => nameOf(id) ?? "…");
}
