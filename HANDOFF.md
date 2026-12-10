# Handoff: Verses PWA

Last updated 2026-12-10.

## What it is
A no-build PWA for reading and memorizing the Bible verses behind Buffalo Creative's scripture songs.
Spotify profile: open.spotify.com/user/buffalocreative

## Decisions made with the owner
| Topic | Decision |
|---|---|
| Translation | KJV (default), WEB and ESV, user toggles. KJV/WEB bundled in `data/bible/`. ESV via API, loaded per opened song, max 500 verses stored. |
| ESV key | Never in the repo. Cloudflare Worker proxy in `proxy/`; local dev uses gitignored `js/config.local.js`. |
| Song data | Pull from Spotify, owner maps verses in-app (`#/map`). |
| Features | Search, saved songs + offline, sing-along ("lyrics view"), memorization. |
| Goal | Help users memorize verses (asked 2026-12-10: "add more features" toward that). |
| Lyrics | Songs sing the verse as written, so sing-along shows scripture. Optional `lyrics` field overrides. |
| Repo | `shwwwna/verses`, owner wants it public with GitHub Pages. |

## Memorization design (chosen by Claude, not yet reviewed by the owner)
- One song = one passage to learn, keyed by song id. Progress is local only (localStorage `memory`), with file backup/restore in More.
- Learn page steps: Read (device read-aloud), Blanks (25-100% hidden), First letters, Recite (type each word's first letter, or say it and self-grade).
- Reviews are SM-2 style: gaps of 1, 3, 8, 20 days... Forgetting resets to 1 day; early practice never delays a review; memorized at a 21-day gap.
- Practice follows the top-bar translation; the learn page offers to switch back if a passage was last recited in another one.
- Also: Memorize tab with due list, streak and 7-day strip; due badge on the tab and a card on the home screen; "Name the reference" quiz; sing-along can show first letters only or no words.

## Status
- 2026-12-10: memorization added (Memorize tab, learn page `#/learn/:id`, review `#/review`, quiz `#/quiz`, sing-from-memory, backup/restore) and KJV psalm titles moved out of verse 1. Browser-tested at 390px and 320px, light/dark, KJV/WEB; ESV untested here (proxy host blocked from the session). Unit tests: `node --test`.
- Done: app built, browser-tested (mobile viewport, search, toggle, sing-along, favorites, map editor, offline via service worker). Spotify import script tested against mocked API only.
- Pushed to `main` on github.com/shwwwna/verses. **Repo is currently private**: Claude sessions can only create private repos and cannot change repo settings or enable Pages.
- Preview (private to owner, Claude artifact): https://claude.ai/artifact/4aovtHrFRh6bPXu8yjP12G
  Sandbox limits there: no service worker/offline, no Spotify iframes, Export/Discard buttons inert.
- `data/songs.json` holds 320 songs and `data/fighter-verses.json` 212, all with Spotify track IDs (checked 2026-12-10).

## Blocked on the owner
- Deploy the ESV proxy and set `ESV_PROXY_URL` (README, "ESV setup").
- Hosting: live at https://verses.bysnstudio.com via the Cloudflare Worker `verses`; pushes to `main` auto-deploy (Workers Builds). GitHub Pages is no longer used. 2026-12-10: the icon refresh had never been deployed because deploys were manual; fixed with a manual deploy, then the Git link.
1. Spotify import: add repo secrets `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, then Actions > "Import songs from Spotify" > Run, with the artist ID (part after `open.spotify.com/artist/`). Owner said songs are on both an artist page and the profile's playlists; artist link not yet provided.
2. Map verses at `#/map`, Export, commit over `data/songs.json`.

Spotify hosts were blocked from the Claude session network and the owner declined entering credentials there, so the import was moved to a GitHub Action.

## Next steps once unblocked
- Verify the live URL: loads, installs (manifest/icons), works offline, Spotify embeds play.
- After import, review dedupe (album vs single titles) and remove any non-scripture tracks.
- Bump `VERSION` in `sw.js` on any shell change (index.html, css/, js/).

## Layout
```
index.html, manifest.webmanifest, sw.js
css/app.css
js/app.js      views + hash router (#/, #/song/:id, #/memorize, #/learn/:id, #/review, #/quiz, #/favorites, #/settings, #/map)
js/memory.js   memorization: schedule, streak, storage, word splitting (pure, unit-tested)
js/practice.js practice steps UI: Read (speech), Blanks, Letters, Recite
js/bible.js    passage loading: bundled KJV/WEB, ESV API + capped cache
js/config.js   ESV proxy URL
proxy/         Cloudflare Worker holding the ESV key
js/books.js    66 books, aliases, reference parser ("Ps 23:1-3", "John 1:1-2:5")
data/songs.json
data/bible/{kjv,web}/<book>.json   { name, chapters: [[verse,...],...] }, WEB poetry keeps "\n"; KJV psalms.json adds headings
scripts/build-bible.mjs     regenerate Bible JSON from npm bible-kjv + world-english-bible
scripts/import-spotify.mjs  merge Spotify tracks into songs.json, preserves refs/lyrics
.github/workflows/import-spotify.yml   manual workflow, commits songs.json
tests/memory.test.mjs       node --test
```

## Known caveats
- KJV psalm titles and Psalm 119's acrostic letters are now separate headings (fixed 2026-12-10).
- Memorization progress lives only in the browser's storage; clearing site data deletes it unless backed up. The app asks for persistent storage when the first passage is added.
- Read-aloud uses the device's speech voices; quality varies, and some browsers have none.
- WEB intentionally omits a few verses (Acts 8:37, 15:34, 24:7, Luke 17:36, Romans 16:25); the app labels them.
- Reference validation checks syntax and book name, not chapter/verse ranges; out-of-range refs show an error on the song page.
- Spotify's Web API terms and dev-mode limits change; the import script hasn't been run against the live API.
