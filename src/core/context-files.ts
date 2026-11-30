// `context_files` of `delegate`, built here once for every backend: paths
// read on this machine, content passed by the caller, the character caps and
// the check against the provider's context window.

import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";

import { OffloadError, type Limits } from "./provider";

/** A `context_files` entry: a path on this machine, or the content with its name. */
export type ContextFile = string | { readonly path: string; readonly content: string };

export interface ContextFilesSettings {
  /** Characters kept per file. */
  readonly maxFileChars: number;
  /** Characters kept in all the files; `undefined`: derived from the provider's context window. */
  readonly maxTotalChars: number | undefined;
}

/** The caps of a call, once the provider's context window is known. */
export interface ContextFilesCaps {
  readonly maxFileChars: number;
  readonly maxTotalChars: number | undefined;
}

export interface ContextFileReport {
  /** Files cut by a cap, by the name the caller gave them. */
  readonly truncated: readonly string[];
  /** Files left out entirely because the total cap was already reached. */
  readonly skipped: readonly string[];
}

/** A file as included in the prompt. */
export interface IncludedFile {
  readonly path: string;
  readonly chars: number;
}

export interface ContextPrompt {
  /** What the provider gets: the task, then the files. */
  readonly prompt: string;
  /** Code points of `prompt`. */
  readonly chars: number;
  readonly files: readonly IncludedFile[];
  readonly report: ContextFileReport;
}

/** Characters per token when the provider's limits give none (prose and code). */
export const DEFAULT_CHARS_PER_TOKEN = 4;
// The default total cap fills about half the window at the usual 3-4 characters per token,
// leaving room for the task and the answer (local-llm-offload's rule).
const TOTAL_CHARS_PER_TOKEN = 2;

/** Code points, as the backends count them: UTF-16 length minus the surrogate pairs. */
export function countChars(text: string): number {
  let n = text.length;
  for (let i = 0; i < text.length - 1; i++) {
    if (text.charCodeAt(i) >= 0xd800 && text.charCodeAt(i) <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00) n--;
  }
  return n;
}

/** The first `count` code points of `text`. */
function takeChars(text: string, count: number): string {
  let kept = "";
  let seen = 0;
  for (const char of text) {
    if (seen >= count) break;
    kept += char;
    seen += 1;
  }
  return kept;
}

export function contextCaps(settings: ContextFilesSettings, limits: Limits): ContextFilesCaps {
  const maxTotalChars =
    settings.maxTotalChars ?? (limits.contextWindowTokens === undefined ? undefined : limits.contextWindowTokens * TOTAL_CHARS_PER_TOKEN);
  return {
    maxFileChars: maxTotalChars === undefined ? settings.maxFileChars : Math.min(settings.maxFileChars, maxTotalChars),
    maxTotalChars,
  };
}

// One backtick more than the longest run in the content, so a file that holds
// a fenced block (mcp-codex-offload's bug) stays one block.
function fenceFor(content: string): string {
  let longest = 0;
  for (const run of content.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  return "`".repeat(Math.max(4, longest + 1));
}

function expandHome(file: string): string {
  return file === "~" || file.startsWith("~/") ? homedir() + file.slice(1) : file;
}

// Reads the head of the file only: a huge file must not fill the memory. 4 bytes
// per code point at most, so this many bytes always hold the characters kept.
// Opened without blocking and checked to be a regular file: a FIFO with no
// writer or a device would hang the server, which is single-threaded.
function readLocal(file: string, maxFileChars: number): { readonly content: string; readonly error: undefined } | { readonly content: undefined; readonly error: string } {
  let fd: number | undefined;
  try {
    fd = openSync(expandHome(file), constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return { content: undefined, error: "not a regular file" };
    const buffer = Buffer.alloc(4 * maxFileChars + 4);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    // Invalid UTF-8 is replaced, not refused.
    return { content: buffer.subarray(0, read).toString("utf8"), error: undefined };
  } catch (error) {
    return { content: undefined, error: (error as NodeJS.ErrnoException).code ?? String(error) };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function buildContextPrompt(task: string, entries: readonly ContextFile[], caps: ContextFilesCaps): ContextPrompt {
  const parts: string[] =
    entries.length === 0
      ? [task]
      : ['The files you need are included below under "## File": you cannot read any other file.', `## Task\n${task}`];
  const files: IncludedFile[] = [];
  const truncated: string[] = [];
  const skipped: string[] = [];
  let total = 0;
  let full = false;

  for (const entry of entries) {
    const name = typeof entry === "string" ? entry : entry.path;
    if (full) {
      skipped.push(name);
      continue;
    }
    const read = typeof entry === "string" ? readLocal(entry, caps.maxFileChars) : { content: entry.content, error: undefined };
    if (read.content === undefined) {
      parts.push(`## File: ${name}\n[file not found or not readable: ${read.error}]`);
      continue;
    }
    let content = read.content;
    let cut: string | undefined;
    if (countChars(content) > caps.maxFileChars) {
      content = takeChars(content, caps.maxFileChars);
      cut = `the file is longer than ${caps.maxFileChars} characters`;
    }
    if (caps.maxTotalChars !== undefined && total + countChars(content) > caps.maxTotalChars) {
      content = takeChars(content, Math.max(caps.maxTotalChars - total, 0));
      cut = `total context limit of ${caps.maxTotalChars} characters reached`;
      full = true;
    }
    if (cut !== undefined) truncated.push(name);
    const chars = countChars(content);
    total += chars;
    files.push({ path: name, chars });
    const fence = fenceFor(content);
    parts.push(`## File: ${name}\n${fence}\n${content}${cut === undefined ? "" : `\n[... cut: ${cut}]`}\n${fence}`);
  }

  const prompt = parts.join("\n\n");
  return { prompt, chars: countChars(prompt), files, report: { truncated, skipped } };
}

/**
 * The call is refused before reaching the backend when the prompt cannot fit
 * the provider's context window or input limit, so the caller learns at once
 * which files to cut. The window is an estimate: characters / `charsPerToken`.
 */
export function inputTooLarge(chars: number, limits: Limits, files: readonly IncludedFile[]): OffloadError | undefined {
  const charsPerToken = limits.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
  const bounds: { readonly chars: number; readonly text: string }[] = [];
  const { contextWindowTokens, maxInputChars } = limits;
  if (contextWindowTokens !== undefined) {
    bounds.push({
      chars: contextWindowTokens * charsPerToken,
      text: `${contextWindowTokens} tokens (${contextWindowTokens * charsPerToken} characters at ${charsPerToken} per token)`,
    });
  }
  if (maxInputChars !== undefined) bounds.push({ chars: maxInputChars, text: `${maxInputChars} characters` });
  const binding = bounds.filter((b) => chars > b.chars).sort((a, b) => a.chars - b.chars)[0];
  if (binding === undefined) return undefined;

  const largest = [...files]
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 5)
    .map((f) => `${f.path} (${f.chars})`);
  return new OffloadError(
    "context",
    `Prompt too large: ${chars} characters (about ${Math.ceil(chars / charsPerToken)} tokens); ` +
      `the limit is ${binding.text}, ${chars - binding.chars} over. Send a shorter prompt or fewer context_files` +
      (largest.length > 0 ? `; largest: ${largest.join(", ")}.` : ".")
  );
}

/** Goes before the answer when the model did not see the whole input. */
export function contextWarning(report: ContextFileReport, inputTruncated: boolean | undefined, caps: ContextFilesCaps): string {
  const notes: string[] = [];
  const total = caps.maxTotalChars === undefined ? "" : `, ${caps.maxTotalChars} in total`;
  if (report.truncated.length > 0) {
    notes.push(`- Cut by the character limits (${caps.maxFileChars} per file${total}): ${report.truncated.join(", ")}`);
  }
  if (report.skipped.length > 0) notes.push(`- Left out because the total limit was reached: ${report.skipped.join(", ")}`);
  if (inputTruncated) notes.push("- The provider cut part of the input to fit its context window.");
  if (notes.length === 0) return "";
  return [
    "[mcp-offload] ATTENZIONE: the model did not see the whole input, so the answer below may be incomplete or wrong.",
    ...notes,
    "",
    "",
  ].join("\n");
}
