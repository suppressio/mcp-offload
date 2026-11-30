import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { buildContextPrompt, contextCaps, contextWarning, inputTooLarge } from "../src/core/context-files";
import { OffloadError } from "../src/core/provider";
import { tempFile } from "./helpers";

const NO_LIMITS = { contextWindowTokens: undefined, maxInputChars: undefined, charsPerToken: undefined };
const DEFAULTS = { maxFileChars: 20_000, maxTotalChars: undefined };

void test("context files: the fence is one backtick more than the longest run in the file, at least four", (): void => {
  const { prompt } = buildContextPrompt(
    "review",
    [
      { path: "plain.txt", content: "no backticks here" },
      { path: "four.md", content: "before\n````\ninner\n```\nafter" },
      { path: "seven.txt", content: "```````\nx" },
    ],
    { maxFileChars: 1000, maxTotalChars: undefined }
  );
  // Each file sits between its own fences, whatever it holds.
  assert.deepEqual(prompt.split("\n\n").slice(2), [
    "## File: plain.txt\n````\nno backticks here\n````",
    "## File: four.md\n`````\nbefore\n````\ninner\n```\nafter\n`````",
    "## File: seven.txt\n````````\n```````\nx\n````````",
  ]);
});

void test("context files: paths and { path, content } entries mix; ~ is expanded; a missing file is an inline marker", (): void => {
  const home = mkdtempSync(path.join(tmpdir(), "mcp-offload-home-"));
  const text = tempFile("a.txt", "alpha");
  const binary = tempFile("bin.dat", Buffer.from([0xff, 0xfe, 0x61]));
  const missing = path.join(home, "nope.txt");
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    writeFileSync(path.join(home, "tilde.txt"), "via ~");
    const { prompt, report } = buildContextPrompt(
      "task",
      [text, { path: "given.md", content: "given" }, "~/tilde.txt", binary, missing],
      DEFAULTS
    );
    assert.deepEqual(report, { truncated: [], skipped: [] });
    const blocks = prompt.split("\n\n");
    assert.equal(blocks[0], 'The files you need are included below under "## File": you cannot read any other file.');
    assert.equal(blocks[1], "## Task\ntask");
    assert.equal(blocks[2], `## File: ${text}\n\`\`\`\`\nalpha\n\`\`\`\``);
    assert.equal(blocks[3], "## File: given.md\n````\ngiven\n````");
    assert.equal(blocks[4], "## File: ~/tilde.txt\n````\nvia ~\n````");
    // Invalid UTF-8 is replaced, not refused.
    assert.equal(blocks[5], `## File: ${binary}\n\`\`\`\`\n\uFFFD\uFFFDa\n\`\`\`\``);
    assert.equal(blocks[6], `## File: ${missing}\n[file not found or not readable: ENOENT]`);
  } finally {
    process.env.HOME = previousHome;
  }
});

void test("context files: a FIFO or a device is not read (the read could block); it gets the inline marker", (): void => {
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), "mcp-offload-fifo-")), "pipe");
  execFileSync("mkfifo", [fifo]);
  for (const file of [fifo, "/dev/zero"]) {
    const { prompt, files } = buildContextPrompt("t", [file], DEFAULTS);
    assert.deepEqual(files, []);
    assert.ok(prompt.includes(`## File: ${file}\n[file not found or not readable: not a regular file]`), prompt);
  }
});

void test("context files: without files the prompt is the task alone", (): void => {
  const { prompt, chars } = buildContextPrompt("just this", [], DEFAULTS);
  assert.equal(prompt, "just this");
  assert.equal(chars, 9);
});

void test("context files: a file over the per-file cap is cut and reported; at the total cap it is cut and the rest left out", (): void => {
  const caps = { maxFileChars: 100, maxTotalChars: 150 };
  const a = tempFile("a.txt", "x".repeat(90));
  const b = tempFile("b.txt", "x".repeat(90));
  const c = tempFile("c.txt", "x".repeat(90));
  const big = tempFile("big.txt", "y".repeat(120));

  const whole = buildContextPrompt("t", [a], caps);
  assert.deepEqual(whole.report, { truncated: [], skipped: [] });
  assert.ok(whole.prompt.includes("x".repeat(90)));

  const cut = buildContextPrompt("t", [big], caps);
  assert.deepEqual(cut.report, { truncated: [big], skipped: [] });
  assert.ok(cut.prompt.includes(`\n${"y".repeat(100)}\n[... cut: the file is longer than 100 characters]\n`));
  assert.ok(!cut.prompt.includes("y".repeat(101)));

  const all = buildContextPrompt("t", [a, b, c], caps);
  assert.deepEqual(all.report, { truncated: [b], skipped: [c] });
  // a whole (90), b cut to the 60 characters left, c never included.
  assert.deepEqual(all.files.map((f) => [path.basename(f.path), f.chars]), [["a.txt", 90], ["b.txt", 60]]);
  assert.ok(all.prompt.includes(`\n${"x".repeat(60)}\n[... cut: total context limit of 150 characters reached]\n`));
  assert.ok(!all.prompt.includes(`## File: ${c}`));
  assert.ok(all.chars > 150);
});

void test("context caps: 20,000 per file by default, total from the context window at 2 characters per token, explicit values win", (): void => {
  assert.deepEqual(contextCaps(DEFAULTS, NO_LIMITS), { maxFileChars: 20_000, maxTotalChars: undefined });
  assert.deepEqual(contextCaps(DEFAULTS, { ...NO_LIMITS, contextWindowTokens: 16_384 }), { maxFileChars: 20_000, maxTotalChars: 32_768 });
  // A small window: the per-file cap cannot exceed the total.
  assert.deepEqual(contextCaps(DEFAULTS, { ...NO_LIMITS, contextWindowTokens: 8192 }), { maxFileChars: 16_384, maxTotalChars: 16_384 });
  assert.deepEqual(contextCaps({ maxFileChars: 5000, maxTotalChars: 6000 }, { ...NO_LIMITS, contextWindowTokens: 8192 }), {
    maxFileChars: 5000,
    maxTotalChars: 6000,
  });
});

void test("pre-check: under the limits nothing is refused; over, the error names size, limit and the five largest files", (): void => {
  const files = [
    { path: "a.ts", chars: 1200 },
    { path: "b.ts", chars: 300 },
    { path: "c.ts", chars: 3000 },
    { path: "d.ts", chars: 30 },
    { path: "e.ts", chars: 5 },
    { path: "f.ts", chars: 900 },
  ];
  const window = { ...NO_LIMITS, contextWindowTokens: 1000 };
  // 1000 tokens at the default 4 characters per token.
  assert.equal(inputTooLarge(4000, window, files), undefined);

  const over = inputTooLarge(4800, window, files);
  assert.ok(over instanceof OffloadError);
  assert.equal(over.category, "context");
  assert.equal(
    over.message,
    "Prompt too large: 4800 characters (about 1200 tokens); the limit is 1000 tokens " +
      "(4000 characters at 4 per token), 800 over. Send a shorter prompt or fewer context_files; " +
      "largest: c.ts (3000), a.ts (1200), f.ts (900), b.ts (300), d.ts (30)."
  );

  const byChars = inputTooLarge(2048, { ...NO_LIMITS, maxInputChars: 2000, charsPerToken: 2 }, []);
  assert.ok(byChars instanceof OffloadError);
  assert.equal(
    byChars.message,
    "Prompt too large: 2048 characters (about 1024 tokens); the limit is 2000 characters, 48 over. " +
      "Send a shorter prompt or fewer context_files."
  );
});

void test("warning: cut or left-out files and a backend that cut the input produce the ATTENZIONE prefix", (): void => {
  const caps = { maxFileChars: 100, maxTotalChars: 150 };
  assert.equal(contextWarning({ truncated: [], skipped: [] }, false, caps), "");

  const both = contextWarning({ truncated: ["/tmp/a.log"], skipped: ["/tmp/c.log"] }, true, caps);
  assert.equal(
    both,
    [
      "[mcp-offload] ATTENZIONE: the model did not see the whole input, so the answer below may be incomplete or wrong.",
      "- Cut by the character limits (100 per file, 150 in total): /tmp/a.log",
      "- Left out because the total limit was reached: /tmp/c.log",
      "- The provider cut part of the input to fit its context window.",
      "",
      "",
    ].join("\n")
  );

  const onlyBackend = contextWarning({ truncated: [], skipped: [] }, true, caps);
  assert.ok(onlyBackend.startsWith("[mcp-offload] ATTENZIONE"));
  assert.equal(onlyBackend.split("\n").length, 4);
});
