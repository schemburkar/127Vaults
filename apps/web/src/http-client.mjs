// Explicit dependencies keep session state in the composition entry point.
export function createRemoteCall({ installedApp, getCsrf, send = (...args) => fetch(...args), online = () => navigator.onLine }) {
  return async function remoteCall(path, { method = "GET", body, token = getCsrf(), responseLimit } = {}) {
  if (responseLimit !== undefined && (!Number.isSafeInteger(responseLimit) || responseLimit < 1 || responseLimit > 16777216)) throw Error('INVALID_SERVER_RESPONSE');
  if (installedApp && online() === false) throw Error('SERVER_UNREACHABLE');
  let h = {};
  if (body !== undefined) {
    h["Content-Type"] = "application/json";
    h["X-127V-CSRF"] = token;
  }
  let r;
  try {
    r = await send(path, {
      method,
      credentials: "same-origin",
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw Error(
      e.name === "TimeoutError" ? "SERVER_TIMEOUT" : "SERVER_UNREACHABLE",
    );
  }
  let v;
  try {
    if (responseLimit === undefined) v = await r.json();
    else {
      if (Number(r.headers.get('content-length')) > responseLimit) { await r.body?.cancel(); throw Error('oversized'); }
      const reader = r.body?.getReader(); if (!reader) throw Error('missing body');
      const chunks = []; let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read(); if (done) break;
          size += value.byteLength;
          if (size > responseLimit) { await reader.cancel(); throw Error('oversized'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
  } catch {
    throw Error("INVALID_SERVER_RESPONSE");
  }
  if (!r.ok) { const error = Error(v.error === 'base_changed' ? 'BASE_CHANGED' : v.error ?? `HTTP_${r.status}`); error.status = r.status; throw error; }
  return v;
};
}
