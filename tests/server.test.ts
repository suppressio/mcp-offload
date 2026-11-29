import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { loadConfig } from "../src/core/config";
import { OffloadError } from "../src/core/provider";
import { createRegistry } from "../src/core/registry";
import { buildInstructions, createServer } from "../src/core/server";
import { FAKE_CONFIG, writeConfig } from "./helpers";

async function connect(): Promise<{ client: Client; close: () => Promise<void> }> {
  const config = loadConfig(writeConfig(FAKE_CONFIG));
  const registry = await createRegistry(config, { testBackends: true });
  const server = createServer(config, registry);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: () => client.close() };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function text(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first?.type === "text");
  return first.text;
}

void test("server: exposes the three tools with the provider enum built from the config", async (): Promise<void> => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["delegate", "list_models", "usage_stats"]);
    for (const tool of tools) {
      const schema = tool.inputSchema as { properties?: Record<string, { enum?: string[] }> };
      assert.deepEqual(schema.properties?.provider?.enum, ["fake-a", "fake-b"], tool.name);
    }
  } finally {
    await close();
  }
});

void test("server: instructions list each enabled provider with its role", async (): Promise<void> => {
  const config = loadConfig(writeConfig(FAKE_CONFIG + "  fake-c:\n    backend: fake\n    enabled: false\n"));
  const registry = await createRegistry(config, { testBackends: true });
  const instructions = buildInstructions(config, registry);
  assert.equal(
    instructions,
    [
      "Delegate work to other LLMs with `delegate`; list what each provider offers with `list_models`.",
      "Without `provider`, a call goes to the default: fake-a.",
      "",
      "Providers:",
      "- fake-a (default) (backend fake, local, pay per use): the default fake provider",
      "- fake-b (backend fake, local, pay per use): the second fake provider",
      "",
    ].join("\n")
  );
});

void test("delegate: without provider uses default_provider, and names the provider that answered", async (): Promise<void> => {
  const { client, close } = await connect();
  try {
    const result = await call(client, "delegate", { prompt: "hello" });
    assert.ok(!result.isError);
    assert.match(text(result), /^FAKE fake-a: hello/);
    assert.match(text(result), /\[fake-a: 5 input \/ \d+ output tokens\]/);
  } finally {
    await close();
  }
});

void test("delegate: with provider uses that provider and its options", async (): Promise<void> => {
  const { client, close } = await connect();
  try {
    const result = await call(client, "delegate", { prompt: "hello", provider: "fake-b" });
    assert.match(JSON.stringify(result.structuredContent), /"provider":"fake-b"/);
    assert.ok(!result.isError);
    assert.match(text(result), /^ANSWER_FROM_B/);
  } finally {
    await close();
  }
});

void test("delegate: an unknown model returns the backend's readable error", async (): Promise<void> => {
  const { client, close } = await connect();
  try {
    const result = await call(client, "delegate", { prompt: "hello", model: "no-such-model" });
    assert.ok(result.isError);
    assert.match(text(result), /Unknown model "no-such-model"/);
    assert.match(text(result), /category: model/);
  } finally {
    await close();
  }
});

void test("list_models: returns the provider's catalog", async (): Promise<void> => {
  const { client, close } = await connect();
  try {
    const result = await call(client, "list_models", { provider: "fake-b" });
    assert.ok(!result.isError);
    assert.match(text(result), /fake-1/);
    assert.match(text(result), /fake-2.*low, high/);
  } finally {
    await close();
  }
});

void test("usage_stats: answers no data until the usage log exists", async (): Promise<void> => {
  const { client, close } = await connect();
  try {
    const result = await call(client, "usage_stats", {});
    assert.ok(!result.isError);
    assert.match(text(result), /no usage data/i);
  } finally {
    await close();
  }
});

void test("OffloadError: carries its category", (): void => {
  const error = new OffloadError("model", "Unknown model");
  assert.equal(error.category, "model");
  assert.equal(error.name, "OffloadError");
});
