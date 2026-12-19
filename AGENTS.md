# Project guidance

- This is a strict TypeScript ESM project targeting Node.js 22.18+. Runtime code uses Node built-ins.
- Install locked dependencies with `npm ci`. Build with `npm run build`; verify with `npm run check`; run the local demo with `npm run demo`.
- Sources are in `src/`; tests use `node:test` in `test/` and compile into `dist/`.
- Demo outputs are ignored under `.nightwatch/`. New demo runs use unique directories; resume via `npm start -- resume --dir PATH`.
- Never describe deterministic configuration fixtures as Tirion-generated repairs, local checkpoints as Omega execution, local reviews as published PRs, or absent Sonar analysis as passing.
- Do not weaken protected verification, path/field allowlists, resource bounds, or TLS verification.
- Preserve the user-supplied blueprint. The original repository tracked only README.md; the blueprint was already untracked before setup.
- On this Windows host, Node 26 required `NODE_USE_SYSTEM_CA=1` for npm to use the trusted system certificate store. Do not disable strict SSL.
