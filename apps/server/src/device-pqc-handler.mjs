import { AUTH_COOKIE, AuthError, requireUnsafeRequest, strictJson } from './auth-policy.mjs';
import { HttpBoundaryError, readRequestBody, writeError, writeJson } from './http-boundary.mjs';

export function createDevicePqcHandler(store, authenticate, origin) {
  return async (req, res) => {
    const path = new URL(req.url, origin).pathname;
    if (!['/api/v1/devices/pqc', '/api/v1/devices/pqc/start', '/api/v1/devices/pqc/complete'].includes(path)) return false;
    try {
      const action = path.endsWith('/start') ? 'start' : path.endsWith('/complete') ? 'complete' : 'status';
      if (req.method !== (action === 'status' ? 'GET' : 'POST')) { writeError(res, 405, 'method_not_allowed'); return true; }
      const cookies = String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith(AUTH_COOKIE + '='));
      if (cookies.length !== 1) throw new AuthError();
      const auth = await authenticate(cookies[0].slice(AUTH_COOKIE.length + 1));
      if (action === 'status') { writeJson(res, 200, await store.status(auth)); return true; }
      requireUnsafeRequest(req, origin, req.headers['x-127v-csrf'], auth.csrf);
      const fields = action === 'start' ? ['publicKey'] : ['challengeId', 'signature', 'pqSignature', 'previousPqSignature'];
      const input = strictJson(req, await readRequestBody(req));
      if (Object.keys(input).some(key => !fields.includes(key)) || fields.filter(key => key !== 'previousPqSignature').some(key => !Object.hasOwn(input, key))) throw new AuthError(400);
      writeJson(res, 200, await store[action](auth, input));
    } catch (error) {
      const status = error instanceof AuthError || error instanceof HttpBoundaryError ? error.status : 503;
      writeError(res, status, status === 503 ? 'unavailable' : 'authentication_failed');
    }
    return true;
  };
}
