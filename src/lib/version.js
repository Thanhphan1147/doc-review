/* App build identity, injected by Vite (see vite.config.js). */
export const APP_VERSION = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;
export const APP_COMMIT = typeof __APP_COMMIT__ === 'undefined' ? 'dev' : __APP_COMMIT__;
export const VERSION_LABEL = `v${APP_VERSION} · ${APP_COMMIT}`;
