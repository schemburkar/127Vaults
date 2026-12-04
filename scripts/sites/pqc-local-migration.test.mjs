import {createRequire} from 'node:module';
import {Miniflare as LegacyMiniflare} from 'miniflare';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {createLocalSites} from './local.mjs';
test('classical preview issuer is preserved and requires explicit compatibility',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'127v-classical-preview-'));
 let preview;
 t.after(async()=>{await preview?.close();await rm(directory,{recursive:true,force:true})});
 const pem=generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'});
 await writeFile(join(directory,'issuer.pem'),pem);
 await assert.rejects(createLocalSites({directory}),/compatibility is disabled/);
 assert.equal(await readFile(join(directory,'issuer.pem'),'utf8'),pem);
 preview=await createLocalSites({directory,allowClassicalIssuer:true});
 assert.equal((await preview.request('public','/')).status,200);
});
test('modern local crypto runtime retains the previous D1 preview database without resetting records',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'127v-pqc-local-migration-'));let legacy,modern;
 t.after(async()=>{await legacy?.dispose();await modern?.close();await rm(directory,{recursive:true,force:true})});
 legacy=new LegacyMiniflare({modules:true,script:'export default {fetch(){return new Response("fixture")}}',d1Databases:{DB:'127vaults-local-sites'},d1Persist:join(directory,'state','d1'),r2Buckets:{ARTIFACTS:'127vaults-local-packages'},r2Persist:join(directory,'state','r2')});
 const db=await legacy.getD1Database('DB'),value=randomBytes(32).toString('hex');
 await db.prepare('CREATE TABLE pqc_local_retention_fixture (value TEXT NOT NULL)').run();
 await db.prepare('INSERT INTO pqc_local_retention_fixture VALUES (?)').bind(value).run();
 const bucket=await legacy.getR2Bucket('ARTIFACTS');await bucket.put('pqc-retention-fixture',value);
 await legacy.dispose();legacy=null;
 modern=await createLocalSites({directory});
 const row=await modern.database.prepare('SELECT value FROM pqc_local_retention_fixture').first();
 assert.equal(row.value,value);
 await modern.close();modern=null;
 const require=createRequire(import.meta.url),runtime=createRequire(require.resolve('wrangler/package.json'))('miniflare');
 const probe=new runtime.Miniflare(runtime.convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("fixture")}}',r2Buckets:{ARTIFACTS:'127vaults-local-packages'},resourcePersistencePath:join(directory,'state')}));
 try{assert.equal(await(await(await probe.getR2Bucket('ARTIFACTS')).get('pqc-retention-fixture')).text(),value);}finally{await probe.dispose();}
});
