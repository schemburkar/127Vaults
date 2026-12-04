import test from 'node:test';
import assert from 'node:assert/strict';
import { requirePqcPrincipal } from '../src/auth-policy.mjs';

test('provisional and classical sessions cannot become protected principals by default', () => {
  for (const principal of [undefined, {}, { pqcAuthenticated: false }, { pqcAuthenticated: 'true' }]) {
    assert.throws(() => requirePqcPrincipal(principal), error => error.status === 403);
    assert.throws(() => requirePqcPrincipal(principal, { allowClassical: '1' }), error => error.status === 403);
  }
  const protectedPrincipal = { pqcAuthenticated: true };
  assert.equal(requirePqcPrincipal(protectedPrincipal), protectedPrincipal);
  const compatibilityPrincipal = { pqcAuthenticated: false };
  assert.equal(requirePqcPrincipal(compatibilityPrincipal, { allowClassical: true }), compatibilityPrincipal);
});
