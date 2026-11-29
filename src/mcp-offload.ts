#!/usr/bin/env node
// Entry point: configuration, providers, server, transport.

import { createTransport, readTransportName } from "./core/transport";
import { ENV_CONFIG, billingWarnings, loadConfig, readEnvString } from "./core/config";
import { createRegistry } from "./core/registry";
import { createServer } from "./core/server";

function fail(message: string): number {
  process.stderr.write(`mcp-offload: ${message}\n`);
  return 1;
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const config = loadConfig(readEnvString(ENV_CONFIG, env), env);
    for (const warning of billingWarnings(config)) {
      process.stderr.write(`mcp-offload: ${warning}\n`);
    }
    // Before the providers: a wrong transport must fail before anything is loaded.
    const transport = createTransport(readTransportName(env));
    const registry = await createRegistry(config);
    const server = createServer(config, registry);
    await server.connect(transport);
    return 0;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}


if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
