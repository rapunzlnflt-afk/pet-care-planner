# To-Do List (v3.63.0, Pawfolio Complete)

Household pet jobs (feed, walk, litter, water...) with a check-off link for each family member. Called **Pet Chores** in v3.62.0; file names (`chores.html`, `chores-core.js`), storage keys and server names keep the old "chores" wording so existing links and data keep working.

## What it does

- **Owner (Pawfolio, Complete):** To-Do List tab with Today, Activity, Chores and Family. Only the owner adds or edits chores, people and pets (pets come from Pet Profiles).
- **Chores:** name, icon, pet (or all pets), schedule (every day at one or more times, each its own check-off, such as Breakfast and Dinner; every N days; once a week) and whose job (a person or Anyone; anyone can still tap Done).
- **Family links:** each person gets their own link (`chores.html#t=<secret>`). No app, account or paid plan. The page is titled "To-Do Today"; its heading uses the household's pets ("For Daisy today", "For Biscuit & Maple today", "For Biscuit, Maple & Pip today", 4 or more: "For the fur-kids today"), with "Ava · Shared by Mom from Pawfolio" under it. Check-off only: Today (Overdue / Due now / Later today / Done, "Done by Ava at 7:22 AM"), Done, Skip, undo their own taps within 5 minutes, and Activity. The owner can Share link, Turn off and Remove per person. A turned-off link shows "This link was turned off. Ask <owner> to send a new one."
- **Skip (v3.63.0):** anyone (owner and family links) can skip a chore for today. A small sheet asks for a reason: Bad weather, Pet not feeling well, Vet's instructions, Pet is away (boarding, groomer, vet), Ran out of food or supplies, Not needed today, or Other (needs a short note, up to 60 characters). Everyone sees "Skipped by Dad · Bad weather · 6:10 PM". Family can undo their own skip within 5 minutes; the owner can undo their own taps for the rest of the day (as before).
- **Double-tap protection:** one done-or-skip per chore, time and day (a unique key on the server). A second tap, from anyone, gets "Already done by Ava at 7:22 AM" or "Already skipped by Dad · Bad weather".
- **Activity (v3.63.0):** the last 7 days, day by day (Today open, the other days fold away). Each chore that was due shows Done by X · time, Skipped by X · reason · time, or Missed (past days only). Days before a chore was added, or before its schedule last changed, are never called Missed. On top: this week's done counts per person, a skips-by-reason line ("5 skipped · Bad weather 2 · ...") and the missed count. Same on the owner screen and the link page.
- **History:** 7 days everywhere. The owner's phone drops check-offs older than that.
- **Free users** see the same Pawfolio Complete intro lock as the other Complete tabs.

## Data

- On the phone: `pawfolioChores` (chores, people, the last 7 days of check-offs and skips; in Save My Data backups). Link secrets: `pawfolioChoreLinks`, never backed up. After restoring a backup on a new phone, links show "made on another phone"; tap New link to send a fresh one.
- Nothing is uploaded until the owner makes the first link. Then the app sends the owner's first name, people's first names and colours, pet names and the chores, and pulls check-offs back every minute while the tab is open. No records, vets, notes or medications. Skip notes are only what someone types for "Other". The server keeps only a hash of each link secret.
- The server does not check the licence. If a subscription lapses, existing family links keep working until the owner turns them off (the tab itself locks, and chores stay on the phone).

## Files

| File | Purpose |
|------|---------|
| `chores-core.js` | Shared UI and rules (owner screen + family page). Byte-identical copy in the demo repo. |
| `chores.html`, `chores.webmanifest` | The family link page |
| `supabase/migrations/0014_pawfolio_chores.sql` | Tables, RLS and RPCs (idempotent) |
| `supabase/migrations/0015_pawfolio_chores_skip.sql` | v3.63.0: skips with reasons, chore start days, new owner/member functions (additive, idempotent) |
| `supabase/functions/pawfolio-chore-share/index.ts` | Edge Function for link holders (state / done / skip / undo). One file, only esm.sh imports. |
| `supabase/tests/pawfolio-chore-share/` | Local tests (no Supabase account needed) |

## Going live (v3.63.0)

Not deployed by this PR. In this order:

1. **SQL:** Supabase dashboard → SQL Editor → New query → paste all of `supabase/migrations/0015_pawfolio_chores_skip.sql` → Run. Safe to run twice. The live v3.62.0 app and function keep working with it (they never see skips).
2. **Function:** Edge Functions → `pawfolio-chore-share` → Code → replace everything with `supabase/functions/pawfolio-chore-share/index.ts` → Deploy. Keep "Verify JWT" off.
3. **Merge** to `main` (GitHub Pages publishes the new `chores.html`, `chores-core.js` and `sw.js`).

Old cached copies of the app or link page keep working during the switch; they just don't show skips until they update.

## Tests

```
cd supabase/tests/pawfolio-chore-share
./run.sh                       # PGlite + Deno, three passes:
                               #  1a new SQL + new function, v3.62.0 client checks (e2e.mjs, 80)
                               #  1b new SQL + new function, skips (e2e-skip.mjs, 56)
                               #  2  new SQL (0015 applied twice) + the v3.62.0 function (legacy/), e2e.mjs (80)
python3 browser-check.py OUT   # phone-size browser run of the app and link page (needs the fake server: SERVE_ONLY=1 ./run.sh, and a static server on :8100)
```
