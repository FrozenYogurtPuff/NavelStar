/**
 * 大纲和它的详情栏共用的那几样长相。分两处各写一份，哪天改了一边，作者在大纲上看见的「时间点」小签和详情栏里的就不是同一种东西了。
 */

/** 对应时间那枚小签：琥珀底、钟。 */
export const TIME_TAG = "inline-flex min-w-0 items-center gap-1 rounded-md bg-(color:--c-f2e8d6) px-1.5 text-(color:--c-8b6c42)";

/** 对应正文那枚小签：灰青底、页。 */
export const REFS_TAG = "inline-flex min-w-0 items-center gap-1 rounded-md bg-(color:--c-e6ece9) px-1.5 text-(color:--c-4f6a64)";

/** 取自子节点的（自己没填）压淡。 */
export const DERIVED = "opacity-55";
