import { TRANSLATIONS, getPassage, validateRef } from './bible.js';
import * as spotify from './spotify.js';
import { parseRef, BOOKS } from './books.js';

const $ = (sel, el = document) => el.querySelector(sel);
const main = $('#main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- state ----------
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { localStorage.setItem(key, JSON.stringify(value)); },
};
const state = {
  translation: store.get('translation', 'kjv'),
  favorites: new Set(store.get('favorites', [])),
  playlists: store.get('myPlaylists', []), // [{ id, name, songIds, spotifyId }]
  scale: store.get('scale', 1),
  theme: store.get('theme', 'auto'), // 'auto' | 'light' | 'dark'
  collection: store.get('collection', 'verses'),
  groupBy: store.get('groupBy', 'topic'), // home list: 'topic' | 'album' (Verses only) | 'book'
  all: {}, // collection id -> { data, published, usingDraft }
  data: null, // the current collection's { artist, songs, playlists }
  usingDraft: false,
};

// Separate song sources. Each has its own data file and its own unpublished mapping draft.
const COLLECTIONS = [
  { id: 'verses', name: 'Verses', file: 'data/songs.json', draftKey: 'songsDraft', groupLabel: 'Topic',
    intro: 'Scripture songs by Buffalo Creative, each sung straight from a Bible passage. Pick a song to read the verses behind it.' },
  { id: 'fighter', name: 'Fighter Verses', file: 'data/fighter-verses.json', draftKey: 'songsDraft:fighter', groupLabel: 'Topic',
    intro: 'Fighter Verses is a Bible memory program. These songs set each memory passage to music, so you can sing a verse until you know it by heart.' },
];
const currentCollection = () => COLLECTIONS.find((c) => c.id === state.collection);

async function loadSongs() {
  await Promise.all(COLLECTIONS.map(async (c) => {
    const res = await fetch(c.file, { cache: 'no-cache' });
    const published = await res.json();
    const draft = store.get(c.draftKey, null);
    state.all[c.id] = { data: draft || published, published, usingDraft: !!draft };
  }));
  if (!currentCollection()) state.collection = COLLECTIONS[0].id;
  useCollection(state.collection);
}

// Point state.data at a collection; setData keeps state.all in step when a view edits it.
function useCollection(id) {
  state.collection = id;
  store.set('collection', id);
  Object.assign(state, state.all[id]);
  $('#brand-name').textContent = currentCollection().name;
}
function setData(data, usingDraft) {
  Object.assign(state.all[state.collection], { data, usingDraft });
  Object.assign(state, { data, usingDraft });
}

// Songs from every collection, so saved songs and shared links work whichever one is showing.
const allSongs = () => Object.values(state.all).flatMap((c) => c.data.songs);
const songById = (id) => allSongs().find((s) => s.id === id);

// ---------- chrome ----------

function setScale(s) {
  state.scale = s;
  store.set('scale', s);
  document.documentElement.style.setProperty('--scale', s);
}

function setTranslation(t) {
  state.translation = TRANSLATIONS[t] ? t : 'kjv';
  store.set('translation', state.translation);
  document.querySelectorAll('.translation button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.t === state.translation)));
}
setTranslation(state.translation);
document.querySelectorAll('.translation button').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.t === state.translation) return;
  setTranslation(b.dataset.t);
  if (!state.data) return;
  render();
  prefetchForOffline();
}));

function setTheme(t) {
  state.theme = t;
  store.set('theme', t);
  const root = document.documentElement;
  if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t;
}
setTheme(state.theme);

function showBanner() {
  const el = $('#banner');
  if (!state.usingDraft) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = 'You are viewing your local verse mapping. <a href="#/map">Export it</a> to publish, or <button class="btn" type="button" id="discard-draft">Discard</button>';
  $('#discard-draft').onclick = () => {
    if (!confirm('Discard your local verse mapping? This cannot be undone.')) return;
    localStorage.removeItem(currentCollection().draftKey);
    setData(state.published, false);
    showBanner();
    render();
  };
}

// ---------- helpers ----------
function art(song, cls = 'art') {
  if (song.artwork) return `<img class="${cls}" src="${esc(song.artwork)}" alt="" loading="lazy">`;
  const initial = (song.title || '?').trim()[0].toUpperCase();
  return `<span class="${cls}" aria-hidden="true">${esc(initial)}</span>`;
}

const plain = (s) => s.replace(/\n/g, ' ');

async function passagesFor(song, options) {
  return Promise.all((song.refs || []).map((r) => getPassage(state.translation, r, options).catch((e) => ({ label: r, error: e.message }))));
}

function scriptureHTML(passage) {
  if (passage.error) return `<p class="error">${esc(passage.error)}</p>`;
  const poetic = passage.verses.some((v) => v.text.includes('\n'));
  let html = '';
  let lastC = null;
  for (const v of passage.verses) {
    if (passage.multiChapter && v.c !== lastC) html += `<div class="chap">Chapter ${v.c}</div>`;
    lastC = v.c;
    const text = v.text
      ? esc(v.text)
      : `<span class="omitted">This verse is not in the ${TRANSLATIONS[state.translation].name}.</span>`;
    html += `<p class="${poetic ? 'poem' : ''}"><span class="vn">${v.v}</span>${text}</p>`;
  }
  return html;
}

// Playlists in file order, each in its own track order. Songs in none are reachable through search.
function groupByPlaylist(songs, playlists = []) {
  if (!playlists.length) return [{ name: null, songs }];
  const byId = new Map(songs.map((s) => [s.id, s]));
  const groups = playlists.map((p) => ({ id: p.id || p.spotifyPlaylistId, spotifyId: p.spotifyPlaylistId, name: p.name, songs: p.songIds.map((id) => byId.get(id)).filter(Boolean) }));
  return groups.filter((g) => g.songs.length);
}

// One group per Bible book, in canonical order, by each song's first reference.
function groupByBook(songs) {
  const byBook = new Map();
  for (const s of songs) {
    const book = s.refs?.[0] && parseRef(s.refs[0])?.book;
    if (!book) continue;
    if (!byBook.has(book)) byBook.set(book, []);
    byBook.get(book).push(s);
  }
  return BOOKS.filter((b) => byBook.has(b)).map((b) => ({ id: 'book-' + b.slug, name: b.name, songs: byBook.get(b) }));
}

// ---------- copy to Spotify ----------
// Spotify's desktop app turns pasted track links into playlist tracks, so this needs no sign-in.
function copyForSpotify(songs, btn, statusEl) {
  const links = songs.filter((s) => s.spotifyTrackId).map((s) => `https://open.spotify.com/track/${s.spotifyTrackId}`);
  if (!links.length) { statusEl.textContent = 'None of these songs are on Spotify yet.'; return; }
  navigator.clipboard.writeText(links.join('\n')).then(() => {
    btn.textContent = `Copied ${links.length} ${links.length === 1 ? 'song' : 'songs'}`;
    statusEl.textContent = 'In the Spotify desktop app, create a playlist, click inside it and paste (Ctrl+V or ⌘V).';
  }, () => { statusEl.textContent = 'Couldn’t copy. Your browser blocked clipboard access.'; });
}
const copyButton = '<button class="btn" type="button" id="copy-spotify">Copy for Spotify</button>';

// ---------- my playlists ----------
const savePlaylists = () => store.set('myPlaylists', state.playlists);
const myPlaylist = (id) => state.playlists.find((p) => p.id === id);
function newPlaylist(name, songIds = []) {
  const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name.trim() || 'Untitled playlist', songIds, spotifyId: null };
  state.playlists.push(p);
  savePlaylists();
  return p;
}
// Share links carry the playlist in the URL, so no server is needed.
const encodeShare = (p) => btoa(unescape(encodeURIComponent(JSON.stringify({ n: p.name, s: p.songIds })))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function decodeShare(d) {
  try {
    const j = JSON.parse(decodeURIComponent(escape(atob(d.replace(/-/g, '+').replace(/_/g, '/')))));
    return typeof j.n === 'string' && Array.isArray(j.s) ? { name: j.n, songIds: j.s.filter((id) => typeof id === 'string') } : null;
  } catch { return null; }
}

async function syncToSpotify(p, statusEl) {
  if (!spotify.configured()) { statusEl.textContent = 'Spotify sync isn’t set up yet (missing Client ID).'; return; }
  if (!spotify.signedIn()) return spotify.signIn({ sync: p.id });
  const tracks = p.songIds.map(songById).filter((s) => s?.spotifyTrackId).map((s) => s.spotifyTrackId);
  if (!tracks.length) { statusEl.textContent = 'None of these songs are on Spotify yet.'; return; }
  statusEl.textContent = 'Syncing…';
  try {
    p.spotifyId = await spotify.syncPlaylist(p, tracks);
    savePlaylists();
    statusEl.innerHTML = `Synced. <a href="https://open.spotify.com/playlist/${encodeURIComponent(p.spotifyId)}" target="_blank" rel="noopener">Open in Spotify</a>`;
  } catch (e) { statusEl.textContent = e.message; }
}

// Dialog listing the user's playlists with a checkbox each, plus a field to start a new one.
function addToPlaylistDialog(song) {
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet';
  dlg.innerHTML = `<form method="dialog">
    <h2>Add to playlist</h2>
    <div class="checks">${state.playlists.map((p) => `<label><input type="checkbox" value="${esc(p.id)}" ${p.songIds.includes(song.id) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('') || '<p class="fine">No playlists yet.</p>'}</div>
    <label class="new-pl"><span class="skip">New playlist name</span><input type="text" placeholder="New playlist name" autocomplete="off"></label>
    <div class="actions"><button class="btn primary" value="ok">Done</button><button class="btn" value="cancel" formnovalidate>Cancel</button></div>
  </form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'ok') {
      dlg.querySelectorAll('.checks input').forEach((c) => {
        const p = myPlaylist(c.value);
        const has = p.songIds.includes(song.id);
        if (c.checked && !has) p.songIds.push(song.id);
        if (!c.checked && has) p.songIds = p.songIds.filter((id) => id !== song.id);
      });
      const name = $('.new-pl input', dlg).value.trim();
      if (name) newPlaylist(name, [song.id]);
      savePlaylists();
    }
    dlg.remove();
  });
  dlg.showModal();
}

function viewMyPlaylist(id) {
  const p = myPlaylist(id);
  if (!p) { main.innerHTML = `<p class="empty">That playlist isn't here. <a href="#/favorites">See your playlists</a></p>`; return; }
  const songs = p.songIds.map(songById).filter(Boolean);
  main.innerHTML = `
    <a class="back" href="#/favorites">‹ Saved</a>
    <h1>${esc(p.name)}</h1><p class="lede">${count(songs.length)}</p>
    <div class="actions">
      <button class="btn primary" type="button" id="sync">${p.spotifyId ? 'Update on Spotify' : 'Add to Spotify'}</button>
      ${copyButton}
      <button class="btn" type="button" id="pl-share">Share</button>
      <button class="btn" type="button" id="rename">Rename</button>
      <button class="btn" type="button" id="delete">Delete</button>
    </div>
    <p class="fine center" id="sync-status" aria-live="polite">${p.spotifyId ? `<a href="https://open.spotify.com/playlist/${encodeURIComponent(p.spotifyId)}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}</p>
    ${songs.length ? `<ol class="pl-songs">${songs.map((s, i) => `<li>
      <a href="#/song/${encodeURIComponent(s.id)}">${esc(s.title)}</a>
      <button type="button" data-move="-1" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(s.title)} up">↑</button>
      <button type="button" data-move="1" data-i="${i}" ${i === songs.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(s.title)} down">↓</button>
      <button type="button" data-remove="${i}" aria-label="Remove ${esc(s.title)}">✕</button></li>`).join('')}</ol>`
      : '<p class="empty">No songs yet. Open a song and tap “Add to playlist”.</p>'}`;
  p.songIds = songs.map((s) => s.id); // drop songs no longer in the catalog
  main.querySelector('.pl-songs')?.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.remove) p.songIds.splice(+b.dataset.remove, 1);
    else { const i = +b.dataset.i, j = i + +b.dataset.move; [p.songIds[i], p.songIds[j]] = [p.songIds[j], p.songIds[i]]; }
    savePlaylists();
    viewMyPlaylist(id);
  });
  $('#sync').onclick = () => syncToSpotify(p, $('#sync-status'));
  $('#copy-spotify').onclick = (e) => copyForSpotify(songs, e.currentTarget, $('#sync-status'));
  $('#rename').onclick = () => {
    const name = prompt('Playlist name', p.name);
    if (name?.trim()) { p.name = name.trim(); savePlaylists(); viewMyPlaylist(id); }
  };
  $('#delete').onclick = () => {
    if (!confirm(`Delete “${p.name}”? ${p.spotifyId ? 'The copy on Spotify stays.' : ''}`)) return;
    state.playlists = state.playlists.filter((x) => x !== p);
    savePlaylists();
    location.hash = '#/favorites';
  };
  $('#pl-share').onclick = async () => {
    const url = `${location.origin}${location.pathname}#/shared/${encodeShare(p)}`;
    if (navigator.share) { try { await navigator.share({ title: p.name, url }); } catch { /* cancelled */ } }
    else { await navigator.clipboard?.writeText(url); $('#pl-share').textContent = 'Link copied'; }
  };
}

function viewSharedPlaylist(d) {
  const shared = decodeShare(d);
  const songs = shared ? shared.songIds.map(songById).filter(Boolean) : [];
  if (!shared || !songs.length) { main.innerHTML = '<p class="empty">This playlist link doesn’t work. <a href="#/">See all songs</a></p>'; return; }
  main.innerHTML = `
    <h1>${esc(shared.name)}</h1><p class="lede">Shared playlist · ${count(songs.length)}</p>
    <div class="actions"><button class="btn primary" type="button" id="keep">Save to my playlists</button></div>
    <ul class="songs">${songs.map((s) => songCard(s)).join('')}</ul>`;
  bindFavToggles(main);
  $('#keep').onclick = () => { location.hash = `#/mine/${encodeURIComponent(newPlaylist(shared.name, songs.map((s) => s.id)).id)}`; };
}

// ---------- views ----------
const count = (n) => `${n} ${n === 1 ? 'song' : 'songs'}`;

// Home (no playlistId) lists the playlists; a playlist page lists its songs. Searching lists matching songs.
async function viewSongs(query = '', playlistId = null) {
  // Both collections share the same topics; Verses keeps its album playlists as a second view.
  const topicGroups = groupByPlaylist(state.data.songs, state.data.topics || state.data.playlists);
  const albumGroups = state.data.topics ? groupByPlaylist(state.data.songs, state.data.playlists) : [];
  const hasTopics = !!topicGroups[0]?.name;
  const bookGroups = hasTopics ? groupByBook(state.data.songs) : [];
  const byMode = { topic: topicGroups, album: albumGroups, book: bookGroups };
  const mode = byMode[state.groupBy]?.length ? state.groupBy : 'topic';
  const groups = byMode[mode];
  const groupOptions = [['topic', currentCollection().groupLabel], ...(albumGroups.length ? [['album', 'Album']] : []), ['book', 'Book']];
  const playlist = playlistId && [...topicGroups, ...albumGroups, ...bookGroups].find((g) => g.id === playlistId);
  if (playlistId && !playlist) { main.innerHTML = `<p class="empty">That playlist isn't here. <a href="#/">See all playlists</a></p>`; return; }
  const songs = playlist ? playlist.songs : state.data.songs;
  const route = location.hash.split('?')[0] || '#/';
  main.innerHTML = `
    ${playlist
      ? `<a class="back" href="#/">‹ All playlists</a><h1>${esc(playlist.name)}</h1><p class="lede">${count(songs.length)}</p>
        <div class="actions">${playlist.spotifyId ? `<a class="btn" href="https://open.spotify.com/playlist/${encodeURIComponent(playlist.spotifyId)}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}${copyButton}</div>
        <p class="fine center" id="copy-status" aria-live="polite"></p>`
      : `<div class="seg collections" role="radiogroup" aria-label="Collection">${COLLECTIONS.map((c) =>
          `<button type="button" role="radio" data-collection="${c.id}" aria-checked="${c.id === state.collection}">${esc(c.name)}</button>`).join('')}</div>
        <h1>${esc(currentCollection().name)}</h1><p class="lede">${esc(currentCollection().intro)}</p>`}
    <label class="search">
      <span class="skip">Search songs and verses</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="search" id="q" placeholder="${playlist ? 'Search this playlist' : 'Search a song, book or word'}" value="${esc(query)}" autocomplete="off">
    </label>
    ${!playlist && hasTopics ? `<div class="seg group-by" role="radiogroup" aria-label="Group by">${groupOptions.map(([v, l]) =>
      `<button type="button" role="radio" data-group-by="${v}" aria-checked="${mode === v}">By ${l.toLowerCase()}</button>`).join('')}</div>` : ''}
    <div id="list"></div>`;
  const input = $('#q');
  const list = $('#list');
  if (playlist) $('#copy-spotify').onclick = (e) => copyForSpotify(songs, e.currentTarget, $('#copy-status'));
  main.querySelectorAll('[data-collection]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.collection === state.collection) return;
    useCollection(b.dataset.collection);
    showBanner();
    history.replaceState(null, '', '#/');
    render();
    prefetchForOffline();
  }));

  main.querySelectorAll('[data-group-by]').forEach((b) => b.addEventListener('click', () => {
    state.groupBy = b.dataset.groupBy;
    store.set('groupBy', state.groupBy);
    render();
  }));

  // Load passage text for search and snippets.
  const texts = new Map();
  await Promise.all(songs.map(async (s) => texts.set(s.id, await passageText(s))));

  const draw = () => {
    const q = input.value.trim().toLowerCase();
    if (!q && !playlist && hasTopics) {
      const isFull = (g) => g.name.includes('Full Collection');
      const ordered = [...groups.filter(isFull), ...groups.filter((g) => !isFull(g))];
      list.innerHTML = `<ul class="songs">${ordered.map((g) => `<li><a class="playlist-row" href="#/playlist/${encodeURIComponent(g.id)}">
        <span>${esc(g.name)}</span><span class="n">${count(g.songs.length)}</span><span aria-hidden="true">›</span></a></li>`).join('')}</ul>`;
      return;
    }
    const results = songs.filter((s) => {
      if (!q) return true;
      return [s.title, s.album, ...(s.refs || []), texts.get(s.id)].some((f) => f && f.toLowerCase().includes(q));
    });
    if (!results.length) {
      list.innerHTML = `<p class="empty">No songs match “${esc(input.value)}”.</p>`;
      return;
    }
    list.innerHTML = `<ul class="songs">${results.map((s) => songCard(s, texts.get(s.id), q)).join('')}</ul>`;
  };
  bindFavToggles(list);
  input.addEventListener('input', () => {
    draw();
    history.replaceState(null, '', input.value ? `${route}?q=${encodeURIComponent(input.value)}` : route);
  });
  draw();
}

// Plain verse text of a song's passages, for search and snippets.
// Lists only use text already on the device, so they never wait on the ESV API.
async function passageText(s) {
  const ps = await passagesFor(s, { savedOnly: true });
  return ps.filter((p) => !p.error).flatMap((p) => p.verses.map((v) => plain(v.text))).join(' ');
}

// Song list item shared by the Songs and Saved tabs; q highlights a search match in the snippet.
function songCard(s, t = '', q = '') {
  let snippet = esc(t);
  const i = q ? t.toLowerCase().indexOf(q) : -1;
  if (i >= 0) snippet = esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length));
  const refs = (s.refs || []).map((r) => validateRef(r) || r).join(' · ') || 'Verses not mapped yet';
  return `<li><a class="song-card" href="#/song/${encodeURIComponent(s.id)}">
    ${s.artwork ? art(s) : ''}
    <span class="meta">
      <span class="title">${esc(s.title)}${s.sample ? '<span class="pill">Sample</span>' : ''}</span>
      ${refs === s.title ? '' : `<span class="refs">${esc(refs)}</span>`}
      <span class="snippet">${snippet}</span>
    </span></a>${favToggle(s)}</li>`;
}

function bindFavToggles(el) {
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('.fav-toggle');
    if (!btn) return;
    const id = btn.dataset.id;
    const on = !state.favorites.has(id);
    on ? state.favorites.add(id) : state.favorites.delete(id);
    store.set('favorites', [...state.favorites]);
    btn.setAttribute('aria-pressed', String(on));
  });
}

function favToggle(s) {
  return `<button class="fav-toggle" type="button" data-id="${esc(s.id)}" aria-pressed="${state.favorites.has(s.id)}" aria-label="Save ${esc(s.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2.1 0 3.6 1.2 5.2 3 1.6-1.8 3.1-3 5.2-3 3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z"/></svg></button>`;
}

async function viewSong(id) {
  const song = songById(id);
  if (!song) { main.innerHTML = `<p class="empty">That song isn't here. <a href="#/">See all songs</a></p>`; return; }
  const fav = state.favorites.has(song.id);
  const spotifyUrl = song.spotifyTrackId ? `https://open.spotify.com/track/${encodeURIComponent(song.spotifyTrackId)}` : null;
  main.innerHTML = `
    <a class="back" href="#/">‹ All songs</a>
    <div class="song-head">${art(song)}<div>
      <h1>${esc(song.title)}</h1>
      ${song.album ? `<p>${esc(song.album)}</p>` : ''}
    </div></div>
    ${song.spotifyTrackId
      ? `<div class="player"><iframe title="Play ${esc(song.title)} on Spotify" src="https://open.spotify.com/embed/track/${encodeURIComponent(song.spotifyTrackId)}?utm_source=generator" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe></div>`
      : `<div class="player-placeholder">No Spotify track linked to this song yet.</div>`}
    <div class="actions">
      <button class="btn primary" type="button" id="sing"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h7"/></svg>Sing along</button>
      <button class="btn" type="button" id="fav" aria-pressed="${fav}"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2.1 0 3.6 1.2 5.2 3 1.6-1.8 3.1-3 5.2-3 3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z"/></svg>${fav ? 'Saved' : 'Save'}</button>
      <button class="btn" type="button" id="add-pl"><svg viewBox="0 0 24 24"><path d="M4 6h12M4 12h12M4 18h7M18 15v6M15 18h6"/></svg>Add to playlist</button>
      <button class="btn" type="button" id="share"><svg viewBox="0 0 24 24"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"/></svg>Share</button>
      ${spotifyUrl ? `<a class="btn" href="${spotifyUrl}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}
    </div>
    <div id="passages"><p class="fine">Loading verses…</p></div>`;


  $('#fav').onclick = (e) => {
    const on = !state.favorites.has(song.id);
    on ? state.favorites.add(song.id) : state.favorites.delete(song.id);
    store.set('favorites', [...state.favorites]);
    e.currentTarget.setAttribute('aria-pressed', String(on));
    e.currentTarget.lastChild.textContent = on ? 'Saved' : 'Save';
  };
  $('#add-pl').onclick = () => addToPlaylistDialog(song);
  $('#share').onclick = async () => {
    const url = location.href;
    const text = `${song.title}: ${(song.refs || []).join(', ')}`;
    if (navigator.share) { try { await navigator.share({ title: song.title, text, url }); } catch { /* cancelled */ } }
    else { await navigator.clipboard?.writeText(url); $('#share').lastChild.textContent = 'Link copied'; }
  };

  const translation = state.translation;
  const passages = await passagesFor(song);
  if (location.hash !== `#/song/${encodeURIComponent(id)}` || translation !== state.translation) return; // navigated away or switched translation
  const t = TRANSLATIONS[state.translation];
  let html = passages.length
    ? passages.map((p) => `<section class="passage"><h2>${esc(p.label)}<small title="${t.name}">${t.label}</small></h2><div class="scripture">${scriptureHTML(p)}</div></section>`).join('')
    : '<p class="empty">No verses have been mapped to this song yet.</p>';
  if (song.lyrics) {
    html += `<section class="passage"><h2>Lyrics</h2><div class="lyrics">${esc(song.lyrics)}</div></section>`;
  }
  $('#passages').innerHTML = html;
  $('#sing').onclick = () => singAlong(song, passages);
  if (!passages.some((p) => !p.error) && !song.lyrics) $('#sing').disabled = true;
}

// Full-screen, one verse (or lyric stanza) at a time, big type, screen kept awake.
async function singAlong(song, passages) {
  const slides = song.lyrics
    ? song.lyrics.split(/\n\s*\n/).map((text) => ({ ref: song.title, text: text.trim() }))
    : passages.filter((p) => !p.error).flatMap((p) => p.verses.filter((v) => v.text).map((v) => ({ ref: `${p.label.replace(/\s[\d:–-]+$/, '')} ${v.c}:${v.v}`, text: v.text })));
  if (!slides.length) return;
  let i = 0;
  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }

  const el = document.createElement('div');
  el.className = 'sing';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', `Sing along: ${song.title}`);
  el.innerHTML = `
    <div class="sing-top"><span>${esc(song.title)} · ${TRANSLATIONS[state.translation].label}</span><button type="button" data-close>Done</button></div>
    <div class="sing-body" aria-live="polite"><p class="sing-text"></p></div>
    <div class="sing-nav"><button type="button" data-prev>‹ Back</button><span></span><button type="button" data-next>Next ›</button></div>`;
  document.body.append(el);
  const draw = () => {
    $('.sing-text', el).innerHTML = `<span class="sing-ref">${esc(slides[i].ref)}</span>${esc(slides[i].text)}`;
    $('.sing-nav span', el).textContent = `${i + 1} / ${slides.length}`;
    $('[data-prev]', el).disabled = i === 0;
    $('[data-next]', el).disabled = i === slides.length - 1;
  };
  const go = (d) => { i = Math.max(0, Math.min(slides.length - 1, i + d)); draw(); };
  const close = () => { wakeLock?.release?.(); el.remove(); document.removeEventListener('keydown', onKey); $('#sing')?.focus(); };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); go(1); }
    if (e.key === 'ArrowLeft') go(-1);
  };
  $('[data-prev]', el).onclick = () => go(-1);
  $('[data-next]', el).onclick = () => go(1);
  $('[data-close]', el).onclick = close;
  $('.sing-body', el).onclick = () => go(1);
  let x0 = null;
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchend', (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); x0 = null; });
  document.addEventListener('keydown', onKey);
  draw();
  $('[data-next]', el).focus();
}

async function viewFavorites() {
  const songs = allSongs().filter((s) => state.favorites.has(s.id));
  main.innerHTML = `<h1>Saved</h1>
    <h2>My playlists</h2>
    <ul class="songs">${state.playlists.map((p) => `<li><a class="playlist-row" href="#/mine/${encodeURIComponent(p.id)}">
      <span>${esc(p.name)}</span><span class="n">${count(p.songIds.length)}</span><span aria-hidden="true">›</span></a></li>`).join('')}</ul>
    <div class="actions"><button class="btn" type="button" id="new-pl">New playlist</button></div>
    <h2>Saved songs</h2><p class="fine">Saved songs are readable offline in KJV and WEB.</p><div id="list"></div>`;
  $('#new-pl').onclick = () => {
    const name = prompt('Playlist name');
    if (name?.trim()) location.hash = `#/mine/${encodeURIComponent(newPlaylist(name).id)}`;
  };
  const list = $('#list');
  if (!songs.length) { list.innerHTML = '<p class="empty">Nothing saved yet. Tap Save on any song.</p>'; return; }
  const texts = await Promise.all(songs.map(passageText));
  list.innerHTML = `<ul class="songs">${songs.map((s, i) => songCard(s, texts[i])).join('')}</ul>`;
  bindFavToggles(list);
}

function viewSettings() {
  const artist = state.data.artist;
  main.innerHTML = `
    <h1>More</h1>
    <div class="panel">
      <div class="row"><div><strong>Text size</strong><p>Applies to the verses and lyrics.</p></div>
        <input type="range" id="scale" min="0.85" max="1.6" step="0.05" value="${state.scale}" aria-label="Text size"></div>
      <div class="row"><div><strong>Appearance</strong><p>Auto follows your device.</p></div>
        <div class="seg" role="radiogroup" aria-label="Appearance">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) =>
          `<button type="button" role="radio" data-theme="${v}" aria-checked="${state.theme === v}">${l}</button>`).join('')}</div></div>
      <div class="row"><div><strong>Offline reading</strong><p id="offline-status">Save every song’s verses in KJV and WEB. ESV keeps only the passages you opened recently.</p></div>
        <button class="btn" type="button" id="offline">Save now</button></div>
      ${artist.spotifyArtistId || artist.spotifyUser ? `<div class="row"><div><strong>Listen on Spotify</strong><p>Follow the artist on Spotify.</p></div>
        <a class="btn" target="_blank" rel="noopener" href="${artist.spotifyArtistId ? `https://open.spotify.com/artist/${encodeURIComponent(artist.spotifyArtistId)}` : `https://open.spotify.com/user/${encodeURIComponent(artist.spotifyUser)}`}">Open</a></div>` : ''}
      ${spotify.signedIn() ? `<div class="row"><div><strong>Spotify</strong><p>Signed in for playlist sync.</p></div>
        <button class="btn" type="button" id="spotify-out">Sign out</button></div>` : ''}
      <div class="row"><div><strong>Map verses to songs</strong><p>For the artist: assign Bible references to each ${esc(currentCollection().name)} track.</p></div>
        <a class="btn" href="#/map">Edit</a></div>
    </div>
    <h2>About the translations</h2>
    <p class="fine"><strong>KJV</strong>: King James Version (1769 text), public domain. <strong>WEB</strong>: World English Bible, public domain; it uses the name “Yahweh” where the KJV has “the LORD”.</p>
    <p class="fine"><strong>ESV</strong>: Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved.</p>`;
  $('#scale').oninput = (e) => setScale(+e.target.value);
  if ($('#spotify-out')) $('#spotify-out').onclick = () => { spotify.signOut(); viewSettings(); };
  main.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    setTheme(b.dataset.theme);
    main.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  }));
  $('#offline').onclick = async (e) => {
    e.currentTarget.disabled = true;
    const n = await prefetchForOffline(['kjv', 'web']);
    $('#offline-status').textContent = `Saved ${n} passages for offline reading.`;
  };
}

// Verse-mapping editor: edits a local draft and exports songs.json for the repo.
function viewMap() {
  const data = structuredClone(state.data);
  const { name, file } = currentCollection();
  const fileName = file.split('/').pop();
  main.innerHTML = `
    <a class="back" href="#/settings">‹ More</a>
    <h1>Map verses: ${esc(name)}</h1>
    <p class="lede">Type one or more references per song, separated by semicolons, such as <em>Psalm 23:1-6; John 3:16</em>. Changes preview on this device only. Export, then replace <code>${file}</code> in the repo to publish.</p>
    <div class="actions">
      <button class="btn primary" type="button" id="export">Export ${fileName}</button>
      <label class="btn">Import file<input type="file" id="import" accept="application/json" hidden></label>
    </div>
    <div class="panel" id="map"></div>`;
  const map = $('#map');
  map.innerHTML = data.songs.map((s, i) => `
    <div class="map-item">
      <label for="r${i}">${esc(s.title)}${s.sample ? '<span class="pill">Sample</span>' : ''}</label>
      <input id="r${i}" data-i="${i}" data-field="refs" value="${esc((s.refs || []).join('; '))}" placeholder="e.g. Psalm 23:1-6" autocomplete="off">
      <div class="hint" id="h${i}"></div>
      <details><summary class="fine">Custom lyrics (leave empty if the song sings the verse as written)</summary>
        <textarea rows="5" data-i="${i}" data-field="lyrics">${esc(s.lyrics || '')}</textarea></details>
    </div>`).join('');

  const check = (i) => {
    const refs = data.songs[i].refs || [];
    const hint = $(`#h${i}`);
    const bad = refs.filter((r) => !validateRef(r));
    hint.className = 'hint' + (bad.length ? ' bad' : '');
    hint.textContent = bad.length ? `Can't read: ${bad.join(', ')}` : refs.length ? `✓ ${refs.map(validateRef).join(' · ')}` : 'No verses yet';
  };
  data.songs.forEach((_, i) => check(i));

  map.addEventListener('input', (e) => {
    const i = +e.target.dataset.i;
    if (e.target.dataset.field === 'refs') {
      data.songs[i].refs = e.target.value.split(';').map((r) => r.trim()).filter(Boolean);
      check(i);
    } else {
      data.songs[i].lyrics = e.target.value.trim() || null;
    }
    store.set(currentCollection().draftKey, data);
    setData(data, true);
    showBanner();
  });
  $('#export').onclick = () => {
    const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: fileName });
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('#import').onchange = async (e) => {
    try {
      const imported = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(imported.songs)) throw new Error('missing "songs"');
      store.set(currentCollection().draftKey, imported);
      setData(imported, true);
      showBanner();
      viewMap();
    } catch (err) { alert(`That file isn't a valid ${fileName} (${err.message}).`); }
  };
}

// ---------- offline ----------
// ESV is never prefetched: it's one API request per passage, and storage is capped.
async function prefetchForOffline(translations = [state.translation]) {
  if (!state.data || translations.includes('esv')) return 0;
  const refs = [...new Set(allSongs().flatMap((s) => s.refs || []))];
  const saved = await Promise.all(refs.map(async (r) => {
    const results = await Promise.allSettled(translations.map((t) => getPassage(t, r)));
    return results.every((x) => x.status === 'fulfilled') ? 1 : 0;
  }));
  return saved.reduce((a, b) => a + b, 0);
}

// ---------- router ----------
function render() {
  const [path, qs] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  const tab = ['favorites', 'mine', 'shared'].includes(parts[0]) ? 'favorites' : ['settings', 'map'].includes(parts[0]) ? 'settings' : 'songs';
  document.querySelectorAll('.tabbar a').forEach((a) => (a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  document.querySelector('.sing')?.remove();

  if (parts[0] === 'song' && parts[1]) {
    const song = songById(decodeURIComponent(parts[1]));
    document.title = song ? `${song.title} · Verses` : 'Verses';
    return viewSong(decodeURIComponent(parts[1]));
  }
  document.title = `${currentCollection().name} · Verses`;
  if (parts[0] === 'favorites') return viewFavorites();
  if (parts[0] === 'mine' && parts[1]) return viewMyPlaylist(decodeURIComponent(parts[1]));
  if (parts[0] === 'shared' && parts[1]) return viewSharedPlaylist(parts[1]);
  if (parts[0] === 'settings') return viewSettings();
  if (parts[0] === 'map') return viewMap();
  const playlistId = parts[0] === 'playlist' && parts[1] ? decodeURIComponent(parts[1]) : null;
  return viewSongs(new URLSearchParams(qs).get('q') || '', playlistId);
}

window.addEventListener('hashchange', () => { render(); main.focus({ preventScroll: true }); window.scrollTo(0, 0); });

// ---------- boot ----------
(async () => {
  setScale(state.scale);
  try {
    await loadSongs();
  } catch {
    main.innerHTML = '<p class="empty">Couldn\'t load the song list. Check your connection and try again.</p>';
    return;
  }
  showBanner();
  let auth = null, authError = null;
  try { auth = await spotify.finishSignIn(); } catch (e) { authError = e.message; }
  render();
  prefetchForOffline();
  // Back from Spotify sign-in: carry on with the sync the user asked for.
  if (authError && $('#sync-status')) $('#sync-status').textContent = authError;
  const p = auth?.resume?.sync && myPlaylist(auth.resume.sync);
  if (p && $('#sync-status')) syncToSpotify(p, $('#sync-status'));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
