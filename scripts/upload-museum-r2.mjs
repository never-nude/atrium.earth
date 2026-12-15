import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { signRequest } from './r2-sigv4.mjs';

const root=path.resolve('.atrium-ingest/reviewed-preview-upload');
const siteOrigin='https://atrium.earth';
const publicBase='https://models.atrium.earth';
const proof=JSON.parse(await fs.readFile(path.join(root,'source-proof.json'),'utf8'));
if(proof.sourceMode!=='draft-release'||proof.completeArchiveHashVerified!==true||
    proof.schema!=='atrium-reviewed-museum-draft-transfer/1'||proof.status!=='pass'||
    [17, 16, 17, 17, 17, 16][proof.shard-1]!==proof.models?.length || !Number.isInteger(proof.shard) || proof.shard<1 || proof.shard>6){
  throw Error('Missing exact signed-off draft source staging');
}
const creds={accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY};
const account=process.env.R2_ACCOUNT_ID,bucket=process.env.R2_BUCKET;
if(!creds.accessKeyId||!creds.secretAccessKey||!account||!bucket)throw Error('Required R2 secrets are unavailable');
const endpoint=`https://${account}.r2.cloudflarestorage.com/${bucket}`;
const slugPattern=/^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)+$/;
const digest=body=>createHash('sha256').update(body).digest('hex');

async function retry(operation){
  for(let attempt=0; ; attempt++){
    try { return await operation(); }
    catch(error){
      if(error.retryable===false||attempt>=4)throw error;
      await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));
    }
  }
}

async function put(key,body,sha256){
  const url=endpoint+'/'+key;
  const {headers}=signRequest({method:'PUT',url,payloadHash:sha256,...creds,headers:{
    'content-type':'model/gltf-binary',
    'cache-control':'public, max-age=31536000, immutable',
    'if-none-match':'*',
  }});
  const response=await fetch(url,{method:'PUT',headers,body,redirect:'error',signal:AbortSignal.timeout(180_000)});
  await response.body?.cancel().catch(()=>{});
  if(response.status===412)return 'existing';
  if(response.status===200||response.status===201)return 'created';
  throw Object.assign(Error(`Immutable R2 PUT returned ${response.status}`),{
    retryable:response.status>=500||response.status===429||response.status===409,
  });
}

async function readback(model){
  const response=await fetch(model.url,{redirect:'error',cache:'no-store',headers:{origin:siteOrigin},signal:AbortSignal.timeout(180_000)});
  const type=(response.headers.get('content-type')||'').split(';',1)[0].trim();
  const cors=response.headers.get('access-control-allow-origin');
  if(response.status!==200||type!=='model/gltf-binary'||(cors!==siteOrigin&&cors!=='*')||!response.body){
    await response.body?.cancel().catch(()=>{});
    throw Error(`Public response failed HTTP, GLB MIME, or production-origin CORS (${response.status})`);
  }
  const hash=createHash('sha256'),glbHeader=Buffer.alloc(12);
  let bytes=0,headerBytes=0;
  for await(const part of response.body){
    const buffer=Buffer.from(part.buffer,part.byteOffset,part.byteLength);
    if(headerBytes<12)headerBytes+=buffer.copy(glbHeader,headerBytes,0,12-headerBytes);
    bytes+=buffer.length;
    if(bytes>model.bytes)throw Object.assign(Error('Public model exceeds the reviewed byte count'),{retryable:false});
    hash.update(buffer);
  }
  if(bytes!==model.bytes||hash.digest('hex')!==model.sha256||headerBytes!==12||
     glbHeader.toString('ascii',0,4)!=='glTF'||glbHeader.readUInt32LE(4)!==2||glbHeader.readUInt32LE(8)!==bytes){
    throw Object.assign(Error('Public model failed complete byte, SHA-256, or GLB2 validation'),{retryable:false});
  }
  return {status:200,content_type:type,verifiedAt:new Date().toISOString(),origin:siteOrigin,corsVerified:true,glb2:true};
}

const report={schema:'atrium-production-origin-r2-transfer/1',sourceProof:proof.manifestSha256,shard:proof.shard,uploaded:[],unchanged:[],failed:[]};
for(const model of proof.models){
  const {slug,sha256,bytes,url}=model;
  if(!slugPattern.test(slug)||!/^[a-f0-9]{64}$/.test(sha256)||!Number.isSafeInteger(bytes)||bytes<20||bytes>250_000_000){
    throw Error('Invalid staged model identity');
  }
  const key=`models/previews/${slug}/preview-${sha256.slice(0,12)}.glb`;
  if(url!==publicBase+'/'+key)throw Error('Staged model URI changed');
  try {
    const body=await fs.readFile(path.join(root,'models',slug,'preview.glb'));
    if(body.byteLength!==bytes||digest(body)!==sha256)throw Error('Staged model bytes changed before upload');
    const result=await retry(()=>put(key,body,sha256));
    const delivery=await retry(()=>readback(model));
    report[result==='created'?'uploaded':'unchanged'].push({slug,sha256,bytes,url,...delivery});
    console.log(`${result} and verified ${slug} (${bytes} bytes)`);
  }catch(error){
    report.failed.push({slug,reason:error.message});
    console.error(`Immutable transfer failed for ${slug}: ${error.message}`);
  }
  await fs.writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
}
console.log(JSON.stringify({shard:report.shard,uploaded:report.uploaded.length,reused:report.unchanged.length,failed:report.failed.length}));
if(report.failed.length)process.exitCode=1;
