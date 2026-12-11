import {createRequire} from 'node:module';
import {dirname} from 'node:path';
// Offline, read-only source, bounded local validation of PQ authentication.
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFile,readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('../',import.meta.url)),engine=process.env.VAULTS_CONTAINER_ENGINE||'podman';
if(!['podman','docker'].includes(engine))throw Error('Unsupported container engine');
const extended=process.argv.includes('--extended');
const files=['apps/server/test/privileged-channel.test.mjs','apps/public-intake/test/site-pqc.test.mjs','apps/public-intake/test/cloud-admin.test.mjs','apps/public-intake/test/operator-session.test.mjs','apps/web/test/pqc-trust.test.mjs','apps/web/test/peer-trust.test.mjs','apps/web/test/signed-sync.test.mjs','apps/server/test/pqc-sync.test.mjs','scripts/sites/pqc-assets.test.mjs'];
files.push('scripts/release/authentication-review.test.mjs','scripts/release/security-inventory.test.mjs','scripts/ops/admin-session.test.mjs');
if(extended){
 for(const directory of ['apps/web/test','customer-website','public-website'])for(const file of await readdir(resolve(root,directory)))if(file.endsWith('.test.mjs')&&!files.includes(directory+'/'+file))files.push(directory+'/'+file);

}
const sourceFiles=['apps/public-intake/test/admin-pqc.test.mjs','apps/public-intake/cloudflare/admin-auth.mjs','apps/server/src/shared-aead.mjs','apps/server/src/privileged-channel.mjs','apps/public-intake/cloudflare/crypto.mjs','apps/public-intake/cloudflare/migrations/0009_site_pqc.sql','apps/public-intake/test/fixtures/local-d1.mjs','scripts/sites/assets.mjs','scripts/sites/pqc-assets.test.mjs','public-website/security-technical.html','public-website/privacy.html','customer-website/portal-client.mjs','admin-website/admin-shell.mjs','admin-website/cloud-tenants.mjs','apps/web/pwa-build.mjs','apps/web/vite.config.ts','scripts/cloudflare/config.mjs','scripts/cloudflare/sites.mjs','crates/crypto/src/ecf1.rs','crates/crypto/src/pqc.rs','crates/browser-fixture/src/lib.rs','crates/protocol/src/lib.rs','apps/cli/src/client.rs','apps/cli/src/sync_transport.rs','apps/web/wasm/vaults_browser_fixture_bg.wasm','apps/public-intake/cloudflare/site-pqc.mjs','apps/public-intake/cloudflare/customer-portal.mjs','apps/public-intake/cloudflare/cloud-admin.mjs','apps/public-intake/src/operator-session.mjs','packages/browser-auth/site-pqc-client.mjs','apps/web/src/pqc-trust.mjs','apps/web/src/signed-sync.mjs',...files];
async function digest(){const hash=createHash('sha256');for(const file of sourceFiles)hash.update(file).update('\0').update(await readFile(resolve(root,file)));return hash.digest('hex');}
sourceFiles.push('crates/transport/Cargo.toml','crates/transport/src/lib.rs','apps/installer/Cargo.toml','apps/installer/src/transport.rs','apps/installer/src/browser_trust.rs','apps/installer/src/prerequisites.rs');
sourceFiles.push('apps/server/internal-cloud/management.mjs','apps/server/internal-cloud/overlay.sql','scripts/ops/admin-session.mjs','scripts/sites/portal-qualification.mjs');
sourceFiles.push('apps/web/src/peer-trust.mjs','apps/cli/src/client/peer_trust.rs','apps/cli/src/devices.rs','apps/cli/src/agent.rs');
sourceFiles.push('scripts/release/authentication-review.mjs','scripts/security-inventory.mjs','docs/security/pqc-path-inventory.json','docs/security/authentication-review.json');
sourceFiles.push('apps/cli/src/lib.rs','apps/cli/Cargo.toml','apps/server/src/auth-pg.mjs','apps/server/src/auth-policy.mjs','apps/server/src/transport.mjs','apps/server/src/license-write-guard.mjs','apps/server/internal-cloud/tenant-handlers.mjs','apps/server/internal-cloud/serve.mjs','apps/server/internal-cloud/worker.mjs','apps/web/mvp-client.mjs','crates/crypto/src/passkey.rs','apps/cli/src/passkeys.rs','apps/extension/src/passkeys.mjs','packages/domain/src/passkey-metadata.mjs','apps/public-intake/cloudflare/customer-passkeys.mjs','apps/server/src/main.mjs','apps/server/Dockerfile');
const before=await digest();
const mounts=['apps/cli','apps/installer','apps/public-intake','apps/server','apps/web','packages','scripts','docs','tests','public-website','admin-website','customer-website','apps/extension','apps/desktop','crates','deploy','.github','package.json','Cargo.toml','Cargo.lock','dev.ps1','.gitignore'].flatMap(path=>['--volume',`${resolve(root,path)}:/app/${path}:ro`]);
if(extended)mounts.push('--volume',`${dirname(createRequire(import.meta.url).resolve('typescript/package.json'))}:/app/node_modules/typescript:ro`);
const args=['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=all','--security-opt=no-new-privileges','--pids-limit=128','--cpus=2','--memory=2g','--ulimit=nofile=1024:1024','--ulimit=fsize=134217728:134217728','--tmpfs=/scratch:rw,size=256m,mode=1777',...mounts,'--workdir=/app','--entrypoint=/usr/bin/timeout','localhost/127vaults-server:test','300','env','-i','PATH=/usr/local/bin:/usr/bin:/bin','HOME=/scratch','TMPDIR=/scratch','LANG=C.UTF-8','node','--test',...(extended?['--test-skip-pattern=Wrangler|project-local deployment']:[]),...files];
const output=await new Promise((resolve,reject)=>{const child=spawn(engine,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output=(output+chunk).slice(-512000)});const timeout=setTimeout(()=>{child.kill();reject(Error('PQ authentication verification timed out'))},330000);child.on('error',error=>{clearTimeout(timeout);reject(error)});child.on('close',code=>{clearTimeout(timeout);code===0?resolve(output):reject(Error(output||`Verification failed: ${code}`))});});
process.stdout.write(output);
if(before!==await digest())throw Error('Source changed during verification');
const number=label=>Number(new RegExp(`ℹ ${label} (\\d+)`).exec(output)?.[1]);
const receipt={checkedAt:new Date().toISOString(),sourceDigest:before,tests:number('tests'),passed:number('pass'),failed:number('fail'),skipped:number('skipped'),isolation:{externalNetwork:false,sourceReadOnly:true,emptyEnvironment:true,cpu:2,memory:'2g',processes:128,scratch:'256m',wallSeconds:300},scope:['Manage and Admin PQ device ceremonies','one-use recovery and session binding','Cloud Admin independent operator/PQ requirements','peer certificate verification','hybrid Node/Rust WASM signatures']};
if(!receipt.tests||receipt.failed)throw Error('Invalid verification summary');
await writeFile(resolve(root,extended?'docs/security/pqc-authentication-regressions.json':'docs/security/pqc-authentication-verification.json'),JSON.stringify(receipt,null,2)+'\n');
