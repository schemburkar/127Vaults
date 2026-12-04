import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import {stageSite} from './assets.mjs';
import {verifySitePqc} from '../../apps/public-intake/cloudflare/site-pqc.mjs';
test('private site assets include scoped WASM authentication and public assets do not',async t=>{
 const root=await mkdtemp(join(tmpdir(),'127v-pqc-assets-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const surface of ['admin','customer','public']){
  const built=await stageSite(surface,join(root,surface));
  assert.equal(built.files.includes('site-pqc-client.mjs'),surface!=='public');
  assert.equal(built.files.includes('vaults_browser_fixture_bg.wasm'),surface!=='public');
  const headers=await readFile(join(built.directory,'_headers'),'utf8');
  assert.equal(headers.includes("'wasm-unsafe-eval'"),surface!=='public');
 }
});
test('production site signer restores a nonextractable-key protected Rust identity and rejects tampered storage and origin',async t=>{
 const root=await mkdtemp(join(tmpdir(),'127v-pqc-crypto-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const directory=join(root,'customer');await stageSite('customer',directory);
 const module=await import(pathToFileURL(join(directory,'vaults_browser_fixture.js')).href);
 await module.default({module_or_path:await readFile(join(directory,'vaults_browser_fixture_bg.wasm'))});
 const {createSitePqcRecord,sitePqcSign}=await import(pathToFileURL(join(directory,'site-pqc-client.mjs')).href);
 globalThis.location={origin:'https://manage.example.test'};
 const account=randomBytes(32).toString('base64url'),record=await createSitePqcRecord('manage',account);
 assert.equal(record.wrapKey.extractable,false);await assert.rejects(crypto.subtle.exportKey('raw',record.wrapKey));
 const binding={version:1,purpose:'manage-pqc-login',origin:location.origin,account,keyId:record.keyId,publicKey:record.publicKey,challengeId:randomBytes(32).toString('base64url'),expiresAt:Date.now()+300000};
 const message=Buffer.from(JSON.stringify(binding,Object.keys(binding).sort())),signature=await sitePqcSign('manage',account,record,1,binding);
 assert.equal(await verifySitePqc(record.publicKey,1,message,signature),true);
 assert.equal(await verifySitePqc(record.publicKey,8,message,signature),false);
 const corrupt={...record,ciphertext:Uint8Array.from(record.ciphertext)};corrupt.ciphertext[0]^=1;
 await assert.rejects(sitePqcSign('manage',account,corrupt,1,binding));
 location.origin='https://other.example.test';await assert.rejects(sitePqcSign('manage',account,record,1,binding));
 const original=globalThis.crypto;
 Object.defineProperty(globalThis,'crypto',{configurable:true,value:{subtle:original.subtle,getRandomValues(){throw Error('fixture entropy failure')}}});
 try{await assert.rejects(createSitePqcRecord('manage',account),/entropy failure/);}finally{Object.defineProperty(globalThis,'crypto',{configurable:true,value:original});}
 let captured,calls=0;
 Object.defineProperty(globalThis,'crypto',{configurable:true,value:{subtle:original.subtle,getRandomValues(value){if(++calls===1){original.getRandomValues(value);captured=value;return value;}throw Error('fixture nonce entropy failure')}}});
 try{await assert.rejects(createSitePqcRecord('manage',account),/nonce entropy failure/);assert.equal(captured.every(value=>value===0),true);}finally{Object.defineProperty(globalThis,'crypto',{configurable:true,value:original});}
 delete globalThis.location;
});
