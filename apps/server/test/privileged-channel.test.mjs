import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {privilegedFetch,receivePrivileged,privilegedContentType} from '../src/privileged-channel.mjs';

test('owned backend traffic is encrypted in both directions, bound to its service and one-use',async()=>{
 const secret=randomBytes(32).toString('hex'),path='/internal/cloud/v1/issue-setup',requests=new Set();let wire,reply,mutations=0;
 const reserve=async(service,id)=>{const key=service+id;if(requests.has(key))return false;requests.add(key);return true;};
 const fetchImpl=async(_url,options)=>{
  wire=options.body;assert.equal(options.headers.Authorization,undefined);assert.equal(wire.includes('sensitive-owner'),false);
  const channel=await receivePrivileged({source:wire,secret,service:'management',path,reserve});
  assert.deepEqual(channel.value,{slug:'sensitive-owner'});assert.equal(channel.actor,'operator');mutations++;
  const response=await channel.respond(200,{setupUrl:'sensitive-bootstrap'});reply=await response.clone().text();assert.equal(reply.includes('sensitive-bootstrap'),false);return response;
 };
 const result=await privilegedFetch({origin:'https://backend.example',path,secret,service:'management',actor:'operator',value:{slug:'sensitive-owner'},fetchImpl});assert.equal(result.value.setupUrl,'sensitive-bootstrap');assert.equal(mutations,1);
 await assert.rejects(receivePrivileged({source:wire,secret,service:'management',path,reserve}),/replayed/);
 await assert.rejects(receivePrivileged({source:wire,secret:randomBytes(32).toString('hex'),service:'management',path,reserve}));
 await assert.rejects(receivePrivileged({source:wire,secret,service:'customer-directory',path,reserve}));
 await assert.rejects(receivePrivileged({source:wire,secret,service:'management',path:'/internal/cloud/v1/list',reserve}));
 await assert.rejects(receivePrivileged({source:wire,secret,service:'management',path,reserve,now:Date.now()+60000}),/Invalid protected/);
 const tampered=JSON.parse(wire);tampered.ciphertext= (tampered.ciphertext[0]==='A'?'B':'A')+tampered.ciphertext.slice(1);
 await assert.rejects(receivePrivileged({source:JSON.stringify(tampered),secret,service:'management',path,reserve}));
 // A valid old reply cannot be substituted for a different request.
 await assert.rejects(privilegedFetch({origin:'https://backend.example',path,secret,service:'management',value:{},fetchImpl:async()=>new Response(reply,{headers:{'Content-Type':privilegedContentType}})}),/Invalid protected backend response/);
 assert.equal(mutations,1);
});

test('plaintext downgrade, redirects, invalid secrets and oversized input fail without fallback',async()=>{
 const secret=randomBytes(32).toString('hex'),options={origin:'https://backend.example',path:'/internal/cloud/v1/list',secret,service:'management',value:{}};
 for(const response of [Response.json({}),Response.redirect('https://other.example',307),new Response(' '.repeat(524289),{headers:{'Content-Type':privilegedContentType}})]){
  let calls=0;await assert.rejects(privilegedFetch({...options,fetchImpl:async()=>{calls++;return response;}}));assert.equal(calls,1);
 }
 for(const changed of [{secret:'bad'},{origin:'http://backend.example'},{value:{data:'x'.repeat(17000)}}])await assert.rejects(privilegedFetch({...options,...changed,fetchImpl:async()=>{throw Error('Must not send');}}));
 await assert.rejects(receivePrivileged({source:' '.repeat(524289),secret,service:'management',path:options.path,reserve:async()=>{throw Error('Must not reserve');}}),/size/);
});
