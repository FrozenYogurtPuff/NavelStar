import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { RAIL_POSITIONS, setAppearance, useRailPosition, useSwapKeepLayoutWidth, useThemeChoice, type RailPosition } from "../appearance";
import { clearBackgroundImage, preparedBackgroundUrl, setBackgroundImage, setBackgroundOpacity, subscribeBackgroundImage } from "../theme/apply";
import { MAIN_SWATCHES } from "../theme/choice";
import {
  BG_OPACITY_RANGE,
  customFrom,
  DEFAULT_THEME,
  isDarkChoice,
  seedOf,
  themeValue,
  type AccentChoice,
  type CustomTheme,
  type PaperChoice,
  type RailChoice,
  type ThemeChoice,
} from "../theme/engine";
import { PRESETS, type ThemePreset } from "../theme/presets";
import { Glyph } from "../ui";

/**
 * 设置 →「通用 · 所有书都用这一份」→「外观」（单子 order-themes 第 3、4 节，作者 11-15 看过原型 a1 / a2「可以的」）。书里的设置页、书架上的设置框都是这一块。
 *
 * - 「主题」：14 张小卡片，每张画着那一套自己的颜色（图标栏、列表、纸面、强调色），名字 + 深色的标「深色」；选中的那张描边打勾；最后一张「自定义」。点一张
 *   **立刻生效**，不用保存。
 * - 选了「自定义」，下面展开五项：主配色、正文纸面、最左栏、强调色、背景图（+ 透明度）。五项先填成刚才那一套的值（`seedOf`），没动过的跟着那一套走
 *   （`theme/engine.ts` 头上写了为什么）。
 * - 「恢复成默认」：回到默认那一套，背景图一起拿掉。
 *
 * - 「图标栏位置」（作者 11-19）：顶部 / 左侧 / 底部 / 右侧，点了立刻换（`RailPositionRow`）。
 *
 * 存在这台电脑这个浏览器（`appearance.ts`，和字号、栏宽一起），刷新、重开都还在。
 */
export function AppearancePanel() {
  const theme = useThemeChoice();
  const custom = theme.id === "custom";
  return (
    <div data-appearance-panel="" className="flex flex-col">
      <h3 className="text-[14px] font-semibold text-(color:--c-38332e)">主题</h3>
      <div role="radiogroup" aria-label="主题" className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-2.5">
        {PRESETS.map((preset) => (
          <PresetCard key={preset.id} preset={preset} picked={theme.id === preset.id} onPick={() => setAppearance({ theme: { id: preset.id, custom: theme.custom } })} />
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={custom}
          data-theme-card="custom"
          onClick={() => {
            if (!custom) setAppearance({ theme: { id: "custom", custom: customFrom(theme) } });
          }}
          className={`flex min-h-[100px] flex-col items-center justify-center gap-1.5 rounded-[11px] border text-[12.5px] transition ${
            custom
              ? "border-2 border-(color:--c-8b5716) bg-(color:--c-fffdf9) text-(color:--c-38332e) shadow-[0_0_0_3px_var(--c-fbf3e6)]"
              : "border-(color:--c-e1d8ce) bg-white text-(color:--c-81766d) hover:border-(color:--c-d8cfc4)"
          }`}
        >
          <Glyph name="palette" className="text-[18px]" />
          <span className="font-semibold">自定义</span>
          {custom && <Glyph name="check" className="text-[12px] text-(color:--c-8b5716)" />}
        </button>
      </div>
      {custom && <CustomRows theme={theme} />}
      <div className="mt-6 flex items-center gap-2.5 border-t border-(color:--c-ece5db) pt-3.5">
        <button
          type="button"
          disabled={theme.id === DEFAULT_THEME.id}
          onClick={() => {
            if (theme.custom.bg !== null) void clearBackgroundImage();
            setAppearance({ theme: DEFAULT_THEME });
          }}
          className="rounded-lg border border-(color:--c-e1d8ce) bg-white px-3 py-1.5 text-[12.5px] text-(color:--c-4d4540) hover:bg-(color:--c-f4efe8) disabled:cursor-default disabled:opacity-50 disabled:hover:bg-white"
        >
          恢复成默认
        </button>
        <span className="text-[12px] text-(color:--c-978c82)">字、框线、选中、悬停这些按上面几样自动配，保证看得清。</span>
      </div>
      <RailPositionRow />
      <SwapKeepWidthRow />
    </div>
  );
}

/**
 * 「交换区域时不修改布局宽度」（作者 11-29，单子 order-fe-swap-keep-width）：放在「图标栏位置」下方，书内设置页与书架设置框共用。
 * 默认不勾选（`false`），勾选或取消立刻生效并写入 `appearance.ts`（localStorage）。
 */
function SwapKeepWidthRow() {
  const keep = useSwapKeepLayoutWidth();
  return (
    <section data-swap-keep-width-setting="" className="mt-7 border-t border-(color:--c-ece5db) pt-5">
      <h3 className="text-[14px] font-semibold text-(color:--c-38332e)">布局互换</h3>
      <label className="mt-2.5 flex w-fit cursor-pointer items-center gap-2 text-[13px] font-medium text-(color:--c-38332e)">
        <input
          type="checkbox"
          data-swap-keep-width=""
          checked={keep}
          onChange={(event) => setAppearance({ swapKeepLayoutWidth: event.target.checked })}
          className="h-3.5 w-3.5 cursor-pointer accent-(color:--c-b87819)"
        />
        <span>交换区域时不修改布局宽度</span>
      </label>
      <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-81766d)">
        勾选后，点击左右互换按钮仅对调两侧内容，保持当前两栏宽度不变，并尽量停留在原焦点与段落位置。
      </p>
    </section>
  );
}

/**
 * 「图标栏位置」（作者 11-19：「最左侧边栏可以指定位置，默认在最上（以后就是最上边栏），也可以改为最左、最下、最右，在设置中进行调整」，单子
 * order-1119-layout-text A 第 1 条）：四格，每格一张小示意图（窗口里那一条画在哪一边）+ 名字。点了**立刻生效**，同主题；存在这台电脑（`appearance.ts` 的
 * `railPosition`），书里的设置页、书架上的设置框都是这一块。
 */
function RailPositionRow() {
  const position = useRailPosition();
  return (
    <section data-rail-position-setting="" className="mt-7">
      <h3 className="text-[14px] font-semibold text-(color:--c-38332e)">图标栏位置</h3>
      <div role="radiogroup" aria-label="图标栏位置" className="mt-2.5 flex flex-wrap gap-2.5">
        {RAIL_POSITIONS.map((one) => {
          const picked = one.id === position;
          return (
            <button
              key={one.id}
              type="button"
              role="radio"
              aria-checked={picked}
              data-rail-position-option={one.id}
              onClick={() => setAppearance({ railPosition: one.id })}
              className={`flex w-[104px] flex-col items-center gap-1.5 rounded-[11px] border bg-white px-2 pb-[7px] pt-2.5 text-[12.5px] transition ${
                picked
                  ? "border-2 border-(color:--c-8b5716) text-(color:--c-38332e) shadow-[0_0_0_3px_var(--c-fbf3e6)]"
                  : "m-px border-(color:--c-e1d8ce) text-(color:--c-5c554e) hover:border-(color:--c-d8cfc4)"
              }`}
            >
              <RailPositionSketch position={one.id} />
              <span className="flex items-center gap-1">
                <span className={picked ? "font-semibold" : ""}>{one.label}</span>
                {picked && <Glyph name="check" className="text-[12px] text-(color:--c-8b5716)" />}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** 一扇小窗口：那一条（图标栏的底色）画在 `position` 那一边，其余是纸面。只是示意，不读主题以外的东西。 */
function RailPositionSketch({ position }: { position: RailPosition }) {
  const vertical = position === "left" || position === "right";
  const strip = <i className={`shrink-0 bg-(color:--c-ece5dc) ${vertical ? "w-[11px]" : "h-[9px]"}`} />;
  const rest = <i className="flex-1 bg-(color:--c-fffdf9)" />;
  const first = position === "left" || position === "top";
  return (
    <span aria-hidden className={`flex h-[44px] w-[68px] overflow-hidden rounded-[5px] border border-(color:--c-d8cfc4) ${vertical ? "flex-row" : "flex-col"}`}>
      {first ? strip : rest}
      {first ? rest : strip}
    </span>
  );
}

/** 卡片上那张小缩略图的几格（原型 `appearance2.mjs` 的 `ROLES`），各按那一套、那一块区域算出来。 */
function swatchOf(choice: ThemeChoice) {
  const v = (key: string, zone?: "rail" | "list" | "paper") => themeValue(choice, key, zone);
  return {
    rail: v("ece5dc", "rail"),
    railLine: v("ded4c9", "rail"),
    railInk: v("81766d", "rail"),
    list: v("f5f1eb", "list"),
    listInk: v("38332e", "list"),
    listSoft: v("a1968b", "list"),
    listSel: v("fffdf9", "list"),
    paper: v("fffdf9", "paper"),
    line: v("e1d8ce"),
    ink: v("38332e", "paper"),
    soft: v("a1968b", "paper"),
    accent: v("8b5716"),
    accentSoft: v("fbf3e6"),
  };
}

function PresetCard({ preset, picked, onPick }: { preset: ThemePreset; picked: boolean; onPick: () => void }) {
  const choice: ThemeChoice = { id: preset.id, custom: DEFAULT_THEME.custom };
  const w = swatchOf(choice);
  const dark = isDarkChoice(choice);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      aria-label={dark ? `${preset.name}（深色）` : preset.name}
      data-theme-card={preset.id}
      onClick={onPick}
      className={`overflow-hidden rounded-[11px] border bg-white text-left transition ${
        picked ? "border-2 border-(color:--c-8b5716) shadow-[0_0_0_3px_var(--c-fbf3e6)]" : "m-px border-(color:--c-e1d8ce) hover:border-(color:--c-d8cfc4)"
      }`}
    >
      {/* 小缩略图：这一套自己的颜色，不跟着眼前的主题变（颜色写在行内，是按那一套算出来的值）。 */}
      <span aria-hidden className="flex h-[70px]" style={{ borderBottom: `1px solid ${w.line}` }}>
        <span className="flex w-[13px] flex-col items-center gap-[5px] pt-[9px]" style={{ background: w.rail, borderRight: `1px solid ${w.railLine}` }}>
          <i className="h-[5px] w-[5px] rounded-[2px]" style={{ background: w.accent }} />
          <i className="h-[2px] w-[5px]" style={{ background: w.railInk }} />
          <i className="h-[2px] w-[5px]" style={{ background: w.railInk }} />
        </span>
        <span className="flex w-[32px] flex-col gap-[5px] px-[5px] py-[9px]" style={{ background: w.list, borderRight: `1px solid ${w.line}` }}>
          <i className="h-[3px] w-[20px] rounded-[2px]" style={{ background: w.listInk }} />
          <i className="h-[7px] rounded-[2px]" style={{ background: w.listSel, border: `1px solid ${w.line}` }} />
          <i className="h-[3px] w-[16px] rounded-[2px]" style={{ background: w.listSoft }} />
        </span>
        <span className="flex flex-1 flex-col gap-[6px] px-[9px] py-[10px]" style={{ background: w.paper }}>
          <i className="h-[5px] w-[34px] rounded-[2px]" style={{ background: w.ink }} />
          <i className="h-[3px] w-[72%] rounded-[2px]" style={{ background: w.soft }} />
          <i className="h-[3px] w-[60%] rounded-[2px]" style={{ background: w.soft }} />
          <i className="mt-auto h-[9px] w-[22px] self-end rounded-[5px]" style={{ background: w.accentSoft, border: `1.5px solid ${w.accent}` }} />
        </span>
      </span>
      <span className="flex items-center gap-1.5 px-2.5 pb-[7px] pt-1.5 text-[12.5px] text-(color:--c-38332e)">
        <b className="font-semibold">{preset.name}</b>
        {dark && <span className="rounded-[5px] border border-(color:--c-e1d8ce) px-1 text-[11px] text-(color:--c-978c82)">深色</span>}
        {picked && <Glyph name="check" className="ml-auto text-[12px] text-(color:--c-8b5716)" />}
      </span>
    </button>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-[76px_1fr] items-center gap-3 border-t border-(color:--c-ece5db) py-3">
      <span className="text-[13px] text-(color:--c-81766d)">{label}</span>
      <div className="flex flex-wrap items-center gap-2.5">
        {children}
        {hint !== undefined && <span className="text-[12px] text-(color:--c-978c82)">{hint}</span>}
      </div>
    </div>
  );
}

function Segmented<T extends string>({ items, value, onPick }: { items: readonly { id: T; label: string }[]; value: T; onPick: (id: T) => void }) {
  return (
    <span className="inline-flex gap-[2px] rounded-[9px] bg-(color:--c-ece5db) p-[2px]">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.id === value}
          onClick={() => onPick(item.id)}
          className={`rounded-[7px] px-[13px] text-[12.5px] leading-[26px] ${
            item.id === value ? "bg-(color:--c-fffdf9) font-semibold text-(color:--c-38332e) shadow-[0_1px_2px_var(--c-r56-40-20-0_25)]" : "text-(color:--c-81766d) hover:text-(color:--c-38332e)"
          }`}
        >
          {item.label}
        </button>
      ))}
    </span>
  );
}

/** 取色：一块色样 + 色值（点色样开系统取色器）。 */
function ColorChip({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  return (
    <label className="inline-flex h-[30px] cursor-pointer items-center gap-2 rounded-lg border border-(color:--c-e1d8ce) bg-white py-0 pl-[5px] pr-2.5 font-mono text-[12.5px] text-(color:--c-4d4540)">
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-5 w-5 cursor-pointer rounded-[5px] border-0 bg-transparent p-0"
      />
      {value}
    </label>
  );
}

const PAPER_MODES = [
  { id: "white", label: "白色" },
  { id: "derived", label: "跟主配色" },
  { id: "custom", label: "自选" },
] as const;
const RAIL_MODES = [
  { id: "follow", label: "跟主配色" },
  { id: "dark", label: "深色" },
  { id: "custom", label: "自选" },
] as const;
const ACCENT_MODES = [
  { id: "auto", label: "自动" },
  { id: "custom", label: "自选" },
] as const;

function useBackgroundUrl(): string | null {
  return useSyncExternalStore(subscribeBackgroundImage, preparedBackgroundUrl, () => null);
}

function CustomRows({ theme }: { theme: ThemeChoice }) {
  const c = theme.custom;
  const seed = seedOf(c.from);
  const main = c.main ?? seed.main;
  const paper: PaperChoice = c.paper ?? seed.paper;
  const rail: RailChoice = c.rail ?? seed.rail;
  const accent: AccentChoice = c.accent ?? seed.accent;
  const edit = (patch: Partial<CustomTheme>) => setAppearance({ theme: { id: "custom", custom: { ...c, ...patch } } });
  const fileRef = useRef<HTMLInputElement>(null);
  const bgUrl = useBackgroundUrl();
  // 「自选」时取色器上先放的颜色：眼前那一块此刻的颜色。
  const paperNow = themeValue(theme, "fffdf9", "paper");
  const railNow = themeValue(theme, "ece5dc", "rail");
  const accentNow = themeValue(theme, "8b5716");
  return (
    <div data-theme-custom="" className="mt-7">
      <div className="mb-1.5 flex items-baseline gap-2.5">
        <h3 className="text-[14px] font-semibold text-(color:--c-38332e)">自定义</h3>
        <span className="text-[12px] text-(color:--c-978c82)">从刚才选的那一套出发改；改了立刻生效</span>
      </div>
      <Row label="主配色" hint="列表栏、右栏、弹窗这些按它配；选深色就是深色界面">
        <ColorChip label="主配色" value={main} onChange={(hex) => edit({ main: hex })} />
        {MAIN_SWATCHES.map((hex) => (
          <button
            key={hex}
            type="button"
            aria-label={`主配色 ${hex}`}
            aria-pressed={main === hex}
            onClick={() => edit({ main: hex })}
            style={{ background: hex, boxShadow: main === hex ? `0 0 0 2px var(--c-fffdf9), 0 0 0 4px ${hex}` : undefined }}
            className="h-5 w-5 rounded-full ring-1 ring-(color:--c-r73-58-43-0_12) ring-inset"
          />
        ))}
      </Row>
      <Row label="正文纸面" hint={paper.mode === "derived" ? "比主配色淡一档" : undefined}>
        <Segmented
          items={PAPER_MODES}
          value={paper.mode}
          onPick={(mode) => edit({ paper: mode === "custom" ? { mode, color: paper.mode === "custom" ? paper.color : paperNow } : { mode } })}
        />
        {paper.mode === "custom" && <ColorChip label="正文纸面颜色" value={paper.color} onChange={(hex) => edit({ paper: { mode: "custom", color: hex } })} />}
      </Row>
      <Row label="最左栏">
        <Segmented
          items={RAIL_MODES}
          value={rail.mode}
          onPick={(mode) => edit({ rail: mode === "custom" ? { mode, color: rail.mode === "custom" ? rail.color : railNow } : { mode } })}
        />
        {rail.mode === "custom" && <ColorChip label="最左栏颜色" value={rail.color} onChange={(hex) => edit({ rail: { mode: "custom", color: hex } })} />}
      </Row>
      <Row label="强调色" hint={accent.mode === "auto" ? "按主配色配，用在按钮、选中、链接上" : undefined}>
        <Segmented
          items={ACCENT_MODES}
          value={accent.mode}
          onPick={(mode) => edit({ accent: mode === "custom" ? { mode, color: accent.mode === "custom" ? accent.color : accentNow } : { mode } })}
        />
        {accent.mode === "custom" && <ColorChip label="强调色颜色" value={accent.color} onChange={(hex) => edit({ accent: { mode: "custom", color: hex } })} />}
      </Row>
      <Row label="背景图" hint={c.bg === null ? "铺满整个窗口，叠在颜色上面" : undefined}>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          aria-label="选择背景图"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file !== undefined) void setBackgroundImage(file);
          }}
        />
        {c.bg !== null && (
          <span
            aria-hidden
            data-theme-bg-thumb=""
            className="h-11 w-[72px] rounded-[7px] bg-(color:--c-f5f1eb) bg-cover bg-center ring-1 ring-(color:--c-r73-58-43-0_12) ring-inset"
            style={bgUrl === null ? undefined : { backgroundImage: `url("${bgUrl}")` }}
          />
        )}
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="rounded-lg border border-(color:--c-e1d8ce) bg-white px-[11px] py-[5px] text-[12.5px] text-(color:--c-4d4540) hover:bg-(color:--c-f4efe8)"
        >
          {c.bg === null ? "选择图片…" : "更换图片…"}
        </button>
        {c.bg !== null && (
          <button type="button" onClick={() => void clearBackgroundImage()} className="px-1 text-[12.5px] text-(color:--c-81766d) hover:text-(color:--c-38332e)">
            移除
          </button>
        )}
      </Row>
      {c.bg !== null && (
        <Row label="透明度">
          <input
            type="range"
            aria-label="背景图透明度"
            min={BG_OPACITY_RANGE.min * 100}
            max={BG_OPACITY_RANGE.max * 100}
            step={1}
            value={Math.round(c.bg.opacity * 100)}
            onChange={(event) => setBackgroundOpacity(Number(event.target.value) / 100)}
            className="w-[220px] accent-(color:--c-8b5716)"
          />
          <span className="text-[12.5px] tabular-nums text-(color:--c-4d4540)">{Math.round(c.bg.opacity * 100)}%</span>
          <span className="text-[12px] text-(color:--c-978c82)">0–50%</span>
        </Row>
      )}
    </div>
  );
}
