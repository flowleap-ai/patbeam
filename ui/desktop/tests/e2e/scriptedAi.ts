import { createServer, type IncomingMessage, type Server } from 'http';
import type { AddressInfo } from 'net';

export interface AiRequest {
  messages: { role: string; content: unknown }[];
}

export type AiReply = string | { tool: string; arguments: Record<string, unknown> }[];

export interface Script {
  /** How the chat's first message starts. Chats run side by side, so this tells them apart. */
  opening: string;
  reply: (request: AiRequest) => AiReply | Promise<AiReply>;
}

/** An OpenAI-compatible service that plays scripts, so that a test costs nothing. */
export class ScriptedAi {
  private constructor(private readonly server: Server) {}

  static async start(scripts: Script[], chatTitle: string): Promise<ScriptedAi> {
    const server = createServer(async (request, response) => {
      if (request.method !== 'POST') {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({ object: 'list', data: [{ id: 'gpt-4o-mini', object: 'model' }] })
        );
        return;
      }
      const body = withoutTurnContext(JSON.parse(await readBody(request)) as AiRequest);
      const first = textOf(body.messages.find((message) => message.role === 'user')?.content);
      const script = scripts.find(({ opening }) => first.startsWith(opening));
      const reply = script ? await script.reply(body) : chatTitle;
      response.setHeader('content-type', 'text/event-stream');
      const isText = typeof reply === 'string';
      const delta = isText
        ? { content: reply }
        : {
            tool_calls: reply.map((call, index) => ({
              index,
              id: `call_${globalThis.crypto.randomUUID()}`,
              type: 'function',
              function: { name: call.tool, arguments: JSON.stringify(call.arguments) },
            })),
          };
      const id = `chatcmpl-${globalThis.crypto.randomUUID()}`;
      response.write(event(id, delta, null));
      response.write(event(id, {}, isText ? 'stop' : 'tool_calls'));
      response.end('data: [DONE]\n\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return new ScriptedAi(server);
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

export function textOf(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content ?? '');
}

/** patbeam adds the time and folder to every request, sometimes as a message of its own. */
function withoutTurnContext({ messages }: AiRequest): AiRequest {
  return {
    messages: messages
      .map((message) =>
        typeof message.content === 'string'
          ? {
              ...message,
              content: message.content.replace(/<turn-context>[\s\S]*<\/turn-context>/, '').trim(),
            }
          : message
      )
      .filter(({ role, content }) => role !== 'user' || content !== ''),
  };
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Uint8Array);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function event(id: string, delta: object, finishReason: string | null): string {
  const chunk = {
    id,
    object: 'chat.completion.chunk',
    created: 1766229303,
    model: 'gpt-4o-mini',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}
