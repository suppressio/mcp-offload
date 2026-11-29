🌐 [English](README.md) | **Italiano**

# mcp-offload

Un server [MCP](https://modelcontextprotocol.io) che permette agli agenti (Claude Code, pi, qualsiasi client MCP) di **delegare lavoro ad altri LLM**: modelli locali via Ollama, Codex, Claude, GLM. Ogni backend è un provider scelto in un file YAML; l'agente vede tre tool generici: `delegate`, `list_models`, `usage_stats`.

Stato: `v0.x`, in sviluppo. Sostituisce `local-llm-offload`, `mcp-claude-offload` e `mcp-codex-offload`; i tre continuano a funzionare finché la migrazione non è finita.

## Installazione

Requisiti: Node.js 22.

```bash
git clone https://github.com/suppressio/mcp-offload.git
cd mcp-offload
npm install
```

## Uso

Copia [config.example.yaml](config.example.yaml) in `~/.config/mcp-offload/config.yaml` e configura i provider (le chiavi restano nell'ambiente, come riferimenti `env:NAME`), poi registra il server nel client:

```bash
claude mcp add offload -- node /path/to/mcp-offload/dist/mcp-offload.js
```

## Sviluppo

Vedi [docs/DEVELOPMENT.it.md](docs/DEVELOPMENT.it.md).

## Licenza

MIT
