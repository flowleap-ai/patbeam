import { useCallback, useState } from 'react';
import {
  type BasisPassageProblem,
  basisPassageProblem,
  type BasisPlace,
  type BasisSource,
} from '@patbeam/craft';
import type { SaveBasisChoicePayload } from '../../matter/types';
import type { BasisChoosing } from './basisContext';
import { passagesOfPlaces } from './passagesOfPlaces';

const PROBLEMS: Record<BasisPassageProblem, string> = {
  'cover-page':
    'These words are on the cover page of the publication. The abstract is not a basis (Article 85 EPC). Select words in the description or the claims as filed.',
  'later-claims':
    'These words are in claims from after the filing, so they are not a basis. Select words in the description or the claims as filed.',
  'several-paragraphs':
    'These words are in more than one paragraph, so the place is not clear. Select more words.',
  'not-found':
    'PatBeam cannot find these words together in the application. Select words from one paragraph, or from one page of a PDF.',
};

export interface BasisChoosingState {
  choosing: BasisChoosing | null;
  /** `application` is the text that the check compared. */
  start: (choosing: BasisChoosing, application: BasisSource) => void;
  cancel: () => void;
  chooseQuote: (quote: string, sheet?: number) => void;
  choosePlaces: (choosing: BasisChoosing, places: readonly BasisPlace[]) => void;
}

/** The choice of a passage for an addition. Words that the check cannot find again are not saved. */
export function useBasisChoosing(
  sourceSha256: string | undefined,
  saveChoice: (choice: SaveBasisChoicePayload) => Promise<void>,
  onProblem: (message: string) => void
): BasisChoosingState {
  const [state, setState] = useState<{ choosing: BasisChoosing; application: BasisSource } | null>(
    null
  );
  const cancel = useCallback(() => setState(null), []);
  return {
    choosing: state?.choosing ?? null,
    start: useCallback((choosing, application) => setState({ choosing, application }), []),
    cancel,
    chooseQuote: useCallback(
      (quote, sheet) => {
        if (!state || !sourceSha256) return;
        const passage = { quote, ...(sheet === undefined ? {} : { sheet }) };
        const problem = basisPassageProblem(state.application, passage);
        if (problem) {
          onProblem(PROBLEMS[problem]);
          return;
        }
        setState(null);
        void saveChoice({ ...state.choosing, sha256: sourceSha256, ...passage });
      },
      [state, sourceSha256, saveChoice, onProblem]
    ),
    choosePlaces: useCallback(
      (choosing, places) => {
        if (!sourceSha256 || places.length === 0) return;
        setState(null);
        void saveChoice({ ...choosing, sha256: sourceSha256, ...passagesOfPlaces(places) });
      },
      [sourceSha256, saveChoice]
    ),
  };
}
