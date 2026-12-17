import { onRequest as handleYtCaptions } from './functions/api/yt-captions.js';
import { onRequest as handleYtFallback } from './functions/api/yt-fallback.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cleanPath = url.pathname.replace(/\/$/, '');

    if (cleanPath === '/api/yt-captions') {
      return handleYtCaptions({ request, env, ctx });
    }

    if (cleanPath === '/api/yt-fallback') {
      return handleYtFallback({ request, env, ctx });
    }

    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    return new Response(JSON.stringify({ ok: false, error: 'Route not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  },
};
