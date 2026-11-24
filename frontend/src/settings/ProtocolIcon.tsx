import type { ProviderProtocol } from "../api/providerProtocol";

/**
 * 协议的小图标（作者 2026-10-05：「带一个小标 claude 的那个 * 号，OPENAI 兼容是 GPT 那个 icon」）。
 *
 * **内联 SVG，不从网上取**：设置面板要在断网时照样画得出来，也不该为了一个小标去敲别人的服务器。
 *
 * **只是图形，不是名字**：两个图标都 `aria-hidden`，名字由旁边的字说（切换按钮上看得见的字、档案那一行的 `sr-only`
 * 和 `title`）。图标不带 `<title>`：带了它会并进外面那个单选钮的名字，读屏念成「Claude 标志 Anthropic」。
 *
 * 大小是 `1em`：跟着外面那一行字的字号走，和字等高。
 *
 * `data-mark` 写在**每个图形自己身上**，不是按传进来的协议贴的：测试按它认「这一行画的是哪一个」。贴在外层按参数给的话，
 * 两种挂成同一个图形时它照样各说各的，守卫等于没守。
 */
export function ProtocolIcon({ protocol, muted = false }: { protocol: ProviderProtocol; muted?: boolean }) {
  /*
    `muted`：没选中的那颗切换上压淡。只压颜色写死的那两个（Claude 的橙、Gemini 的蓝）——不跟着字变浅，不压的话没选中的那颗比选中的
    还显眼；OpenAI 那朵花用的是字色，字已经淡了，再压一层就看不清了。
  */
  if (protocol === "anthropic") return <ClaudeMark className={muted ? "opacity-50" : ""} />;
  if (protocol === "gemini") return <GeminiMark className={muted ? "opacity-50" : ""} />;
  return <OpenAIMark />;
}

/*
  Gemini 那颗四角星（作者 11-24 加的第三种协议）：四个尖朝上下左右、四条边往里凹，四段二次曲线写死，不是从别处抄的轮廓。
  颜色取蓝（`#3B6FD8`）：在 `#f2ede6` 那种浅底上对比度约 4.0（图形要 3 以上）。
*/
const GEMINI_SPARK = "M12 1.5Q13.2 10.8 22.5 12Q13.2 13.2 12 22.5Q10.8 13.2 1.5 12Q10.8 10.8 12 1.5Z";

function GeminiMark({ className }: { className: string }) {
  return (
    <svg
      data-mark="gemini"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={`inline-block h-[1em] w-[1em] shrink-0 ${className}`}
    >
      <path d={GEMINI_SPARK} fill="#3B6FD8" />
    </svg>
  );
}

/*
  Claude 那个星芒：十二道长短不一的射线，圆头，从中心放出去。路径是按角度和长度算出来写死的（12 道、每道 30° 上下错几度），
  不是从别处抄的轮廓。颜色取 Claude 的橙（`#C15F3C`）：在 `#f2ede6` 那种浅底上对比度约 3.6（图形要 3 以上），亮一档的 `#D97757` 只有约 2.7。
*/
const CLAUDE_RAYS =
  "M12 12L12.00 1.60M12 12L16.70 5.04M12 12L20.05 6.77M12 12L20.00 12.28M12 12L21.01 16.79M12 12L15.63 19.79" +
  "M12 12L12.00 21.40M12 12L8.41 19.37M12 12L3.09 16.54M12 12L3.50 12.15M12 12L3.69 6.81M12 12L7.70 5.37";

function ClaudeMark({ className }: { className: string }) {
  return (
    <svg
      data-mark="claude"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={`inline-block h-[1em] w-[1em] shrink-0 ${className}`}
    >
      <path d={CLAUDE_RAYS} fill="none" stroke="#C15F3C" strokeWidth="2.3" strokeLinecap="round" />
    </svg>
  );
}

/*
  OpenAI 那朵花（六瓣交叠的结）。颜色用 `currentColor`：跟着外面那行字的颜色走——切换按钮选中时深、没选中时浅，
  档案那一行里是正文的深色。
*/
const OPENAI_KNOT =
  "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";

function OpenAIMark() {
  return (
    <svg
      data-mark="openai"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className="inline-block h-[1em] w-[1em] shrink-0"
    >
      <path d={OPENAI_KNOT} fill="currentColor" />
    </svg>
  );
}
