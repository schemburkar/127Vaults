import {readFile,access} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
export async function checkSecurityInventory(root=process.cwd()){
 const inventory=JSON.parse(await readFile(resolve(root,'docs/security/pqc-path-inventory.json'),'utf8'));
 const required=new Set(['sharing','recovery','exports','backups','software-updates']),seen=new Set();
 if(inventory.schemaVersion!==1||!Array.isArray(inventory.paths)||!inventory.paths.length)throw Error('Invalid security inventory');
 for(const row of inventory.paths){
  if(!/^[a-z][a-z-]{1,64}$/.test(row.id||'')||seen.has(row.id)||!required.has(row.area)||!['implemented','qualified-local','excluded','not-qualified-pq'].includes(row.status)||['protection','trust','claim'].some(field=>typeof row[field]!=='string'||!row[field].trim()))throw Error('Incomplete security inventory row: '+row.id);
  seen.add(row.id);
  for(const field of ['source','evidence']){
   if(!Array.isArray(row[field])||!row[field].length)throw Error('Missing inventory references: '+row.id);
   for(const file of row[field]){if(typeof file!=='string'||file.includes('..')||! /^[a-z0-9][a-z0-9._/-]+$/.test(file)||!file.includes('/'))throw Error('Invalid inventory reference');await access(resolve(root,file));}
  }
 }
 for(const area of required)if(!inventory.paths.some(row=>row.area===area))throw Error('Missing security area: '+area);
 return {schemaVersion:1,paths:inventory.paths.length,areas:[...required],status:'passed'};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))try{console.log(JSON.stringify(await checkSecurityInventory()));}catch(error){console.error(error.message);process.exitCode=1;}
