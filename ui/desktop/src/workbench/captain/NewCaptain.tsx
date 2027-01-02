import { useEffect, useState } from 'react';
import { ShipWheel } from 'lucide-react';
import { useConfig } from '../../components/ConfigContext';
import { useModelAndProvider } from '../../components/ModelAndProviderContext';
import { useIntl } from '../../i18n';
import type { ProviderDetails } from '../../types/providers';
import { cn } from '../../utils';
import { captainMessages } from './messages';

export function NewCaptainButton({ onClick }: { onClick: () => void }) {
  const label = useIntl().formatMessage(captainMessages.newCaptain);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-7 w-7 items-center justify-center rounded-full text-text-tertiary transition-colors hover:bg-background-tertiary hover:text-text-primary"
      data-testid="job-new-captain-button"
    >
      <ShipWheel className="h-3.5 w-3.5" />
    </button>
  );
}

interface NewCaptainOptionsProps {
  isCaptain: boolean;
  onIsCaptainChange: (isCaptain: boolean) => void;
  /** `undefined` when no configured service can lead. */
  service: ProviderDetails | undefined;
  onServiceChange: (service: ProviderDetails | undefined) => void;
}

/** Above the composer of a new chat: whether it is a captain, and which service leads. */
export function NewCaptainOptions({
  isCaptain,
  onIsCaptainChange,
  service,
  onServiceChange,
}: NewCaptainOptionsProps) {
  const intl = useIntl();
  const { getProviders } = useConfig();
  const { currentProvider } = useModelAndProvider();
  const [services, setServices] = useState<ProviderDetails[] | null>(null);

  useEffect(() => {
    if (!isCaptain) {
      return undefined;
    }
    let mounted = true;
    void getProviders(false).then((providers) => {
      if (!mounted) return;
      const able = providers.filter((entry) => entry.is_configured && entry.can_be_captain);
      setServices(able);
      onServiceChange(able.find((entry) => entry.name === currentProvider) ?? able[0]);
    });
    return () => {
      mounted = false;
    };
  }, [isCaptain, getProviders, currentProvider, onServiceChange]);

  return (
    <div className="px-2 pb-3">
      <div
        role="radiogroup"
        aria-label={intl.formatMessage(captainMessages.kind)}
        className="inline-flex rounded-lg bg-background-secondary p-0.5"
      >
        {[false, true].map((captain) => (
          <button
            key={String(captain)}
            type="button"
            role="radio"
            aria-checked={isCaptain === captain}
            onClick={() => onIsCaptainChange(captain)}
            className={cn(
              'flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
              isCaptain === captain
                ? 'bg-background-primary text-text-primary shadow-sm'
                : 'text-text-tertiary hover:text-text-primary'
            )}
          >
            {captain && <ShipWheel className="h-3 w-3" />}
            {intl.formatMessage(captain ? captainMessages.kindCaptain : captainMessages.kindChat)}
          </button>
        ))}
      </div>

      {isCaptain && (
        <div className="mt-2 space-y-2 text-xs text-text-secondary">
          <p>{intl.formatMessage(captainMessages.introduction)}</p>
          {services?.length === 0 ? (
            <p role="alert" className="text-text-danger">
              {intl.formatMessage(captainMessages.noService)}
            </p>
          ) : (
            <label className="flex items-center gap-2">
              <span>{intl.formatMessage(captainMessages.service)}</span>
              <select
                value={service?.name ?? ''}
                disabled={!services}
                onChange={(event) =>
                  onServiceChange(services?.find((entry) => entry.name === event.target.value))
                }
                className="h-7 min-w-0 rounded-md border border-border-primary bg-background-primary px-2 text-xs text-text-primary"
              >
                {services?.map((entry) => (
                  <option key={entry.name} value={entry.name}>
                    {entry.metadata.display_name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
