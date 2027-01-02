import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import type { ActionRequired } from '../../types/message';
import type { AcpPermissionRequest } from '../permissionRequestTypes';
import {
  type AcpChatStateChange,
  type AdapterState,
  DEFAULT_VISIBLE_MESSAGE_METADATA,
  messagesChange,
  rawInputToArguments,
  toolIdentity,
} from './shared';

export function permissionContent({
  generation,
  request,
}: AcpPermissionRequest): ActionRequired & { type: 'actionRequired' } {
  const toolCallId = request.toolCall.toolCallId;
  const prompt = permissionPrompt(request);
  return {
    type: 'actionRequired',
    data: {
      actionType: 'toolConfirmation',
      generation,
      id: toolCallId,
      toolName: toolIdentity(request.toolCall).toolName ?? request.toolCall.title ?? toolCallId,
      arguments: rawInputToArguments(request.toolCall.rawInput),
      ...(prompt ? { prompt } : {}),
    },
  };
}

export function applyPermissionRequest(
  state: AdapterState,
  permissionRequest: AcpPermissionRequest
): AcpChatStateChange[] {
  const toolCallId = permissionRequest.request.toolCall.toolCallId;
  removePermissionRequestFromState(state, toolCallId);

  state.messages.push({
    id: `acp_permission_${toolCallId}`,
    role: 'assistant',
    created: Math.floor(Date.now() / 1000),
    content: [permissionContent(permissionRequest)],
    metadata: { ...DEFAULT_VISIBLE_MESSAGE_METADATA },
  });

  return messagesChange(state);
}

export function cancelPermissionRequest(
  state: AdapterState,
  toolCallId: string,
  generation: string
): AcpChatStateChange[] {
  return removePermissionRequestFromState(state, toolCallId, generation)
    ? messagesChange(state)
    : [];
}

function removePermissionRequestFromState(
  state: AdapterState,
  toolCallId: string,
  generation?: string
): boolean {
  let changed = false;

  state.messages = state.messages.flatMap((message) => {
    const content = message.content.filter((content) => {
      const matches =
        content.type === 'actionRequired' &&
        content.data.actionType === 'toolConfirmation' &&
        content.data.id === toolCallId &&
        (generation === undefined || content.data.generation === generation);
      changed ||= matches;
      return !matches;
    });

    if (content.length === message.content.length) {
      return [message];
    }

    return content.length > 0 ? [{ ...message, content }] : [];
  });

  return changed;
}

function permissionPrompt(request: RequestPermissionRequest): string | undefined {
  for (const content of request.toolCall.content ?? []) {
    if (content.type === 'content' && content.content.type === 'text') {
      return content.content.text;
    }
  }

  return undefined;
}
