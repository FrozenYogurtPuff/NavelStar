/**
 * 写请求都要带的那个头（后端 `backend/page_key.py` 的 `WRITE_HEADER`，单子 WRITEHEADER，作者 12-09 批）。
 *
 * 后端的写接口（POST / PUT / PATCH / DELETE）不带它就 403 `write_header`，书一字不动。为什么要它：页面钥匙的 cookie 挡得住别的网站，挡不住同一台
 * 机器上开在别的端口的网页（浏览器认它是同一个站点，cookie 照带）；网页脚本跨源加自定义头要先过预检，后端不答预检，那种网页就发不出来。
 * 值是什么不要紧，后端只看带没带。
 *
 * 带它的地方：`api/writes.ts` 的 `attempt`（绝大多数写请求从那里过，读也一起带上，不碍事）；不经 `attempt` 自己发写请求的几处各自带
 * （`agent/transport.ts`、`api/handoffs.ts`、`api/update.ts`，清单在单子 WRITEHEADER 的报告里）。以后再加不经 `attempt` 的写请求，也从这里拿。
 * ~~导入作品包、数据迁移导入、读 Word 三条另带 `X-NavelStar-Upload`~~：并进这一个了。
 */
export const WRITE_HEADER = "X-NavelStar-Write";

/** 展开进请求头那一张表用：`{ ...WRITE_HEADERS, ...别的头 }`。 */
export const WRITE_HEADERS: Readonly<Record<string, string>> = { [WRITE_HEADER]: "1" };
