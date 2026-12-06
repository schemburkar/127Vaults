import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkSecurityInventory} from '../security-inventory.mjs';
test('lifecycle inventory covers every required area and source/evidence references exist',async()=>{assert.equal((await checkSecurityInventory()).paths,13);});
test('inventory consistency rejects omitted categories, missing evidence and duplicate paths',async t=>{
 const root=await mkdtemp(join(tmpdir(),'127v-inventory-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'docs/security'),{recursive:true});
 const area=['sharing','recovery','exports','backups','software-updates'];const rows=area.map((value,i)=>({id:'path-'+String.fromCharCode(97+i),area:value,status:'excluded',protection:'Fixture',trust:'Fixture',claim:'No claim',source:['docs/security/reference.md'],evidence:['docs/security/reference.md']}));
 await writeFile(join(root,'docs/security/reference.md'),'fixture');
 const save=paths=>writeFile(join(root,'docs/security/pqc-path-inventory.json'),JSON.stringify({schemaVersion:1,paths}));
 await save(rows);await checkSecurityInventory(root);
 await save(rows.slice(1));await assert.rejects(checkSecurityInventory(root),/Missing security area/);
 await save([...rows,rows[0]]);await assert.rejects(checkSecurityInventory(root),/Incomplete/);
 await save(rows.map((r,i)=>i? r:{...r,evidence:[]}));await assert.rejects(checkSecurityInventory(root),/Missing inventory/);
});
