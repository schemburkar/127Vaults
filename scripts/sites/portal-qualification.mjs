// Fresh, disposable qualification of owned Admin/Manage paths. All external
// services are intercepted; this never reads production configuration or sends mail.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {resolve,join,sep,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,randomBytes,generateKeyPairSync,sign,createHash,X509Certificate} from 'node:crypto';
import {createServer} from 'node:net';
import {request as httpsRequest,createServer as createHttpsServer} from 'node:https';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createLocalSites} from './local.mjs';
import {readLocalMail} from './mail.mjs';
import {initializeCloudDatabase,ensureCloudRuntimeLogin} from '../../apps/server/internal-cloud/operator.mjs';
import {createCloudManagementHttpsServer,createCloudCustomerDirectoryHttpsServer} from '../../apps/server/internal-cloud/management.mjs';
import {privilegedFetch,privilegedContentType} from '../../apps/server/src/privileged-channel.mjs';
const require=createRequire(import.meta.url),pg=createRequire(new URL('../../apps/server/package.json',import.meta.url))('pg');
const playwright=require(process.env.VAULTS_PLAYWRIGHT_MODULE||'playwright');
const run=promisify(execFile),directory=await mkdtemp(join(tmpdir(),'127v-portal-qualification-'));
const dbName='portal-pqc-'+randomBytes(8).toString('hex'),password=randomBytes(32).toString('hex');
const diagnostics=[],checks=[],groups=new Set(),backendGroups=new Set(),errors=[];
let started=false,admin,pool,local,browser;const servers=[];
const file=name=>join(directory,name);
const ssl=args=>run(process.env.OPENSSL_BIN||'openssl',args,{cwd:directory,windowsHide:true});
async function freePort(){const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(done=>server.close(done));return port;}
async function savedCode(page){const dialog=page.locator('dialog').filter({has:page.getByRole('heading',{name:'Save your recovery code'})});try{await dialog.waitFor({timeout:15000});}catch{throw Error('Recovery dialog missing: '+JSON.stringify({errors,status:await page.locator('#admin-login-status').textContent().catch(()=>null)}));}const code=await dialog.locator('textarea').inputValue();assert.match(code,/^127V-R1-[A-Za-z0-9_-]{43}$/);await dialog.getByRole('button',{name:'Continue without saving'}).click();return code;}
async function recover(page,code){const approve=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:'Approve this Admin browser'})});if(await approve.count())await approve.getByRole('button',{name:'Use recovery code instead'}).click();const dialog=page.locator('dialog').filter({has:page.getByRole('heading',{name:'Recover device access'})});await dialog.waitFor();await dialog.locator('input').fill(code);await dialog.getByRole('button',{name:'Recover access',exact:true}).click();return savedCode(page);}
try{
 await run('podman',['run','--detach','--pull=never','--name',dbName,'--tmpfs','/var/lib/postgresql/data','-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD','-e','POSTGRES_USER=cloud_operator','-e','POSTGRES_DB=vaults_cloud_test','postgres:17-bookworm'],{env:{...process.env,POSTGRES_PASSWORD:password},windowsHide:true});started=true;
 for(let i=0;;i++){try{await run('podman',['exec',dbName,'pg_isready','-U','cloud_operator']);break;}catch{if(i===40)throw Error('Disposable PostgreSQL did not start');await delay(500);}}
 const port=Number((await run('podman',['port',dbName,'5432/tcp'])).stdout.trim().match(/:(\d+)$/)[1]);
 admin=new pg.Client({host:'127.0.0.1',port,user:'cloud_operator',password,database:'vaults_cloud_test'});await admin.connect();
 await initializeCloudDatabase(admin,'global');
 const manager={user:'vaults_cloud_manager_portal_qualification',password:randomBytes(32).toString('hex')};await ensureCloudRuntimeLogin(admin,manager,{management:true});
 pool=new pg.Pool({host:'127.0.0.1',port,...manager,database:'vaults_cloud_test',max:2});
 await ssl(['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-384','-nodes','-subj','/CN=Disposable portal CA','-days','1','-addext','basicConstraints=critical,CA:TRUE','-keyout','ca.key','-out','ca.pem']);
 await ssl(['req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-384','-nodes','-subj','/CN=localhost','-keyout','leaf.key','-out','leaf.csr']);
 await writeFile(file('extensions'),'subjectAltName=DNS:localhost,DNS:admin.localhost,DNS:manage.localhost,DNS:management.localhost,DNS:directory.localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n');
 await ssl(['x509','-req','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-days','1','-extfile','extensions','-out','leaf.pem']);
 const tls={cert:await readFile(file('leaf.pem')),key:await readFile(file('leaf.key'))},ca=await readFile(file('ca.pem'));
 const managementSecret=randomBytes(32).toString('hex'),directorySecret=randomBytes(32).toString('hex');
 const bridge=require('../../apps/server/wasm-auth/vaults_browser_fixture.cjs').ExperimentalOpaqueBridge;
 const backendTokenKey=randomBytes(32);
 const management=await createCloudManagementHttpsServer({tls,pool,serviceToken:managementSecret,tokenKey:backendTokenKey,createOpaqueSetup:()=>Buffer.from(bridge.server_setup())});
 const directoryServer=createCloudCustomerDirectoryHttpsServer({tls,pool,customerDirectoryToken:directorySecret});
 for(const server of [management,directoryServer]){server.listen(0,'127.0.0.1');await once(server,'listening');servers.push(server);}
 const backends=new Map([['management.localhost',management],['directory.localhost',directoryServer]]),seenRequests=[];
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const accessIssuer='https://qualification.cloudflareaccess.com',audience=randomBytes(32).toString('hex');
 const encoded=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const header=encoded({alg:'RS256',kid:'disposable'}),claims=encoded({iss:accessIssuer,aud:[audience],sub:'qualification-operator',email:'operator@example.invalid',type:'app',custom:{amr:['mfa']},exp:Math.floor(Date.now()/1000)+1800});
 const accessJwt=header+'.'+claims+'.'+sign('sha256',Buffer.from(header+'.'+claims),privateKey).toString('base64url');
 async function outbound(request){
  if(new URL(request.url).origin==='https://test.dodopayments.com'){
   const path=new URL(request.url).pathname;
   if(path==='/discounts'&&request.method==='POST'){const coupon=await request.json();assert.equal(coupon.metadata.source,'127vaults-operator');return Response.json({code:coupon.code,discount_id:'dis_qualification'});}
   if(path==='/discounts/dis_qualification'&&request.method==='DELETE')return Response.json({});
   if(path==='/discounts'&&request.method==='GET')return Response.json({items:[]});
   throw Error('Unexpected billing-provider fixture request');
  }
  if(request.url===accessIssuer+'/cdn-cgi/access/certs')return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'disposable'}]});
  const target=new URL(request.url),server=backends.get(target.hostname);if(!server)throw Error('External network disabled');
  const body=Buffer.from(await request.arrayBuffer());
  assert.equal(request.headers.has('authorization'),false);assert.equal(request.headers.get('content-type'),privilegedContentType);
  seenRequests.push({at:Date.now(),host:target.hostname,path:target.pathname,body:body.toString(),headers:Object.fromEntries(request.headers)});
  return new Promise((done,reject)=>{const req=httpsRequest({hostname:'127.0.0.1',port:server.address().port,servername:target.hostname,ca,minVersion:'TLSv1.3',ecdhCurve:'X25519MLKEM768',method:'POST',path:target.pathname,headers:Object.fromEntries(request.headers),agent:false},async response=>{try{assert.equal(response.socket.authorized,true);backendGroups.add(response.socket.getEphemeralKeyInfo().name);const chunks=[];for await(const chunk of response)chunks.push(chunk);done(new Response(Buffer.concat(chunks),{status:response.statusCode,headers:response.headers}));}catch(error){reject(error);}});req.on('error',reject);req.end(body);});
 }
 const origins={public:'https://localhost:'+await freePort(),admin:'https://admin.localhost:'+await freePort(),customer:'https://manage.localhost:'+await freePort()};
 local=await createLocalSites({directory:file('sites'),origins,tls,onProxyError:error=>diagnostics.push({name:error.name,code:error.code,message:error.message,cause:error.cause?.code}),outboundService:outbound,portalBindings:{admin:{SITE_REQUIRE_TRUSTED_DEVICE:'1',DODO_ENABLED:'1',DODO_MODE:'test_mode',DODO_API_KEY:'dodo_test_'+randomBytes(32).toString('hex'),DODO_WEBHOOK_SECRET:'whsec_'+randomBytes(32).toString('base64'),DODO_BUSINESS_ID:'bus_qualification',DODO_PLANS:JSON.stringify({'commercial-annual':{productId:'pdt_qualification',plan:'commercial',maxUsers:2}}),CLOUD_ADMIN_ACCESS_ISSUER:accessIssuer,CLOUD_ADMIN_ACCESS_AUDIENCE:audience,CLOUD_ADMIN_OPERATORS:'operator@example.invalid',CLOUD_MANAGEMENT_ORIGIN:'https://management.localhost',CLOUD_MANAGEMENT_TOKEN:managementSecret,CLOUD_MANAGEMENT_ACCESS_ID:'disposable',CLOUD_MANAGEMENT_ACCESS_SECRET:randomBytes(32).toString('hex')},customer:{SITE_REQUIRE_TRUSTED_DEVICE:'1',CLOUD_CUSTOMER_DIRECTORY_ORIGIN:'https://directory.localhost',CLOUD_CUSTOMER_DIRECTORY_TOKEN:directorySecret}},proxyHeaders:{admin:{'cf-access-jwt-assertion':accessJwt}}});await local.listen();
 const email='qualification_'+randomBytes(6).toString('hex')+'@example.invalid';
 assert.equal((await local.request('public','/api/waitlist',{method:'POST',headers:{Origin:origins.public,'Content-Type':'application/json'},body:JSON.stringify({email,plan:'commercial',requestedSeats:2,organization:'Synthetic',contactName:'Synthetic operator',website:'',consent:true})})).status,202);
 const pin=createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({format:'der',type:'spki'})).digest('base64');
 browser=await playwright.chromium.launch({channel:'msedge',headless:true,args:['--no-proxy-server','--ignore-certificate-errors-spki-list='+pin]});
 async function context(){const ctx=await browser.newContext();await ctx.route('**/*',route=>['localhost','admin.localhost','manage.localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));const cdp=await ctx.newCDPSession(page);await cdp.send('Network.enable');cdp.on('Network.responseReceived',e=>{const group=e.response.securityDetails?.keyExchangeGroup;if(group)groups.add(group);});return{ctx,page};}
 async function adminLogin(page){await page.goto(origins.admin+'/access-admin');await page.locator('#admin-key').fill(local.operatorToken);await page.locator('form.admin-login button[type=submit]').click();}
 async function manageLogin(page){await page.goto(origins.customer+'/portal');await page.locator('#email').fill(email);await page.locator('#email-start button[type=submit]').click();await page.locator('#email-complete').waitFor({state:'visible'});const mail=(await readLocalMail(file('sites'))).filter(m=>m.to===email).at(-1);const code=/code is (\d{6})/.exec(mail?.text||'')?.[1];assert.ok(code);await page.locator('#code').fill(code);await page.locator('#email-complete button[type=submit]').click();}
 const first=await context();await adminLogin(first.page);let adminRecovery=await savedCode(first.page);await first.page.locator('.admin-content').waitFor({state:'visible'});
 assert.equal(await first.page.evaluate(async()=>{const r=await fetch('/api/access-admin/requests');return r.status;}),200);checks.push('Admin first enrollment and authenticated access-request read');
 const approved=await first.page.evaluate(async(email)=>{const rows=await(await fetch('/api/access-admin/requests')).json();const id=rows.requests.find(row=>row.email===email).id;const response=await fetch('/api/access-admin/requests/'+id+'/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({maxUsers:2})});return {status:response.status,id};},email);assert.equal(approved.status,200);
 for(const path of ['/api/access-admin/releases','/api/access-admin/billing/plans','/api/access-admin/billing/coupons'])assert.equal(await first.page.evaluate(async path=>(await fetch(path)).status,path),200,path);
 checks.push('Admin approves a licence entitlement, reads release metadata and exercises billing-plan/coupon gates with a local provider mock');
 const coupon=await first.page.evaluate(async()=>{const r=await fetch('/api/access-admin/billing/coupons',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:'commercial-annual',basisPoints:1000,cycles:1,usageLimit:1,expiresAt:new Date(Date.now()+86400000).toISOString()})});return{status:r.status,value:await r.json()};});assert.equal(coupon.status,200);assert.equal(coupon.value.discountId,'dis_qualification');
 assert.equal(await first.page.evaluate(async id=>(await fetch('/api/access-admin/billing/coupons/'+id+'/revoke',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,coupon.value.discountId),200);checks.push('Admin creates and revokes a billing coupon through the PQ gate with a local provider fixture');
 await first.page.goto(origins.admin+'/cloud-tenants');let cloudRecovery=await savedCode(first.page);await first.page.locator('#cloud-directory').waitFor({state:'visible'});
 await first.page.getByRole('button',{name:'Replace recovery code',exact:true}).click();adminRecovery=await savedCode(first.page);
 const second=await context();await adminLogin(second.page);adminRecovery=await recover(second.page,adminRecovery);await second.page.locator('.admin-content').waitFor({state:'visible'});
 assert.equal(await first.page.evaluate(async()=>{return(await fetch('/api/access-admin/requests')).status;}),403);assert.equal(await first.page.evaluate(async()=>{return(await fetch('/cloud-tenants/api/list',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status;}),403);checks.push('Admin recovery revokes the previous session across both workspace and Cloud commands');
 // A normal Cloud UI action completes its independently named Access/PQ gate.
 await second.page.goto(origins.admin+'/cloud-tenants').catch(error=>{throw Error(error.message+' proxy diagnostics: '+JSON.stringify(diagnostics));});cloudRecovery=await recover(second.page,cloudRecovery);await second.page.locator('#cloud-directory').waitFor({state:'visible'});
 const provisioned=await second.page.evaluate(async(email)=>{const r=await fetch('/cloud-tenants/api/provision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:'portal-qualified',maxActiveUsers:2,ownerIdentityId:crypto.randomUUID(),ownerEmail:email})});return{status:r.status,value:await r.json()};},email);assert.equal(provisioned.status,200,JSON.stringify(provisioned));
 const listed=await second.page.evaluate(async()=>{const r=await fetch('/cloud-tenants/api/list',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});return{status:r.status,value:await r.json()};});assert.equal(listed.status,200);checks.push('Cloud Admin Access/MFA verification, named PQ enrollment/recovery, encrypted provision and list against real PostgreSQL');
 for(const[command,value,expected]of [['issue-setup',{slug:'portal-qualified'},200],['set-seats',{slug:'portal-qualified',maxActiveUsers:3},200],['activate',{slug:'portal-qualified'},409],['suspend',{slug:'portal-qualified'},409],['resume',{slug:'portal-qualified'},409]]){
  const result=await second.page.evaluate(async({command,value})=>{const r=await fetch('/cloud-tenants/api/'+command,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});return{status:r.status,value:await r.json()};},{command,value});assert.equal(result.status,expected,command);
  if(command==='issue-setup')assert.match(result.value.setupUrl,/#ownerSetup=127V-B1-[A-Za-z0-9_-]{43}$/);
 }
 checks.push('Encrypted Cloud bootstrap-token delivery and seat change succeed; activation, suspension and resumption reject an unenrolled tenant');
 const manage=await context();await manageLogin(manage.page);let manageRecovery=await savedCode(manage.page);await manage.page.locator('#portal-account').waitFor({state:'visible'});
 const me=await manage.page.evaluate(async()=>{const r=await fetch('/api/customer/me');return{status:r.status,value:await r.json()};});assert.equal(me.status,200);assert.ok(JSON.stringify(me.value).includes('portal-qualified'));checks.push('Manage enrollment and encrypted backend directory read of the provisioned tenant');
 const activated=await manage.page.evaluate(async id=>{const base='/api/trials/'+id;const installationId=crypto.randomUUID();const response=await fetch(base+'/activate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({installationId})});const license=await fetch(base+'/license');const keys=await fetch(base+'/public-keys');return{status:response.status,licenseStatus:license.status,keysStatus:keys.status,installationId,license:await license.text(),keys:await keys.json()};},approved.id);
 assert.equal(activated.status,200);assert.equal(activated.licenseStatus,200);assert.equal(activated.keysStatus,200);const{verifyLicenseFile}=await import('../../apps/server/src/license-status.mjs');assert.equal(verifyLicenseFile(activated.license,activated.keys,activated.installationId).maxActiveUsers,2);
 checks.push('Manage activates its approved installation and reads a verified ML-DSA licence through its PQ-protected account session');
 const replacement=await context();await manageLogin(replacement.page);manageRecovery=await recover(replacement.page,manageRecovery);await replacement.page.locator('#portal-account').waitFor({state:'visible'});assert.equal(await manage.page.evaluate(async()=>{return(await fetch('/api/customer/me')).status;}),401);checks.push('Manage recovery replaces the identity and revokes the previous session');
 // Self-revocation is a normal UI action, followed by recovery using the saved code.
 second.page.once('dialog',dialog=>dialog.accept());await second.page.getByRole('button',{name:'Revoke this browser',exact:true}).click();
 adminRecovery=await recover(second.page,adminRecovery);await second.page.locator('.admin-content').waitFor({state:'visible'});
 checks.push('Admin explicit self-revocation and recovery restore access without a primary-only bypass');
 await second.page.locator('#cloud-directory').waitFor({state:'visible'});second.page.once('dialog',dialog=>dialog.accept());await second.page.getByRole('button',{name:'Revoke Cloud browser',exact:true}).click();cloudRecovery=await recover(second.page,cloudRecovery);await second.page.locator('#cloud-directory').waitFor({state:'visible'});
 checks.push('Named Cloud Admin explicit revocation and recovery preserve the workspace gate and replace the named device');

 await replacement.page.getByRole('button',{name:'Sign-in & security',exact:true}).click();
 replacement.page.once('dialog',dialog=>dialog.accept());await replacement.page.locator('#pqc-device-revoke').click();
 manageRecovery=await recover(replacement.page,manageRecovery);await replacement.page.locator('#portal-account').waitFor({state:'visible'});
 checks.push('Manage explicit self-revocation and recovery create a new signing identity');
 // Replay is rejected by the durable PostgreSQL reservation even after creating a fresh handler.
 const recorded=seenRequests.filter(r=>r.host==='management.localhost').at(-1);assert.ok(recorded);assert.ok(Date.now()-recorded.at<30000);
 const restarted=await createCloudManagementHttpsServer({tls,pool,serviceToken:managementSecret,tokenKey:backendTokenKey,createOpaqueSetup:()=>Buffer.from(bridge.server_setup())});restarted.listen(0,'127.0.0.1');await once(restarted,'listening');servers.push(restarted);backends.set('management.localhost',restarted);const replay=await outbound(new Request('https://'+recorded.host+recorded.path,{method:'POST',headers:recorded.headers,body:recorded.body}));assert.equal(replay.status,401);
 await assert.rejects(privilegedFetch({origin:'https://management.localhost',path:'/internal/cloud/v1/list',secret:randomBytes(32).toString('hex'),service:'management',actor:'operator',value:{},fetchImpl:(url,options)=>outbound(new Request(url,options))}));checks.push('Backend persistent replay and wrong-service-secret rejection without plaintext fallback');
 // Deliberate clock-rollback fixture in this disposable database only. The
 // restricted production role cannot lower the high-water mark through HTTP.
 const clock=await admin.query("SELECT observed_ms FROM cloud.portal_channel_clock WHERE service='management'");
 await admin.query("UPDATE cloud.portal_channel_clock SET observed_ms=$1 WHERE service='management'",[Date.now()+60000]);
 try{await assert.rejects(privilegedFetch({origin:'https://management.localhost',path:'/internal/cloud/v1/list',secret:managementSecret,service:'management',actor:'operator',value:{},fetchImpl:(url,options)=>outbound(new Request(url,options))}));}
 finally{await admin.query("UPDATE cloud.portal_channel_clock SET observed_ms=$1 WHERE service='management'",[clock.rows[0].observed_ms]);}
 const clockRestored=await privilegedFetch({origin:'https://management.localhost',path:'/internal/cloud/v1/list',secret:managementSecret,service:'management',actor:'operator',value:{},fetchImpl:(url,options)=>outbound(new Request(url,options))});assert.equal(clockRestored.status,200);
 checks.push('Durable backend clock rollback fails closed; a fresh request succeeds after the disposable clock fixture is restored');
 for(const[host,server]of backends){await assert.rejects(new Promise((done,reject)=>{const req=httpsRequest({hostname:'127.0.0.1',port:server.address().port,servername:host,ca,ecdhCurve:'X25519',minVersion:'TLSv1.3',method:'POST',path:'/internal/cloud/v1/list',agent:false},response=>{response.resume();done(response.statusCode);});req.on('error',reject);req.end('{}');}));}
 checks.push('Both owned backend servers reject classical-only TLS offers with valid certificate trust');
 const classical=createHttpsServer({...tls,minVersion:'TLSv1.3',ecdhCurve:'X25519'},(req,res)=>{res.end('must not reach application');});let classicalOperations=0;classical.on('request',()=>classicalOperations++);classical.listen(0,'127.0.0.1');await once(classical,'listening');servers.push(classical);backends.set('management.localhost',classical);
 await assert.rejects(privilegedFetch({origin:'https://management.localhost',path:'/internal/cloud/v1/list',secret:managementSecret,service:'management',actor:'operator',value:{},fetchImpl:(url,options)=>outbound(new Request(url,options))}));assert.equal(classicalOperations,0);backends.set('management.localhost',restarted);
 checks.push('Classical-only otherwise-trusted backend rejected before an application operation');
 assert.deepEqual([...groups],['X25519MLKEM768']);assert.deepEqual([...backendGroups],['X25519MLKEM768']);assert.deepEqual(errors,[]);
 checks.push('Actual authenticated browser and backend connections negotiate X25519MLKEM768');
 const sha=(await run('git',['rev-parse','HEAD'])).stdout.trim();await mkdir('.tools/portal-qualification',{recursive:true});
 await writeFile('.tools/portal-qualification/receipt.json',JSON.stringify({sourceRevision:sha,sourceDirty:Boolean((await run('git',['status','--porcelain'])).stdout.trim()),setup:{host:process.env.COMPUTERNAME,os:process.platform,node:process.version,browser:'Edge '+browser.version(),runtime:'local workerd and Node HTTPS, fresh PostgreSQL 17',trust:'ephemeral P-384 CA; exact test-leaf SPKI pin in clean browser; Node clients verify the CA and hostname',access:'synthetic signed Access/MFA assertion verified by production RSA/JWK verifier; no live provider'},browserGroups:[...groups],backendGroups:[...backendGroups],checks,realEmails:0,productionData:false,externalRequests:false,certificateSignaturesPostQuantum:false,externalProviders:'Access assertions and billing are local fixtures; no claim of a live provider session or third-party PQ TLS'},null,2)+'\n');
 console.log('Portal qualification passed: '+checks.join('; '));
}finally{
 await browser?.close();await local?.close();for(const server of servers){server.closeAllConnections();await new Promise(done=>server.close(done));}await pool?.end();await admin?.end();if(started)await run('podman',['rm','--force','--volumes',dbName]);
 const target=resolve(directory);if(!target.startsWith(resolve(tmpdir())+sep)||!basename(target).startsWith('127v-portal-qualification-'))throw Error('Unsafe qualification cleanup');await rm(target,{recursive:true,force:true});
}
