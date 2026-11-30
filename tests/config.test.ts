import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

import { type Config, loadConfig, billingWarnings } from "../src/core/config";
import { writeConfig } from "./helpers";

function load(yaml: string, env: NodeJS.ProcessEnv = {}): Config {
  const previous = { ...process.env };
  Object.assign(process.env, env);
  try {
    return loadConfig(writeConfig(yaml));
  } finally {
    process.env = previous;
  }
}

void test("config: defaults, env references and provider fields", (): void => {
  const config = load(`
default_provider: a
providers:
  a:
    backend: fake
    role: does A
    key: env:TEST_KEY_A
    options:
      base_url: env:TEST_URL_A
      retries: 3
  b:
    backend: fake
    enabled: false
`, { TEST_KEY_A: "sk-a", TEST_URL_A: "http://a" });

  assert.equal(config.defaultProvider, "a");
  assert.deepEqual(Object.keys(config.providers).sort(), ["a", "b"]);
  const a = config.providers.a;
  assert.ok(a);
  assert.equal(a.enabled, true);
  assert.equal(a.billing, "usage");
  assert.equal(a.via, "local");
  assert.equal(a.key, "sk-a");
  assert.deepEqual(a.options, { base_url: "http://a", retries: 3 });
  assert.equal(config.providers.b?.enabled, false);
  assert.equal(config.providers.b.limits.charsPerToken, undefined);
});

void test("config: an env reference that is unset stops with the variable name", (): void => {
  assert.throws(
    () => load("default_provider: a\nproviders:\n  a:\n    backend: fake\n    key: env:TEST_MISSING_KEY\n"),
    /a.*TEST_MISSING_KEY/
  );
});

void test("config: via: lan is accepted by the schema and rejected at startup as not supported yet", (): void => {
  assert.throws(
    () => load("default_provider: a\nproviders:\n  a:\n    backend: fake\n    via: lan\n"),
    /a.*via: lan.*not supported yet/
  );
});

void test("config: default_provider must be an enabled provider", (): void => {
  assert.throws(() => load("default_provider: nope\nproviders:\n  a:\n    backend: fake\n"), /default_provider/);
  assert.throws(
    () => load("default_provider: a\nproviders:\n  a:\n    backend: fake\n    enabled: false\n"),
    /default_provider/
  );
});

void test("config: the example file is valid", (): void => {
  const config = loadConfig("config.example.yaml");
  assert.ok(config.defaultProvider);
});

void test("config: context_files caps default to 20,000 per file and no total; explicit values are read", (): void => {
  const defaults = load("default_provider: a\nproviders:\n  a:\n    backend: fake\n");
  assert.deepEqual(defaults.contextFiles, { maxFileChars: 20_000, maxTotalChars: undefined });
  const explicit = load(
    "default_provider: a\ncontext_files:\n  max_file_chars: 5000\n  max_total_chars: 6000\nproviders:\n  a:\n    backend: fake\n"
  );
  assert.deepEqual(explicit.contextFiles, { maxFileChars: 5000, maxTotalChars: 6000 });
  assert.throws(
    () => load("default_provider: a\ncontext_files:\n  max_file_chars: 0\nproviders:\n  a:\n    backend: fake\n"),
    /max_file_chars/
  );
});

void test("config: subscription on an API backend warns once with the terms URL, on a CLI backend not", (): void => {
  const config = load(`
default_provider: sub
providers:
  sub:
    backend: fake
    billing: subscription
  cli:
    backend: fake-cli
    billing: subscription
  pay:
    backend: fake
`);
  const warnings = billingWarnings(config);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /sub/);
  assert.match(warnings[0] ?? "", /https:\/\/example\.invalid\/fake-terms/);
});

void test("config: main() exits with a clear message on an unknown backend and refuses the fake backend outside tests", (): void => {
  const run = (yaml: string, env: Record<string, string> = {}): string => {
    try {
      return execFileSync(process.execPath, ["--import", "tsx", "src/mcp-offload.ts"], {
        cwd: path.join(__dirname, ".."),
        env: { PATH: process.env.PATH ?? "", MCP_OFFLOAD_CONFIG: writeConfig(yaml), ...env },
        stdio: "pipe",
        encoding: "utf8",
      });
    } catch (error) {
      const e = error as { stderr?: string; status?: number };
      assert.notEqual(e.status, 0, "the server must exit with a failure");
      return e.stderr ?? "";
    }
  };
  assert.match(run("default_provider: a\nproviders:\n  a:\n    backend: nope\n"), /nope/);
  assert.match(run("default_provider: a\nproviders:\n  a:\n    backend: fake\n"), /fake/);
  assert.match(run("default_provider: a\nproviders:\n  a:\n    backend: fake\n", { MCP_OFFLOAD_TRANSPORT: "http" }), /http/);
});