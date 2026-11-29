// The enabled providers, instantiated. Only enabled providers are loaded,
// so a backend's dependencies are needed only when it is on.

import { BACKENDS, type BackendContext } from "./backends";
import type { Config, ProviderConfig } from "./config";
import type { Provider } from "./provider";

export class StartupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StartupError";
  }
}

export interface Registry {
  /** Enabled providers by id. */
  readonly providers: ReadonlyMap<string, Provider>;
  /** Ids of the enabled providers, in config order. */
  readonly ids: readonly string[];
  get(id: string | undefined): Provider | undefined;
  /** The provider `default_provider` names. */
  getDefault(): Provider;
}

export interface RegistryOptions {
  /** Enable the backends marked `testOnly`. For the tests only. */
  readonly testBackends?: boolean;
}

function knownBackends(testBackends: boolean): string {
  return Object.entries(BACKENDS)
    .filter(([, meta]) => testBackends || !meta.testOnly)
    .map(([name]) => name)
    .join(", ");
}

export async function loadProvider(
  id: string,
  config: ProviderConfig,
  testBackends: boolean
): Promise<Provider> {
  const meta = Object.hasOwn(BACKENDS, config.backend) ? BACKENDS[config.backend] : undefined;
  if (meta === undefined) {
    throw new StartupError(
      `provider "${id}": unknown backend "${config.backend}". Known backends: ${knownBackends(testBackends) || "none"}`
    );
  }
  if (meta.testOnly && !testBackends) {
    throw new StartupError(`provider "${id}": backend "${config.backend}" is available in tests only`);
  }
  const factory = await meta.load();
  const context: BackendContext = {
    id,
    backend: config.backend,
    bin: config.bin,
    key: config.key,
    limits: config.limits,
    options: config.options,
  };
  return factory(context);
}

export async function createRegistry(config: Config, options: RegistryOptions = {}): Promise<Registry> {
  const testBackends = options.testBackends ?? false;
  const entries = Object.entries(config.providers).filter(([, p]) => p.enabled);
  const loaded = await Promise.all(entries.map(([id, p]) => loadProvider(id, p, testBackends)));
  const providers = new Map(loaded.map((p) => [p.id, p]));
  const ids = [...providers.keys()];

  const def = providers.get(config.defaultProvider);
  if (def === undefined) {
    throw new StartupError(`default_provider "${config.defaultProvider}" is not enabled`);
  }

  return {
    providers,
    ids,
    get: (id) => (id === undefined ? undefined : providers.get(id)),
    getDefault: () => def,
  };
}
