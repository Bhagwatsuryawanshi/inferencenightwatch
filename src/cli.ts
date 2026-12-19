import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadLedger, runDemo } from './workflow.js';

async function main(): Promise<void> {
  const [command = 'help', ...args] = process.argv.slice(2);
  if (command === 'help' || command === '--help') {
    console.log('Inference Night Watch\n\nCommands:\n  demo [--dir PATH] [--stop-after-reproduction]\n  resume --dir PATH\n  status --dir PATH\n\nLocal synthetic providers and deterministic configuration repair only.');
    return;
  }
  if (!['demo', 'resume', 'status'].includes(command)) throw new Error(`Unknown command: ${command}`);
  let directory: string | undefined;
  let stopAfterReproduction = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir') {
      const value = args[++i];
      if (!value || value.startsWith('--') || directory) throw new Error('Provide exactly one path after --dir');
      directory = resolve(value);
    } else if (arg === '--stop-after-reproduction' && command === 'demo') stopAfterReproduction = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!directory && command !== 'demo') throw new Error('--dir is required');
  directory ??= resolve('.nightwatch', `run-${randomUUID()}`);
  const ledger = command === 'status'
    ? await loadLedger(directory)
    : await runDemo(directory, { resume: command === 'resume', stopAfterReproduction });
  console.log(`\nInference Night Watch | deterministic-fixture\nRun directory: ${directory}\n`);
  for (const finding of ledger.findings) {
    console.log(`${finding.id.padEnd(22)} ${finding.state}${finding.error ? `: ${finding.error}` : ''}`);
  }
  console.log('\nExternal integrations: Tirion/Omega/Sonar/GitHub not connected. No production changes.');
  if (stopAfterReproduction) console.log(`Checkpoint saved. Resume with: npm start -- resume --dir "${directory}"`);
  else if (command !== 'status') console.log(`Handover: ${join(directory, 'report.md')}`);
  if (ledger.findings.some(f => f.state === 'BLOCKED')) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
