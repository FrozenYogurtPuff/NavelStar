import { useState, type ReactNode } from "react";
import { conceptTitle, project, timeTitle, versionAt } from "../model";
import { liveFieldsOf, liveValueOf } from "../liveShadow";
import { useSession, type CardKind } from "../session";
import { LiveCharDiff, LiveHit } from "./liveShadowUi";
import type { AddressForm, Concept, Relation, Work } from "../types";
import { useExistenceGate } from "./ExistenceHost";
import { usePicker } from "./PickerHost";
import { VersionDiff } from "./VersionDiff";
import { VersionRail } from "./VersionRail";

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
  const session = useSession();
  /** 画着影子的时候这一段写不出去（L8b）。判据同别处——`session.liveLocked`，全仓一个。 */
  const locked = session.liveLocked;
  const aliases = card.aliases;
  /**
   * 这一段**全部的写都从这里出去**（改一格、删一条、加一条都是「把整份数组换掉」，
   * 见这个组件抬头那一段）。所以闸只要这一道——每个按钮各写一句，迟早漏一个。
   */
  const write = (next: string[]) => {
    if (locked) return;
    session.writeCardAliases(kind, id, next);
  };

  if (aliases.length === 0) {
    return (
      <div className="mt-6">
        <button
          type="button"
          onClick={() => write([""])}
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#6d6258] transition hover:border-[#c69745]"
        >
          ＋ 别名
        </button>
      </div>
    );
  }

  return (
    <div className="mt-6">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-[14px] font-medium text-[#4f4842]">
          别名
          <span className="ml-2 text-[13px] font-normal text-[#a0958a]">
            {aliases.length}
          </span>
        </div>
        <button
          type="button"
          onClick={() => write([...aliases, ""])}
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#6d6258] transition hover:border-[#c69745]"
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
              className="min-w-0 flex-1 rounded-lg border border-[#e4ddd5] bg-white px-3 py-1.5 text-[14px] text-[#3b3631] outline-none focus:border-[#c69745]"
            />
            <button
              type="button"
              aria-label={`删除别名 ${index + 1}`}
              onClick={() => write(aliases.filter((_, place) => place !== index))}
              className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#a4685c] transition hover:bg-[#f2e0da]"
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
 * 称谓 —— **只有概念卡有**（合同 §4；`cards.py` 的字段表也只给 concept `address_forms_json`）。
 *
 * 一行就是一句话：〔说话人▾〕叫〔被称呼人▾〕：〔称呼〕（〔备注〕）。
 *
 * **两头都从卡片里挑，不许自由文本 id**（合同 §4）：后端逐条校验两端「是现有 concept 或
 * null」，手打一个 id 的下场是整笔写入失败，而作者看到的只是一条存不上的称谓。
 *
 * ~~`exclude` 给自己这张卡~~ —— **不排除自己**，这一条没照设计稿 §4.2 写。设计稿自己举的例子
 * 就是「伍长当面叫沈砚『沈大人』」，而那条称谓正是写在**沈砚**这张卡上的：被称呼人就是这张卡
 * 自己。排除自己，这条例子当场表达不出来。（`RelationSection` 那里排除自己是对的——一张卡不
 * 跟自己建关系；称谓不是关系。）
 *
 * `null` 显示成「任何人」（§8.1 第 4 条）：两端本来就可空，空的意思是「不限这一头」。
 */
function AddressFormSection({
  currentWork,
  concept,
}: {
  currentWork: Work;
  concept: Concept;
}) {
  const session = useSession();
  /** 画着影子的时候这一段写不出去（L8b）。理由同 `AliasSection`。 */
  const locked = session.liveLocked;
  const openPicker = usePicker();
  const forms = concept.addressForms;
  /** 同 `AliasSection` 的 `write`：这一段全部的写都从这一道出去。 */
  const write = (next: AddressForm[]) => {
    if (locked) return;
    session.writeCardAddressForms(concept.id, next);
  };
  const replace = (index: number, change: Partial<AddressForm>) =>
    write(forms.map((one, place) => (place === index ? { ...one, ...change } : one)));
  const nameOf = (cardId: string | null) =>
    cardId === null ? "任何人" : conceptTitle(currentWork, cardId);
  const pick = (
    index: number,
    field: "speakerCardId" | "addresseeCardId",
    title: string,
  ) => {
    // 闸在**开框之前**：锁着的时候框都不该出来（账上第 0 节那张表：这一类判「框出没出来」）。
    if (locked) return;
    openPicker({
      kind: "concept",
      title,
      current: forms[index][field],
      onPick: (conceptId) => replace(index, { [field]: conceptId }),
    });
  };

  if (forms.length === 0) {
    return (
      <div className="mt-4">
        <button
          type="button"
          onClick={() =>
            write([
              { speakerCardId: null, addresseeCardId: null, form: "", note: "" },
            ])
          }
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#6d6258] transition hover:border-[#c69745]"
        >
          ＋ 称谓
        </button>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-[14px] font-medium text-[#4f4842]">
          称谓
          <span className="ml-2 text-[13px] font-normal text-[#a0958a]">
            {forms.length}
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            write([
              ...forms,
              { speakerCardId: null, addresseeCardId: null, form: "", note: "" },
            ])
          }
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1.5 text-[13px] text-[#6d6258] transition hover:border-[#c69745]"
        >
          ＋ 新增称谓
        </button>
      </div>
      <ul className="space-y-2">
        {forms.map((one, index) => {
          const empty = one.form.trim() === "";
          return (
            <li key={index} className="rounded-xl border border-[#e4ddd5] bg-white p-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-[#6d6258]">
                <button
                  type="button"
                  aria-label={`第 ${index + 1} 条称谓的说话人`}
                  onClick={() => pick(index, "speakerCardId", "谁这么叫")}
                  className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[13px] text-[#504840] transition hover:border-[#c69745]"
                >
                  {nameOf(one.speakerCardId)}
                </button>
                <span>叫</span>
                <button
                  type="button"
                  aria-label={`第 ${index + 1} 条称谓的被称呼人`}
                  onClick={() => pick(index, "addresseeCardId", "叫的是谁")}
                  className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[13px] text-[#504840] transition hover:border-[#c69745]"
                >
                  {nameOf(one.addresseeCardId)}
                </button>
                <span>：</span>
                <input
                  aria-label={`第 ${index + 1} 条称谓的称呼`}
                  readOnly={locked}
                  value={one.form}
                  onChange={(event) => replace(index, { form: event.target.value })}
                  onBlur={() => {
                    if (locked) return;
                    session.flushCardWrites();
                  }}
                  className={`min-w-0 flex-1 rounded-lg border bg-white px-3 py-1.5 text-[14px] text-[#3b3631] outline-none ${
                    empty ? "border-[#c08079]" : "border-[#e4ddd5] focus:border-[#c69745]"
                  }`}
                />
                <button
                  type="button"
                  aria-label={`删除第 ${index + 1} 条称谓`}
                  onClick={() => write(forms.filter((_, place) => place !== index))}
                  className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#a4685c] transition hover:bg-[#f2e0da]"
                >
                  删除
                </button>
              </div>
              <input
                aria-label={`第 ${index + 1} 条称谓的备注`}
                readOnly={locked}
                value={one.note}
                onChange={(event) => replace(index, { note: event.target.value })}
                onBlur={() => {
                  if (locked) return;
                  session.flushCardWrites();
                }}
                placeholder="备注（什么场合这么叫）"
                className="mt-2 w-full rounded-lg border border-[#ece5dc] bg-transparent px-3 py-1.5 text-[13px] text-[#6d6258] outline-none placeholder:text-[#b5aca2] focus:border-[#c69745]"
              />
              {empty && (
                // 空的那一行整笔都不会发出去（`writeCardAddressForms`），所以这句话不是提醒，
                // 是在说明「这一行现在存不上」。
                <p className="mt-1.5 text-[12px] text-[#a4685c]">称呼不能为空</p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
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
  const locked = session.liveLocked;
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
  const liveFields = liveFieldsOf(session.liveLayers, id);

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
        <div className="min-w-0 flex-1">{heading}</div>

        {/* On stage before what it says: the range decides whether there is
            anything to read at all. */}
        <div className="flex w-1/2 shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-xl border border-[#e0d6c9] bg-[#faf7f1] px-4 py-3 @max-[639px]:w-full">
          <span className="flex items-center gap-2.5 whitespace-nowrap">
            <span className="text-[13px] text-[#a0958a]">登场时间</span>
            <button
              type="button"
              aria-label="登场时间"
              onClick={() => {
                if (locked) return;
                pickBoundary("existsFrom", "从哪一刻起登场", card.existsFrom, "initial");
              }}
              className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[13px] text-[#504840] transition hover:border-[#c69745]"
            >
              {card.existsFrom ? timeTitle(currentWork, card.existsFrom) : "初始"}
            </button>
          </span>
          <span className="text-[#c2b6a9]">→</span>
          <span className="flex items-center gap-2.5 whitespace-nowrap">
            <span className="text-[13px] text-[#a0958a]">退场时间</span>
            <button
              type="button"
              aria-label="退场时间"
              onClick={() => {
                if (locked) return;
                pickBoundary("existsUntil", "到哪一刻退场", card.existsUntil, "forever");
              }}
              className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[13px] text-[#504840] transition hover:border-[#c69745]"
            >
              {card.existsUntil ? timeTitle(currentWork, card.existsUntil) : "结束"}
            </button>
          </span>
          {/*
            登场 / 退场那一条提议画在这一行下面：真实那两颗按钮照旧写着作品现在的样子
            （prd：真实数据不随显示改变），候选另起一行摆「前 → 后」。
            **不跳时间轴**（prd「范围细则」）：在场区间是一整条线，不是某一刻。
          */}
          {liveFields.length > 0 && (
            <LiveHit className="w-full text-[12px] leading-5 text-[#7c6f63]">
              <span data-live-existence="" className="block">
              {liveFields.map((field) => (
                <span key={field.key} className="mr-3 inline-block">
                  {field.label}
                  <span className="ml-1">
                    <LiveCharDiff before={field.before} after={field.after} oneLine />
                  </span>
                </span>
              ))}
              </span>
            </LiveHit>
          )}
        </div>
      </div>

      {/*
        别名 / 称谓：登场退场那一行之后、描述之前（合同 §4「在描述之前」）。

        **摆在时态那一段之外**，也就是不进下面 `state !== "active"` 那个三元：这两格不是时态
        字段（它们直接挂在卡上，没有 snapshot），一张此刻尚未登场的卡照样该改得动别名——把它
        们关进「此刻成立」里，作者就只能先把登场时间挪过来才能给角色起个别名。
      */}
      <AliasSection kind={kind} id={id} card={card} />
      {/* 关系卡只有别名（合同 §4；后端字段表也只给 relation `aliases`，`cards.py:170`）。 */}
      {kind === "concept" && "addressForms" in card && (
        <AddressFormSection currentWork={currentWork} concept={card} />
      )}

      {state !== "active" ? (
        /* Outside its range the card has nothing to say, so the box shuts
           rather than showing words that do not apply here. */
        <div className="mt-4 grid h-56 w-full place-items-center rounded-xl border border-dashed border-[#ded5cb] bg-[#f4f1ec] px-6 text-center">
          <div>
            <div className="text-[15px] text-[#8b8177]">
              {`此刻这个${kind === "relation" ? "关系" : "设定"}${
                state === "not-yet" ? "尚未登场" : "已经退场"
              }`}
            </div>
            <div className="mt-1.5 text-[13px] text-[#b0a498]">
              {state === "not-yet"
                ? `登场时间是「${timeTitle(currentWork, card.existsFrom)}」`
                : `退场时间是「${timeTitle(currentWork, card.existsUntil)}」`}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="relative mt-4">
            {/* Words carried forward from an earlier moment: say where they were
                written, inside the box that is showing them, and make it the way
                there. This is navigation — 「去看这一版是从哪儿来的」 — and it is
                deliberately not the 更新当前版本 button below the box, which is an
                edit. Reading and forking are different intents and get different
                controls. */}
            {inherited && (
              <button
                type="button"
                onClick={() => onView(inForce.asOf)}
                className="absolute left-4 top-4 rounded-md border border-[#e0d6c9] bg-white/85 px-2 py-1 text-[12px] text-[#8b7f72] transition hover:border-[#c69745] hover:text-[#5a5149]"
              >
                跳转到当前版本起始位置{" "}
                <span className="text-[#8b5716]">
                  {timeTitle(currentWork, inForce.asOf)}
                </span>
              </button>
            )}
            {liveText !== null && (
              /*
                候选**另铺一块**，真实那一块照旧画着作者的字。合成一块（把提议的字直接
                填进 textarea）作者会以为已经改了——而那一条还没被采纳。
              */
              <LiveHit
                className="mb-2 block w-full rounded-xl border border-dashed border-[#d8cfc4] bg-[#fbf7f0] p-4 font-serif text-[16px] leading-8 text-[#3b3631]"
              >
                {/* 换行照原样排（`markNewlines` 头上）：描述常常是好几段。 */}
                <div data-live-card-text="" className="whitespace-pre-wrap break-words">
                <div className="mb-1 font-sans text-[12px] text-[#a0958a]">
                  提议改成（{viewingId === null ? "初始" : timeTitle(currentWork, viewingId)} 这一版）
                </div>
                  <LiveCharDiff before={liveText.before} after={liveText.after} />
                </div>
              </LiveHit>
            )}
            <textarea
              aria-label="描述"
              readOnly={inherited || locked}
              value={inForce.text}
              onChange={(event) => {
                if (locked) return;
                session.writeCardText(kind, id, viewingId, event.target.value);
              }}
              className={`h-56 w-full resize-none rounded-xl border font-serif text-[19px] leading-9 outline-none ${
                inherited
                  ? // Room for the marker sitting over the corner of the box.
                    "px-5 pb-5 pt-16 border-[#e8e1d9] bg-[#f7f4ef] text-[#7b736c]"
                  : "p-5 border-[#e4ddd5] bg-white text-[#3b3631] focus:border-[#c69745]"
              }`}
            />
          </div>

          {/* Viewing a moment this card has no words of its own at, the author
              is reading an inherited version. Letting them type here would fork
              a version they never asked for — the timeline would show a change
              and the reference count would rise, and they were only looking.
              One click buys out a whole class of accidents. */}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#a0958a]">
            {inherited ? (
              <>
                <span>沿用 {timeTitle(currentWork, inForce.asOf)} 版本</span>
                <button
                  type="button"
                  onClick={() => {
                    if (locked) return;
                    session.writeCardText(kind, id, viewingId, inForce.text);
                  }}
                  className="font-medium text-[#9a5a00] hover:underline"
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
                    session.clearCardVersion(kind, id, viewingId);
                  }}
                  className="font-medium text-[#a66060] hover:underline"
                >
                  删除当前版本
                </button>
              </>
            )}
          </div>

          {own && (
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
