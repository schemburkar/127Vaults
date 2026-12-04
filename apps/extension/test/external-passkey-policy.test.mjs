import test from 'node:test';
import assert from 'node:assert/strict';
import {EXTERNAL_SITE_CLASSICAL_PASSKEYS_ENABLED,CLASSICAL_DEVICE_AUTH_ENABLED,NATIVE_PASSKEY_PICKER_ENABLED} from '../../../packages/domain/src/passkey-metadata.mjs';
import {readFile} from 'node:fs/promises';
test('external-site algorithm compatibility cannot change Vault authentication or the native picker',async()=>{
 assert.equal(EXTERNAL_SITE_CLASSICAL_PASSKEYS_ENABLED,true);
 assert.equal(CLASSICAL_DEVICE_AUTH_ENABLED,false);
 assert.equal(NATIVE_PASSKEY_PICKER_ENABLED,false);
 for(const name of ['passkey-provider.mjs','popup-passkeys.mjs']){
  const source=await readFile(new URL('../src/'+name,import.meta.url),'utf8');
  assert.match(source,/NATIVE_PASSKEY_PICKER_ENABLED/);
  assert.doesNotMatch(source,/EXTERNAL_SITE_CLASSICAL_PASSKEYS_ENABLED/);
 }
});
