// Cloudflare Worker that forwards passage requests to the ESV API, so the API key never reaches the browser.
// The origin check stops other websites from using the proxy, but not scripts that fake the header.
const ALLOWED = [/^https:\/\/verses\.bysnstudio\.com$/, /^https:\/\/shwwwna\.github\.io$/,/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];

// Every visitor shares one API key, so passages are cached at the edge to stay under Crossway's rate
// limits. Kept short-lived because Crossway's terms limit how much ESV text may be stored.
const CACHE_SECONDS = 6 * 60 * 60;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    if (!ALLOWED.some((re) => re.test(origin))) return new Response('Forbidden', { status: 403 });
    const cors = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });

    const url = new URL(request.url);
    if (!url.searchParams.get('q')) return new Response('Missing q', { status: 400, headers: cors });

    // Keyed on the query only, so all origins share one entry.
    const cacheKey = new Request(`https://esv-cache${url.search}`);
    let res = await caches.default.match(cacheKey);
    if (!res) {
      const upstream = await fetch(`https://api.esv.org/v3/passage/text/${url.search}`, {
        headers: { Authorization: `Token ${env.ESV_API_KEY}` },
      });
      res = new Response(upstream.body, {
        status: upstream.status,
        headers: { 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' },
      });
      if (upstream.ok) {
        res.headers.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
        ctx.waitUntil(caches.default.put(cacheKey, res.clone()));
      }
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    out.headers.delete('Cache-Control'); // browsers keep their own copy in localStorage
    return out;
  },
};
