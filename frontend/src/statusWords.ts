/**
 * 一条提议此刻是哪一档、在屏幕上怎么说——**一张表**：提议卡首行第一个 badge（`ChangeListPanel` 的 `CardFrame`）、合成那一行的状态句、
 * live 胶囊上那一句都读它（作者 2026-09-23 / 09-24：~~待你处理~~ → 待处理，~~已放弃~~ → 已拒绝，用不上的是「失败」；胶囊上
 * ~~「在侧栏里看」~~ 也改说「失败」）。
 *
 * 放在一个不带任何依赖的文件里：`liveMode.ts` 是纯状态机，不该为了一张词表去引一个组件文件。
 *
 * `failed` 是显示层的一档，后端没有这个状态（仍是 `pending`）：判「找不到 / 认不出」、主界面上也定位不住的待处理（`changeList.ts` 的
 * `failedProposals`）。
 */
export type CardStatus = "pending" | "failed" | "adopted" | "rejected" | "superseded" | "stale" | "reverted";

/**
 * 已处理的卡 ↗ 进 live、看它采纳 / 提出那时候的改动（作者 10-29）：屏幕上叫「历史修改」（作者 10-29：「正在看这一条当时的改动太拗口了：正在查看历史修改 即可」）。
 * 协作栏顶上那一条、胶囊、卡头 ↗ 的悬停、正文抬头下面那一行、设定卡描述那一块的小标题都读它。
 */
export const HISTORY_WORD = "历史修改";

export const STATUS_WORD: Readonly<Record<CardStatus, string>> = {
  pending: "待处理",
  failed: "失败",
  adopted: "已采纳",
  rejected: "已拒绝",
  // 被同组另一版顶掉的：卡上标签后面一颗「看那一版」指过去。
  superseded: "已作废",
  stale: "已过期",
  // 作者 2026-09-23「撤销后可以再应用」之后撤回就回到待处理；这一档只剩那之前撤回的老条目（库里还是 `reverted`，不迁）。
  reverted: "已撤回",
};

/**
 * 每一档那颗**墨点的颜色**——**一张表**，用墨点的地方都读它：合成卡里一条一行右端那颗（`ChangeListPanel` 的 `CollectionLines`）、
 * live 面板那张紧凑列表（`LiveProgressCard`）。那一行的淡底色也从这里取（`inkTint`，作者 2026-09-28：「颜色和现在墨点颜色一致，但是加
 * 一定透明度，淡色的背景即可」）——墨点改色，底色自动跟。
 *
 * 写的是色值、不是 Tailwind 类名：淡底要拿同一个色值加透明度，类名拼不出来（运行时拼的 `bg-[…]` Tailwind 扫不到）。
 * ~~`STATUS_DOT`（`ChangeListPanel`，一张 `bg-[#…]` 类名表）~~ 是它替下来的。
 *
 * 颜色（作者 2026-09-28：「修改现在墨点和对应背景的颜色：已采纳变成灰绿色，已拒绝变成深灰色，已撤销变成灰红色，待处理变成较明亮的绿灯色」）：
 *
 * - 待处理 `#22c55e`：红绿灯那种绿，亮、饱和（hsl 142° 71% 45%）。~~`#d4a04c` 琥珀~~。
 * - 已采纳 `#8da394`：灰绿，饱和度压到 11%、亮度 60%——和待处理同一个色相，靠饱和度和明暗分开，一眼看得出「已经落定了」。~~`#7fa98a`~~。
 * - 已拒绝 `#5f5a55`：深灰，带一点这一版的暖。~~`#b5aca2` 浅灰~~。
 * - 已撤回（作者说的「已撤销」；只剩 09-23 之前撤回的老条目）`#9e6f6b`：灰红（hsl 5° 21% 52%），比「失败」那一档暗、灰。~~`#cdc5bb`~~。
 * - 失败 `#c98579`（hsl 9° 43% 63%）、已作废 / 已过期 `#cdc5bb`：作者没点名，照旧。
 */
export const STATUS_INK: Readonly<Record<CardStatus, string>> = {
  pending: "#22c55e",
  failed: "#c98579",
  adopted: "#8da394",
  rejected: "#5f5a55",
  superseded: "#cdc5bb",
  stale: "#cdc5bb",
  reverted: "#9e6f6b",
};

/**
 * 合成卡里一行的淡底：墨点色的这么多成（平时 / 悬停）。**平时 0.14**：底色退到卡面（`#faf7f1`）上只剩一层淡色，灰字（`#81766d`）照样
 * 读得清；**悬停 0.24**：同一个颜色深一档，不另叠一层灰——叠灰的话暖色那几档会糊成土色。
 */
export const LINE_TINT = 0.14;
export const LINE_TINT_HOVER = 0.24;

/**
 * 这一族颜色在眼前这一套主题里的样子（主题第 2 段）：JS 里拿色值取通道、加透明度、混白、压黑，换成 `var()` 就算不出来（第 1 段没收进调色板，
 * `themeColors.test.ts` 的名单），所以先按主题的规则换好色值再算。默认主题原样返回同一个字串（一个像素不变）。画它们的组件要跟着主题重画
 * （`useThemeChoice()`，各处写着）。
 *
 * 换法由 `theme/apply.ts` 开页时登记进来（`setInkMapper`），这一份不 import 主题那一套：e2e 在 node 里直接读 `STATUS_INK`（`round-mark-icons.spec.ts`），
 * 牵进外观设置、调色板原文（`index.css?raw`）那一串它加载不了。没登记（单元测试）就是原样。
 */
let inkMapper: (key: string) => string = (key) => (key.startsWith("#") ? key : `#${key}`);

export function setInkMapper(mapper: (key: string) => string): void {
  inkMapper = mapper;
}

/** 某一种颜色（`#rrggbb` 或不带 `#` 的六位）按眼前的主题换成的样子，`#rrggbb`。 */
export function themedInk(hex: string): string {
  return inkMapper(hex);
}

/** 这一档墨点色（按眼前的主题）。 */
export function statusInk(status: CardStatus): string {
  return themedInk(STATUS_INK[status]);
}

/** 这一档墨点色加透明度（`rgba(…)`）。 */
export function inkTint(status: CardStatus, alpha: number): string {
  const hex = statusInk(status);
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${alpha})`;
}

const channelsOf = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const inkChannels = (status: CardStatus) => channelsOf(statusInk(status));

/**
 * 这一档墨点色按 `share` 混进白底，**不透明**（`rgb(…)`）：和 `inkTint` 叠在白底上是同一个颜色，只是先合成好。给浮在正文上的东西用
 * （live 胶囊）——半透明的底会透出底下的正文。
 */
export function inkWash(status: CardStatus, share: number): string {
  // 「白底」是眼前这一套的白（深色主题里是深色的卡面），默认主题就是 255。
  const paper = channelsOf(themedInk("ffffff"));
  const [r, g, b] = inkChannels(status).map((one, at) => Math.round(paper[at] * (1 - share) + one * share));
  return `rgb(${r}, ${g}, ${b})`;
}

/** 这一档墨点色往黑里压 `share`（`rgb(…)`）：给实心的、上面摆白字的东西用，墨点色本身太浅，白字读不清。 */
export function inkShade(status: CardStatus, share: number): string {
  const [r, g, b] = inkChannels(status).map((one) => Math.round(one * (1 - share)));
  return `rgb(${r}, ${g}, ${b})`;
}
