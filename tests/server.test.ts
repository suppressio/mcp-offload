import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { type Config, loadConfig } from "../src/core/config";
import { OffloadError } from "../src/core/provider";
import { createRegistry } from "../src/core/registry";
import { buildInstructions, createServer } from "../src/core/server";
import { FAKE_CONFIG, tempFile, writeConfig } from "./helpers";

async function connect(yaml: string = FAKE_CONFIG, config: Config = loadConfig(writeConfig(yaml))): Promise<{ client: Client; close: () => Promise<void> }> {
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

void test("delegate: context_files, paths and content alike, reach the provider as one prompt with the task first", async (): Promise<void> => {
  const { client, close } = await connect();
  const notes = tempFile("notes.md", "hello");
  try {
    const result = await call(client, "delegate", {
      prompt: "summarize",
      context_files: [notes, { path: "inline.md", content: "world" }],
    });
    assert.ok(!result.isError);
    // The fake answers with the prompt it received.
    const blocks = text(result).slice("FAKE fake-a: ".length, text(result).indexOf("\n\n[fake-a:")).split("\n\n");
    assert.equal(blocks[0], 'The files you need are included below under "## File": you cannot read any other file.');
    assert.equal(blocks[1], "## Task\nsummarize");
    assert.equal(blocks[2], `## File: ${notes}\n\`\`\`\`\nhello\n\`\`\`\``);
    assert.equal(blocks[3], "## File: inline.md\n````\nworld\n````");
  } finally {
    await close();
  }
});

void test("delegate: a prompt over the provider's limits is refused without calling the backend, naming size, limit and largest files", async (): Promise<void> => {
  const { client, close } = await connect(`
default_provider: tiny
providers:
  tiny:
    backend: fake
    limits:
      context_window_tokens: 60
      chars_per_token: 1
`);
  try {
    const result = await call(client, "delegate", {
      prompt: "p".repeat(40),
      context_files: [
        { path: "a.txt", content: "a".repeat(20) },
        { path: "b.txt", content: "b".repeat(10) },
      ],
    });
    assert.ok(result.isError);
    assert.match(text(result), /category: context/);
    assert.match(text(result), /\d+ characters \(about \d+ tokens\); the limit is 60 tokens \(60 characters at 1 per token\)/);
    assert.match(text(result), /largest: a\.txt \(20\), b\.txt \(10\)/);
    // Not the fake's answer: the backend never ran.
    assert.doesNotMatch(text(result), /FAKE/);
  } finally {
    await close();
  }
});

void test("delegate: cut and left-out files produce the ATTENZIONE prefix, and the answer follows", async (): Promise<void> => {
  const { client, close } = await connect(`
default_provider: fake-a
context_files:
  max_file_chars: 10
  max_total_chars: 15
providers:
  fake-a:
    backend: fake
`);
  try {
    const result = await call(client, "delegate", {
      prompt: "hi",
      context_files: [
        { path: "a.txt", content: "a".repeat(12) },
        { path: "b.txt", content: "b".repeat(12) },
        { path: "c.txt", content: "c".repeat(12) },
      ],
    });
    assert.ok(!result.isError);
    const answer = text(result);
    assert.ok(answer.startsWith("[mcp-offload] ATTENZIONE: the model did not see the whole input"), answer);
    assert.match(answer, /Cut by the character limits \(10 per file, 15 in total\): a\.txt, b\.txt/);
    assert.match(answer, /Left out because the total limit was reached: c\.txt/);
    assert.match(answer, /\n\nFAKE fake-a: The files you need/);
    // c never reached the provider.
    assert.ok(!answer.includes("## File: c.txt"));
  } finally {
    await close();
  }
});

void test("delegate: a backend that reports cutting the input produces the ATTENZIONE prefix, a short prompt none", async (): Promise<void> => {
  const { client, close } = await connect(`
default_provider: fake-a
providers:
  fake-a:
    backend: fake
    options:
      truncate_over_chars: 50
`);
  try {
    const cut = await call(client, "delegate", { prompt: "x".repeat(60) });
    assert.ok(!cut.isError);
    assert.match(text(cut), /^\[mcp-offload\] ATTENZIONE[^\n]*\n- The provider cut part of the input to fit its context window\.\n\nFAKE fake-a: x+/);
    assert.equal(cut.structuredContent?.inputTruncated, true);

    const whole = await call(client, "delegate", { prompt: "short" });
    assert.ok(text(whole).startsWith("FAKE fake-a: short"));
  } finally {
    await close();
  }
});

void test("delegate: a path for a provider on another host is refused with pass the content; a content entry goes through", async (): Promise<void> => {
  const viaLan = (file: string): Config => ({
    path: file,
    defaultProvider: "far",
    contextFiles: { maxFileChars: 20_000, maxTotalChars: undefined },
    providers: {
      far: {
        enabled: true,
        backend: "fake",
        role: undefined,
        billing: "usage",
        via: "lan",
        bin: undefined,
        key: undefined,
        limits: { contextWindowTokens: undefined, maxInputChars: undefined, charsPerToken: undefined },
        options: {},
      },
    },
  });
  const notes = tempFile("notes.md", "hello");
  const { client, close } = await connect(FAKE_CONFIG, viaLan("test"));
  try {
    const refused = await call(client, "delegate", { prompt: "hi", context_files: [notes] });
    assert.ok(refused.isError);
    assert.match(text(refused), /Provider "far" .*cannot read files on this machine.*pass the content/s);

    const given = await call(client, "delegate", { prompt: "hi", context_files: [{ path: notes, content: "hello" }] });
    assert.ok(!given.isError);
    assert.match(text(given), /## File: .*notes\.md\n````\nhello\n````/);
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
