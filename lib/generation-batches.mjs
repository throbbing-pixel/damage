import {assert,validateDraft} from './domain.mjs';
import {resolvedPrompt} from '../public/variables.mjs';
import {isActivePrompt} from '../public/project-prompts.mjs';
import {preferredPromptSnapshot} from '../public/prompt-drafts.mjs';
export const generationSettingKeys=['provider','model','duration','ratio','resolution','audio','seed','seedMode','draftMode'];
export function generationBatchPlan(project,input) {
  const {allActive=false,count=1,maxRetries=0,retryOnError=false,settings={},drafts=[]}=input;
  assert(typeof allActive==='boolean' && typeof retryOnError==='boolean','Invalid generation options.');
  assert(Number.isInteger(count)&&count>=1&&count<=8,'Choose between 1 and 8 requests.');
  assert(!allActive||count===1,'Run all prompts allows only one request per prompt.');
  assert(Number.isInteger(maxRetries)&&maxRetries>=0&&maxRetries<=5,'Choose 0-5 retries.');
  assert(!retryOnError||maxRetries>=1,'Choose at least one retry when retry on error is enabled.');
  assert(settings&&typeof settings==='object'&&!Array.isArray(settings)&&Object.keys(settings).every(k=>generationSettingKeys.includes(k)),'Invalid generation settings.');
  assert(Array.isArray(drafts)&&drafts.length<=100&&drafts.every(d=>d&&typeof d.promptId==='string'&&d.draft)&&new Set(drafts.map(d=>d.promptId)).size===drafts.length,'Provide each prompt draft once.');
  const active=(project.prompts||[]).filter(isActivePrompt);
  let prompts;
  if(allActive) {
    assert(active.length>0&&active.length<=100,'Choose 1-100 active prompts.');
    assert(Array.isArray(input.promptIds)&&input.promptIds.length===active.length&&new Set(input.promptIds).size===active.length&&active.every(p=>input.promptIds.includes(p.id)),'Active prompts changed. Reopen Generate video to review the batch.',409);
    const selected=input.selectedPromptIds ?? input.promptIds;
    assert(Array.isArray(selected)&&selected.length>0&&selected.length<=active.length&&new Set(selected).size===selected.length&&selected.every(id=>active.some(p=>p.id===id)),'Select at least one active prompt to generate.');
    prompts=active.filter(p=>selected.includes(p.id));
  } else if(input.promptId) {
    const prompt=(project.prompts||[]).find(p=>p.id===input.promptId&&!p.deletedAt);assert(prompt,'Prompt not found.',404);prompts=[prompt];
  } else prompts=[null];
  assert(drafts.every(d=>prompts.some(p=>p?.id===d.promptId)),'A draft does not belong to this generation selection.');
  const entries=prompts.map(prompt=>{
    let source=prompt ? drafts.find(d=>d.promptId===prompt.id)?.draft || (input.draft?.promptId===prompt.id ? input.draft : preferredPromptSnapshot(prompt,project.jobs||[]).draft) : input.draft;
    assert(source,'This prompt has no content.');
    try {
      const draft=validateDraft({...source,...settings,...(prompt?{promptId:prompt.id,title:prompt.name,referenceMode:'asset-aliases'}:{})});
      assert(resolvedPrompt(draft).trim(),'Add prompt content before generating.');
      return {draft,count};
    } catch(error) {error.message=`${prompt?.name||source.title||'Current prompt'}: ${error.message}`;throw error;}
  });
  return {entries,allActive,maxRetries:retryOnError?maxRetries:0};
}
