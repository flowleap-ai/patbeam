import { useConfig } from '../../components/ConfigContext';

export const CAPTAINS_KEY = 'PATBEAM_CAPTAINS_ENABLED';

export function useCaptainsEnabled(): boolean {
  return useConfig().config[CAPTAINS_KEY] === true;
}
