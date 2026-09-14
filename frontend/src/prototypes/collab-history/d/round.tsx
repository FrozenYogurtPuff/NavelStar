import { useEffect, useRef, useState } from "react";
import { ProcessSteps, RoundReply, UserBubble, type Decisions, type ProcessSegment } from "../a/round";
import { RoundShell, RoundTabs, scrollIntoPane, Sources, sourcesOf, type RoundTab } from "../c/card";
import type { ProtoRound } from "../fixture";

/**
 * 方向 D 的一轮：A 和 C 拼起来（BRIEF「D · 合体」）。
 *
 * 从上往下：C 的卡（头上「第 N 轮 · 时间」，卡与卡之间就是轮与轮的分隔）→ A 的气泡 → C 的「参考了」
 * → C 的两个页签「回复 | 过程 · N 步」。「回复」里是 A 的回复（正文 + 嵌在里面的改动卡，失败了就是
 * 失败卡）；「过程」里就是 A 那张步骤清单，A 回复上方那一行「已思考 · 查了 N 处材料」由页签替掉了。
 * 点「参考了」里的一个标签：切到「过程」、滚到那一步、高亮它。
 *
 * 零件全部 import 自 `a/`、`c/`，这里只管摆放和两份本地状态（在哪个页签、高亮哪一步）。
 *
 * 快速跳转导航条要从外面动这一轮的两件事（BRIEF「D · 快速跳转导航条」第 4 条）：落到这一轮时闪一下
 * （`flashing`），点小卡里的「过程 · N 步」时切到「过程」（`processToken`——一次点击一个新数，同一轮
 * 连点两次也切得动）。
 */
export function CombinedRound({
  entry,
  ordinal,
  decisions,
  readOnly,
  flashing = false,
  processToken = null,
}: {
  entry: ProtoRound;
  ordinal: number;
  decisions: Decisions;
  readOnly: boolean;
  flashing?: boolean;
  processToken?: number | null;
}) {
  const { round } = entry;
  const [tab, setTab] = useState<RoundTab>("reply");
  const [focusedTool, setFocusedTool] = useState<string | null>(null);
  const shellRef = useRef<HTMLElement>(null);
  const steps = round.segments.filter((segment): segment is ProcessSegment => segment.kind !== "text");
  // 没有过程的一轮（纯讨论、失败）不给「过程」页签（BRIEF 里 CONTROL 先定的第三条）。
  const hasProcess = steps.length > 0;

  useEffect(() => {
    if (processToken !== null && hasProcess) setTab("process");
  }, [processToken, hasProcess]);

  // 步骤的 id 只在一轮里唯一（存下来的轮次是按段的位置编的），所以只在这张卡里找。
  useEffect(() => {
    if (tab !== "process" || focusedTool === null) return;
    const step = shellRef.current?.querySelector<HTMLElement>(`[data-step="${focusedTool}"]`);
    if (step !== null && step !== undefined) scrollIntoPane(step);
  }, [tab, focusedTool]);

  return (
    <RoundShell ordinal={ordinal} createdAt={entry.createdAt} innerRef={shellRef} highlight={flashing}>
      <div className="mt-1.5">
        <UserBubble text={round.question} />
      </div>
      <Sources
        sources={sourcesOf(round)}
        onPick={(toolId) => {
          setTab("process");
          setFocusedTool(toolId);
        }}
      />
      {hasProcess && <RoundTabs tab={tab} steps={steps.length} onTab={setTab} />}
      <div className="mt-2.5">
        {hasProcess && tab === "process" ? (
          <ProcessSteps steps={steps} focusedToolId={focusedTool} />
        ) : (
          <RoundReply entry={entry} decisions={decisions} readOnly={readOnly} />
        )}
      </div>
    </RoundShell>
  );
}
