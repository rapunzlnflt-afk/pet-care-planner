# Pawfolio — Pet Care Planner

The full Pawfolio app, a pet-care PWA sold on the CleartrackApps storefront. Pawfolio Free is free for good; Pawfolio Complete is an optional paid subscription unlocked with a license key.

**Live URL:** https://cleartrackapps.com/pet-care-planner/
**Product page:** https://cleartrackapps.com/pawfolio/
**Current version:** see `version.json` (the in-app "Check for updates" reads it)

Old Etsy links (`/go/pawfolio-etsy/`) redirect to the product page. Pawfolio is no longer sold or delivered as an Etsy download.

## Licensing

Pawfolio Complete keys are checked by the CleartrackApps key server (Supabase Edge Function `licenses`, source in the medical-records-keeper repo). Keys bought through Lemon Squeezy keep working through the fallback until 2027-03-01. A key works on up to 3 devices. Buyers who lose a key or hit the device limit email cleartrackapps@gmail.com.

## Repos in this project

This product has **two separate GitHub repos**. They are NOT linked — a commit to one does not update the other.

| Repo | What it is | Live URL |
|------|-----------|----------|
| **pet-care-planner** (this repo) | The full app — Pawfolio Free and Pawfolio Complete | https://cleartrackapps.com/pet-care-planner/ |
| **pet-care-planner-demo** | Cut-down demo for prospective buyers (resets data on refresh, Export/Import/Print disabled, etc.) | https://cleartrackapps.com/pet-care-planner-demo/ |

**If you change a feature, color, font, or layout that should appear in both, you have to commit it to BOTH repos.** The demo keeps its restrictions (demo banner, no license, no service worker, its own storage keys so it never touches the full app's data); see the demo repo's README.

## Files in this repo

| File | Purpose |
|------|---------|
| `index.html` | The live app that loads at the URL above |
| `version.json` | Read by the in-app "Check for updates" feature |
| `sw.js` | Service worker — controls PWA caching |
| `manifest.json` | PWA install manifest |
| `icon-192.png`, `icon-512.png` | App icons |
| `vendor/` | Leaflet (Clients map) and html2canvas (PDFs), vendored, no CDN |
| `chores.html`, `chores-core.js`, `chores.webmanifest` | To-Do List (formerly Pet Chores) family link page and shared UI (v3.63.0) |
| `NOTIFICATIONS.md`, `PUSH_SETUP.md`, `SITTER_INBOX.md`, `PET_CHORES.md` | Reminders, phone push, sitter inbox and To-Do List setup notes |

## Sitter inbox backend

Supabase migration 0009 + Edge Function `pawfolio-sitter-inbox` for Sitter mode and "Send to a sitter". Setup, deploy steps and local tests: [SITTER_INBOX.md](SITTER_INBOX.md).

## To-Do List (v3.63.0, Pawfolio Complete; Pet Chores in v3.62.0)

Household pet to-do list with a check-off link for each family member (no app, account or plan needed for them). Done or Skip with a reason, and a 7-day day-by-day Activity. Supabase migrations 0014 + 0015 + Edge Function `pawfolio-chore-share`. What it does, data, deploy steps and tests: [PET_CHORES.md](PET_CHORES.md).

## Shared devices and separate clients (Sitter mode, v3.42.1)

A form only updates an existing client when the clientId matches and the owner name is the same (trimmed, case-insensitive, spaces collapsed). If either name is empty, the clientId alone decides, as before. This covers a sitter's tablet or a family computer used by several people, where the old web form reused one clientId per sitter. To fix forms that were already filed under the wrong client, open a previous version on the client card and tap **Make this a separate client**: that version becomes its own client (new id and clientId, no photos) and is removed from the original's history. The old clientId is kept in `altClientIds`, so that person's later forms still land on their new card. The web form (rapunzlnflt-afk.github.io) now keeps its clientId per sitter inbox and owner name.

## Clients map (Sitter mode, v3.42.0)

Clients tab > **Map** shows every client with an address on one map, for planning visits. Free for sitters (part of Pawfolio Free).

- **Leaflet 1.9.4** is vendored in `vendor/leaflet/` (BSD-2-Clause, see `vendor/leaflet/LICENSE`; the `sourceMappingURL` comment was removed). No CDN. It is loaded only when the map opens, and it is in the `sw.js` precache.
- **Tiles:** OpenStreetMap standard tiles with attribution. The map needs internet; offline it shows a friendly message and still lists clients.
- **Geocoding:** OpenStreetMap Nominatim, one request at a time, at most one per second, only for clients without saved coordinates. A one-time notice comes first ("Client addresses are looked up with OpenStreetMap to place pins. Nothing else is sent.").
- **Stored on the client record** in `pawfolioSitterClients` as `geo: {lat, lng, addr, status, manual, q, at}`, so Save My Data backups carry it. `addr` is the address the spot came from; a client is looked up again only when that changes. Pins moved by hand (`manual: true`) are kept until the address changes.
- **Plan a route:** pick stops in order. iPhone/iPad (iOS 18.4+) open Apple Maps' unified directions URL (`maps.apple.com/directions`, up to 14 stops) with Google Maps as a fallback; elsewhere, and on older iOS, Google Maps directions (up to 10 stops). The route starts at the current location.

## Releasing a new version

When making a change that the user should see:

1. Bump `<meta name="app-version" content="X.X.X">` in `index.html`
2. Update `"version"` and `"released"` in `version.json`
3. Bump `CACHE_NAME` in `sw.js` (e.g. `pet-care-planner-241` → `pet-care-planner-242`) — this forces installed PWAs to flush their cache and pull the new files
4. Add any new files to `ASSETS` in `sw.js`
5. If the change is user-facing, also commit a parallel update to the `pet-care-planner-demo` repo

GitHub Pages auto-deploys from `main`. Live site updates ~1 minute after pushing.
