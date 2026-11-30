// YAML configuration: where the file is, its schema, `env:NAME` references
// and the checks made at startup.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { backendMeta } from "./backends";
import type { ContextFilesSettings } from "./context-files";
import type { Limits } from "./provider";

export const DEFAULT_CONFIG_PATH = path.join(homedir(), ".config", "mcp-offload", "config.yaml");

export const ENV_CONFIG = "MCP_OFFLOAD_CONFIG";

export type Billing = "usage" | "subscription";
export type Via = "local" | "lan";

export interface ProviderConfig {
  readonly enabled: boolean;
  readonly backend: string;
  /** One line for the agent: when to delegate to this provider. */
  readonly role: string | undefined;
  readonly billing: Billing;
  readonly via: Via;
  /** Where the backend's binary is, when not on PATH. */
  readonly bin: string | undefined;
  /** A key, `env:NAME` references already resolved. Never written in the file. */
  readonly key: string | undefined;
  readonly limits: Limits;
  /** Backend-specific settings. */
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

export interface Config {
  readonly path: string;
  /** The provider used when a call names none. Always an enabled provider. */
  readonly defaultProvider: string;
  /** Caps on the `context_files` of `delegate`. */
  readonly contextFiles: ContextFilesSettings;
  readonly providers: Readonly<Record<string, ProviderConfig>>;
}

/** A configuration the server cannot start with. The message is for the user. */
export class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigError";
  }
}

const positiveInt = z.number().int().positive();

// The total is left open: it derives from the provider's context window (see `contextCaps`).
const contextFilesSchema = z
  .object({
    max_file_chars: positiveInt.default(20_000),
    max_total_chars: positiveInt.optional(),
  })
  .default({});
export type ContextFilesYaml = z.infer<typeof contextFilesSchema>;

const limitsSchema = z
  .object({
    context_window_tokens: positiveInt.optional(),
    max_input_chars: positiveInt.optional(),
    chars_per_token: z.number().positive().optional(),
  })
  .default({});
export type LimitsYaml = z.infer<typeof limitsSchema>;

const providerSchema = z.object({
  enabled: z.boolean().default(true),
  backend: z.string().min(1),
  role: z.string().min(1).optional(),
  billing: z.enum(["usage", "subscription"]).default("usage"),
  via: z.enum(["local", "lan"]).default("local"),
  bin: z.string().min(1).optional(),
  key: z.string().min(1).optional(),
  limits: limitsSchema,
  options: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
});
export type ProviderYaml = z.infer<typeof providerSchema>;

const configSchema = z.object({
  default_provider: z.string().min(1),
  context_files: contextFilesSchema,
  providers: z.record(providerSchema).refine((p) => Object.keys(p).length > 0, "at least one provider"),
});

// `env:NAME` as the whole value of a string field. Resolved from the
// process environment at startup, so secrets never go in the file.
const ENV_REF = /^env:([A-Za-z_][A-Za-z0-9_]*)$/;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export function resolveEnvRefs(value: Json, env: NodeJS.ProcessEnv, where = ""): Json {
  if (typeof value === "string") {
    const match = ENV_REF.exec(value);
    if (match?.[1] === undefined) return value;
    const resolved = env[match[1]];
    if (resolved === undefined || resolved === "") {
      throw new ConfigError(`${where}: environment variable ${match[1]} is not set (value "${value}")`);
    }
    return resolved;
  }
  if (Array.isArray(value)) return value.map((item, i) => resolveEnvRefs(item, env, `${where}[${i}]`));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveEnvRefs(item, env, where ? `${where}.${key}` : key)])
    );
  }
  return value;
}

export function readEnvString(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const value = env[name];
  return value !== undefined && value.trim() !== "" ? value.trim() : undefined;
}

function toLimits(yaml: LimitsYaml): Limits {
  return {
    contextWindowTokens: yaml.context_window_tokens,
    maxInputChars: yaml.max_input_chars,
    charsPerToken: yaml.chars_per_token,
  };
}

function toProviderConfig(yaml: ProviderYaml): ProviderConfig {
  return {
    enabled: yaml.enabled,
    backend: yaml.backend,
    role: yaml.role,
    billing: yaml.billing,
    via: yaml.via,
    bin: yaml.bin,
    key: yaml.key,
    limits: toLimits(yaml.limits),
    options: yaml.options,
  };
}

/** Reads and validates the file, resolves `env:` references and runs the startup checks. */
export function loadConfig(
  filePath: string | undefined = readEnvString(ENV_CONFIG, process.env),
  env: NodeJS.ProcessEnv = process.env
): Config {
  const file = filePath ?? DEFAULT_CONFIG_PATH;
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`cannot read the configuration file ${file}: ${String(error)}`, { cause: error });
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(top level)"}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(`invalid configuration in ${file}: ${details}`);
  }
  const resolved = resolveEnvRefs(parsed.data as Json, env);
  const data = configSchema.parse(resolved);

  const providers: Record<string, ProviderConfig> = {};
  for (const [id, provider] of Object.entries(data.providers)) {
    providers[id] = toProviderConfig(provider);
  }

  // Accepted by the schema (it is part of the design), refused here until
  // the LAN proxy exists.
  for (const [id, provider] of Object.entries(providers)) {
    if (provider.via === "lan") {
      throw new ConfigError(`provider "${id}": via: lan is not supported yet`);
    }
  }

  const def = providers[data.default_provider];
  if (def === undefined) {
    throw new ConfigError(`default_provider "${data.default_provider}" is not a provider in the configuration`);
  }
  if (!def.enabled) {
    throw new ConfigError(`default_provider "${data.default_provider}" is disabled`);
  }

  return {
    path: file,
    defaultProvider: data.default_provider,
    contextFiles: {
      maxFileChars: data.context_files.max_file_chars,
      maxTotalChars: data.context_files.max_total_chars,
    },
    providers,
  };
}

/**
 * A subscription key used directly over an API backend may break the plan's
 * terms (the quota is often bound to the vendor's supported tools). Allowed,
 * but said once, with the terms.
 */
export function billingWarnings(config: Config): string[] {
  const warnings: string[] = [];
  for (const [id, provider] of Object.entries(config.providers)) {
    if (!provider.enabled || provider.billing !== "subscription") continue;
    const meta = backendMeta(provider.backend);
    if (meta?.kind !== "api") continue;
    const terms = meta.termsUrl !== undefined ? ` Terms: ${meta.termsUrl}.` : "";
    warnings.push(
      `Warning: provider "${id}" uses a subscription key over the API backend "${provider.backend}". ` +
        `The plan may restrict the quota to the vendor's supported tools; ` +
        `the responsibility stays with whoever configured the key.${terms}`
    );
  }
  return warnings;
}
