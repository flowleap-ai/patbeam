import type { CaptainUpdate } from '@aaif/goose-acp-client';
import { useIntl } from '../../i18n';
import { cn } from '../../utils';
import { captainMessages } from './messages';

/** The state of one of a captain's chats, in words, for its row in the sidebar. */
export function CaptainChatStatus({
  status,
  needsUser,
  className,
}: {
  status: CaptainUpdate['chats'][number]['status'];
  needsUser: boolean;
  className?: string;
}) {
  const intl = useIntl();
  return (
    <span
      className={cn(
        'flex-none text-[10px]',
        needsUser
          ? 'font-medium text-text-warning'
          : status === 'failed' || status === 'interrupted'
            ? 'text-text-danger'
            : 'text-text-tertiary',
        className
      )}
    >
      {intl.formatMessage(needsUser ? captainMessages.needsYou : captainMessages[status])}
    </span>
  );
}
