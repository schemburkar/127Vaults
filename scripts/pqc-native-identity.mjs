// Fresh synthetic loopback certificates; never changes OS trust or existing keys.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:https';
import {createHash,randomBytes} from 'node:crypto';
const root=resolve(import.meta.dirname,'..'),run=promisify(execFile);
const directory=await mkdtemp(join(tmpdir(),'127v-pq-identity-'));
const openssl=process.env.OPENSSL_BIN || 'openssl';
const checks=[];
try {
  for(const [label,caAlgorithm,leafAlgorithm,accepted,groups='X25519MLKEM768'] of [
    ['PQ chain and handshake','ML-DSA-65','ML-DSA-65',true],
    ['classical CA with PQ leaf','ec','ML-DSA-65',false],
    ['PQ CA with classical leaf','ML-DSA-65','ec',false],
    ['classical CA and leaf','ec','ec',false],
    ['conventional key exchange cannot downgrade native clients','ec','ec',false,'X25519'],
  ]) {
    const path=name=>join(directory,name);
    const ssl=args=>run(openssl,args,{cwd:directory,windowsHide:true,timeout:15000});
    const key=algorithm=>['-newkey',algorithm,...(algorithm==='ec'?['-pkeyopt','ec_paramgen_curve:P-384']:[]),'-nodes'];
    await ssl(['req','-x509',...key(caAlgorithm),'-subj','/CN=Synthetic CA','-days','1','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout','ca.key','-out','ca.pem']);
    await ssl(['req','-new',...key(leafAlgorithm),'-subj','/CN=Synthetic loopback','-keyout','leaf.key','-out','leaf.csr']);
    await writeFile(path('extensions'),'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n');
    await ssl(['x509','-req','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',`0x${randomBytes(16).toString('hex')}`,'-days','1','-extfile','extensions','-out','leaf.pem']);
    const server=createServer({key:await readFile(path('leaf.key')),cert:await readFile(path('leaf.pem')),
      minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ecdhCurve:groups,
      ciphers:'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256'},(_request,response)=>response.end('synthetic'));
    await new Promise((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',done)});
    try {
      for(const [policy,expected] of [['strict',accepted],['installation',groups==='X25519MLKEM768']]){
      const result=await run('cargo',['test','--locked','--offline','-p','vaults-transport','--test','pq-identity-probe','--','--ignored'],{
        cwd:root,windowsHide:true,timeout:240000,env:{...process.env,PQC_FIXTURE_CA:path('ca.pem'),
          PQC_FIXTURE_POLICY:policy,PQC_FIXTURE_URL:`https://127.0.0.1:${server.address().port}/`,PQC_FIXTURE_ACCEPT:expected?'1':'0'}});
      assert.match(result.stdout,/1 passed/);
      checks.push({label,policy,accepted:expected,passed:true});
      }
    } finally {await new Promise(done=>server.close(done));}
  }
  const sources=['crates/transport/src/lib.rs','crates/transport/tests/pq-identity-probe.rs','scripts/pqc-native-identity.mjs'];
  const sourceSha256=Object.fromEntries(await Promise.all(sources.map(async file=>[file,createHash('sha256').update(await readFile(join(root,file))).digest('hex')])));
  await writeFile(join(root,'docs/security/pqc-native-identity-verification.json'),JSON.stringify({schemaVersion:1,checkedAt:new Date().toISOString(),sourceSha256,checks,scope:'Real rustls/WebPKI ML-DSA-65 certificate-chain and handshake validation against fresh loopback TLS servers; hybrid key exchange and 256-bit cipher suites required. No production endpoints or OS trust changes.'},null,2)+'\n');
  console.log(JSON.stringify(checks,null,2));
} finally {await rm(directory,{recursive:true,force:true});}
