import type { CaptainUpdate } from '@aaif/goose-acp-client';
import { useIntl } from '../../i18n';
import { cn } from '../../utils';
import { captainMessages } from './messages';

/** The state of a captain or of one of its chats, in words, for its row in the sidebar. */
export function CaptainChatStatus({
  status,
  className,
}: {
  status: CaptainUpdate['chats'][number]['status'] | 'needsYou';
  className?: string;
}) {
  const intl = useIntl();
  return (
    <span
      className={cn(
        'flex-none text-[10px]',
        status === 'needsYou'
          ? 'font-medium text-text-warning'
          : status === 'failed' || status === 'interrupted'
            ? 'text-text-danger'
            : 'text-text-tertiary',
        className
      )}
    >
      {intl.formatMessage(captainMessages[status])}
    </span>
  );
}
