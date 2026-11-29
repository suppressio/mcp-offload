# mcp-offload

- Integration branch: `next`. Branch from it and open PRs into it; `main` only gets releases.
- Issues use the prefix `OFF#`.
- Before every commit: `npm run validate` must pass (check the exit code).
- Tests never call a real backend: use the `fake` backend (`src/providers/fake/`, enabled through `createRegistry(config, { testBackends: true })`).
- Docs: brief README (EN + `README.it.md`), everything else in `docs/`, one topic per file, EN + `.it.md`.
