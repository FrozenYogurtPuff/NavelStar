import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Agentation } from "agentation";
/*
 * 字体自托管：Noto Sans SC、Noto Serif SC 的**可变字体**，由 vite 打进产物、从本机发。
 *
 * ~~`index.html` 里两个 `preconnect` 加一个 `fonts.googleapis.com` 的 `<link rel="stylesheet">`~~：每开一次
 * 页面，浏览器就去 `fonts.googleapis.com` 拿样式表、再去 `fonts.gstatic.com` 拿二十几片字体——08-21 / 08-25
 * 两份 PRD 那一条「断网时除了本机的前后端一个请求都不往外发」因此在产品里不成立，`e2e/no-outbound.spec.ts`
 * 实测 26 个外发请求出自这里（143-FE，2026-09-13）。
 *
 * **为什么是可变字体，不是同名的静态包**（`@fontsource/noto-sans-sc` 那一套）：旧的 `<link>` 一次要了好几档字重，
 * 这种请求 Google 回的是**可变字体**——同一片文件管所有字重（Sans 400 和 600 的第 117 片是同一个 52492B 的
 * 文件）。静态包是按字重各切一份的静态字体，字形轮廓一样，栅格化出来的边缘不一样：同一页改前改后截图，静态包
 * 差 12323 个像素、最大灰度差 56；这两个可变包差 0（空包页）/ 28（写正文页，全在一张卡片的四个圆角上，字一个
 * 像素都没差）。上游版本也对得上（Sans `v40`、Serif `v35`，和旧 URL 里的一样），切片同样按 unicode-range、同样
 * `font-display: swap`。
 *
 * 代价：这两个包注册的 family 名带 ` Variable` 后缀，所以 `index.css` 的 `@theme` 那两个名字跟着改了（那里写了）。
 * `PlainTextManuscript.tsx` 开头那段量字形盒的注释说的「真 webfont 自托管」，从这一笔起才是真的。
 */
import "@fontsource-variable/noto-sans-sc/wght.css";
import "@fontsource-variable/noto-serif-sc/wght.css";
import { App } from "./App";
import { installPageKeyRetry } from "./pageKey";
import { installBookReadOnlyGuard } from "./bookReadOnly";
import { stripVersionParam } from "./staleVersion";
import { startTheme } from "./theme/apply";
import "./index.css";
// diff 三种看法（显示对照 / 显示新版 + / 显示旧版 −）的那几条规则：放在 Tailwind 的层外面，压得过红绿那几串类（文件头写了为什么）。
import "./diffView.css";

// 标注工具栏只在 dev 挂载；endpoint 指向 agentation-mcp 的本地 HTTP 服务，
// 标注会实时同步给 agent。生产构建里 import.meta.env.DEV 为 false，整段被摇掉。
//
// **`VITE_AGENTATION=off` 只给浏览器 e2e 用**（`e2e/lib/world.ts` 起 vite 时带上），作者那边默认照开：
// 作者给页面留意见就是靠这一条，不许默认关（调度端 143）。e2e 要关，是因为它一挂载就去敲
// `localhost:4747/sessions`、`/health`——那是本机的第三个端口，不是这套世界的前后端，
// `e2e/no-outbound.spec.ts`「除了本机的前后端一个请求都不往外发」会把它记成外发。关掉之后 e2e 看到的就是
// 生产构建的样子（那里这一段本来就被摇掉了）。
//
// 地址里的 `?v=<版本>`（启动器开浏览器时加的，只为换一个缓存条目，单子 order-stale-page-cache）挂页面之前先去掉：书签里不留。
stripVersionParam();
// 页面钥匙被拒（403 `page_key`）时自己重拿、再发一次（MCP 第一步 1b，`pageKey.ts`）：挂 React 之前包住 `fetch`，页面上第一下请求就在里面。
installPageKeyRetry();
// 只能看的那一页一笔不写（单子 order-fix-readonly-import，`bookReadOnly.ts`）：包在页面钥匙那一层外面，开关由会话照租约立。
installBookReadOnlyGuard();
// 主题（单子 order-themes 第 2 节）：挂 React 之前先把选的那一套挂上，不先闪一下默认的颜色；之后跟着外观设置变（`theme/apply.ts`）。
startTheme();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    {import.meta.env.DEV && import.meta.env.VITE_AGENTATION !== "off" && (
      <Agentation endpoint="http://localhost:4747" />
    )}
  </StrictMode>,
);
