import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Writes a YAML config to a temp file and returns the path.
export function writeConfig(yaml: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-offload-test-"));
  const file = path.join(dir, "config.yaml");
  writeFileSync(file, yaml);
  return file;
}

// Writes a file to a temp directory and returns its path.
export function tempFile(name: string, content: string | Buffer): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mcp-offload-file-")), name);
  writeFileSync(file, content);
  return file;
}

export const FAKE_CONFIG = `
default_provider: fake-a
providers:
  fake-a:
    backend: fake
    role: the default fake provider
  fake-b:
    backend: fake
    role: the second fake provider
    options:
      text: ANSWER_FROM_B
`;
