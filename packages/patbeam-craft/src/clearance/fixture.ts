import type { z } from 'zod';
import type { ClearanceOfferSchema } from './packages.js';

/** An invented freedom-to-operate screen, for tests. */
export const EXAMPLE_CLEARANCE_OFFER: z.input<typeof ClearanceOfferSchema> = {
  product: 'Valve V200 with ceramic seal, specification of 3 May 2026',
  markets: 'DE, FR: make and sell. US: sell.',
  us_market: true,
  counsel_directed: false,
  gaps: 'USPTO not searched (no key). The French register was not checked.',
  rights: [
    {
      id: 'P1',
      name: 'EP 3 456 789 B1, Beispiel AG',
      status: 'in_force',
      territory: 'DE and FR, to March 2034 at the latest (EPO register).',
      claims_read: 'local_claims',
      finding: 'The specification shows every element of claim 1 except the bonding layer, which it does not mention.',
    },
    {
      id: 'P2',
      name: 'EP 4 000 002 A1, Beispiel AG',
      status: 'pending',
      territory: 'Divisional of P1, all EPO states.',
      claims_read: 'local_claims',
      finding: 'Claim 1 names a ceramic seal without a bonding layer. All its elements are in the specification.',
    },
    {
      id: 'P3',
      name: 'US 10,000,003 B2, Example Inc.',
      status: 'unclear',
      territory: 'US. The payment of the maintenance fees was not checked.',
      claims_read: 'family_member',
      finding: 'The European claims name a pressure sensor, which the product has. The US claims can differ.',
    },
  ],
  packages: [
    {
      id: 'A',
      name: 'Change the seal before the launch',
      summary: 'Replace the ceramic seal, and get an opinion on the US patent before the first sale there.',
      result: 'Launch in DE and FR with the new seal. The US waits for the opinion.',
      answers: [
        { right: 'P1', action: 'design_around', how: 'The new seal has no ceramic.', strength: 'strong' },
        { right: 'P2', action: 'design_around', how: 'As for P1, but the claims can still change.', strength: 'fair' },
        { right: 'P3', action: 'full_opinion', how: 'Counsel reads the US claims and the file.', strength: 'fair' },
      ],
      choices: [
        {
          id: 'seal',
          question: 'What replaces the ceramic seal?',
          suggested: '1',
          options: [
            {
              id: '1',
              label: 'A steel seal with a polymer ring',
              effect: 'No ceramic element is left. Lower heat resistance.',
              basis: [{ quote: 'wherein the coating is a ceramic', place: 'claim 1 of P1' }],
            },
            {
              id: '2',
              label: 'A glass seal',
              effect: 'Keeps the heat resistance.',
              risks: ['Glass is close to a ceramic, so equivalents need a closer look.'],
            },
          ],
        },
      ],
      advantages: ['Does not depend on the owner of the patents.'],
      risks: ['New tests of the seal delay the launch.'],
      drafts: ['Brief for the engineers', 'Instruction letter for US counsel'],
    },
    {
      id: 'B',
      name: 'Keep the seal, and attack or license',
      summary: 'Send observations against P2 now, and look for prior art against P1. Ask for a licence if that fails.',
      result: 'The product stays as it is. The launch waits until P1 is solved.',
      answers: [
        { right: 'P1', action: 'challenge', how: 'A search for ceramic seals before 2014 comes first.', strength: 'fair' },
        { right: 'P2', action: 'challenge', how: 'Observations by a third party during the examination.', strength: 'fair' },
        { right: 'P3', action: 'full_opinion', how: 'Counsel reads the US claims and the file.', strength: 'fair' },
      ],
      advantages: ['The product keeps its best feature.'],
      risks: ['The owner may learn of the product.', 'A long time without a clear answer.'],
      drafts: ['Search plan against P1', 'Observations against P2 (Word)'],
    },
  ],
  extras: [
    {
      id: 'watch',
      label: 'Watch list for the family of P1 and P2',
      why: 'The claims of P2 can change until the grant.',
      suggested: true,
    },
    {
      id: 'letter',
      label: 'Draft of a protective letter for the Unified Patent Court',
      why: 'It puts our arguments before the court if the owner asks for a fast injunction.',
    },
  ],
  recommendation: {
    package: 'A',
    reason: 'The launch date matters most, and only a new seal deals with P1 and P2 at the same time.',
    unless: 'The tests show that no other seal stands the heat.',
  },
};
