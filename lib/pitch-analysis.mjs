import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {resolvedPitchSettings} from '../public/pitch-settings.mjs';
import {criteriaFor} from '../public/reviews.mjs';
import {projectReviewCriteria} from './review-checklists.mjs';
const script=fileURLToPath(new URL('../evaluators/pitch/analyze.py',import.meta.url));
const root=fileURLToPath(new URL('../',import.meta.url));
export const pitchSourceHash = createHash('sha256').update(await readFile(script)).digest('hex');
export async function analysisPython() { if(process.env.PITCH_PYTHON) return process.env.PITCH_PYTHON;const venv=path.join(root,'.venv-pitch','bin','python');try{await access(venv);return venv;}catch{return 'python3';} }
function execute(command,args,input,timeout=90000) {
  return new Promise((resolve,reject)=>{
    const child=execFile(command,args,{timeout,maxBuffer:16*1024*1024,env:{...process.env,PITCH_FFMPEG:process.env.PITCH_FFMPEG||'ffmpeg'}},(error,stdout,stderr)=>error?reject(new Error(error.killed?'Pitch analysis timed out.':`Pitch analysis could not run. Check Python, NumPy and FFmpeg. ${stderr.slice(-600)||error.message}`)):resolve(stdout));
    child.stdin.on('error',()=>{});child.stdin.end(input);
  });
}
export async function pitchDependencies() {
  try {const executable=await analysisPython();const output=await execute(executable,['-c',"import numpy,subprocess,os,json;subprocess.run([os.environ.get('PITCH_FFMPEG','ffmpeg'),'-version'],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,check=True);print(json.dumps({'numpy':numpy.__version__}))"],'',10000);return {ready:true,...JSON.parse(output),python:executable};}
  catch(error){return {ready:false,error:error.message};}
}
export function pitchPlan(project,job,criterionId,overrides={}) {
  const criterion=criteriaFor(job).find(c=>c.id===criterionId);
  if(!criterion||criterion.type!=='binary') throw Object.assign(new Error('Attach a Pass / Fail pitch criterion to this generation first.'),{status:400});
  const configured=projectReviewCriteria(project).find(c=>c.id===criterionId)?.evaluator || criterion.evaluator;
  if(!configured) throw Object.assign(new Error('Enable Pitch analysis on this project checklist criterion first.'),{status:400});
  const settings=resolvedPitchSettings({...configured,...overrides},job.draft);
  const key=createHash('sha256').update(JSON.stringify({assetId:job.assetId,criterionId,settings,sourceHash:pitchSourceHash})).digest('hex');
  return {settings,key};
}
export async function analyzePitch(file,settings) {
  const output=await execute(await analysisPython(),[script],JSON.stringify({...settings,path:file}));
  const report=JSON.parse(output);
  if(!['pass','fail','inconclusive','error'].includes(report.status)) throw new Error('Invalid pitch analysis response.');
  if(report.status==='error') throw new Error(report.error||'Pitch decoding failed.');
  return report;
}
