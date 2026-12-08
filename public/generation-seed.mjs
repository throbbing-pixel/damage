export function seedInput(value, previous = -1) {
  const text = String(value ?? '').trim();
  const seed = Number(text);
  const valid = /^(?:-1|[0-9]+)$/.test(text) && Number.isInteger(seed) && seed >= -1 && seed <= 4294967295;
  return { valid, value: valid ? seed : previous, error: valid ? '' : 'Enter −1 for random, or a whole number from 0 to 4,294,967,295.' };
}

export function seedSequence(mode, input, count = 1) {
  if (['random','provider-random'].includes(mode)) return { valid: true, value: -1, error: '' };
  const parsed = seedInput(input);
  if (!parsed.valid || parsed.value < 0) return { ...parsed, valid: false, error: 'Enter a seed from 0 to 4,294,967,295.' };
  if (mode === 'sequence' && parsed.value + count - 1 > 4294967295) return { ...parsed, valid: false, error: 'This sequence exceeds 4,294,967,295. Choose a lower starting seed.' };
  return parsed;
}
export function recordedSeed(job) {
  if (!job) return '';
  const value = job.draft?.seed, selection = job.seedSelection;
  if (selection?.mode === 'provider-random' || job.draft?.provider === 'higgsfield' || job.draft?.model === 'kling_4') return 'Service-chosen random seed · seed unavailable from provider';
  if (!Number.isInteger(value) || value < 0) return 'Seed not recorded — provider chose it';
  const detail = selection?.mode === 'sequence' ? `sequence, take ${selection.index + 1}` : selection?.mode === 'repeat' ? 'reused from original take' : selection?.mode === 'random' ? 'randomly chosen by DAMAGE' : 'fixed';
  return `Seed ${value} · ${detail}`;
}
