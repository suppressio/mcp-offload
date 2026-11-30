🌐 **English** | [Italiano](DEVELOPMENT.it.md)

# Development

> How to work on mcp-offload: requirements, commands, project structure and the rules the code follows. Current.

## Requirements

Node.js 22. The `bin` of each backend (for example `codex` or `pi`) is needed only when a provider that uses it is enabled.

## Commands

```bash
npm install          # also builds dist/ (prepare script)
npm run validate     # typecheck + lint + test: run it before every commit
npm run dev          # run from source
npm run build        # dist/
```

## Project structure

- `src/core/`: what every backend shares.
  - `config.ts`: the YAML file (`MCP_OFFLOAD_CONFIG`, default `~/.config/mcp-offload/config.yaml`), its schema, `env:NAME` references and the startup checks.
  - `provider.ts`: the `Provider` interface, `ModelInfo`, `DelegateResult` and `OffloadError`.
  - `backends.ts`: the known backends and how their implementation is loaded.
  - `context-files.ts`: the `context_files` of `delegate`, built once for every backend: paths read here or content from the caller, character caps, a fence computed per file and the check against the context window.
  - `registry.ts`: the enabled providers, instantiated.
  - `server.ts`: the MCP server, its instructions and the three tools.
  - `transport.ts`: stdio (`MCP_OFFLOAD_TRANSPORT`, default `stdio`).
- `src/providers/<backend>/`: one `Provider` implementation per backend, imported only when a provider enables it.
- `src/providers/fake/`: canned answers, for the tests only; the registry refuses it outside the tests.
- `src/mcp-offload.ts`: the entry point.
- `tests/`: `node --import tsx --test`; they use the `fake` backend and never call a real one.

## Toolchain

TypeScript `strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`, type-aware ESLint, tests with `node --import tsx --test`. Runtime dependencies: `@modelcontextprotocol/sdk`, `zod`, `yaml`. CI runs `npm ci` and `npm run validate` on `next` and on every PR, on GitHub-hosted runners only.

## Adding a backend

1. Create `src/providers/<backend>/index.ts` with a factory `(context: BackendContext) => Provider`; put its dependencies in `package.json` `dependencies`.
2. Add it to `BACKENDS` in `src/core/backends.ts`: `kind` (`api`, `cli` or `local`), `termsUrl` when a subscription plan applies, `load()` with a dynamic import.
3. Add the tests with the real backend replaced by a fixture, as the `fake` backend does.
