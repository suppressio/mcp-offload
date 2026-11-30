🌐 [English](DEVELOPMENT.md) | **Italiano**

# Sviluppo

> Come si lavora su mcp-offload: requisiti, comandi, struttura del progetto e le regole che il codice segue. Corrente.

## Requisiti

Node.js 22. Il `bin` di ogni backend (per esempio `codex` o `pi`) serve solo quando è abilitato un provider che lo usa.

## Comandi

```bash
npm install          # compila anche dist/ (script prepare)
npm run validate     # typecheck + lint + test: eseguirlo prima di ogni commit
npm run dev          # esecuzione dai sorgenti
npm run build        # dist/
```

## Struttura del progetto

- `src/core/`: ciò che ogni backend condivide.
  - `config.ts`: il file YAML (`MCP_OFFLOAD_CONFIG`, default `~/.config/mcp-offload/config.yaml`), il suo schema, i riferimenti `env:NAME` e i controlli all'avvio.
  - `provider.ts`: l'interfaccia `Provider`, `ModelInfo`, `DelegateResult` ed `OffloadError`.
  - `backends.ts`: i backend conosciuti e come se ne carica l'implementazione.
  - `context-files.ts`: i `context_files` di `delegate`, costruiti una volta sola per ogni backend: percorsi letti qui o contenuto dal chiamante, limiti di caratteri, un recinto calcolato per file e il controllo sulla finestra di contesto.
  - `registry.ts`: i provider abilitati, istanziati.
  - `server.ts`: il server MCP, le sue istruzioni e i tre tool.
  - `transport.ts`: stdio (`MCP_OFFLOAD_TRANSPORT`, default `stdio`).
- `src/providers/<backend>/`: un'implementazione di `Provider` per backend, importata solo quando un provider la abilita.
- `src/providers/fake/`: risposte prefabbricate, solo per i test; il registro la rifiuta fuori dai test.
- `src/mcp-offload.ts`: il punto d'ingresso.
- `tests/`: `node --import tsx --test`; usano il backend `fake` e non chiamano mai un backend reale.

## Toolchain

TypeScript `strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`, ESLint tipizzato, test con `node --import tsx --test`. Dipendenze runtime: `@modelcontextprotocol/sdk`, `zod`, `yaml`. La CI esegue `npm ci` e `npm run validate` su `next` e su ogni PR, solo su runner hosted di GitHub.

## Aggiungere un backend

1. Creare `src/providers/<backend>/index.ts` con una factory `(context: BackendContext) => Provider`; mettere le sue dipendenze in `dependencies` di `package.json`.
2. Aggiungerlo a `BACKENDS` in `src/core/backends.ts`: `kind` (`api`, `cli` o `local`), `termsUrl` quando si applica un piano a sottoscrizione, `load()` con un import dinamico.
3. Aggiungere i test con il backend reale sostituito da una fixture, come fa il backend `fake`.
