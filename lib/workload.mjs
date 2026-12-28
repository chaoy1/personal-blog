import { isIP } from 'node:net';
import { AsyncLocalStorage } from 'node:async_hooks';
const requests = new AsyncLocalStorage();
/** @template T
 * @param {string} operation
 * @param {()=>T} task
 * @param {number} [timeout]
 * @returns {T}
 */
export function requestContext(operation, task, timeout = 110000) {
  const start = Date.now();
  return requests.run(
    { operation, start, id: crypto.randomUUID(), signal: AbortSignal.timeout(timeout), end: start + timeout },
    task,
  );
}
export function deadline() {
  const context = requests.getStore();
  if (!context) return undefined;
  if (Date.now() >= context.end) throw new DOMException('Request expired', 'TimeoutError');
  return context.signal;
}
export function diagnose(stage, error, details = {}) {
  const context = requests.getStore();
  const code = error?.code ?? error?.name;
  console.error(
    JSON.stringify({
      operation: context?.operation,
      requestId: context?.id,
      elapsedMs: context ? Date.now() - context.start : undefined,
      stage,
      code: typeof code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : 'unknown',
      ...details,
    }),
  );
}
// Next route bundles may have different module instances within one process.
const slot = Symbol.for('zhishi.largeWrite');
export function enterHeavy() {
  if (globalThis[slot]) return null;
  const owner = Symbol();
  globalThis[slot] = owner;
  return () => {
    if (globalThis[slot] === owner) delete globalThis[slot];
  };
}
export function loginClient(headers, env) {
  if (env.VERCEL === '1')
    return (headers.get('x-vercel-forwarded-for') || headers.get('x-forwarded-for') || 'unknown')
      .split(',')[0]
      .trim();
  const ip = headers.get('x-real-ip')?.trim();
  // Node accepts scoped IPv6 addresses, but URL cannot normalize their zone IDs.
  if (env.TRUST_PROXY_IP !== '1' || !ip || ip.includes('%') || !isIP(ip)) return 'local';
  return isIP(ip) === 6 ? new URL('http://[' + ip + ']/').hostname : ip;
}
