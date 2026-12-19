import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { baseline, categories, incidentConfig, invoke, policyErrors, reproduction, validateConfig, type Category, type GatewayConfig, type GatewayResult } from './gateway.js';

export type State = 'DISCOVERED' | 'REPRODUCED' | 'PATCH_READY' | 'VERIFIED' | 'REVIEW_READY' | 'REPORTED' | 'BLOCKED';
export interface Check { name: string; result: 'passed' | 'failed'; detail: string }
export interface Finding {
  id: Category;
  state: State;
  baseline: GatewayConfig;
  evidence?: GatewayResult;
  candidate?: GatewayConfig;
  checks?: Check[];
  error?: string;
}
export interface Ledger {
  version: 1;
  mode: 'deterministic-fixture';
  findings: Finding[];
  events: { finding: Category; state: State; timestamp: string }[];
}
const editableFields: Record<Category, readonly (keyof GatewayConfig)[]> = {
  fallback_failure: ['fallbacks'], deadline_mismatch: ['attemptTimeoutMs'], invalid_model_route: ['primary']
};

export function proposeFixture(category: Category, before: GatewayConfig): GatewayConfig {
  const candidate = structuredClone(before);
  if (category === 'fallback_failure') candidate.fallbacks = [...baseline.fallbacks];
  if (category === 'deadline_mismatch') candidate.attemptTimeoutMs = baseline.attemptTimeoutMs;
  if (category === 'invalid_model_route') candidate.primary = baseline.primary;
  return candidate;
}

export function validateScope(category: Category, before: GatewayConfig, candidate: unknown): asserts candidate is GatewayConfig {
  validateConfig(candidate);
  for (const key of Object.keys(before) as (keyof GatewayConfig)[]) {
    if (!editableFields[category].includes(key) && JSON.stringify(before[key]) !== JSON.stringify(candidate[key])) {
      throw new Error(`Protected field changed: ${key}`);
    }
  }
  if (policyErrors(candidate).length) throw new Error('Candidate violates route or deadline policy');
}

export async function verify(category: Category, before: GatewayConfig, candidate: unknown): Promise<Check[]> {
  const checks: Check[] = [];
  try {
    validateScope(category, before, candidate);
    checks.push({ name: 'scope_and_policy', result: 'passed', detail: 'Only allowlisted configuration fields changed' });
  } catch (error) {
    return [{ name: 'scope_and_policy', result: 'failed', detail: String(error) }];
  }
  for (const scenario of ['healthy', 'primary_unavailable', 'slow_primary', 'invalid_response'] as const) {
    const outcome = await invoke(candidate, scenario);
    const success = scenario === 'invalid_response'
      ? !outcome.ok && outcome.error === 'response_validation_failed' && outcome.attempts.length === 1
      : outcome.ok;
    const bounded = outcome.attempts.length <= candidate.maxAttempts;
    const cancelled = scenario !== 'slow_primary' || outcome.attempts.some(a => a.cancelled);
    checks.push({ name: scenario, result: success && bounded && cancelled ? 'passed' : 'failed', detail: JSON.stringify(outcome) });
  }
  return checks;
}

async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'w' });
  await rename(temporary, path);
}

export async function loadLedger(directory: string): Promise<Ledger> {
  const value: unknown = JSON.parse(await readFile(join(directory, 'ledger.json'), 'utf8'));
  const ledger = value as Ledger;
  if (ledger?.version !== 1 || ledger.mode !== 'deterministic-fixture' || !Array.isArray(ledger.findings) || !Array.isArray(ledger.events)) throw new Error('Unsupported ledger');
  if (ledger.findings.length !== categories.length || new Set(ledger.findings.map(f => f.id)).size !== categories.length) throw new Error('Invalid finding set');
  const states: readonly string[] = ['DISCOVERED', 'REPRODUCED', 'PATCH_READY', 'VERIFIED', 'REVIEW_READY', 'REPORTED', 'BLOCKED'];
  for (const finding of ledger.findings) {
    if (!categories.includes(finding.id) || !states.includes(finding.state)) throw new Error('Invalid finding');
    validateConfig(finding.baseline);
    if (JSON.stringify(finding.baseline) !== JSON.stringify(incidentConfig(finding.id))) throw new Error('Baseline has changed');
  }
  return ledger;
}

function markdown(ledger: Ledger): string {
  const lines = ['# Inference Night Watch — local demo handover', '',
    'Mode: deterministic repair fixtures against synthetic providers. No LLM-generated code, live provider evaluation, external analysis, or PR publication occurred.', '',
    '| Incident | State | Checks |', '| --- | --- | --- |'];
  for (const f of ledger.findings) lines.push(`| ${f.id} | ${f.state} | ${f.checks?.filter(c => c.result === 'passed').length ?? 0}/${f.checks?.length ?? 0} |`);
  lines.push('', '## Review artifacts', '', 'Each incident directory contains baseline evidence, a candidate configuration, protected verification results, and a local draft review. No source files were repaired.', '',
    '## External integration status', '', '- Tirion: not connected; deterministic fixture used.', '- Omega: not connected; local JSON checkpoints only.', '- SonarQube: not run; external quality gate is inconclusive.', '- GitHub: no branch, commit, or pull request created.', '- Live providers and spending: disabled.', '',
    'REVIEW_READY means local review only, not approval to merge. Resume re-verifies completed candidates; do not edit the ledger while a run is active.');
  for (const f of ledger.findings.filter(f => f.error)) lines.push('', `Blocked ${f.id}: ${f.error}`);
  return lines.join('\n') + '\n';
}

export async function runDemo(directory: string, options: { resume?: boolean; stopAfterReproduction?: boolean } = {}): Promise<Ledger> {
  await mkdir(directory, { recursive: true });
  const lock = await open(join(directory, 'run.lock'), 'wx').catch(() => {
    throw new Error('Run directory is locked. Stop the other process; after a hard crash, confirm it has exited and remove run.lock before resuming.');
  });
  try {
    await lock.writeFile(String(process.pid));
    let ledger: Ledger;
    if (options.resume) ledger = await loadLedger(directory);
    else {
      const existing = await open(join(directory, 'ledger.json'), 'wx');
      await existing.close();
      ledger = { version: 1, mode: 'deterministic-fixture', findings: categories.map(id => ({ id, state: 'DISCOVERED', baseline: incidentConfig(id) })), events: [] };
      await atomicJson(join(directory, 'ledger.json'), ledger);
    }
    const transition = async (finding: Finding, state: State): Promise<void> => {
      finding.state = state;
      ledger.events.push({ finding: finding.id, state, timestamp: new Date().toISOString() });
      await atomicJson(join(directory, 'ledger.json'), ledger);
    };
    for (const finding of ledger.findings) {
      if (finding.state === 'BLOCKED') continue;
      const artifacts = join(directory, finding.id);
      await mkdir(artifacts, { recursive: true });
      try {
        if (finding.state === 'DISCOVERED') {
          finding.evidence = await invoke(finding.baseline, reproduction(finding.id));
          if (finding.evidence.ok) throw new Error('Incident did not reproduce');
          await atomicJson(join(artifacts, 'baseline.json'), finding.evidence);
          await transition(finding, 'REPRODUCED');
          if (options.stopAfterReproduction) return ledger;
        }
        if (finding.state === 'REPRODUCED') {
          finding.candidate = proposeFixture(finding.id, finding.baseline);
          await atomicJson(join(artifacts, 'candidate.json'), finding.candidate);
          await transition(finding, 'PATCH_READY');
        }
        const candidate: unknown = JSON.parse(await readFile(join(artifacts, 'candidate.json'), 'utf8'));
        finding.checks = await verify(finding.id, finding.baseline, candidate);
        await atomicJson(join(artifacts, 'verification.json'), finding.checks);
        if (finding.checks.some(c => c.result !== 'passed')) throw new Error('Protected verification failed');
        finding.candidate = candidate as GatewayConfig;
        const completed = finding.state === 'REPORTED';
        if (!completed) await transition(finding, 'VERIFIED');
        await writeFile(join(artifacts, 'review.md'), `# Local draft: ${finding.id}\n\nSynthetic configuration repair; human review required.\n\nAllowed fields: ${editableFields[finding.id].join(', ')}\n\nBefore:\n\n\`\`\`json\n${JSON.stringify(finding.baseline, null, 2)}\n\`\`\`\n\nAfter:\n\n\`\`\`json\n${JSON.stringify(candidate, null, 2)}\n\`\`\`\n\nExternal Sonar quality gate: inconclusive (not configured). No PR was published.\n`);
        if (!completed) await transition(finding, 'REVIEW_READY');
      } catch (error) {
        finding.error = String(error);
        await transition(finding, 'BLOCKED');
      }
    }
    await writeFile(join(directory, 'report.md'), markdown(ledger));
    for (const finding of ledger.findings) if (finding.state === 'REVIEW_READY') await transition(finding, 'REPORTED');
    await writeFile(join(directory, 'report.md'), markdown(ledger));
    return ledger;
  } finally {
    await lock.close();
    const { unlink } = await import('node:fs/promises');
    await unlink(join(directory, 'run.lock'));
  }
}
