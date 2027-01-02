import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  ConnectorCredentialMap,
  ConnectorHost,
  ConnectorProvider,
  CredentialLookup,
} from '@flowleap/connectors';

export type Env = Readonly<Record<string, string | undefined>>;
export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

export const KEY_VARIABLES: Readonly<Record<ConnectorProvider, readonly string[]>> = {
  epoOps: ['EPO_CLIENT_ID', 'EPO_CLIENT_SECRET'],
  usptoOdp: ['USPTO_ODP_API_KEY'],
  semanticScholar: ['SEMANTIC_SCHOLAR_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  dpma: ['DPMA_CONNECT_PLUS_USERNAME', 'DPMA_CONNECT_PLUS_PASSWORD'],
};

export interface OfficeKeySetup {
  readonly name: string;
  readonly signupUrl: string;
}

export const OFFICE_KEY_SETUP: Readonly<Partial<Record<ConnectorProvider, OfficeKeySetup>>> = {
  epoOps: { name: 'European Patent Office (EPO OPS)', signupUrl: 'https://developers.epo.org/' },
  usptoOdp: { name: 'USPTO Open Data Portal', signupUrl: 'https://data.uspto.gov/' },
  mistral: { name: 'Mistral OCR', signupUrl: 'https://console.mistral.ai/' },
  dpma: {
    name: 'DPMAconnectPlus',
    signupUrl:
      'https://www.dpma.de/english/services/online_services/dpmaconnectplus/index.html',
  },
};

const missingKeys = new AsyncLocalStorage<(provider: ConnectorProvider) => void>();

/** Runs one tool call and reports each provider whose key it asked for and did not find. */
export function watchMissingKeys<T>(
  onMissing: (provider: ConnectorProvider) => void,
  run: () => Promise<T>
): Promise<T> {
  return missingKeys.run(onMissing, run);
}

function envValue(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

export function hasProviderKeys(env: Env, provider: ConnectorProvider): boolean {
  return KEY_VARIABLES[provider].every((key) => envValue(env, key) !== undefined);
}

function credentialsFromEnv<P extends ConnectorProvider>(
  env: Env,
  provider: P
): ConnectorCredentialMap[P] | undefined {
  if (!hasProviderKeys(env, provider)) return undefined;
  const [first, second] = KEY_VARIABLES[provider].map((k) => envValue(env, k) as string);
  const map: { [K in ConnectorProvider]: () => ConnectorCredentialMap[K] } = {
    epoOps: () => ({ consumerKey: first, consumerSecret: second }),
    usptoOdp: () => ({ apiKey: first }),
    semanticScholar: () => ({ apiKey: first }),
    mistral: () => ({ apiKey: first }),
    dpma: () => ({ username: first, password: second }),
  };
  return map[provider]() as ConnectorCredentialMap[P];
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

function createMemoryCache(now: () => number, maxEntries = 500) {
  const store = new Map<string, CacheEntry>();
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) {
        store.delete(key);
        return undefined;
      }
      return entry.value as T;
    },
    async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
      if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      store.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
    },
  };
}

export interface PatBeamHostOptions {
  readonly env?: Env;
  readonly fetch?: FetchFn;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}

export function createPatBeamHost(options: PatBeamHostOptions = {}): ConnectorHost {
  const env = options.env ?? process.env;
  const fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((line: string) => process.stderr.write(line));
  const cache = createMemoryCache(now);

  const emit = (level: string, message: string, rest: unknown[]) => {
    const suffix = rest
      .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
      .join(' ');
    log(`[patbeam-mcp] ${level}: ${message}${suffix ? ' ' + suffix : ''}\n`);
  };

  return {
    fetch: fetchFn,
    cache,
    async credentials<P extends ConnectorProvider>(provider: P): Promise<CredentialLookup<P>> {
      const creds = credentialsFromEnv(env, provider);
      if (provider === 'semanticScholar' && !creds) {
        // Semantic Scholar works keyless at a lower rate limit.
        return {
          status: 'available',
          credentials: {} as ConnectorCredentialMap[P],
          owner: 'user',
        };
      }
      if (creds) return { status: 'available', credentials: creds, owner: 'user' };
      missingKeys.getStore()?.(provider);
      return { status: 'missing' };
    },
    logger: {
      info: () => {
        // Keep stderr quiet unless warn/error.
      },
      warn: (message, ...rest) => emit('warn', message, rest),
      error: (message, ...rest) => emit('error', message, rest),
    },
    now,
  };
}
