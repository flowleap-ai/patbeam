import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationContentValue,
  ElicitationSchema,
} from '@agentclientprotocol/sdk/unstable';
import { v7 as uuidv7 } from 'uuid';
import { elicitationContent } from './adapter/elicitations';
import { isRecord } from './adapter/shared';
import { acpChatSessionActions, acpElicitationUserInputRequestId } from './chatSessionStore';
import { addOpenQuestion, removeOpenQuestion } from './openQuestions';

type SessionScopedFormElicitationRequest = CreateElicitationRequest & {
  mode: 'form';
  sessionId: string;
  requestedSchema: ElicitationSchema;
};

export interface AcpElicitationRequest {
  id: string;
  sessionId: string;
  request: SessionScopedFormElicitationRequest;
  requester?: string;
}

interface PendingElicitationRequest {
  serverId: string | undefined;
  request: AcpElicitationRequest;
  resolve: (response: CreateElicitationResponse) => void;
  timeoutId: ReturnType<typeof setTimeout>;
}

const pendingRequests = new Map<string, PendingElicitationRequest>();
export const ACP_ELICITATION_TIMEOUT_SECONDS = 300;

export async function requestAcpElicitation(
  request: CreateElicitationRequest,
  isManagedBackend = false
): Promise<CreateElicitationResponse> {
  if (!isSessionScopedFormElicitation(request)) {
    return cancelledElicitationResponse();
  }

  const goose = request._meta?.goose;
  const requester = isManagedBackend && isRecord(goose) ? goose.elicitationRequester : undefined;
  const elicitationRequest: AcpElicitationRequest = {
    id: `acp_elicitation_${uuidv7()}`,
    sessionId: request.sessionId,
    request,
    requester: typeof requester === 'string' ? requester.trim() || undefined : undefined,
  };
  const key = elicitationRequestKey(elicitationRequest.sessionId, elicitationRequest.id);
  const serverId =
    isRecord(goose) && typeof goose.elicitationId === 'string' ? goose.elicitationId : undefined;
  if (serverId) {
    dropAskedBefore(elicitationRequest.sessionId, serverId);
  }

  return new Promise<CreateElicitationResponse>((resolve) => {
    const timeoutId = setTimeout(() => {
      const pending = pendingRequests.get(key);
      if (!pending) {
        return;
      }

      pendingRequests.delete(key);
      removeOpenQuestion(key);
      acpChatSessionActions.setElicitationStatus(
        elicitationRequest.sessionId,
        elicitationRequest.id,
        'cancelled'
      );
      acpChatSessionActions.resolveUserInputRequest(
        elicitationRequest.sessionId,
        acpElicitationUserInputRequestId(elicitationRequest.id)
      );
      pending.resolve(cancelledElicitationResponse());
    }, ACP_ELICITATION_TIMEOUT_SECONDS * 1000);

    pendingRequests.set(key, { serverId, request: elicitationRequest, resolve, timeoutId });
    addOpenQuestion(key, {
      sessionId: elicitationRequest.sessionId,
      content: elicitationContent(elicitationRequest),
    });
    acpChatSessionActions.applyElicitationRequest(elicitationRequest);
  });
}

/**
 * The server asks again when a chat is opened while its question is open. The first request
 * stays unanswered, because cancelling it would refuse the question.
 */
function dropAskedBefore(sessionId: string, serverId: string): void {
  for (const [key, pending] of pendingRequests) {
    if (pending.request.sessionId === sessionId && pending.serverId === serverId) {
      pendingRequests.delete(key);
      removeOpenQuestion(key);
      clearTimeout(pending.timeoutId);
      acpChatSessionActions.setElicitationStatus(sessionId, pending.request.id, 'cancelled');
      acpChatSessionActions.resolveUserInputRequest(
        sessionId,
        acpElicitationUserInputRequestId(pending.request.id)
      );
    }
  }
}

export function resolveAcpElicitationRequest(
  sessionId: string,
  elicitationId: string,
  userData: Record<string, unknown>
): boolean {
  const key = elicitationRequestKey(sessionId, elicitationId);
  const pending = pendingRequests.get(key);
  if (!pending) {
    return false;
  }

  pendingRequests.delete(key);
  removeOpenQuestion(key);
  clearTimeout(pending.timeoutId);
  acpChatSessionActions.setElicitationStatus(sessionId, elicitationId, 'submitted');
  acpChatSessionActions.resolveUserInputRequest(
    sessionId,
    acpElicitationUserInputRequestId(elicitationId)
  );
  pending.resolve(acceptedElicitationResponse(userData));
  return true;
}

export function cancelAcpElicitationRequestsForSession(sessionId: string): void {
  for (const [key, pending] of pendingRequests) {
    if (pending.request.sessionId === sessionId) {
      pendingRequests.delete(key);
      removeOpenQuestion(key);
      clearTimeout(pending.timeoutId);
      acpChatSessionActions.setElicitationStatus(sessionId, pending.request.id, 'cancelled');
      pending.resolve(cancelledElicitationResponse());
    }
  }
}

function isSessionScopedFormElicitation(
  request: CreateElicitationRequest
): request is SessionScopedFormElicitationRequest {
  return request.mode === 'form' && 'sessionId' in request && typeof request.sessionId === 'string';
}

function acceptedElicitationResponse(userData: Record<string, unknown>): CreateElicitationResponse {
  return {
    action: 'accept',
    content: userData as Record<string, ElicitationContentValue>,
  };
}

function cancelledElicitationResponse(): CreateElicitationResponse {
  return { action: 'cancel' };
}

function elicitationRequestKey(sessionId: string, elicitationId: string): string {
  return `${sessionId}\u0000${elicitationId}`;
}
