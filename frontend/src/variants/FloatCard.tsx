import { memo, useState, type ReactNode } from "react";
import { useAppearance } from "../appearance";
import {
  backlinks,
  cardGlyph,
  cardTitle,
  cardTypeLabel,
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
import { FloatSidebar } from "./FloatSidebar";
import { VersionRail } from "./VersionRail";

/**
 * 浮窗标签页里的那张卡——**只读渲染器**（设计 `docs/float-cards-design.md` §2、§4、§5；这一单是 F1）。
 *
 * 只画 `cardTemplates.ts` 交出来的 `ResolvedCard`：一个通用的格子渲染器按 `FieldValue.type` 分支，外加两个专用的——章节正文
 * （这一版是只读的段落，F4 换成 `PlainTextManuscript`）和设定 / 关系卡「按时刻的描述」（复用 `VersionRail`，时刻是**这张卡自己的**，
 * 不读、不改世界观页全局的 `worldTimeId`）。卡片底部固定两段「链到」「被链到」，由这里统一画，模板只交 `links()`。
 *
 * 外面那一整块是 `FloatPanel`：顶上一条（☰ 目录、← 后退、类型、「在主界面打开 ↗」），下面是目录侧栏（`FloatSidebar`）+ 这一页的内容
 * （卡 / 占位 / 空白标签页）。侧栏是**窗口**的（开 / 收记在布局里），不随换标签页重挂，搜到一半换个标签页，搜索词还在。
 *
 * 一格都不写：这一版没有输入框。作者 09-29（设计 §12）：浮窗以只显示为主，只有每张卡最核心的那一格正文能改（F3′）；标题、类型、
 * 颜色、时间这些一直只读，所以画成文字、色点，不画成像能改的样子。点链接 = 在本标签页打开那张卡（`onOpen`），顶上一颗「←」退回上一张。
 */

/** 一组链接超过这么多条先收起（设计 §2.4）。 */
export const LINK_GROUP_FOLD = 8;

/** 点一下交上去的：这一下是不是要后台新开（⌘ / Ctrl 点、中键点）由 `FloatWindows` 看事件定。键盘回车那一下没有事件也行。 */
export type OpenGesture = { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly button: number };

export function FloatPanel({
  tab,
  source,
  recent,
  sidebarOpen,
  wide,
  onToggleSidebar,
  onOpen,
  onBack,
  onCloseTab,
  onReveal,
}: {
  tab: FloatTab;
  source: CardSource;
  /** 这个窗口「最近打开的」（最近关掉 / 换掉的几张），空白标签页上列出来。 */
  recent: readonly CardRef[];
  sidebarOpen: boolean;
  /** 窗口够宽（≥ `FLOAT_SIDEBAR_BREAKPOINT`）：侧栏贴左挤内容；不够宽盖在内容上（抽屉）。 */
  wide: boolean;
  onToggleSidebar: () => void;
  /** 打开这张卡（`null` = 换回空白标签页）。带着那一下的手势：⌘ / Ctrl / 中键 = 后台新标签页。 */
  onOpen: (card: CardRef | null, gesture?: OpenGesture) => void;
  onBack: () => void;
  onCloseTab: () => void;
  /** 「在主界面打开 ↗」。 */
  onReveal: (card: CardRef) => void;
}) {
  const depth = useFloatBackDepth(tab.id);
  const resolved = tab.card === null ? null : resolveCard(source, tab.card);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div data-float-card-bar="" className="flex h-7 shrink-0 items-center gap-1 border-b border-[#efe8df] px-1.5">
        <BarButton label="目录" glyph="menu" expanded={sidebarOpen} onClick={onToggleSidebar} />
        <BarButton label="后退" glyph="back" disabled={depth === 0} onClick={onBack} />
        {tab.card !== null && (
          <span data-card-kind={tab.card.kind} className="flex min-w-0 items-center gap-1 text-[11px] text-[#a0958a]">
            <Glyph name={cardGlyph(tab.card.kind)} className="text-[12px]" />
            <span className="truncate">{cardTypeLabel(tab.card.kind)}</span>
          </span>
        )}
        <span className="min-w-0 flex-1" />
        {resolved !== null && (
          <button
            type="button"
            aria-label="在主界面打开"
            title="在主界面打开（去完整页面改）"
            data-float-reveal=""
            onClick={() => onReveal(resolved.ref)}
            className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-[#8d8277] hover:bg-[#efe8df] hover:text-[#9a5a00]"
          >
            {wide && <span aria-hidden="true">在主界面打开</span>}
            <Glyph name="arrow" className="text-[12px]" />
          </button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1">
        {sidebarOpen && (
          <FloatSidebar work={source.work} current={tab.card} overlay={!wide} onOpen={(card, event) => onOpen(card, event)} />
        )}
        {/*
          按开着的是哪张卡换一个滚动格：换卡从头看起。不换的话，在清单里滚到下面点开一张卡，卡会停在清单那个滚动位置（标题、头几格
          被滚到上面去了）。
        */}
        <div
          key={tab.card === null ? "blank" : refKey(tab.card)}
          data-float-card-scroll=""
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {tab.card === null ? (
            <BlankTab work={source.work} recent={recent} sidebarOpen={sidebarOpen} onOpen={onOpen} />
          ) : resolved === null ? (
            <GoneCard title={tab.title} onClose={onCloseTab} onPickAnother={() => onOpen(null)} />
          ) : (
            <FloatCard key={refKey(resolved.ref)} card={resolved} source={source} onOpen={onOpen} />
          )}
        </div>
      </div>
    </div>
  );
}

function BarButton({
  label,
  glyph,
  onClick,
  disabled = false,
  expanded,
}: {
  label: string;
  glyph: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      className={`grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[14px] enabled:hover:bg-[#efe8df] enabled:hover:text-[#4d4742] disabled:text-[#d8cfc4] ${
        expanded ? "bg-[#efe8df] text-[#4d4742]" : "text-[#8d8277]"
      }`}
    >
      <Glyph name={glyph} />
    </button>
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
 * 空白标签页（设计 §4）：一行字「从左边挑一张卡打开」（侧栏收着时说去点 ☰），下面列「最近打开的」——这个窗口里最近关掉 / 换掉的
 * 几张（存在布局里）。已经不在书里的不列。点法同目录：点 = 本页、⌘ / Ctrl / 中键 = 后台新标签页。
 */
function BlankTab({
  work,
  recent,
  sidebarOpen,
  onOpen,
}: {
  work: Work;
  recent: readonly CardRef[];
  sidebarOpen: boolean;
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
}) {
  const shown = recent.filter((card) => cardTitle(work, card) !== undefined);
  return (
    <div data-float-blank="" className="px-3 py-3 text-[13px] text-[#6d6258]">
      <p className="text-[#8d8277]">{sidebarOpen ? "从左边挑一张卡打开" : "点左上角 ☰ 打开目录，挑一张卡"}</p>
      {shown.length > 0 && (
        <section aria-label="最近打开的" className="mt-3">
          <h3 className="mb-1 text-[11px] font-medium tracking-wide text-[#a0958a]">最近打开的</h3>
          {shown.map((card) => (
            <button
              key={refKey(card)}
              type="button"
              data-float-recent={refKey(card)}
              onClick={(event) => onOpen(card, event)}
              onAuxClick={(event) => {
                if (event.button === 1) onOpen(card, event);
              }}
              className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[#4d4742] hover:bg-[#f5f1eb]"
            >
              <Glyph name={cardGlyph(card.kind)} className="shrink-0 text-[11px] text-[#a0958a]" />
              <span className="min-w-0 flex-1 truncate">{cardTitle(work, card)}</span>
              <span className="shrink-0 text-[11px] text-[#b7aca1]">{cardTypeLabel(card.kind)}</span>
            </button>
          ))}
        </section>
      )}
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
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
}) {
  const work = source.work;
  const headed = card.sections.some((section) => section.fields.some((field) => field.value.type === "title"));
  return (
    /*
      `data-float-selectable`：卡上的字能选中、能复制（F2）。浮窗外壳按下鼠标一律不挪焦点（不抢正文的光标），唯独按在这一块的字上
      （不是按钮上）放行——`FloatWindows` 的 `keepFocus`。选中的字**不进**主界面那一份选区（`session.selection` 只认正文编辑器）。
    */
    <article
      data-card={refKey(card.ref)}
      data-float-selectable=""
      aria-label={`${card.typeLabel}：${card.title}`}
      className="px-3 pb-4 pt-2 text-[13px] text-[#38332e]"
    >
      {/*
        作者 09-29（设计 §12）：浮窗以只显示为主，想改去完整页面。这一版每一格都只读，一张卡说一句就够（不逐格印）；F3′ 让几类的正文
        能在卡上改之后，这一句只说正文以外的那几格。
      */}
      <p data-card-readonly-note="" className="mb-1.5 text-[11px] text-[#b7aca1]">
        浮窗里只看。想改，点右上角 ↗ 去完整页面。
      </p>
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
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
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
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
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
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
}) {
  const title = cardTitle(work, to);
  return (
    <button
      type="button"
      data-card-link={refKey(to)}
      disabled={title === undefined}
      onClick={(event) => onOpen(to, event)}
      onAuxClick={(event) => {
        if (event.button === 1) onOpen(to, event);
      }}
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
  onOpen: (card: CardRef, gesture?: OpenGesture) => void;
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
