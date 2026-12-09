import {mkdir,readFile,writeFile,rename,readdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {assert} from './domain.mjs';
import {validateToolSettings} from '../public/tool-settings.mjs';
import {analysisPython} from './pitch-analysis.mjs';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idPattern=/^tool-[a-f0-9-]{36}$/;
export class CustomTools {
  constructor(root,fetchImpl=fetch) {this.root=path.join(root,'.tools');this.fetch=fetchImpl;}
  file(id) {assert(idPattern.test(id),'Invalid tool ID.');return path.join(this.root,id+'.json');}
  async get(id) {try{return JSON.parse(await readFile(this.file(id),'utf8'));}catch(e){if(e.code==='ENOENT')throw Object.assign(Error('Tool not found.'),{status:404});throw e;}}
  public(tool) {const {token,script,...view}=tool;return {...view,hasToken:Boolean(token),implementation:tool.kind==='python'?'Local Python script':tool.url,requirements:tool.kind==='python'?['Python 3']:['HTTP JSON service'],configuration:'project-checklist',modes:['manual','automatic'],defaults:{settings:tool.settings,automatic:false},setup:{ready:tool.enabled,error:tool.enabled?'':'Tool disabled'}};}
  async list() {await mkdir(this.root,{recursive:true});const names=await readdir(this.root);return Promise.all(names.filter(n=>/^tool-[a-f0-9-]{36}\.json$/.test(n)).map(async n=>this.public(await this.get(n.slice(0,-5)))));}
  async save(input,id) {
    const old=id?await this.get(id):null;
    assert(input.trusted===true,'Confirm that you trust this tool and authorize its configured access.');
    assert(typeof input.name==='string'&&input.name.trim()&&input.name.length<=100,'Name the tool (up to 100 characters).');
    assert(['python','http'].includes(input.kind),'Choose Python script or HTTP service.');
    const tool={id:id||'tool-'+randomUUID(),name:input.name.trim(),description:String(input.description||'').slice(0,500),kind:input.kind,enabled:input.enabled!==false,settings:validateToolSettings(input.settings||{}),version:String(Number(old?.version||0)+1)};
    if(tool.kind==='python') {assert(typeof input.script==='string'&&input.script.trim()&&Buffer.byteLength(input.script)<=128*1024,'Choose a Python script up to 128 KB.');tool.script=input.script;}
    else {let url;try{url=new URL(input.url);}catch{throw Object.assign(Error('Enter a valid service URL.'),{status:400});}assert(!url.username&&!url.password&&!url.hash&&(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)),'Use HTTPS, or HTTP for a local service. Credentials must use the token field.');tool.url=url.href;assert(input.token===undefined||typeof input.token==='string'&&input.token.length<=4096&&!/[\r\n]/.test(input.token),'Invalid API token.');tool.token=input.token===undefined?old?.token||'':input.token;}
    tool.sourceHash=hash(tool);await mkdir(this.root,{recursive:true});const file=this.file(tool.id);await writeFile(file+'.tmp',JSON.stringify(tool),{mode:0o600});await rename(file+'.tmp',file);return this.public(tool);
  }
  async plan(project,job,criterionId) {
    const attached=(job.reviewCriteria||job.draft.reviewCriteria||[]).find(c=>c.id===criterionId);
    assert(attached?.type==='binary','Attach a Pass / Fail tool criterion to this take.');
    const evaluator=project.reviewCriteria?.find(c=>c.id===criterionId)?.evaluator||attached.evaluator;
    const tool=await this.get(evaluator?.id);assert(tool.enabled,'This tool is disabled.');
    const values=new Map((job.draft.variables||[]).map(v=>[v.name,v.value||v.defaultValue||'']));
    const expand=v=>typeof v==='string'?v.replace(/\{([a-zA-Z][\w-]*)\}/g,(_,name)=>{assert(values.has(name)&&values.get(name)!=='','Missing recorded variable: '+name);return values.get(name);}):Array.isArray(v)?v.map(expand):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,expand(x)])):v;
    const settings=expand({...tool.settings,...validateToolSettings(evaluator.settings||{})});
    return {settings,evaluator:tool.id,version:tool.version,toolName:tool.name,sourceHash:tool.sourceHash,toolSnapshot:{id:tool.id,name:tool.name,kind:tool.kind,version:tool.version,sourceHash:tool.sourceHash,...(tool.kind==='http'?{url:tool.url}:{})},key:hash({assetId:job.assetId,criterionId,settings,sourceHash:tool.sourceHash})};
  }
  async run(file,run) {
    const tool=await this.get(run.evaluator);assert(tool.enabled&&tool.sourceHash===run.sourceHash,'The tool changed or was disabled after this check was queued. Run the check again.');
    const input={protocolVersion:'1',settings:run.settings,context:{projectId:run.projectId,jobId:run.jobId,criterionId:run.criterionId}};
    let output;
    if(tool.kind==='python') {
      const script=path.join(this.root,tool.id+'-'+tool.version+'.py');await writeFile(script,tool.script,{mode:0o600});
      const interpreter = await analysisPython();
      output=await new Promise((resolve,reject)=>{const child=execFile(interpreter,[script],{timeout:90000,maxBuffer:1024*1024,env:Object.fromEntries(['PATH','HOME','TMPDIR','LANG','SYSTEMROOT'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))},(error,stdout,stderr)=>error?reject(Error('Tool could not run: '+(stderr.slice(-500)||error.message))):resolve(stdout));child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({...input,mediaPath:file}));});
    } else {
      const form=new FormData();form.set('input',JSON.stringify(input));form.set('media',new Blob([await readFile(file)],{type:'video/mp4'}),'generation.mp4');
      const response=await this.fetch(tool.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),headers:tool.token?{Authorization:'Bearer '+tool.token}:{},body:form});assert(response.ok,'Tool service returned HTTP '+response.status+'.');
      let size=0;const chunks=[];for await(const chunk of response.body){size+=chunk.length;if(size>1024*1024){throw Error('Tool report exceeds 1 MB.');}chunks.push(chunk);}output=Buffer.concat(chunks).toString('utf8');
    }
    let report;try{report=JSON.parse(output);}catch{throw Error('The tool must return a JSON report.');}
    assert(report&&['pass','fail','inconclusive'].includes(report.status),'Tool result must be pass, fail or inconclusive.');
    assert(report.summary===undefined||typeof report.summary==='string'&&report.summary.length<=4000,'Tool summary must be text under 4,000 characters.');return {status:report.status,summary:report.summary||'',details:report.details||null};
  }
}
