import type { z } from 'zod';
import type { AttackOfferSchema } from './packages.js';

/** An invented attack on a patent, for tests. */
export const EXAMPLE_ATTACK_OFFER: z.input<typeof AttackOfferSchema> = {
  patent: 'EP 3 456 789 B1 of Beispiel AG',
  time_limit: 'EPO opposition to 14 April 2027. The German nullity action is open only after that.',
  patent_status: 'in force in DE, FR and NL (EPO register, read on 1 December 2026).',
  search_gaps: 'US patents (no key), valves that were on sale before the priority date.',
  documents: [
    {
      id: 'D1',
      name: 'DE 10 2012 000 001 A1, published on 8 August 2013',
      timing: 'published_before',
      read: 'full_text',
    },
    {
      id: 'D3',
      name: 'US 2011/0000003 A1, published on 3 March 2011',
      timing: 'published_before',
      read: 'part',
    },
    {
      id: 'D5',
      name: 'EP 2 900 005 A1, filed earlier, published on 10 June 2016',
      timing: 'filed_before_published_after',
      read: 'full_text',
    },
  ],
  targets: [
    {
      id: 'C1',
      title: 'Claim 1',
      finding: 'D1 shows every feature except the ceramic of the coating. D5 shows them all.',
    },
    {
      id: 'F1',
      title: 'Fallback: claim 4, the bonding layer',
      finding: 'D3 names a bonding layer for ceramic coatings in para. [0022]. D5 does not.',
    },
    {
      id: 'F2',
      title: 'Fallback: claim 6, the pressure sensor',
      finding: 'No document that we found shows it.',
    },
  ],
  packages: [
    {
      id: 'A',
      name: 'Opposition with D5 on novelty',
      summary: 'File a short opposition with one clear attack.',
      forum: 'epo_opposition',
      attacks: [{ ground: 'novelty', claims: 'Claims 1 and 2', documents: ['D5'] }],
      result: 'Claim 1 falls. The owner can probably keep claim 4.',
      answers: [
        { target: 'C1', how: 'D5 shows every feature of claim 1.', strength: 'strong' },
        { target: 'F1', how: 'D5 has no bonding layer, and it does not count for inventive step.', strength: 'weak' },
        { target: 'F2', how: 'Not attacked.', strength: 'weak' },
      ],
      advantages: ['Low cost, and easy to prove.'],
      risks: ['The owner limits to claim 4, and that claim covers our product too.'],
      drafts: ['Notice of opposition (Word)', 'Claim chart for D5'],
    },
    {
      id: 'B',
      name: 'Opposition on novelty and inventive step',
      summary: 'File the opposition with D5 on novelty, and with D1 as the lead document for inventive step.',
      forum: 'epo_opposition',
      attacks: [
        { ground: 'novelty', claims: 'Claims 1 and 2', documents: ['D5'] },
        { ground: 'inventive_step', claims: 'Claims 1 to 5', documents: ['D1', 'D3'] },
        { ground: 'added_matter', claims: 'Claim 1' },
      ],
      result: 'Claims 1 to 5 fall. The owner can probably keep claim 6, which our product does not use.',
      answers: [
        { target: 'C1', how: 'D5 on novelty, and D1 with D3 on inventive step.', strength: 'strong' },
        { target: 'F1', how: 'D3 gives the bonding layer and the reason to use it.', strength: 'fair' },
        { target: 'F2', how: 'Not attacked. It needs one more search.', strength: 'weak' },
      ],
      choices: [
        {
          id: 'lead',
          question: 'Which document leads the attack on inventive step?',
          suggested: '1',
          options: [
            {
              id: '1',
              label: 'D1, the valve with a coated sealing face',
              effect: 'Same purpose as the patent. Only the ceramic is missing.',
              basis: [{ quote: 'die Dichtfläche ist mit einer Beschichtung versehen', place: 'D1, para. [0018]' }],
            },
            {
              id: '2',
              label: 'D3, the ceramic coating for pumps',
              effect: 'Shows the ceramic and the bonding layer, but for another machine.',
              risks: ['The owner can say that nobody would start from a pump.'],
            },
          ],
        },
      ],
      advantages: ['Reaches the first fallback too.'],
      risks: ['The attack on added matter is weak and can take attention from the others.'],
      drafts: ['Notice of opposition (Word)', 'Claim charts for D1, D3 and D5', 'List of evidence'],
    },
    {
      id: 'C',
      name: 'Watch, and keep the attack ready',
      summary: 'File nothing now, and prepare the file for a nullity action if the owner sues.',
      forum: 'no_attack',
      attacks: [],
      result: 'The patent stays in force. The owner does not learn of our interest.',
      answers: [
        { target: 'C1', how: 'Charts are kept ready.', strength: 'weak' },
        { target: 'F1', how: 'Charts are kept ready.', strength: 'weak' },
        { target: 'F2', how: 'Time for one more search.', strength: 'weak' },
      ],
      advantages: ['Does not wake the owner.'],
      risks: ['After the opposition period each country needs its own action, at a much higher cost.'],
      drafts: ['Internal memo with the claim charts'],
    },
  ],
  extras: [
    {
      id: 'search',
      label: 'One more search for the pressure sensor of claim 6',
      why: 'It is the only fallback without a document.',
      suggested: true,
    },
    {
      id: 'client',
      label: 'Letter to the client that explains the options',
      why: 'The client decides on cost and on being visible.',
    },
  ],
  recommendation: {
    package: 'B',
    reason: 'Our product has the bonding layer, so the attack must reach claim 4 and not only claim 1.',
    unless: 'The client does not want to be seen as the opponent.',
  },
};
