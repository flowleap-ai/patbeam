import { describe, expect, it } from 'vitest';
import { selectionMessage } from '../offer/offer.js';
import { EXAMPLE_ATTACK_OFFER } from './fixture.js';
import { AttackOfferSchema, attackPackageOffer } from './packages.js';

function issuesFor(change: (draft: typeof EXAMPLE_ATTACK_OFFER) => void) {
  const draft = structuredClone(EXAMPLE_ATTACK_OFFER);
  change(draft);
  const result = AttackOfferSchema.safeParse(draft);
  return result.success
    ? []
    : result.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`);
}

describe('AttackOfferSchema', () => {
  it('refuses a package that is silent about a fallback of the owner', () => {
    expect(issuesFor((draft) => draft.packages[0].answers.pop())).toEqual([
      'packages.0.answers: Package A does not answer target F2.',
    ]);
  });

  it('refuses a later published application for inventive step in Europe, and accepts it in the US', () => {
    const useD5 = (draft: typeof EXAMPLE_ATTACK_OFFER) => {
      draft.packages[1].attacks = [
        { ground: 'inventive_step', claims: 'Claim 1', documents: ['D1', 'D5'] },
      ];
    };
    expect(issuesFor(useD5)).toEqual([
      'packages.1.attacks.0: Package B: D5 was published too late for inventive step. Here it counts for novelty only.',
    ]);
    expect(
      issuesFor((draft) => {
        useD5(draft);
        draft.packages[1].forum = 'us_ipr';
      })
    ).toEqual([]);
  });

  it('refuses a ground that the forum does not have', () => {
    const attackWith = (ground: 'clarity' | 'added_matter', forum: 'epo_opposition' | 'us_ipr') =>
      issuesFor((draft) => {
        draft.packages[1].forum = forum;
        draft.packages[1].attacks = [{ ground, claims: 'Claim 1' }];
      });
    expect(attackWith('clarity', 'epo_opposition')).toEqual([
      'packages.1.attacks.0: Package B: Clarity is not a ground in this forum (EPO opposition).',
    ]);
    expect(attackWith('added_matter', 'us_ipr')).toHaveLength(1);
  });

  it('refuses an attack on novelty with two documents, and a document that is not listed', () => {
    expect(issuesFor((draft) => (draft.packages[0].attacks[0].documents = ['D1', 'D5']))).toEqual([
      'packages.0.attacks.0: Package A: An attack on novelty needs exactly one document.',
    ]);
    expect(issuesFor((draft) => (draft.packages[0].attacks[0].documents = ['D9']))).toEqual([
      'packages.0.attacks.0: Package A: There is no document D9.',
    ]);
  });

  it('refuses a route without an attack', () => {
    expect(issuesFor((draft) => (draft.packages[0].attacks = []))).toEqual([
      'packages.0.attacks: Package A needs at least one attack, or the forum "no_attack" and none.',
    ]);
  });
});

describe('attackPackageOffer', () => {
  const offer = attackPackageOffer(AttackOfferSchema.parse(EXAMPLE_ATTACK_OFFER));

  it('lists the attacks in order, and names the documents that were not read in full', () => {
    expect(offer.packages[1].requests).toEqual([
      'Novelty: Claims 1 and 2, over D5',
      'Inventive step: Claims 1 to 5, over D1 with D3',
      'Added matter: Claim 1',
    ]);
    expect(offer.notRead).toEqual(['D3 (read in part)']);
  });

  it('gives the package and the lead document to the agent', () => {
    const message = selectionMessage(offer, { packageId: 'B', options: {}, extraIds: [], note: '' });
    expect(message).toMatch(/^Prepare attack package B, “Opposition on novelty and inventive step”, for EP/);
    expect(message).toContain('Which document leads the attack on inventive step? D1, the valve');
  });
});
