import { getTextAndImageContent, type Message } from '../../types/message';
import { getCreditsExhaustedNotification } from '../context_management/CreditsExhaustedNotification';
import { getInlineSystemNotification } from '../context_management/SystemNotificationInline';
import { isToolResponseOnlyUserMessage } from '../toolcalls/workGroupSegments';

export interface ConversationTurn {
  id: string;
  index: number;
  messageIndices: number[];
  promptPreview: string;
  responsePreview: string | null;
}

const MAX_PROMPT_PREVIEW_LENGTH = 140;
const MAX_RESPONSE_PREVIEW_LENGTH = 260;

export function getMessageAnchorId(message: Message, index: number): string {
  return message.id ?? `msg-${index}-${message.created}`;
}

function isSystemNotificationMessage(message: Message): boolean {
  return (
    getCreditsExhaustedNotification(message) !== undefined ||
    getInlineSystemNotification(message) !== undefined
  );
}

export function stripMarkdownForPreview(input: string): string {
  return input
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, ' $1 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncatePreview(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function summarizeUserMessage(message: Message): string {
  const { textContent, imagePaths } = getTextAndImageContent(message);
  const cleaned = stripMarkdownForPreview(textContent);
  if (cleaned.length > 0) {
    return truncatePreview(cleaned, MAX_PROMPT_PREVIEW_LENGTH);
  }
  const hasInlineImage = message.content.some((item) => item.type === 'image');
  if (imagePaths.length > 0 || hasInlineImage) {
    return 'Attached image';
  }
  return 'Message';
}

function summarizeAssistantMessage(message: Message): string | null {
  const { textContent } = getTextAndImageContent(message);
  const cleaned = stripMarkdownForPreview(textContent);
  if (cleaned.length === 0) {
    return null;
  }
  return truncatePreview(cleaned, MAX_RESPONSE_PREVIEW_LENGTH);
}

export function extractConversationTurns(messages: readonly Message[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let currentTurn: ConversationTurn | null = null;

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message.metadata.userVisible) {
      continue;
    }

    const isUser = message.role === 'user';
    if (isToolResponseOnlyUserMessage(message, isUser)) {
      continue;
    }

    if (isSystemNotificationMessage(message)) {
      continue;
    }

    if (isUser) {
      currentTurn = {
        id: getMessageAnchorId(message, index),
        index: turns.length,
        messageIndices: [index],
        promptPreview: summarizeUserMessage(message),
        responsePreview: null,
      };
      turns.push(currentTurn);
      continue;
    }

    const assistantPreview = summarizeAssistantMessage(message);
    if (!currentTurn) {
      currentTurn = {
        id: getMessageAnchorId(message, index),
        index: turns.length,
        messageIndices: [index],
        promptPreview: assistantPreview
          ? truncatePreview(assistantPreview, MAX_PROMPT_PREVIEW_LENGTH)
          : 'Assistant',
        responsePreview: null,
      };
      turns.push(currentTurn);
      continue;
    }

    currentTurn.messageIndices.push(index);
    if (assistantPreview) {
      currentTurn.responsePreview = assistantPreview;
    }
  }

  return turns;
}

export function buildTurnIdByMessageIndex(messages: readonly Message[]): Map<number, string> {
  const turns = extractConversationTurns(messages);
  const map = new Map<number, string>();
  for (const turn of turns) {
    for (const messageIndex of turn.messageIndices) {
      map.set(messageIndex, turn.id);
    }
  }
  return map;
}
