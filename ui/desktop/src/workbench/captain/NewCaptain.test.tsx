import type { ReactElement } from 'react';
import { render as renderBare, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { expect, it, vi } from 'vitest';
import { NewCaptainOptions } from './NewCaptain';

const render = (ui: ReactElement) => renderBare(ui, { wrapper: IntlTestWrapper });

const service = (name: string, is_configured: boolean, can_be_captain: boolean) => ({
  name,
  is_configured,
  can_be_captain,
  metadata: { display_name: name },
});
const getProviders = vi.fn(async () => [
  service('amp-acp', true, false),
  service('mistral', false, true),
  service('openai', true, true),
  service('ollama', true, true),
]);
vi.mock('../../components/ConfigContext', () => ({ useConfig: () => ({ getProviders }) }));
vi.mock('../../components/ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({ currentProvider: 'ollama' }),
}));

it('offers only connected services that can lead, and starts with the one in use', async () => {
  const onServiceChange = vi.fn();
  render(
    <NewCaptainOptions
      isCaptain={true}
      onIsCaptainChange={vi.fn()}
      service={undefined}
      onServiceChange={onServiceChange}
    />
  );

  expect(await screen.findAllByRole('option')).toHaveLength(2);
  expect(screen.getByRole('option', { name: 'openai' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'amp-acp' })).not.toBeInTheDocument();
  expect(onServiceChange).toHaveBeenCalledWith(expect.objectContaining({ name: 'ollama' }));
});
