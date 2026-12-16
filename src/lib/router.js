export function parseRoute() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(location.search);
  if (path === '/') return { name: 'list' };
  const m = /^\/doc\/([^/]+)$/.exec(path);
  if (m) return { name: 'doc', slug: decodeURIComponent(m[1]), version: params.get('v') || null };
  return { name: 'missing' };
}

export function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', url);
  else history.pushState({}, '', url);
  window.dispatchEvent(new Event('app:navigate'));
}

/** Follow an in-app link; modified clicks are left to the browser. */
export function handleNav(e, href) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  navigate(href);
}
