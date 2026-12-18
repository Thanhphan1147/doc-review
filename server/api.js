import crypto from 'node:crypto';
import express from 'express';
import { HttpError } from './store.js';

const wrap = (fn) => (req, res, next) => {
  try {
    fn(req, res, next);
  } catch (err) {
    next(err);
  }
};

export function createApiRouter(store) {
  const r = express.Router();
  r.use(express.json({ limit: '2mb' }));

  r.get('/health', (req, res) => {
    res.json({ ok: true, docs: store.listDocs().length });
  });

  r.get('/docs', wrap((req, res) => {
    const wantReady = req.query.ready === '1' || req.query.ready === 'true';
    res.json({ docs: store.listDocs(wantReady ? { ready: true } : undefined), recent: store.recentVersions() });
  }));

  // Adding a document from the UI: the first version is the uploaded .md text.
  r.post('/docs', wrap((req, res) => {
    const { doc } = store.createDocument(req.body ?? {});
    res.status(201).location(`/api/docs/${encodeURIComponent(doc.slug)}`).json({ doc });
  }));

  // Deleting a document removes it from the library and the store.
  r.delete('/docs/:slug', wrap((req, res) => {
    res.json(store.deleteDocument(req.params.slug));
  }));

  // Deleting an old revision removes that snapshot and the notes written on it.
  r.delete('/docs/:slug/versions/:versionId', wrap((req, res) => {
    res.json(store.deleteVersion(req.params.slug, req.params.versionId));
  }));

  // A document's retention: how many of its newest versions are kept (default 10).
  // Lowering the limit prunes the oldest non-head versions at once.
  r.patch('/docs/:slug', wrap((req, res) => {
    res.json(store.setKeepVersions(req.params.slug, req.body ?? {}));
  }));

  r.get('/docs/:slug', wrap((req, res) => {
    res.json(store.getDoc(req.params.slug));
  }));

  r.get('/docs/:slug/content', wrap((req, res) => {
    res.json(store.getContent(req.params.slug, req.query.version));
  }));

  r.get('/docs/:slug/versions', wrap((req, res) => {
    res.json({ slug: req.params.slug, versions: store.getVersions(req.params.slug) });
  }));

  r.get('/docs/:slug/sections', wrap((req, res) => {
    res.json(store.getSections(req.params.slug, req.query.version));
  }));

  r.get('/docs/:slug/sections/:sectionId', wrap((req, res) => {
    res.json(store.getSection(req.params.slug, req.params.sectionId, req.query.version));
  }));

  r.get('/docs/:slug/annotations', wrap((req, res) => {
    res.json(store.getAnnotations(req.params.slug, { versionId: req.query.version, status: req.query.status }));
  }));

  r.post('/docs/:slug/annotations', wrap((req, res) => {
    const annotation = store.createAnnotation(req.params.slug, req.body ?? {});
    res.status(201).location(`/api/docs/${encodeURIComponent(req.params.slug)}/annotations/${encodeURIComponent(annotation.id)}`).json({ annotation });
  }));

  r.patch('/docs/:slug/annotations/:id', wrap((req, res) => {
    res.json({ annotation: store.updateAnnotation(req.params.slug, req.params.id, req.body ?? {}) });
  }));

  r.delete('/docs/:slug/annotations/:id', wrap((req, res) => {
    res.json(store.deleteAnnotation(req.params.slug, req.params.id));
  }));

  r.get('/docs/:slug/events', wrap((req, res) => {
    res.json(store.getEvents(req.params.slug));
  }));

  // The reviewer's rejection record: the last few rollbacks with their reasons,
  // newest first — what the next agent run reads before it tries again.
  r.get('/docs/:slug/rejections', wrap((req, res) => {
    res.json(store.getRejections(req.params.slug));
  }));

  // A deletion is reviewer edit: it removes the selected text from the head
  // version and registers the result as a new version.
  r.post('/docs/:slug/deletions', wrap((req, res) => {
    const result = store.deleteText(req.params.slug, req.body ?? {});
    res
      .status(201)
      .location(`/api/docs/${encodeURIComponent(req.params.slug)}/content?version=${encodeURIComponent(result.version.id)}`)
      .json(result);
  }));

  // An update is reviewer edit: it replaces the selected text in the head
  // version with the edited text and registers the result as a new version.
  r.post('/docs/:slug/updates', wrap((req, res) => {
    const result = store.updateText(req.params.slug, req.body ?? {});
    res
      .status(201)
      .location(`/api/docs/${encodeURIComponent(req.params.slug)}/content?version=${encodeURIComponent(result.version.id)}`)
      .json(result);
  }));

  // Edit mode: a preview applies one delete or update to the draft markdown in
  // memory and returns the result — nothing is stored and no version is made.
  r.post('/docs/:slug/edit-preview', wrap((req, res) => {
    res.json(store.previewEdit(req.params.slug, req.body ?? {}));
  }));

  // Committing an edit session: every staged delete and update lands as one
  // version on top of the head.
  r.post('/docs/:slug/commits', wrap((req, res) => {
    const result = store.commitEdits(req.params.slug, req.body ?? {});
    res
      .status(201)
      .location(`/api/docs/${encodeURIComponent(req.params.slug)}/content?version=${encodeURIComponent(result.version.id)}`)
      .json(result);
  }));

  // The hand-off: the reviewer marks the head ready for an agent to pick up,
  // the agent registers the next version on top of it, and the reviewer can
  // roll that back with a reason the next run reads.
  r.post('/docs/:slug/ready', wrap((req, res) => {
    res.json(store.markReady(req.params.slug, req.body ?? {}));
  }));

  r.post('/docs/:slug/versions', wrap((req, res) => {
    const result = store.registerAgentVersion(req.params.slug, req.body ?? {});
    res
      .status(201)
      .location(`/api/docs/${encodeURIComponent(req.params.slug)}/content?version=${encodeURIComponent(result.version.id)}`)
      .json(result);
  }));

  r.post('/docs/:slug/rollbacks', wrap((req, res) => {
    const result = store.rollback(req.params.slug, req.body ?? {});
    res
      .status(201)
      .location(`/api/docs/${encodeURIComponent(req.params.slug)}/content?version=${encodeURIComponent(result.event.to)}`)
      .json(result);
  }));

  // Deliberately tiny: the endpoint agents poll to stop early.
  r.get('/docs/:slug/ready', wrap((req, res) => {
    const body = JSON.stringify(store.getReady(req.params.slug));
    const etag = `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
    res.set('Cache-Control', 'no-store');
    res.set('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.type('application/json').send(body);
  }));

  r.use((req, res, next) => {
    next(new HttpError(404, 'not_found', `No API route for ${req.method} ${req.originalUrl}`));
  });

  return r;
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
    return;
  }
  if (err.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large' } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong on the server' } });
}
