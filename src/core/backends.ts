import type { Limits, Provider } from "./provider";

// The backends the server knows: one entry each, with the metadata the
// core needs before anything is loaded, and a `load()` that imports the
// implementation only when a provider uses it (so a backend's dependencies
// are needed only when it is on).

export type BackendKind = "api" | "cli" | "local";

export interface BackendMeta {
  /** `api`: called with a key; `cli`: a vendor's CLI as a harness; `local`: a local daemon. */
  readonly kind: BackendKind;
  /** Terms of the plan a `subscription` key on this backend may be bound to. */
  readonly termsUrl: string | undefined;
  /** Only `test` configurations may enable it. */
  readonly testOnly: boolean;
  load(): Promise<BackendFactory>;
}

export type BackendFactory = (context: BackendContext) => Provider;

export interface BackendContext {
  /** The provider's name in the config. */
  readonly id: string;
  readonly backend: string;
  /** `bin` from the config: where the backend's binary is, when given. */
  readonly bin: string | undefined;
  /** `key` from the config, with `env:` references already resolved. */
  readonly key: string | undefined;
  /** `limits` from the config. */
  readonly limits: Limits;
  /** Backend-specific settings from the config. */
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

export const BACKENDS: Readonly<Record<string, BackendMeta>> = {
  // Canned answers for the tests. `api` so that the billing warning is
  // exercised; no real backend is called ever.
  fake: {
    kind: "api",
    termsUrl: "https://example.invalid/fake-terms",
    testOnly: true,
    load: async () => (await import("../providers/fake/index.js")).createFakeProvider,
  },
  "fake-cli": {
    kind: "cli",
    termsUrl: undefined,
    testOnly: true,
    load: async () => (await import("../providers/fake/index.js")).createFakeProvider,
  },
};

export function backendMeta(name: string): BackendMeta | undefined {
  return Object.hasOwn(BACKENDS, name) ? BACKENDS[name] : undefined;
}
