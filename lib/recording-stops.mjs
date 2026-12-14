import { readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assert } from './domain.mjs';

export async function readStops(dir) {
  try { return JSON.parse(await readFile(path.join(dir, 'recording-stops.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

export const onHold = stops => stops.some(stop => stop.kind === 'decision' && !stop.resolvedAt);

// Called inside the server's serialized mutation queue. Keep media outside project snapshots.
export async function saveStop(dir, project, input, id) {
  const stops = await readStops(dir);
  const previous = stops.find(s => s.id === id);
  assert(!id || previous, 'Recording stop not found.', 404);
  assert(!previous || previous.revision === input.revision, 'This stop changed. Reopen the log before editing.', 409);
  const now = new Date().toISOString();
  const stop = previous ? { ...previous } : { id: randomUUID(), createdAt: now, revision: 0 };
  if (!previous) {
    const v = input.view;
    assert(v && ['composer','generations','assets'].includes(v.mode) && JSON.stringify(v).length < 150000, 'Invalid recording view.');
    assert(!v.promptId || project.prompts?.some(p => p.id === v.promptId), 'Unknown prompt.');
    for (const jobId of [v.jobId, v.board?.take]) {
      assert(!jobId || project.jobs.some(j => j.id === jobId), 'Unknown take.');
    }
    assert(['decision','recording'].includes(input.kind), 'Choose a stop type.');
    stop.kind = input.kind;
    stop.view = v;
  }
  for (const [field, limit] of Object.entries({title:160, tags:300, finding:4000, narration:4000})) {
    const value = input[field] ?? previous?.[field] ?? '';
    assert(typeof value === 'string' && value.length <= limit, 'Invalid ' + field + '.');
    stop[field] = value.trim();
  }
  assert(stop.title, 'Name this stop.');
  if (previous && input.resolve === true && stop.kind === 'decision') stop.resolvedAt ||= now;
  if (typeof input.recorded === 'boolean') stop.recorded = input.recorded;
  if (input.image) {
    assert(!previous && typeof input.image === 'string' && input.image.startsWith('/9j/'), 'Expected a JPEG screenshot.');
    await writeFile(path.join(dir, stop.id + '.jpg'), Buffer.from(input.image, 'base64'), { flag:'wx' });
    stop.image = true;
  }
  stop.revision++;
  stop.updatedAt = now;
  if (previous) stops[stops.indexOf(previous)] = stop;
  else stops.push(stop);
  const file = path.join(dir, 'recording-stops.json');
  await writeFile(file + '.tmp', JSON.stringify(stops, null, 2));
  await rename(file + '.tmp', file);
  return stops;
}
