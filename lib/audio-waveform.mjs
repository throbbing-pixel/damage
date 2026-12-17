import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const decode = promisify(execFile);
const rate = 16000;
const step = 0.005;

// Return only peak magnitudes. Keep quiet lead-ins and tails outside the scored interval.
export async function audioWaveform(file) {
  const { stdout } = await decode(process.env.PITCH_FFMPEG || 'ffmpeg', [
    '-v', 'error', '-nostdin', '-i', file, '-t', '120', '-vn', '-ac', '1',
    '-ar', String(rate), '-f', 's16le', '-'
  ], { encoding: 'buffer', timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
  const peaks = [];
  const stride = rate * step * 2;
  for (let i = 0; i < stdout.length; i += stride) {
    let peak = 0;
    const end = Math.min(i + stride, stdout.length);
    for (let j = i; j < end; j += 2) peak = Math.max(peak, Math.abs(stdout.readInt16LE(j)));
    peaks.push(peak);
  }
  return { peaks, step };
}
