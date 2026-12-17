import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import { createStore } from './store.js';
import { createApiRouter, errorHandler } from './api.js';

export function createApp({ docsDir, dataDir, publicDir } = {}) {
  const store = createStore({ docsDir: docsDir ?? config.docsDir, dataDir: dataDir ?? config.dataDir });
  const warnings = store.init();

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  app.use('/api', createApiRouter(store));

  // Cache rules matter for deploys: the HTML names the hashed bundle, so it
  // must revalidate on every load (a cached copy points at a bundle the next
  // deploy deleted), while files under /assets/ carry their hash in the name
  // and can be kept forever.
  const staticDir = publicDir ?? config.publicDir;
  app.use(
    express.static(staticDir, {
      index: 'index.html',
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
        else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else res.setHeader('Cache-Control', 'public, max-age=3600');
      },
    }),
  );

  // Client-side routes (/doc/<slug>) all serve the single page.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return next();
    // A missing bundle is a 404, not a page: answering a script request with
    // HTML leaves the browser showing a blank page after a deploy.
    if (req.path.startsWith('/assets/')) return res.status(404).type('text/plain').send('Not found');
    res.set('Cache-Control', 'no-cache');
    res.sendFile('index.html', { root: staticDir });
  });

  app.use(errorHandler);
  return { app, store, warnings };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const { app, warnings } = createApp();
  for (const w of warnings) console.warn(`[doc-review] ${w}`);
  app.listen(config.port, config.host, () => {
    console.log(`[doc-review] http://localhost:${config.port}  docs=${config.docsDir}  data=${config.dataDir}`);
  });
}
