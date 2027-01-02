import { useMemo, useState } from 'react';
import { ShipWheel, Square } from 'lucide-react';
import type { CaptainUpdate } from '@aaif/goose-acp-client';
import { isWorking, waitsForUser } from '../../acp/captains';
import { acpChatSessionController } from '../../acp/chatSessionController';
import { resolveAcpElicitationRequest } from '../../acp/elicitationRequests';
import { formatAcpError } from '../../acp/errors';
import { useOpenQuestions } from '../../acp/openQuestions';
import ElicitationRequest from '../../components/ElicitationRequest';
import ToolCallConfirmation from '../../components/ToolCallConfirmation';
import { useIntl } from '../../i18n';
import { toastError } from '../../toasts';
import { cn } from '../../utils';
import { captainMessages } from './messages';

interface CaptainBarProps {
  captainId: string;
  captain: CaptainUpdate;
  /** The captain itself works on an answer. */
  isBusy: boolean;
  onOpenChat: (chatId: string) => void;
}

/** Above the composer of a captain: what its chats ask the user, and how the work stands. */
export function CaptainBar({ captainId, captain, isBusy, onOpenChat }: CaptainBarProps) {
  const intl = useIntl();
  const openQuestions = useOpenQuestions();
  const questions = useMemo(
    () =>
      captain.chats
        .filter(isWorking)
        .flatMap((chat) =>
          [...openQuestions]
            .filter(([, question]) => question.sessionId === chat.sessionId)
            .map(([key, question]) => ({ key, chat, content: question.content }))
        ),
    [captain.chats, openQuestions]
  );
  const [shownKey, setShownKey] = useState<string>();
  const shown = Math.max(
    questions.findIndex(({ key }) => key === shownKey),
    0
  );
  const question = questions[shown];
  const working = captain.chats.filter(isWorking).length;
  const summary = captain.status?.summary;
  const waits = waitsForUser(captain) && !isBusy;

  const stopAll = async () => {
    try {
      await acpChatSessionController.stopCaptain(captainId);
    } catch (error) {
      toastError({
        title: intl.formatMessage(captainMessages.stopFailed),
        msg: formatAcpError(error),
      });
    }
  };

  if (working === 0 && !summary) {
    return null;
  }

  return (
    <div className="mb-2 flex flex-col gap-2" data-testid="captain-bar">
      {question && (
        <section
          aria-label={intl.formatMessage(captainMessages.needsYou)}
          data-testid="captain-needs-you"
        >
          <div className="mb-1 flex items-center gap-2 px-1 text-xs">
            <span className="flex-none font-medium text-text-warning">
              {intl.formatMessage(captainMessages.needsYou)}
            </span>
            <span className="min-w-0 flex-1 truncate text-text-secondary">
              {question.chat.title}
            </span>
            {questions.length > 1 && (
              <button
                type="button"
                onClick={() => setShownKey(questions[(shown + 1) % questions.length].key)}
                className="flex-none text-text-tertiary hover:text-text-primary hover:underline"
              >
                {intl.formatMessage(captainMessages.nextQuestion, {
                  position: shown + 1,
                  total: questions.length,
                })}
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenChat(question.chat.sessionId)}
              className="flex-none text-text-tertiary hover:text-text-primary hover:underline"
            >
              {intl.formatMessage(captainMessages.openChat)}
            </button>
          </div>
          <div key={question.key} className="max-h-[35vh] overflow-y-auto">
            {question.content.data.actionType === 'toolConfirmation' ? (
              <ToolCallConfirmation
                sessionId={question.chat.sessionId}
                isClicked={false}
                actionRequiredContent={question.content}
              />
            ) : (
              <ElicitationRequest
                isCancelledMessage={false}
                isClicked={false}
                actionRequiredContent={question.content}
                onSubmit={async (elicitationId, userData) =>
                  resolveAcpElicitationRequest(question.chat.sessionId, elicitationId, userData)
                }
              />
            )}
          </div>
        </section>
      )}

      <div className="flex min-h-7 items-center gap-2 px-1 text-xs text-text-secondary">
        <ShipWheel className="h-3.5 w-3.5 flex-none text-text-tertiary" />
        {waits && (
          <span className="flex-none font-medium text-text-warning">
            {intl.formatMessage(captainMessages.needsYou)}
          </span>
        )}
        <span
          role="status"
          className={cn('min-w-0 flex-1', waits ? 'break-words text-text-primary' : 'truncate')}
          title={summary}
        >
          {[
            summary,
            working > 0 && intl.formatMessage(captainMessages.chatsWorking, { count: working }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {working > 0 && (
          <button
            type="button"
            onClick={() => void stopAll()}
            className="flex h-6 flex-none items-center gap-1.5 rounded-md px-2 font-medium text-text-secondary transition-colors hover:bg-background-secondary hover:text-text-primary"
            data-testid="captain-stop-all"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            {intl.formatMessage(captainMessages.stopAll)}
          </button>
        )}
      </div>
    </div>
  );
}
