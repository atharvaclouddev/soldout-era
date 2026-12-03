import { createD1Adapter } from './db-core.js';
import { handleApiRequest } from './api-handler.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) {
        return new Response(
          JSON.stringify({ error: 'D1 database binding "DB" is not configured in wrangler.jsonc.' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
      }
      try {
        const db = createD1Adapter(env.DB);
        return await handleApiRequest(request, env, db, ctx);
      } catch (err) {
        console.error('Worker API error:', err);
        return new Response(JSON.stringify({ error: err?.message || 'Internal Worker error.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && request.method === 'GET') {
      const indexUrl = new URL('/index.html', url.origin);
      return env.ASSETS.fetch(new Request(indexUrl, request));
    }
    return assetRes;
  }
};
