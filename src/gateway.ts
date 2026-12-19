import { setTimeout as delay } from 'node:timers/promises';

export type Scenario = 'healthy' | 'primary_unavailable' | 'slow_primary' | 'invalid_response' | 'ineligible_route';
export type Category = 'fallback_failure' | 'deadline_mismatch' | 'invalid_model_route';
export interface GatewayConfig {
  requestDeadlineMs: number;
  attemptTimeoutMs: number;
  maxAttempts: number;
  primary: string;
  fallbacks: string[];
}
export interface Attempt { provider: string; outcome: string; cancelled: boolean }
export interface GatewayResult { ok: boolean; attempts: Attempt[]; elapsedMs: number; error?: string }
export const providers: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'provider-a': Object.freeze(['json']),
  'provider-b': Object.freeze(['json']),
  'text-only': Object.freeze(['text'])
});
export const baseline: GatewayConfig = {
  requestDeadlineMs: 120, attemptTimeoutMs: 30, maxAttempts: 2,
  primary: 'provider-a', fallbacks: ['provider-b']
};

export function validateConfig(value: unknown): asserts value is GatewayConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Configuration must be an object');
  const c = value as Record<string, unknown>;
  const keys = ['requestDeadlineMs', 'attemptTimeoutMs', 'maxAttempts', 'primary', 'fallbacks'];
  if (Object.keys(c).length !== keys.length || keys.some(key => !Object.hasOwn(c, key))) throw new Error('Unexpected configuration fields');
  for (const key of ['requestDeadlineMs', 'attemptTimeoutMs', 'maxAttempts']) {
    if (!Number.isSafeInteger(c[key]) || Number(c[key]) < 1) throw new Error(`Invalid ${key}`);
  }
  if (Number(c.requestDeadlineMs) > 1000 || Number(c.attemptTimeoutMs) > 1000 || Number(c.maxAttempts) > 4) throw new Error('Resource limit exceeded');
  if (typeof c.primary !== 'string' || !Object.hasOwn(providers, c.primary)) throw new Error('Unknown primary');
  if (!Array.isArray(c.fallbacks) || c.fallbacks.some(p => typeof p !== 'string' || !Object.hasOwn(providers, p))) throw new Error('Unknown fallback');
  if (c.fallbacks.length > 3 || new Set([c.primary, ...c.fallbacks]).size !== c.fallbacks.length + 1) throw new Error('Duplicate or excessive routes');
}

export function policyErrors(config: GatewayConfig): string[] {
  validateConfig(config);
  const errors: string[] = [];
  if (config.attemptTimeoutMs * config.maxAttempts > config.requestDeadlineMs) errors.push('deadline_mismatch');
  if ([config.primary, ...config.fallbacks].some(p => !providers[p]?.includes('json'))) errors.push('invalid_model_route');
  return errors;
}

export async function invoke(config: GatewayConfig, scenario: Scenario): Promise<GatewayResult> {
  validateConfig(config);
  const started = performance.now();
  const attempts: Attempt[] = [];
  const result = (ok: boolean, error?: string): GatewayResult => ({
    ok, attempts, elapsedMs: performance.now() - started, ...(error ? { error } : {})
  });
  const errors = policyErrors(config);
  if (errors.length) return result(false, errors.join(', '));
  for (const provider of [config.primary, ...config.fallbacks].slice(0, config.maxAttempts)) {
    const remaining = config.requestDeadlineMs - (performance.now() - started);
    if (remaining <= 0) return result(false, 'request_deadline_exceeded');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(config.attemptTimeoutMs, remaining));
    try {
      if (provider === 'provider-a' && scenario === 'primary_unavailable') {
        attempts.push({ provider, outcome: 'transient_failure', cancelled: false });
        continue;
      }
      if (provider === 'provider-a' && scenario === 'slow_primary') {
        await delay(2000, undefined, { signal: controller.signal });
      }
      if (scenario === 'invalid_response') {
        attempts.push({ provider, outcome: 'invalid_response', cancelled: false });
        return result(false, 'response_validation_failed');
      }
      attempts.push({ provider, outcome: 'success', cancelled: false });
      return result(true);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      attempts.push({ provider, outcome: 'attempt_timeout', cancelled: true });
    } finally {
      clearTimeout(timer);
    }
  }
  return result(false, 'attempts_exhausted');
}

export function incidentConfig(category: Category): GatewayConfig {
  const config = structuredClone(baseline);
  if (category === 'fallback_failure') config.fallbacks = [];
  if (category === 'deadline_mismatch') config.attemptTimeoutMs = 100;
  if (category === 'invalid_model_route') config.primary = 'text-only';
  return config;
}

export const categories: readonly Category[] = ['fallback_failure', 'deadline_mismatch', 'invalid_model_route'];
export function reproduction(category: Category): Scenario {
  return category === 'fallback_failure' ? 'primary_unavailable' : category === 'deadline_mismatch' ? 'slow_primary' : 'ineligible_route';
}
