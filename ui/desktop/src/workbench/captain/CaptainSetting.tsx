import { useConfig } from '../../components/ConfigContext';
import { Switch } from '../../components/ui/switch';
import { formatAcpError } from '../../acp/errors';
import { useIntl } from '../../i18n';
import { toastError } from '../../toasts';
import { captainMessages } from './messages';
import { CAPTAINS_KEY, useCaptainsEnabled } from './useCaptainsEnabled';

export function CaptainSetting() {
  const intl = useIntl();
  const { upsert } = useConfig();
  const enabled = useCaptainsEnabled();
  const title = intl.formatMessage(captainMessages.settingTitle);

  const handleToggle = async (checked: boolean) => {
    try {
      await upsert(CAPTAINS_KEY, checked, false);
    } catch (error) {
      toastError({
        title: intl.formatMessage(captainMessages.settingFailed),
        msg: formatAcpError(error),
      });
    }
  };

  return (
    <div className="flex items-center justify-between">
      <div>
        <h3 className="text-text-primary text-xs">{title}</h3>
        <p className="text-xs text-text-secondary max-w-md mt-[2px]">
          {intl.formatMessage(captainMessages.settingDescription)}
        </p>
      </div>
      <div className="flex items-center">
        <Switch
          checked={enabled}
          onCheckedChange={handleToggle}
          variant="mono"
          aria-label={title}
          data-testid="captains-setting"
        />
      </div>
    </div>
  );
}
