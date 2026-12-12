// No secrets or session cookies are printed. Enrollment and recovery are explicit.
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '../cloudflare/config.mjs';
import { accessHeaders } from '../cloudflare/access.mjs';
import { adminSessionHeaders, provisionAdminDevice } from './admin-session.mjs';

try {
 const [action, file, ...extra]=process.argv.slice(2);
 if(!['check','enroll','recover'].includes(action)||!file||extra.length)
  throw Error('Use admin-runner-device.mjs check|enroll|recover DEPLOYMENT_CONFIG');
 const config=await loadConfig(file);
 const tokenPath=join(config.secretsDirectory,'operator-token');
 const info=await lstat(tokenPath);
 if(!info.isFile()||info.isSymbolicLink()||info.size>256)throw Error('Invalid operator token file.');
 const token=(await readFile(tokenPath,'utf8')).trim();
 if(!/^[A-Za-z0-9_-]{43,128}$/.test(token))throw Error('Invalid operator token.');
 const headers=await accessHeaders(config);
 if(action==='check')await adminSessionHeaders(config,token,{headers});
 else await provisionAdminDevice(config,token,action,{headers});
 console.log('Runner Admin ML-DSA sign-in verified.');
} catch(error) {
 console.error(error.message);
 process.exitCode=1;
}
