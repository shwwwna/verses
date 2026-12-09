// Pulls the artist's tracks from Spotify into data/songs.json.
// Existing songs keep their verse mapping (refs) and lyrics; new tracks are added with no verses yet.
//
//   SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... node scripts/import-spotify.mjs
//
// Optional:
//   SPOTIFY_ARTIST_ID   artist ID (the part after open.spotify.com/artist/). Saved to songs.json.
//   SPOTIFY_USER        Spotify user whose public playlists to scan (default: songs.json artist.spotifyUser)
//
// Get a Client ID and Secret at https://developer.spotify.com/dashboard (create an app; any redirect URI).
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const file = path.join(root, 'data/songs.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));

const { SPOTIFY_CLIENT_ID: id, SPOTIFY_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) {
  console.error('Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET first.');
  process.exit(1);
}

const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
  method: 'POST',
  headers: {
    Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
    'Content-Type': 'application/x-www-form-urlencoded',
  },
  body: 'grant_type=client_credentials',
});
if (!tokenRes.ok) throw new Error(`Spotify token request failed: ${tokenRes.status} ${await tokenRes.text()}`);
const { access_token: token } = await tokenRes.json();

async function api(url) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url.startsWith('http') ? url : `https://api.spotify.com/v1${url}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 429) {
      const wait = (+res.headers.get('retry-after') || 2) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} on ${url}: ${await res.text()}`);
    return res.json();
  }
  throw new Error(`Rate limited too many times on ${url}`);
}
async function all(url) {
  const items = [];
  for (let next = url; next; ) {
    const page = await api(next);
    items.push(...page.items);
    next = page.next;
  }
  return items;
}

const artistName = data.artist.name;
let artistId = process.env.SPOTIFY_ARTIST_ID || data.artist.spotifyArtistId;
if (!artistId) {
  const found = await api(`/search?type=artist&limit=10&q=${encodeURIComponent(artistName)}`);
  const exact = found.artists.items.filter((a) => a.name.toLowerCase() === artistName.toLowerCase());
  if (exact.length === 1) {
    artistId = exact[0].id;
    console.log(`Found artist "${exact[0].name}" (${artistId}). Pass SPOTIFY_ARTIST_ID if that's wrong.`);
  } else {
    console.log(`Couldn't pick one artist named "${artistName}" (${exact.length} exact matches). Set SPOTIFY_ARTIST_ID to include albums.`);
  }
}
if (artistId) data.artist.spotifyArtistId = artistId;

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60);
const titleKey = (s) => s.toLowerCase().replace(/\s*[-(\[].*(remaster|version|live|acoustic|instrumental).*$/i, '').replace(/[^\w]/g, '');
const found = new Map(); // titleKey -> track info (first seen wins: albums, then singles, then playlists)

function addTrack(t, album) {
  if (!t || !t.id || t.is_local) return;
  const byArtist = t.artists?.some((a) => (artistId ? a.id === artistId : a.name.toLowerCase() === artistName.toLowerCase()));
  if (!byArtist) return;
  const key = titleKey(t.name);
  if (found.has(key)) return;
  found.set(key, {
    title: t.name,
    spotifyTrackId: t.id,
    album: album?.album_type === 'single' ? null : album?.name ?? null,
    artwork: album?.images?.find((i) => i.width && i.width <= 320)?.url ?? album?.images?.[0]?.url ?? null,
  });
}

if (artistId) {
  const albums = await all(`/artists/${artistId}/albums?include_groups=album,single&limit=50`);
  albums.sort((a, b) => (a.album_type === b.album_type ? (a.release_date < b.release_date ? -1 : 1) : a.album_type === 'album' ? -1 : 1));
  for (const album of albums) {
    for (const t of await all(`/albums/${album.id}/tracks?limit=50`)) addTrack({ ...t, artists: t.artists }, album);
  }
  console.log(`Albums and singles: ${albums.length}`);
}

const user = process.env.SPOTIFY_USER || data.artist.spotifyUser;
if (user) {
  try {
    const playlists = await all(`/users/${encodeURIComponent(user)}/playlists?limit=50`);
    for (const pl of playlists) {
      const items = await all(`/playlists/${pl.id}/tracks?limit=100&fields=next,items(track(id,name,is_local,artists(id,name),album(name,album_type,images)))`);
      for (const it of items) addTrack(it.track, it.track?.album);
    }
    console.log(`Playlists scanned for ${user}: ${playlists.length}`);
  } catch (e) {
    console.log(`Skipped playlists for ${user}: ${e.message}`);
  }
}

// Merge: keep existing mapping, update metadata, append new tracks.
const existing = data.songs.filter((s) => !s.sample);
const byTrack = new Map(existing.map((s) => [s.spotifyTrackId, s]));
const ids = new Set(existing.map((s) => s.id));
let added = 0;
for (const info of found.values()) {
  const prev = byTrack.get(info.spotifyTrackId);
  if (prev) { Object.assign(prev, { title: info.title, album: info.album, artwork: info.artwork }); continue; }
  let sid = slug(info.title) || info.spotifyTrackId;
  while (ids.has(sid)) sid += '-2';
  ids.add(sid);
  existing.push({ id: sid, ...info, refs: [], lyrics: null });
  added++;
}
data.songs = existing.length ? existing : data.songs; // keep samples until there is real data
fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
console.log(`Done. ${found.size} tracks found, ${added} new. ${data.songs.filter((s) => !s.refs?.length).length} songs still need verses: map them at #/map in the app.`);
