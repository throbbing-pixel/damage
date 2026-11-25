export function seedInput(value, previous = -1) {
  const text = String(value ?? '').trim();
  const seed = Number(text);
  const valid = /^(?:-1|[0-9]+)$/.test(text) && Number.isInteger(seed) && seed >= -1 && seed <= 4294967295;
  return { valid, value: valid ? seed : previous, error: valid ? '' : 'Enter −1 for random, or a whole number from 0 to 4,294,967,295.' };
}
