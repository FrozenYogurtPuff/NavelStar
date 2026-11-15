import type { Session } from "../session";

/**
 * 落到那张卡、那一刻：世界观页的「设定」那一栏，按卡的种类选「概念 / 关系」那一档，再选中它，「此刻」移到这个时间点（`setWorldTimeId`——版本轴上
 * 点一个时间点、卡上点「登场时间是「…」」那一下同一个动作），换到世界观页。时间轴页时间点详情那三组、正文的本章总览「设定卡 · 在这一刻」那一段
 * （单子 order-chapter-overview）点一行都走这里，同一条去法。
 *
 * 同创作页上下文清单的 `jumpToCard`（`VariantAWrite.tsx`）。~~关系卡只设时刻、切页~~：没设 `relationId` / `settingView`，点了落不到那张关系卡
 * （fe 浮窗卡片化设计里顺带查出来的，作者 09-29 同意修）。~~设定卡只设 `conceptId`~~ 也是同一个洞，只是平常看不出来：作者上次停在「资料」那一栏、
 * 或者「关系 / 此刻」那一档，主栏就不是这张设定卡。
 */
export function openCardAt(
  session: Pick<Session, "setWorldPane" | "setSettingView" | "setRelationId" | "setConceptId" | "setWorldTimeId" | "setSurface">,
  card: { kind: "concept" | "relation"; id: string },
  timePointId: string,
): void {
  session.setWorldPane("setting");
  if (card.kind === "relation") {
    session.setSettingView("relation");
    session.setRelationId(card.id);
  } else {
    session.setSettingView("concept");
    session.setConceptId(card.id);
  }
  session.setWorldTimeId(timePointId);
  session.setSurface("world");
}
