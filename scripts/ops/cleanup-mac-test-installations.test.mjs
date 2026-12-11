import test from 'node:test';import assert from 'node:assert/strict';import {validatePlan} from './cleanup-mac-test-installations.mjs';
test('Mac cleanup permits only the exact test installations and refuses broad or backup targets',()=>{
 const home='/Users/sharayu',base={home,projects:['vaults-test-d32bd6de7001','vaults-test-d645f3877679'],certificateHashes:['605DEBE87CCE69004C912D0C2441BCEC60662F54B2FC10B053AB2DC3B837586D','70011CAEC6F15909072A3719AB35E7FC1AB500A57FC1F807C9DC5DF4AA64B7A3'],paths:[home+'/Library/Application Support/127Vaults',home+'/127Vaults-0.1.28-clean']};assert.equal(validatePlan(base,home),base);
 for(const path of [home,'/','/Users/other/Library/Application Support/127Vaults',home+'/.127vaults',home+'/127vaults-v028-upgrad-backup',home+'/Downloads',home+'/Library/Application Support/Google/Chrome'])assert.throws(()=>validatePlan({...base,paths:[path]},home));
 assert.throws(()=>validatePlan({...base,projects:['other']},home));assert.throws(()=>validatePlan({...base,paths:[base.paths[0],base.paths[0]]},home));
});
