import { CARD_HISTORY, requestItemHistory } from "../history/itemHistoryRequest";
import { type ReactNode } from "react";
import { deleteWithUndo } from "../history/deleteUndo";
import { NO_ALIASES } from "../changeList";
import { markClass } from "../diff";
import { fieldsOfCategory, isEmptyValue } from "../fieldTemplates";
import { fieldValueAt, fieldValuesAt, project, timeTitle, versionAt } from "../model";
import { liveCardOf, liveFieldsOf, liveValueOf, type LiveFaint, type LiveFieldDiff } from "../liveShadow";
import { useSession, type CardKind } from "../session";
import { HISTORY_WORD } from "../statusWords";
import { LiveCharDiff, LiveHit } from "./liveShadowUi";
import { LiveMarkdownDiff, MarkdownTextField } from "./MarkdownField";
import type { Concept, FieldDef, FieldValue, Relation, Work } from "../types";
import { FIELD_LIVE_KEY_PREFIX, fieldLiveDiffs, fieldLiveKey, LiveWholeDiff } from "./CardFieldValues";
import { useExistenceGate } from "./ExistenceHost";
import { LockToggle } from "./LockToggle";
import { OptionPicker, usesOptionPicker } from "./OptionPicker";
import { usePicker } from "./PickerHost";
import { VersionDiff } from "./VersionDiff";
import { VersionRail } from "./VersionRail";
import { ConflictInline } from "./ConflictNotices";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

/**
 * Everything below a tensed card's heading: when it is on stage, the moment
 * strip, and what it says at the moment being viewed.
 *
 * Concepts and relations render the same instance of this. The PRD asks that
 * an author "learn it once and know both" — the way to guarantee that is to
 * make divergence structurally impossible, not to remember not to diverge.
 * `project()` exists once in the model for the same reason.
 */
/**
 * 别名 —— 两种卡都有（合同 §4；后端 `concept` / `relation` 两张表都带 `aliases_json`）。
 *
 * 画法照 `RelationSection`（同一张卡上已经有的那个形状）：小标题 + 计数 + 右边一颗「＋」+
 * 列表 / 空态。作者不用学第二种样子。
 *
 * **空的时候收成一行「＋ 别名」**（§8.1 第 3 条）：多数卡没有别名，全展开会把描述挤下去。
 *
 * 增行、删行、打字**全部走同一个写法**（`session.writeCardAliases`，合并器）。混用「立即发」
 * 和「压在合并器里」会互相盖：打了一半字再点删除，后到的那笔拿的是删之前那份数组。
 */
function AliasSection({
  kind,
  id,
  card,
}: {
  kind: CardKind;
  id: string;
  card: Concept | Relation;
}) {
  // 这一页只能看（单子 order-fix-readonly-import）：判锁的那几颗按钮灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const session = useSession();
  /** 画着影子的时候这一段写不出去（L8b）。判据同别处——`session.liveLocked`，全仓一个。 */
  const locked = session.writeLocked;
  const aliases = card.aliases;
  /**
   * 这一段**全部的写都从这里出去**（改一格、删一条、加一条都是「把整份数组换掉」，
   * 见这个组件抬头那一段）。所以闸只要这一道——每个按钮各写一句，迟早漏一个。
   */
  const write = (next: string[]) => {
    if (locked) return;
    session.writeCardAliases(kind, id, next);
  };

  /*
    live 正画着改这张卡的别名（`card.fields` 的 `aliases`，E 单）：那几个输入框、删除钮、「＋ 新增别名」都不画（作者 10-15：「对应原始控件在diff
    界面中直接不显示」），一个别名一块：去掉的划掉、加的绿、没变的原样（`LiveAliases`）。按 `subject` 认这张卡，同描述那一块。
  */
  const live = liveCardOf(session.liveLayers, id);
  if (live?.aliases !== undefined) return <LiveAliases before={live.aliases.before} after={live.aliases.after} faint={live.faint} />;

  if (aliases.length === 0) {
    return (
      <div className="mt-6">
        <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改别名") : undefined}
          type="button"
          onClick={() => write([""])}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-6d6258) transition hover:border-(color:--c-c69745)"
        >
          ＋ 别名
        </button>
      </div>
    );
  }

  return (
    <div className="mt-6">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-[14px] font-medium text-(color:--c-4f4842)">
          别名
          <span className="ml-2 text-[13px] font-normal text-(color:--c-978c82)">
            {aliases.length}
          </span>
        </div>
        <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改别名") : undefined}
          type="button"
          onClick={() => write([...aliases, ""])}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-6d6258) transition hover:border-(color:--c-c69745)"
        >
          ＋ 新增别名
        </button>
      </div>
      <ul className="space-y-1.5">
        {aliases.map((alias, index) => (
          // 位置就是身份：这一栏是一个字符串数组，没有别的 id 可认。
          <li key={index} className="flex items-center gap-2">
            <input
              aria-label={`别名 ${index + 1}`}
              value={alias}
              onChange={(event) =>
                write(
                  aliases.map((one, place) =>
                    place === index ? event.target.value : one,
                  ),
                )
              }
              readOnly={locked}
              onBlur={() => {
                if (locked) return;
                session.flushCardWrites();
              }}
              className="min-w-0 flex-1 rounded-lg border border-(color:--c-e4ddd5) bg-white px-3 py-1.5 text-[14px] text-(color:--c-3b3631) outline-none focus:border-(color:--c-c69745)"
            />
            <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改别名") : undefined}
              type="button"
              aria-label={`删除别名 ${index + 1}`}
              onClick={() => write(aliases.filter((_, place) => place !== index))}
              className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-(color:--c-a4685c) transition hover:bg-(color:--c-f2e0da)"
            >
              删除
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 别名那一段画着 diff（E 单）：小标题同平时（「别名」+ 改完之后几个），下面一个别名一块——**没变的原样、去掉的划掉（红）、加的绿**，各占一块，
 * 同字段值那几格「整格换」的颜色（`markClass`）。先后照「改之前那一份」走、去掉的留在原位，加的接在后面：作者对着原来那一列看，哪一个没了、
 * 多了哪几个一眼看得出。一个都没有的那一侧写「没有别名」（同提议卡上那一行，`changeList.ts` 的 `NO_ALIASES`）。
 *
 * 钩子：外层 `data-live-aliases`，去掉 / 加的那一块各挂 `data-diff="removed" | "added"`（没变的不挂），同 `LiveCharDiff` 那一套认法。
 */
function LiveAliases({ before, after, faint }: { before: readonly string[]; after: readonly string[]; faint: boolean }) {
  const kept = new Set(after);
  const had = new Set(before);
  const blocks: { text: string; diff: "removed" | "added" | null }[] = [
    ...before.map((text) => ({ text, diff: kept.has(text) ? null : ("removed" as const) })),
    ...after.filter((text) => !had.has(text)).map((text) => ({ text, diff: "added" as const })),
  ];
  return (
    <div className="mt-6">
      <div className="mb-2 text-[14px] font-medium text-(color:--c-4f4842)">
        别名
        <span className="ml-2 text-[13px] font-normal text-(color:--c-978c82)">{after.length}</span>
      </div>
      <LiveHit className="block w-full" faint={faint}>
        <ul data-live-aliases="" className="flex flex-wrap gap-1.5 rounded-lg border border-dashed border-(color:--c-d8cfc4) bg-(color:--c-fbf7f0) px-3 py-2 text-[14px] text-(color:--c-3b3631)">
          {blocks.length === 0 && <li className="text-[13px] text-(color:--c-a0958a)">{NO_ALIASES}</li>}
          {blocks.map((block, index) => (
            // 位置就是身份（同上面那一列输入框）：别名是一串字，没有别的 id；同一个字去掉又加回来不会出现（那就是没变）。
            <li
              key={index}
              data-diff={block.diff ?? undefined}
              className={`rounded px-1.5 ${block.diff === null ? "bg-white" : markClass(block.diff, faint)}`}
            >
              {block.text}
            </li>
          ))}
        </ul>
      </LiveHit>
    </div>
  );
}

// ~~`AddressFormSection`（称谓：「〔说话人▾〕叫〔被称呼人▾〕：〔称呼〕（〔备注〕）」）~~——作者 10-06「彻底删除称谓字段」，
// 卡上、后端都没有这一格了（spec-card-categories）。

/**
 * 字段值（C2，作者 10-10）：这张卡的分类有字段时，按作者正看着的那一刻（`viewingId`，同描述那一套）一格一格显示、能改。
 *
 * - **每一格各自按那一刻取**（`fieldValueAt`，同描述快照共用 `latestVersionKey`）：同一刻里「阵营」可能是「名册被点」起改的、「境界」是
 *   这一刻自己改的，所以「沿用谁」是逐格说的，不像描述那样整块说一句。
 * - **从这一刻起改**：在某一刻改 = 写那一刻自己的一格（`writeCardFieldValues(kind, id, viewingId, …)`）；`viewingId` 为 null 改的是最初那
 *   一份。前面那几刻、最初那一份都不动。~~沿用的那一格先只读、点一下「更新当前版本」才能改（描述那一套）~~：描述只读是怕作者「只是来
 *   看看」时一敲键盘就分出一版；字段是下拉、勾选、一格短字，改它本来就是一个明确的动作，再隔一道按钮只是多点一下。改完那一格立刻变成
 *   「从这一刻起改的」，旁边就是「撤掉这一刻的改动」，改错了一下就回去。
 * - 这一刻自己写过的那一格能「撤掉这一刻的改动」（`clearCardFieldValues`，同描述的「删除当前版本」）：回到沿用前面的值。
 * - 沿用的那一格说清沿用哪一刻；点那一刻的名字跳过去（同描述框角上那颗「跳转到当前版本起始位置」——读和改是两件事）。
 * - **只画现在这个分类里的字段**：换过分类留下来的值（换回来还在）不显示。
 * - live（`session.liveLocked`）时只读，同描述；正画着的那几格（`fieldLiveDiffs`）**就在那一格自己的位置上**画「旧的划掉、新的绿」，那一格的
 *   控件和「沿用 / 从这一刻起改的」那一行都不画；没改的那几格照常画、照常是作品现在的样子（作者 10-15：「未修改的控件、字段全部正常显示，修改的
 *   内容有对应的描述或者控件复现diff，对应原始控件在diff界面中直接不显示」）。~~**另铺一块**画「旧的划掉、新的绿」（`data-live-card-fields`，
 *   「提议改这几格」），真实那几格照旧是作品现在的样子——同描述那一块「提议改成」的理由：合成一块，作者会以为已经改了~~：作者 10-15 截图说上面
 *   一块 diff、下面又是原来那一格，冗余了。认得出这是提议、不是已经改了，靠的是那一格换成了划掉 / 绿的样子（`LiveHit` 那一层），不靠另起一块。
 */
function FieldValuesSection({
  currentWork,
  kind,
  id,
  card,
  viewingId,
  onView,
}: {
  currentWork: Work;
  kind: CardKind;
  id: string;
  card: Concept | Relation;
  viewingId: string | null;
  onView: (timeId: string | null) => void;
}) {
  const session = useSession();
  const locked = session.writeLocked;
  const fields = fieldsOfCategory(currentWork.cardCategories ?? [], kind, card.type);
  if (fields.length === 0) return null;
  const values = fieldValuesAt(currentWork, card, fields, viewingId);
  const live = fieldLiveDiffs(liveFieldsOf(session.liveLayers, id));

  /** 这一段**全部的写都从这里出去**，闸只要这一道（同别名那一段）。 */
  const write = (field: FieldDef, value: FieldValue) => {
    if (locked) return;
    session.writeCardFieldValues(kind, id, viewingId, { [field.id]: value });
  };

  return (
    <div data-card-fields="" className="mt-6">
      <div className="mb-2 flex items-baseline gap-2">
        <div className="text-[14px] font-medium text-(color:--c-4f4842)">字段</div>
        <div className="text-[13px] text-(color:--c-a0958a)">
          {viewingId === null ? "最初那一份，早于全部时间点" : `「${timeTitle(currentWork, viewingId)}」这一刻：改哪一格，就从这一刻起改那一格`}
        </div>
      </div>
      <div className="space-y-3 rounded-xl border border-(color:--c-e4ddd5) bg-white px-4 py-3">
        {fields.map((field) => (
          <FieldValueRow
            key={field.id}
            currentWork={currentWork}
            card={card}
            field={field}
            value={values[field.id]}
            live={live.find((diff) => diff.key === fieldLiveKey(field.id))}
            viewingId={viewingId}
            locked={locked}
            onWrite={(value) => write(field, value)}
            onFlush={() => {
              if (locked) return;
              session.flushCardWrites();
            }}
            onClear={() => {
              if (locked || viewingId === null) return;
              session.clearCardFieldValues(kind, id, viewingId, [field.id]);
            }}
            onView={onView}
          />
        ))}
      </div>
    </div>
  );
}

/** 一格：名字、改它的那个控件、这一格的值是哪一刻写的。 */
function FieldValueRow({
  currentWork,
  card,
  field,
  value,
  live,
  viewingId,
  locked,
  onWrite,
  onFlush,
  onClear,
  onView,
}: {
  currentWork: Work;
  card: Concept | Relation;
  field: FieldDef;
  value: FieldValue;
  /** live 正画着改这一格：这一格只画前后，控件和下面那一行说「沿用谁」的话都不画（那是说控件里那个值的）。 */
  live: (LiveFieldDiff & LiveFaint) | undefined;
  viewingId: string | null;
  locked: boolean;
  onWrite: (value: FieldValue) => void;
  onFlush: () => void;
  onClear: () => void;
  onView: (timeId: string | null) => void;
}) {
  const from = fieldValueAt(currentWork, card, field.id, viewingId);
  /** 这一刻自己写的那一格（最初那一份不算「这一刻」：那是 `viewingId === null` 的时候，整块都是它自己的）。 */
  const own = viewingId !== null && from.written && from.asOf === viewingId;
  const inputClass =
    "rounded-lg border border-(color:--c-e4ddd5) bg-white px-3 py-1.5 text-[14px] text-(color:--c-3b3631) outline-none focus:border-(color:--c-c69745) read-only:bg-(color:--c-f7f4ef) disabled:bg-(color:--c-f7f4ef) disabled:text-(color:--c-7b736c)";

  const control = (() => {
    /*
      选项多过 12 个：单选、多选换成能搜的下拉框（`OptionPicker`，作者 10-21「选项多的单选、多选改成能搜的下拉框，这对所有字段都生效」），
      同节点详情那一格走同一个。门槛以内照旧是原生下拉 / 一排勾选框。
    */
    if (usesOptionPicker(field)) {
      return <OptionPicker field={field} value={value} locked={locked} label={field.name} look="card" onChange={onWrite} />;
    }
    if (field.type === "text") {
      return (
        <input
          aria-label={field.name}
          value={typeof value === "string" ? value : ""}
          readOnly={locked}
          onChange={(event) => onWrite(event.target.value)}
          onBlur={onFlush}
          className={`w-full min-w-0 ${inputClass}`}
        />
      );
    }
    if (field.type === "single") {
      return (
        <select
          aria-label={field.name}
          value={typeof value === "string" ? value : ""}
          // 下拉没有 `readOnly`：锁着就整个灰掉（同别处 live 时的下拉）。
          disabled={locked}
          onChange={(event) => onWrite(event.target.value === "" ? null : event.target.value)}
          className={`max-w-full ${inputClass}`}
        >
          <option value="">未填</option>
          {field.options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    const chosen = Array.isArray(value) ? value : [];
    return (
      <div role="group" aria-label={field.name} className="flex flex-wrap gap-x-4 gap-y-1.5 pt-1">
        {field.options.length === 0 && <span className="text-[13px] text-(color:--c-b0a498)">这一格还没有选项</span>}
        {field.options.map((option) => (
          <label key={option.id} className="flex items-center gap-1.5 text-[14px] text-(color:--c-3b3631)">
            <input
              type="checkbox"
              checked={chosen.includes(option.id)}
              disabled={locked}
              onChange={() =>
                // 按选项表的先后交出去（同后端；session 也会再排一次）。
                onWrite(
                  field.options
                    .map((one) => one.id)
                    .filter((one) => (one === option.id ? !chosen.includes(one) : chosen.includes(one))),
                )
              }
              className="accent-(color:--c-c69745)"
            />
            {option.label}
          </label>
        ))}
      </div>
    );
  })();

  return (
    <div data-card-field={field.id} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-3">
      <div className="truncate pt-1.5 text-[13px] text-(color:--c-8a7f75)" title={field.name}>
        {field.name}
      </div>
      <div className="min-w-0">
        {live !== undefined ? (
          /*
            和控件同一个高（`py-1.5` + 一行 14px + 描边，同 `inputClass`）：这一行换成 diff 时下面那几格不跳。多选那一格平时是一排勾选框，
            高矮跟着选项走，换成一行前后会矮一截——那一格的值本来就是一串选项名，一行写得下。
          */
          <div data-live-card-field={field.id} className="rounded-lg border border-dashed border-(color:--c-d8cfc4) bg-(color:--c-fbf7f0) px-3 py-1.5 text-[14px] leading-5 text-(color:--c-3b3631)">
            <LiveWholeDiff diff={live} />
          </div>
        ) : (
          control
        )}
        {live === undefined && viewingId !== null && (own || from.written) && (
          <div data-card-field-from={own ? "own" : (from.asOf ?? "")} className="mt-1 flex flex-wrap items-center gap-x-3 text-[12px] text-(color:--c-a0958a)">
            {own ? (
              <>
                {/* 同描述「更新 · 删除当前版本」那一行的样子：先一句这一格是什么，再一颗能做的事。 */}
                <span>{isEmptyValue(from.value) ? "从这一刻起清空" : "从这一刻起改的"}</span>
                <button
                  type="button"
                  onClick={onClear}
                  className="font-medium text-(color:--c-a66060) hover:underline"
                >
                  撤掉这一刻的改动
                </button>
              </>
            ) : from.asOf === null ? (
              <span>沿用最初</span>
            ) : (
              <span>
                沿用
                <button
                  type="button"
                  aria-label={`跳到「${timeTitle(currentWork, from.asOf)}」`}
                  onClick={() => onView(from.asOf)}
                  className="text-(color:--c-8b5716) hover:underline"
                >
                  「{timeTitle(currentWork, from.asOf)}」
                </button>
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 描述框多高（作者 10-15：「适当放大设定卡的文本框高度，可以滚动看完的那种，参考现在「提议改成」栏的这种高度，风格不用借鉴。」）。
 *
 * 「提议改成」那一块（上面 `LiveHit` 那一块）不定高：跟着内容长、不封顶，所以一整段描述都摊开。照它的高：文本框也**跟着内容长**
 * （`field-sizing: content`），~~定死 `h-56`（224px，五行左右就要滚）~~。两头：
 *
 * - 最矮 224px（原来那个高，短的描述框不比原来矮）；
 * - 最高窗口高的六成（`60vh`，900 高的窗口是 540px、十几行），再长就在框里滚——窗口矮时也只占六成，卡上别的格（登场退场、别名、字段、下面
 *   那一行版本说明）不被它挤出去。
 *
 * 不认 `field-sizing` 的浏览器（今天是 Safari）退回最矮那一档、照旧在框里滚：同改之前一样，不会更糟。只借高度，样子照旧是文本框自己的。
 */
const DESCRIPTION_MIN = "min-h-56";
const DESCRIPTION_HEIGHT = `${DESCRIPTION_MIN} max-h-[60vh] field-sizing-content`;

/**
 * 判定层里登场 / 退场那两格的键。`card.existence` 那一条按提议原样用 `exists_from` / `exists_until`（`changeList.ts` 的 `assessCardExistence`，
 * 屏幕上的字是「起于」「止于」）；驼峰那一种是新建卡那一族（`card.add`）用的，今天不落在这里，一起认上，免得哪一天换了写法这两头又掉进
 * 「还没有自己位置」那一行。
 */
const EXISTS_FROM_KEYS = new Set(["exists_from", "existsFrom"]);
const EXISTS_UNTIL_KEYS = new Set(["exists_until", "existsUntil"]);

/**
 * 判定层 `Fields` 里**画在别处**的那几格（`card.fields`），登场 / 退场那一行不接住它们：分类（分类那一格底下）、值（关系那条线的箭头上），E 单起
 * 还有名字（标题那一格）、别名（别名那一段）、两端和方向（关系卡抬头那张图，键是 `changeList.ts` 的 `cardFieldsFaces` 拼的 `ends` / `direction`）。
 */
const DRAWN_ELSEWHERE = new Set(["cardType", "value", "title", "aliases", "ends", "direction"]);

/**
 * 登场 / 退场那一头 live 正画着改：钮不画，那个位置上画「旧的划掉、新的绿」（整格，同字段值）。同钮一样大（`px-3 py-1.5`、13px），这一行
 * 不跳。没有这一头（`null`：从头就在 / 一直在）的那一侧照钮上的叫法写「初始」「结束」。
 */
function LiveExistence({
  side,
  diff,
  unbound,
}: {
  side: "existsFrom" | "existsUntil";
  diff: LiveFieldDiff & LiveFaint;
  unbound: string;
}) {
  return (
    <span
      data-live-existence={side}
      className="rounded-lg border border-dashed border-(color:--c-d8cfc4) bg-(color:--c-fbf7f0) px-3 py-1.5 text-[13px] text-(color:--c-504840)"
    >
      <LiveWholeDiff
        diff={{ ...diff, before: diff.before === "" ? unbound : diff.before, after: diff.after === "" ? unbound : diff.after }}
      />
    </span>
  );
}

/**
 * 卡此刻不在场时虚线框里那个时间点（作者 11-14：「登场时间是「…」。这个「」中的时间应该能够点击，点击的话直接跳转到这个时间点的版本去看。同理也要处理
 * 已经退场的条目，点击「」中内容转回最后一个版本。」，单子 order-history-tabs-item-filter 末节「补」）。
 * - 点了把「此刻」移到那一刻：走 `onView`——卡上递进来的就是 `session.setWorldTimeId`，和版本轴上点一个时间点、时间轴上点一张卡是同一个动作
 *   （只换正在看的那一刻，不写作品）。卡照旧开着，那一刻卡在场（`model.ts` `standingAt`：在场区间两头都算在场），虚线框换成那一刻的描述。
 * - 尚未登场 → 登场那一刻；已经退场 → 退场那一刻，也就是这张卡最后一版所在的那一刻。
 * - 时间点找不到（被删了、起止为空）不做成可点：照旧只写名字（`timeTitle` 的「未知时点」/「初始」）。
 */
function BoundaryMoment({
  currentWork,
  side,
  timeId,
  onView,
}: {
  currentWork: Work;
  side: "from" | "until";
  timeId: string | null;
  onView: (timeId: string | null) => void;
}) {
  const title = timeTitle(currentWork, timeId);
  const reachable = timeId !== null && currentWork.timeNodes.some((node) => node.id === timeId && node.kind === "point");
  if (!reachable) return <>{title}</>;
  return (
    <button
      type="button"
      data-existence-jump={side}
      title={`跳转到「${title}」`}
      onClick={() => onView(timeId)}
      className="rounded-sm text-(color:--c-8b5716) underline-offset-2 transition hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {title}
    </button>
  );
}

export function TensedEditor({
  currentWork,
  kind,
  id,
  card,
  viewingId,
  nowId,
  onView,
  heading,
}: {
  currentWork: Work;
  kind: CardKind;
  id: string;
  /**
   * ~~`Tensed`~~ —— 放宽成两种卡本身（设计稿二 §4.1）：别名挂在 `Concept` / `Relation` 上，
   * 不在 `Tensed` 上。按已有的 `kind` 分岔，不新开一个参数。
   */
  card: Concept | Relation;
  viewingId: string | null;
  nowId: string | null;
  onView: (timeId: string | null) => void;
  /** The card's own top matter, which differs between a concept and a relation. */
  heading: ReactNode;
}) {
  const session = useSession();
  const existenceGate = useExistenceGate();
  const openPicker = usePicker();
  /** 画着影子的时候这张卡写不出去（L7）。判据同世界观页别处——`session.liveLocked`。 */
  const locked = session.writeLocked;
  /**
   * 这张卡上正画着的两样：
   *
   * - `liveValueOf`：`card.description` 那一类，一整块描述的前后对照；
   * - `liveFieldsOf`：`card.existence` 那一类，登场 / 退场那两格的前后。
   *
   * 两样都**按 `subject` 认这张卡**：世界观页上同时只开一张，但侧栏那一条可能说的是
   * 另一张——认不住就会把别的卡的 diff 画在这一张上。
   *
   * 描述那一份画的是**提议说的那一刻**那一版：跳过来的时候 `worldTimeId` 已经落成了
   * `place.worldTimeId`（`session.tsx` 那一段），所以这里的 `viewingId` 就是那一刻，
   * 不必也不该在这一层再挑一次时刻。
   */
  const liveText = liveValueOf(session.liveLayers, id);
  /*
    分类（`cardType`）、关系的值（`value`）不画在这一行：它们画在**平时显示它们的地方**（分类那一格底下、关系那条线的箭头上），这一行只说登场 /
    退场（作者 10-06，order-fe-card-categories「列表只画它显示的字段」那一条的同一个道理）。字段值那几格（`field:` 开头，C2）同理，画在
    下面字段那一块里（`FieldValuesSection`）。
  */
  const liveFields = liveFieldsOf(session.liveLayers, id).filter(
    (one) => !DRAWN_ELSEWHERE.has(one.key) && !one.key.startsWith(FIELD_LIVE_KEY_PREFIX),
  );
  /*
    登场 / 退场那两头各在自己那颗钮的位置上画（作者 10-15：「对应原始控件在diff界面中直接不显示」）：改了的那一头只画前后，没改的那一头照常
    是钮。~~两颗钮照旧、这一行下面另起一行摆「前 → 后」~~。
  */
  const liveFrom = liveFields.find((one) => EXISTS_FROM_KEYS.has(one.key));
  const liveUntil = liveFields.find((one) => EXISTS_UNTIL_KEYS.has(one.key));
  /*
    这张卡上**还没有自己位置**的那几格，先照旧在这一行下面另起一行画——宁可暂时多画一处，也不让一格改动悄悄不见。~~将来的改名、别名：be 加那两类
    提议时，给它们各自在标题那一格、别名那一段的位置上画~~——E 单（10-15）画上了：名字在标题那一格（`VariantA.tsx` 的 `ConceptCard`，
    `data-live-card-title`）、别名在别名那一段（`LiveAliases`）、两端和方向在关系卡抬头那张图上（`RelationCard`），这里不再接住它们
    （`DRAWN_ELSEWHERE`）。今天的几类提议走不到这一支。
  */
  const liveOthers = liveFields.filter((one) => one !== liveFrom && one !== liveUntil);
  /*
    描述正画着 diff：那一块就画在文本框的位置上，文本框、它角上那颗「跳转到当前版本起始位置」、下面说这一版是哪一版的那一行（「这是初始版本，
    早于全部时间点。」「沿用 … 版本」「更新 · 删除当前版本」）、「对照上一版」那一块都不画——那几样说的都是文本框里那一版（作者 10-15：「对应
    原始控件在diff界面中直接不显示。也就是对应图里的情况的话，删去下面的文本框」）。说 diff 那一版的是 diff 那一块自己的抬头（「提议改成（…
    这一版）」），照留。
  */
  const describing = liveText !== null;

  const inForce = versionAt(currentWork, card, viewingId);
  const own = viewingId !== null && viewingId in card.snapshots;
  // 初始 is always the card's own words, so it is never inherited.
  const inherited = viewingId !== null && !own;
  const state = project(currentWork, card, viewingId).state;

  const pickBoundary = (
    field: "existsFrom" | "existsUntil",
    title: string,
    current: string | null,
    unbound: "initial" | "forever",
  ) =>
    openPicker({
      kind: "time",
      title,
      current,
      unbound,
      // 落点一：作者自己在这张卡上改。不直接写下去——收窄区间会让区间外的版本
      // 当场读不到，那道门先去问一句会有几份，有代价才拦。变更清单里的「采纳」
      // 走的是同一道门（`VariantAWrite` 的 `applyToWork`）：作者按采纳和自己
      // 来点这颗按钮，后果一模一样，不该只有一条路上有话说。
      onPick: (picked) => {
        void existenceGate(kind, id, { [field]: picked });
      },
    });

  return (
    <>
      {/* The rail sits above everything, including the card's own name: it is
          the lens the rest of the card is read through, not a field on it. */}
      <VersionRail
        currentWork={currentWork}
        card={card}
        viewingId={viewingId}
        nowId={nowId}
        onView={onView}
        lockCardId={id}
      />

      {/* The name and the stretch it exists for read as one statement — 「沈砚，
          自始至终」 — so they share a line. The row is built here rather than
          asked of the caller: a concept heading and a relation heading differ,
          and neither should have to know where the range goes. Bottom-aligned,
          so the range sits beside the title itself rather than the tag above
          it. */}
      {/* 世界观那一块被挤窄时（`paneFit.ts`，按那一块的宽度、不按窗口）标题和登场 / 退场那一格上下排，那一格整行宽——并排挤在
          半边里，「登场时间」被拆成一字一行。 */}
      <div className="mt-7 flex items-end gap-6 @max-[639px]:flex-col @max-[639px]:items-stretch @max-[639px]:gap-4">
        {/*
          锁定（作者 10-21）：整张卡的锁（同列表那一行那一颗），标题右边；锁着一直显示，没锁时指到抬头这一块才显。
        */}
        <div className="group/head flex min-w-0 flex-1 items-start gap-2">
          <div className="min-w-0 flex-1">{heading}</div>
          <LockToggle target={{ kind: "card", id }} reveal="group-hover/head:opacity-60" className="mt-1" />
        </div>

        {/* On stage before what it says: the range decides whether there is
            anything to read at all. */}
        <div className="flex w-1/2 shrink-0 flex-col gap-1.5 @max-[639px]:w-full">
        {/*
          这张卡在各份历史存档里的样子（单 31 第二步 ③）：打开历史面板、右边直接摆这张卡的历史，从那里「只拿回这一版」。
          摆在登场 / 退场那一格上面、靠右，和左边标题上头那一行小签一样高。~~标题那一行里（UIPOLISH 7）~~：占了标题的宽，关系卡「沈砚 → 程录事」被挤成两行
          （12-23 整门槛 `relation-value-inline` 红出来的）。~~上面那块时间轨的框底下另起一行（`-mt-1 mb-2`）~~：贴着那块框的下边，像是那块框的一部分。
        */}
        <button
          type="button"
          data-card-history={id}
          onClick={() => requestItemHistory(kind, id)}
          className="self-end whitespace-nowrap text-[12px] leading-5 text-(color:--c-8b5716) underline-offset-2 hover:underline"
        >
          {CARD_HISTORY}
        </button>
        <div
          data-existence-row=""
          className="flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-xl border border-(color:--c-e0d6c9) bg-(color:--c-faf7f1) px-4 py-3"
        >
          <span className="flex items-center gap-2.5 whitespace-nowrap">
            <span className="text-[13px] text-(color:--c-8d8277)">登场时间</span>
            {liveFrom !== undefined ? (
              <LiveExistence side="existsFrom" diff={liveFrom} unbound="初始" />
            ) : (
              <button
                type="button"
                aria-label="登场时间"
                onClick={() => {
                  if (locked) return;
                  pickBoundary("existsFrom", "从哪一刻起登场", card.existsFrom, "initial");
                }}
                className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[13px] text-(color:--c-504840) transition hover:border-(color:--c-c69745)"
              >
                {card.existsFrom ? timeTitle(currentWork, card.existsFrom) : "初始"}
              </button>
            )}
          </span>
          <span className="text-(color:--c-8d8277)">→</span>
          <span className="flex items-center gap-2.5 whitespace-nowrap">
            <span className="text-[13px] text-(color:--c-8d8277)">退场时间</span>
            {liveUntil !== undefined ? (
              <LiveExistence side="existsUntil" diff={liveUntil} unbound="结束" />
            ) : (
              <button
                type="button"
                aria-label="退场时间"
                onClick={() => {
                  if (locked) return;
                  pickBoundary("existsUntil", "到哪一刻退场", card.existsUntil, "forever");
                }}
                className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[13px] text-(color:--c-504840) transition hover:border-(color:--c-c69745)"
              >
                {card.existsUntil ? timeTitle(currentWork, card.existsUntil) : "结束"}
              </button>
            )}
          </span>
          {/*
            ~~登场 / 退场那一条提议画在这一行下面：真实那两颗按钮照旧写着作品现在的样子（prd：真实数据不随显示改变），候选另起一行摆「前 → 后」~~
            ——作者 10-15 起画在那两颗钮的位置上（上面 `LiveExistence`）。真实数据照旧不随显示改变：钮不画只是不画，作品里那两格没动。
            **不跳时间轴**（prd「范围细则」）：在场区间是一整条线，不是某一刻。这一行下面只剩还没有自己位置的那几格（`liveOthers`）。
          */}
          {liveOthers.length > 0 && (
            <LiveHit className="w-full text-[12px] leading-5 text-(color:--c-7c6f63)" faint={liveOthers.every((field) => field.faint)}>
              <span data-live-card-other="" className="block">
              {liveOthers.map((field) => (
                <span key={field.key} className="mr-3 inline-block">
                  {field.label}
                  <span className="ml-1">
                    <LiveCharDiff before={field.before} after={field.after} oneLine editable />
                  </span>
                </span>
              ))}
              </span>
            </LiveHit>
          )}
        </div>
        </div>
      </div>

      {/*
        别名：登场退场那一行之后、描述之前（合同 §4「在描述之前」）。~~称谓~~ 10-06 删了。

        **摆在时态那一段之外**，也就是不进下面 `state !== "active"` 那个三元：这两格不是时态
        字段（它们直接挂在卡上，没有 snapshot），一张此刻尚未登场的卡照样该改得动别名——把它
        们关进「此刻成立」里，作者就只能先把登场时间挪过来才能给角色起个别名。
      */}
      <AliasSection kind={kind} id={id} card={card} />

      {state !== "active" ? (
        /* Outside its range the card has nothing to say, so the box shuts
           rather than showing words that do not apply here. */
        <div className="mt-4 grid h-56 w-full place-items-center rounded-xl border border-dashed border-(color:--c-ded5cb) bg-(color:--c-f4f1ec) px-6 text-center">
          <div>
            <div className="text-[15px] text-(color:--c-8b8177)">
              {`此刻这个${kind === "relation" ? "关系" : "设定"}${
                state === "not-yet" ? "尚未登场" : "已经退场"
              }`}
            </div>
            <div className="mt-1.5 text-[13px] text-(color:--c-b0a498)">
              {state === "not-yet" ? "登场时间是「" : "退场时间是「"}
              <BoundaryMoment
                currentWork={currentWork}
                side={state === "not-yet" ? "from" : "until"}
                timeId={state === "not-yet" ? card.existsFrom : card.existsUntil}
                onView={onView}
              />
              」
            </div>
          </div>
        </div>
      ) : (
        <>
          {/*
            字段值（C2）：别名之后、描述之前。和描述一样按此刻读写，所以关在「此刻成立」这一支里——此刻还没登场 / 已经退场的卡没有此刻的
            值可说（同描述那一块整个关上）。摆在描述前面：几格短的状态（阵营、境界）先看见，长段描述在后。
          */}
          <FieldValuesSection
            currentWork={currentWork}
            kind={kind}
            id={id}
            card={card}
            viewingId={viewingId}
            onView={onView}
          />
          <div className="relative mt-4">
            {/* Words carried forward from an earlier moment: say where they were
                written, inside the box that is showing them, and make it the way
                there. This is navigation — 「去看这一版是从哪儿来的」 — and it is
                deliberately not the 更新当前版本 button below the box, which is an
                edit. Reading and forking are different intents and get different
                controls. */}
            {inherited && !describing && (
              <button
                type="button"
                onClick={() => onView(inForce.asOf)}
                className="absolute left-4 top-4 rounded-md border border-(color:--c-e0d6c9) bg-white/85 px-2 py-1 text-[12px] text-(color:--c-8b7f72) transition hover:border-(color:--c-c69745) hover:text-(color:--c-5a5149)"
              >
                跳转到当前版本起始位置{" "}
                <span className="text-(color:--c-8b5716)">
                  {timeTitle(currentWork, inForce.asOf)}
                </span>
              </button>
            )}
            {/* 这一刻的描述保存时撞上了别处的修改（BASECHECK）：原地说一句，两颗钮同横条那一行。 */}
            <ConflictInline cell={`cardText:${kind}:${id}:${viewingId ?? ""}`} className="mb-2" />
            {liveText !== null ? (
              /*
                ~~候选**另铺一块**，真实那一块照旧画着作者的字~~——作者 10-15：「现在上面有diff细节，下面又有之前的原文，冗余了……删去下面的
                文本框。」diff 那一块画在**文本框的位置上**，文本框不画。提议的字照旧不进文本框（合成一块作者会以为已经改了——那一条还没被采纳）：
                认得出是提议，靠这一块虚线框、抬头那句「提议改成」和红删绿增，不靠旁边留着原文。最矮同文本框最矮那一档（`DESCRIPTION_MIN`），
                进出 live 时下面那几样不往上缩；长了照旧跟着内容长、不封顶（作者要看全的就是这一块，`landing.ts` 落到第一处改动上也按整页滚）。
              */
              <LiveHit
                faint={liveText.faint}
                className={`block w-full rounded-xl border border-dashed border-(color:--c-d8cfc4) bg-(color:--c-fbf7f0) p-4 font-serif text-[16px] leading-8 text-(color:--c-3b3631) ${DESCRIPTION_MIN}`}
              >
                {/* 换行照原样排（`markNewlines` 头上）：描述常常是好几段。 */}
                <div data-live-card-text="" className="whitespace-pre-wrap break-words">
                <div className="mb-1 font-sans text-[12px] text-(color:--c-a0958a)">
                  {/* 已处理的卡 ↗ 进来看历史修改（作者 10-29，`session.liveRecalled`）：不是「提议改成」，是「历史修改 · 改成」/「历史修改 · 提议改成」（~~当时改成 / 当时提议改成~~，作者 10-29 嫌绕口）。 */}
                  {session.liveRecalled === null ? "提议改成" : `${HISTORY_WORD} · ${session.liveRecalled.outcome === "adopted" ? "改成" : "提议改成"}`}（
                  {viewingId === null ? "初始" : timeTitle(currentWork, viewingId)} 这一版）
                </div>
                  <LiveMarkdownDiff before={liveText.before} after={liveText.after} label="描述" />
                </div>
              </LiveHit>
            ) : (
              /* 认出是 Markdown 就画出来，点「编辑」或点在上面换回这个输入框（MDFIELDS，作者 11-22）。沿用别的时间点那一版（`inherited`）照旧改不动。 */
              <MarkdownTextField
                text={inForce.text}
                label="描述"
                editable={!inherited && !locked}
                boxClassName={`${DESCRIPTION_MIN} max-h-[60vh] w-full rounded-xl border font-serif text-[19px] leading-9 ${
                  inherited
                    ? "px-5 pb-5 pt-16 border-(color:--c-e8e1d9) bg-(color:--c-f7f4ef) text-(color:--c-7b736c)"
                    : "p-5 pr-16 border-(color:--c-e4ddd5) bg-white text-(color:--c-3b3631)"
                }`}
                renderEditor={({ autoFocus, onLeave }) => (
                  <textarea
                    aria-label="描述"
                    autoFocus={autoFocus}
                    readOnly={inherited || locked}
                    value={inForce.text}
                    onChange={(event) => {
                      if (locked) return;
                      session.writeCardText(kind, id, viewingId, event.target.value);
                    }}
                    onBlur={onLeave}
                    className={`${DESCRIPTION_HEIGHT} w-full resize-none rounded-xl border font-serif text-[19px] leading-9 outline-none ${
                      inherited
                        ? // Room for the marker sitting over the corner of the box.
                          "px-5 pb-5 pt-16 border-(color:--c-e8e1d9) bg-(color:--c-f7f4ef) text-(color:--c-7b736c)"
                        : "p-5 border-(color:--c-e4ddd5) bg-white text-(color:--c-3b3631) focus:border-(color:--c-c69745)"
                    }`}
                  />
                )}
              />
            )}
          </div>

          {/* Viewing a moment this card has no words of its own at, the author
              is reading an inherited version. Letting them type here would fork
              a version they never asked for — the timeline would show a change
              and the reference count would rise, and they were only looking.
              One click buys out a whole class of accidents. */}
          {!describing && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-(color:--c-978c82)">
            {inherited ? (
              <>
                <span>沿用 {timeTitle(currentWork, inForce.asOf)} 版本</span>
                <button
                  type="button"
                  onClick={() => {
                    if (locked) return;
                    session.writeCardText(kind, id, viewingId, inForce.text);
                  }}
                  className="font-medium text-(color:--c-9a5a00) hover:underline"
                >
                  更新当前版本
                </button>
              </>
            ) : viewingId === null ? (
              <span>这是初始版本，早于全部时间点。</span>
            ) : (
              <>
                {/* Same shape as the inherited row above: a plain word saying
                    what this moment is, then the one thing you can do about it
                    picked out in weight. */}
                <span>更新</span>
                <button
                  type="button"
                  onClick={() => {
                    if (locked) return;
                    const moment = session.planWork.timeNodes.find((one) => one.id === viewingId)?.title ?? "这一刻";
                    deleteWithUndo(`${moment}那一版`, (option) => {
                      session.clearCardVersion(kind, id, viewingId, option);
                      return true;
                    });
                  }}
                  className="font-medium text-(color:--c-a66060) hover:underline"
                >
                  删除当前版本
                </button>
              </>
            )}
          </div>
          )}

          {own && !describing && (
            <VersionDiff
              currentWork={currentWork}
              card={card}
              viewingId={viewingId}
            />
          )}
        </>
      )}
    </>
  );
}
