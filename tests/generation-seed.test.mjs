import test from 'node:test';
import assert from 'node:assert/strict';
import { seedInput } from '../public/generation-seed.mjs';

test('seed accepts random, zero, and the full unsigned 32-bit range', () => {
  for (const text of ['-1', '0', '12345', '4294967295']) {
    assert.deepEqual(seedInput(text), { valid: true, value: Number(text), error: '' });
  }
});
test('clearing or partially typing does not silently change the saved seed to zero', () => {
  for (const text of ['', ' ', '-', '+', '1e', 'abc']) {
    const state = seedInput(text, 12345);
    assert.equal(state.valid, false);
    assert.equal(state.value, 12345);
    assert.ok(state.error);
  }
  assert.equal(seedInput('').value, -1);
});
test('invalid, fractional, exponential and out-of-range seeds cannot be submitted', () => {
  for (const text of ['-2', '1.5', '4294967296', 'Infinity', '1e3', '+1', '0xff']) {
    assert.equal(seedInput(text).valid, false, text);
  }
  assert.equal(seedInput(' 42 ').value, 42);
});
