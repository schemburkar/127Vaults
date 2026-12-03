import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevicePqcHandler } from '../src/device-pqc-handler.mjs';

const origin='https://vault.example.invalid';
async function exchange(path, { method='POST', body={}, headers={} }={}) {
  const calls=[];
  const auth={tenantId:'fixture',accountId:'fixture',deviceId:'fixture',csrf:'fresh'};
  const store=Object.fromEntries(['start','complete','status'].map(action=>[action,async(...args)=>{calls.push({action,args});return{accepted:true}}]));
  const handler=createDevicePqcHandler(store,async()=>auth,origin);
  const req={url:path,method,headers:{origin,'content-type':'application/json',cookie:'__Host-127v-session=fixture','x-127v-csrf':'fresh',...headers},
    async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body))}};
  let status,value;
  await handler(req,{writeHead(code){status=code},end(bytes){value=JSON.parse(bytes)}});
  return{status,value,calls};
}

test('PQ trust changes require a session, exact Origin, current CSRF and bounded strict fields',async()=>{
  for(const headers of [{cookie:''},{origin:'https://other.invalid'},{'x-127v-csrf':'old'}]){
    const result=await exchange('/api/v1/devices/pqc/start',{headers,body:{publicKey:'fixture'}});
    assert.ok([401,403].includes(result.status));assert.equal(result.calls.length,0);
  }
  const good=await exchange('/api/v1/devices/pqc/start',{body:{publicKey:'fixture'}});
  assert.equal(good.status,200);assert.equal(good.calls[0].action,'start');
  const extra=await exchange('/api/v1/devices/pqc/start',{body:{publicKey:'fixture',accountId:'other'}});
  assert.equal(extra.status,400);assert.equal(extra.calls.length,0);
  const oversized=await exchange('/api/v1/devices/pqc/start',{body:{publicKey:'x'.repeat(17000)}});
  assert.equal(oversized.status,413);assert.equal(oversized.calls.length,0);
});

test('PQ completion accepts the optional prior-key proof and rejects method confusion',async()=>{
  for(const previousPqSignature of [undefined,'fixture']){
    const body={challengeId:'fixture',signature:'fixture',pqSignature:'fixture',...(previousPqSignature?{previousPqSignature}:{})};
    const response=await exchange('/api/v1/devices/pqc/complete',{body});
    assert.equal(response.status,200);assert.equal(response.calls[0].action,'complete');
  }
  const wrong=await exchange('/api/v1/devices/pqc/complete',{method:'GET'});
  assert.equal(wrong.status,405);assert.equal(wrong.calls.length,0);
});
