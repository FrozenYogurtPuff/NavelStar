import { DIFF_SIDE } from "../diff";
import { HISTORY_WORD, STATUS_WORD, type CardStatus } from "../statusWords";
import type { Fields } from "../changeList";
import type { FieldDef } from "../types";
import { CardFieldValues, FIELD_LIVE_KEY_PREFIX } from "./CardFieldValues";
import { ConceptCardLayout, MaterialCardLayout } from "./CardLayout";
import { LiveCharDiff } from "./liveShadowUi";

/**
 * 中间那一栏画**还没落库**的那张卡——用真卡片那套版式，在它之上标 diff。
 *
 * 作者 2026-09-20 两次：先是「卡片的新增是有左侧是有显示新增了条目，但是点击条目后中间
 * 不显示新增出的卡片」（`87b3e7e` 补上了这条路），再是「应该界面和正常新增界面一样，
 * 在这个基础上显示 diff，将字段插入到正确的位置」——这一份就是后者。
 *
 * ## 这一块里没有任何能写到库里的路径
 *
 * CONTROL 2026-09-20 要的是「在结构上就写不出去，不是再加一道锁」。三件事一起保证，
 * 判据也是三条（`proposed-card.test.tsx`），缺一条就漏：
 *
 * 1. **这个模块不 import `session` / `api/writes`**——拿不到笔。往下看：这里只有
 *    `markClass`、`Fields` 类型、版式件和 `LiveCharDiff`，一条通向写入链的路都没有。
 * 2. **渲染出来的那一块里一个 `input` / `textarea` / `[contenteditable]` 都没有**
 *    ——断的是「没有」，不是「有但 `disabled`」。这两件事作者看得出差别，判据也该看得出。
 * 3. 版式件（`CardLayout.tsx`）**收不到回调**，所以它自己也变不出一支笔。
 *
 * ## 取值按**字段名**，不是按标签
 *
 * `paint.after` 的类型是 `Fields = Record<string, FieldView>`，**键就是 §7.1 那张表里的
 * 字段名**（`changeList.ts:552`）。~~`87b3e7e` 里写过「反推回 `Material` 那几个字段要再
 * 写一份『标签 → 字段』对照表，那是第二份说法」~~——**那半句是错的**，当时那一版用
 * `Object.values(after)` 把键扔了才显得只剩标签。按键取就行，没有第二份表。
 *
 * ## diff 用的是同一套说法
 *
 * `before` 那一侧为空 = 整条是新建的，**只摆新值、不摆「（无）→」**——`bc3e270` 定的
 * 规矩，`415f2f3` 推广到稿子那一族（新添一章 / 新参考资料 / 新添节拍 / 加进写作守则）。
 * 这里是第六、七类，用同一套，不另起第三种长相。
 */
export function ProposedCard({
  family,
  before,
  after,
  recalled = null,
}: {
  family: "material" | "concept";
  /** 整条新建时是空的（`{}`）——那一侧一行都不摆，见抬头。 */
  before: Fields;
  after: Fields;
  /**
   * 看历史修改时（已处理的卡 ↗，fix1）那一条的结论（会话的 `liveRecalled.outcome`，调用方给）：这一张是当时新增的，不是「还没采纳」。**收的是一个字，
   * 不是会话**——这个模块不 import session（见 `proposed-card.test.tsx`「甲」）。`null` = 在预览待处理的提议。
   */
  recalled?: Exclude<CardStatus, "pending"> | null;
}) {
  const cell = (key: string) => (
    <ProposedCell
      before={before[key]?.value ?? null}
      after={after[key]?.value ?? null}
      oneLine={key !== "body" && key !== "description"}
    />
  );
  return (
    <div
      data-proposed-card=""
      data-proposed-family={family}
      // 整张是新版那一侧（这张卡还不在书里，`DIFF_SIDE.after`）：显示旧版时不画——旧版里没有它。
      className={`${DIFF_SIDE.after} rounded-xl border border-dashed border-(color:--c-a8cdb4) bg-(color:--c-f2faf4) px-8 py-7`}
    >
      <div className="mb-5 flex items-center gap-2">
        <span className="rounded bg-(color:--c-dff0e2) px-1.5 py-0.5 text-[11px] text-(color:--c-2f6b41)">
          {recalled === null ? "提议新增" : HISTORY_WORD}
        </span>
        <span className="text-[12px] text-(color:--c-6d8a77)">
          {/*
            看历史修改时「还没采纳」是反话（作者 10-29 那几句同一套口径：「历史修改 已采纳，只能看。」）。~~「已采纳，只能看。当时新增的。」~~、
            ~~「还没采纳——这一份来自 AI 的提议，不在书里」~~——CONTROL 10-30 定：不用「当时」，待处理那一句改短。
          */}
          {recalled === null ? "还没采纳，不在书里。" : `${STATUS_WORD[recalled]}，只能看。`}
        </span>
      </div>
      {family === "material" ? (
        <MaterialCardLayout
          title={<ProposedTitle>{cell("title")}</ProposedTitle>}
          useWhen={<div data-proposed-text="useWhen" className="whitespace-pre-wrap break-words text-[14px] text-(color:--c-675b50)">{cell("useWhen")}</div>}
          body={
            <div data-proposed-text="body" className="min-h-[8rem] whitespace-pre-wrap break-words rounded-xl border border-(color:--c-e4ddd5) bg-white p-5 font-serif text-[19px] leading-9 text-(color:--c-3b3631)">
              {cell("body")}
            </div>
          }
          footnote="参考资料参与检索与阅读，不会自动变成设定或故事事实。"
        />
      ) : (
        <ConceptCardLayout
          cardType={
            <span className="inline-block w-28 rounded-full bg-emerald-700/10 px-3 py-1 text-center text-[12px] font-medium text-emerald-800">
              {cell("cardType")}
            </span>
          }
          title={<ProposedTitle>{cell("title")}</ProposedTitle>}
          existsFrom={<span className="text-[13px] text-(color:--c-675b50)">{cell("existsFrom")}</span>}
          existsUntil={<span className="text-[13px] text-(color:--c-675b50)">{cell("existsUntil")}</span>}
          description={
            <div data-proposed-text="description" className="min-h-[8rem] whitespace-pre-wrap break-words rounded-xl border border-(color:--c-e4ddd5) bg-white p-5 font-serif text-[19px] leading-9 text-(color:--c-3b3631)">
              {cell("description")}
            </div>
          }
          fields={fieldKeysOf(after).length === 0 ? undefined : <ProposedFieldValues before={before} after={after} />}
        />
      )}
    </div>
  );
}

/**
 * 提议里那几格字段值（C2，CONTROL 追加第 6 条）：照真卡片上那一格画（`CardFieldValues`，同一个件），一格一行、字段名在前，整格画新的绿
 * （新建的卡 / 关系：原来那一侧没有）。
 *
 * **从判定层那几行里取**，不另查分类：`after` 里键是 `field:<字段 id>` 的那几行就是提议带的字段值，标签已经是那个分类里的字段名、值已经是
 * 选项文字，先后已经照分类的模板排好（`changeList.ts` 的 `assessCardAdd` / `assessRelationAdd`）——再按分类查一遍是第二份说法，而这一块
 * 也拿不到作品（见本文件抬头：不 import 会话）。一格都没有就整块不画（不带字段值的提议和从前一模一样）。
 *
 * 关系那一段新建那一条的绿影底下也画它（`RelationSection`），同一个件。
 */
/** 判定层那几行里字段值那几行的键（`field:<字段 id>`），照原来的先后。 */
function fieldKeysOf(after: Fields): string[] {
  return Object.keys(after).filter((key) => key.startsWith(FIELD_LIVE_KEY_PREFIX));
}

export function ProposedFieldValues({ before = {}, after }: { before?: Fields; after: Fields }) {
  const keys = fieldKeysOf(after);
  if (keys.length === 0) return null;
  const fields: FieldDef[] = keys.map((key) => ({
    id: key.slice(FIELD_LIVE_KEY_PREFIX.length),
    name: after[key].label,
    type: "text",
    options: [],
  }));
  const live = keys.map((key) => ({ key, label: after[key].label, before: before[key]?.value ?? "", after: after[key].value ?? "" }));
  return (
    <div data-proposed-fields="">
      <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">字段</div>
      <div className="rounded-xl border border-(color:--c-e4ddd5) bg-white px-4 py-3">
        <CardFieldValues fields={fields} values={{}} live={live} />
      </div>
    </div>
  );
}

/** 标题那一格的字号，照真卡片那两处（`MaterialCard` / `ConceptCard` 都是 38px 衬线）。 */
function ProposedTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="font-serif text-[38px] font-semibold leading-tight text-(color:--c-2d3733)">
      {children}
    </div>
  );
}

/**
 * 一格的前后。
 *
 * - `before` 为 `null`（整条新建，或者这一格本来就没有）：**只摆新值**，按 diff 里
 *   「加进来的那一侧」上绿底。摆一个划着删除线的「（无）」是在说「原来有个叫（无）的值，
 *   被改掉了」——那不是发生过的事（`bc3e270` 作者原话：「新增的内容不需要~(无)~，看着
 *   很丑」）。
 * - 两头都有：和详情那一框同一个 `LiveCharDiff`——正文、描述那两格按段、按句排（改得碎的那一句先红后绿、整段都碎才上下对照，
 *   作者 10-06、10-07），别的格一行字只画逐字（`oneLine`）。
 *
 * `after` 为 `null` 是「这一格这一条没提」——整格不画，不写「（无）」：提议里没说的事，
 * 屏幕上不该替它说。
 */
function ProposedCell({
  before,
  after,
  oneLine,
}: {
  before: string | null;
  after: string | null;
  oneLine: boolean;
}) {
  if (after === null) return null;
  if (before === null) {
    /*
      新建的这一张还不在书里：「前」那一侧是空的，整格新的绿。能直接改（作者 10-15 第 4 条，同别的几格走 `LiveCharDiff` 的 `editable`）。~~一块
      `markClass("added")` 的字~~——那一块认不出是哪一格、改不了。
    */
    return <LiveCharDiff before="" after={after} oneLine={oneLine} editable />;
  }
  return <LiveCharDiff before={before} after={after} oneLine={oneLine} editable />;
}
