import { TRANSLATIONS, getPassage, loadBook, refSlugs, validateRef } from './bible.js';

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
  scale: store.get('scale', 1),
  theme: store.get('theme', 'auto'), // 'auto' | 'light' | 'dark'
  collection: store.get('collection', 'verses'),
  all: {}, // collection id -> { data, published, usingDraft }
  data: null, // the current collection's { artist, songs, playlists }
  usingDraft: false,
};

// Separate song sources. Each has its own data file and its own unpublished mapping draft.
const COLLECTIONS = [
  { id: 'verses', name: 'Verses', file: 'data/songs.json', draftKey: 'songsDraft' },
  { id: 'fighter', name: 'Fighter Verses', file: 'data/fighter-verses.json', draftKey: 'songsDraft:fighter' },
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
  $('#artist-name').textContent = state.data.artist.name;
  $('#brand-name').textContent = currentCollection().name;
}
function setData(data, usingDraft) {
  Object.assign(state.all[state.collection], { data, usingDraft });
  Object.assign(state, { data, usingDraft });
}

// Songs from every collection, so saved songs and shared links work whichever one is showing.
const allSongs = () => Object.values(state.all).flatMap((c) => c.data.songs);
const songById = (id) => allSongs().find((s) => s.id === id);
const artistOf = (song) => Object.values(state.all).find((c) => c.data.songs.includes(song)).data.artist;

// ---------- chrome ----------
function setTranslation(t) {
  if (!TRANSLATIONS[t]) return;
  state.translation = t;
  store.set('translation', t);
  document.querySelectorAll('.translation button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.t === t)));
  prefetchForOffline();
  render();
}
document.querySelectorAll('.translation button').forEach((b) => b.addEventListener('click', () => setTranslation(b.dataset.t)));

function setScale(s) {
  state.scale = s;
  store.set('scale', s);
  document.documentElement.style.setProperty('--scale', s);
}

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

async function passagesFor(song) {
  return Promise.all((song.refs || []).map((r) => getPassage(state.translation, r).catch((e) => ({ label: r, error: e.message }))));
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
function groupByPlaylist(songs) {
  const playlists = state.data.playlists || [];
  if (!playlists.length) return [{ name: null, songs }];
  const byId = new Map(songs.map((s) => [s.id, s]));
  const groups = playlists.map((p) => ({ id: p.spotifyPlaylistId, name: p.name, songs: p.songIds.map((id) => byId.get(id)).filter(Boolean) }));
  return groups.filter((g) => g.songs.length);
}

// ---------- views ----------
const count = (n) => `${n} ${n === 1 ? 'song' : 'songs'}`;

// Home (no playlistId) lists the playlists; a playlist page lists its songs. Searching lists matching songs.
async function viewSongs(query = '', playlistId = null) {
  const { artist } = state.data;
  const groups = groupByPlaylist(state.data.songs);
  const playlist = playlistId && groups.find((g) => g.id === playlistId);
  if (playlistId && !playlist) { main.innerHTML = `<p class="empty">That playlist isn't here. <a href="#/">See all playlists</a></p>`; return; }
  const songs = playlist ? playlist.songs : state.data.songs;
  const route = location.hash.split('?')[0] || '#/';
  main.innerHTML = `
    ${playlist
      ? `<a class="back" href="#/">‹ All playlists</a><h1>${esc(playlist.name)}</h1><p class="lede">${count(songs.length)}</p>`
      : `<div class="seg collections" role="radiogroup" aria-label="Collection">${COLLECTIONS.map((c) =>
          `<button type="button" role="radio" data-collection="${c.id}" aria-checked="${c.id === state.collection}">${esc(c.name)}</button>`).join('')}</div>
        <h1>${esc(currentCollection().name)}</h1><p class="lede">Read the Bible verses behind every ${esc(artist.name)} song.</p>`}
    <label class="search">
      <span class="skip">Search songs and verses</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="search" id="q" placeholder="${playlist ? 'Search this playlist' : 'Search a song, book or word'}" value="${esc(query)}" autocomplete="off">
    </label>
    <div id="list"></div>`;
  const input = $('#q');
  const list = $('#list');
  main.querySelectorAll('[data-collection]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.collection === state.collection) return;
    useCollection(b.dataset.collection);
    showBanner();
    history.replaceState(null, '', '#/');
    render();
    prefetchForOffline();
  }));

  // Load passage text for search and snippets.
  const texts = new Map();
  await Promise.all(songs.map(async (s) => texts.set(s.id, await passageText(s))));

  const draw = () => {
    const q = input.value.trim().toLowerCase();
    if (!q && !playlist && groups[0]?.name) {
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
async function passageText(s) {
  const ps = await passagesFor(s);
  return ps.filter((p) => !p.error).flatMap((p) => p.verses.map((v) => plain(v.text))).join(' ');
}

// Song list item shared by the Songs and Saved tabs; q highlights a search match in the snippet.
function songCard(s, t = '', q = '') {
  let snippet = esc(t.slice(0, 320));
  if (q) {
    const i = t.toLowerCase().indexOf(q);
    if (i >= 0) {
      const start = Math.max(0, i - 50);
      snippet = (start ? '…' : '') + esc(t.slice(start, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length, i + q.length + 250));
    }
  }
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
      <p>${esc(artistOf(song).name)}${song.album ? ' · ' + esc(song.album) : ''}</p>
    </div></div>
    ${song.spotifyTrackId
      ? `<div class="player"><iframe title="Play ${esc(song.title)} on Spotify" src="https://open.spotify.com/embed/track/${encodeURIComponent(song.spotifyTrackId)}?utm_source=generator" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe></div>`
      : `<div class="player-placeholder">No Spotify track linked to this song yet.</div>`}
    <div class="actions">
      <button class="btn primary" type="button" id="sing"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h7"/></svg>Sing along</button>
      <button class="btn" type="button" id="fav" aria-pressed="${fav}"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2.1 0 3.6 1.2 5.2 3 1.6-1.8 3.1-3 5.2-3 3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z"/></svg>${fav ? 'Saved' : 'Save'}</button>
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
  $('#share').onclick = async () => {
    const url = location.href;
    const text = `${song.title}: ${(song.refs || []).join(', ')}`;
    if (navigator.share) { try { await navigator.share({ title: song.title, text, url }); } catch { /* cancelled */ } }
    else { await navigator.clipboard?.writeText(url); $('#share').lastChild.textContent = 'Link copied'; }
  };

  const passages = await passagesFor(song);
  if (location.hash !== `#/song/${encodeURIComponent(id)}`) return; // navigated away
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
  main.innerHTML = `<h1>Saved</h1><p class="lede">Songs you save stay readable offline on this device.</p><div id="list"></div>`;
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
      <div class="row"><div><strong>Offline reading</strong><p id="offline-status">Verses for every song are saved in both translations.</p></div>
        <button class="btn" type="button" id="offline">Save now</button></div>
      ${artist.spotifyArtistId || artist.spotifyUser ? `<div class="row"><div><strong>Listen on Spotify</strong><p>Follow ${esc(artist.name)}.</p></div>
        <a class="btn" target="_blank" rel="noopener" href="${artist.spotifyArtistId ? `https://open.spotify.com/artist/${encodeURIComponent(artist.spotifyArtistId)}` : `https://open.spotify.com/user/${encodeURIComponent(artist.spotifyUser)}`}">Open</a></div>` : ''}
      <div class="row"><div><strong>Map verses to songs</strong><p>For the artist: assign Bible references to each ${esc(currentCollection().name)} track.</p></div>
        <a class="btn" href="#/map">Edit</a></div>
    </div>
    <h2>About the translations</h2>
    <p class="fine"><strong>KJV</strong>: King James Version (1769 text), public domain. <strong>WEB</strong>: World English Bible, public domain; it uses the name “Yahweh” where the KJV has “the LORD”.</p>`;
  $('#scale').oninput = (e) => setScale(+e.target.value);
  main.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    setTheme(b.dataset.theme);
    main.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  }));
  $('#offline').onclick = async (e) => {
    e.currentTarget.disabled = true;
    const n = await prefetchForOffline(['kjv', 'web']);
    $('#offline-status').textContent = `Saved ${n} book files for offline reading.`;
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
async function prefetchForOffline(translations = [state.translation]) {
  if (!state.data) return 0;
  const slugs = refSlugs(allSongs().flatMap((s) => s.refs || []));
  const jobs = translations.flatMap((t) => slugs.map((slug) => loadBook(t, slug).catch(() => null)));
  await Promise.all(jobs);
  return jobs.length;
}

// ---------- router ----------
function render() {
  const [path, qs] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  const tab = parts[0] === 'favorites' ? 'favorites' : ['settings', 'map'].includes(parts[0]) ? 'settings' : 'songs';
  document.querySelectorAll('.tabbar a').forEach((a) => (a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  document.querySelector('.sing')?.remove();

  if (parts[0] === 'song' && parts[1]) {
    const song = songById(decodeURIComponent(parts[1]));
    document.title = song ? `${song.title} · Verses` : 'Verses';
    return viewSong(decodeURIComponent(parts[1]));
  }
  document.title = `${currentCollection().name} · ${state.data.artist.name}`;
  if (parts[0] === 'favorites') return viewFavorites();
  if (parts[0] === 'settings') return viewSettings();
  if (parts[0] === 'map') return viewMap();
  const playlistId = parts[0] === 'playlist' && parts[1] ? decodeURIComponent(parts[1]) : null;
  return viewSongs(new URLSearchParams(qs).get('q') || '', playlistId);
}

window.addEventListener('hashchange', () => { render(); main.focus({ preventScroll: true }); window.scrollTo(0, 0); });

// ---------- boot ----------
(async () => {
  setScale(state.scale);
  document.querySelectorAll('.translation button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.t === state.translation)));
  try {
    await loadSongs();
  } catch {
    main.innerHTML = '<p class="empty">Couldn\'t load the song list. Check your connection and try again.</p>';
    return;
  }
  showBanner();
  render();
  prefetchForOffline();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
