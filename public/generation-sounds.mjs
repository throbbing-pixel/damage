import { criteriaFor, reviewDigest } from './reviews.mjs';
const preferenceKey = 'damage-generation-sounds';
export function generationOutcome(job, project) {
  if (!job.assetId && ['failed', 'cancelled', 'expired', 'submission_unknown', 'download_pending'].includes(job.status)) return 'error';
  if (!job.assetId && job.status !== 'succeeded') return null;
  const criteria = criteriaFor(job), configured = project?.reviewCriteria || criteria;
  const automatic = new Set(criteria.filter(c => configured.find(p=>p.id === c.id)?.evaluator?.automatic
    && (!project || (project.pitchAutomaticSince?.[c.id] && job.createdAt >= project.pitchAutomaticSince[c.id]))).map(c=>c.id));
  const runs = (job.pitchAnalyses || []).filter(run=>run.assetId === job.assetId);
  for (const run of runs) if (run.automatic) automatic.add(run.criterionId);
  const reviewedOutcome = () => job.overallReview === 'fail' || reviewDigest(job).fail.length ? 'failure' : 'success';
  if (!automatic.size) return reviewedOutcome();
  if (!job.assetId) return null;
  let failed = false, errored = false;
  for (const id of automatic) {
    if (job.pitchSetupErrors?.[id]) { errored = true; continue; }
    const run = runs.find(r=>r.criterionId === id);
    if (!run || ['queued','running'].includes(run.status)) return null;
    if (['fail','inconclusive'].includes(run.status)) failed = true;
    else if (run.status !== 'pass') errored = true;
  }
  return errored ? 'error' : failed ? 'failure' : reviewedOutcome();
}
export function createCompletionTracker() {
  const projects = new Map();
  return {
    baseline(projectId, jobs, project) { projects.set(projectId, new Map(jobs.map(j => [j.id, generationOutcome(j, project)]))); },
    observe(projectId, jobs, project) {
      const previous = projects.get(projectId), outcomes = [];
      for (const job of jobs) {
        const outcome = generationOutcome(job, project);
        if (previous && outcome && previous.get(job.id) !== outcome) outcomes.push(outcome);
      }
      projects.set(projectId, new Map(jobs.map(j => [j.id, generationOutcome(j, project) || previous?.get(j.id) || null])));
      return outcomes;
    },
  };
}
export function createGenerationSounds({ storage = globalThis.localStorage, AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext } = {}) {
  let enabled = storage.getItem(preferenceKey) !== 'off', context, timer, pending;
  const tracker = createCompletionTracker();
  async function arm() {
    if (!enabled || !AudioContext) return false;
    try {
      context ||= new AudioContext();
      if (context.state === 'suspended') await context.resume();
      return context.state === 'running';
    } catch { return false; }
  }
  function tone(frequency, start, duration, level, type = 'sine') {
    const osc = context.createOscillator(), gain = context.createGain();
    osc.type = type; osc.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain); gain.connect(context.destination);
    osc.start(start); osc.stop(start + duration + 0.02);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }
  async function play(outcome) {
    if (!await arm() || !enabled) return;
    const at = context.currentTime + 0.015;
    if (outcome === 'error') {
      tone(180, at, 0.10, 0.045, 'square');
      tone(180, at + 0.15, 0.10, 0.045, 'square');
      tone(120, at + 0.30, 0.25, 0.045, 'square');
    } else if (outcome === 'failure') {
      tone(330, at, 0.22, 0.11, 'triangle');
      tone(220, at + 0.23, 0.35, 0.10, 'triangle');
    } else {
      // A soft bell with quiet upper partials, followed by a higher chime.
      for (const [delay, fundamental] of [[0, 880], [0.18, 1174.66]]) {
        tone(fundamental, at + delay, 0.85, 0.12);
        tone(fundamental * 2.76, at + delay, 0.5, 0.025);
      }
    }
  }
  function queue(outcomes) {
    if (!enabled || !outcomes.length) return;
    const priority = {success:0,failure:1,error:2};
    const next = outcomes.reduce((a,b)=>priority[a] >= priority[b] ? a : b);
    if (!pending || priority[next] > priority[pending]) pending = next;
    clearTimeout(timer);
    timer = setTimeout(() => { const outcome = pending; pending = null; void play(outcome); }, 200);
  }
  return {
    get enabled() { return enabled; },
    arm,
    baseline: tracker.baseline,
    observe(projectId, jobs, project) { queue(tracker.observe(projectId, jobs, project)); },
    setEnabled(value) {
      enabled = Boolean(value); storage.setItem(preferenceKey, enabled ? 'on' : 'off');
      clearTimeout(timer); pending = null;
      if (enabled) void arm();
    },
    async preview() { await play('success'); if (enabled) { setTimeout(() => void play('failure'), 1100); setTimeout(() => void play('error'), 2000); } },
  };
}
