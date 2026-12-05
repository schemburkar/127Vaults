import {pqTlsOptions} from '../src/transport.mjs';
import {receivePrivileged,privilegedContentType} from '../src/privileged-channel.mjs';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { containRequestErrors, HttpBoundaryError, parseJsonObject, readRequestBody, writeError } from '../src/http-boundary.mjs';
import { readSecretFile } from '../src/runtime-config.mjs';
import { cloudDatabaseConfig } from './database-config.mjs';
import { cloudPublicOrigin, cloudTenantUrl, validCloudSlug } from './tenant-url.mjs';
import { activateCloudTenant, CloudOperatorError, issueCloudBootstrapToken, provisionCloudTenant, readCloudTenants,
  setCloudTenantSeatLimit, setCloudTenantSuspension, verifyCloudDatabase, verifyCloudManagementLogin } from './operator.mjs';

export async function createCloudManagementHandler({ pool, serviceToken, tokenKey, createOpaqueSetup, publicOrigin = cloudPublicOrigin }) {
  if (!/^[a-f0-9]{64}$/.test(serviceToken ?? '') || !Buffer.isBuffer(tokenKey) || tokenKey.length !== 32 ||
      typeof createOpaqueSetup !== 'function') {
    throw new Error('Cloud management configuration is incomplete.');
  }
  await verifyCloudManagementLogin(pool);
  await verifyCloudDatabase(pool, 'global');

  const commands = new Map([
    ['list', [[], (client, input) => readCloudTenants(client, input)]],
    ['provision', [['slug', 'maxActiveUsers', 'ownerIdentityId', 'ownerEmail'], (client, input) => provisionCloudTenant(client, { ...input, createOpaqueSetup })]],
    ['issue-setup', [['slug'], async (client, input) => {
      const { id, setupUrl } = await issueCloudBootstrapToken(client, { ...input, tokenKey });
      return { id, setupUrl };
    }]],
    ['activate', [['slug'], activateCloudTenant]],
    ['suspend', [['slug'], (client, input) => setCloudTenantSuspension(client, { ...input, suspended: true })]],
    ['resume', [['slug'], (client, input) => setCloudTenantSuspension(client, { ...input, suspended: false })]],
    ['set-seats', [['slug', 'maxActiveUsers'], setCloudTenantSeatLimit]]
  ]);
  return async (req, res) => {
    const command = commands.get(/^\/internal\/cloud\/v1\/([a-z-]+)$/.exec(req.url)?.[1]);
    if (!command) return writeError(res, 404, 'not_found');
    if (req.method !== 'POST') return writeError(res, 405, 'method_not_allowed');
    let channel;
    try{channel=await protectedRequest(req,pool,serviceToken,'management');}catch{return writeError(res,401,'protected_channel_required');}
    const actor=channel.actor;
    if(!/^[A-Za-z0-9][A-Za-z0-9_:@.-]{0,127}$/.test(actor))return protectedReply(res,channel,400,{error:'invalid_operator'});
    const [fields, execute] = command;
    try {
      const input = protectedInput(channel.value,fields);
      if (fields.includes('slug') && !validCloudSlug(input.slug)) {
        return protectedReply(res,channel,400,{error:'invalid_tenant_slug'});
      }
      const client = await pool.connect();
      try { await protectedReply(res,channel,200,await execute(client,{...input,region:'global',actor,publicOrigin})); }
      finally { client.release(); }
    } catch (error) {
      if (error instanceof HttpBoundaryError) return protectedReply(res,channel,error.status,{error:error.code});
      if (error instanceof CloudOperatorError) return protectedReply(res,channel,409,{error:'operation_rejected',detail:error.message});
      throw error;
    }
  };
}

export async function createCloudManagementHttpsServer({ tls, onError, ...options }) {
  return createPrivateHttpsServer(tls, await createCloudManagementHandler(options), onError);
}

export function createCloudCustomerDirectoryHandler({ pool, customerDirectoryToken, publicOrigin = cloudPublicOrigin }) {
  if (!/^[a-f0-9]{64}$/.test(customerDirectoryToken ?? '')) throw new Error('Customer directory service token is required.');

  return async (req, res) => {
    if (req.url !== '/internal/cloud/v1/customer-tenants') return writeError(res, 404, 'not_found');
    if (req.method !== 'POST') return writeError(res, 405, 'method_not_allowed');
    let channel;
    try{channel=await protectedRequest(req,pool,customerDirectoryToken,'customer-directory');}catch{return writeError(res,401,'protected_channel_required');}
    if(channel.actor!=='manage')return protectedReply(res,channel,400,{error:'invalid_operator'});
    try {
      const { email } = protectedInput(channel.value,['email']);
      if (typeof email !== 'string' || email !== email.toLowerCase() || !/^[^\s@<>]{1,64}@[^\s@<>]{1,190}$/.test(email) || email.length > 254) {
        return protectedReply(res,channel,400,{error:'invalid_email'});
      }
      const { rows } = await pool.query(`SELECT slug, state, max_active_users AS "maxActiveUsers" FROM cloud.tenants
        WHERE region = 'global' AND control_owner_email = $1 ORDER BY slug`, [email]);
      return protectedReply(res,channel,200,{tenants:rows.map(row=>({...row,canonicalUrl:cloudTenantUrl(row.slug,publicOrigin)}))});
    } catch (error) {
      if (error instanceof HttpBoundaryError) return protectedReply(res,channel,error.status,{error:error.code});
      throw error;
    }
  };
}

export function createCloudCustomerDirectoryHttpsServer({ tls, onError, ...options }) {
  return createPrivateHttpsServer(tls, createCloudCustomerDirectoryHandler(options), onError);
}

function createPrivateHttpsServer(tls, handler, onError) {
  const server = createServer({ ...tls, ...pqTlsOptions(), maxHeaderSize: 8192 }, containRequestErrors(handler, onError));
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.on('upgrade', (_req, socket) => socket.destroy());
  return server;
}

async function serve(env) {
  if (env.VAULTS_INTERNAL_CLOUD_OPERATIONS !== '1' || !env.VAULTS_DATABASE_HOST || !env.VAULTS_DATABASE_NAME ||
      env.VAULTS_DATABASE_NAME === 'vaults_experimental' || !env.VAULTS_DATABASE_USER) throw new Error('Dedicated Cloud management configuration is required.');
  const [cert, key, tokenKey] = await Promise.all([
    readFile(env.VAULTS_TLS_CERT), readFile(env.VAULTS_TLS_KEY), readFile(env.VAULTS_TOKEN_KEY_FILE)
  ]);
  const serviceToken = readSecretFile(env.VAULTS_CLOUD_MANAGEMENT_TOKEN_FILE, 'Management service token', /^[a-f0-9]{64}$/);
  const customerDirectoryToken = env.VAULTS_CLOUD_CUSTOMER_DIRECTORY_TOKEN_FILE ?
    readSecretFile(env.VAULTS_CLOUD_CUSTOMER_DIRECTORY_TOKEN_FILE, 'Customer directory token', /^[a-f0-9]{64}$/) : undefined;
  const generated = await import(pathToFileURL(env.VAULTS_OPAQUE_NODE_MODULE).href);
  if (typeof generated.default === 'function') await generated.default();
  const bridge = generated.ExperimentalOpaqueBridge;
  if (typeof bridge?.server_setup !== 'function') throw new Error('Cloud OPAQUE setup is unavailable.');
  const port = Number(env.VAULTS_CLOUD_MANAGEMENT_PORT ?? 8444);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid management HTTPS port.');
  const directoryPort = Number(env.VAULTS_CLOUD_CUSTOMER_DIRECTORY_PORT ?? 8445);
  if (customerDirectoryToken && (customerDirectoryToken === serviceToken || !Number.isInteger(directoryPort) ||
      directoryPort < 1 || directoryPort > 65535 || directoryPort === port)) {
    throw new Error('The customer directory requires a separate service token and HTTPS port.');
  }
  const pool = new pg.Pool({ ...await cloudDatabaseConfig(env), max: 2, connectionTimeoutMillis: 2000, statement_timeout: 10000 });
  pool.on('error', () => console.error('Cloud management database pool error.'));
  const servers = [];
  let closing;
  const close = () => closing ??= Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
    .then(() => pool.end());
  try {
    const server = await createCloudManagementHttpsServer({ tls: { cert, key }, pool, serviceToken, tokenKey,
      createOpaqueSetup: () => Buffer.from(bridge.server_setup()),
      onError: () => console.error('Cloud management request failed.') });
    servers.push(server);
    if (customerDirectoryToken) {
      servers.push(createCloudCustomerDirectoryHttpsServer({ tls: { cert, key }, pool, customerDirectoryToken,
        onError: () => console.error('Cloud customer directory request failed.') }));
    }
    await Promise.all(servers.map((listener, index) => {
      const ready = once(listener, 'listening');
      listener.listen(index === 0 ? port : directoryPort,
        (index === 0 ? env.VAULTS_CLOUD_MANAGEMENT_BIND : env.VAULTS_CLOUD_CUSTOMER_DIRECTORY_BIND) ?? '127.0.0.1');
      return ready;
    }));
    for (const listener of servers) listener.on('error', () => {
      console.error('Cloud management or directory listener failed.'); process.exitCode = 1; void close();
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void close());
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await serve(process.env);

function protectedInput(value,fields){return parseJsonObject({headers:{'content-type':'application/json'}},Buffer.from(JSON.stringify(value)),fields);}
async function protectedReply(res,channel,status,value){const response=await channel.respond(status,value);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());}
async function protectedRequest(req,pool,secret,service){
 if(!req.socket?.encrypted||req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers['content-type']!==privilegedContentType)throw Error('Protected channel required');
 const source=new TextDecoder('utf-8',{fatal:true}).decode(await readRequestBody(req,32768));
 return receivePrivileged({source,secret,service,path:req.url,reserve:(purpose,id,expiresAt,issuedAt)=>reservePrivilegedRequest(pool,purpose,id,expiresAt,issuedAt)});
}

// The database clock is authoritative for replay retention. Serialize its
// high-water mark so host/VM clock skew or rollback cannot reopen old requests.
async function reservePrivilegedRequest(pool,service,id,expiresAt,issuedAt){
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const clock=await client.query('SELECT observed_ms FROM cloud.portal_channel_clock WHERE service=$1 FOR UPDATE',[service]);
  const at=Number((await client.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now')).rows[0].now);
  if(!clock.rows.length||!Number.isSafeInteger(at)||at<Number(clock.rows[0].observed_ms)||expiresAt<=at||issuedAt>at+5000)throw Error('Protected backend clock or expiry is invalid');
  await client.query('UPDATE cloud.portal_channel_clock SET observed_ms=$2 WHERE service=$1',[service,at]);
  await client.query('DELETE FROM cloud.portal_channel_nonces WHERE service=$1 AND expires_at <= $2',[service,new Date(at)]);
  const result=await client.query('INSERT INTO cloud.portal_channel_nonces (service,request_id,expires_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING request_id',[service,id,new Date(expiresAt)]);
  await client.query('COMMIT');return result.rowCount===1;
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
