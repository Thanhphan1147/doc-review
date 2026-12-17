import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

function makeServer(docs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-review-handoff-api-'));
  const docsDir = path.join(root, 'docs');
  const dataDir = path.join(root, 'data');
  const publicDir = path.join(root, 'dist');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><html><body><div id="app"></div></body></html>');
  for (const [name, body] of Object.entries(docs)) fs.writeFileSync(path.join(docsDir, name), body);
  const { app, store } = createApp({ docsDir, dataDir, publicDir });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        store,
        docsDir,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const DOC = `# Quarter notes

Intro line one.

## Plan

Keep this paragraph.

Drop this paragraph entirely.
`;

const V2 = DOC.replace('Drop this paragraph entirely.', 'Rewritten by the agent.');
const V3 = V2.replace('Keep this paragraph.', 'Keep this paragraph, edited.');

async function post(s, url, body) {
  const res = await fetch(`${s.base}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* no body */
  }
  return { res, json };
}

async function get(s, url, headers) {
  const res = await fetch(`${s.base}${url}`, { headers });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* no body */
  }
  return { res, json };
}

test('POST /ready marks the head ready and GET /ready changes its ETag', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const before = await get(s, '/api/docs/quarter-notes/ready');
    assert.equal(before.res.status, 200);
    assert.equal(before.json.ready, false);
    const etagBefore = before.res.headers.get('etag');

    const { res, json } = await post(s, '/api/docs/quarter-notes/ready', { versionId: 'v1' });
    assert.equal(res.status, 200);
    assert.equal(json.ready, true);
    assert.ok(json.readyAt);
    assert.equal(json.headVersionId, 'v1');
    assert.equal(json.annotationCount, 0);

    const after = await get(s, '/api/docs/quarter-notes/ready', { 'If-None-Match': etagBefore });
    assert.equal(after.res.status, 200);
    assert.equal(after.json.ready, true);
    assert.equal(after.json.readyAt, json.readyAt);
    assert.notEqual(after.res.headers.get('etag'), etagBefore);

    // A stale versionId is a conflict; unknown docs are 404.
    const stale = await post(s, '/api/docs/quarter-notes/ready', { versionId: 'v0' });
    assert.equal(stale.res.status, 409);
    assert.equal(stale.json.error.code, 'version_conflict');
    const missing = await post(s, '/api/docs/nope/ready', {});
    assert.equal(missing.res.status, 404);
    assert.equal(missing.json.error.code, 'doc_not_found');

    // The document list and the content payload show the flag too.
    const list = await get(s, '/api/docs');
    assert.equal(list.json.docs.find((d) => d.slug === 'quarter-notes').ready, true);
    const content = await get(s, '/api/docs/quarter-notes/content');
    assert.equal(content.json.ready, true);
    assert.equal(content.json.readyAt, json.readyAt);
  } finally {
    await s.close();
  }
});

test('POST /versions registers an agent version, clears ready and rejects stale bases with 409', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    await post(s, '/api/docs/quarter-notes/ready', { versionId: 'v1' });

    const { res, json } = await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v1', markdown: V2, note: 'Agent rewrite' });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('location'), '/api/docs/quarter-notes/content?version=v2');
    assert.equal(json.version.id, 'v2');
    assert.equal(json.version.baseId, 'v1');
    assert.equal(json.version.note, 'Agent rewrite');
    assert.equal(json.doc.headVersionId, 'v2');
    assert.equal(json.doc.ready, false);
    assert.equal(json.doc.readyAt, null);

    const head = await get(s, '/api/docs/quarter-notes/content');
    assert.equal(head.json.versionId, 'v2');
    assert.equal(head.json.markdown, V2);
    assert.equal(head.json.ready, false);
    const old = await get(s, '/api/docs/quarter-notes/content?version=v1');
    assert.equal(old.json.markdown, DOC);
    assert.equal(old.json.isHead, false);

    // The agent's run missed v2: posting against v1 is a conflict that names the head.
    const stale = await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v1', markdown: V3, note: 'late' });
    assert.equal(stale.res.status, 409);
    assert.equal(stale.json.error.code, 'version_conflict');
    assert.match(stale.json.error.message, /v2/);

    // Validation paths.
    const noBase = await post(s, '/api/docs/quarter-notes/versions', { markdown: V3 });
    assert.equal(noBase.res.status, 400);
    assert.equal(noBase.json.error.code, 'invalid_version');
    const noMd = await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v2' });
    assert.equal(noMd.res.status, 400);
    assert.equal(noMd.json.error.code, 'invalid_markdown');
    const same = await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v2', markdown: V2 });
    assert.equal(same.res.status, 422);
    assert.equal(same.json.error.code, 'cannot_register');
    const missing = await post(s, '/api/docs/nope/versions', { baseId: 'v1', markdown: V3 });
    assert.equal(missing.res.status, 404);

    // The head is unchanged by all of that.
    const after = await get(s, '/api/docs/quarter-notes');
    assert.equal(after.json.headVersionId, 'v2');
    assert.equal(after.json.versions.length, 2);
  } finally {
    await s.close();
  }
});

test('POST /versions refuses a body over the JSON limit with 413', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    const { res, json } = await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v1', markdown: 'x'.repeat(2_100_000) });
    assert.equal(res.status, 413);
    assert.equal(json.error.code, 'payload_too_large');
    assert.equal((await get(s, '/api/docs/quarter-notes')).json.headVersionId, 'v1');
  } finally {
    await s.close();
  }
});

test('POST /rollbacks moves the head back with a reason; events and rejections read it back', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v1', markdown: V2, note: 'Agent rewrite' });
    await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v2', markdown: V3, note: 'Agent rewrite 2' });
    await post(s, '/api/docs/quarter-notes/ready', { versionId: 'v3' });

    const { res, json } = await post(s, '/api/docs/quarter-notes/rollbacks', {
      versionId: 'v3',
      toVersionId: 'v1',
      reason: 'Both agent edits dropped the plan paragraph.',
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('location'), '/api/docs/quarter-notes/content?version=v1');
    assert.equal(json.event.id, 'e1');
    assert.equal(json.event.type, 'rollback');
    assert.equal(json.event.from, 'v3');
    assert.equal(json.event.fromNote, 'Agent rewrite 2');
    assert.equal(json.event.to, 'v1');
    assert.equal(json.event.reason, 'Both agent edits dropped the plan paragraph.');
    assert.equal(json.doc.headVersionId, 'v1');
    assert.equal(json.doc.ready, false);

    // The head is v1 again, v2/v3 are still there as non-head versions.
    const head = await get(s, '/api/docs/quarter-notes/content');
    assert.equal(head.json.versionId, 'v1');
    assert.equal(head.json.markdown, DOC);
    const doc = await get(s, '/api/docs/quarter-notes');
    assert.deepEqual(doc.json.versions.map((v) => [v.id, v.isHead]), [
      ['v1', true],
      ['v2', false],
      ['v3', false],
    ]);
    const mirror = fs.readFileSync(path.join(s.docsDir, 'quarter-notes.md'), 'utf8');
    assert.equal(mirror, DOC);

    const events = await get(s, '/api/docs/quarter-notes/events');
    assert.equal(events.json.events.length, 1);
    assert.deepEqual(events.json.events[0], json.event);

    const rejections = await get(s, '/api/docs/quarter-notes/rejections');
    assert.equal(rejections.res.status, 200);
    assert.deepEqual(rejections.json.rejections, [
      {
        id: 'e1',
        at: json.event.at,
        rejectedVersionId: 'v3',
        rejectedNote: 'Agent rewrite 2',
        restoredVersionId: 'v1',
        reason: 'Both agent edits dropped the plan paragraph.',
      },
    ]);

    // The next version after a rollback continues numbering on top of the restored head.
    const next = await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v1', markdown: V2.replace('Intro line one.', 'Intro line one, retried.'), note: 'Retry' });
    assert.equal(next.res.status, 201);
    assert.equal(next.json.version.id, 'v4');
    assert.equal(next.json.version.baseId, 'v1');
    const nextRej = await post(s, '/api/docs/quarter-notes/rollbacks', { versionId: 'v4', toVersionId: 'v1', reason: 'Still wrong' });
    assert.equal(nextRej.res.status, 201);
    assert.equal(nextRej.json.event.id, 'e2');
    const two = await get(s, '/api/docs/quarter-notes/rejections');
    assert.deepEqual(two.json.rejections.map((r) => r.id), ['e2', 'e1']);

    // Errors: missing reason (400), stale versionId (409), same head (422), unknown target (404), unknown doc (404).
    const noReason = await post(s, '/api/docs/quarter-notes/rollbacks', { versionId: 'v1', toVersionId: 'v2' });
    assert.equal(noReason.res.status, 400);
    assert.equal(noReason.json.error.code, 'invalid_reason');
    const stale = await post(s, '/api/docs/quarter-notes/rollbacks', { versionId: 'v4', toVersionId: 'v1', reason: 'x' });
    assert.equal(stale.res.status, 409);
    assert.equal(stale.json.error.code, 'version_conflict');
    const same = await post(s, '/api/docs/quarter-notes/rollbacks', { versionId: 'v1', toVersionId: 'v1', reason: 'x' });
    assert.equal(same.res.status, 422);
    assert.equal(same.json.error.code, 'cannot_rollback');
    const unknown = await post(s, '/api/docs/quarter-notes/rollbacks', { versionId: 'v1', toVersionId: 'v9', reason: 'x' });
    assert.equal(unknown.res.status, 404);
    assert.equal(unknown.json.error.code, 'version_not_found');
    const missingDoc = await post(s, '/api/docs/nope/rollbacks', { toVersionId: 'v1', reason: 'x' });
    assert.equal(missingDoc.res.status, 404);
    const missingRej = await get(s, '/api/docs/nope/rejections');
    assert.equal(missingRej.res.status, 404);
    assert.equal(missingRej.json.error.code, 'doc_not_found');
  } finally {
    await s.close();
  }
});

test('a rejected version keeps its annotations and they stay read-only', async () => {
  const s = await makeServer({ 'quarter-notes.md': DOC });
  try {
    await post(s, '/api/docs/quarter-notes/versions', { baseId: 'v1', markdown: V2, note: 'Agent rewrite' });
    const ann = await post(s, '/api/docs/quarter-notes/annotations', { versionId: 'v2', kind: 'range', start: 2, end: 9, quote: 'Quarter', comment: 'note on the agent version' });
    assert.equal(ann.res.status, 201);

    const rb = await post(s, '/api/docs/quarter-notes/rollbacks', { versionId: 'v2', toVersionId: 'v1', reason: 'Not this one' });
    assert.equal(rb.res.status, 201);

    const onV2 = await get(s, '/api/docs/quarter-notes/annotations?version=v2');
    assert.equal(onV2.json.annotations.length, 1);
    assert.equal(onV2.json.annotations[0].comment, 'note on the agent version');
    const onHead = await get(s, '/api/docs/quarter-notes/annotations?version=head');
    assert.equal(onHead.json.annotations.length, 0);
    const patch = await fetch(`${s.base}/api/docs/quarter-notes/annotations/${ann.json.annotation.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ comment: 'edit' }),
    });
    assert.equal(patch.status, 409);
    assert.equal((await patch.json()).error.code, 'annotation_locked');
  } finally {
    await s.close();
  }
});
