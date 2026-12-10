# Verses

A Progressive Web App for reading and memorizing the Bible verses behind Buffalo Creative's songs.

- **Songs**: every track with the scripture it's drawn from, plus the Spotify player.
- **KJV / WEB / ESV toggle**: KJV and WEB are public domain and bundled. ESV is fetched from Crossway's API when you open a song.
- **Memorize**: tap Memorize on any song to learn its passage in four steps: Read (with read-aloud), Blanks, First letters, then Recite from memory by typing each word's first letter or by saying it and grading yourself. Passages then come back for review on a spaced schedule (1 day, 3 days, about a week, then weeks). The Memorize tab shows what's due, a daily streak and progress per passage, and has a "Name the reference" quiz.
- **Sing along**: full-screen, one verse at a time, large type, and the screen stays awake. Words can be cut to first letters or hidden, to sing from memory; tap to check.
- **Search**: by song title, book, reference or any word in the verses. In ESV, word search only covers passages you've opened recently.
- **Saved & offline**: save songs on the device. KJV and WEB verses are cached, so they read offline. ESV keeps up to 500 recently read verses.
- **Back up**: More > Back up saves memorization progress, saved songs and playlists to a file; Restore merges one back in.
- **Map verses** (`#/map`): the artist assigns references to each track and exports `songs.json`.

No build step. Plain HTML, CSS and JavaScript modules.

## Run locally

Needs [Node.js](https://nodejs.org/) (any recent version). No install step.

```sh
npm start
```

This serves the app at <http://localhost:8000> and opens it in your browser. If 8000 is busy it uses the next free port. Stop it with Ctrl+C.
Use `PORT=3000 npm start` for a specific port.

Unit tests for the memorization logic (scheduling, streaks, word splitting) need no install either:

```sh
npm test
```

Because the app uses a service worker, a page you loaded earlier can stay cached. If you see old code, do a hard reload (Ctrl+Shift+R) or clear the site data in DevTools.

## ESV setup

Get a free non-commercial key at <https://api.esv.org/>. The key must never be committed.

**Local development:** create `js/config.local.js` (gitignored):

```js
export const ESV_API_KEY = 'your-key';
```

**Public site:** deploy the proxy in `proxy/` to Cloudflare Workers, which keeps the key on the server.

```sh
cd proxy
npx wrangler login
npx wrangler deploy
npx wrangler secret put ESV_API_KEY
```

Put the URL that `deploy` prints into `ESV_PROXY_URL` in `js/config.js`, bump `VERSION` in `sw.js`, and commit.
If the site moves to another domain, update `ALLOWED` in `proxy/worker.js`.

Until then, the public site shows "ESV isn't set up yet"; KJV and WEB work regardless.

## Publish

The site is served by the Cloudflare Worker `verses` (root `wrangler.toml`) at <https://verses.bysnstudio.com>.
The Worker is connected to this repo (Workers Builds), so every push to `main` deploys automatically.
Check a deploy under Workers & Pages > verses > Deployments.

To deploy by hand from the repo root: `npx wrangler deploy`.

After changing any app shell file (HTML, CSS, JS, icons, manifest), bump `VERSION` in `sw.js` so installed copies pick up the change.
On a phone, open the site and choose **Add to Home Screen**. A changed icon only shows after removing the home-screen app and adding it again.

## Add songs from Spotify

1. Create an app at <https://developer.spotify.com/dashboard> to get a Client ID and Client Secret.
2. Add them as repository secrets `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`
   (Settings > Secrets and variables > Actions).
3. Actions tab > **Import songs from Spotify** > Run workflow. You can paste the artist ID
   (the part after `open.spotify.com/artist/`). It also scans public playlists of the
   `buffalocreative` Spotify user and keeps only tracks by the artist.

Or run it locally: `SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... node scripts/import-spotify.mjs`

Re-running is safe: verse mappings and lyrics you've already set are kept, and the sample songs are removed once real tracks exist.

## Map verses to songs

Open the app, go to **More > Map verses**, and type references per song, separated by semicolons:
`Psalm 23:1-6; John 3:16`. Accepted forms: `John 3:16`, `Romans 8:28-39`, `Psalm 23` (whole chapter),
`John 1:1-2:5`, and common abbreviations (`Ps`, `Rom`, `1 Cor`...). Edits preview on your device only.
**Export songs.json** and commit it over `data/songs.json` to publish.

Leave **Custom lyrics** empty when the song sings the verse as written; sing-along then shows the scripture.

## Data

`data/songs.json`:

```json
{
  "artist": { "name": "Buffalo Creative", "spotifyUser": "buffalocreative", "spotifyArtistId": null },
  "songs": [
    { "id": "psalm-23", "title": "…", "spotifyTrackId": "…", "album": null, "artwork": null,
      "refs": ["Psalm 23:1-6"], "lyrics": null }
  ]
}
```

`data/bible/{kjv,web}/<book>.json` is generated by `scripts/build-bible.mjs` from the npm packages
`bible-kjv` and `world-english-bible`. Both texts are public domain. A few verses are intentionally
absent from the WEB (for example Acts 8:37), and the app labels them. The KJV source merges psalm
titles ("A Psalm of David.") and Psalm 119's acrostic letters into the verse text; the build moves them
to a `headings` map in `psalms.json`, so verse 1 reads, and is memorized, as printed.

When you change files in the app shell (`index.html`, `css/`, `js/`), bump `VERSION` in `sw.js` so installed copies update.
When you change files in `data/bible/`, bump `BIBLE` in `sw.js` too.

## Memorization data

Progress stays on the device, in localStorage under `memory` (see `js/memory.js`):

```json
{
  "items": {
    "psalm-23-1-2": { "added": "2026-12-10", "due": "2026-12-13", "interval": 3, "ease": 2.5,
      "reps": 2, "lapses": 0, "last": "2026-12-10", "best": 96, "t": "kjv" }
  },
  "log": { "2026-12-10": 2 }
}
```

Each song is one passage to learn, keyed by song id. Scheduling is SM-2 style: a good recital multiplies
the gap by `ease` (1 day, 3, 8, 20...), forgetting resets it to 1 day, and practicing before a passage is
due never pushes its review out. A typed recital is graded by the share of words whose first letter was
right on the first try: 100% easy, 90% good, 70% hard, below that forgotten (a first recital,
minutes after reading, tops out at good). A passage counts as memorized
once its gap reaches 21 days. Practice uses the translation selected in the top bar.
