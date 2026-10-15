const preferenceKey = 'damage-generation-sounds';
export function generationOutcome(job) {
  if (job.assetId) return 'success';
  if (['failed', 'cancelled', 'expired', 'submission_unknown', 'download_pending'].includes(job.status)) return 'failure';
  return job.status === 'succeeded' ? 'success' : null;
}
export function createCompletionTracker() {
  const projects = new Map();
  return {
    baseline(projectId, jobs) { projects.set(projectId, new Map(jobs.map(j => [j.id, generationOutcome(j)]))); },
    observe(projectId, jobs) {
      const previous = projects.get(projectId), outcomes = [];
      for (const job of jobs) {
        const outcome = generationOutcome(job);
        if (previous && outcome && previous.get(job.id) !== outcome) outcomes.push(outcome);
      }
      projects.set(projectId, new Map(jobs.map(j => [j.id, generationOutcome(j)])));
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
    if (outcome === 'failure') {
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
    if (!pending || outcomes.includes('failure')) pending = outcomes.includes('failure') ? 'failure' : 'success';
    clearTimeout(timer);
    timer = setTimeout(() => { const outcome = pending; pending = null; void play(outcome); }, 200);
  }
  return {
    get enabled() { return enabled; },
    arm,
    baseline: tracker.baseline,
    observe(projectId, jobs) { queue(tracker.observe(projectId, jobs)); },
    setEnabled(value) {
      enabled = Boolean(value); storage.setItem(preferenceKey, enabled ? 'on' : 'off');
      clearTimeout(timer); pending = null;
      if (enabled) void arm();
    },
    async preview() { await play('success'); if (enabled) setTimeout(() => void play('failure'), 1100); },
  };
}
