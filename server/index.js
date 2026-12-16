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
  app.use(express.static(publicDir ?? config.publicDir, { index: 'index.html', maxAge: '1h' }));

  // Client-side routes (/doc/<slug>) all serve the single page.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return next();
    res.sendFile('index.html', { root: publicDir ?? config.publicDir });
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
