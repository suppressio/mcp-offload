// What every backend implements. The core (tools, server, transports) only
// talks to this interface; `src/providers/<backend>/` implements it.

export type OffloadErrorCategory = "auth" | "quota" | "model" | "context" | "busy" | "cancelled" | "other";

/** An error the agent can act on: a category to branch on and a readable message. */
export class OffloadError extends Error {
  readonly category: OffloadErrorCategory;

  constructor(category: OffloadErrorCategory, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OffloadError";
    this.category = category;
  }
}

export interface ModelInfo {
  id: string;
  description: string | undefined;
  contextWindowTokens: number | undefined;
  /** Efforts the model accepts (`effort` in `delegate`); empty when it takes none. */
  efforts: readonly string[];
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | undefined;
  reasoningOutputTokens: number | undefined;
}

export interface Limits {
  contextWindowTokens: number | undefined;
  maxInputChars: number | undefined;
  /** Rough conversion used by the context-window pre-check. */
  charsPerToken: number | undefined;
}

export interface DelegateRequest {
  prompt: string;
  /** Unset: the backend's default model. */
  model: string | undefined;
  /** Must be one of the model's `efforts` (see `ModelInfo`). */
  effort: string | undefined;
}

export interface DelegateResult {
  text: string;
  usage: Usage;
  /** Set when the backend cut part of the input to fit the context window. */
  inputTruncated: boolean | undefined;
}

export interface DelegateOptions {
  /** Progress updates for the client, with a short message. */
  onProgress: (message: string) => void;
  /** Aborts the call when the client cancels the request. */
  signal: AbortSignal;
}

export interface Provider {
  /** The name the config gives the provider (the `provider` argument of the tools). */
  readonly id: string;
  readonly limits: Limits;
  listModels(): Promise<ModelInfo[]>;
  delegate(request: DelegateRequest, options: DelegateOptions): Promise<DelegateResult>;
  /** Turns anything the backend throws into an `OffloadError`. */
  translateError(error: unknown): OffloadError;
}
