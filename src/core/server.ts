// The MCP server: its instructions and the three generic tools.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { Config } from "./config";
import { buildContextPrompt, contextCaps, type ContextFile, contextWarning, inputTooLarge } from "./context-files";
import { type DelegateOptions, OffloadError, type ModelInfo, type Provider, type Usage } from "./provider";
import type { Registry } from "./registry";

const PROVIDER_ARG = "Provider to use; default: the server's default provider.";
const MODEL_ARG = "Model id from `list_models`; unset: the provider's default.";
const EFFORT_ARG = "Reasoning effort, one of the model's `efforts` in `list_models`.";
const CONTEXT_FILES_ARG =
  "Files the provider needs, so their content never enters your context: a path on this machine (the server reads " +
  "it) or { path, content }. Cut files are marked, and the answer then starts with a warning that names them.";

const contextFileSchema = z.union([z.string().min(1), z.object({ path: z.string().min(1), content: z.string() })]);

function providerEnum(registry: Registry): z.ZodEnum<[string, ...string[]]> {
  return z.enum(registry.ids as [string, ...string[]]);
}

function describeProvider(config: Config, id: string): string {
  const p = config.providers[id];
  if (p === undefined) return id;
  const billing = p.billing === "subscription" ? "subscription" : "pay per use";
  const head = id === config.defaultProvider ? `${id} (default)` : id;
  return `${head} (backend ${p.backend}, ${p.via}, ${billing})`;
}

/** The server's instructions: how the tools work, then one line per enabled provider. */
export function buildInstructions(config: Config, registry: Registry): string {
  const lines = [
    "Delegate work to other LLMs with `delegate`; list what each provider offers with `list_models`.",
    `Without \`provider\`, a call goes to the default: ${config.defaultProvider}.`,
    "",
    "Providers:",
  ];
  for (const id of registry.ids) {
    const role = config.providers[id]?.role ?? "no role configured";
    lines.push(`- ${describeProvider(config, id)}: ${role}`);
  }
  return [...lines, ""].join("\n");
}

function textResult(text: string, structured: Record<string, unknown> = {}): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

function errorResult(provider: Provider, error: unknown): CallToolResult {
  const offload = error instanceof OffloadError ? error : provider.translateError(error);
  const text = `Provider "${provider.id}" failed (category: ${offload.category}): ${offload.message}`;
  return {
    isError: true,
    content: [{ type: "text", text }],
    structuredContent: { provider: provider.id, error: { category: offload.category, message: offload.message } },
  };
}

function usageToText(usage: Usage): string {
  const extra = [
    usage.cachedInputTokens !== undefined ? `${usage.cachedInputTokens} cached` : undefined,
    usage.reasoningOutputTokens !== undefined ? `${usage.reasoningOutputTokens} reasoning` : undefined,
  ].filter((s) => s !== undefined);
  return `${usage.inputTokens} input / ${usage.outputTokens} output tokens${extra.length > 0 ? ` (${extra.join(", ")})` : ""}`;
}

function modelToText(model: ModelInfo): string {
  const parts = [model.id];
  if (model.description !== undefined) parts.push(`- ${model.description}`);
  if (model.contextWindowTokens !== undefined) parts.push(`(${model.contextWindowTokens} tokens context)`);
  if (model.efforts.length > 0) parts.push(`efforts: ${model.efforts.join(", ")}`);
  return parts.join(" ");
}

function pickProvider(registry: Registry, id: string | undefined): Provider {
  return registry.get(id) ?? registry.getDefault();
}

// A provider on another host cannot be given paths: the files are not there.
function refuseRemotePaths(config: Config, provider: Provider, files: readonly ContextFile[]): void {
  if (config.providers[provider.id]?.via !== "lan") return;
  const path = files.find((file) => typeof file === "string");
  if (path === undefined) return;
  throw new OffloadError(
    "context",
    `Provider "${provider.id}" runs on another host and cannot read files on this machine: ` +
      `pass the content instead ({ path, content }), not the path "${path}".`
  );
}

const usageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number().optional(),
  reasoningOutputTokens: z.number().optional(),
});

export function createServer(config: Config, registry: Registry): McpServer {
  const server = new McpServer({
    name: "mcp-offload",
    version: "0.1.0",
  }, { instructions: buildInstructions(config, registry) });

  const provider = providerEnum(registry);

  server.registerTool(
    "delegate",
    {
      title: "Delegate a task to another LLM",
      description:
        "Sends a prompt to a provider and returns its text. Use it for tasks that are too big, slow or expensive " +
        "for the calling model; each provider's line in the instructions says when to pick it.",
      inputSchema: {
        prompt: z.string().min(1).describe("The whole task: context, question, constraints."),
        context_files: z.array(contextFileSchema).optional().describe(CONTEXT_FILES_ARG),
        provider: provider.optional().describe(PROVIDER_ARG),
        model: z.string().min(1).optional().describe(MODEL_ARG),
        effort: z.string().min(1).optional().describe(EFFORT_ARG),
      },
      outputSchema: {
        provider: z.string(),
        text: z.string(),
        usage: usageSchema,
        inputTruncated: z.boolean().optional(),
      },
    },
    async (args, extra): Promise<CallToolResult> => {
      const p = pickProvider(registry, args.provider);
      // Progress goes only to clients that asked for it (a progressToken).
      const progressToken = extra._meta?.progressToken;
      let step = 0;
      const onProgress: DelegateOptions["onProgress"] =
        progressToken === undefined
          ? (): void => undefined
          : (message: string): void => {
              step += 1;
              void extra.sendNotification({
                method: "notifications/progress",
                params: { progressToken, progress: step, message: `${p.id}: ${message}` },
              });
            };
      try {
        const files = args.context_files ?? [];
        refuseRemotePaths(config, p, files);
        const caps = contextCaps(config.contextFiles, p.limits);
        const context = buildContextPrompt(args.prompt, files, caps);
        // Refused here, before the queue and the backend, so the caller learns at once what to cut.
        const tooLarge = inputTooLarge(context.chars, p.limits, context.files);
        if (tooLarge !== undefined) throw tooLarge;
        const result = await p.delegate(
          { prompt: context.prompt, model: args.model, effort: args.effort },
          { signal: extra.signal, onProgress }
        );
        const structured: Record<string, unknown> = { provider: p.id, text: result.text, usage: result.usage };
        if (result.inputTruncated !== undefined) structured.inputTruncated = result.inputTruncated;
        return textResult(
          `${contextWarning(context.report, result.inputTruncated, caps)}${result.text}\n\n[${p.id}: ${usageToText(result.usage)}]`,
          structured
        );
      } catch (error) {
        return errorResult(p, error);
      }
    }
  );

  server.registerTool(
    "list_models",
    {
      title: "List the models of a provider",
      description: "Models the provider offers, with their context window and the efforts they accept.",
      inputSchema: { provider: provider.optional().describe(PROVIDER_ARG) },
      outputSchema: {
        provider: z.string(),
        models: z.array(
          z.object({
            id: z.string(),
            description: z.string().optional(),
            contextWindowTokens: z.number().optional(),
            efforts: z.array(z.string()),
          })
        ),
      },
    },
    async (args): Promise<CallToolResult> => {
      const p = pickProvider(registry, args.provider);
      try {
        const models = await p.listModels();
        return textResult(models.map(modelToText).join("\n") || "(no models)", { provider: p.id, models });
      } catch (error) {
        return errorResult(p, error);
      }
    }
  );

  server.registerTool(
    "usage_stats",
    {
      title: "Usage statistics",
      description: "Calls and tokens per provider and model. Answers \"no data\" until the usage log exists.",
      inputSchema: { provider: provider.optional().describe(PROVIDER_ARG) },
    },
    (args): CallToolResult => {
      const p = pickProvider(registry, args.provider);
      // Reads the usage log introduced by the stats sub-issue.
      return textResult(`No usage data yet for "${p.id}".`);
    }
  );

  return server;
}
