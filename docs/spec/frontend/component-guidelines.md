# Component Guidelines

> How components are built in this project.

---

## Overview

<!--
Document your project's component conventions here.

Questions to answer:
- What component patterns do you use?
- How are props defined?
- How do you handle composition?
- What accessibility standards apply?
-->

(To be filled by the team)

## Outline Node Chain Contract

The story-plan node chain uses a centered, fixed-track layout:

- Node cards keep a fixed width; insertion slots and parent connectors also keep fixed widths.
- The track wrapper uses `w-max min-w-full justify-center`; the scroll container owns horizontal overflow.
- Do not make a connector `flex-1`: that pushes two cards to opposite edges and leaves a single card at the left edge. When the track is wider than the viewport, the whole track scrolls as one unit.
- A full-width, pointer-transparent baseline may sit behind the centered track so the story line remains visually continuous.

Card interaction hotzones are deliberately layered:

- Clicking any non-action area of a主体卡 selects it; the title remains a keyboard-accessible button.
- Footer drill buttons, delete buttons, and drag handles stop propagation so their actions do not also select or drill the card.
- Parent reference cards do not render insertion, drag, or delete controls. Editing or deleting a parent requires returning to its主体层.
- The主体卡 delete button reuses the same confirmation callback as the details panel and must explicitly confirm cascading deletion of the whole subtree.

Native HTML5 drag feedback is customized: set a transparent native drag image, render the small semi-transparent preview through a portal, and update its position from `dragover`. Keep the source card and active insertion slot visually distinct, while leaving final ordering in the session/model commands.

## Hand-written SVG charts

The chronology chart is plain SVG — no chart library. The data is a chapter
count by a moment count, which does not justify a dependency, and every visual
rule in it (three tiers of mark, faint connectors, a dashed spine for an empty
column) is specific enough that a library would be fought rather than used.

Two conventions make such a chart usable and testable:

- **Interactive parts go in `<foreignObject>`, as real buttons.** An SVG
  `<text>` with an `onClick` has no role and no accessible name, so it cannot be
  found by `getByRole` and is invisible to a screen reader. Labels, expanders
  and collapse handles are HTML buttons inside `foreignObject`; only inert
  marks, rules and axis text stay as raw SVG.
- **Tag the label layer.** Bands and column labels are both `foreignObject`, so
  a test that wants "the columns" needs a discriminator —
  `data-testid="column-label"` — rather than guessing by position.

## Keep a control near what it controls, even as the thing moves

The chronology chart lets an item expand: it gives up its column and becomes a
band above the plot. The first version put column labels *below* the plot and
bands *above* it, so collapsing a volume made it leap from the bottom of the
figure to the top, and the author lost track of what they had just clicked.

Both now sit above the plot: expanding moves an item one row, not across the
whole figure. The general rule — **when an element changes representation, keep
the two representations in the same region of the screen** — applies anywhere a
thing can be folded, promoted, or otherwise re-rendered as something else.

Related: an expanded item has no column, so the collapse affordance has to live
on the band. Whenever a control disappears with the thing it acted on, check
that the reverse action still has a home.

**This was then repeated on the other axis.** Folding the chart's rows reused
the same "expanded items give up their slot" rule, and again left an opened
group with nowhere to click to close it — this time with no band to fall back
on. Rows now keep an expanded folder as a header, the way the timeline page and
the pickers already did.

Two things generalise from making the same mistake twice:

- **A rule that suits one axis is not automatically right for the other.** On
  columns, a plan node genuinely has its own mark to hide when expanded. A time
  folder has no mark of its own, so removing its row bought nothing and cost
  the fold-back.
- **Per-view state should be per view.** Both chart modes shared one row
  expansion, so folding a group while reading a line silently refolded it while
  reading the book. Anything a mode-specific control writes to belongs to that
  mode unless there is a reason to share it.

## One glyph, one home

The fold arrow appears in five places — the timeline page, both pickers, and
both axes of the chart. It was typed inline at each of them, so "make it
bigger" meant five edits at four different sizes, and it stayed illegible
because ▸/▾ are the *small* triangle codepoints and draw at roughly half the
height of the text beside them. It now lives in `ui.tsx` as `Caret`, over
`CARET_OPEN` / `CARET_CLOSED` (the full-size ▼/►, neither of which has an emoji
presentation for a browser to substitute).

Two things follow:

- **A mark that means one thing should be one component.** If the same
  affordance is typed out at several call sites, the sizes drift and a request
  to change it is a search-and-replace rather than an edit.
- **Tests should reference the constant, not the character.** The timeline and
  chart tests matched on `"▾"` literally, so swapping the glyph broke them for
  no behavioural reason. They import `CARET_OPEN` now.
- **Size a solid mark below the text it sits beside.** A filled triangle is far
  more ink than a letter at the same font size, so ►/▼ at the body size read as
  shouting. The caret is 12px against 13px text: the shape does the work the
  size was being asked to do.

## An empty container needs an interior to drop into

The timeline drops into a folder by hitting the folder's own row, and reorders
by hitting an 8px strip rendered before every row. For a folder *with* contents
those two agree closely enough: the strip below the folder means "before the
first child", which is inside it either way.

An **empty** folder has no interior on screen at all. The strip below it belongs
to the next row, at whatever depth that sits — and a folder the author has just
created is both empty and at the end of the root list, so that strip is the
"move to the end of the root" target. Aim at the folder, land four pixels low,
and the moment appears immediately beneath it at the wrong depth. At a glance
that reads as the drag having done nothing, which is what was reported: *"有时候
好用有时候不好用."*

An open empty folder now renders a dashed well as its interior — a real `into`
target that says 「空文件夹」, and 「放到这里，收进这个文件夹」 while a drag is
in progress. The contiguous "into this folder" band went from 31px to 63px, and
the ambiguous strip moved a full row away from where the author is aiming.

**The rule: if a container can be dropped into, it must occupy space even when
it is empty.** A target you can only hit by aiming at a label is a target you
will miss, and the miss lands somewhere plausible enough not to look like a
miss.

### The larger half of that bug: rows that took no drop at all

Fixing the empty folder fixed one report and left the real one standing. A
*moment's* row had no `onDragOver` whatsoever, so the only way to place
something between two moments was the gap strip above one — and negative
margins left barely 6px of that exposed, out of a 39px pitch. Everywhere else
`dragover` went un-`preventDefault`ed, the browser refused the drop, and the
drag sprang back with nothing to say for itself. That is the whole of *"拖动到
1-1-10 下面或者上面都会弹回去"*.

A moment's row is now a target over its full height, split at the midpoint:
above means before it, below means after. Every band in the list accepts a drop
now — slots, folder rows, empty-folder wells, and moment rows — so there is no
longer anywhere to aim that does nothing.

Two things worth carrying:

- **A gap between rows is a bad target and a worse affordance.** Express drops
  against the rows themselves — beside one, or inside one — and let the row's
  own height do the work. Gaps that stay should be a convenience, not the only
  way through.
- **When a drag "springs back", suspect a missing `preventDefault` before
  suspecting the model.** The move logic here was correct the whole time.

### Set the drag image; do not let the browser choose

With no `setDragImage` call the browser snapshots whatever it decides the drag
source amounts to. In the dense timeline list that came out as roughly five
rows smeared behind the pointer instead of the one being dragged. There is no
API to read back what it picked, so the fix is not to leave it to chance.

Both panes now say what the ghost is, for different reasons:

- The outline pane hands over a detached transparent 1×1 element, killing the
  ghost entirely, because it draws its own floating card from `dragPreview`.
- The timeline hands over a **detached clone of the row**, so the ghost is
  exactly that row, anchored at the point it was grabbed.

Clone rather than pass the live element: the row is about to be dimmed to show
it is in flight, and the snapshot must not catch that. Append the clone off
screen, pass it, and remove it on the next tick — the browser only needs it
long enough to take the picture, and it must never be visible or focusable.

### A list that reorders under a stationary pointer must ignore the resync

A drop rearranges rows without the pointer having moved. The browser then
resyncs what it thinks is under the pointer — and fires that resync against the
rows *as they stand before React re-renders them*. Whatever sat at the drop
point a moment ago lights up and stays lit.

The first attempt at this held the hovered id in state and set it from
`onMouseEnter` instead of using CSS `:hover`. **It did not work, and could not
have:** `onMouseEnter` is downstream of the same resync. Swapping the mechanism
that reads the browser's answer does nothing when the browser's answer is the
problem.

What works is refusing the resync. The highlight is set only from a `mousemove`
whose coordinates differ from the ones already on record, and the pointer is
recorded on `dragend` — so the resync arrives at coordinates already held and is
dropped. Between a drop and the next real movement nothing is highlighted, which
is the honest state: the layout under the pointer has changed and nobody has
told us where it landed.

Two things generalise:

- **When a highlight must survive something other than the pointer moving, do
  not ask the browser where the pointer is — record where the author last put
  it.** Coordinates the author produced are the only trustworthy input.
- **Changing which API reads a wrong answer does not make the answer right.**
  If a fix cannot be explained in terms of what was actually wrong, it is a
  guess wearing a mechanism.

This is the second place in the app where hover had to be owned rather than
declared; the chronology crosshair was the first, for an unrelated reason
(overlapping bands, and only the topmost element takes `:hover`). The useful
side effect both times is that a state-driven highlight is testable, which
`:hover` is not.

## Pointer drags in the float sidebar commit on distance, and read the drop at release

The note folders in the float window's sidebar (2026-09-30, `variants/NoteFolderControls.tsx`'s `useNoteDrag`) are organised by
dragging rows with **pointer events, not HTML5 drag and drop**: the float window prevents `mousedown` so a click on it never steals
the manuscript caret, and a native drag would fight that (and draw its own ghost). The rules that make it behave:

- **A press becomes a drag only past `FLOAT_DRAG_THRESHOLD` (4px).** Below it the press is the row's ordinary click — open the note,
  fold the folder. Nothing about a drag (body `user-select: none`, the grabbing cursor, edge scrolling) starts before that.
- **After a real drag the browser still sends one `click`; swallow exactly that one, and only a pointer click** (`detail !== 0`) — an
  Enter pressed right after must still act. Reset the flag on the next `pointerdown`, because the click may never arrive (released
  outside the list) and a stale flag would eat the author's next real click.
- **Resolve the drop from the element under the pointer at `pointerup`**, with the move / up listeners on `window` and no
  `setPointerCapture` — capture pins every event's target to the row that was pressed, and the whole point is to know which row the
  pointer is over. Fall back to the last `pointermove`'s answer only when the release did not land on an element.
- **An invalid target never lights, and releasing on it does nothing**: a folder onto itself or anything under it, anything onto the
  place it already is, rows of other groups. The folder rule lives in one function (`noteFolders.ts`'s `canMoveNoteFolder`) that both
  the drag layer and `session.moveNoteFolder` ask, so breaking it shows up in the UI test (a row lights) and in the session test (a
  request goes out) alike — two private copies would let a mutation of one hide behind the other.
- **Hide hover-revealed row actions while dragging.** The pointer is hovering whatever row it is on; only the target should stand out.
- **Testing it in jsdom:** `fireEvent.click` defaults to `detail: 0`, which is the keyboard's click — pass `{ detail: 1 }` when
  simulating the click a browser sends after a drag, or the swallow is never exercised. Fire each `pointermove` *on the row element* (it
  bubbles to `window`), since the target is what the drag reads.

## Keeping a path on screen means making each step of it cheap

The outline pane drills into a node by replacing the layer, and it used to keep
exactly one row of context: the row the focused node sits in. From 1.1.1 you
could no longer see that you came in through 1, and the breadcrumb alone does
not show the siblings you passed.

Every layer drilled through is now kept, root-most first. That only works
because the reference cards were cut down at the same time: they carry the
number, the title, and the way back, and drop the body text and the time/text
metadata. A full card is 214px tall — four of those above the layer you are
actually editing is a wall of text nobody reads. The compact one is ~120px, and
the detail panel is one click away for everything left out.

**The general point: showing more context is only an improvement if each unit
of context gets cheaper at the same time.** Otherwise "keep it all" turns into
"scroll past it all". Editing stays on the deepest layer alone; the rows above
are for orientation and for getting back, and say so.

## Indentation only reads if the rows share a left edge

The chart's vertical axis was right-aligned, so every label's *end* lined up
and its `paddingLeft` did nothing visible. A top-level 卷2 with a short title
appeared further right than a nested 卷1 · 第2段 — the indent was in the code
and nowhere on the screen.

It is left-aligned now, indented by depth, like the timeline page and the
pickers already were. Two supports go with that:

- **A leaf keeps the caret's gutter.** Otherwise a moment's title starts where
  its sibling folders' arrows do and the column of titles goes ragged.
- **The whole row lights on hover.** Indenting moves a short label away from
  its marks, and this axis can run to hundreds of rows, so a full-width band
  under the pointer is what makes a row traceable across the plot.

## The chart shows where you are pointing, not what is selected

The horizontal axis used to keep a gold band on whichever column had last been
clicked, mirroring a selection that actually lives in the outline pane. The
vertical axis had no such thing, so the two halves of one figure disagreed
about what a highlight meant. Both are now the same: a translucent band follows
the pointer, and where the row and the column cross is the darkest patch on the
chart without anything being drawn there. Clicking a column still navigates —
it just no longer marks itself.

What a click does instead depends on one thing only: **whether the item can
still be opened.**

| clicked | does |
| --- | --- |
| anything with a caret | opens it — it is a group, whatever it is made of |
| a plan node with nothing under it | goes to the outline pane, on that node |
| a beat | goes to the writing page, scrolled to that beat |
| a chapter with no beats | goes to the writing page, at that chapter |
| a moment on the time axis | goes to the timeline page, on that moment |
| a volume with no chapters | nothing — neither a group nor a place |

The first version of this made an exception: a plan node navigated whether or
not it had children, reasoning that a parent node is still a node you can open.
That is true and beside the point — **on a chart, an item with a caret is a
fold, and clicking its title has to mean the same thing as clicking the caret.**
An author reading a folded 「2 青绫私信」 is looking at a stand-in for what is
inside it; taking them off the page instead is a different action wearing the
same clothes. Both axes now read the same way, and neither needs a special
case per kind.

A column is only ever drawn collapsed — an expanded one has given up its slot
and lives on the band — so "can be opened" needs no direction attached to it.

Where a row or column both folds and carries a title, the caret and the title
are **one button**, not two. Two adjacent controls doing the same thing is two
things to aim at and two identical accessible names to disambiguate in tests.

The crosshair is one piece of state rather than two `:hover` rules, because
only the topmost element under the pointer takes `:hover`; a row band and a
column band overlap, so the one painted later would swallow the other. A single
`onMouseMove` on the `<svg>` divides the offset by the row height and the
column width instead. Two things fall out of that:

- **Compare before setting.** Returning the held object when the cell has not
  changed keeps a pointer crossing a row from redrawing a chart that looks
  identical.
- **Memoise what the pointer must not pay for.** Resolving every position's
  story time is the expensive half of a redraw; `chronologyAxis` is behind a
  `useMemo` so hovering does not recompute it.

## A computed width has to count the controls, not just the text

The chart sizes each column from its longest label. Growing the caret pushed
the label out of its own column — but only for the columns that *had* a caret,
which is to say exactly the ones worth clicking. `columnWidth` now takes
whether a caret is drawn and reserves room for it.

It also measured the label with `.length`, which reads `1 沈砚入巡夜司` as nine
of something when it is a narrow digit, a narrow space and six hanzi roughly
twice as wide. `labelWidth` weights CJK against everything else instead.

Two rules: **whenever a width is measured from content, count what else is laid
out in that box** — padding, gaps and adjacent controls are part of the demand;
and **character count is not width in a Chinese interface.**

---

## The time tree is flattened to a folded frontier in two places, on purpose

`chronology.ts` and `versionRail.ts` each walk `timeOrder(work).flat` and
collapse it to whatever is currently showing: a folded folder becomes one entry
standing in for every moment inside it, an empty folder is skipped because it
holds no moment, and everything deeper than a folded folder is passed over. The
walk is the same shape in both — same `skipDeeperThan` guard, same
`timeNodesInFolder` call, same empty-folder skip.

They were not merged, and the reason is the output rather than the walk.
`chronologyRows()` returns `{ rows, rowOfPoint }` — a vertical axis where an
expanded folder keeps its own header row, because dropping it would leave no way
to fold it again. `versionRail()` returns `{ ticks, bands }` — a horizontal axis
where an expanded folder is *not* a tick at all but a labelled bar drawn above
the ticks it spans, because a bar is what makes the nesting legible when the
axis runs sideways. Unifying them means teaching one function to emit both
shapes, and the fold state itself is stored inverted on the two sides:
`defaultRowExpansion` holds the folders that are **open**, `defaultFolded` holds
the folders that are **shut**.

So this duplication is accepted, and it comes with an obligation:

- **Changing how folding works means changing both files.** Not "there is
  duplication here" — a concrete instruction. If you touch the empty-folder
  rule, the descendant-skipping rule, or what a folded folder stands in for,
  the change is wrong until it has landed in `chronology.ts` *and*
  `versionRail.ts`. A rule that holds on the timeline chart but not on a card's
  version rail is a bug the tests will not catch, because each file's tests
  only know about its own axis.
- **The inverted default sets are the trap.** `defaultRowExpansion(work)`
  returns folders to expand; `defaultFolded(work, viewingId)` returns folders to
  collapse. Passing one where the other is expected type-checks — both are
  `Set<string>` — and silently inverts the display.
- **A third axis should not add a third walk.** If something else needs the
  folded frontier, extract the walk at that point rather than copying it again;
  two is the accepted cost, three is not.

## Component Structure

<!-- Standard structure of a component file -->

(To be filled by the team)

---

## Props Conventions

<!-- How props should be defined and typed -->

(To be filled by the team)

---

## Styling Patterns

<!-- How styles are applied (CSS modules, styled-components, Tailwind, etc.) -->

(To be filled by the team)

---

## Accessibility

<!-- A11y requirements and patterns -->

(To be filled by the team)

---

## Common Mistakes

<!-- Component-related mistakes your team has made -->

- Using `flex-1` for an outline connector when the desired behavior is a centered fixed track.
- Attaching outline-card selection only to the title button, making metadata and whitespace inert.
- Adding a parent-layer delete shortcut that bypasses the rule that parents must become the主体层 before editing.
- Rendering an SVG chart's labels below the plot while its grouping bands sit above it, so folding an item throws it across the figure.
- Making an SVG label clickable via `<text onClick>` instead of a button in `foreignObject`, leaving it unreachable by role and by assistive technology.
- Removing an expanded item's own row or column without checking that something else can fold it back.
- Sharing one expansion set between two view modes, so a fold made in one silently applies to the other.
- Typing a shared affordance's glyph inline at every call site, so its size drifts and changing it means editing five files.
- Reaching for ▸/▾ (the *small* triangles) where ►/▼ is meant, then trying to fix the legibility with font size.
- Sizing a box from its text alone when a control is laid out inside it too.
- Measuring a label's width with `.length`, which counts a digit and a hanzi as the same.
- Sizing a solid glyph to match the text beside it, so it out-weighs what it is marking.
- Indenting rows by depth while right-aligning them, so the indent is in the code and not on the screen.
- Giving a tree's leaves no caret gutter, so their titles line up with their siblings' arrows.
- Reaching for `:hover` where two highlights overlap — only the topmost element under the pointer gets it.
- Recomputing a chart's whole model on a pointer move because the axis was built inline rather than memoised.
- Mirroring another pane's selection in a figure that has no other notion of selection.
- Putting a caret and its title in two separate buttons, giving one action two targets and two identical names.
- Making a foldable item's title do something other than fold it, so the row's two halves disagree.
- Adding more context to a view without making each unit of it smaller, turning "keep it all" into "scroll past it all".
- Leaving a row of a drag-reorderable list with no `onDragOver`, so the drop is refused and the drag silently springs back.
- Trusting the browser's hover resync in a list that reorders under a stationary pointer — `:hover` and `onMouseEnter` are equally wrong there.
- Leaving the drag ghost to the browser, which in a dense list snapshots more than the row you grabbed.
