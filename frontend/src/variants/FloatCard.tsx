import { memo, useState, type ReactNode } from "react";
import { useAppearance } from "../appearance";
import {
  CARD_KINDS,
  backlinks,
  cardGlyph,
  cardTitle,
  cardTypeLabel,
  cardsOfKind,
  refKey,
  resolveCard,
  type CardRef,
  type CardSource,
  type FieldValue,
  type ResolvedCard,
  type ResolvedField,
} from "../cardTemplates";
import { useFloatBackDepth, type FloatTab } from "../floatLayout";
import { manuscriptParagraphRanges } from "../manuscript";
import { standingAt, timeTitle, versionAt } from "../model";
import { manuscriptLook } from "../PlainTextManuscript";
import type { Tensed, Work } from "../types";
import { Glyph } from "../ui";
import { VersionRail } from "./VersionRail";

/**
 * 浮窗标签页里的那张卡——**只读渲染器**（设计 `docs/float-cards-design.md` §2、§4、§5；这一单是 F1）。
 *
 * 只画 `cardTemplates.ts` 交出来的 `ResolvedCard`：一个通用的格子渲染器按 `FieldValue.type` 分支，外加两个专用的——章节正文
 * （这一版是只读的段落，F4 换成 `PlainTextManuscript`）和设定 / 关系卡「按时刻的描述」（复用 `VersionRail`，时刻是**这张卡自己的**，
 * 不读、不改世界观页全局的 `worldTimeId`）。卡片底部固定两段「链到」「被链到」，由这里统一画，模板只交 `links()`。
 *
 * 一格都不写：这一版没有输入框。作者 09-29（设计 §12）：浮窗以只显示为主，只有每张卡最核心的那一格正文能改（F3′）；标题、类型、
 * 颜色、时间这些一直只读，所以画成文字、色点，不画成像能改的样子。点链接 = 在本标签页打开那张卡（`onOpen`），顶上一颗「←」退回上一张。
 */

/** 一组链接超过这么多条先收起（设计 §2.4）。 */
export const LINK_GROUP_FOLD = 8;

export function FloatTabBody({
  tab,
  source,
  onOpen,
  onBack,
  onCloseTab,
}: {
  tab: FloatTab;
  source: CardSource;
  /** 在这个标签页里打开这张卡（`null` = 换回空白标签页）。 */
  onOpen: (card: CardRef | null) => void;
  onBack: () => void;
  onCloseTab: () => void;
}) {
  const depth = useFloatBackDepth(tab.id);
  const resolved = tab.card === null ? null : resolveCard(source, tab.card);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div data-float-card-bar="" className="flex h-7 shrink-0 items-center gap-1 border-b border-[#efe8df] px-1.5">
        <button
          type="button"
          aria-label="后退"
          title="后退"
          disabled={depth === 0}
          onClick={onBack}
          className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[14px] text-[#8d8277] enabled:hover:bg-[#efe8df] enabled:hover:text-[#4d4742] disabled:text-[#d8cfc4]"
        >
          <Glyph name="back" />
        </button>
        {tab.card !== null && (
          <span data-card-kind={tab.card.kind} className="flex min-w-0 items-center gap-1 text-[11px] text-[#a0958a]">
            <Glyph name={cardGlyph(tab.card.kind)} className="text-[12px]" />
            <span className="truncate">{cardTypeLabel(tab.card.kind)}</span>
          </span>
        )}
      </div>
      {/*
        按开着的是哪张卡换一个滚动格：换卡从头看起。不换的话，在清单里滚到下面点开一张卡，卡会停在清单那个滚动位置（标题、头几格
        被滚到上面去了）。
      */}
      <div
        key={tab.card === null ? "index" : refKey(tab.card)}
        data-float-card-scroll=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {tab.card === null ? (
          <CardIndex work={source.work} onOpen={onOpen} />
        ) : resolved === null ? (
          <GoneCard title={tab.title} onClose={onCloseTab} onPickAnother={() => onOpen(null)} />
        ) : (
          <FloatCard key={refKey(resolved.ref)} card={resolved} source={source} onOpen={onOpen} />
        )}
      </div>
    </div>
  );
}

/**
 * 卡被删了（作者在主界面删、提议删、还原回去没有它）：**标签页不自动关**，就地说一声。理由（设计 §8）：窗口的样子不该在作者没碰
 * 它时变；删错了撤回来，它又能认出来（标签页记的是 ref，卡回来了就又画出来）。
 */
function GoneCard({ title, onClose, onPickAnother }: { title: string; onClose: () => void; onPickAnother: () => void }) {
  return (
    <div data-card-gone="" className="px-3 py-4 text-[13px] leading-relaxed text-[#6d6258]">
      <p>
        这张卡已经不在了（原来是「<span className="text-[#38332e]">{title}</span>」）。
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] hover:border-[#c69745]"
        >
          关掉这个标签页
        </button>
        <button
          type="button"
          onClick={onPickAnother}
          className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] hover:border-[#c69745]"
        >
          从目录另挑一张
        </button>
      </div>
    </div>
  );
}

/**
 * **临时的**「全书卡片」清单：F1 还没有侧栏（那是 F2），空白标签页里先把十一类平铺出来，点一行就在这个标签页里打开那张卡。F2 的
 * 侧栏（☰ + 按类分组、搜索、筛选）会整个换掉它，这里不做搜索、不做折叠。
 */
function CardIndex({ work, onOpen }: { work: Work; onOpen: (card: CardRef) => void }) {
  return (
    <div data-float-card-index="" className="px-2 py-2 text-[13px]">
      <p className="px-1 pb-1.5 text-[12px] text-[#a0958a]">挑一张卡打开</p>
      {CARD_KINDS.map((kind) => {
        const cards = cardsOfKind(work, kind);
        if (cards.length === 0) return null;
        return (
          <section key={kind} data-card-index-kind={kind} aria-label={cardTypeLabel(kind)} className="mb-2">
            <div className="flex items-center gap-1 px-1 pb-0.5 text-[11px] text-[#a0958a]">
              <Glyph name={cardGlyph(kind)} className="text-[12px]" />
              {cardTypeLabel(kind)}
              <span className="tabular-nums">{cards.length}</span>
            </div>
            {cards.map((card) => (
              <button
                key={refKey(card)}
                type="button"
                data-card-open={refKey(card)}
                onClick={() => onOpen(card)}
                className="block w-full truncate rounded-md px-2 py-1 text-left text-[#4d4742] hover:bg-[#f5f1eb]"
              >
                {cardTitle(work, card)}
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}

export function FloatCard({
  card,
  source,
  onOpen,
}: {
  card: ResolvedCard;
  source: CardSource;
  onOpen: (card: CardRef) => void;
}) {
  const work = source.work;
  const headed = card.sections.some((section) => section.fields.some((field) => field.value.type === "title"));
  return (
    <article data-card={refKey(card.ref)} aria-label={`${card.typeLabel}：${card.title}`} className="px-3 pb-4 pt-2 text-[13px] text-[#38332e]">
      {/* 没有「名字」那一格的几类（关系卡、章纲、写作守则）拿卡的标题当抬头；有的那一格自己就是抬头。 */}
      {!headed && <h2 className="mb-2 text-[16px] font-medium leading-snug text-[#2f2a26]">{card.title}</h2>}
      {card.sections.map((section) => (
        <section key={section.key} data-card-section={section.key} className="mb-3">
          {section.title !== undefined && (
            <h3 className="mb-1 text-[11px] font-medium tracking-wide text-[#a0958a]">{section.title}</h3>
          )}
          {section.fields.map((field) => (
            <FieldView key={field.key} field={field} work={work} onOpen={onOpen} bare={section.title === field.label} />
          ))}
        </section>
      ))}
      <CardLinks card={card} work={work} onOpen={onOpen} />
    </article>
  );
}

function FieldView({
  field,
  work,
  onOpen,
  bare,
}: {
  field: ResolvedField;
  work: Work;
  onOpen: (card: CardRef) => void;
  /** 这一格的名字和 section 标题一样（「正文」「描述」），就不再印一遍。 */
  bare: boolean;
}) {
  const value = field.value;
  if (value.type === "title") {
    return (
      <div data-field={field.key} className="mb-1.5">
        <div className="sr-only">{field.label}</div>
        <div className={`text-[16px] font-medium leading-snug ${value.text === "" ? "text-[#b7aca1]" : "text-[#2f2a26]"}`}>
          {value.text === "" ? (field.empty ?? "—") : value.text}
        </div>
      </div>
    );
  }
  const wide = value.type === "manuscript" || value.type === "excerpt" || value.type === "longText" || value.type === "tensed";
  return (
    <div data-field={field.key} className={wide ? "mb-2" : "mb-1 flex items-baseline gap-2"}>
      <div className={`${bare ? "sr-only" : ""} ${wide ? "mb-0.5" : "w-14 shrink-0"} text-[11px] text-[#a0958a]`}>{field.label}</div>
      <div className="min-w-0 flex-1">
        <FieldValueView value={value} empty={field.empty} work={work} onOpen={onOpen} />
      </div>
    </div>
  );
}

function Empty({ text }: { text: string | undefined }) {
  return <span className="text-[#b7aca1]">{text ?? "—"}</span>;
}

function FieldValueView({
  value,
  empty,
  work,
  onOpen,
}: {
  value: Exclude<FieldValue, { type: "title" }>;
  empty: string | undefined;
  work: Work;
  onOpen: (card: CardRef) => void;
}): ReactNode {
  switch (value.type) {
    case "text":
    case "readonly":
      return value.text === "" ? <Empty text={empty} /> : <span className="break-words">{value.text}</span>;
    case "longText":
      return value.text === "" ? (
        <Empty text={empty} />
      ) : (
        <div className="whitespace-pre-wrap break-words leading-relaxed">{value.text}</div>
      );
    case "manuscript":
      return value.text.trim() === "" ? <Empty text={empty} /> : <ManuscriptView text={value.text} />;
    case "excerpt":
      return value.text === null || value.text.trim() === "" ? <Empty text={empty} /> : <ManuscriptView text={value.text} />;
    case "tensed":
      return <TensedView work={work} card={value.card} now={value.now} />;
    case "enum":
      return <span>{value.options.find((option) => option.value === value.value)?.label ?? value.value}</span>;
    case "toggle":
      return <span className={value.on ? "text-[#38332e]" : "text-[#a0958a]"}>{value.on ? value.onLabel : value.offLabel}</span>;
    case "color":
      return (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" style={{ background: value.color }} className="inline-block h-3 w-3 rounded-full border border-black/10" />
          <span className="text-[12px] text-[#8d8277]">{value.color}</span>
        </span>
      );
    case "time":
      return value.id === null ? (
        <Empty text={value.empty} />
      ) : (
        <LinkChip to={{ kind: "timeNode", id: value.id }} work={work} onOpen={onOpen} />
      );
    case "refs":
      return value.items.length === 0 ? (
        <Empty text={empty} />
      ) : (
        <span className="flex flex-wrap gap-1">
          {value.items.map((item, index) =>
            item.to === null ? (
              <span key={index} className="rounded-md bg-[#f4f0ea] px-1.5 py-0.5 text-[12px] text-[#5c554e]">
                {item.label}
              </span>
            ) : (
              <LinkChip key={index} to={item.to} label={item.label} work={work} onOpen={onOpen} />
            ),
          )}
        </span>
      );
  }
}

/**
 * 章节正文 / 节拍那一截的**只读**样子：按段画（`manuscriptParagraphRanges`，同正文编辑器的分段），字体跟着正文那一套（`manuscriptLook`），
 * 字号小一档放进小窗。F4 换成 `PlainTextManuscript` 的嵌入模式，这里不为了只读去改那个编辑器。
 *
 * `memo`：主界面每敲一个字 session 都换一份，浮窗跟着重画；开着的是别的章时这一段的字没变，不必把几百段重排一遍。
 */
const ManuscriptView = memo(function ManuscriptView({ text }: { text: string }) {
  const look = manuscriptLook(useAppearance());
  const ranges = manuscriptParagraphRanges(text);
  return (
    <div data-card-manuscript="" style={{ fontFamily: look.text.fontFamily }} className="text-[14px] leading-[1.85] text-[#3b3631]">
      {ranges.map((range) => (
        <p key={range.index} className="mb-2 whitespace-pre-wrap break-words">
          {text.slice(range.from, range.to)}
        </p>
      ))}
    </div>
  );
});

/**
 * 设定 / 关系卡的描述：一条版本轴 + 那一刻的正文。**从「此刻」起步**（适配器交来的 `now`，跟着正文光标），点版本轴只换这张卡自己看
 * 的那一刻——世界观页那一条（`worldTimeId`）不动（设计 §2.2）。
 */
function TensedView({ work, card, now }: { work: Work; card: Tensed; now: string | null }) {
  const [viewing, setViewing] = useState<string | null>(now);
  const { text, asOf } = versionAt(work, card, viewing);
  const standing = standingAt(work, card, viewing);
  return (
    <div data-card-tensed="">
      <VersionRail currentWork={work} card={card} viewingId={viewing} nowId={now} onView={setViewing} />
      <div className="mt-1.5 text-[11px] text-[#a0958a]" data-card-moment={viewing ?? ""}>
        {viewing === now ? "此刻" : "正在看"}：{timeTitle(work, viewing)}
        {asOf !== viewing && <span>（沿用「{timeTitle(work, asOf)}」那一版）</span>}
        {standing === "not-yet" && <span>· 这一刻还没登场</span>}
        {standing === "ended" && <span>· 这一刻已经退场</span>}
      </div>
      <div data-card-tensed-text="" className="mt-1 whitespace-pre-wrap break-words leading-relaxed">
        {text === "" ? <Empty text="还没写。" /> : text}
      </div>
    </div>
  );
}

function LinkChip({
  to,
  label,
  work,
  onOpen,
}: {
  to: CardRef;
  /** 不给就印那张卡的标题。 */
  label?: string;
  work: Work;
  onOpen: (card: CardRef) => void;
}) {
  const title = cardTitle(work, to);
  return (
    <button
      type="button"
      data-card-link={refKey(to)}
      disabled={title === undefined}
      onClick={() => onOpen(to)}
      title={`${cardTypeLabel(to.kind)} · ${title ?? "已经不在了"}`}
      className="inline-flex max-w-full items-center gap-1 rounded-md border border-[#e4ddd5] bg-white px-1.5 py-0.5 text-left text-[12px] text-[#4d4742] enabled:hover:border-[#c69745] enabled:hover:text-[#9a5a00] disabled:text-[#b7aca1]"
    >
      <Glyph name={cardGlyph(to.kind)} className="shrink-0 text-[11px] text-[#a0958a]" />
      <span data-card-link-label="" className="truncate">
        {label ?? title ?? "已经不在了"}
      </span>
    </button>
  );
}

type LinkGroup = { rel: string; cards: CardRef[] };

/** 按说法分组，组的先后 = 第一次出现的先后；组里同一张卡只出一次。 */
function groupByRel(items: readonly { rel: string; card: CardRef }[]): LinkGroup[] {
  const groups: LinkGroup[] = [];
  const seen = new Set<string>();
  for (const { rel, card } of items) {
    const key = `${rel}\u0000${refKey(card)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const group = groups.find((one) => one.rel === rel);
    if (group === undefined) groups.push({ rel, cards: [card] });
    else group.cards.push(card);
  }
  return groups;
}

function CardLinks({ card, work, onOpen }: { card: ResolvedCard; work: Work; onOpen: (card: CardRef) => void }) {
  const outgoing = groupByRel(card.links.map((link) => ({ rel: link.rel, card: link.to })));
  const incoming = groupByRel(backlinks(work, card.ref).map((link) => ({ rel: link.rel, card: link.from })));
  return (
    <div className="mt-4 space-y-3 border-t border-[#efe8df] pt-3">
      <LinkSection name="链到" direction="out" groups={outgoing} work={work} onOpen={onOpen} />
      <LinkSection name="被链到" direction="in" groups={incoming} work={work} onOpen={onOpen} />
    </div>
  );
}

function LinkSection({
  name,
  direction,
  groups,
  work,
  onOpen,
}: {
  name: string;
  direction: "out" | "in";
  groups: LinkGroup[];
  work: Work;
  onOpen: (card: CardRef) => void;
}) {
  return (
    <section data-card-links={direction} aria-label={name}>
      <h3 className="mb-1 text-[11px] font-medium tracking-wide text-[#a0958a]">{name}</h3>
      {groups.length === 0 ? (
        <div className="text-[12px] text-[#b7aca1]">没有</div>
      ) : (
        groups.map((group) => <LinkGroupView key={group.rel} group={group} work={work} onOpen={onOpen} />)
      )}
    </section>
  );
}

function LinkGroupView({ group, work, onOpen }: { group: LinkGroup; work: Work; onOpen: (card: CardRef) => void }) {
  const [open, setOpen] = useState(false);
  const folded = group.cards.length > LINK_GROUP_FOLD && !open;
  const shown = folded ? group.cards.slice(0, LINK_GROUP_FOLD) : group.cards;
  return (
    <div data-link-group={group.rel} className="mb-1.5">
      <div className="mb-0.5 text-[12px] text-[#8d8277]">
        {group.rel}
        <span className="ml-1 tabular-nums text-[#b7aca1]">{group.cards.length}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {shown.map((card) => (
          <LinkChip key={refKey(card)} to={card} work={work} onOpen={onOpen} />
        ))}
        {group.cards.length > LINK_GROUP_FOLD && (
          <button
            type="button"
            data-link-group-toggle=""
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
            className="rounded-md px-1.5 py-0.5 text-[12px] text-[#9a5a00] hover:bg-[#f5f1eb]"
          >
            {open ? "收起" : `再显示 ${group.cards.length - LINK_GROUP_FOLD} 条`}
          </button>
        )}
      </div>
    </div>
  );
}
