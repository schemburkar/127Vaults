// Public, manually verified anchors. A hash included in a downloaded file is not
// trusted: expectedFingerprint must come independently from the peer device.
const fields=['version','purpose','origin','tenantId','deviceId','publicKey','pqPublicKey','generation'];
const canonical=value=>JSON.stringify(value,Object.keys(value).sort());
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const invalid=()=>{throw Error('INVALID_PEER_ANCHOR');};
function key(value,size){
 if(typeof value!=='string'||value.length!==Math.ceil(size*4/3)||!/^[-A-Za-z0-9_]+$/.test(value))invalid();
 const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
 if(bytes.length!==size||btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')!==value)invalid();
}
export function validatePeerAnchor(value,{origin,tenantId}){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==fields.slice().sort().join(',')||value.version!==1||value.purpose!=='127Vaults-peer-anchor'||value.generation!==1||value.origin!==origin||value.tenantId!==tenantId||!uuid(value.tenantId)||!uuid(value.deviceId))invalid();
 const url=new URL(value.origin);if(url.protocol!=='https:'||url.origin!==value.origin||value.origin.length>255)invalid();
 key(value.publicKey,32);key(value.pqPublicKey,1952);return value;
}
export async function peerFingerprint(value){
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(value)));
 return [...new Uint8Array(hash)].map(v=>v.toString(16).padStart(2,'0')).join('');
}
export async function importPeerAnchor(source,expectedFingerprint,scope,existing={}){
 if(typeof source!=='string'||new TextEncoder().encode(source).length>6000||typeof expectedFingerprint!=='string'||!/^([a-f0-9]{64})$/.test(expectedFingerprint))invalid();
 const value=validatePeerAnchor(JSON.parse(source),scope);
 if(await peerFingerprint(value)!==expectedFingerprint)throw Error('PEER_FINGERPRINT_MISMATCH');
 if(Object.keys(existing).length>=500&&!existing[value.deviceId])throw Error('PEER_ANCHOR_LIMIT');
 const prior=existing[value.deviceId];if(prior&&canonical(prior)!==canonical(value))throw Error('PEER_ANCHOR_CHANGED');
 return {...existing,[value.deviceId]:value};
}
export function peerPins(anchors,scope){
 if(!anchors||typeof anchors!=='object'||Array.isArray(anchors)||Object.keys(anchors).length>500)invalid();
 const ed={},pq={};for(const[id,value]of Object.entries(anchors)){validatePeerAnchor(value,scope);if(id!==value.deviceId)invalid();ed[id]=value.publicKey;pq[id+':1']=value.pqPublicKey;}return{ed,pq};
}
