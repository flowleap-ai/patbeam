import { describe, expect, it } from 'vitest';
import type { Message, MessageContent } from '../../types/message';
import {
  buildTurnIdByMessageIndex,
  extractConversationTurns,
  stripMarkdownForPreview,
} from './conversationTurns';

const visibleMeta: Message['metadata'] = { agentVisible: true, userVisible: true };
const hiddenMeta: Message['metadata'] = { agentVisible: true, userVisible: false };

function msg(
  id: string,
  role: Message['role'],
  content: MessageContent[],
  metadata: Message['metadata'] = visibleMeta
): Message {
  return { id, role, created: 1, content, metadata };
}

describe('stripMarkdownForPreview', () => {
  it('removes common markdown syntax and collapses whitespace', () => {
    const raw = `## Summary\n\n- Checked **PR 1307** and \`61 tests\`\n- See [the report](https://example.com)\n\n\`\`\`ts\nconst ok = true;\n\`\`\``;
    expect(stripMarkdownForPreview(raw)).toBe(
      'Summary Checked PR 1307 and 61 tests See the report const ok = true;'
    );
  });
});

describe('extractConversationTurns', () => {
  it('groups user prompts with their assistant replies and ignores tool-response-only user messages', () => {
    const messages: Message[] = [
      msg('u1', 'user', [{ type: 'text', text: 'Check open PRs' }]),
      msg('a1-work', 'assistant', [
        { type: 'text', text: 'Let me inspect the PR list.' },
        {
          type: 'toolRequest',
          id: 'req-1',
          toolCall: { status: 'success', value: { name: 'gh', arguments: {} } },
        },
      ]),
      msg('u1-tool-res', 'user', [
        {
          type: 'toolResponse',
          id: 'req-1',
          toolResult: { status: 'success', value: { content: [] } },
        },
      ]),
      msg('a1-final', 'assistant', [
        { type: 'text', text: 'PR 1307 passed all 61 browser tests.' },
      ]),
      msg('u2', 'user', [{ type: 'text', text: 'do SIGNING_REQUESTS=open' }]),
      msg('a2', 'assistant', [{ type: 'text', text: 'Signing is open on 8100.' }]),
    ];

    const turns = extractConversationTurns(messages);
    expect(turns).toHaveLength(2);

    expect(turns[0]).toMatchObject({
      id: 'u1',
      index: 0,
      messageIndices: [0, 1, 3],
      promptPreview: 'Check open PRs',
      responsePreview: 'PR 1307 passed all 61 browser tests.',
    });

    expect(turns[1]).toMatchObject({
      id: 'u2',
      index: 1,
      messageIndices: [4, 5],
      promptPreview: 'do SIGNING_REQUESTS=open',
      responsePreview: 'Signing is open on 8100.',
    });

    const map = buildTurnIdByMessageIndex(messages);
    expect(map.get(0)).toBe('u1');
    expect(map.get(1)).toBe('u1');
    expect(map.get(3)).toBe('u1');
    expect(map.get(4)).toBe('u2');
    expect(map.get(5)).toBe('u2');
  });

  it('skips hidden messages and system notifications', () => {
    const messages: Message[] = [
      msg('hidden', 'user', [{ type: 'text', text: 'Internal prompt' }], hiddenMeta),
      msg('u1', 'user', [{ type: 'text', text: 'First question' }]),
      msg('sys', 'assistant', [
        { type: 'systemNotification', notificationType: 'inlineMessage', msg: 'Compacted' },
      ]),
      msg('a1', 'assistant', [{ type: 'text', text: 'First answer' }]),
    ];

    const turns = extractConversationTurns(messages);
    expect(turns).toHaveLength(1);
    expect(turns[0].id).toBe('u1');
    expect(turns[0].responsePreview).toBe('First answer');
  });

  it('uses an image fallback when a user sends only an image', () => {
    const messages: Message[] = [
      msg('u-img', 'user', [{ type: 'image', data: 'abc', mimeType: 'image/png' }]),
    ];

    const turns = extractConversationTurns(messages);
    expect(turns).toHaveLength(1);
    expect(turns[0].promptPreview).toBe('Attached image');
  });

  it('handles a leading assistant message before any user prompt', () => {
    const messages: Message[] = [
      msg('a0', 'assistant', [{ type: 'text', text: 'Welcome! How can I help?' }]),
      msg('u1', 'user', [{ type: 'text', text: 'Inspect claim 1' }]),
    ];

    const turns = extractConversationTurns(messages);
    expect(turns).toHaveLength(2);
    expect(turns[0].id).toBe('a0');
    expect(turns[0].promptPreview).toBe('Welcome! How can I help?');
    expect(turns[1].id).toBe('u1');
  });
});
