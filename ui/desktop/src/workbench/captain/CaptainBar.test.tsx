import type { ReactElement } from 'react';
import { fireEvent, render as renderBare, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { CaptainUpdate } from '@aaif/goose-acp-client';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelAcpPermissionRequestsForSession,
  requestAcpPermission,
} from '../../acp/permissionRequests';
import { CaptainBar } from './CaptainBar';

const render = (ui: ReactElement) => renderBare(ui, { wrapper: IntlTestWrapper });

const { stopCaptain } = vi.hoisted(() => ({ stopCaptain: vi.fn(async () => undefined) }));
vi.mock('../../acp/chatSessionController', () => ({
  acpChatSessionController: { stopCaptain },
}));

const CAPTAIN: CaptainUpdate = {
  chats: [
    { sessionId: 'search', title: 'Compare with D1', status: 'finished' },
    { sessionId: 'amend', title: 'Amend claim 1', status: 'running' },
  ],
  status: { progress: 'working', summary: 'Claim 1 is being amended' },
};

function permission(sessionId: string): RequestPermissionRequest {
  return {
    sessionId,
    options: [
      { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny once', kind: 'reject_once' },
    ],
    toolCall: { toolCallId: 'write-1', title: 'Write claims.md', rawInput: {}, content: [] },
  };
}

afterEach(() => {
  cancelAcpPermissionRequestsForSession('amend');
  cancelAcpPermissionRequestsForSession('search');
  cancelAcpPermissionRequestsForSession('unrelated');
});

describe('CaptainBar', () => {
  it('answers the approval of a chat that is not open', async () => {
    const onOpenChat = vi.fn();
    const response = requestAcpPermission(permission('amend'));
    render(
      <CaptainBar captainId="captain" captain={CAPTAIN} isBusy={false} onOpenChat={onOpenChat} />
    );

    expect(screen.getByTestId('captain-needs-you')).toHaveTextContent('Amend claim 1');
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(onOpenChat).toHaveBeenCalledWith('amend');

    fireEvent.click(screen.getByRole('button', { name: 'Allow Once' }));
    await expect(response).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    expect(screen.queryByTestId('captain-needs-you')).not.toBeInTheDocument();
  });

  it('shows one card when the server asks again, and answers the latest request', async () => {
    void requestAcpPermission(permission('amend'));
    const again = requestAcpPermission(permission('amend'));
    render(
      <CaptainBar captainId="captain" captain={CAPTAIN} isBusy={false} onOpenChat={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Allow Once' }));
    await expect(again).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
  });

  it('shows one question at a time, and the next one on request or once it is answered', async () => {
    const captain: CaptainUpdate = {
      chats: [
        { sessionId: 'amend', title: 'Amend claim 1', status: 'running' },
        { sessionId: 'search', title: 'Compare with D1', status: 'running' },
      ],
    };
    const amend = requestAcpPermission(permission('amend'));
    void requestAcpPermission(permission('search'));
    render(
      <CaptainBar captainId="captain" captain={captain} isBusy={false} onOpenChat={vi.fn()} />
    );

    const needsYou = screen.getByTestId('captain-needs-you');
    expect(needsYou).toHaveTextContent('Amend claim 1');
    expect(needsYou).not.toHaveTextContent('Compare with D1');
    fireEvent.click(screen.getByRole('button', { name: 'Next (1 of 2)' }));
    expect(needsYou).toHaveTextContent('Compare with D1');
    fireEvent.click(screen.getByRole('button', { name: 'Next (2 of 2)' }));

    fireEvent.click(screen.getByRole('button', { name: 'Allow Once' }));
    await expect(amend).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    expect(screen.getByTestId('captain-needs-you')).toHaveTextContent('Compare with D1');
    expect(screen.queryByRole('button', { name: /Next/ })).not.toBeInTheDocument();
  });

  it('leaves out the questions of chats it does not lead', () => {
    void requestAcpPermission(permission('unrelated'));
    render(
      <CaptainBar captainId="captain" captain={CAPTAIN} isBusy={false} onOpenChat={vi.fn()} />
    );

    expect(screen.queryByTestId('captain-needs-you')).not.toBeInTheDocument();
  });

  it('shows the whole question of a captain that waits, until it works again', () => {
    const captain: CaptainUpdate = {
      chats: [],
      status: { progress: 'waiting_for_user', summary: 'May I save it as claim-1-draft-v2.md?' },
    };
    const bar = (isBusy: boolean) => (
      <CaptainBar captainId="captain" captain={captain} isBusy={isBusy} onOpenChat={vi.fn()} />
    );
    const { rerender } = render(bar(false));
    expect(screen.getByText('Needs you')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveClass('truncate');

    rerender(bar(true));
    expect(screen.queryByText('Needs you')).not.toBeInTheDocument();
  });

  it('stops all chats, and offers that only while one works', () => {
    const { rerender } = render(
      <CaptainBar captainId="captain" captain={CAPTAIN} isBusy={false} onOpenChat={vi.fn()} />
    );
    fireEvent.click(screen.getByTestId('captain-stop-all'));
    expect(stopCaptain).toHaveBeenCalledWith('captain');

    const finished = { ...CAPTAIN, chats: CAPTAIN.chats.slice(0, 1) };
    rerender(
      <CaptainBar captainId="captain" captain={finished} isBusy={false} onOpenChat={vi.fn()} />
    );
    expect(screen.queryByTestId('captain-stop-all')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Claim 1 is being amended');
  });
});
