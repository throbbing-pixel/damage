import { randomInt } from 'node:crypto';
import { assert, providers } from './domain.mjs';

export const MAX_SEED = 4294967295;
export function supportsSeed(draft) {
  const provider = providers.find(p => p.id === (draft.provider || 'modelark'));
  return provider?.id !== 'higgsfield' && provider?.models.find(m => m.id === draft.model)?.supportsSeed !== false;
}
export function randomSeed(excluded = new Set(), draw = () => randomInt(0, MAX_SEED + 1)) {
  let value;
  do { value = draw(); } while (excluded.has(value));
  assert(Number.isInteger(value) && value >= 0 && value <= MAX_SEED, 'Invalid random seed.');
  return value;
}
export function generationSeeds(draft, count, draw) {
  if (!supportsSeed(draft) || draft.seedMode === 'provider-random') return Array.from({ length: count }, () => ({ seed: -1, selection: { mode: 'provider-random', seed: null } }));
  const mode = draft.seedMode || (draft.seed === -1 ? 'random' : 'fixed');
  assert(['random','sequence','fixed'].includes(mode), 'Choose a supported seed mode.');
  if (mode !== 'random') assert(Number.isInteger(draft.seed) && draft.seed >= 0 && draft.seed <= MAX_SEED, 'Enter a starting seed from 0 to 4,294,967,295.');
  assert(mode !== 'sequence' || draft.seed + count - 1 <= MAX_SEED, 'The seed sequence exceeds 4,294,967,295. Choose a lower starting seed.');
  const used = new Set();
  return Array.from({ length: count }, (_, index) => {
    const seed = mode === 'random' ? randomSeed(used, draw) : draft.seed + (mode === 'sequence' ? index : 0);
    used.add(seed);
    return { seed, selection: { mode, seed, ...(mode === 'sequence' ? { startingSeed: draft.seed, index } : {}) } };
  });
}
export function retrySeed(source, newSeed = false) {
  const draft = structuredClone(source.draft);
  assert(!newSeed || supportsSeed(draft), 'This model does not expose seed selection.');
  assert(!newSeed || !source.sourceDraftJobId, 'To vary the seed, rerun the original draft rather than its final render.');
  if (!supportsSeed(draft) || (!newSeed && source.seedSelection?.mode === 'provider-random')) return { draft: { ...draft, seed: -1 }, selection: { mode: 'provider-random', seed: null } };
  const known = Number.isInteger(draft.seed) && draft.seed >= 0;
  if (source.sourceDraftJobId && !known) return { draft, selection: { mode: 'repeat', seed: null, originalJobId: source.id, originalSeedUnknown: true } };
  if (newSeed || !known) draft.seed = randomSeed(known ? new Set([draft.seed]) : new Set());
  return { draft, selection: { mode: newSeed || !known ? 'random' : 'repeat', seed: draft.seed, originalJobId: source.id, ...(known && !newSeed ? { originalMode: source.seedSelection?.originalMode || source.seedSelection?.mode || draft.seedMode || 'fixed', ...(source.seedSelection?.startingSeed !== undefined ? { startingSeed: source.seedSelection.startingSeed, index: source.seedSelection.index } : {}) } : {}), ...(!known ? { originalSeedUnknown: true } : {}) } };
}
export function seededPayload(payload, draft) {
  if (draft.provider === 'runway' && draft.seed === -1) { const { seed, ...rest } = payload; return rest; }
  return supportsSeed(draft) ? { ...payload, seed: draft.seed } : payload;
}
