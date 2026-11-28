# Snacks as a family list (28 Nov 2026)

## Why
Per-person snacks (each person, each day, morning or afternoon, from `snack_eats`) were confusing: they only showed
inside each day's Balance, and there was nowhere to see the week's snacks. The household wants to pick the week's
snacks once, choose the day each is made, and see them on the Week tab. Snacks are a family batch: anyone has some.

## Goals
- A snacks step before Approve: tick snacks, pick make day(s), set batches; a keeps warning.
- A Snacks tile on the Week tab (draft or approved) that opens the same picker.
- A snack's make day puts it in that day's cooking (Today) and its ingredients in that delivery's shop, as makes do now.
- The day sheet says which snacks are about that day, and what's made that day.
- Claude suggests 2–3 snacks when planning (pre-ticked), never per person.

## Non-goals
- Per-person snack nutrition. The daily balance no longer counts snacks (fixed meal partners still count).
- Changing meal partners (overnight oats → boiled eggs): unchanged.

## Approaches
1. **New `week_snacks` table, makes from it (picked).** Shopping, Today and the recipe card already read "makes"
   (`weekMakes`), so only the source of makes changes.
2. Keep `snack_eats` and assign snacks to a fake "family" person: keeps the old shape, misleading data.
3. Store the list in `plan_weeks` as JSON: no per-row edits, harder to keep the household's own on a replan.

## Design
- **Data (migration 0031):** `week_snacks (plan_week_id, recipe_id, make_date, batches 0.5–6, added_by)`, unique
  per week, recipe and make day; RLS on the week's household. Backfill from `snack_eats` (one row per week, recipe and
  make day, 1 batch). `save_claude_week` takes `p_snacks` (replacing `p_eats`): Claude's rows replace Claude's, the
  household's stay. `snack_eats` is no longer read or written.
- **Makes:** a week snack makes `batches × base_portions` of its recipe on its make day; partner makes as before.
  A quick snack's day is the day it's bought (no cooking).
- **About on a day:** made on or before the day and within its `keeps_days` (quick: that day only).
- **App:** `SnackSheet` (picker; in approve mode its footer is Approve week), `SnacksTile` in the week grid, the
  day's Balance shows "Snacks about" and "Make today"; the per-person snack lines, "+ Add a snack" and the snack nudge go.
- **Claude:** `save_week_plan` `snacks: [{ recipe, make_date, batches }]`; HOW_TO_PLAN says 2–3 family snacks aimed
  at the household's gaps; context `householdSnacks` from the household's `week_snacks`; `get_week` lists the snacks.
- **Mac:** `scripts/basket.ts` reads `week_snacks`.

## Left to the builder
Layout of the picker and tile, wording, test fixtures.
