// Approve an operator-reviewed public browser request using the existing runner PQ identity.
import {readFile,lstat,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {loadConfig,protectedDirectory} from '../cloudflare/config.mjs';
import {adminSessionHeaders} from './admin-session.mjs';
const args=process.argv.slice(2),value=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
if(!args.includes('--request')||args.some(v=>v.startsWith('--')&&!['--request','--config','--output','--confirm'].includes(v)))throw Error('Use --request PUBLIC-REQUEST.json [--confirm --output PRIVATE-APPROVAL.json] [--config CONFIG.json]');
const path=resolve(value('--request')),info=await lstat(path);
if(!info.isFile()||info.isSymbolicLink()||info.size>4096)throw Error('Browser request must be a regular JSON file, at most 4096 bytes');
const source=await readFile(path);if(source.length>4096)throw Error('Browser request too large');
const request=JSON.parse(source.toString('utf8'));
if(Object.keys(request).sort().join(',')!=='keyId,publicKey'||!/^[-A-Za-z0-9_]{43}$/.test(request.keyId)||!/^[-A-Za-z0-9_]{2603}$/.test(request.publicKey))throw Error('Invalid public browser request');
console.log('Review browser key ID: '+request.keyId+'; public-key SHA-256: '+createHash('sha256').update(Buffer.from(request.publicKey,'base64url')).digest('hex'));
if(args.includes('--confirm')){
 if(!args.includes('--output'))throw Error('Confirmed approval requires --output');
 const output=resolve(value('--output'));
 const config=await loadConfig(value('--config')||'.cloudflare-deploy/config.json');
 if(dirname(output)!==resolve(config.secretsDirectory))throw Error('Approval output must be a file in the configured protected secretsDirectory');
 await protectedDirectory(config.secretsDirectory);
 const token=(await readFile(join(config.secretsDirectory,'operator-token'),'utf8')).trim();
 const result=await adminSessionHeaders(config,token,{approveDevice:request});
 await writeFile(output,JSON.stringify(result)+'\n',{flag:'wx',mode:0o600});
 console.log('One-use, five-minute approval saved. Paste its approvalToken only into the requesting Admin browser. Existing devices remain enrolled.');
}else console.log('Preview only. Compare this public request with the requesting browser before --confirm.');
