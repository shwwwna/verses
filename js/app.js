import { TRANSLATIONS, getPassage, validateRef } from './bible.js';
import * as spotify from './spotify.js';
import { parseRef, BOOKS } from './books.js';
import * as memory from './memory.js';
import { STEPS, renderStep } from './practice.js';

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
  singHide: store.get('singHide', 'all'), // sing-along words: 'all' | 'letters' | 'none'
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

// ---------- memorizing ----------
// Progress per song, read once per render; songs dropped from the catalog are left out.
let memCache = null;
const memOf = (id) => (memCache ??= Object.fromEntries(memory.allItems().map((x) => [x.id, x])))[id] || null;
const memItems = () => memory.allItems().map((x) => ({ ...x, song: songById(x.id) })).filter((x) => x.song);
const dueItems = () => {
  const today = memory.dayKey();
  return memItems().filter((x) => memory.isDue(x, today)).sort((a, b) => a.due.localeCompare(b.due) || a.added.localeCompare(b.added));
};
const passageCount = (n) => `${n} ${n === 1 ? 'passage' : 'passages'}`;
const refsOf = (song, sep = ' · ') => (song.refs || []).map((r) => validateRef(r) || r).join(sep);

function updateBadge() {
  const n = dueItems().length;
  const tab = $('.tabbar [data-tab="memorize"]');
  let badge = $('.badge', tab);
  if (!n) { badge?.remove(); return; }
  if (!badge) tab.append(badge = Object.assign(document.createElement('span'), { className: 'badge' }));
  badge.innerHTML = `<span aria-hidden="true">${n > 99 ? '99+' : n}</span><span class="skip">, ${n} due</span>`;
}

function memNote(item, today = memory.dayKey()) {
  const stage = memory.stage(item);
  if (stage === 'new') return 'In your verses. Work through the steps to recite it.';
  if (memory.isDue(item, today)) return 'Due for review today.';
  return `${stage === 'memorized' ? 'Memorized' : 'Learning'}. Next review ${memory.relativeDay(item.due, today)}.`;
}

// Records a recital and says what happens next. r: { grade } or { score } (0-1, from typing).
function recordRecital(song, r) {
  const before = memory.getItem(song.id);
  const grade = r.grade || memory.gradeForScore(r.score, !before || before.reps === 0);
  const { item, rescheduled } = memory.recordResult(song.id, grade, { score: r.score ?? null, translation: state.translation });
  memCache = null;
  updateBadge();
  const when = memory.relativeDay(item.due);
  let message;
  if (grade === 'again') message = `This one needs more work. It comes back ${when}.`;
  else if (!rescheduled) message = `Extra practice done. The next review stays ${when}.`;
  else if (memory.stage(item) === 'memorized') message = `Memorized. Next review ${when}.`;
  else message = `Next review ${when}.`;
  return { grade, item, message };
}

const CARDS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="13" height="14" rx="2"/><path d="M8 3h11a2 2 0 0 1 2 2v12"/></svg>';

// Stops speech, timers and the like left by the previous view.
let teardown = null;
let viewId = 0; // async views check this to stop drawing once the user has moved on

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
    if (v.heading) html += `<p class="heading">${esc(v.heading)}</p>`;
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
        <h1>${esc(currentCollection().name)}</h1><p class="lede">${esc(currentCollection().intro)}</p>
        ${dueNudge()}`}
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
// t is null where a list shows no snippets, and '' where the song has no text on the device yet.
function songCard(s, t = null, q = '') {
  const text = t ?? '';
  let snippet = esc(text);
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i >= 0) snippet = esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
  // ESV text is only saved once a song is opened (see passageText), so explain the gap rather than leave it blank.
  if (t === '' && state.translation === 'esv' && s.refs?.length) snippet = 'Open to read in ESV';
  const refs = refsOf(s) || 'Verses not mapped yet';
  const mem = memOf(s.id);
  const stage = mem && memory.stage(mem);
  const pill = stage ? `<span class="pill${stage === 'memorized' ? ' done' : ''}">${stage === 'memorized' ? 'Memorized' : 'Learning'}</span>` : '';
  return `<li><a class="song-card" href="#/song/${encodeURIComponent(s.id)}">
    ${s.artwork ? art(s) : ''}
    <span class="meta">
      <span class="title">${esc(s.title)}${s.sample ? '<span class="pill">Sample</span>' : ''}</span>
      ${refs === s.title && !pill ? '' : `<span class="refs">${refs === s.title ? '' : esc(refs)}${pill}</span>`}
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
      <button class="btn primary" type="button" id="memorize">${CARDS_ICON}${memOf(song.id) ? 'Practice' : 'Memorize'}</button>
      <button class="btn" type="button" id="sing"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h7"/></svg>Sing along</button>
      <button class="btn" type="button" id="fav" aria-pressed="${fav}"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2.1 0 3.6 1.2 5.2 3 1.6-1.8 3.1-3 5.2-3 3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z"/></svg>${fav ? 'Saved' : 'Save'}</button>
      <button class="btn" type="button" id="add-pl"><svg viewBox="0 0 24 24"><path d="M4 6h12M4 12h12M4 18h7M18 15v6M15 18h6"/></svg>Add to playlist</button>
      <button class="btn" type="button" id="share"><svg viewBox="0 0 24 24"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"/></svg>Share</button>
      ${spotifyUrl ? `<a class="btn" href="${spotifyUrl}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}
    </div>
    ${memOf(song.id) ? `<p class="fine center"><a href="#/learn/${encodeURIComponent(song.id)}?from=song">${esc(memNote(memOf(song.id)))}</a></p>` : ''}
    <div id="passages"><p class="fine">Loading verses…</p></div>`;

  $('#memorize').onclick = () => {
    const first = memory.isEmpty();
    memory.addItem(song.id);
    memCache = null;
    if (first) navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear progress
    location.hash = `#/learn/${encodeURIComponent(song.id)}?from=song`;
  };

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
  if (!passages.some((p) => !p.error)) $('#memorize').disabled = true;
}

const SING_HIDE = [['all', 'All words'], ['letters', 'First letters'], ['none', 'No words']];
if (!SING_HIDE.some(([v]) => v === state.singHide)) state.singHide = 'all';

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
    <div class="sing-top"><span>${esc(song.title)} · ${TRANSLATIONS[state.translation].label}</span>
      <div class="sing-tools"><button type="button" data-hide></button><button type="button" data-close>Done</button></div></div>
    <div class="sing-body" aria-live="polite"><p class="sing-text"></p><p class="sing-hint">Tap to show the words</p></div>
    <div class="sing-nav"><button type="button" data-prev>‹ Back</button><span></span><button type="button" data-next>Next ›</button></div>`;
  document.body.append(el);
  // Sing from memory: show only first letters, or no words, until you tap to check yourself.
  let revealed = false;
  const hiding = () => state.singHide !== 'all' && !revealed;
  const textOf = (text) => (!hiding() ? esc(text) : memory.tokenize(text).map((t) => {
    if (!t.word) return esc(t.gap);
    return state.singHide === 'letters' ? esc(t.word[0]) : `<span class="sing-blank" style="--w:${Math.min(t.word.length, 10)}"></span>`;
  }).join(''));
  const draw = () => {
    $('.sing-text', el).innerHTML = `<span class="sing-ref">${esc(slides[i].ref)}</span>${textOf(slides[i].text)}`;
    $('.sing-hint', el).hidden = !hiding();
    $('[data-hide]', el).textContent = SING_HIDE.find(([v]) => v === state.singHide)[1];
    $('.sing-nav span', el).textContent = `${i + 1} / ${slides.length}`;
    $('[data-prev]', el).disabled = i === 0;
    $('[data-next]', el).disabled = i === slides.length - 1;
  };
  const go = (d) => {
    const n = Math.max(0, Math.min(slides.length - 1, i + d));
    if (n !== i) { i = n; revealed = false; }
    draw();
  };
  const advance = () => { if (hiding()) { revealed = true; draw(); } else go(1); };
  const close = () => {
    wakeLock?.release?.();
    el.remove();
    document.removeEventListener('keydown', onKey);
    if (teardown === close) { teardown = null; $('#sing')?.focus(); }
  };
  teardown = close;
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); advance(); }
    if (e.key === 'ArrowLeft') go(-1);
  };
  $('[data-prev]', el).onclick = () => go(-1);
  $('[data-next]', el).onclick = () => go(1);
  $('[data-close]', el).onclick = close;
  $('[data-hide]', el).onclick = () => {
    const k = SING_HIDE.findIndex(([v]) => v === state.singHide);
    state.singHide = SING_HIDE[(k + 1) % SING_HIDE.length][0];
    store.set('singHide', state.singHide);
    revealed = false;
    draw();
  };
  $('.sing-body', el).onclick = advance;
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

// ---------- memorize views ----------

function dueNudge() {
  const n = dueItems().length;
  return n ? `<a class="nudge" href="#/review">${CARDS_ICON}<span><strong>${passageCount(n)} to review</strong><span>A few minutes keeps them fresh.</span></span><span aria-hidden="true">›</span></a>` : '';
}

// Memorize tab: streak, what's due, and every passage you're learning.
function viewMemorize() {
  const today = memory.dayKey();
  const items = memItems();
  const due = dueItems();
  const fresh = items.filter((x) => memory.stage(x) === 'new').sort((a, b) => b.added.localeCompare(a.added));
  const later = items.filter((x) => x.last != null && !memory.isDue(x, today)).sort((a, b) => a.due.localeCompare(b.due));
  const memorized = items.filter((x) => memory.stage(x) === 'memorized').length;
  const { days, practicedToday } = memory.streak(today);
  const row = (x, when) => {
    const refs = refsOf(x.song);
    const pct = Math.round(memory.strength(x) * 100);
    return `<li><a class="mem-row" href="#/learn/${encodeURIComponent(x.id)}">
      <span class="meta"><span class="title">${esc(x.song.title)}</span>${refs && refs !== x.song.title ? `<span class="refs">${esc(refs)}</span>` : ''}</span>
      <span class="when">${when}</span>
      <span class="strength" style="--p:${pct / 100}" title="${pct}% of the way to memorized"><span class="skip">${pct}% of the way to memorized</span></span>
    </a></li>`;
  };
  const section = (title, rows, when) => (rows.length ? `<h2>${title}</h2><ul class="songs mem-list">${rows.map((x) => row(x, when(x))).join('')}</ul>` : '');

  main.innerHTML = `
    <h1>Memorize</h1>
    <p class="lede">Learn a passage in four short steps, then keep it with quick reviews that space out as it sticks.</p>
    ${items.length ? `
      <div class="stats">
        <div><strong>${days}</strong><span>${days === 1 ? 'day' : 'days'} in a row</span></div>
        <div><strong>${memorized}</strong><span>memorized</span></div>
        <div><strong>${items.length - memorized}</strong><span>learning</span></div>
      </div>
      <ol class="week" aria-label="Practice in the last 7 days">${memory.recentDays(7, today).map((d) => {
        const date = new Date(`${d.day}T12:00`);
        return `<li class="${d.count ? 'on' : ''}${d.day === today ? ' today' : ''}"><span aria-hidden="true">${date.toLocaleDateString('en', { weekday: 'narrow' })}</span><span class="skip">${date.toLocaleDateString('en', { weekday: 'long' })}: ${d.count ? `${d.count} ${d.count === 1 ? 'recital' : 'recitals'}` : 'no practice'}</span></li>`;
      }).join('')}</ol>
      ${due.length ? '' : `<p class="fine center">${later.length ? `All caught up. Next review ${memory.relativeDay(later[0].due, today)}.` : 'Nothing to review yet.'}</p>`}
      <div class="actions">
        ${due.length ? `<a class="btn primary" href="#/review">${CARDS_ICON}Review ${passageCount(due.length)}</a>` : ''}
        ${items.length >= 2 ? '<a class="btn" href="#/quiz">Name the reference</a>' : ''}
      </div>
      ${days && !practicedToday && !due.length ? '<p class="fine center">Recite any passage today to keep your streak going.</p>' : ''}
      ${section('Due today', due, () => 'Due')}
      ${section('New', fresh, () => 'Start')}
      ${section('Coming up', later, (x) => esc(memory.relativeDay(x.due, today)))}
      <h2>How reviews work</h2>
      <p class="fine">Each good recital spaces the next review further out: 1 day, 3 days, about a week, then weeks. Forget one and it comes back tomorrow. A passage counts as memorized once you can recite it after three weeks. Practicing early never delays a review.</p>`
    : `<p class="empty">Nothing here yet. Open any song and tap <strong>Memorize</strong> to start learning its verses.</p>
      <div class="actions"><a class="btn primary" href="#/">Choose a song</a>${state.collection !== 'fighter' ? '<button class="btn" type="button" id="go-fighter">Browse Fighter Verses</button>' : ''}</div>
      <p class="fine center">Fighter Verses is a Bible memory program set to music, a ready-made place to start.</p>`}`;
  const fighter = $('#go-fighter');
  if (fighter) fighter.onclick = () => { useCollection('fighter'); showBanner(); location.hash = '#/'; };
}

// Learn page: the four practice steps for one song's passage.
async function viewLearn(id, step, from) {
  const song = songById(id);
  if (!song) { main.innerHTML = '<p class="empty">That song isn’t here. <a href="#/memorize">See your verses</a></p>'; return; }
  const me = viewId;
  if (!STEPS.some((s) => s.id === step)) step = 'read';
  const refs = refsOf(song);
  const t = TRANSLATIONS[state.translation];
  const back = from === 'song' ? [`#/song/${encodeURIComponent(id)}`, song.title] : ['#/memorize', 'Memorize'];
  main.innerHTML = `
    <a class="back" href="${back[0]}">‹ ${esc(back[1])}</a>
    <h1>${esc(song.title)}</h1>
    ${refs && refs !== song.title ? `<p class="lede">${esc(refs)}</p>` : ''}
    <p class="fine center" id="mem-status" aria-live="polite"></p>
    ${song.spotifyTrackId ? `<div class="player compact"><iframe title="Play ${esc(song.title)} on Spotify" src="https://open.spotify.com/embed/track/${encodeURIComponent(song.spotifyTrackId)}?utm_source=generator" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe></div>` : ''}
    <div class="seg steps" role="radiogroup" aria-label="Practice step">${STEPS.map((s) => `<button type="button" role="radio" data-go="${s.id}">${s.label}</button>`).join('')}</div>
    <div id="practice"><p class="fine">Loading verses…</p></div>
    <p class="center" id="mem-remove"></p>`;

  const drawStatus = () => {
    const item = memory.getItem(id);
    const status = $('#mem-status');
    if (!status) return;
    if (!item) {
      status.innerHTML = 'Not in your verses. <button class="link" type="button" id="mem-add">Add it</button>';
      $('#mem-add').onclick = () => { memory.addItem(id); memCache = null; drawStatus(); };
      $('#mem-remove').innerHTML = '';
      return;
    }
    const other = item.t && item.t !== state.translation && TRANSLATIONS[item.t];
    status.innerHTML = esc(memNote(item)) + (other ? ` You’ve been reciting it in the ${esc(other.label)}. <button class="link" type="button" id="use-t">Switch to ${esc(other.label)}</button>` : '');
    if (other) $('#use-t').onclick = () => $(`.translation [data-t="${item.t}"]`).click();
    $('#mem-remove').innerHTML = '<button class="link" type="button" id="mem-del">Remove from my verses</button>';
    $('#mem-del').onclick = () => {
      if (!confirm(`Stop memorizing “${song.title}”? Its review history will be deleted.`)) return;
      memory.removeItem(id);
      memCache = null;
      updateBadge();
      drawStatus();
    };
  };
  drawStatus();

  const passages = await passagesFor(song);
  if (me !== viewId) return;
  let cleanup = () => {};
  teardown = () => cleanup();
  const go = (s, focus) => {
    cleanup();
    step = s;
    main.querySelectorAll('[data-go]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.go === s)));
    history.replaceState(null, '', `#/learn/${encodeURIComponent(id)}?step=${s}${from ? `&from=${encodeURIComponent(from)}` : ''}`);
    cleanup = renderStep($('#practice'), s, {
      passages,
      tLabel: t.label,
      autoFocus: focus,
      onStep: (n) => { go(n, true); $('.steps').scrollIntoView({ block: 'start', behavior: 'smooth' }); },
      onResult: (r) => { const { message } = recordRecital(song, r); drawStatus(); return message; },
      next: { label: 'Done', run: () => { location.hash = '#/memorize'; } },
    });
  };
  main.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.go !== step) go(b.dataset.go, true); }));
  go(step, false);
}

// Review session: recite each due passage in turn, then a summary.
async function viewReview() {
  const queue = dueItems();
  if (!queue.length) {
    main.innerHTML = `<a class="back" href="#/memorize">‹ Memorize</a><h1>Review</h1>
      <p class="empty">Nothing is due right now. <a href="#/memorize">See your verses</a></p>`;
    return;
  }
  const me = viewId;
  const grades = [];
  let i = 0;
  let shown = 0;
  let cleanup = () => {};
  teardown = () => cleanup();

  const finish = () => {
    cleanup();
    shown++;
    const good = grades.filter((g) => g === 'good' || g === 'easy').length;
    const shaky = grades.filter((g) => g === 'hard').length;
    const forgot = grades.filter((g) => g === 'again').length;
    const { days } = memory.streak();
    main.innerHTML = `
      <h1>Review done</h1>
      <p class="lede">${grades.length ? `You recited ${passageCount(grades.length)}.` : 'You skipped them all. They’ll wait for you.'}</p>
      ${grades.length ? `<div class="stats">
        <div><strong>${good}</strong><span>recalled well</span></div>
        <div><strong>${shaky}</strong><span>shaky</span></div>
        <div><strong>${forgot}</strong><span>to relearn</span></div>
      </div>` : ''}
      ${days ? `<p class="fine center">${days} ${days === 1 ? 'day' : 'days'} in a row.</p>` : ''}
      <div class="actions"><a class="btn primary" href="#/memorize">Back to Memorize</a></div>`;
  };
  const advance = () => {
    i++;
    if (i < queue.length) { show(); window.scrollTo(0, 0); } else finish();
  };
  const show = async () => {
    cleanup();
    const mine = ++shown;
    const song = queue[i].song;
    const refs = refsOf(song);
    main.innerHTML = `
      <a class="back" href="#/memorize">‹ Memorize</a>
      <h1>Review</h1>
      <p class="lede">${i + 1} of ${queue.length}${refs === song.title ? '' : ` · ${esc(song.title)}`}</p>
      <div id="practice"><p class="fine">Loading verses…</p></div>
      <p class="center"><button class="link" type="button" id="skip">Skip for now</button></p>`;
    $('#skip').onclick = advance;
    const passages = await passagesFor(song);
    if (me !== viewId || mine !== shown) return;
    cleanup = renderStep($('#practice'), 'recite', {
      passages,
      tLabel: TRANSLATIONS[state.translation].label,
      autoFocus: true,
      onStep: () => {},
      onResult: (r) => {
        const { grade, message } = recordRecital(song, r);
        if ($('#skip')) { grades.push(grade); $('#skip').parentElement.remove(); } // retries don't count twice
        return message;
      },
      next: { label: i < queue.length - 1 ? 'Next passage ›' : 'Finish', run: advance },
    });
  };
  show();
}

// Reference quiz: a verse from one of your passages and four references to choose from.
const refLabel = (song) => refsOf(song, '; ');
// Whether any reference in `label` includes verse c:v of `book`.
const covers = (label, book, c, v) => label.split('; ').some((r) => {
  const p = parseRef(r);
  if (!p || p.book !== book) return false;
  const afterStart = c > p.start.c || (c === p.start.c && (p.start.v == null || v >= p.start.v));
  const beforeEnd = c < p.end.c || (c === p.end.c && (p.end.v == null || v <= p.end.v));
  return afterStart && beforeEnd;
});

function viewQuiz() {
  const items = memItems();
  if (items.length < 2) {
    main.innerHTML = `<a class="back" href="#/memorize">‹ Memorize</a><h1>Name the reference</h1>
      <p class="empty">Add at least two passages to your verses, then come back to test which reference each verse is from.</p>`;
    return;
  }
  const me = viewId;
  const total = Math.min(10, Math.max(5, items.length));
  const catalog = [...new Set(allSongs().filter((s) => s.refs?.length).map(refLabel))];
  const shuffle = (a) => memory.shuffled(a.length).map((i) => a[i]);
  let n = 0;
  let score = 0;
  let lastId = null;

  const ask = async () => {
    const pick = shuffle(items.filter((x) => x.id !== lastId))[0];
    lastId = pick.id;
    const answer = refLabel(pick.song);
    const passages = await passagesFor(pick.song);
    if (me !== viewId) return;
    const verses = (pick.song.refs || []).flatMap((r, k) => {
      const p = passages[k];
      return p && !p.error ? p.verses.filter((v) => v.text).map((v) => ({ ...v, book: parseRef(r).book })) : [];
    });
    if (!verses.length) {
      main.innerHTML = `<a class="back" href="#/memorize">‹ Memorize</a><h1>Name the reference</h1>
        <p class="empty">${esc(passages.find((p) => p.error)?.error || 'These verses couldn’t be loaded.')}</p>`;
      return;
    }
    const verse = shuffle(verses)[0];
    // Wrong answers: your other passages first (the ones easy to mix up), then the rest of the catalog.
    // Leave out any that also contain this verse.
    const fits = (l) => l !== answer && !covers(l, verse.book, verse.c, verse.v);
    const mine = shuffle([...new Set(items.map((x) => refLabel(x.song)))].filter(fits));
    const rest = shuffle(catalog.filter((l) => fits(l) && !mine.includes(l)));
    const options = shuffle([answer, ...[...mine, ...rest].slice(0, 3)]);
    main.innerHTML = `
      <a class="back" href="#/memorize">‹ Memorize</a>
      <h1>Name the reference</h1>
      <p class="lede">Question ${n + 1} of ${total} · ${TRANSLATIONS[state.translation].label}</p>
      <blockquote class="quiz-verse">${esc(verse.text)}</blockquote>
      <div class="quiz-options">${options.map((o) => `<button type="button" class="btn" data-o="${esc(o)}">${esc(o)}</button>`).join('')}</div>
      <p class="center" id="quiz-feedback" aria-live="polite"></p>
      <div class="actions" id="quiz-next" hidden><button class="btn primary" type="button">${n + 1 < total ? 'Next question ›' : 'See your score'}</button></div>`;
    main.querySelector('.quiz-options').onclick = (e) => {
      const b = e.target.closest('[data-o]');
      if (!b) return;
      const right = b.dataset.o === answer;
      if (right) score++;
      main.querySelectorAll('[data-o]').forEach((x) => {
        x.disabled = true;
        if (x.dataset.o === answer) x.classList.add('right');
        else if (x === b) x.classList.add('wrong');
      });
      $('#quiz-feedback').textContent = right ? 'Right.' : `It’s ${answer}.`;
      $('#quiz-next').hidden = false;
      $('#quiz-next button').focus();
    };
    $('#quiz-next button').onclick = () => { n++; window.scrollTo(0, 0); if (n < total) ask(); else done(); };
  };
  const done = () => {
    main.innerHTML = `
      <h1>Quiz done</h1>
      <p class="lede">You named ${score} of ${total} references.</p>
      <div class="actions"><button class="btn primary" type="button" id="quiz-again">Play again</button><a class="btn" href="#/memorize">Back to Memorize</a></div>`;
    $('#quiz-again').onclick = () => viewQuiz();
  };
  ask();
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
      <div class="row stack"><div><strong>Back up your progress</strong><p id="backup-status" aria-live="polite">Your verses, review schedule, saved songs and playlists live only on this device. Keep a copy, or move them to another device.</p></div>
        <div class="row-actions"><button class="btn" type="button" id="backup">Back up</button>
          <label class="btn">Restore<input type="file" id="restore" accept="application/json,.json" hidden></label></div></div>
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
  $('#backup').onclick = () => {
    const backup = { app: 'verses', version: 1, exported: new Date().toISOString(),
      memory: memory.exportData(), favorites: [...state.favorites], playlists: state.playlists };
    download(`verses-backup-${memory.dayKey()}.json`, JSON.stringify(backup, null, 2) + '\n');
  };
  $('#restore').onchange = async (e) => {
    const status = $('#backup-status');
    try {
      const backup = JSON.parse(await e.target.files[0].text());
      if (backup?.app !== 'verses') throw new Error('it isn’t a Verses backup');
      if (backup.memory) memory.importData(backup.memory);
      for (const id of Array.isArray(backup.favorites) ? backup.favorites : []) if (typeof id === 'string') state.favorites.add(id);
      store.set('favorites', [...state.favorites]);
      for (const p of Array.isArray(backup.playlists) ? backup.playlists : []) {
        if (typeof p?.id !== 'string' || typeof p.name !== 'string' || !Array.isArray(p.songIds) || myPlaylist(p.id)) continue;
        state.playlists.push({ id: p.id, name: p.name, songIds: p.songIds.filter((x) => typeof x === 'string'), spotifyId: typeof p.spotifyId === 'string' ? p.spotifyId : null });
      }
      savePlaylists();
      memCache = null;
      updateBadge();
      status.textContent = 'Restored. The backup was merged with what was already here; for each passage, the more recent progress was kept.';
    } catch (err) {
      status.textContent = `That file couldn’t be restored: ${err.message}.`;
    }
    e.target.value = '';
  };
}

function download(name, text) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
  $('#export').onclick = () => download(fileName, JSON.stringify(data, null, 2) + '\n');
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
  const tab = ['favorites', 'mine', 'shared'].includes(parts[0]) ? 'favorites'
    : ['settings', 'map'].includes(parts[0]) ? 'settings'
    : ['memorize', 'learn', 'review', 'quiz'].includes(parts[0]) ? 'memorize' : 'songs';
  document.querySelectorAll('.tabbar a').forEach((a) => (a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const done = teardown;
  teardown = null;
  done?.();
  document.querySelector('.sing')?.remove();
  globalThis.speechSynthesis?.cancel();
  viewId++;
  memCache = null;
  updateBadge();

  if (parts[0] === 'song' && parts[1]) {
    const song = songById(decodeURIComponent(parts[1]));
    document.title = song ? `${song.title} · Verses` : 'Verses';
    return viewSong(decodeURIComponent(parts[1]));
  }
  if (parts[0] === 'learn' && parts[1]) {
    const song = songById(decodeURIComponent(parts[1]));
    const q = new URLSearchParams(qs);
    document.title = song ? `Memorize ${song.title} · Verses` : 'Verses';
    return viewLearn(decodeURIComponent(parts[1]), q.get('step'), q.get('from'));
  }
  const memViews = { memorize: ['Memorize', viewMemorize], review: ['Review', viewReview], quiz: ['Name the reference', viewQuiz] };
  if (memViews[parts[0]]) {
    document.title = `${memViews[parts[0]][0]} · Verses`;
    return memViews[parts[0]][1]();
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
