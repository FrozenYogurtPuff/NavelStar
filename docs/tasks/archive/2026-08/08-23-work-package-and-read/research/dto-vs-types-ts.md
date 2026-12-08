# What `GET /work` returns vs. `frontend/src/types.ts`

For the front-end half of child 1. The backend now serves the shape parent design 1.4 approved; `types.ts` has not caught up yet, so the two differ in exactly the ways listed here. `backend/tests/test_contract.py` asserts the backend side of every row below, and `test_top_level_shape_tracks_types_ts` parses `Work` straight out of `types.ts` so it fails the moment the two drift for any *other* reason.

Verify against a running service:

```bash
python3 -c "from backend.storage import seed_package; seed_package('/tmp/巡夜录.navelstar')"
python3 -m backend /tmp/巡夜录.navelstar --port 8000
curl -s http://127.0.0.1:8000/work | python3 -m json.tool
```

## 1. `Beat` — design 1.4 item 1 (approved)

Currently `{ id, title, start, end }`. The DTO sends:

```ts
export type Beat = {
  id: string;
  position: number;
  title: string;
  /** null when the beat could not be placed in the text at all. */
  range: BeatTextRange | null;
  color: string;
  tailFollowing: boolean;
};
```

`color`, `tailFollowing` and the nullable range currently live in three side Records in `frontend/src/session.tsx` (`:260`, `:270`, `:286`); they are now columns on `beat` and arrive on the beat itself. `start`/`end` are gone — they are `range.start` / `range.end`.

The stored ranges are **already paragraph-aligned**: the load-time `alignBeatRangesToParagraphs` pass (`frontend/src/session.tsx:291`) was a fixture-era conversion (parent design 1.3) and the read path must not re-align. `remapBeatRangesAfterTextChange` still runs when the text changes; its result is what gets written back. `backend/tests/test_seed.py::test_stored_beat_ranges_are_already_paragraph_aligned` holds the seed to this.

The sample work includes `b2` with `range: null` — a real case, not a placeholder.

## 2. `position` on the ordered types — design 1.4 item 2 (approved)

`Volume`, `Chapter`, `StoryLine`, `Material` and `TextRef` all gain `position: number`. `TimeNode` and `PlanNode` already have it.

Chapter positions restart at 0 inside each volume. The array order the DTO returns is already correct — volumes by their own `position`, volume-less chapters last, trees in pre-order — so `buildNarrativeOrder` and `buildTimeOrder` need no change.

## 3. `Chapter.version` — design 1.4 item 3 (approved)

`version: number` is served. Per design 3.2 there is **no** optimistic locking in the first version: nothing sends `expected_version`, no 409 conflict exists, and the save indicator has only `saving` / `saved` / `error`. The column and field exist so that reinstating conflict protection later is not a migration.

`wordCount` stays in the type but becomes server-computed and read-only — it is `text.length`, never stored.

## 4. `Work.revision` — **beyond design 1.4's list**

```ts
export type Work = {
  …
  revision: number;
};
```

Design 3.2 requires the global `work.revision` counter to be served with every read, but design 1.4's enumeration of `types.ts` changes predates that and does not mention it. It is the one field the DTO carries that no approved list named, so it is called out here rather than left for someone to trip over.

It is a weak "your view is stale" hint. It blocks nothing, and no write path waits on it. Structural writes bump it (`backend/timeline.py:delete_time_node`).

## 5. Unchanged

`concepts` and `relations` come back as `[]` — their tables belong to `08-15`, whose backend is deferred until this tree merges. `revisions`, `context`, `candidates`, `analysis`, `thread` also come back as `[]`: no table is created for them and the interfaces behind them are still mock-ups (design 1.4). The front end keeps the types; child 5 decides whether they keep coming from a seed.

`packageName` is derived from the package directory's name and is never stored, so renaming the folder does not rename the work.
