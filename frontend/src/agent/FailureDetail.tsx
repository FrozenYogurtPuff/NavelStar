/**
 * 一轮失败的原文（作者 10-21 转来的使用意见第 5 条：「出错时把原因说成人话」）：界面上先说人话（`ChatFailure.message`），服务商 / 后端 / 校验器
 * 说的那一行收在「详情」里，点开才看得到，方便作者截图给我们。没有原文就什么都不画。
 */
export function FailureDetail({ detail }: { detail: string | null | undefined }) {
  if (detail === null || detail === undefined || detail === "") return null;
  return (
    <details data-failure-detail="" className="mt-1 text-[11px] leading-4 text-(color:--c-a0958a)">
      <summary className="cursor-pointer select-none">详情</summary>
      <pre className="mt-1 whitespace-pre-wrap break-all font-mono">{detail}</pre>
    </details>
  );
}
