// Hash routing contract: `#<engine-id>` selects an engine. Malformed or unknown hashes fall back to the first engine.
// openEngine uses history.replaceState, which does not fire `hashchange`, so listening to it cannot loop.
export function resolveRoute(hash, engines) {
  let raw = String(hash ?? '').replace(/^#/, '');
  try { raw = decodeURIComponent(raw); } catch { raw = ''; }
  const hit = engines.find(e => e.id === raw);
  return { id: (hit ?? engines[0]).id, matched: Boolean(hit), requested: raw };
}
export const routeHash = id => `#${encodeURIComponent(id)}`;
/** Attach routing: calls open(id) now and on every hashchange. Returns an unsubscribe. */
export function bindRouter({ win, engines, open }) {
  const go = () => open(resolveRoute(win.location.hash, engines).id);
  win.addEventListener('hashchange', go);
  go();
  return () => win.removeEventListener('hashchange', go);
}
