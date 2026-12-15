import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { Store } from '../lib/store.mjs';
import { ElementLibrary } from '../lib/element-library.mjs';
import { StorageManager, safeKey } from '../lib/storage.mjs';
import { presign } from '../lib/s3-storage.mjs';
import { ProjectBackups } from '../lib/project-backups.mjs';
import { VideoHosting } from '../lib/video-hosting.mjs';
import { createServer } from '../server.mjs';

const config={access:'fixture-id',secret:'fixture-secret',account:'b'.repeat(32),bucket:'filmbucket',prefix:'DAMAGE',region:'us-west-002',host:'objects.example.org'};
const defaults={references:'off',elements:'off',projects:'local',videos:'off'};
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'damage-storage-'));
  const store=new Store(root), library=new ElementLibrary(root),envFile=path.join(root,'.env');
  const objects=new Map(), requests=[];
  const fetchImpl=async(url,opts)=>{
    const target=new URL(url), key=target.pathname;
    assert.equal(target.protocol,'https:');
    assert.equal(opts.redirect,'error');
    requests.push({key,method:opts.method,host:target.host});
    if (opts.method==='PUT') {
      objects.set(key,Buffer.from(opts.body));
      return new Response(null);
    }
    if (opts.method==='HEAD' && key==='/filmbucket') return new Response(null);
    if (!objects.has(key)) return new Response(null,{status:404});
    return new Response(opts.method==='HEAD'?null:objects.get(key));
  };
  const storage=new StorageManager(root,envFile,fetchImpl);
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  return {root,storage,store,library,backups:new ProjectBackups(store,library,storage),objects,requests,fetchImpl,envFile};
}

test('S3 presigning matches the public AWS SigV4 example',()=>{
  const sample={host:'examplebucket.s3.amazonaws.com',region:'us-east-1',access:'AKIAIOSFODNN7EXAMPLE',secret:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'};
  const url=presign(sample,'GET','test.txt',86400,Date.parse('2013-05-24T00:00:00Z'));
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature'),'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
});
test('storage migration preserves Dropbox defaults, hides keys, keeps unrelated settings and blocks unsafe paths',async t=>{
  const {storage,envFile}=await fixture(t);
  assert.deepEqual((await storage.describe()).routes,defaults);
  await writeFile(envFile,'DROPBOX_ACCESS_TOKEN="old-token"\nARK_API_KEY="old-api-key"\n');
  const routes={...defaults,references:'dropbox',elements:'dropbox'};
  assert.deepEqual((await storage.describe()).routes,routes);
  await storage.save({id:'s3',config});
  await storage.save({id:'s3',config:{...config,access:'',secret:'',prefix:'next'}});
  const state=await storage.describe();
  assert.doesNotMatch(JSON.stringify(state),/fixture-id|fixture-secret|old-token|old-api-key/);
  assert.equal((await storage.settings()).ARK_API_KEY,'old-api-key');
  await assert.rejects(storage.save({id:'s3',config:{...config,access:'',secret:'',host:'new.example.org'}}),/credentials/);
  await assert.rejects(storage.save({id:'s3',config:{...config,host:'localhost/path'}}),/hostname/);
  await assert.rejects(storage.save({id:'s3',config:{...config,prefix:'../oops'}}),/folder/);
  await assert.rejects(storage.save({routes:{...routes,references:'local'}}),/destination/);
  await storage.save({routes:{...routes,projects:'s3'}});
  await assert.rejects(storage.save({id:'s3',config:{},disconnect:true}),/destinations/);
  await storage.save({routes});
  await storage.save({id:'s3',config:{},disconnect:true});
  assert.equal((await storage.describe()).providers.find(p=>p.id==='s3').configured,false);
  assert.throws(()=>safeKey('x/../a'));
});

test('all object presets share a private adapter and isolate reference uploads by endpoint',async t=>{
  const {storage,requests,root}=await fixture(t);
  const hosts={r2:config.account+'.r2.cloudflarestorage.com',aws:'s3.us-west-002.amazonaws.com',b2:'s3.us-west-002.backblazeb2.com',s3:config.host};
  const host=new VideoHosting(root);
  for (const [id,domain] of Object.entries(hosts)) {
    await storage.save({id,config});
    await storage.save({routes:{...defaults,references:id}});
    const provider=await storage.forRole('references');
    await provider.check();
    const get=()=>host.url(provider,'project',{id:'audio',mime:'audio/wav'},async()=>Buffer.from('sample'));
    const url=await get();
    assert.equal(await get(),url);
    assert.equal(new URL(url).host,domain);
    assert.equal(new URL(url).searchParams.get('X-Amz-Expires'),'14400');
    assert.equal(requests.filter(r=>r.host===domain && r.method==='PUT').length,1);
    assert.equal(await (await provider.get('project/references/audio.wav')).text(),'sample');
  }
});

test('snapshot recovery round-trips drafts, archived takes, versioned elements, media, evidence and stops without reviving work',async t=>{
  const {store,library,backups,root}=await fixture(t);
  const p=await store.create('Original'), promptId=randomUUID(), jobId=randomUUID(), runId=randomUUID(), stopId=randomUUID();
  const image=await store.addAsset(p,{name:'original.png',mime:'image/png',bytes:Buffer.from('pixels')});
  const video=await store.addAsset(p,{name:'take.mp4',mime:'video/mp4',bytes:Buffer.from('film'),generation:{seed:1}});
  const v=await library.save({name:'Tree',referenceId:'tree',projectId:p.id},null,{name:'tree.png',mime:'image/png',bytes:Buffer.from('pixels')});
  await library.checkpoint(v.id);
  await library.save({name:'Edited tree'},v.id);
  const draft={...p.draft,promptId,title:'Draft',assetAliases:[{id:'tree',elementId:v.id,elementVersionId:v.versionId}]};
  p.prompts=[{id:promptId,name:'Draft',draft}];
  p.jobs=[{id:jobId,assetId:video.id,draft,overallReview:'fail',pitchAnalyses:[{id:runId,status:'queued'}],cost:{tagProject:p.id}}];
  p.jobArchives=[{jobs:[{id:randomUUID(),draft,retryPolicy:{maxRetries:3},status:'failed'}]}];
  p.pitchAutomaticSince={x:new Date().toISOString()};
  await store.save(p);
  const books=[{current:true,active:'r',records:[{id:'r',promptId,draft:{...draft,prompt:'Unsubmitted'}}]}];
  const dir=store.dir(p.id);
  await mkdir(path.join(dir,'analysis-reports'));
  await writeFile(path.join(dir,'analysis-reports',runId+'.json'),'{"score":3}');
  await writeFile(path.join(dir,'recording-stops.json'),JSON.stringify([{id:stopId,image:true,view:{promptId,jobId}}]));
  await writeFile(path.join(dir,stopId+'.jpg'),'screen');
  const r=await backups.save(p,books,'local'), again=await backups.save(p,books,'local');
  assert.ok(r.reused>=1);
  assert.equal(again.reused,again.files);
  const {id,books:restored}=await backups.restore({id:r.id,provider:'local'});
  const copy=await store.get(id);
  assert.notEqual(copy.id,p.id);
  assert.notEqual(copy.prompts[0].id,promptId);
  assert.equal(copy.jobs[0].cost.tagProject,p.id);
  assert.equal(copy.jobs[0].pitchAnalyses[0].status,'error');
  assert.equal(copy.jobArchives[0].jobs[0].retryPolicy.maxRetries,0);
  assert.ok(!copy.pitchAutomaticSince);
  assert.equal(restored[0].records[0].draft.prompt,'Unsubmitted');
  assert.equal(restored[0].records[0].promptId,copy.prompts[0].id);
  const elementId=copy.jobs[0].draft.assetAliases[0].elementId;
  assert.notEqual(elementId,v.id);
  assert.equal((await library.versions(elementId)).length,2);
  assert.equal(await readFile((await library.assetPath(elementId,v.versionId)).file,'utf8'),'pixels');
  assert.equal(await readFile(store.assetPath(copy,image),'utf8'),'pixels');
  assert.equal(await readFile(path.join(store.dir(id),stopId+'.jpg'),'utf8'),'screen');
  assert.equal(await readFile(path.join(store.dir(id),'analysis-reports',runId+'.json'),'utf8'),'{"score":3}');
  const original=await store.get(p.id);
  assert.equal(original.jobArchives[0].jobs[0].retryPolicy.maxRetries,3);
  const usage=await backups.usage(p);
  assert.equal(usage.rejected,4); assert.equal(usage.media,10);assert.equal(usage.uploaded,0);
  const receipt=JSON.parse(await readFile(path.join(root,'.storage','local','snapshots',r.id+'.json')));
  await writeFile(path.join(root,'.storage','local','objects',receipt.files['inbox/'+image.file]),'corrupt');
  await assert.rejects(backups.restore({id:r.id,provider:'local'}),/verification/);
  assert.equal((await store.list()).length,2);
  assert.equal((await library.list()).length,2);
});

test('a cloud snapshot can be restored on a fresh install without the receipt index or original credentials',async t=>{
  const a=await fixture(t), b=await fixture(t);
  await a.storage.save({id:'r2',config});
  await a.storage.save({routes:{...defaults,projects:'r2',videos:'r2'}});
  const p=await a.store.create('Portable');
  const video=await a.store.addAsset(p,{name:'clip.mp4',mime:'video/mp4',generation:{seed:1},bytes:Buffer.from('clip')});
  const receipt=await a.backups.save(p,[],'r2');
  assert.equal(a.requests.at(-1).key,'/filmbucket/DAMAGE/snapshots/'+receipt.id+'.json');
  assert.doesNotMatch([...a.objects.values()].join(''),/fixture-secret|fixture-id|X-Amz/);
  for(const [k,v] of a.objects) b.objects.set(k,v);
  await b.storage.save({id:'r2',config:{...config,access:'another',secret:'another'}});
  const restored=await b.backups.restore({id:receipt.id,provider:'r2'});
  assert.equal(await readFile(b.store.assetPath(await b.store.get(restored.id),video),'utf8'),'clip');
  const fetch=a.storage.fetchImpl;
  a.storage.fetchImpl=async()=>new Response(null,{status:403});
  await a.backups.video(p,video);
  assert.equal((await a.backups.usage(p)).videoFailures,1);
  await assert.rejects(a.backups.save(p,[],'r2'));
  assert.equal((await a.backups.receipts()).length,1);
  a.storage.fetchImpl=fetch;
  assert.equal((await a.backups.retryVideos(p,'r2')).videoCopies,1);
  assert.equal((await a.backups.usage(p)).uploaded,receipt.uploaded+4);
});

test('HTTP API saves credentials server-side and restores a separate project from a local snapshot',async t=>{
  const {root,envFile,fetchImpl}=await fixture(t);
  const server=createServer({dataDir:root,envFile,fetchImpl,apiKey:'',runwayKey:'',higgsfieldKey:''});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const origin='http://127.0.0.1:'+server.address().port;
  const send=async(url,method='GET',data)=>{
    const response=await fetch(origin+'/api/'+url,{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();assert.ok(response.ok,body.error);return body;
  };
  await send('storage','PATCH',{id:'r2',config});
  assert.doesNotMatch(JSON.stringify(await send('storage')),/fixture-secret|fixture-id/);
  const p=await send('projects','POST',{name:'Studio'});
  const receipt=await send('projects/'+p.id+'/backups','POST',{books:[],provider:'local'});
  const copy=await send('storage/restore','POST',{id:receipt.id,provider:'local'});
  assert.notEqual(copy.id,p.id);
  assert.equal((await send('projects')).length,2);
  assert.equal((await send('projects/'+p.id+'/storage')).snapshots,1);
});

test('a registered backup-only provider works across project and element backups without generation changes',async t=>{
  const {registry}=await import('../lib/storage.mjs');
  const f=await fixture(t), files=new Map();
  registry.vault={
    name:'Test vault', fields:['space'],secrets:['token'],links:false,
    open:({config,settings})=>{
      assert.deepEqual(settings,{});
      assert.equal(config.token,'test-private');
      return {id:'vault',name:'Test vault',root:config.space,identity:config.space,
        async check(){return {name:'Test vault'};},
        async exists(k){return files.has(k);},
        async put(k,b){files.set(k,Buffer.from(b));return k;},
        async get(k){return new Response(files.get(k));}};
    }
  };
  t.after(()=>{delete registry.vault;});
  const state=await f.storage.save({id:'vault',config:{space:'private',token:'test-private'}});
  assert.doesNotMatch(JSON.stringify(state),/test-private/);
  await assert.rejects(f.storage.save({routes:{...defaults,references:'vault'}}),/destination/);
  await f.storage.save({routes:{...defaults,projects:'vault',elements:'vault'}});
  const p=await f.store.create('Clip');
  const el=await f.library.save({name:'Tree',referenceId:'tree',projectId:p.id});
  const result=await f.library.backup(el.id,await f.storage.forRole('elements'));
  assert.equal(result.state,'synced');
  assert.ok(files.has('elements/'+el.id+'/config.json'));
  const saved=await f.backups.save(p,[],'vault');
  assert.notEqual((await f.backups.restore({provider:'vault',id:saved.id})).id,p.id);
});

test('Dropbox project snapshots use the existing folder, restore by ID and avoid uploading duplicate media',async t=>{
  const f=await fixture(t), remote=new Map();
  await writeFile(f.envFile,'DROPBOX_ACCESS_TOKEN="mock"\nDROPBOX_FOLDER="/Studio"\n');
  f.storage.fetchImpl=async(url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer mock');
    const {path:key}=JSON.parse(options.headers['Dropbox-API-Arg'] || options.body);
    assert.ok(key.startsWith('/Studio/'));
    if(url.endsWith('/upload')){remote.set(key,options.body);return Response.json({id:'id:mock'});}
    if(url.endsWith('/download'))return new Response(remote.get(key));
    assert.ok(url.endsWith('/get_metadata'));
    if (remote.has(key)) return Response.json({id:'id:mock'});
    return Response.json({error:{'.tag':'path',path:{'.tag':'not_found'}}},{status:409});
  };
  const p=await f.store.create('Dropbox');
  await f.store.addAsset(p,{name:'ref.wav',mime:'audio/wav',bytes:Buffer.from('wav')});
  await f.storage.save({routes:{...defaults,projects:'dropbox'}});
  const r=await f.backups.save(p,[],'dropbox');
  assert.equal((await f.backups.save(p,[],'dropbox')).reused,1);
  const {id}=await f.backups.restore({id:r.id,provider:'dropbox'});
  assert.equal((await f.store.get(id)).assets.length,1);
});
