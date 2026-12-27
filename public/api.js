export async function api(method, url, body) {
  const json = body !== undefined && !(body instanceof Blob);
  let res;
  try {
    res = await fetch(url, { method, body: json ? JSON.stringify(body) : body, headers: json ? { 'content-type': 'application/json' } : {} });
  } catch {
    throw new Error('The portal is not running. Double-click start.command, then reload this page.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || data?.error || data?.message || `Request failed (${res.status}). Reload the page and try again.`);
  return data;
}
export const sid = id => `/api/sessions/${encodeURIComponent(id)}`;
export function watch(id, onSession) {
  const es = new EventSource(sid(id) + '/events');
  const read = e => { try { const d = JSON.parse(e.data); onSession(d.session || d); } catch { /* keep-alive */ } };
  es.onmessage = read;
  es.addEventListener('session', read);
  return () => es.close();
}
