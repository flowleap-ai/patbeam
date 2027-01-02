import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { BasisSource } from '@patbeam/craft';
import { useBasisChoosing } from './useBasisChoosing';

const APPLICATION: BasisSource = {
  markedSha256: 'a',
  sha256: 'a',
  text: {
    kind: 'docx',
    paragraphs: ['The seal is glued to the base.', 'The lid is glued to the base.'],
  },
};
const ROW = { document: 'Claims.docx', key: 'k', paragraphKey: 'p' };

it('saves only words that the check can find again, and waits for other words if not', () => {
  const save = vi.fn(async () => {});
  const onProblem = vi.fn();
  const { result } = renderHook(() => useBasisChoosing('a', save, onProblem));

  act(() => result.current.start(ROW, APPLICATION));
  act(() => result.current.chooseQuote('glued to the base'));
  expect(onProblem).toHaveBeenCalledWith(expect.stringContaining('more than one paragraph'));
  expect(save).not.toHaveBeenCalled();
  expect(result.current.choosing).toEqual(ROW);

  act(() => result.current.chooseQuote('The seal is glued to the base'));
  expect(save).toHaveBeenCalledWith({
    ...ROW,
    sha256: 'a',
    quote: 'The seal is glued to the base',
  });
  expect(result.current.choosing).toBeNull();
});
