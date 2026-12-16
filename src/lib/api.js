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

const seg = (s) => encodeURIComponent(s);

export const api = {
  docs: () => getJson('/api/docs'),
  doc: (slug) => getJson(`/api/docs/${seg(slug)}`),
  content: (slug, version) =>
    getJson(`/api/docs/${seg(slug)}/content${version ? `?version=${seg(version)}` : ''}`),
  ready: (slug) => getJson(`/api/docs/${seg(slug)}/ready`),
};
