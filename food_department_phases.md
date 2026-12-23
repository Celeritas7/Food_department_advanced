# Food Department — Implementation Phases (refreshed)

Each phase below was checked against the code on 2026-12-23.

| Phase | Status |
|---|---|
| A — UI polish | ✅ Built |
| A polish — simpler dish cards | ✅ Built |
| B — Reminders + Buy dialog | ✅ Built |
| C — Revert, Used up, Stock toggle | ✅ Built |
| D — Automatic priority | ✅ Built |
| 1 — Quick fixes | ✅ Merged (PR #31) |
| 2 — Real data check | 🔧 In progress |
| 3 — Fill the gaps in the data | ⏳ Pending |
| 4 — Bigger changes | ⏳ Pending, plan needs approval first |

Phases 1–4 here are the current plan. They are not the same as the feature
phases in the files named `*_PHASE1.md` to `*_PHASE7.md` (pantry, scaling,
aliases, equipment, fermentation, release, database), which are finished.

---

## Phase A — UI polish ✅ SHIPPED

Committed as `58b9e46` on `main`. Live on `celeritas7.github.io/Food_department_advanced`.

**Delivered:**
- Status chip hidden on Planned / In Progress / Cooked / Fridge tabs (visible on Menu Planner + All)
- Priority displayed via card color — 4px left-border stripe + soft background tint
  - high = numeric priority 1–2 (coral `#D97757`)
  - normal = priority 3 (warm tan `#C4B697`)
  - low = priority 4–5 (sage `#7AAD89`)
- Priority legend strip below the tab row
- 2-column CSS grid by default with `⊞ / ≡` toggle in header, persisted in `localStorage.fd_dishes_layout`
- Grid mode: 14px clamped-2-line title, icon-only action buttons
- List mode: full-text action buttons
- Shop tab top-level split: 🥕 Groceries / 🧴 General, persisted in `localStorage.fd_shop_top_tab`
- Existing To Buy / In Stock / Use It Up sub-filters + Expiring + Cook These sit inside Groceries
- General = existing manual non-food shopping list
- Cook These dish cards in Shop also priority-color tinted

**Changed since:**
- Dishes now has 4 tabs (Plan, Cooking, Fridge, All); Planned and Cooked are chips. The status chip shows on Plan and All.
- "Use It Up" / Expiring moved from Shop to the Today screen ("Use soon"). In Stock is now a button at the bottom of Groceries.
- Shop has a third top tab: 🫙 Equipment.

**Key learnings:**
- Priority field is numeric (1–5), not string. Implementation correctly bound color variants to numeric ranges.
- GitHub Pages serves from `docs/` folder. Every ship requires `npm run build` + a separate commit of `docs/` artifacts. Src-only commits do not propagate to the live site.

---

## Phase A polish — simpler dish cards ✅ BUILT

All four changes are in `DishesPage.jsx`: no "Missing X" chip, no "N/M ingredients" line, no dish type chip (the type shows as the emoji), and the country chip hides when exactly one country is filtered.

What is missing is now one tap away: the Cook button reads "Need N more" and opens the list.

---

## Phase B — Reminder rework + Buy dialog ✅ BUILT

- **B1 Schema** ✅ — `reminder_next_due` column, `supabase/011_reminder_rework.sql`. Live.
- **B2 Buy dialog** ✅ — "Remind me in … days" and quick-pick amounts for g / ml / piece / pack, with the suggested amount highlighted (`BuyDialog.jsx`).
- **B3 Shop** ✅ — "🔔 Reminders Due" at the top of Groceries, most overdue first, with a Buy button (`ShopPage.jsx`).
- **B4 Ingredients page** ✅ — the "My Reminders" block is gone. Each ingredient has its own "Remind me" button.

**How due dates work** (`src/engines/reminders.js`):
- "Remind me" on the Ingredients page, or picking another number of days there, makes it due that many days from today.
- Buying with "Remind me in" filled in does the same and remembers the number of days.
- Buying with it left blank restarts an active reminder from the purchase date with the same number of days. Without a number of days, the old due date is cleared.

Reminders switched on from the Ingredients page before this was fixed may have no due date; switch them off and on again.

---

## Phase C — Prototype review refinements ✅ BUILT

- **C1 Revert** ✅ — ↩ on Cooked and In Fridge cards goes back one step. In Fridge → Cooked just moves the dish; Cooked → Planned asks whether to restore stock, because that is the step where it comes back. Runs in one database step (`fd_revert_dish`, `013` and `015`). Eaten / Wasted have a separate Undo (`fd_undo_eaten`); its remaining weak spot is in Phase 4.
- **C2 Used up** ✅ — "✓ Used up" asks Used or Wasted, sets stock to zero, logs it and offers Undo. It is on the Today screen's "Use soon" list, not in Shop.
- **C3 Stock toggle** ✅ — 📦 Stock on the Dishes page, off by default, shows as a list.
- **C4 Reminder position** ✅ — its own section above the shopping list.

---

## Phase D — Automatic priority ✅ BUILT

`src/engines/dynamicPriority.js`. An in-stock ingredient with 0–1 days left makes its dishes priority 1; 2–3 days left makes them priority 2. It only raises priority, and the priority you set yourself is never overwritten. Cards show why ("⬆ Milk · 1 day left"). Expired ingredients do not raise a dish; they show a warning.

---

# Current plan

Work on one phase at a time: stop and report after each, and start the next only when told to.

## Phase 1 — Quick fixes ✅ MERGED

- Dishes stored as "Not Planned" (5 on 2026-12-23) are read as "Not planned", which fixes their place in the All tab and in Manage, and Manage's count. Stored data is not changed.
- This file brought up to date.

## Phase 2 — Real data check 🔧 IN PROGRESS

- Short phone checklist: cook with changed amounts, store in fridge, Wasted, Undo, back to Planned with stock restored; and one fermentation log.
- Fix anything reported, each with a test.
- No database changes.

## Phase 3 — Fill the gaps in the data ⏳

- With read-only queries, list:
  - ingredients with stock `have_unknown` (65), most used in dishes first
  - dishes with no linked ingredients (10)
  - dishes with no `recipe_data` (13)
- The gaps are filled in through the app, not by a script.
- No database changes.

## Phase 4 — Bigger changes ⏳ (plan first, wait for approval)

- **One-step Undo of Wasted / Eaten.** Undo writes `last_cook_deductions` back in a second request (`restoreCookedAmounts` in `src/services/db.js`). If the app closes in between, the amounts are lost. Plan a database change that makes it one step.
- **Shared shopping list.** Send Food Department shopping requests to the Cost_management app and show them in Weekly_focus. First check what already exists.

---

## Build + deploy reminder

GitHub Pages serves `docs/` from `main`. For every change:

```
npm run verify        # tests, then builds docs/
git add <source files>
git commit -m "fix: <what changed>"
git add docs/
git commit -m "build: <what changed>"
```

Open a pull request with both commits; the site updates when it is merged. Source-only commits do not change the live site. Do not use `npm run deploy`.
