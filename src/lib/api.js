export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function getJson(url) {
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiError('The server could not be reached', 0, 'network');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    throw new ApiError(body?.error?.message || `Request failed (${res.status})`, res.status, body?.error?.code || 'http');
  }
  return body;
}

async function sendJson(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('The server could not be reached', 0, 'network');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    throw new ApiError(data?.error?.message || `Request failed (${res.status})`, res.status, data?.error?.code || 'http');
  }
  return data;
}

const seg = (s) => encodeURIComponent(s);

export const api = {
  docs: () => getJson('/api/docs'),
  doc: (slug) => getJson(`/api/docs/${seg(slug)}`),
  content: (slug, version) =>
    getJson(`/api/docs/${seg(slug)}/content${version ? `?version=${seg(version)}` : ''}`),
  ready: (slug) => getJson(`/api/docs/${seg(slug)}/ready`),
  annotations: (slug, version) =>
    getJson(`/api/docs/${seg(slug)}/annotations?version=${seg(version || 'head')}`),
  createAnnotation: (slug, body) => sendJson('POST', `/api/docs/${seg(slug)}/annotations`, body),
  updateAnnotation: (slug, id, body) =>
    sendJson('PATCH', `/api/docs/${seg(slug)}/annotations/${seg(id)}`, body),
  deleteAnnotation: (slug, id) => sendJson('DELETE', `/api/docs/${seg(slug)}/annotations/${seg(id)}`),
  // Removes the selected text from the head version and registers the next version.
  deleteText: (slug, body) => sendJson('POST', `/api/docs/${seg(slug)}/deletions`, body),
  // Replaces the selected text in the head version and registers the next version.
  updateText: (slug, body) => sendJson('POST', `/api/docs/${seg(slug)}/updates`, body),
  // Hand-off: mark the head ready for an agent, read the rollback record, roll back with a reason.
  markReady: (slug, body) => sendJson('POST', `/api/docs/${seg(slug)}/ready`, body),
  events: (slug) => getJson(`/api/docs/${seg(slug)}/events`),
  rollback: (slug, body) => sendJson('POST', `/api/docs/${seg(slug)}/rollbacks`, body),
  // Document lifecycle: add a .md as a new document, delete a document, delete an old revision.
  createDocument: (body) => sendJson('POST', '/api/docs', body),
  deleteDocument: (slug) => sendJson('DELETE', `/api/docs/${seg(slug)}`),
  deleteVersion: (slug, versionId) => sendJson('DELETE', `/api/docs/${seg(slug)}/versions/${seg(versionId)}`),
};
