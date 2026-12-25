import { describe, expect, it } from 'vitest';
import { selectionMessage } from '../offer/offer.js';
import { EXAMPLE_CLEARANCE_OFFER } from './fixture.js';
import { ClearanceOfferSchema, clearancePackageOffer } from './packages.js';

function issuesFor(change: (draft: typeof EXAMPLE_CLEARANCE_OFFER) => void) {
  const draft = structuredClone(EXAMPLE_CLEARANCE_OFFER);
  change(draft);
  const result = ClearanceOfferSchema.safeParse(draft);
  return result.success
    ? []
    : result.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`);
}

describe('ClearanceOfferSchema', () => {
  it('refuses a package that is silent about a right', () => {
    expect(issuesFor((draft) => draft.packages[1].answers.pop())).toEqual([
      'packages.1.answers: Package B does not answer right P3.',
    ]);
  });

  it('refuses a conclusion on infringement, but not a quote or the name of an opinion', () => {
    for (const text of ['The product infringes claim 1.', 'It does not infringe.', 'We are free to operate.', 'Anspruch 1 wird verletzt.']) {
      expect(issuesFor((draft) => (draft.rights[0].finding = text))).toHaveLength(1);
    }
    expect(
      issuesFor((draft) => {
        draft.rights[0].finding = 'Get a non-infringement opinion.';
        draft.packages[0].choices![0].options[0].basis![0].quote = 'reads on a scale';
      })
    ).toEqual([]);
  });

  it('refuses a strong design-around of a right whose own claims were not read', () => {
    expect(
      issuesFor((draft) => {
        draft.packages[0].answers[2] = {
          right: 'P3',
          action: 'design_around',
          how: 'No sensor.',
          strength: 'strong',
        };
      })
    ).toEqual([
      'packages.0.answers.2.strength: Package A: “Design around” cannot be strong for P3, because its own claims were not read.',
    ]);
  });
});

describe('clearancePackageOffer', () => {
  const parsed = ClearanceOfferSchema.parse(EXAMPLE_CLEARANCE_OFFER);

  it('says first that it is not an opinion, and warns for the US and without counsel', () => {
    const notes = clearancePackageOffer(parsed).notes!;
    expect(notes[0]).toMatch(/^Not a freedom-to-operate opinion/);
    expect(notes[1]).toContain('§284');
    expect(notes[2]).toContain('not confirmed that counsel directs');

    const calm = clearancePackageOffer({ ...parsed, us_market: false, counsel_directed: true }).notes!;
    expect(calm[0]).toMatch(/^Not a freedom-to-operate opinion/);
    expect(calm[1]).toMatch(/^Markets:/);
  });

  it('gives the package and the new design to the agent', () => {
    const offer = clearancePackageOffer(parsed);
    const message = selectionMessage(offer, { packageId: 'A', options: {}, extraIds: [], note: '' });
    expect(message).toMatch(/^Prepare clearance package A, “Change the seal before the launch”, for Valve V200/);
    expect(message).toContain('What replaces the ceramic seal? A steel seal with a polymer ring');
  });
});
