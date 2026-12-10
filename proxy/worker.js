// Cloudflare Worker that forwards passage requests to the ESV API, so the API key never reaches the browser.
// The origin check stops other websites from using the proxy, but not scripts that fake the header.
const ALLOWED = [/^https:\/\/verses\.bysnstudio\.com$/, /^https:\/\/shwwwna\.github\.io$/,/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (!ALLOWED.some((re) => re.test(origin))) return new Response('Forbidden', { status: 403 });
    const cors = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });

    const url = new URL(request.url);
    if (!url.searchParams.get('q')) return new Response('Missing q', { status: 400, headers: cors });
    const res = await fetch(`https://api.esv.org/v3/passage/text/${url.search}`, {
      headers: { Authorization: `Token ${env.ESV_API_KEY}` },
    });
    return new Response(res.body, {
      status: res.status,
      headers: { ...cors, 'Content-Type': res.headers.get('Content-Type') || 'application/json' },
    });
  },
};
