// A backend that answers canned text and usage, for the tests. It is loaded
// only through a config that names `backend: fake` or `fake-cli`, which the
// registry refuses outside the tests. Never calls anything.

import type { DelegateOptions, DelegateRequest, DelegateResult, Limits, ModelInfo, OffloadErrorCategory, Provider } from "../../core/provider";
import { OffloadError } from "../../core/provider";

export const FAKE_MODELS: readonly ModelInfo[] = [
  { id: "fake-1", description: "The first fake model", contextWindowTokens: 4096, efforts: [] },
  { id: "fake-2", description: "The second fake model", contextWindowTokens: 8192, efforts: ["low", "high"] },
];

export interface FakeOptions {
  /** The text every call answers; default `FAKE <provider id>: <prompt>`. */
  readonly text?: string;
  /** Reports `inputTruncated` when the prompt is longer, as a backend that cut the input to fit its window. */
  readonly truncate_over_chars?: number;
}

/** What the fake throws on a bad input; `FakeProvider.translateError` turns it into an `OffloadError`. */
export class FakeBackendError extends Error {
  constructor(
    readonly category: OffloadErrorCategory,
    message: string
  ) {
    super(message);
    this.name = "FakeBackendError";
  }
}

export class FakeProvider implements Provider {
  readonly limits: Limits;

  constructor(
    readonly id: string,
    private readonly text: string | undefined,
    limits: Limits,
    private readonly truncateOverChars: number | undefined
  ) {
    this.limits = limits;
  }

  listModels(): Promise<ModelInfo[]> {
    return Promise.resolve([...FAKE_MODELS]);
  }

  delegate(request: DelegateRequest, options: DelegateOptions): Promise<DelegateResult> {
    if (request.model !== undefined && !FAKE_MODELS.some((m) => m.id === request.model)) {
      const available = FAKE_MODELS.map((m) => m.id).join(", ");
      return Promise.reject(new FakeBackendError("model", `Unknown model "${request.model}". Available: ${available}.`));
    }
    options.onProgress("fake: starting");
    options.onProgress("fake: done");
    const text = this.text ?? `FAKE ${this.id}: ${request.prompt}`;
    const truncateOverChars = this.truncateOverChars;
    const inputTruncated = truncateOverChars !== undefined && request.prompt.length > truncateOverChars;
    return Promise.resolve({
      text,
      usage: {
        inputTokens: inputTruncated ? truncateOverChars : request.prompt.length,
        outputTokens: text.length,
        cachedInputTokens: undefined,
        reasoningOutputTokens: undefined,
      },
      inputTruncated: inputTruncated ? true : undefined,
    });
  }

  translateError(error: unknown): OffloadError {
    if (error instanceof FakeBackendError) return new OffloadError(error.category, error.message, { cause: error });
    if (error instanceof OffloadError) return error;
    return new OffloadError("other", `Fake backend failed: ${String(error)}`, { cause: error });
  }
}

export function createFakeProvider(context: {
  readonly id: string;
  readonly limits: Limits;
  readonly options: Readonly<Record<string, string | number | boolean>>;
}): Provider {
  const text = context.options.text;
  const { truncate_over_chars: truncateOverChars } = context.options;
  return new FakeProvider(
    context.id,
    typeof text === "string" ? text : undefined,
    context.limits,
    typeof truncateOverChars === "number" ? truncateOverChars : undefined
  );
}
