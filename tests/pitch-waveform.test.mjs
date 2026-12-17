import test from 'node:test';
import assert from 'node:assert/strict';
import { pitchPoints, pitchAt } from '../public/pitch-waveform.mjs';

test('pitch feedback uses saved timing, octave and tolerance, without filling unvoiced gaps', () => {
  const settings = { start: .5, end: 3.1, targetMidi: 64, toleranceCents: 25 };
  const frames = [
    {time: .475, midi: 64}, {time: .5, midi: 63.75}, {time: .525, midi: 64.3},
    {time: 1, midi: 52}, {time: 3.1, midi: 64}, {time: 3.125, midi: 64}
  ];
  const points = pitchPoints({settings, frames});
  assert.deepEqual(points.map(f => f.onTarget), [true, false, false, true]);
  assert.equal(pitchAt(points, .51).cents, -25);
  assert.equal(pitchAt(points, .999).cents, -1200);
  assert.equal(pitchAt(points, .6), undefined);
  assert.equal(pitchAt(pitchPoints({settings, frames:[]}), 1), undefined);
});
