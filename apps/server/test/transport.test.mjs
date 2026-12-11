import test from 'node:test';
import assert from 'node:assert/strict';
import { localAdminRequestAllowed, requestAllowed, sniAllowed, transportConfig, vaultTransports, pqTlsOptions } from '../src/transport.mjs';

test('browser-compatible TLS 1.3 defaults retain an explicit hybrid-only profile', () => {
  assert.deepEqual(pqTlsOptions(), { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: 'X25519MLKEM768:X25519:prime256v1:secp384r1', ciphers: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256' });
  assert.equal(pqTlsOptions({VAULTS_TLS_PROFILE:'pq-only'}).ecdhCurve,'X25519MLKEM768');
  assert.equal(pqTlsOptions({VAULTS_CLASSICAL_TLS:'0'}).ecdhCurve,'X25519MLKEM768');
  assert.throws(()=>pqTlsOptions({VAULTS_TLS_PROFILE:'unknown'}));
  assert.throws(() => pqTlsOptions({ VAULTS_TLS_GROUPS: 'X25519' }));
  assert.throws(() => pqTlsOptions({ VAULTS_CLASSICAL_TLS: 'yes' }));
  assert.throws(() => pqTlsOptions({ VAULTS_CLASSICAL_TLS: '1', VAULTS_TLS_GROUPS: 'unreviewed-group' }));
  assert.equal(pqTlsOptions({ VAULTS_CLASSICAL_TLS: '1', VAULTS_TLS_GROUPS: 'X25519' }).ecdhCurve, 'X25519');
  assert.equal(pqTlsOptions({ VAULTS_CLASSICAL_TLS: '1' }).minVersion, 'TLSv1.2');
});

test('additional private endpoints preserve the original origin and forbid cross-origin requests', () => {
  const primary = transportConfig({});
  const transports = vaultTransports(primary, '192.168.1.20,100.64.0.10');
  assert.equal(transports.get(primary.authority), primary);
  for (const config of transports.values()) {
    const request = { url: '/', rawHeaders: ['Host', config.authority], headers: { host: config.authority, origin: config.origin } };
    assert.equal(requestAllowed(request, config), true);
    for (const other of transports.values()) {
      if (other !== config) assert.equal(requestAllowed({ ...request, headers: { ...request.headers, origin: other.origin } }, config), false);
    }
  }
  for (const aliases of ['8.8.8.8', '0.0.0.0', '127.0.0.1', '100.128.0.1', '192.168.1.20,', 'vault.example.com']) {
    assert.throws(() => vaultTransports(primary, aliases));
  }
});

test('separate admin listener requires the trusted relay, exact loopback authority and origin', () => {
  const admin = transportConfig({ PORT: '12781' });
  const relay = '172.28.127.4';
  const req = { url: '/api/admin/session', rawHeaders: ['Host', admin.authority],
    headers: { host: admin.authority, origin: admin.origin }, socket: { remoteAddress: relay } };
  assert.equal(localAdminRequestAllowed(req, admin, relay), true);
  assert.equal(localAdminRequestAllowed(req, admin, undefined), false);
  assert.equal(localAdminRequestAllowed({ ...req, socket: { remoteAddress: '172.28.127.3' } }, admin, relay), false);
  assert.equal(localAdminRequestAllowed({ ...req, headers: { ...req.headers, origin: 'https://100.64.0.10:12780' } }, admin, relay), false);
  assert.equal(localAdminRequestAllowed({ ...req, headers: { ...req.headers, host: '127.0.0.1:12780' } }, admin, relay), false);
});

test('accepts exact loopback and private-LAN configurations', () => {
  assert.equal(transportConfig({}).origin, 'https://127.0.0.1:12780');
  assert.equal(transportConfig({ VAULTS_ACCESS_MODE: 'private-lan', VAULTS_BIND: '172.28.127.2', VAULTS_ENDPOINT_HOST: '192.168.1.8', VAULTS_PUBLISH_ADDRESS: '192.168.1.8' }).authority, '192.168.1.8:12780');
});

test('tailnet endpoint retains loopback publication and exact Host/Origin checks', () => {
  const env = {VAULTS_ACCESS_MODE:'tailscale',VAULTS_BIND:'172.28.102.2',VAULTS_ENDPOINT_HOST:'100.64.0.10',VAULTS_PUBLISH_ADDRESS:'127.0.0.1'};
  const config=transportConfig(env);
  assert.equal(config.origin,'https://100.64.0.10:12780');
  for (const changes of [{VAULTS_PUBLISH_ADDRESS:'100.64.0.10'},{VAULTS_ENDPOINT_HOST:'8.8.8.8'},
    {VAULTS_ENDPOINT_HOST:'100.128.0.1'},{VAULTS_ENDPOINT_HOST:'vault.example.com'}]) assert.throws(()=>transportConfig({...env,...changes}));
});

test('refuses public, wildcard, mismatched, and custom-domain exposure', () => {
  for (const env of [
    { VAULTS_BIND: '0.0.0.0' },
    { VAULTS_ACCESS_MODE: 'private-lan', VAULTS_BIND: '172.28.127.2', VAULTS_ENDPOINT_HOST: '8.8.8.8', VAULTS_PUBLISH_ADDRESS: '8.8.8.8' },
    { VAULTS_ACCESS_MODE: 'private-lan', VAULTS_BIND: '172.28.127.2', VAULTS_ENDPOINT_HOST: '192.168.1.8', VAULTS_PUBLISH_ADDRESS: '192.168.1.9' },
    { VAULTS_ACCESS_MODE: 'private-lan', VAULTS_BIND: '172.28.127.2', VAULTS_ENDPOINT_HOST: 'vault.example.com', VAULTS_PUBLISH_ADDRESS: '192.168.1.8' }
  ]) assert.throws(() => transportConfig(env));
});

test('Host, Origin, forwarded headers, and SNI are exact', () => {
  const config = transportConfig({});
  const request = (host, origin, extra = {}) => ({ url: '/', rawHeaders: ['Host', host], headers: { host, ...(origin ? { origin } : {}), ...extra } });
  assert.equal(requestAllowed(request(config.authority, config.origin), config), true);
  assert.equal(requestAllowed(request('evil.test:12780', config.origin), config), false);
  assert.equal(requestAllowed(request(config.authority, 'https://evil.test'), config), false);
  assert.equal(requestAllowed(request(config.authority, config.origin, { 'x-forwarded-host': config.authority }), config), false);
  assert.equal(sniAllowed('127.0.0.1', config), true);
  assert.equal(sniAllowed('', config), true);
  assert.equal(sniAllowed('evil.test', config), false);
});

test('custom DNS preserves private publication and exact hostname boundaries', () => {
  for (const mode of ['private-lan','tailscale']) {
    const address = mode === 'tailscale' ? '100.64.0.10' : '192.168.1.20';
    const env = { VAULTS_ACCESS_MODE:mode, VAULTS_BIND:'172.28.127.2', VAULTS_NETWORK_ADDRESS:address,
      VAULTS_ENDPOINT_HOST:'vault.home.arpa', VAULTS_PUBLISH_ADDRESS:mode === 'tailscale' ? '127.0.0.1' : address };
    const config = transportConfig(env);
    assert.equal(config.origin,'https://vault.home.arpa:12780');
    assert.equal(sniAllowed('vault.home.arpa',config),true);
    assert.equal(sniAllowed('',config),false);
    assert.equal(sniAllowed(address,config),false);
    for (const host of [address,'evil.example.com']) {
      assert.equal(requestAllowed({url:'/',rawHeaders:['Host',`${host}:12780`],headers:{host:`${host}:12780`}},config),false);
    }
    for (const name of ['vault.local','vault.localhost','*.example.com']) assert.throws(() => transportConfig({...env,VAULTS_ENDPOINT_HOST:name}));
    assert.throws(() => transportConfig({...env,VAULTS_NETWORK_ADDRESS:'8.8.8.8'}));
  }
});
