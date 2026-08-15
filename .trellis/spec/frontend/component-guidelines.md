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

---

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
