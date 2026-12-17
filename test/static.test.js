import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

// The HTML names the hashed bundle. If it is cached past a deploy the browser
// asks for a bundle that no longer exists and shows a blank page, so index.html
// must revalidate, missing /assets/* files must 404 (not answer with HTML), and
// hashed assets can be cached forever.

function makeServer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-static-'));
  const docsDir = path.join(root, 'docs');
  const dataDir = path.join(root, 'data');
  const publicDir = path.join(root, 'dist');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'fonts'), { recursive: true });
  fs.writeFileSync(
    path.join(publicDir, 'index.html'),
    '<!doctype html><html><body><div id="app"></div><script type="module" src="/assets/app-abc123.js"></script></body></html>',
  );
  fs.writeFileSync(path.join(publicDir, 'assets', 'app-abc123.js'), 'console.log("app");\n');
  fs.writeFileSync(path.join(publicDir, 'assets', 'app-abc123.css'), 'body { margin: 0; }\n');
  fs.writeFileSync(path.join(publicDir, 'fonts', 'plex.woff2'), 'font');
  const { app } = createApp({ docsDir, dataDir, publicDir });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('index.html revalidates on every load (root and client-side routes)', async () => {
  const s = await makeServer();
  try {
    for (const url of ['/', '/doc/caching-notes']) {
      const res = await fetch(`${s.base}${url}`);
      assert.equal(res.status, 200, url);
      assert.match(res.headers.get('content-type'), /text\/html/, url);
      assert.equal(res.headers.get('cache-control'), 'no-cache', url);
      const html = await res.text();
      assert.match(html, /<div id="app">/, url);
    }
  } finally {
    await s.close();
  }
});

test('hashed assets under /assets/ are immutable; other static files keep a short cache', async () => {
  const s = await makeServer();
  try {
    for (const file of ['app-abc123.js', 'app-abc123.css']) {
      const res = await fetch(`${s.base}/assets/${file}`);
      assert.equal(res.status, 200, file);
      const cc = res.headers.get('cache-control');
      assert.match(cc, /public/, file);
      assert.match(cc, /immutable/, file);
      assert.match(cc, /max-age=31536000/, file);
      await res.text();
    }
    const font = await fetch(`${s.base}/fonts/plex.woff2`);
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('cache-control'), 'public, max-age=3600');
    await font.text();
  } finally {
    await s.close();
  }
});

test('a missing asset is a 404, never the HTML page', async () => {
  const s = await makeServer();
  try {
    for (const url of ['/assets/app-old999.js', '/assets/app-old999.css']) {
      const res = await fetch(`${s.base}${url}`);
      assert.equal(res.status, 404, url);
      assert.match(res.headers.get('content-type'), /text\/plain/, url);
      const body = await res.text();
      assert.doesNotMatch(body, /<div id="app">/, url);
    }
  } finally {
    await s.close();
  }
});
