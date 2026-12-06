// Independent review is an evidence gate, not a synonym for passing unit tests.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
export const reviewScope=['crates/crypto/src/','crates/protocol/src/','crates/browser-fixture/src/','apps/cli/src/','apps/web/src/','apps/web/mvp-client.mjs','apps/server/src/','apps/server/internal-cloud/','apps/public-intake/cloudflare/','apps/public-intake/src/','packages/sync/src/','packages/browser-auth/','Cargo.lock','pnpm-lock.yaml','apps/web/wasm/','scripts/release/authentication-review.mjs','scripts/release/set.mjs','scripts/release/publish-workflow.ps1','scripts/cloudflare/publish-sites.ps1','docs/security/pqc-path-inventory.json'];
reviewScope.push('apps/server/wasm-auth/','.cargo/','.github/workflows/','scripts/build-fixture.mjs','rust-toolchain.toml');
reviewScope.push('crates/transport/src/','apps/installer/src/','apps/desktop/src/','apps/extension/src/','packages/domain/src/','scripts/tls.mjs');
const recordPath='docs/security/authentication-review.json';
const inScope=file=>file==='Cargo.toml'||file.endsWith('/Cargo.toml')||reviewScope.some(prefix=>file===prefix||file.startsWith(prefix));
export function reviewSubject(revision,directory=process.cwd()){
 if(!/^[a-f0-9]{40}$/.test(revision||''))throw Error('Authentication review requires an exact source SHA');
 const git=args=>execFileSync('git',args,{cwd:directory,windowsHide:true,maxBuffer:8*1024*1024});
 const files=git(['ls-tree','-r','--name-only',revision]).toString().trim().split('\n').filter(inScope).sort();
 if(!files.length)throw Error('Authentication review scope is empty');
 const digest=createHash('sha256');for(const file of files){digest.update(file).update('\0').update(git(['show',revision+':'+file])).update('\0');}
 return {sourceRevision:revision,sourceDigest:digest.digest('hex'),files,git};
}
export function assertReviewedCheckout(subject){
 // Publishing stages code from this checkout. A historical approval must not
 // bless later local edits or a newly added helper that was never reviewed.
 const untracked=subject.git(['ls-files','--others','--exclude-standard']).toString().split('\n');
 if(untracked.some(inScope))throw Error('Commit and review new authentication source before publication');
 try{subject.git(['diff','--quiet',subject.sourceRevision,'--',...reviewScope,recordPath,'Cargo.toml',':(glob)**/Cargo.toml']);}
 catch{throw Error('Authentication source in this checkout differs from the reviewed release source');}
}
export function assessAuthenticationReview(record,subject,report){
 if(record?.schemaVersion!==1||record.status!=='approved'||record.reviewType!=='independent-cryptographic-and-application'||record.sourceDigest!==subject.sourceDigest||typeof record.reviewer!=='string'||!record.reviewer.trim()||typeof record.organization!=='string'||!record.organization.trim()||!Array.isArray(record.unresolvedFindings)||record.unresolvedFindings.length||!/^docs\/security\/reviews\/[a-z0-9-]+\.md$/.test(record.reportPath||'')||!/^[a-f0-9]{64}$/.test(record.reportSha256||'')||!report?.length||report.length>1024*1024||createHash('sha256').update(report).digest('hex')!==record.reportSha256)throw Error('Independent authentication security review is pending, stale or incomplete. Local tests and CodeQL do not satisfy this gate.');
 return {sourceRevision:subject.sourceRevision,sourceDigest:subject.sourceDigest,status:'approved',reviewer:record.reviewer,organization:record.organization,reportPath:record.reportPath,reportSha256:record.reportSha256};
}
export function verifyAuthenticationReview(revision,directory=process.cwd()){
 const subject=reviewSubject(revision,directory);assertReviewedCheckout(subject);let record;
 try{record=JSON.parse(subject.git(['show',revision+':'+recordPath]));}catch{throw Error('Independent authentication review record is missing');}
 let report;if(record.reportPath&&/^docs\/security\/reviews\/[a-z0-9-]+\.md$/.test(record.reportPath))try{report=subject.git(['show',revision+':'+record.reportPath]);}catch{}
 return assessAuthenticationReview(record,subject,report);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const[action,revision,receipt]=process.argv.slice(2);let result;
  if(action==='subject') {const{git,...value}=reviewSubject(revision);result=value;}
  else if(action==='verify')result=verifyAuthenticationReview(revision);
  else throw Error('Use authentication-review.mjs subject SHA | verify SHA [RECEIPT]');
  if(receipt){await mkdir(dirname(resolve(receipt)),{recursive:true});await writeFile(receipt,JSON.stringify(result,null,2)+'\n');}
  console.log(JSON.stringify(result,null,2));
 }catch(error){console.error(error.message);process.exitCode=1;}
}
