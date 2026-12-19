# Inference Night Watch

A CLI demo for reliability maintenance of a **synthetic** inference gateway. Detect three configuration regressions, reproduce them, prepare constrained repair candidates, run protected checks, checkpoint progress, and produce a local review handover.

**Current scope:** deterministic configuration-repair fixtures, not AI-generated source repair. No live provider, Omega runtime, Tirion subprocess, Sonar analysis, GitHub publication, or production deployment is invoked. This is a working local prototype, not the complete sponsor-integrated hackathon submission.

## Requirements

- Node.js 22.18 or newer; CI targets 22.18 on Windows and Linux.
- npm and Git. No Docker, credentials, or hosted model needed for this demo.
- Use native Windows PowerShell or a consistent Linux environment; do not share node_modules across WSL and Windows.

## Quick start

```sh
npm ci
npm run check
npm run demo
```

The demo prints its unique run directory under `.nightwatch/`. It intentionally does not reuse prior runs. All three incidents should finish as `REPORTED`; any blocked finding produces a nonzero exit code.

Open the printed `report.md` path in your editor. Each incident has `baseline.json`, `candidate.json`, `verification.json`, and a local `review.md`. No external PR is created.

On machines where Node does not trust an organization-managed CA, use the approved system certificate store with a compatible Node version. On the local Node 26 installation this resolved npm certificate validation without disabling TLS:

```powershell
$env:NODE_USE_SYSTEM_CA = '1'
npm ci
```

For Node versions without system-store support, configure an approved CA using `NODE_EXTRA_CA_CERTS`. Never disable strict SSL or commit certificates/secrets to this repository.

## Demo walkthrough

```sh
npm run build
npm start -- demo --dir .nightwatch/walkthrough --stop-after-reproduction
npm start -- status --dir .nightwatch/walkthrough
npm start -- resume --dir .nightwatch/walkthrough
npm start -- resume --dir .nightwatch/walkthrough
```

Choose a fresh directory for a new walkthrough. The second resume re-verifies artifacts without duplicating findings or completed transitions. The first command stops at a persisted reproduction checkpoint; subsequent commands run in separate processes.

To demonstrate rejection, change a completed `fallback_failure/candidate.json` protected field such as `maxAttempts` from 2 to 4 and resume. The candidate becomes `BLOCKED`, the report records the failure, and the process exits unsuccessfully. This is a deliberate demo action; start a fresh run afterward. Blocked findings are terminal in a run.

An exclusive `run.lock` prevents concurrent writers. Following a hard process crash, confirm the process identified in that file is no longer running before manually removing the stale lock and resuming. Never remove another active runner's lock. Checkpoint writes use same-directory atomic rename; this is process-restart recovery, not a claim of power-loss durability or a hostile-user security boundary.

## Incidents and checks

| Incident | Injected defect | Allowed repair |
| --- | --- | --- |
| Broken fallback | Empty fallback route list | `fallbacks` only |
| Deadline mismatch | Total configured attempt budget exceeds request deadline | `attemptTimeoutMs` only |
| Invalid model route | Text-only provider selected for JSON capability | `primary` only |

Every candidate must pass strict configuration validation, protected-field comparison, route-capability checks, deadline-budget validation, healthy/primary-failure/slow-primary scenarios, and invalid-response rejection. Attempts are capped across the whole request; timed-out work receives an abort signal. No authentication failures or real provider responses are simulated as live evidence.

A local lifecycle is `DISCOVERED → REPRODUCED → PATCH_READY → VERIFIED → REVIEW_READY → REPORTED`, with `BLOCKED` for invalid candidates or failed checks. `REVIEW_READY` only means local review; it does not imply a passing external gate or permission to merge.

## Development

| Command | Purpose |
| --- | --- |
| `npm run build` | Compile strict TypeScript into `dist/` |
| `npm run typecheck` | Check types without emitting files |
| `npm test` | Build and run Node's automated test suite |
| `npm run check` | Typecheck and tests |
| `npm run demo` | Build and execute a fresh complete demo |
| `npm start -- --help` | CLI usage after building |

Runtime code uses Node built-ins only. Development dependencies are pinned in the lockfile. CI installs with `npm ci`, verifies, and runs the demo on Windows and Linux. Hosted CI must run after you push; local verification does not establish hosted CI success.

- `src/gateway.ts`: fake providers, gateway, policy validation, and fault fixtures.
- `src/workflow.ts`: scoped candidates, protected verification, local ledger, and artifacts.
- `src/cli.ts`: demo, status, and resume commands.
- `test/nightwatch.test.ts`: behavior, negative cases, restart, tampering, and locking tests.

## Required before a full hackathon submission

1. Install and validate the event-approved noninteractive Tirion CLI; replace fixtures with isolated, bounded source-code repair workers. Keep publication credentials out of workers.
2. Validate Omega's official APIs and implement a real two-role workflow with durable restart behavior. Current JSON checkpoints do **not** demonstrate Omega durability.
3. Integrate SonarQube Cloud, wait for analysis completion, and match each quality gate to the candidate revision. Current gate status is **inconclusive/not run**, never passed.
4. Add authorized GitHub branch/PR publication with stable operation identifiers and reconciliation. Current review drafts are local files only.
5. Independently verify source patches against trusted acceptance tests; a Git worktree alone is not a sandbox.
6. Record the required uninterrupted six-hour session and separate crash/restart footage. No such run has been performed by this setup.
7. Confirm event ownership, tool-use, registration, and submission rules. This foundation was created with Devin, not Tirion; disclose that and check eligibility before submission.

No secrets are required for current commands. Add credentials only when configuring a real integration, never in source, artifacts, or chat. The supplied `Inference_Night_Watch_Blueprint.txt` remains the design reference and has not been altered.
