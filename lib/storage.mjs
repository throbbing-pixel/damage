import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import path from 'node:path';
import { assert } from './domain.mjs';
import { checkDropbox, dropboxToken } from './dropbox.mjs';
import { presets, s3Storage } from './s3-storage.mjs';

export const digest = bytes=>createHash('sha256').update(bytes).digest('hex');
export const safeKey = key=>{
  assert(typeof key==='string' && /^[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_.-]+)*$/.test(key)
    && !key.split('/').some(s=>s==='.' || s==='..'),'Invalid storage path.');
  return key;
};
export async function atomicWrite(file, data) {
  await mkdir(path.dirname(file),{recursive:true});
  const tmp = file+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,data,{mode:0o600,flag:'wx'});
  await rename(tmp,file);
}
export async function optional(file, fallback='') {
  try { return await readFile(file,'utf8'); } catch(e) { if (e.code!=='ENOENT') throw e; return fallback; }
}

function localStorage(root) {
  const file = key=>path.join(root,'.storage','local',safeKey(key));
  return { id:'local',name:'Local disk',identity:'local',root:'.storage/local',
    async check(){ await mkdir(path.dirname(file('probe')),{recursive:true}); return {name:this.name}; },
    async put(key,bytes){ await atomicWrite(file(key),bytes); return key; },
    async get(key){ return new Response(await readFile(file(key))); },
    async exists(key){
      try {
        if (key.startsWith('objects/')) return digest(await readFile(file(key)))===key.slice(8);
        return (await stat(file(key))).isFile();
      } catch(e){ if (e.code==='ENOENT') return false; throw e; }
    },
  };
}

export function dropboxStorage(s, fetchImpl=fetch) {
  const folder=(s.DROPBOX_FOLDER || '/DAMAGE').replace(/\/+$/,'');
  assert(!folder || (folder.startsWith('/') && !folder.split('/').some(p=>p==='..'||p==='.')), 'Set an absolute Dropbox folder.');
  const tokenId=s.DROPBOX_REFRESH_TOKEN || s.DROPBOX_ACCESS_TOKEN;
  // Keep both legacy cache keys intact so the first run does not re-upload existing media.
  const identity=digest(JSON.stringify([s.DROPBOX_APP_KEY,tokenId,folder]));
  const backupIdentity=digest(JSON.stringify([folder,s.DROPBOX_APP_KEY,tokenId]));
  let token, issued;
  const remote = key=>folder+'/'+safeKey(key);
  async function request(op, args, bytes) {
    if (!token || Date.now()-issued>3600000) { token=await dropboxToken(s,fetchImpl); issued=Date.now(); }
    const content = op==='upload' || op==='download';
    const headers={Authorization:'Bearer '+token};
    if (content) headers['Dropbox-API-Arg']=JSON.stringify(args).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
    if (bytes) headers['Content-Type']='application/octet-stream';
    if (!content) headers['Content-Type']='application/json';
    const response = await fetchImpl('https://'+(content?'content':'api')+'.dropboxapi.com/2/files/'+op,{
      method:'POST',headers,body:content?bytes:JSON.stringify(args),redirect:'error',signal:AbortSignal.timeout(120000)});
    if (response.status===409 && ['get_temporary_link','get_metadata'].includes(op)) {
      const {error}=await response.json();
      if (error?.['.tag']==='path' && error.path?.['.tag']==='not_found') return null;
    }
    assert(response.ok,'Dropbox '+op+' failed. Check the folder and '+(bytes?'files.content.write':'files.content.read')+' permissions.',502);
    return response;
  }
  return { id:'dropbox',name:'Dropbox',identity,backupIdentity,root:folder,
    check:()=>checkDropbox(s,fetchImpl),
    async put(key,bytes){
      const r=await request('upload',{path:remote(key),mode:'overwrite',autorename:false,mute:true},bytes);
      return (await r.json()).id || remote(key);
    },
    get:key=>request('download',{path:remote(key)}),
    async exists(key){return Boolean(await request('get_metadata',{path:remote(key)}));},
    async link(handle,ttl,now){
      const r=await request('get_temporary_link',{path:handle});
      if (!r) return null;
      const {link}=await r.json();
      assert(typeof link==='string' && link.startsWith('https://'),'Invalid Dropbox link.',502);
      return {url:link,expiresAt:now+Math.min(ttl,14400)*1000};
    }
  };
}

export const registry = {
  local:{name:'Local disk',fields:[],links:false,open:({root})=>localStorage(root)},
  dropbox:{name:'Dropbox',fields:[],links:true,open:({settings,fetchImpl})=>dropboxStorage(settings,fetchImpl)},
  ...Object.fromEntries(Object.entries(presets).map(([id,{name,fields}])=>[id,{
    name,fields,secrets:['access','secret'],links:true,
    labels:{account:'Account ID',host:'HTTPS hostname',region:'Region',bucket:'Bucket',prefix:'Folder',access:'Access key ID',secret:'Secret key'},
    guidance:'Use a private bucket. Credentials stay in the local .env file. The connection test reads bucket access only.'+
      (id==='s3' ? ' Use a trusted HTTPS endpoint supporting path-style S3 requests.' : ''),
    open:({config,fetchImpl})=>s3Storage(id,config,fetchImpl)
  }]))
};
const roles=['references','elements','projects','videos'];
const variable=(id,key)=>'DAMAGE_STORAGE_'+(id+'_'+key).toUpperCase();
const readConfig=(settings,id)=>Object.fromEntries([...registry[id].fields,...(registry[id].secrets || [])]
  .map(key=>[key,settings[variable(id,key)] || (key==='prefix'?'DAMAGE':'')]));

export class StorageManager {
  constructor(root,envFile,fetchImpl=fetch){Object.assign(this,{root,envFile,fetchImpl});}
  async settings(){ return parseEnv(await optional(this.envFile)); }
  routes(s){
    const legacy=s.DROPBOX_REFRESH_TOKEN || s.DROPBOX_ACCESS_TOKEN ? 'dropbox':'off';
    const defaults={references:legacy,elements:legacy,projects:'local',videos:'off'};
    return Object.fromEntries(roles.map(role=>[role,s[variable('use',role)] || defaults[role]]));
  }
  open(id, settings){
    assert(typeof id==='string' && Object.hasOwn(registry,id),'Choose a configured storage destination.');
    const config=readConfig(settings,id);
    const credentials=id==='dropbox' ? Object.fromEntries(Object.entries(settings).filter(([k])=>k.startsWith('DROPBOX_'))) : {};
    return registry[id].open({root:this.root,settings:credentials,config,fetchImpl:this.fetchImpl});
  }
  async forRole(role){
    const s=await this.settings(), id=this.routes(s)[role];
    if (id==='off') return null;
    return this.open(id,s);
  }
  async describe(){
    const s=await this.settings();
    const providers=Object.entries(registry).map(([id,{name,fields,links,secrets=[],labels={},guidance}])=>{
      const saved=readConfig(s,id);
      const config=Object.fromEntries(fields.map(key=>[key,saved[key]]));
      const configured=id==='dropbox' ? Boolean(s.DROPBOX_ACCESS_TOKEN||s.DROPBOX_REFRESH_TOKEN) :
        [...fields,...secrets].every(k=>Boolean(saved[k]));
      return {id,name,fields,secrets,labels,guidance,links,config,configured};
    });
    return {providers,routes:this.routes(s)};
  }
  async save(input){
    const source=await optional(this.envFile), s=parseEnv(source), patch={};
    assert(input && typeof input==='object','Invalid storage settings.');
    if (input.routes) {
      for (const role of roles) {
        const id=input.routes[role];
        assert(typeof id==='string' && (id==='off' ? role!=='projects' : Object.hasOwn(registry,id) &&
          (role!=='references'||registry[id].links)),'Invalid destination for '+role+'.');
        if (id!=='off') {
          if (id==='dropbox') assert(s.DROPBOX_ACCESS_TOKEN||s.DROPBOX_REFRESH_TOKEN,'Configure Dropbox first.');
          this.open(id,s);
        }
        patch[variable('use',role)]=id;
      }
    } else {
      const {id,config}=input;
      assert(typeof id==='string' && Object.hasOwn(registry,id) && registry[id].secrets && config && typeof config==='object','Choose a storage provider.');
      const old=readConfig(s,id);
      if (input.disconnect===true) {
        assert(!Object.values(this.routes(s)).includes(id),'Change active destinations before removing credentials.');
        for (const field of Object.keys(old)) patch[variable(id,field)]='';
      } else {
        for (const field of Object.keys(old)) {
          const value=config[field];
          if (registry[id].secrets.includes(field) && !value) continue;
          assert(typeof value==='string' && value.trim() && value.length<=512 && !/["'\\\x00-\x1f]/.test(value),'Check '+field+'.');
          patch[variable(id,field)]=value.trim();
        }
        if (id==='s3' && old.host && old.host!==config.host) assert(config.access && config.secret,'Re-enter credentials when changing the endpoint.');
        this.open(id,{...s,...patch});
      }
    }
    const lines=source.split('\n').filter(line=>!Object.keys(patch).some(k=>new RegExp('^\\s*(?:export\\s+)?'+k+'\\s*=').test(line)));
    await atomicWrite(this.envFile,lines.join('\n').trimEnd()+'\n'+Object.entries(patch).map(([k,v])=>k+'="'+v+'"').join('\n')+'\n');
    return this.describe();
  }
}
