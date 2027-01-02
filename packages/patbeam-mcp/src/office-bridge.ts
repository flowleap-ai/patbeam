import {
  ToolError,
  createConnectors,
  dpmaTools,
  officeTools,
  toolInputJsonSchema,
  type ConnectorProvider,
  type Connectors,
  type ToolAccess,
  type ToolDefinition,
} from '@flowleap/connectors';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  OFFICE_KEY_SETUP,
  createPatBeamHost,
  hasProviderKeys,
  type Env,
  type PatBeamHostOptions,
  watchMissingKeys,
} from './host.js';

export interface McpToolEntry {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
  };
  call(args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult>;
}

interface FigureLike {
  readonly page?: number;
  readonly format?: string;
  readonly mimeType?: string;
  readonly data?: string;
  readonly [key: string]: unknown;
}

/**
 * Formats tool outputs for MCP. For `get_patent_image` results containing base64
 * PNG figures, emits native MCP `image` content blocks alongside stripped JSON
 * metadata so vision models inspect drawings directly without bloating text tokens.
 */
export function formatOfficeToolResult(toolName: string, output: unknown): CallToolResult {
  if (
    toolName === 'get_patent_image' &&
    output !== null &&
    typeof output === 'object' &&
    Array.isArray((output as { figures?: unknown }).figures)
  ) {
    const obj = output as Record<string, unknown> & { figures: FigureLike[] };
    const content: CallToolResult['content'] = [];
    const strippedFigures: Record<string, unknown>[] = [];

    for (const fig of obj.figures) {
      const mime =
        typeof fig.mimeType === 'string'
          ? fig.mimeType
          : fig.format === 'png'
            ? 'image/png'
            : undefined;
      if (typeof fig.data === 'string' && fig.data.length > 0 && mime?.startsWith('image/')) {
        const { data: _omitted, ...meta } = fig;
        strippedFigures.push({ ...meta, imageAttached: true });
        content.push({
          type: 'image',
          data: fig.data,
          mimeType: mime,
        });
      } else {
        strippedFigures.push({ ...fig });
      }
    }

    const metadataText = JSON.stringify({ ...obj, figures: strippedFigures });
    content.unshift({ type: 'text', text: metadataText });
    return { content };
  }

  return {
    content: [
      {
        type: 'text',
        text: typeof output === 'string' ? output : JSON.stringify(output),
      },
    ],
  };
}

const KEYS_LOCATION =
  'PatBeam Settings -> Patent Data (keys are stored in the system keychain). Do not ask for or accept keys in the chat.';

/**
 * The connectors report a missing EPO key as INTERNAL_ERROR, as an error row inside a
 * successful answer, or as "no events found". Each reads as a fault or a clean zero, so the
 * bridge answers for a missing key itself.
 */
function formatMissingKey(toolName: string, provider: ConnectorProvider): CallToolResult {
  const setup = OFFICE_KEY_SETUP[provider];
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          tool: toolName,
          code: 'api_key_missing',
          message: `No ${setup?.name ?? provider} key is set, so this call could not get its data. This is not a "not found" answer.`,
          provider,
          ...(setup ? { signup: setup.signupUrl } : {}),
          hint: `The user can add the key in ${KEYS_LOCATION}`,
        }),
      },
    ],
  };
}

export function formatOfficeToolError(toolName: string, err: unknown): CallToolResult {
  if (err instanceof ToolError) {
    const payload: Record<string, unknown> = {
      tool: toolName,
      code: err.code,
      message: err.message,
      status: err.status,
    };
    if (err.details) payload.details = err.details;
    const isKeyError =
      err.code.includes('key') ||
      err.code.includes('credentials') ||
      err.code.includes('auth') ||
      err.status === 401 ||
      err.status === 403;
    if (isKeyError) {
      payload.hint = `The user can check or replace the key in ${KEYS_LOCATION}`;
    }
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    };
  }

  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ tool: toolName, error: message }) }],
  };
}

function wrapDefinition(def: ToolDefinition, connectors: Connectors): McpToolEntry {
  const rawSchema = toolInputJsonSchema(def) as Record<string, unknown>;
  // Remove top-level $schema for cleaner MCP client compatibility.
  const { $schema: _unused, ...inputSchema } = rawSchema;
  return {
    name: def.name,
    description: def.description,
    inputSchema: inputSchema.type === 'object' ? inputSchema : { type: 'object', ...inputSchema },
    annotations: def.annotations
      ? {
          title: def.annotations.title,
          readOnlyHint: def.annotations.readOnlyHint,
          destructiveHint: def.annotations.destructiveHint,
        }
      : undefined,
    async call(args, signal) {
      const missing = new Set<ConnectorProvider>();
      try {
        const parsed = def.input.parse(args ?? {});
        // The connectors retry for several seconds without the key, so do not wait for them.
        let reportOwnKey: (result: CallToolResult) => void = () => {};
        const ownKeyMissing = new Promise<CallToolResult>((resolve) => {
          reportOwnKey = resolve;
        });
        const answer = watchMissingKeys(
          (provider) => {
            missing.add(provider);
            if (provider === def.access) {
              reportOwnKey(formatMissingKey(def.name, provider));
            }
          },
          async () => def.handler(parsed, { connectors, signal })
        ).then((output) => formatOfficeToolResult(def.name, output));
        return await Promise.race([ownKeyMissing, answer]);
      } catch (err) {
        const [provider, ...others] = missing;
        return provider && others.length === 0
          ? formatMissingKey(def.name, provider)
          : formatOfficeToolError(def.name, err);
      }
    },
  };
}

export function createOfficeMcpTools(options: PatBeamHostOptions = {}): McpToolEntry[] {
  const env: Env = options.env ?? process.env;
  const host = createPatBeamHost({ ...options, env });
  const connectors = createConnectors(host);
  const defs: ToolDefinition[] = [...officeTools()];

  // Include DPMAconnectPlus tools when DPMA credentials are configured locally.
  if (hasProviderKeys(env, 'dpma')) {
    defs.push(...(dpmaTools() as unknown as ToolDefinition[]));
  }

  return defs.map((def) => wrapDefinition(def, connectors));
}
