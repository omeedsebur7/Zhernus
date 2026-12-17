import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Local dev middleware so `/api/yt-captions` and `/api/yt-fallback`
 * execute the exact Cloudflare Pages Functions (`/functions/api/*.js`)
 * seamlessly during `npm run dev` without requiring external servers.
 */
function cloudflarePagesFunctionsDevPlugin(): Plugin {
  return {
    name: 'cloudflare-pages-functions-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith('/api/')) {
          return next();
        }
        try {
          const parsedUrl = new URL(req.url, 'http://localhost:5173');
          const routeName = parsedUrl.pathname.replace(/^\/api\//, '').replace(/\/$/, '');
          let mod: { onRequest?: (ctx: { request: Request }) => Promise<Response> } | null = null;

          if (routeName === 'yt-captions') {
            mod = await import('./functions/api/yt-captions.js');
          } else if (routeName === 'yt-fallback') {
            mod = await import('./functions/api/yt-fallback.js');
          }

          if (!mod || typeof mod.onRequest !== 'function') {
            return next();
          }

          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === 'string') headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(', '));
          }

          const webReq = new Request(parsedUrl.toString(), {
            method: req.method || 'GET',
            headers,
          });

          const webRes = await mod.onRequest({ request: webReq });
          res.statusCode = webRes.status;
          webRes.headers.forEach((value, key) => {
            res.setHeader(key, value);
          });

          if (!webRes.body) {
            res.end();
            return;
          }

          const reader = webRes.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(value);
          }
          res.end();
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : 'Internal Function Error',
            })
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), cloudflarePagesFunctionsDevPlugin()],
  build: {
    target: 'es2020',
    sourcemap: false,
  },
});
