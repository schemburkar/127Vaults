import { isIP } from 'node:net';
import { validServerHostname } from './hostname.mjs';

// Certificate identity and key exchange are separate. Browser-compatible TLS 1.3
// is the default; strict hybrid-only policy remains an explicit operator choice.
export function pqTlsOptions(env = {}) {
  if (env.VAULTS_CLASSICAL_TLS !== undefined && !['0', '1'].includes(env.VAULTS_CLASSICAL_TLS)) throw Error('Invalid classical TLS compatibility flag.');
  if (env.VAULTS_TLS_PROFILE !== undefined && !['browser-compatible','pq-only'].includes(env.VAULTS_TLS_PROFILE)) throw Error('Invalid TLS profile.');
  const compatibility = env.VAULTS_CLASSICAL_TLS === '1';
  const browserCompatible = env.VAULTS_TLS_PROFILE ? env.VAULTS_TLS_PROFILE === 'browser-compatible' : env.VAULTS_CLASSICAL_TLS !== '0';
  if (env.VAULTS_TLS_PROFILE === 'pq-only' && compatibility) throw Error('Conflicting TLS profiles.');
  let ecdhCurve = browserCompatible ? 'X25519MLKEM768:X25519:prime256v1:secp384r1' : 'X25519MLKEM768';
  if (env.VAULTS_TLS_GROUPS !== undefined) {
    const offered = env.VAULTS_TLS_GROUPS;
    if (!compatibility || typeof offered !== 'string' || offered.length > 128 || !offered.length
      || offered.split(':').some(group => !['X25519MLKEM768', 'X25519', 'prime256v1', 'secp384r1'].includes(group))) throw Error('Custom TLS groups require explicit classical compatibility.');
    ecdhCurve = offered;
  }
  return { minVersion: compatibility ? 'TLSv1.2' : 'TLSv1.3', maxVersion: 'TLSv1.3',
    ecdhCurve, ...(compatibility ? {} : { ciphers: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256' }) };
}

const privateV4 = value => {
  if (isIP(value) !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};

export function transportConfig(env) {
  const mode = env.VAULTS_ACCESS_MODE ?? 'loopback';
  const bind = env.VAULTS_BIND ?? '127.0.0.1';
  const endpoint = env.VAULTS_ENDPOINT_HOST ?? '127.0.0.1';
  const publication = env.VAULTS_PUBLISH_ADDRESS ?? '127.0.0.1';
  const networkAddress = env.VAULTS_NETWORK_ADDRESS ?? endpoint;
  const portText = env.PORT ?? '12780';
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  if (!['loopback', 'private-lan', 'tailscale'].includes(mode)) throw new Error('Unsupported access mode.');
  if (mode === 'loopback') {
    if (!['127.0.0.1', '::1'].includes(publication)) throw new Error('Loopback mode requires loopback publication.');
    if (!['localhost', '127.0.0.1', '::1'].includes(endpoint)) throw new Error('Loopback endpoint must be localhost or literal loopback.');
  } else if (mode === 'tailscale') {
    const [a, b] = networkAddress.split('.').map(Number);
    if (isIP(networkAddress) !== 4 || a !== 100 || b < 64 || b > 127
      || (endpoint !== networkAddress && !validServerHostname(endpoint))
      || publication !== '127.0.0.1' || !privateV4(bind)) throw new Error('Tailscale mode requires a tailnet IPv4 address, exact hostname and loopback-only publication.');
  } else if (!privateV4(networkAddress) || publication !== networkAddress
    || (endpoint !== networkAddress && !validServerHostname(endpoint))) {
    throw new Error('Private-LAN mode requires one identical private IPv4 endpoint and publication address.');
  }
  if (['0.0.0.0', '::'].includes(bind)) throw new Error('Wildcard bind is forbidden.');
  if (mode === 'loopback' && bind !== '127.0.0.1' && bind !== '::1' && !privateV4(bind)) throw new Error('Invalid container bind.');
  if (mode === 'private-lan' && !privateV4(bind)) throw new Error('Private-LAN container bind must be private.');
  const displayHost = endpoint.includes(':') ? `[${endpoint}]` : endpoint;
  const authority = `${displayHost}:${port}`;
  return { mode, bind, endpoint, publication, port, authority, origin: `https://${authority}`, ipEndpoint: isIP(endpoint) !== 0 };
}

export function requestAllowed(req, config) {
  // This is an origin server, not a proxy. Reject targets whose URL parsing
  // could throw in a downstream handler or select another authority.
  if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')
    || /[\\#\u0000-\u0020\u007f]/.test(req.url)) return false;
  try { if (new URL(req.url, config.origin).origin !== config.origin) return false; }
  catch { return false; }
  const hosts = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === 'host');
  if (hosts.length !== 1 || req.headers.host !== config.authority) return false;
  if (req.headers.origin !== undefined && req.headers.origin !== config.origin) return false;
  return !Object.keys(req.headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'));
}

export function sniAllowed(servername, config) {
  return servername === '' ? config.ipEndpoint : servername === config.endpoint;
}

export function vaultTransports(primary, aliases = '') {
  const transports = new Map([[primary.authority, primary]]);
  if (!aliases) return transports;
  if (aliases.length > 47) throw Error('Too many vault endpoint aliases.');
  const endpoints = aliases.split(',');
  if (endpoints.length > 3) throw Error('Too many vault endpoint aliases.');
  for (const endpoint of endpoints) {
    const [first, second] = endpoint.split('.').map(Number);
    const tailnet = isIP(endpoint) === 4 && first === 100 && second >= 64 && second <= 127;
    if (endpoint !== '127.0.0.1' && !privateV4(endpoint) && !tailnet) {
      throw Error('Vault endpoint aliases must be loopback, private LAN or tailnet IPv4 addresses.');
    }
    const authority = `${endpoint}:${primary.port}`;
    if (transports.has(authority)) throw Error('Duplicate vault endpoint.');
    transports.set(authority, { endpoint, authority, origin: `https://${authority}`, ipEndpoint: true });
  }
  return transports;
}

export function localAdminRequestAllowed(req, config, relayPeer) {
  return isIP(relayPeer) === 4 && req.socket.remoteAddress === relayPeer && requestAllowed(req, config);
}
