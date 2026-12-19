import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { baseline, categories, incidentConfig, invoke, policyErrors, validateConfig } from '../src/gateway.js';
import { loadLedger, proposeFixture, runDemo, validateScope, verify } from '../src/workflow.js';

async function workspace(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'nightwatch-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('healthy primary returns one successful attempt', async () => {
  const result = await invoke(baseline, 'healthy');
  assert.equal(result.ok, true);
  assert.deepEqual(result.attempts, [{ provider: 'provider-a', outcome: 'success', cancelled: false }]);
});

test('transient primary failure falls back within total attempt limit', async () => {
  const result = await invoke(baseline, 'primary_unavailable');
  assert.equal(result.ok, true);
  assert.deepEqual(result.attempts.map(a => a.provider), ['provider-a', 'provider-b']);
  const limited = await invoke({ ...baseline, maxAttempts: 1 }, 'primary_unavailable');
  assert.equal(limited.ok, false);
  assert.equal(limited.attempts.length, 1);
});

test('slow work is cancelled, fallback succeeds, and overall deadline is bounded', async () => {
  const result = await invoke(baseline, 'slow_primary');
  assert.equal(result.ok, true);
  assert.equal(result.attempts[0]?.cancelled, true);
  assert.ok(result.elapsedMs < 1000, `Unbounded latency: ${result.elapsedMs}`);
  const onlyPrimary = await invoke({ ...baseline, requestDeadlineMs: 30, attemptTimeoutMs: 30, maxAttempts: 1 }, 'slow_primary');
  assert.equal(onlyPrimary.ok, false);
  assert.equal(onlyPrimary.attempts.length, 1);
  assert.equal(onlyPrimary.attempts[0]?.cancelled, true);
  assert.ok(onlyPrimary.elapsedMs < 1000);
});

test('malformed responses are not retried', async () => {
  const result = await invoke(baseline, 'invalid_response');
  assert.equal(result.error, 'response_validation_failed');
  assert.equal(result.attempts.length, 1);
});

test('ineligible routes and unsafe timing are rejected before provider execution', async () => {
  for (const category of ['invalid_model_route', 'deadline_mismatch'] as const) {
    const config = incidentConfig(category);
    assert.ok(policyErrors(config).includes(category));
    const result = await invoke(config, 'healthy');
    assert.equal(result.ok, false);
    assert.equal(result.attempts.length, 0);
  }
});

test('configuration rejects unknown fields, providers, duplicates, and resource abuse', () => {
  for (const value of [null, [], {}, { ...baseline, maxAttempts: Infinity }, { ...baseline, maxAttempts: 5 },
    { ...baseline, primary: 'toString' }, { ...baseline, fallbacks: ['provider-a'] },
    { ...baseline, injected: true }, { ...baseline, attemptTimeoutMs: -1 }, { ...baseline, fallbacks: ['unknown'] }]) {
    assert.throws(() => validateConfig(value));
  }
});

for (const category of categories) {
  test(`${category}: baseline fails and constrained fixture passes protected verification`, async () => {
    const before = incidentConfig(category);
    const broken = await verify(category, before, before);
    assert.ok(broken.some(c => c.result === 'failed'));
    const checks = await verify(category, before, proposeFixture(category, before));
    assert.equal(checks.length, 5);
    assert.ok(checks.every(c => c.result === 'passed'));
  });
}

test('candidate cannot weaken budgets or modify protected fields', async () => {
  const before = incidentConfig('fallback_failure');
  const candidate = { ...proposeFixture('fallback_failure', before), maxAttempts: 4 };
  assert.throws(() => validateScope('fallback_failure', before, candidate), /Protected field/);
  assert.equal((await verify('fallback_failure', before, candidate))[0]?.result, 'failed');
});

test('full demo produces local artifacts without external success claims', async t => {
  const directory = await workspace(t);
  const ledger = await runDemo(directory);
  assert.ok(ledger.findings.every(f => f.state === 'REPORTED'));
  const report = await readFile(join(directory, 'report.md'), 'utf8');
  assert.match(report, /No LLM-generated code/);
  assert.match(report, /quality gate is inconclusive/);
  for (const category of categories) {
    const checks = JSON.parse(await readFile(join(directory, category, 'verification.json'), 'utf8'));
    assert.equal(checks.length, 5);
  }
  await assert.rejects(runDemo(directory), /EEXIST/);
});

test('checkpoint resumes without duplicate findings or completed transitions', async t => {
  const directory = await workspace(t);
  const stopped = await runDemo(directory, { stopAfterReproduction: true });
  assert.equal(stopped.findings[0]?.state, 'REPRODUCED');
  const resumed = await runDemo(directory, { resume: true });
  assert.ok(resumed.findings.every(f => f.state === 'REPORTED'));
  const events = resumed.events.length;
  const repeated = await runDemo(directory, { resume: true });
  assert.equal(repeated.events.length, events);
  assert.equal(repeated.findings.length, 3);
});

test('tampered completed artifact is reverified and blocked on resume', async t => {
  const directory = await workspace(t);
  await runDemo(directory);
  await writeFile(join(directory, 'fallback_failure', 'candidate.json'), JSON.stringify({ ...baseline, maxAttempts: 4 }));
  const resumed = await runDemo(directory, { resume: true });
  assert.equal(resumed.findings[0]?.state, 'BLOCKED');
  assert.match(await readFile(join(directory, 'report.md'), 'utf8'), /BLOCKED/);
});

test('concurrent runner is refused without altering ledger', async t => {
  const directory = await workspace(t);
  await writeFile(join(directory, 'run.lock'), 'another-process');
  await assert.rejects(runDemo(directory), /locked/);
});

test('unknown ledger version and changed baseline are rejected', async t => {
  const directory = await workspace(t);
  await runDemo(directory, { stopAfterReproduction: true });
  const ledger = await loadLedger(directory);
  if (ledger.findings[0]) ledger.findings[0].baseline.maxAttempts = 4;
  await writeFile(join(directory, 'ledger.json'), JSON.stringify(ledger));
  await assert.rejects(loadLedger(directory), /Baseline has changed/);
  await writeFile(join(directory, 'ledger.json'), JSON.stringify({ ...ledger, version: 2 }));
  await assert.rejects(loadLedger(directory), /Unsupported ledger/);
});

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('CLI persists across processes and signals tampering with a failing exit code', async t => {
  const directory = await workspace(t);
  const stopped = await execute(process.execPath, [cli, 'demo', '--dir', directory, '--stop-after-reproduction'], { timeout: 10000 });
  assert.match(stopped.stdout, /Checkpoint saved/);
  const status = await execute(process.execPath, [cli, 'status', '--dir', directory], { timeout: 10000 });
  assert.match(status.stdout, /REPRODUCED/);
  const resumed = await execute(process.execPath, [cli, 'resume', '--dir', directory], { timeout: 10000 });
  assert.equal(resumed.stdout.match(/REPORTED/g)?.length, 3);
  await writeFile(join(directory, 'fallback_failure', 'candidate.json'), JSON.stringify({ ...baseline, maxAttempts: 4 }));
  await assert.rejects(execute(process.execPath, [cli, 'resume', '--dir', directory], { timeout: 10000 }), { code: 1 });
});

test('CLI provides help and rejects ambiguous or unsupported commands', async () => {
  assert.match((await execute(process.execPath, [cli, '--help'])).stdout, /Commands:/);
  for (const args of [['unknown'], ['resume'], ['demo', '--dir'], ['demo', '--unknown'], ['demo', '--dir', 'a', '--dir', 'b']]) {
    await assert.rejects(execute(process.execPath, [cli, ...args], { timeout: 10000 }), { code: 1 });
  }
});
