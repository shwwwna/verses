# Handoff: Verses PWA

Last updated 2026-12-10.

## What it is
A no-build PWA for reading the Bible verses behind Buffalo Creative's scripture songs.
Spotify profile: open.spotify.com/user/buffalocreative

## Decisions made with the owner
| Topic | Decision |
|---|---|
| Translation | KJV (default), WEB and ESV, user toggles. KJV/WEB bundled in `data/bible/`. ESV via API, loaded per opened song, max 500 verses stored. |
| ESV key | Never in the repo. Cloudflare Worker proxy in `proxy/`; local dev uses gitignored `js/config.local.js`. |
| Song data | Pull from Spotify, owner maps verses in-app (`#/map`). |
| Features | Search, saved songs + offline, sing-along ("lyrics view"). |
| Lyrics | Songs sing the verse as written, so sing-along shows scripture. Optional `lyrics` field overrides. |
| Repo | `shwwwna/verses`, owner wants it public with GitHub Pages. |

## Status
- Done: app built, browser-tested (mobile viewport, search, toggle, sing-along, favorites, map editor, offline via service worker). Spotify import script tested against mocked API only.
- Pushed to `main` on github.com/shwwwna/verses. **Repo is currently private**: Claude sessions can only create private repos and cannot change repo settings or enable Pages.
- Preview (private to owner, Claude artifact): https://claude.ai/artifact/4aovtHrFRh6bPXu8yjP12G
  Sandbox limits there: no service worker/offline, no Spotify iframes, Export/Discard buttons inert.
- `data/songs.json` holds 3 **sample** songs (no Spotify IDs). Real catalog not imported yet.

## Blocked on the owner
- Deploy the ESV proxy and set `ESV_PROXY_URL` (README, "ESV setup").
1. Make repo public: Settings > General > Change visibility.
2. Enable Pages: Settings > Pages > Deploy from branch `main`, `/ (root)`. Live URL: https://shwwwna.github.io/verses
3. Spotify import: add repo secrets `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, then Actions > "Import songs from Spotify" > Run, with the artist ID (part after `open.spotify.com/artist/`). Owner said songs are on both an artist page and the profile's playlists; artist link not yet provided.
4. Map verses at `#/map`, Export, commit over `data/songs.json`.

Spotify hosts were blocked from the Claude session network and the owner declined entering credentials there, so the import was moved to a GitHub Action.

## Next steps once unblocked
- Verify the live Pages URL: loads, installs (manifest/icons), works offline, Spotify embeds play.
- After import, review dedupe (album vs single titles) and remove any non-scripture tracks.
- Bump `VERSION` in `sw.js` on any shell change (index.html, css/, js/).

## Layout
```
index.html, manifest.webmanifest, sw.js
css/app.css
js/app.js      views + hash router (#/, #/song/:id, #/favorites, #/settings, #/map)
js/bible.js    passage loading: bundled KJV/WEB, ESV API + capped cache
js/config.js   ESV proxy URL
proxy/         Cloudflare Worker holding the ESV key
js/books.js    66 books, aliases, reference parser ("Ps 23:1-3", "John 1:1-2:5")
data/songs.json
data/bible/{kjv,web}/<book>.json   { name, chapters: [[verse,...],...] }, WEB poetry keeps "\n"
scripts/build-bible.mjs     regenerate Bible JSON from npm bible-kjv + world-english-bible
scripts/import-spotify.mjs  merge Spotify tracks into songs.json, preserves refs/lyrics
.github/workflows/import-spotify.yml   manual workflow, commits songs.json
```

## Known caveats
- KJV psalm superscriptions are merged into verse 1 (e.g. "A Psalm of David. The LORD is my shepherd...").
- WEB intentionally omits a few verses (Acts 8:37, 15:34, 24:7, Luke 17:36, Romans 16:25); the app labels them.
- Reference validation checks syntax and book name, not chapter/verse ranges; out-of-range refs show an error on the song page.
- Spotify's Web API terms and dev-mode limits change; the import script hasn't been run against the live API.
