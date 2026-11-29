// Transports. stdio is the default; the others come with their own sub-issue.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

import { readEnvString } from "./config";

export const ENV_TRANSPORT = "MCP_OFFLOAD_TRANSPORT";

export function readTransportName(env: NodeJS.ProcessEnv): string {
  return readEnvString(ENV_TRANSPORT, env) ?? "stdio";
}

export function createTransport(name: string): Transport {
  if (name === "stdio") return new StdioServerTransport();
  throw new Error(`transport "${name}" is not supported yet (the only transport today is stdio)`);
}
