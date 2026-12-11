# Pet Chores (v3.62.0, Pawfolio Complete)

Household pet jobs (feed, walk, litter, water...) with a check-off link for each family member.

## What it does

- **Owner (Pawfolio, Complete):** Pet Chores tab with Today, Activity, Chores and Family. Only the owner adds or edits chores, people and pets (pets come from Pet Profiles).
- **Chores:** name, icon, pet (or all pets), schedule (every day at one or more times, each its own check-off, such as Breakfast and Dinner; every N days; once a week) and whose job (a person or Anyone; anyone can still tap Done).
- **Family links:** each person gets their own link (`chores.html#t=<secret>`). No app, account or paid plan. Check-off only: Today (Overdue / Due now / Later today / Done, "Done by Ava at 7:22 AM"), tap Done, undo their own taps within 5 minutes, and Activity (who did what, this-week counts). The owner can Share link, Turn off and Remove per person. A turned-off link shows "This link was turned off. Ask <owner> to send a new one."
- **Double-tap protection:** one check-off per chore, time and day (a unique key on the server). A second tap, from anyone, gets "Already done by Ava at 7:22 AM".
- **Free users** see the same Pawfolio Complete intro lock as the other Complete tabs.

## Data

- On the phone: `pawfolioChores` (chores, people, check-offs; in Save My Data backups). Link secrets: `pawfolioChoreLinks`, never backed up. After restoring a backup on a new phone, links show "made on another phone"; tap New link to send a fresh one.
- Nothing is uploaded until the owner makes the first link. Then the app sends the owner's first name, people's first names and colours, pet names and the chores, and pulls check-offs back every minute while the tab is open. No records, vets, notes or medications. The server keeps only a hash of each link secret.
- The server does not check the licence. If a subscription lapses, existing family links keep working until the owner turns them off (the tab itself locks, and chores stay on the phone).

## Files

| File | Purpose |
|------|---------|
| `chores-core.js` | Shared UI and rules (owner screen + family page). Byte-identical copy in the demo repo. |
| `chores.html`, `chores.webmanifest` | The family link page |
| `supabase/migrations/0014_pawfolio_chores.sql` | Tables, RLS and RPCs (idempotent) |
| `supabase/functions/pawfolio-chore-share/` | Edge Function for link holders (state / done / undo) |
| `supabase/tests/pawfolio-chore-share/` | Local tests (no Supabase account needed) |

## Going live

Not deployed by this PR. When ready:

1. Apply migration `0014_pawfolio_chores.sql` (SQL editor, or `supabase db push`).
2. `supabase functions deploy pawfolio-chore-share --no-verify-jwt`
3. Merge to `main` (GitHub Pages publishes `chores.html`, `chores-core.js` and the new `sw.js`).

Order matters: the server first, so links made right after the update can connect.

## Tests

```
cd supabase/tests/pawfolio-chore-share
./run.sh                       # migration + Edge Function on PGlite, 80 checks
python3 browser-check.py OUT   # phone-size browser run of the app and link page (needs the fake server: SERVE_ONLY=1 ./run.sh, and a static server on :8100)
```
