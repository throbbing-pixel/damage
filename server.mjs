import { CustomTools } from './lib/custom-tools.mjs';
import { createPromptGroup, updatePromptGroup } from './lib/prompt-groups.mjs';
import { readStops, saveStop, onHold } from './lib/recording-stops.mjs';
import { generationSeeds, retrySeed, seededPayload } from './lib/generation-seeds.mjs';
import { takeInspectionState } from './public/generations.mjs';
import { observeUsage, pricePlan, syncUsage, updateCosts } from './lib/costs.mjs';
import {generationBatchPlan} from './lib/generation-batches.mjs';
import { pitchDefaults } from './public/pitch-settings.mjs';
import { audioWaveform } from './lib/audio-waveform.mjs';
import { analyzePitch, pitchPlan, pitchDependencies, pitchSourceHash } from './lib/pitch-analysis.mjs';
import { criteriaFor, reviewPatch, snapshotCriteria, validateCriteria, reviewDigest } from './public/reviews.mjs';
import { previewReviewChecklist, projectReviewCriteria, applyReviewFailure } from './lib/review-checklists.mjs';
import { revealInFinder, assertLocalFile } from './lib/reveal-file.mjs';
import { previewTemplateUpdates } from './lib/template-updates.mjs';
import http from 'node:http';
import { expandVariables, resolvedPrompt, instantiateTemplate, templateWithoutVariables } from './public/variables.mjs';
import { validateReferenceInputs } from './public/template-references.mjs';
import { agentContract, agentProjectContext, prepareAgentBatch, commitAgentBatch, agentBatchResult } from './lib/agent-api.mjs';
import { projectHumanAssetIds } from './lib/project-media.mjs';
import { runwayAdapter, runwayRatios } from './lib/runway.mjs';
import { higgsfieldAdapter } from './lib/higgsfield.mjs';
import { readFile, stat, writeFile, rename, chmod, mkdir } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Store } from './lib/store.mjs';
import { ElementLibrary } from './lib/element-library.mjs';
import { ElementStore } from './lib/elements.mjs';
import { EntityStore } from './lib/entities.mjs';
import { listHumanAssets } from './lib/library.mjs';
import { StorageManager } from './lib/storage.mjs';
import { ProjectBackups } from './lib/project-backups.mjs';
import { VideoHosting } from './lib/video-hosting.mjs';
import { checkDropbox } from './lib/dropbox.mjs';
import { assert, providers, defaultDraft, validateDraft, createPayload } from './lib/domain.mjs';
import { DAMAGE_HOST, DAMAGE_PORT, DAMAGE_URL, DAMAGE_INSTANCE } from './lib/identity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiBase = 'https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks';
const mimeTypes = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
async function body(req, limit = 2 * 1024 * 1024) {
  const parts = []; let size = 0;
  for await (const part of req) { size += part.length; assert(size <= limit, 'Upload is too large.', 413); parts.push(part); }
  return Buffer.concat(parts);
}
async function jsonBody(req,limit) { try { return JSON.parse((await body(req,limit)).toString()); } catch (e) { if (e.status) throw e; throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); } }
function json(res, value, code = 200) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
async function serveFile(req, res, file, mime, download) {
  const info = await stat(file);
  const headers = { 'Content-Type': mime, 'Content-Length': info.size, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(download)}`;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    assert(match && (match[1] || match[2]), 'Invalid range.', 416);
    const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
    assert(start <= end && start < info.size, 'Invalid range.', 416);
    res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${info.size}` });
    createReadStream(file, { start, end }).pipe(res);
  } else { res.writeHead(200, headers); createReadStream(file).pipe(res); }
}
function downloadedMediaType(bytes, header) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const tag = (start, end) => bytes.subarray(start, end).toString('ascii');
  if (tag(0, 4) === 'RIFF' && tag(8, 12) === 'WEBP') return 'image/webp';
  if (tag(0, 4) === 'RIFF' && tag(8, 12) === 'WAVE') return 'audio/wav';
  if (tag(4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))) return 'video/webm';
  if (tag(0, 3) === 'ID3' || (bytes.length > 1 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  const mime = (header || '').split(';')[0].trim().toLowerCase();
  return { 'image/jpg': 'image/jpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/mp3': 'audio/mpeg' }[mime] || mime;
}
export function createServer({ dataDir = path.join(here, 'data/projects'), apiKey = process.env.ARK_API_KEY || '', higgsfieldKey = process.env.HF_API_KEY || '', runwayKey = process.env.RUNWAYML_API_SECRET || '', envFile = path.join(here, '.env'), fetchImpl = fetch, revealFile = revealInFinder, pitchRunner = analyzePitch, pitchScanInterval = 5000, generationRetryInterval = 5000, retryDelayMs = 5000 } = {}) {
  const customTools = new CustomTools(dataDir, fetchImpl);
  const store = new Store(dataDir); let mutation = Promise.resolve();
  const runway = runwayAdapter(() => runwayKey, fetchImpl);
  const higgsfield = higgsfieldAdapter(() => higgsfieldKey, fetchImpl);
  const hosting = new VideoHosting(dataDir, fetchImpl);
  const entities = new EntityStore(dataDir);
  const elements = new ElementStore(dataDir);
  const elementLibrary = new ElementLibrary(dataDir);
  const storage = new StorageManager(dataDir,envFile,fetchImpl);
  const backups = new ProjectBackups(store,elementLibrary,storage);
  let transfer=null;
  async function transferring(kind,fn) {
    transfer={kind,files:0,bytes:0};
    try {return await fn((bytes)=>{transfer.files++; transfer.bytes+=bytes;});}
    finally {transfer=null;}
  }
  async function backupVideo(project,asset) {
    try { await backups.video(project,asset); }
    catch { console.error('Could not save the video backup status. Local media retained.'); }
  }
  let library = [];
  async function humanLibrary() {
    let source = ''; try { source = await readFile(envFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    library = await listHumanAssets(parseEnv(source), fetchImpl); return library;
  }
  async function elementSource(source) {
    assert(source && ['local', 'human'].includes(source.type), 'Choose an element asset.');
    if (source.type === 'local') {
      const owner = await store.get(source.projectId), asset = owner.assets.find(a => a.id === source.assetId);
      assert(asset?.mime.startsWith('image/'), 'Choose an image asset.');
      return { type: 'local', projectId: owner.id, assetId: asset.id, name: asset.name, mediaType: 'Image' };
    }
    const asset = (await humanLibrary()).find(a => a.Id === source.assetId && a.Status === 'Active');
    assert(asset && ['Image', 'Video', 'Audio'].includes(asset.AssetType), 'Choose an active Real Human asset.');
    return { type: 'human', assetId: asset.Id, name: asset.Name || asset.Id, mediaType: asset.AssetType };
  }
  async function elementMaterial(source) {
    if (source === null) return null;
    assert(source && ['local', 'human'].includes(source.type), 'Choose a project or Real Human asset.');
    if (source.type === 'local') {
      const owner = await store.get(source.projectId), asset = owner.assets.find(a => a.id === source.assetId);
      assert(asset, 'Asset not found.', 404);
      return { name: asset.name, mime: asset.mime, bytes: await readFile(store.assetPath(owner, asset)), source: { type: 'local', projectId: owner.id, assetId: asset.id } };
    }
    const asset = (await humanLibrary()).find(a => a.Id === source.assetId && a.Status === 'Active');
    assert(asset?.URL, 'This Real Human asset has no downloadable preview. Refresh the library.');
    const target = new URL(asset.URL);
    assert(target.protocol === 'https:' && /\.(volces\.com|byteplus\.com|bytepluses\.com)$/.test(target.hostname), 'Unsupported asset preview host.');
    const response = await fetchImpl(target, { redirect: 'error', signal: AbortSignal.timeout(120000) });
    assert(response.ok, 'Could not back up the Real Human asset.', 502);
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; assert(size <= 100 * 1024 * 1024, 'Asset exceeds 100 MB.'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    const mime = downloadedMediaType(bytes, response.headers.get('content-type'));
    return { name: asset.Name || asset.Id, mime, bytes, source: { type: 'human', assetId: asset.Id, mediaType: asset.AssetType } };
  }
  async function backupElement(element, force = false) {
    const destination=await storage.forRole('elements');
    return { ...element, backup: await elementLibrary.backup(element.id, destination, fetchImpl, force) };
  }
  async function templateMedia(project, draft, key, checkpoint = true) {
    assert(typeof key === 'string' && key.length <= 300, 'Choose an available reference asset.');
    const colon = key.indexOf(':'), type = key.slice(0, colon), id = key.slice(colon + 1);
    if (type === 'local') {
      const asset = project.assets.find(a => a.id === id); assert(asset, 'This asset is no longer in this project.');
      return { source: 'local', sourceProjectId: project.id, assetId: asset.id, name: asset.name, mediaType: asset.mime.startsWith('video/') ? 'Video' : asset.mime.startsWith('audio/') ? 'Audio' : 'Image' };
    }
    if (type === 'human') {
      const allowed = projectHumanAssetIds(project, await elementLibrary.list());
      assert(allowed.has(id) || draft.assetAliases.some(a => a.source === 'human' && a.assetId === id), 'Import this Real Human asset into this project first.');
      const asset = (await humanLibrary()).find(a => a.Id === id && a.Status === 'Active'); assert(asset, 'This Real Human asset is no longer active.');
      return { source: 'human', assetId: asset.Id, name: asset.Name || asset.Id, mediaType: asset.AssetType };
    }
    assert(type === 'element', 'Choose a project asset, Real Human asset or element.');
    const element = await elementLibrary.get(id);
    assert(element.projectId === project.id || (!element.projectId && element.asset?.source?.projectId === project.id) || draft.assetAliases.some(a => a.elementId === id), 'Choose an element from this project.');
    assert(element.asset, 'Assign media to the selected element first.');
    const frozen = checkpoint ? await elementLibrary.checkpoint(id, element.versionId, element.configId) : element;
    return { source: 'element', assetId: frozen.asset.id, name: frozen.asset.name, mediaType: frozen.asset.mime.startsWith('video/') ? 'Video' : frozen.asset.mime.startsWith('audio/') ? 'Audio' : 'Image', elementId: frozen.id, elementVersionId: frozen.versionId, elementVersion: frozen.version, elementConfigId: frozen.configId, elementReferenceId: frozen.referenceId, elementTitle: frozen.name, elementAssetSource: frozen.asset.source?.type || null };
  }
  async function payloadFor(draft, project, hostVideos = true) {
    expandVariables(draft); // Validate variables before uploads or other provider work.
    if (draft.provider === 'runway') assert(!(draft.assetAliases || []).some(a => a.source === 'human' || a.elementAssetSource === 'human'), 'BytePlus Real Human references cannot be used through Runway. Choose a local first-frame image.');
    if (draft.provider === 'higgsfield') assert(!(draft.assetAliases || []).some(a => a.source === 'human' || a.elementAssetSource === 'human'), 'BytePlus Real Human references cannot be used through Higgsfield. Choose local reference media.');
    const assets = project.assets.map(asset => ({ ...asset }));
    let humans;
    for (const alias of draft.assetAliases || []) {
      if (alias.source === 'element') {
        const version = await elementLibrary.get(alias.elementId, alias.elementVersionId);
        assert((version.asset?.id || '') === alias.assetId, 'Element asset/version mismatch.');
        if (!version.asset) continue;
        const asset = { ...version.asset, id: alias.assetId, elementId: version.id, elementVersionId: version.versionId };
        if (asset.source?.type === 'human') {
          assert(draft.provider !== 'runway', 'BytePlus Real Human references cannot be used through Runway. Choose a local first-frame image.');
          humans ||= await humanLibrary();
          const human = humans.find(a => a.Id === asset.source.assetId && a.Status === 'Active');
          assert(human && human.AssetType === asset.source.mediaType, 'This Real Human element is no longer authorized.');
          asset.uri = 'asset://' + human.Id;
        }
        if (!assets.some(a => a.id === asset.id)) assets.push(asset);
      } else if (alias.source === 'human') {
        humans ||= await humanLibrary();
        const asset = humans.find(a => a.Id === alias.assetId && a.Status === 'Active');
        assert(asset && asset.AssetType === alias.mediaType, 'A Real Human asset is unavailable or its type changed. Refresh the library.');
        if (!assets.some(a => a.id === alias.assetId)) assets.push({ id: asset.Id, name: asset.Name || asset.Id, mime: { Image: 'image/png', Video: 'video/mp4', Audio: 'audio/mpeg' }[asset.AssetType], uri: 'asset://' + asset.Id, size: 0 });
      } else if (alias.sourceProjectId && alias.sourceProjectId !== project.id) {
        const owner = await store.get(alias.sourceProjectId), asset = owner.assets.find(a => a.id === alias.assetId);
        assert(asset, 'A shared element asset is missing.');
        if (!assets.some(a => a.id === asset.id)) assets.push({ ...asset, sourceProjectId: owner.id });
      }
    }
    const readAsset = async a => readFile(a.elementId ? (await elementLibrary.assetPath(a.elementId, a.elementVersionId)).file : store.assetPath(a.sourceProjectId ? await store.get(a.sourceProjectId) : project, a));
    if (draft.provider === 'runway') {
      if (draft.model === 'seedance2_5') {
        const selected = draft.references.map(id => assets.find(a => a.id === id));
        assert(selected.every(a => a && ['image/png','image/jpeg','image/webp','video/mp4','video/webm','audio/wav','audio/mpeg'].includes(a.mime) && !a.uri?.startsWith('asset://')), 'Runway Seedance references must be local image, video or audio files.');
        for (const asset of selected) {
          assert(asset.size > 0 && asset.size <= 100 * 1024 * 1024, 'Runway references must be between 1 byte and 100 MB.');
          asset.uri = 'https://pending.invalid/reference';
        }
        const neutral = await createPayload(draft, assets, readAsset);
        const ratios = {
          '480p': {'16:9':'854:480','9:16':'480:854','1:1':'640:640','4:3':'752:560','3:4':'560:752','21:9':'992:432'},
          '720p': {'16:9':'1280:720','9:16':'720:1280','1:1':'960:960','4:3':'1112:834','3:4':'834:1112','21:9':'1470:630'},
          '1080p': {'16:9':'1920:1080','9:16':'1080:1920','1:1':'1440:1440','4:3':'1664:1248','3:4':'1248:1664','21:9':'2206:946'}
        };
        const payload = { model: draft.model, promptText: neutral.content[0].text, duration: draft.duration, ratio: ratios[draft.resolution][draft.ratio], audio: draft.audio, ...(draft.seed === -1 ? {} : { seed: draft.seed }) };
        for (const asset of selected) {
          const type = asset.mime.split('/')[0];
          const key = {image:'references',video:'referenceVideos',audio:'referenceAudio'}[type];
          let uri = 'runway://preview';
          if (hostVideos) {
            const bytes = await readAsset(asset);
            const data = `data:${asset.mime};base64,${bytes.toString('base64')}`;
            uri = data.length <= 5 * 1024 * 1024 ? data : await runway.upload(asset, bytes);
          }
          (payload[key] ||= []).push({ ...(type === 'image' ? {} : { type }), uri });
        }
        return payload;
      }
      if (draft.model === 'kling_4') {
        assert(draft.references.length === 0, 'Kling 4.0 currently supports text-to-video in DAMAGE. Remove media references.');
        const neutral = await createPayload(draft, assets, readAsset);
        const ratios = draft.resolution === '1080p'
          ? {'16:9':'1920:1080','9:16':'1080:1920','1:1':'1440:1440','21:9':'2200:940'}
          : {'16:9':'1280:720','9:16':'720:1280','1:1':'940:940','21:9':'1460:624'};
        return { model: draft.model, promptText: neutral.content[0].text, duration: draft.duration, ratio: ratios[draft.ratio] };
      }
      const selected=draft.references.map(id=>assets.find(a=>a.id===id));
      assert(selected.every(a=>a&&['image/png','image/jpeg','image/webp'].includes(a.mime)&&!a.uri?.startsWith('asset://')), 'Runway supports one local PNG, JPEG or WebP first-frame image; audio, video and Real Human references are not supported by these models.');
      assert(selected.length<=1,'Runway supports one first-frame image.');
      assert(draft.model!=='gen4_turbo'||selected.length===1,'Gen-4 Turbo requires a first-frame image.');
      assert(selected.length || ['16:9','9:16'].includes(draft.ratio),'Runway text-to-video supports 16:9 or 9:16. Attach a first-frame image for other ratios.');
      const neutral=await createPayload(draft,assets,readAsset);
      const promptText=neutral.content[0].text.replace(/@Image 1/g,'the first-frame image');
      assert(promptText.length<=1000,'Runway prompts must be 1,000 characters or fewer after expanding sections and variables.');
      for(const asset of selected) assert(asset.size>=512&&asset.size<=200*1024*1024,'Runway images must be between 512 bytes and 200 MB.');
      return {model:draft.model,promptText,duration:draft.duration,ratio:runwayRatios[draft.ratio],...(draft.seed===-1?{}:{seed:draft.seed}),...(selected.length?{promptImage:hostVideos?await runway.upload(selected[0],await readAsset(selected[0])):'runway://preview'}:{})};
    }
    if (draft.provider === 'higgsfield') {
      const selected = draft.references.map(id => assets.find(a => a.id === id));
      assert(!selected.some(a => a?.uri?.startsWith('asset://')), 'BytePlus Real Human assets cannot be used through Higgsfield.');
      for (const asset of selected) if (asset && !asset.uri) asset.uri = 'https://pending.invalid/reference';
      const neutral = await createPayload(draft, assets, readAsset);
      const input = { model: draft.model + (selected.length ? '/reference-to-video' : '/text-to-video'), prompt: neutral.content[0].text, duration: draft.duration, resolution: draft.resolution, aspect_ratio: draft.ratio, generate_audio: draft.audio, output_format: 'mp4' };
      for (const type of ['image', 'video', 'audio']) {
        const refs = selected.filter(a => a.mime.startsWith(type + '/'));
        if (refs.length) input[type + '_urls'] = await Promise.all(refs.map(async asset => hostVideos ? higgsfield.upload(asset, await readAsset(asset)) : 'https://pending.invalid/reference'));
      }
      return input;
    }
    const localMedia = assets.filter(a => draft.references.includes(a.id) && /^(video|audio)\//.test(a.mime) && !a.uri);
    // Validate all references before uploading any media; previews never upload.
    for (const asset of localMedia) {
      assert(['video/mp4', 'audio/wav', 'audio/mpeg'].includes(asset.mime), 'BytePlus local references must be MP4 video or WAV/MP3 audio.');
      asset.uri = 'https://pending.invalid/reference';
    }
    const payload = await createPayload(draft, assets, readAsset);
    if (hostVideos && localMedia.length) {
      const destination=await storage.forRole('references');
      assert(destination?.link,'Set a reference host in Storage before sending audio or video to BytePlus.');
      for (const asset of localMedia) {
        const type = asset.mime.split('/')[0], key = type + '_url';
        const selected = draft.references.map(id => assets.find(a => a.id === id)).filter(a => a.mime.startsWith(type + '/'));
        payload.content.filter(item => item.type === key)[selected.indexOf(asset)][key].url = await hosting.url(destination, asset.sourceProjectId || project.id, asset, () => readAsset(asset));
      }
    }
    return payload;
  }
  async function modelArkRequest(suffix = '', payload) {
    assert(apiKey, 'Add ARK_API_KEY to .env and restart Damage to connect the current video service.', 503);
    const response = await fetchImpl(apiBase + suffix, { method: payload ? 'POST' : 'GET', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(60000) });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error?.message || 'The video service request failed.'), {status:502,submissionRejected:Boolean(payload)&&[400,401,402,403,404,405,410,413,415,422,429].includes(response.status)});
    return data;
  }
  const adapters = new Map([['modelark', {
    get connected() { return Boolean(apiKey); },
    submit: payload => modelArkRequest('', payload),
    retrieve: taskId => modelArkRequest('/' + encodeURIComponent(taskId)),
  }], ['higgsfield', higgsfield], ['runway', runway]]);
  function adapterFor(providerId = 'modelark') {
    const adapter = adapters.get(providerId);
    assert(adapter, 'This project uses a video service that is not available in this version of Damage.', 400);
    return adapter;
  }
  function scheduleSubmission(projectId, job, payload) {
    void (async () => {
      let patch;
      try {
        const result = await adapterFor(job.provider).submit(structuredClone(payload),job);
        assert(typeof result.id === 'string' && result.id, 'The video service did not return a task ID.', 502);
        patch = { providerId: result.id, status: 'queued' };
      } catch (error) { patch = error.submissionRejected ? {status:'failed',error:error.message} : { status: 'submission_unknown', error: `${error.message} Check the provider console before submitting again.` }; }
      const work = mutation.then(async () => {
        const latest = await store.get(projectId);
        Object.assign(latest.jobs.find(item => item.id === job.id), patch);
        await store.save(latest);
      });
      mutation = work.catch(() => {});
      await work;
    })().catch(error => console.error('Could not persist generation submission:', error));
  }
  async function createGenerationRetry(project,source,automatic,reviewRetry = false,newSeed = false) {
    const existing = project.jobs.find(j => j.retryOfJobId === source.id);
    if (existing) return existing;
    const { draft, selection: seedSelection } = retrySeed(source, newSeed), provider = source.provider || draft.provider || 'modelark';
    assert(adapterFor(provider).connected, 'Connect the selected video service before rerunning.', 503);
    const preview = draft.provider === 'runway' ? await payloadFor(draft,project,false) : null;
    const [cost] = pricePlan(project, [{draft,count:1,video:Boolean(preview?.referenceVideos?.length)}],
      automatic ? source.retryPolicy.maxRetries - (source.retryAttempt || 0) - 1 : 0, source.id);
    let payload;
    if (source.sourceDraftJobId) {
      const original = project.jobs.find(j => j.id === source.sourceDraftJobId);
      assert(original?.providerId && Date.now() < Date.parse(original.createdAt) + 7*86400000, 'The source draft has expired. Generate a new 480p draft before rendering a final.');
      payload = {model:draft.model,content:[{type:'draft_task',draft_task:{id:original.providerId}}],resolution:'1080p',output_format:'mp4',watermark:false};
    } else payload = await payloadFor(draft,project);
    draft.resolvedPrompt = resolvedPrompt(draft); draft.submittedPrompt = payload.promptText || payload.prompt || payload.content?.[0]?.text || source.draft.submittedPrompt || '';
    const job = {id:randomUUID(),cost,status:'submitting',provider,reviewCriteria:snapshotCriteria(projectReviewCriteria(project),draft),draft,seedSelection,retryOfJobId:source.id,retryReason:reviewRetry ? ['Failed overall review', ...reviewDigest(source).fail, source.notes].filter(Boolean).join(' · ').slice(0,20000) : source.error || (newSeed ? 'Manual rerun with new seed' : 'Manual rerun with original seed'),batchId:source.batchId,...(source.sourceDraftJobId?{sourceDraftJobId:source.sourceDraftJobId}:{}),...(automatic?{retryPolicy:structuredClone(source.retryPolicy),retryAttempt:(source.retryAttempt||0)+1,automaticRetry:true,retryRootJobId:source.retryRootJobId||source.id,batchId:source.batchId}:{}),createdAt:new Date().toISOString()};
    source.retryJobId = job.id; source.retriedAt = job.createdAt; delete source.nextRetryAt; delete source.autoRetryError;
    project.jobs.unshift(job); await store.save(project); scheduleSubmission(project.id,job,payload); return job;
  }
  async function downloadGeneration(url) {
    const target = new URL(url); assert(target.protocol === 'https:', 'Invalid output URL.');
    const response = await fetchImpl(target,{signal:AbortSignal.timeout(120000)});
    assert(response.ok,'Could not download the generated video.');
    assert(Number(response.headers.get('content-length')||0)<=100*1024*1024,'Generated video exceeds the 100 MB import limit.');
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;assert(size<=100*1024*1024,'Generated video exceeds the 100 MB import limit.');chunks.push(chunk);}
    return Buffer.concat(chunks);
  }
  let scanningRetries = false;
  async function scanGenerationRetries() {
    if(scanningRetries)return;scanningRetries=true;
    try {
      for(const snapshot of await store.list()) {
        for(const original of snapshot.jobs.filter(j=>j.retryPolicy?.maxRetries>0 && !j.assetId && !j.retryJobId)) {
          try {
            if(original.providerId && ['queued','running','download_pending','succeeded'].includes(original.status)) {
              const result = await adapterFor(original.provider||original.draft.provider).retrieve(original.providerId);
              let bytes,downloadError;
              if(result.status==='succeeded' && result.content?.video_url) try{bytes=await downloadGeneration(result.content.video_url);}catch(error){downloadError=error.message;}
              await mutatePitch(async()=>{
                const latest=await store.get(snapshot.id),job=latest.jobs.find(j=>j.id===original.id);
                if(!job||job.assetId||job.retryJobId||!['queued','running','download_pending','succeeded'].includes(job.status))return;
                observeUsage(job,result);
                job.status=downloadError?'download_pending':result.status;job.error=downloadError||result.error?.message||'';
                if(bytes){const asset=await store.addAsset(latest,{name:(job.draft.title||'Untitled take')+'.mp4',mime:'video/mp4',bytes,tags:job.draft.tags||[],generation:{...job.draft,providerId:job.providerId}});job.assetId=asset.id;}
                await store.save(latest);
                if (job.assetId) await backupVideo(latest,latest.assets.find(a=>a.id===job.assetId));
              });
            }
            await mutatePitch(async()=>{
              const latest=await store.get(snapshot.id),job=latest.jobs.find(j=>j.id===original.id);
              if(!job||job.status!=='failed'||job.assetId||job.retryJobId||job.autoRetryError||(job.retryAttempt||0)>=job.retryPolicy.maxRetries||latest.jobs.some(j=>j.retryOfJobId===job.id))return;
              if (onHold(await readStops(store.dir(latest.id)))) return;
              if(!job.nextRetryAt){job.nextRetryAt=new Date(Date.now()+Math.min(60000,retryDelayMs*2**(job.retryAttempt||0))).toISOString();await store.save(latest);}
              if(Date.now()<Date.parse(job.nextRetryAt))return;
              try {await createGenerationRetry(latest,job,true);} catch(error) {job.autoRetryError=error.message;await store.save(latest);}
            });
          } catch(error) {console.error('Generation retry status:',error.message);}
        }
      }
    } catch(error) {console.error('Generation retry scheduling:',error.message);} finally {scanningRetries=false;}
  }
  let pitchQueue = Promise.resolve();
  const scheduledPitch = new Set();
  function mutatePitch(work) { const pending = mutation.then(work); mutation = pending.catch(() => {}); return pending; }
  function pitchReportPath(projectId, runId) { return path.join(store.dir(projectId), 'analysis-reports', runId + '.json'); }
  function schedulePitch(projectId, runId) {
    const identity = projectId + ':' + runId;
    if (scheduledPitch.has(identity)) return;
    scheduledPitch.add(identity);
    pitchQueue = pitchQueue.then(async () => {
      let run, file;
      try {
        await mutatePitch(async () => {
          const latest = await store.get(projectId), job = latest.jobs.find(j => (j.pitchAnalyses || []).some(r => r.id === runId));
          run = job?.pitchAnalyses.find(r => r.id === runId);
          if (!run || !['queued','running'].includes(run.status)) { run = null; return; }
          run.evaluator ||= 'pitch'; run.version ||= '1';
          const asset = latest.assets.find(a => a.id === run.assetId);
          assert(asset && asset.id === job.assetId, 'Generation media changed before analysis.');
          file = store.assetPath(latest, asset); run.status = 'running'; if (run.evaluator === 'pitch') run.sourceHash = pitchSourceHash; run.startedAt = new Date().toISOString();
          await store.save(latest);
        });
        if (!run) return;
        const report = run.evaluator === 'pitch' ? await pitchRunner(file, run.settings) : await customTools.run(file, run);
        assert(['pass','fail','inconclusive'].includes(report.status), 'Invalid analysis result.');
        const complete = { ...report, analysisId: run.id, criterionId: run.criterionId, assetId: run.assetId, projectId, jobId: run.jobId, evaluator: run.evaluator, version: run.version, sourceHash: run.sourceHash, settings: run.settings };
        const reportPath = pitchReportPath(projectId, run.id);
        await mkdir(path.dirname(reportPath), { recursive: true });
        await writeFile(reportPath + '.tmp', JSON.stringify(complete)); await rename(reportPath + '.tmp', reportPath);
        await mutatePitch(async () => {
          const latest = await store.get(projectId), job = latest.jobs.find(j => (j.pitchAnalyses || []).some(r => r.id === runId));
          const saved = job?.pitchAnalyses.find(r => r.id === runId); if (!saved) return;
          const { frames, spectralChecks, details, ...summary } = report;
          Object.assign(saved, summary, { finishedAt: new Date().toISOString() });
          if (report.status === 'fail') applyReviewFailure(latest, job, run.criterionId);
          for (const criterion of criteriaFor(job).filter(c=>c.octaveOf===run.criterionId)) applyReviewFailure(latest,job,criterion.id);
          await store.save(latest);
        });
      } catch (error) {
        await mutatePitch(async () => {
          const latest = await store.get(projectId), job = latest.jobs.find(j => (j.pitchAnalyses || []).some(r => r.id === runId));
          const saved = job?.pitchAnalyses.find(r => r.id === runId);
          if (saved) { Object.assign(saved, { status: 'error', error: error.message, finishedAt: new Date().toISOString() }); await store.save(latest); }
        }).catch(error => console.error('Could not save pitch error:', error));
      }
    }).finally(() => scheduledPitch.delete(identity));
  }
  async function queuePitch(project, job, criterionId, overrides = {}, automatic = false) {
    assert(job.status === 'succeeded' && job.assetId, 'Choose a completed generation with local video.');
    const asset = project.assets.find(a => a.id === job.assetId);
    assert(asset?.mime.startsWith('video/'), 'This generation has no local video.');
    let plan;
    try { const evaluator = projectReviewCriteria(project).find(c => c.id === criterionId)?.evaluator || criteriaFor(job).find(c => c.id === criterionId)?.evaluator; plan = evaluator?.id && evaluator.id !== 'pitch' ? await customTools.plan(project, job, criterionId) : pitchPlan(project, job, criterionId, overrides); }
    catch (error) {
      if (!automatic) throw error;
      job.pitchSetupErrors ||= {}; if (job.pitchSetupErrors[criterionId] !== error.message) { job.pitchSetupErrors[criterionId] = error.message; await store.save(project); } return null;
    }
    const existing = (job.pitchAnalyses || []).find(r => r.key === plan.key && (automatic || ['queued','running'].includes(r.status)));
    if (existing) { if (['queued','running'].includes(existing.status)) schedulePitch(project.id, existing.id); return existing; }
    const run = { id: randomUUID(), projectId: project.id, jobId: job.id, criterionId, assetId: asset.id, evaluator: 'pitch', version: '1', sourceHash: pitchSourceHash, ...plan, automatic, status: 'queued', createdAt: new Date().toISOString() };
    job.pitchAnalyses ||= []; job.pitchAnalyses.unshift(run);
    if (job.pitchSetupErrors) delete job.pitchSetupErrors[criterionId];
    await store.save(project); schedulePitch(project.id, run.id); return run;
  }
  let scanningPitch = false;
  async function scanPitch() {
    if (scanningPitch) return; scanningPitch = true;
    try {
      for (const summary of await store.list()) await mutatePitch(async () => {
        const project = await store.get(summary.id);
        for (const job of project.jobs) {
          for (const run of job.pitchAnalyses || []) if (['queued','running'].includes(run.status)) schedulePitch(project.id, run.id);
          if (job.status !== 'succeeded' || !job.assetId) continue;
          for (const criterion of projectReviewCriteria(project).filter(c => c.evaluator?.automatic)) {
            if (!job.createdAt || !project.pitchAutomaticSince?.[criterion.id] || job.createdAt < project.pitchAutomaticSince[criterion.id] || !criteriaFor(job).some(c => c.id === criterion.id)) continue;
            try { await queuePitch(project, job, criterion.id, {}, true); }
            catch (error) {
              job.pitchSetupErrors ||= {};
              if (job.pitchSetupErrors[criterion.id] !== error.message) { job.pitchSetupErrors[criterion.id] = error.message; await store.save(project); }
            }
          }
        }
      });
    } catch (error) { console.error('Pitch scheduling:', error.message); }
    finally { scanningPitch = false; }
  }
  async function route(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'api' && parts[1] === 'agent' && parts[2] === 'v1') {
      if (parts.length === 3 && req.method === 'GET') return json(res, agentContract);
      if (parts[3] === 'projects' && parts.length === 4 && req.method === 'GET') return json(res, { apiVersion: '1.0', projects: (await store.list()).map(p => ({ id: p.id, name: p.name, promptCount: (p.prompts || []).filter(x => !x.deletedAt).length, templateCount: (p.templates || []).filter(v => !v.deletedAt).length })) });
      if (parts[3] === 'projects' && parts[4]) {
        const project = await store.get(parts[4]);
        if (parts.length === 5 && req.method === 'GET') return json(res, agentProjectContext(project, await elementLibrary.list()));
        if (parts[5] === 'prompt-batches' && parts.length === 6 && req.method === 'POST') {
          const input = await jsonBody(req);
          const prepared = await prepareAgentBatch(project, input, { resolveMedia: templateMedia, validatePayload: (draft, owner) => payloadFor(draft, owner, false) });
          if (prepared.existing) return json(res, agentBatchResult(project, prepared.existing, true));
          if (prepared.errors.length) return json(res, { apiVersion: '1.0', valid: false, dryRun: input.dryRun !== false, errors: prepared.errors, warnings: prepared.warnings, items: prepared.previews }, 422);
          if (input.dryRun !== false) return json(res, { apiVersion: '1.0', valid: true, dryRun: true, previewToken: prepared.previewToken, templateVersionId: prepared.version.id, warnings: prepared.warnings, items: prepared.previews });
          assert(input.previewToken === prepared.previewToken, 'Preview this exact plan first. The preview token is missing or its template/assets changed.', 409);
          const frozen = [];
          for (const draft of prepared.drafts) frozen.push(await elementLibrary.snapshots(draft));
          const result = commitAgentBatch(project, input, prepared, frozen);
          await store.save(project); return json(res, result, 201);
        }
      }
      assert(false, 'Agent endpoint not found.', 404);
    }
    if (parts[0] === 'api' && parts[1] === 'element-library') {
      const id = parts[2];
      if (req.method === 'GET') {
        if (!id) {
          const all = await elementLibrary.list(), projectId = url.searchParams.get('projectId');
          if (!projectId) return json(res, all);
          await store.get(projectId);
          const owners = await store.list();
          return json(res, all.filter(element => {
            const inferred = element.projectId || element.asset?.source?.projectId || owners.find(owner => [owner.draft, ...(owner.jobs || []).map(j => j.draft)].some(draft => (draft?.assetAliases || []).some(alias => alias.elementId === element.id || (element.asset?.source?.type === 'human' && alias.source === 'human' && alias.assetId === element.asset.source.assetId))))?.id;
            return inferred === projectId;
          }));
        }
        if (parts[3] === 'versions') return json(res, await elementLibrary.versions(id));
        if (parts[3] === 'asset') {
          const { version, file } = await elementLibrary.assetPath(id, url.searchParams.get('version'));
          // Working versions can replace their media without changing version ID.
          res.setHeader('Cache-Control', 'no-store');
          return serveFile(req, res, file, version.asset.mime, url.searchParams.has('download') ? version.asset.name : null);
        }
        return json(res, await elementLibrary.get(id, url.searchParams.get('version')));
      }
      if (req.method === 'POST' && parts[3] === 'reveal' && parts.length === 4) {
        const { file } = await elementLibrary.assetPath(id, url.searchParams.get('version'));
        await assertLocalFile(file); await revealFile(file); return json(res, { revealed: true });
      }
      if (req.method === 'POST' && parts[3] === 'use') { const value = await jsonBody(req); return json(res, await backupElement(await elementLibrary.checkpoint(id, value.versionId, value.configId))); }
      if (req.method === 'POST' && parts[3] === 'backup') return json(res, await backupElement(await elementLibrary.get(id), true));
      if (req.method === 'POST' && parts[3] === 'copy') return json(res, await backupElement(await elementLibrary.copy(id, (await jsonBody(req)).versionId)), 201);
      if ((req.method === 'POST' && !id) || (req.method === 'PATCH' && id)) {
        const value = await jsonBody(req);
        if (value.projectId) await store.get(value.projectId);
        const material = Object.hasOwn(value, 'source') ? await elementMaterial(value.source) : undefined;
        return json(res, await backupElement(await elementLibrary.save(value, id, material)), id ? 200 : 201);
      }
    }
    if (parts[0] === 'api' && parts[1] === 'elements') {
      if (req.method === 'GET') return json(res, await elements.list());
      if (req.method === 'POST' || req.method === 'PATCH') {
        const value = await jsonBody(req);
        if (value.scope === 'project') await store.get(value.projectId);
        value.source = await elementSource(value.source);
        return json(res, await elements.save(value, parts[2]), req.method === 'POST' ? 201 : 200);
      }
    }
    if (parts[0] === 'api' && parts[1] === 'entities') {
      if (req.method === 'PATCH' && parts[2]) return json(res, await entities.favorite(parts[2], (await jsonBody(req)).favorite));
      if (req.method === 'GET') return json(res, await entities.list());
      if (req.method === 'POST') {
        const value = await jsonBody(req);
        if (value.scope === 'project') await store.get(value.projectId);
        return json(res, await entities.save(value, parts[2]), parts[2] ? 200 : 201);
      }
    }
    if (url.pathname === '/api/storage') {
      if (req.method==='GET') return json(res,await storage.describe());
      if (req.method==='PATCH') return json(res,await storage.save(await jsonBody(req)));
    }
    if (url.pathname==='/api/storage/check' && req.method==='POST') {
      const {id}=await jsonBody(req);
      const provider=storage.open(id,await storage.settings());
      return json(res,await provider.check());
    }
    if (url.pathname==='/api/storage/progress' && req.method==='GET') return json(res,{transfer});
    if (url.pathname==='/api/storage/backups' && req.method==='GET') return json(res,await backups.receipts());
    if (url.pathname==='/api/storage/restore' && req.method==='POST') {
      const input=await jsonBody(req);
      return json(res,await transferring('restore',report=>backups.restore(input,report)),201);
    }
    if (url.pathname === '/api/dropbox/authorize' && req.method === 'POST') {
      const settings = parseEnv(await readFile(envFile, 'utf8'));
      assert(settings.DROPBOX_APP_KEY && settings.DROPBOX_APP_SECRET, 'Save your Dropbox app key and app secret first.', 400);
      const target = new URL('https://www.dropbox.com/oauth2/authorize');
      target.search = new URLSearchParams({ client_id: settings.DROPBOX_APP_KEY, response_type: 'code', token_access_type: 'offline' }).toString();
      return json(res, { url: target.href });
    }
    if (url.pathname === '/api/dropbox/exchange' && req.method === 'POST') {
      const { code } = await jsonBody(req);
      assert(typeof code === 'string' && code.trim() && code.length < 4096, 'Paste the authorization code from Dropbox.', 400);
      const source = await readFile(envFile, 'utf8'), settings = parseEnv(source);
      assert(settings.DROPBOX_APP_KEY && settings.DROPBOX_APP_SECRET, 'Save your Dropbox app key and app secret first.', 400);
      const response = await fetchImpl('https://api.dropboxapi.com/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: code.trim(), grant_type: 'authorization_code', client_id: settings.DROPBOX_APP_KEY, client_secret: settings.DROPBOX_APP_SECRET }), signal: AbortSignal.timeout(20000) });
      const result = await response.json();
      assert(response.ok && result.refresh_token && result.access_token, 'Dropbox could not exchange the code. Get a fresh code and try again.', 400);
      for (const value of [result.refresh_token, result.access_token]) assert(typeof value === 'string' && !/[\r\n"'\\\x00]/.test(value), 'Dropbox returned an invalid token.', 502);
      const keys = ['DROPBOX_ACCESS_TOKEN', 'DROPBOX_REFRESH_TOKEN'];
      const lines = source.split('\n').filter(line => !keys.some(key => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(line)));
      const content = lines.join('\n').trimEnd() + `\nDROPBOX_ACCESS_TOKEN="${result.access_token}"\nDROPBOX_REFRESH_TOKEN="${result.refresh_token}"\n`;
      const temporary = envFile + '.' + randomUUID() + '.tmp';
      await writeFile(temporary, content, { mode: 0o600 }); await chmod(temporary, 0o600); await rename(temporary, envFile);
      return json(res, { saved: true });
    }
    if (url.pathname === '/api/dropbox/check' && req.method === 'POST') return json(res, await checkDropbox(parseEnv(await readFile(envFile, 'utf8')), fetchImpl));
    if (url.pathname === '/api/library' && req.method === 'GET') {
      const projectId = url.searchParams.get('projectId');
      const allowed = projectId ? projectHumanAssetIds(await store.get(projectId), await elementLibrary.list()) : null;
      if (allowed && !allowed.size) return json(res, []);
      await humanLibrary();
      return json(res, library.filter(a => !allowed || allowed.has(a.Id)).map(a => ({ id: a.Id, name: a.Name || a.Id, type: a.AssetType, status: a.Status, preview: `/api/library/${encodeURIComponent(a.Id)}/preview` })));
    }
    if (parts[0] === 'api' && parts[1] === 'library' && parts[3] === 'preview' && req.method === 'GET') {
      let asset = library.find(a => a.Id === parts[2]);
      if (!asset) asset = (await humanLibrary()).find(a => a.Id === parts[2]); assert(asset?.URL, 'Preview unavailable. Refresh the library.', 404);
      const target = new URL(asset.URL);
      assert(target.protocol === 'https:' && /\.(volces\.com|byteplus\.com|bytepluses\.com)$/.test(target.hostname), 'Unsupported asset preview host.', 400);
      const response = await fetchImpl(target, { redirect: 'error', signal: AbortSignal.timeout(30000) });
      assert(response.ok, 'Preview expired or unavailable. Refresh the library.', 502);
      res.writeHead(200, { 'Content-Type': response.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-store' });
      for await (const chunk of response.body) { if (!res.write(chunk)) await new Promise(resolve => res.once('drain', resolve)); }
      return res.end();
    }
    if (url.pathname === '/api/settings') {
      let source = '';
      try { source = await readFile(envFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const saved = parseEnv(source);
      const secrets = [
        'RUNWAYML_API_SECRET', 'HF_API_KEY', 'ARK_API_KEY', 'BYTEPLUS_ACCESS_KEY',
        'BYTEPLUS_SECRET_KEY', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY',
        'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN',
      ];
      const keys = [...secrets, 'BYTEPLUS_PROJECT_NAME', 'DROPBOX_FOLDER'];
      if (req.method === 'GET') {
        assert(!req.headers.origin || req.headers.origin === `http://${req.headers.host}`, 'Same-origin requests only.', 403);
        const active = { RUNWAYML_API_SECRET: runwayKey, HF_API_KEY: higgsfieldKey, ARK_API_KEY: apiKey };
        return json(res, {
          configured: Object.fromEntries(secrets.map(key => [key, Boolean(active[key] || saved[key])])),
          BYTEPLUS_PROJECT_NAME: saved.BYTEPLUS_PROJECT_NAME || 'default',
          DROPBOX_FOLDER: saved.DROPBOX_FOLDER || '/DAMAGE',
        });
      }
      if (req.method === 'POST') {
        const values = await jsonBody(req);
        assert(values && typeof values === 'object' && !Array.isArray(values), 'Expected settings.', 400);
        const changedKeys = Object.keys(values);
        assert(changedKeys.length, 'No settings provided.', 400);
        for (const key of changedKeys) {
          assert(keys.includes(key), 'Unknown setting.', 400);
          // Only an explicit null clears a secret. Reject blank values from stale forms.
          if (values[key] === null && secrets.includes(key)) {
            values[key] = '';
            continue;
          }
          const value = values[key];
          assert(typeof value === 'string' && value.trim() && value.length <= 4096 && !/[\r\n"'\\\x00]/.test(value), 'Invalid credential or project value.', 400);
        }
        const lines = source.split('\n').filter(line => !changedKeys.some(key => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(line)));
        const content = lines.join('\n').trimEnd() + '\n' + changedKeys.map(key => `${key}="${values[key].trim()}"`).join('\n') + '\n';
        const temporary = envFile + '.' + randomUUID() + '.tmp';
        await writeFile(temporary, content, { mode: 0o600 }); await chmod(temporary, 0o600); await rename(temporary, envFile);
        if (Object.hasOwn(values, 'ARK_API_KEY')) apiKey = values.ARK_API_KEY.trim();
        if (Object.hasOwn(values, 'RUNWAYML_API_SECRET')) runwayKey = values.RUNWAYML_API_SECRET.trim();
        if (Object.hasOwn(values, 'HF_API_KEY')) higgsfieldKey = values.HF_API_KEY.trim();
        return json(res, { saved: true });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, { app: 'damage', instance: DAMAGE_INSTANCE, pid: process.pid });
    if (req.method === 'GET' && url.pathname === '/api/config') return json(res, {
      connected: [...adapters.values()].some(adapter => adapter.connected),
      providers: providers.map(provider => ({ ...provider, connected: adapterFor(provider.id).connected })),
    });
    if (url.pathname === '/api/tools' && req.method === 'POST') return json(res, await customTools.save(await jsonBody(req)), 201);
    if (parts[0] === 'api' && parts[1] === 'tools' && parts.length === 3) {
      if (req.method === 'GET') { const tool = await customTools.get(parts[2]); return json(res, {...customTools.public(tool), ...(tool.kind === 'python' ? {script:tool.script} : {})}); }
      if (req.method === 'PATCH') return json(res, await customTools.save(await jsonBody(req), parts[2]));
    }
    if (url.pathname === '/api/evaluators' && req.method === 'GET') return json(res, { evaluators: [{ id: 'pitch', version: '1', sourceHash: pitchSourceHash, name: 'Pitch analysis', description: 'Checks the sung note, octave and sustained pitch against a target.', implementation: 'evaluators/pitch/analyze.py', configuration: 'project-checklist', defaults: pitchDefaults, requirements: ['Python 3', 'NumPy', 'FFmpeg'], modes: ['manual','automatic'], setup: await pitchDependencies() }, ...await customTools.list()] });
    if (url.pathname === '/api/projects') {
      if (req.method === 'GET') return json(res, await store.list());
      if (req.method === 'POST') return json(res, await store.create((await jsonBody(req)).name), 201);
    }
    if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
      const project = await store.get(parts[2]);
      if (parts[3]==='storage' && parts.length===4 && req.method==='GET') return json(res,await backups.usage(project));
      if (parts[3]==='retry-video-backups' && parts.length===4 && req.method==='POST') {
        const {provider}=await jsonBody(req);
        return json(res,await backups.retryVideos(project,provider));
      }
      if (parts[3]==='backups' && parts.length===4 && req.method==='POST') {
        const {books,provider}=await jsonBody(req,64*1024*1024);
        return json(res,await transferring('backup',report=>backups.save(project,books,provider,report)),201);
      }
      if (parts[3] === 'recording-stops') {
        const dir = store.dir(project.id);
        if (req.method === 'GET') {
          const stops = await readStops(dir);
          if (parts.length === 4) return json(res, stops);
          const stop = stops.find(s => s.id === parts[4]);
          assert(stop?.image, 'Screenshot not found.', 404);
          return serveFile(req, res, path.join(dir, stop.id + '.jpg'), 'image/jpeg');
        }
        if ((parts.length === 4 && req.method === 'POST') || (parts.length === 5 && req.method === 'PATCH')) {
          return json(res, await saveStop(dir, project, await jsonBody(req), parts[4]));
        }
      }
      if (parts[3] === 'costs' && parts.length === 4 && req.method === 'PATCH') {
        updateCosts(project, await jsonBody(req));
        await store.save(project);
        return json(res, { saved: true });
      }
      if (parts[3] === 'costs' && parts[4] === 'runway' && parts.length === 5 && req.method === 'POST') {
        const report = await syncUsage(project, runway);
        await store.save(project);
        return json(res, report);
      }
      const submission = parts[3] === 'job-batches' || (parts[3] === 'jobs' &&
        (parts.length === 4 || ['retry','finalize'].includes(parts[5])));
      if (req.method === 'POST' && submission) {
        assert(!onHold(await readStops(store.dir(project.id))), 'Project paused. Resolve the decision in Recording stops first.', 409);
      }
      if (parts.length === 3 && req.method === 'GET') return json(res, project);
      if (parts.length === 3 && req.method === 'PATCH') {
        const patch = await jsonBody(req);
        if (patch.hidden !== undefined) { assert(typeof patch.hidden === 'boolean', 'Invalid project visibility.'); project.hidden = patch.hidden; }
        if (patch.name !== undefined) { assert(typeof patch.name === 'string' && patch.name.trim() && patch.name.length <= 100, 'Invalid project name.'); project.name = patch.name.trim(); }
        if (patch.hiddenHumanAssets !== undefined) { assert(Array.isArray(patch.hiddenHumanAssets) && patch.hiddenHumanAssets.length <= 10000 && patch.hiddenHumanAssets.every(id => typeof id === 'string' && id.length <= 200), 'Invalid hidden assets.'); project.hiddenHumanAssets = [...new Set(patch.hiddenHumanAssets)]; }
        if (patch.draft !== undefined) project.draft = await entities.resolve(validateDraft(patch.draft), project.id);
        return json(res, await store.save(project));
      }
      if (parts[3] === 'checkpoint-copies' && parts.length === 4 && req.method === 'POST') return json(res, await store.checkpointCopy(project, await jsonBody(req)), 201);
      if (parts[3] === 'export' && req.method === 'GET') { res.setHeader('Content-Disposition', 'attachment; filename="project.json"'); return json(res, project); }
      if (parts[3] === 'template-updates' && parts.length === 4 && req.method === 'POST') {
        const input = await jsonBody(req);
        const preview = previewTemplateUpdates(project, input);
        if (input.dryRun !== false) return json(res, preview);
        assert(preview.valid, 'Resolve all conflicts and errors before applying.', 409);
        assert(input.previewToken === preview.previewToken, 'The preview is out of date. Preview again before applying.', 409);
        const updated = [];
        for (const item of preview.items) {
          const prompt = project.prompts.find(p => p.id === item.promptId);
          project.promptRevisions ||= [];
          project.promptRevisions.push({ id: randomUUID(), promptId: prompt.id, createdAt: new Date().toISOString(), reason: 'template-update', draft: input.items.find(i => i.promptId === prompt.id).draft || prompt.draft || project.jobs.find(j => j.draft.promptId === prompt.id)?.draft });
          prompt.draft = item.draft; prompt.updatedAt = new Date().toISOString();
          updated.push(prompt);
        }
        await store.save(project);
        return json(res, { updated, skipped: preview.skipped });
      }
      if (parts[3] === 'job-archives' && req.method === 'POST') {
        project.jobArchives ||= [];
        if (parts.length === 6 && parts[5] === 'restore') {
          const archive = project.jobArchives.find(a => a.id === parts[4]);
          assert(archive, 'Generation archive not found.', 404);
          if (!archive.restoredAt) {
            assert(archive.jobs.every(j => !project.jobs.some(current => current.id === j.id)), 'An archived take is already active.', 409);
            project.jobs.push(...structuredClone(archive.jobs));
            project.jobs.sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            archive.restoredAt = new Date().toISOString();
            await store.save(project);
          }
          return json(res, {id:archive.id, restored:archive.jobs.length});
        }
        assert(parts.length === 4, 'Generation archive endpoint not found.', 404);
        const { jobIds, reason } = await jsonBody(req);
        assert(Array.isArray(jobIds) && jobIds.length > 0 && jobIds.length <= 500 && new Set(jobIds).size === jobIds.length && jobIds.every(id => typeof id === 'string'), 'Select 1–500 unique take IDs.');
        assert(typeof reason === 'string' && reason.trim() && reason.length <= 2000, 'Provide an archive reason (up to 2,000 characters).');
        const jobs = jobIds.map(id => project.jobs.find(j => j.id === id));
        assert(jobs.every(Boolean), 'A selected take is not in this project.', 404);
        assert(jobs.every(j => !['submitting','queued','running','download_pending','submission_unknown'].includes(j.status) && !(j.pitchAnalyses || []).some(a => ['queued','running'].includes(a.status))), 'Wait for generation and analysis to finish before archiving.', 409);
        const archive = {id:randomUUID(), reason:reason.trim(), createdAt:new Date().toISOString(), jobs:structuredClone(jobs)};
        project.jobArchives.push(archive);
        project.jobs = project.jobs.filter(j => !jobIds.includes(j.id));
        await store.save(project);
        return json(res, {id:archive.id, archived:jobs.length, reason:archive.reason}, 201);
      }
      if (parts[3] === 'prompt-groups') {
        if (parts.length === 4 && req.method === 'GET') return json(res, project.promptGroups || []);
        if (parts.length === 4 && req.method === 'POST') {
          const result = createPromptGroup(project, await jsonBody(req));
          await store.save(project); return json(res, result, 201);
        }
        if (parts.length === 5 && req.method === 'PATCH') {
          const result = updatePromptGroup(project, parts[4], await jsonBody(req));
          await store.save(project); return json(res, result);
        }
      }
      if (parts[3] === 'prompt-status' && parts.length === 4 && req.method === 'PATCH') {
        const { promptIds, archived } = await jsonBody(req);
        assert(typeof archived === 'boolean' && Array.isArray(promptIds) && promptIds.length > 0 && promptIds.length <= 500 && new Set(promptIds).size === promptIds.length, 'Select 1–500 unique prompts and an archive state.');
        const prompts = promptIds.map(id => project.prompts?.find(p => p.id === id && !p.deletedAt));
        assert(prompts.every(Boolean), 'A selected prompt is not in this project.', 404);
        for (const prompt of prompts) { if (archived) prompt.archivedAt ||= new Date().toISOString(); else delete prompt.archivedAt; }
        await store.save(project); return json(res, { prompts });
      }
      if (parts[3] === 'templates' && parts.length === 5 && ['DELETE', 'PATCH'].includes(req.method)) {
        const version = (project.templates || []).find(v => v.id === parts[4]); assert(version, 'Template version not found.', 404);
        if (req.method === 'DELETE') version.deletedAt ||= new Date().toISOString();
        else { const input = await jsonBody(req); assert(Object.keys(input).length === 1 && input.deleted === false, 'Use deleted:false to restore this template version.'); version.deletedAt = null; }
        await store.save(project); return json(res, version);
      }
      if (parts[3] === 'templates' && parts.length === 6 && parts[5] === 'review-criteria' && req.method === 'POST') {
        assert(false, 'Checklists are project settings now. Use PATCH /api/projects/{projectId}/review-checklist.', 410);
      }
      if (parts[3] === 'review-checklist' && parts.length === 4) {
        if (req.method === 'GET') return json(res, { criteria: projectReviewCriteria(project) });
        if (req.method === 'PATCH') {
          const input = await jsonBody(req);
          const previous = projectReviewCriteria(project), next = validateCriteria(input.criteria);
          project.pitchAutomaticSince ||= {};
          for (const c of next) if (c.evaluator?.automatic && !previous.find(p => p.id === c.id)?.evaluator?.automatic) project.pitchAutomaticSince[c.id] = new Date().toISOString();
          project.reviewCriteria = next;
          await store.save(project); return json(res, { criteria: project.reviewCriteria });
        }
      }
      if (parts[3] === 'review-checklists' && parts.length === 4 && req.method === 'POST') {
        const input = await jsonBody(req), preview = previewReviewChecklist(project, input);
        if (input.dryRun !== false) return json(res, preview);
        assert(input.previewToken === preview.previewToken, 'Preview this checklist application again; the checklist or takes changed.', 409);
        for (const item of preview.items) { const job=project.jobs.find(j => j.id===item.jobId); if(item.refreshed?.length){job.reviewCriteriaHistory ||= [];job.reviewCriteriaHistory.push({createdAt:new Date().toISOString(),criteria:structuredClone(criteriaFor(job))});} job.reviewCriteria = item.criteria; }
        await store.save(project); return json(res, { applied: preview.items.length });
      }
      if (parts[3] === 'templates' && parts.length === 4) {
        project.templates ||= [];
        if (req.method === 'GET') return json(res, (url.searchParams.get('includeDeleted') === 'true' ? project.templates : project.templates.filter(v => !v.deletedAt)).map(templateWithoutVariables));
        if (req.method === 'POST') {
          const { name, draft: input, referenceInputs: settings = [], changeNotes = '', nextVersion, templateId, expectedVersionId } = await jsonBody(req);
          assert(typeof name === 'string' && name.trim() && name.length <= 160, 'Enter a template name (up to 160 characters).');
          assert(typeof changeNotes === 'string' && changeNotes.length <= 4000, 'Revision notes must be text up to 4,000 characters.');
          assert(nextVersion === undefined || typeof nextVersion === 'boolean', 'Invalid template version option.');
          const previous = project.templates.filter(v => nextVersion === true ? v.templateId === templateId : v.name === name.trim()).sort((a,b) => b.version - a.version)[0];
          if (nextVersion === true) {
            assert(previous, 'Choose an existing template to save its next version.');
            assert(previous.id === expectedVersionId, 'A newer template version was saved. Reopen Save as template to see the next version.', 409);
            assert(previous.name === name.trim(), 'Keep the template name when saving its next version.');
          } else if (nextVersion === false) { assert(!previous, 'A template with this name already exists. Choose a new name or enable Next version.', 409); }

          const draft = await elementLibrary.snapshots(validateDraft({ ...input, variables: [] }));
          draft.reviewCriteria = [];
          delete draft.variables;
          const referenceInputs = validateReferenceInputs(draft, settings);
          for (let i = 0; i < referenceInputs.length; i++) referenceInputs[i].defaultReference = settings[i].defaultKey && settings[i].defaultKey !== 'current' ? await templateMedia(project, draft, settings[i].defaultKey) : null;
          const version = { id: randomUUID(), templateId: previous?.templateId || randomUUID(), name: name.trim(), version: (previous?.version || 0) + 1, createdAt: new Date().toISOString(), changeNotes: changeNotes.trim(), draft, referenceInputs };
          project.templates.unshift(version); await store.save(project); return json(res, version, 201);
        }
      }
      if (parts[3] === 'prompts') {
        project.prompts ||= [];
        if (req.method === 'POST' && parts.length === 6 && parts[5] === 'duplicate') {
          const source = project.prompts.find(p => p.id === parts[4] && !p.deletedAt);
          assert(source, 'Prompt not found.', 404);
          const input = await jsonBody(req);
          const original = input.draft || source.draft || project.jobs.find(j => j.draft?.promptId === source.id)?.draft;
          assert(input.archived === undefined || typeof input.archived === 'boolean', 'archived must be true or false.');
          assert(input.name === undefined || (typeof input.name === 'string' && input.name.trim() && input.name.trim().length <= 160), 'Enter a prompt name (up to 160 characters).');
          const id = randomUUID(); let number = 1, name = input.name?.trim();
          if (name) assert(!project.prompts.some(p=>!p.deletedAt&&p.name===name), 'A prompt with this name already exists.', 409);
          else do { const suffix = number===1 ? ' — copy' : ` — copy ${number}`; name = source.name.slice(0,160-suffix.length)+suffix; number++; }
          while (project.prompts.some(p=>!p.deletedAt&&p.name===name));
          const draft = validateDraft({ ...(original || defaultDraft()), promptId:id, title:name });
          draft.promptId = id;
          const prompt = { id, name, draft, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), ...(input.archived ? {archivedAt:new Date().toISOString()} : {}) };
          project.prompts.push(prompt); await store.save(project); return json(res,prompt,201);
        }
        if (req.method === 'POST' && parts.length === 4) {
          const { name, templateVersionId, values, references = {} } = await jsonBody(req);
          assert(typeof name === 'string' && name.trim() && name.length <= 160, 'Enter a prompt name (up to 160 characters).');
          const prompt = { id: randomUUID(), name: name.trim(), createdAt: new Date().toISOString() };
          if (templateVersionId) {
            const version = (project.templates || []).find(v => v.id === templateVersionId && !v.deletedAt);
            assert(version, 'Template version not found in this project.', 404);
            assert(values && typeof values === 'object' && !Array.isArray(values), 'Enter template variable values.');
            assert(references && typeof references === 'object' && !Array.isArray(references) && Object.keys(references).length <= 50, 'Choose template reference assets.');
            const inputs = validateReferenceInputs(version.draft, version.referenceInputs), replacements = {};
            for (const id of Object.keys(references)) {
              assert(inputs.some(input => input.id === id), 'Only configured template references can be changed.');
              if (references[id] !== 'default') replacements[id] = await templateMedia(project, version.draft, references[id]);
            }
            prompt.draft = validateDraft(instantiateTemplate(version, prompt.name, values, replacements));
            prompt.draft.promptId = prompt.id;
          }
          project.prompts.push(prompt); await store.save(project); return json(res, prompt, 201);
        }
        if (req.method === 'DELETE' && parts[4]) {
          const prompt = project.prompts.find(p => p.id === parts[4]); assert(prompt, 'Named prompt not found.', 404);
          prompt.deletedAt ||= new Date().toISOString();
          await store.save(project); return json(res, prompt);
        }
        if (req.method === 'PATCH' && parts[4]) {
          const prompt = project.prompts.find(p => p.id === parts[4] && !p.deletedAt); assert(prompt, 'Named prompt not found.', 404);
          const { name, variables, expectedVariables, assetAliases, expectedAssetAliases, draft: inputDraft, expectedDraft } = await jsonBody(req);
          assert(inputDraft === undefined || (variables === undefined && assetAliases === undefined), 'Update a complete draft or individual inputs, not both.');
          assert(assetAliases === undefined || variables !== undefined, 'Reference updates must include the prompt variables.');
          assert(name !== undefined || variables !== undefined || inputDraft !== undefined, 'Provide a prompt name, variables or draft.');
          if (name !== undefined) assert(typeof name === 'string' && name.trim() && name.length <= 160, 'Enter a prompt name (up to 160 characters).');
          if (inputDraft !== undefined) {
            assert(inputDraft && typeof inputDraft === 'object' && !Array.isArray(inputDraft), 'Provide a complete prompt draft.');
            assert(JSON.stringify(expectedDraft) === JSON.stringify(prompt.draft ?? null), 'Prompt content changed. Read the prompt again before updating.', 409);
            const draft = validateDraft({ ...inputDraft, title: name?.trim() || prompt.name, promptId: prompt.id });
            draft.promptId = prompt.id;
            if (prompt.draft) {
              project.promptRevisions ||= [];
              project.promptRevisions.push({ id: randomUUID(), promptId: prompt.id, createdAt: new Date().toISOString(), reason: 'draft-update', draft: structuredClone(prompt.draft) });
            }
            prompt.draft = draft; prompt.draftUpdatedAt = new Date().toISOString();
          }
          if (variables !== undefined) {
            assert(prompt.draft, 'This prompt has no saved draft.');
            assert(JSON.stringify(expectedVariables) === JSON.stringify(prompt.draft.variables || []), 'Variables changed. Read the prompt again before updating.', 409);
            if (assetAliases !== undefined) assert(JSON.stringify(expectedAssetAliases)===JSON.stringify(prompt.draft.assetAliases || []),'Reference assets changed. Read the prompt again before updating.',409);
            const draft = validateDraft({ ...prompt.draft, variables, ...(assetAliases!==undefined?{assetAliases}:{}), ...(name!==undefined?{title:name.trim()}:{} ) });
            project.promptRevisions ||= [];
            project.promptRevisions.push({ id: randomUUID(), promptId: prompt.id, createdAt: new Date().toISOString(), reason: 'variable-update', draft: structuredClone(prompt.draft) });
            delete draft.submittedPrompt; delete draft.resolvedPrompt;
            prompt.draft = draft; prompt.draftUpdatedAt = new Date().toISOString();
          }
          if (name !== undefined) prompt.name = name.trim();
          prompt.updatedAt = new Date().toISOString();
          await store.save(project); return json(res, prompt);
        }
      }
      if (parts[3] === 'shots' && req.method === 'POST') {
        let draft = await elementLibrary.snapshots(await entities.prepare(validateDraft(await jsonBody(req)), project));
        await payloadFor(draft, project, false);
        draft = await entities.prepare(draft, project, true);
        project.draft = draft;
        project.shots.unshift({ ...draft, id: randomUUID(), createdAt: new Date().toISOString() });
        return json(res, await store.save(project));
      }
      if (parts[3] === 'human-assets' && parts.length === 4 && req.method === 'POST') {
        const { ids } = await jsonBody(req);
        assert(Array.isArray(ids) && ids.length > 0 && ids.length <= 100 && ids.every(id => typeof id === 'string' && id.length <= 200), 'Select 1–100 Real Human assets.');
        const available = await humanLibrary();
        assert(ids.every(id => available.some(asset => asset.Id === id && asset.Status === 'Active')), 'A selected Real Human asset is unavailable. Refresh the library.');
        project.humanAssetIds = [...new Set([...(project.humanAssetIds || []), ...ids])];
        await store.save(project);
        return json(res, { imported: [...new Set(ids)].length, ids: project.humanAssetIds });
      }
      if (parts[3] === 'assets') {
        if (parts.length === 4 && req.method === 'POST') {
          const asset = await store.addAsset(project, { name: url.searchParams.get('name'), mime: req.headers['content-type'], bytes: await body(req, 100 * 1024 * 1024) });
          return json(res, asset, 201);
        }
        const asset = project.assets.find(a => a.id === parts[4]);
        assert(asset, 'Asset not found.', 404);
        if (parts[5] === 'reveal' && parts.length === 6 && req.method === 'POST') { const file = store.assetPath(project, asset); await assertLocalFile(file); await revealFile(file); return json(res, { revealed: true }); }
        if (parts[5] === 'file' && req.method === 'GET') return serveFile(req, res, store.assetPath(project, asset), asset.mime, url.searchParams.has('download') ? asset.name : null);
        if (req.method === 'PATCH') return json(res, await store.updateAsset(project, asset.id, await jsonBody(req)));
      }
      if (parts[3] === 'prompt-preview' && parts.length === 4 && req.method === 'POST') {
        const payload = await payloadFor(await entities.prepare(validateDraft(await jsonBody(req)), project), project, false);
        return json(res, { prompt: payload.promptText ?? payload.prompt ?? payload.content?.find(c => c.type === 'text')?.text ?? '' });
      }
      if (parts[3] === 'payload' && req.method === 'POST') {
        const payload = await payloadFor(await elementLibrary.snapshots(await entities.prepare(validateDraft(await jsonBody(req)), project)), project);
        return json(res, payload);
      }
      if (parts[3] === 'job-batches' && parts.length === 4 && req.method === 'POST') {
        const input = await jsonBody(req), plan = generationBatchPlan(project, input);
        // Validate the complete selection before uploads or paid submissions.
        const validated = [];
        for (const entry of plan.entries) {
          const draft = await entities.prepare(entry.draft, project);
          assert(adapterFor(draft.provider).connected, 'Connect the selected video service before generating.', 503);
          let preview;
          try { preview = await payloadFor(draft, project, false); } catch(error) { error.message = `${draft.title}: ${error.message}`; throw error; }
          validated.push({...entry,draft,video:Boolean(preview.referenceVideos?.length),seeds:generationSeeds(draft,entry.count)});
        }
        const costs = pricePlan(project,validated,plan.maxRetries);
        const batchId = randomUUID(), jobs = [], payloads = new Map();
        for (const [index,entry] of validated.entries()) {
          let draft = await elementLibrary.snapshots(entry.draft);
          const payload = await payloadFor({ ...draft, seed: entry.seeds[0].seed }, project);
          draft.resolvedPrompt = resolvedPrompt(draft); draft.submittedPrompt = payload.promptText || payload.prompt || payload.content?.[0]?.text || '';
          draft = await entities.prepare(draft, project, true);
          for (let i = 0; i < entry.count; i++) {
            const planned = entry.seeds[i], takeDraft = { ...structuredClone(draft), seed: planned.seed, seedMode: planned.selection.mode };
            const job = {id:randomUUID(),cost:{...costs[index]},batchId,batchIndex:jobs.length+1,status:'submitting',provider:draft.provider,reviewCriteria:snapshotCriteria(projectReviewCriteria(project),takeDraft),draft:takeDraft,seedSelection:planned.selection,retryPolicy:{maxRetries:plan.maxRetries},retryAttempt:0,createdAt:new Date().toISOString()};
            jobs.push(job); payloads.set(job.id,seededPayload(payload,takeDraft));
          }
        }
        if (!plan.allActive && (!input.promptId || input.promptId === input.draft?.promptId)) project.draft = { ...structuredClone(jobs[0].draft), seed: validated[0].draft.seed };
        project.jobs.unshift(...jobs); await store.save(project);
        for (const job of jobs) scheduleSubmission(project.id,job,payloads.get(job.id));
        return json(res, { jobs }, 201);
      }
      if (parts[3] === 'jobs' && parts.length === 4 && req.method === 'POST') {
        let draft = await elementLibrary.snapshots(await entities.prepare(validateDraft(await jsonBody(req)), project));
        const planned = generationSeeds(draft,1)[0]; draft.seed = planned.seed; draft.seedMode = planned.selection.mode;
        const adapter = adapterFor(draft.provider);
        assert(adapter.connected, 'Connect the selected video service before generating.', 503);
        const preview = draft.provider === 'runway' ? await payloadFor(draft,project,false) : null;
        const [cost] = pricePlan(project,[{draft,count:1,video:Boolean(preview?.referenceVideos?.length)}]);
        const payload = await payloadFor(draft, project);
        draft.resolvedPrompt = resolvedPrompt(draft); draft.submittedPrompt = payload.promptText || payload.prompt || payload.content?.[0]?.text || '';
        const job = { id: randomUUID(), cost, status: 'submitting', provider: draft.provider, seedSelection: planned.selection, reviewCriteria: snapshotCriteria(projectReviewCriteria(project), draft), draft, createdAt: new Date().toISOString() };
        draft = await entities.prepare(draft, project, true); job.draft = draft; project.draft = draft;
        project.jobs.unshift(job);
        await store.save(project);
        try {
          const result = await adapter.submit(payload,job);
          assert(typeof result.id === 'string' && result.id, 'The video service did not return a task ID.', 502);
          job.providerId = result.id; job.status = 'queued';
        } catch (error) { job.status = error.submissionRejected ? 'failed' : 'submission_unknown'; job.error = error.submissionRejected ? error.message : `${error.message} Check the provider console before submitting again.`; }
        await store.save(project);
        return json(res, job, 201);
      }
      if (parts[3] === 'jobs' && parts.length === 6 && parts[5] === 'retry' && req.method === 'POST') {
        const source = project.jobs.find(j => j.id === parts[4]);
        assert(source, 'Take not found.', 404);
        const existing = project.jobs.find(j => j.retryOfJobId === source.id);
        if (existing) return json(res, existing);
        assert(source.status === 'succeeded' || (!source.assetId && ['failed', 'cancelled', 'expired', 'submission_unknown'].includes(source.status)), 'Only completed or unsuccessful generation requests can be rerun.');
        const { confirmUnknown = false, reviewRetry = false, newSeed = false } = await jsonBody(req);
        assert(typeof reviewRetry === 'boolean' && typeof newSeed === 'boolean', 'Invalid retry option.');
        if (reviewRetry) assert(source.overallReview === 'fail', 'This take is no longer marked failed overall.', 409);
        assert(source.status !== 'submission_unknown' || confirmUnknown === true, 'Check the provider console and confirm before rerunning an unconfirmed submission.', 409);
        const job = await createGenerationRetry(project,source,false,reviewRetry,newSeed);
        return json(res, job, 201);
      }
      if (parts[3] === 'jobs' && parts[5] === 'analyze-tool' && parts.length === 6 && req.method === 'POST') {
        const job = project.jobs.find(j => j.id === parts[4]); assert(job, 'Take not found.', 404);
        const input = await jsonBody(req); assert(typeof input.criterionId === 'string', 'Choose a tool criterion.');
        return json(res, await queuePitch(project, job, input.criterionId), 202);
      }
      if (parts[3] === 'jobs' && parts[5] === 'analyze-pitch' && parts.length === 6 && req.method === 'POST') {
        const job = project.jobs.find(j => j.id === parts[4]); assert(job, 'Take not found.', 404);
        const { criterionId, ...overrides } = await jsonBody(req);
        assert(Object.keys(overrides).every(k => ['targetNote','start','end','toleranceCents','minimumMatchPercent','minimumVoicedPercent'].includes(k)), 'Invalid pitch settings.');
        const configured = criteriaFor(job).filter(c => c.evaluator?.id === 'pitch' || projectReviewCriteria(project).find(p => p.id === c.id)?.evaluator?.id === 'pitch');
        const id = criterionId || (configured.length === 1 ? configured[0].id : null);
        assert(id, 'Choose a pitch criterion.');
        return json(res, await queuePitch(project, job, id, overrides), 202);
      }
      if (parts[3] === 'jobs' && parts[5] === 'waveform' && parts.length === 6 && req.method === 'GET') {
        const job = project.jobs.find(j => j.id === parts[4]);
        const asset = job?.assetId && project.assets.find(a => a.id === job.assetId);
        assert(asset, 'Take media not found.', 404);
        const waveform = await audioWaveform(store.assetPath(project, asset)).catch(() => null);
        assert(waveform?.peaks.length, 'Audio waveform unavailable.', 422);
        return json(res, waveform);
      }
      if (parts[3] === 'jobs' && parts[5] === 'pitch-analyses' && req.method === 'GET') {
        const job = project.jobs.find(j => j.id === parts[4]); assert(job, 'Take not found.', 404);
        if (parts.length === 6) return json(res, { runs: job.pitchAnalyses || [] });
        const run = job.pitchAnalyses?.find(r => r.id === parts[6]); assert(run, 'Analysis not found.', 404);
        assert(['pass','fail','inconclusive'].includes(run.status), 'The report is not ready.', 409);
        return json(res, JSON.parse(await readFile(pitchReportPath(project.id, run.id), 'utf8')));
      }
      if (parts[3] === 'jobs' && parts.length === 6 && parts[5] === 'review') {
        const job = project.jobs.find(j => j.id === parts[4]); assert(job, 'Take not found.', 404);
        if (req.method === 'GET') return json(res, { criteria: criteriaFor(job), reviews: job.reviews || {}, notes: job.notes || '', overallReview: job.overallReview || null, overallReviewSource: job.overallReviewSource || null, overallReviewReason: job.overallReviewReason || '' });
        if (req.method === 'PATCH') {
          const input = await jsonBody(req), result = reviewPatch(job, input);
          job.reviewCriteria ||= criteriaFor(job); job.reviews ||= {}; job.reviews[input.criterionId] = result;
          if (Object.hasOwn(input, 'value')) applyReviewFailure(project, job, input.criterionId);
          await store.save(project); return json(res, job);
        }
      }
      if (parts[3] === 'jobs' && parts.length === 5 && req.method === 'PATCH') {
        const job = project.jobs.find(j => j.id === parts[4]); assert(job, 'Take not found.', 404);
        const patch = await jsonBody(req);
        assert(Object.keys(patch).length && Object.keys(patch).every(key => key === 'overallReview' ? [null, 'pass', 'fail'].includes(patch.overallReview) : key === 'notes' ? typeof patch.notes === 'string' && patch.notes.length <= 20000 : ['favorite', 'watched', 'inspected'].includes(key) && typeof patch[key] === 'boolean'), 'Invalid take preference.');
        if (Object.hasOwn(patch, 'overallReview')) { job.overallReview = patch.overallReview; job.overallReviewSource = 'manual'; delete job.overallReviewReason; }
        if (patch.inspected !== undefined) { job.inspectedAt = patch.inspected ? new Date().toISOString() : null; job.inspectedState = patch.inspected ? takeInspectionState(job) : null; }
        if (patch.notes !== undefined) job.notes = patch.notes;
        if (patch.favorite !== undefined) job.favorite = patch.favorite;
        if (patch.watched !== undefined) { assert(job.assetId, 'This take is not available to watch.'); job.watchedAt = patch.watched ? new Date().toISOString() : null; }
        await store.save(project); return json(res, job);
      }
      if (parts[3] === 'jobs' && parts[5] === 'finalize' && req.method === 'POST') {
        const source = project.jobs.find(j => j.id === parts[4]);
        assert(source?.providerId && source.status === 'succeeded' && source.draft.draftMode && source.draft.model === 'dreamina-seedance-2-5-260628', 'Choose a completed Seedance 2.5 draft.');
        assert(Date.now() < Date.parse(source.createdAt) + 7 * 24 * 60 * 60 * 1000, 'This draft task has expired. Generate a new 480p draft first.');
        // Repeated clicks must not create duplicate paid tasks, including uncertain submissions.
        const existing = project.jobs.find(j => j.sourceDraftJobId === source.id && !['failed', 'cancelled', 'expired'].includes(j.status));
        if (existing) return json(res, existing);
        const adapter = adapterFor(source.provider || source.draft.provider);
        assert(adapter.connected, 'Connect the selected video service before generating.', 503);
        const draft = { ...structuredClone(source.draft), resolution: '1080p', draftMode: false };
        const [cost] = pricePlan(project,[{draft,count:1}]);
        const job = { id: randomUUID(), cost, status: 'submitting', provider: source.provider || draft.provider, reviewCriteria: snapshotCriteria(projectReviewCriteria(project), draft), draft, sourceDraftJobId: source.id, createdAt: new Date().toISOString() };
        project.jobs.unshift(job); await store.save(project);
        try {
          const result = await adapter.submit({ model: draft.model, content: [{ type: 'draft_task', draft_task: { id: source.providerId } }], resolution: '1080p', output_format: 'mp4', watermark: false });
          assert(typeof result.id === 'string' && result.id, 'The video service did not return a task ID.', 502);
          job.providerId = result.id; job.status = 'queued';
        } catch (error) { job.status = error.submissionRejected ? 'failed' : 'submission_unknown'; job.error = error.submissionRejected ? error.message : `${error.message} Check the provider console before submitting again.`; }
        await store.save(project); return json(res, job, 201);
      }
      if (parts[3] === 'jobs' && parts[5] === 'refresh' && req.method === 'POST') {
        const job = project.jobs.find(j => j.id === parts[4]);
        assert(job?.providerId, 'Task not found.', 404);
        if (job.assetId || ['failed', 'cancelled', 'expired'].includes(job.status)) return json(res, job);
        const result = await adapterFor(job.provider || job.draft?.provider || 'modelark').retrieve(job.providerId);
        observeUsage(job,result);
        job.status = result.status;
        job.error = result.error?.message || '';
        if (result.status === 'succeeded' && result.content?.video_url) {
          try {
            const outputUrl = new URL(result.content.video_url);
            assert(outputUrl.protocol === 'https:', 'Invalid output URL.');
            const response = await fetchImpl(outputUrl, { signal: AbortSignal.timeout(120000) });
            assert(response.ok, 'Could not download the generated video.');
            assert(Number(response.headers.get('content-length') || 0) <= 100 * 1024 * 1024, 'Generated video exceeds the 100 MB import limit.');
            const chunks = []; let size = 0;
            for await (const chunk of response.body) { size += chunk.length; assert(size <= 100 * 1024 * 1024, 'Generated video exceeds the 100 MB import limit.'); chunks.push(chunk); }
            const asset = await store.addAsset(project, { name: (job.draft.title || 'Untitled take') + (job.draft.draftMode ? ' — 480p draft' : job.sourceDraftJobId ? ' — 1080p final' : '') + '.mp4', mime: 'video/mp4', bytes: Buffer.concat(chunks), tags: job.draft.tags, generation: { ...job.draft, providerId: job.providerId, ...(job.sourceDraftJobId ? { sourceDraftJobId: job.sourceDraftJobId } : {}) } });
            job.assetId = asset.id;
          } catch (error) { job.status = 'download_pending'; job.error = error.message; }
        }
        await store.save(project);
        if (job.assetId) await backupVideo(project,project.assets.find(a=>a.id===job.assetId));
        return json(res, job);
      }
    }
    if (req.method === 'GET' && ['/', '/app.js', '/costs.mjs', '/cost-ui.mjs', '/costs.css', '/storage-ui.mjs', '/storage.css', '/recording-stops.mjs', '/recording-stops.css', '/tool-settings.mjs', '/tools-ui.mjs', '/pitch-leaderboard.mjs', '/pitch-leaderboard-ui.mjs', '/library-assets.mjs', '/prompt-state.mjs', '/prompt-drafts.mjs', '/asset-context-menu.mjs', '/variables.mjs', '/variable-ui.mjs', '/selection-ui.mjs', '/selection-actions.mjs', '/generation-seed.mjs', '/template-update-ui.mjs', '/template-references.mjs', '/style.css', '/studio-tokens.css', '/studio.css', '/generations.mjs', '/generation-sounds.mjs', '/reviews.mjs', '/pitch-settings.mjs', '/review-ui.mjs', '/pitch-waveform.mjs', '/project-prompts.mjs', '/project-prompt-ui.mjs', '/damage-logo.svg'].includes(url.pathname)) {
      const file = path.join(here, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
      return serveFile(req, res, file, mimeTypes[path.extname(file)]);
    }
    assert(false, 'Not found.', 404);
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      assert([`127.0.0.1:${port}`, `localhost:${port}`].includes(host), 'Invalid host.', 403);
      if (!['GET', 'HEAD'].includes(req.method)) assert(req.headers.origin === `http://${host}`, 'Same-origin requests only.', 403);
      const url = new URL(req.url, `http://${host}`);
      if (req.method === 'GET') await route(req, res, url);
      else { const work = mutation.then(() => route(req, res, url)); mutation = work.catch(() => {}); await work; }
    } catch (error) {
      if (!res.headersSent) json(res, { error: error.status ? error.message : 'The operation failed. Check the server console.' }, error.status || 500);
      else res.end();
      if (!error.status) console.error(error);
    }
  });
  const pitchTimer = setInterval(() => void scanPitch(), pitchScanInterval); pitchTimer.unref();
  server.on('listening', () => { void scanPitch(); void scanGenerationRetries(); });
  const retryTimer = setInterval(() => void scanGenerationRetries(), generationRetryInterval); retryTimer.unref();
  server.on('close', () => { clearInterval(pitchTimer); clearInterval(retryTimer); });
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const storage = new Store(path.join(here, 'data/projects'));
  for (const project of await storage.list()) await storage.migrateGenerationAssets(project);
  const server = createServer();
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `Damage requires ${DAMAGE_URL}, but the port is already occupied. Run npm run status. No other server was stopped and no alternate port was selected.`
      : `Damage could not start: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(DAMAGE_PORT, DAMAGE_HOST, () => console.log(`Damage · ${DAMAGE_URL}`));
  // Finish in-flight imports/generation requests before exiting. Closing idle
  // keep-alive connections allows a clean restart without touching other apps.
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    server.close(() => { process.exitCode = 0; });
  });
}
