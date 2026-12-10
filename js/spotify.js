// Spotify sign-in (Authorization Code with PKCE, no server) and playlist sync.
// The Client ID is public by design in PKCE; never put the client secret here.
export const CLIENT_ID = 'REPLACE_WITH_SPOTIFY_CLIENT_ID';
const SCOPES = 'playlist-modify-private playlist-modify-public';
const API = 'https://api.spotify.com/v1';
const redirectUri = () => location.origin + location.pathname;

export const configured = () => !CLIENT_ID.startsWith('REPLACE');

const tokenStore = {
  get() { try { return JSON.parse(localStorage.getItem('spotifyToken')); } catch { return null; } },
  set(t) { t ? localStorage.setItem('spotifyToken', JSON.stringify(t)) : localStorage.removeItem('spotifyToken'); },
};
export const signedIn = () => !!tokenStore.get();
export const signOut = () => tokenStore.set(null);

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Leaves the app; `resume` (e.g. which playlist to sync) comes back from finishSignIn().
export async function signIn(resume) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const stateId = b64url(crypto.getRandomValues(new Uint8Array(16)));
  sessionStorage.setItem('spotifyAuth', JSON.stringify({ verifier, stateId, hash: location.hash, resume }));
  location.assign('https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: redirectUri(),
    code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state: stateId,
  }));
}

async function tokenRequest(params) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  if (!res.ok) throw new Error('Spotify sign-in failed.');
  const j = await res.json();
  const t = { access: j.access_token, refresh: j.refresh_token || tokenStore.get()?.refresh, expires: Date.now() + (j.expires_in - 60) * 1000 };
  tokenStore.set(t);
  return t;
}

// Call once at boot. Returns { resume } after a Spotify redirect, else null.
export async function finishSignIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return null;
  const saved = JSON.parse(sessionStorage.getItem('spotifyAuth') || 'null');
  sessionStorage.removeItem('spotifyAuth');
  history.replaceState(null, '', redirectUri() + (saved?.hash || ''));
  if (!saved || q.get('state') !== saved.stateId) throw new Error('Spotify sign-in was interrupted. Try again.');
  if (q.has('error')) throw new Error(q.get('error') === 'access_denied' ? 'Spotify sign-in was cancelled.' : 'Spotify sign-in failed.');
  await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: redirectUri(), code_verifier: saved.verifier });
  return { resume: saved.resume };
}

async function api(method, path, body) {
  let t = tokenStore.get();
  if (!t) throw new Error('Not signed in to Spotify.');
  if (Date.now() > t.expires) t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }).catch(() => { signOut(); throw new Error('Your Spotify sign-in expired. Sign in again.'); });
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${t.access}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401) { signOut(); throw new Error('Your Spotify sign-in expired. Sign in again.'); }
  if (res.status === 403) throw new Error('Spotify refused this. While the app is in development mode, only users added in its Spotify dashboard can sync.');
  if (!res.ok) { const e = new Error(`Spotify error ${res.status}.`); e.status = res.status; throw e; }
  return res.status === 204 ? null : res.json();
}

// Creates the Spotify playlist on first sync, then replaces its tracks to match. Returns the Spotify playlist id.
export async function syncPlaylist({ name, spotifyId }, trackIds) {
  const uris = trackIds.map((id) => `spotify:track:${id}`);
  const create = async () => (await api('POST', '/me/playlists', { name, public: false, description: 'Made with Verses' })).id;
  let id = spotifyId || await create();
  try {
    await api('PUT', `/playlists/${id}/items`, { uris: uris.slice(0, 100) });
  } catch (e) {
    if (e.status !== 404 || !spotifyId) throw e;
    id = await create(); // deleted on Spotify since the last sync
    await api('PUT', `/playlists/${id}/items`, { uris: uris.slice(0, 100) });
  }
  if (spotifyId) await api('PUT', `/playlists/${id}`, { name }).catch(() => {}); // keep renames in step
  for (let i = 100; i < uris.length; i += 100) await api('POST', `/playlists/${id}/items`, { uris: uris.slice(i, i + 100) });
  return id;
}
