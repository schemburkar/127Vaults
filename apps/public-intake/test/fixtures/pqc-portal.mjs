// Synthetic portal driver for tests of billing/directory behavior. It completes
// the production PQ ceremony instead of disabling the default security policy.
import { protectFixtureSession } from '../../../../scripts/sites/fixtures/pqc-device.mjs';
import { handleCustomerPortal } from '../../cloudflare/customer-portal.mjs';
import { TrialStore } from '../../cloudflare/store.mjs';
import { encryptionKey, limiterKey } from '../../cloudflare/crypto.mjs';

const devicesByFixture = new WeakMap();
export async function protectWorkerTestSession(fixture, response, options) {
  let devices = devicesByFixture.get(fixture);
  if (!devices) { devices = new Map(); devicesByFixture.set(fixture, devices); }
  if (!options) {
    // Keep primary sign-in and PQ completion on the same Worker clock.
    const origin = fixture.env.CUSTOMER_ORIGIN ?? fixture.env.PUBLIC_INTAKE_ORIGIN;
    return protectFixtureSession({ origins: { customer: origin },
      request: (_surface, path, init) => fixture.mf.dispatchFetch(origin + path, init),
    }, response, devices);
  }
  const { env = fixture.env, now = Date.now() } = options;
  const origin = env.CUSTOMER_ORIGIN ?? env.PUBLIC_INTAKE_ORIGIN;
  const store = fixture.store ?? new TrialStore(fixture.db,
    await encryptionKey(env.INTAKE_KEY, 'contacts'), await encryptionKey(env.INTAKE_KEY, 'trials'),
    () => now, await limiterKey(env.INTAKE_KEY));
  return protectFixtureSession({ origins: { customer: origin },
    request: (_surface, path, options) => handleCustomerPortal(new Request(origin + path, options), env, store, now),
  }, response, devices);
}
