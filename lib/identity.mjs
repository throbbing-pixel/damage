import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Damage owns this port. Shared shell/.env PORT settings must not redirect it
// into Outbreak (4173) or a test server. Tests bind to OS-assigned ports.
export const DAMAGE_PORT = 4180;
export const DAMAGE_HOST = '127.0.0.1';
export const DAMAGE_URL = `http://${DAMAGE_HOST}:${DAMAGE_PORT}`;
export const DAMAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DAMAGE_INSTANCE = createHash('sha256').update(DAMAGE_ROOT).digest('hex').slice(0, 24);

export function isDamage(health) {
  return health?.app === 'damage' && health.instance === DAMAGE_INSTANCE && Number.isSafeInteger(health.pid) && health.pid > 1;
}
