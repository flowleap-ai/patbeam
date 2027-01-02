import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acpChatSessionActions } from '../chatSessionStore';
import { acpListSchedules } from '../schedules';
import { startWorkReporter } from '../workReporter';
import type { AcpElicitationRequest } from '../elicitationRequests';

vi.mock('../schedules', () => ({ acpListSchedules: vi.fn() }));

const setWorkRunning = vi.fn();
const getWakelockState = vi.fn();

const lastReport = () => setWorkRunning.mock.lastCall?.[0];

function runUpdate(sessionId: string, activeRunId: string | null) {
  acpChatSessionActions.applyAcpSessionNotification({
    sessionId,
    update: { sessionUpdate: 'session_info_update', _meta: { goose: { activeRunId } } },
  });
}

describe('startWorkReporter', () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    getWakelockState.mockResolvedValue(true);
    vi.mocked(acpListSchedules).mockResolvedValue([]);
    Object.assign(window.electron, { setWorkRunning, getWakelockState });
    stop = startWorkReporter();
  });

  afterEach(() => {
    stop();
    acpChatSessionActions.deleteSnapshot('a');
    acpChatSessionActions.deleteSnapshot('b');
    vi.useRealTimers();
  });

  it('reports work until every chat has finished', () => {
    acpChatSessionActions.startPromptAttempt('a', 'p1');
    acpChatSessionActions.startPromptAttempt('b', 'p2');
    expect(setWorkRunning.mock.calls).toEqual([[true]]);
    acpChatSessionActions.finishPromptAttemptIfCurrent('a', 'p1');
    expect(lastReport()).toBe(true);
    acpChatSessionActions.startPromptCancellation('b', 'p2');
    expect(lastReport()).toBe(false);
  });

  it('counts a run that the server started without a prompt from this window', () => {
    runUpdate('a', 'run-1');
    expect(lastReport()).toBe(true);
    runUpdate('a', null);
    expect(lastReport()).toBe(false);
  });

  it('stops reporting work while a chat waits for an answer', () => {
    acpChatSessionActions.startPromptAttempt('a', 'p1');
    acpChatSessionActions.applyElicitationRequest({
      id: 'e1',
      sessionId: 'a',
      request: {
        sessionId: 'a',
        mode: 'form',
        message: 'Which claim?',
        requestedSchema: { type: 'object', properties: {} },
      },
    } as unknown as AcpElicitationRequest);
    expect(lastReport()).toBe(false);
    acpChatSessionActions.resolveUserInputRequest('a', 'elicitation:e1');
    expect(lastReport()).toBe(true);
  });

  it('reports no work when a running chat is deleted', () => {
    acpChatSessionActions.startPromptAttempt('a', 'p1');
    acpChatSessionActions.deleteSnapshot('a');
    expect(lastReport()).toBe(false);
  });

  it('reports scheduled runs', async () => {
    vi.mocked(acpListSchedules).mockResolvedValue([
      { id: 's', source: '', cron: '', currentlyRunning: true, paused: false },
    ]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(lastReport()).toBe(true);
    vi.mocked(acpListSchedules).mockRejectedValue(new Error('server stopped'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(lastReport()).toBe(false);
  });

  it('does not poll schedules while the setting is off', async () => {
    getWakelockState.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(acpListSchedules).not.toHaveBeenCalled();
  });
});
