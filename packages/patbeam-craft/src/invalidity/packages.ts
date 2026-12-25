import { z } from 'zod';
import {
  checkOffer,
  ExtrasSchema,
  IdSchema,
  NotReadSchema,
  packageParts,
  type PackageOffer,
  RESPONSE_STRENGTHS,
  shortText,
} from '../offer/offer.js';

/** The last part of the MCP tool name. The workbench shows a call of this tool as the chooser. */
export const ATTACK_PACKAGES_TOOL = 'offer_attack_packages';

const GROUNDS = {
  novelty: 'Novelty',
  inventive_step: 'Inventive step',
  added_matter: 'Added matter',
  sufficiency: 'Sufficiency of disclosure',
  eligibility: 'Excluded subject-matter',
  clarity: 'Clarity',
} as const;
type Ground = keyof typeof GROUNDS;

const EUROPEAN_GROUNDS: readonly Ground[] = [
  'novelty',
  'inventive_step',
  'added_matter',
  'sufficiency',
  'eligibility',
];
const US_GROUNDS: readonly Ground[] = [
  'novelty',
  'inventive_step',
  'sufficiency',
  'eligibility',
  'clarity',
];

interface Forum {
  words: string;
  grounds: readonly Ground[];
  /** An application that was filed earlier but published later counts for novelty only. */
  laterPublishedForNoveltyOnly: boolean;
}

const FORUMS = {
  epo_opposition: {
    words: 'EPO opposition',
    grounds: EUROPEAN_GROUNDS,
    laterPublishedForNoveltyOnly: true,
  },
  dpma_opposition: {
    words: 'DPMA opposition',
    grounds: EUROPEAN_GROUNDS,
    laterPublishedForNoveltyOnly: true,
  },
  upc_revocation: {
    words: 'revocation at the Unified Patent Court',
    grounds: EUROPEAN_GROUNDS,
    laterPublishedForNoveltyOnly: true,
  },
  de_nullity: {
    words: 'German nullity action',
    grounds: EUROPEAN_GROUNDS,
    laterPublishedForNoveltyOnly: true,
  },
  us_ipr: {
    words: 'US inter partes review',
    grounds: ['novelty', 'inventive_step'],
    laterPublishedForNoveltyOnly: false,
  },
  us_pgr: {
    words: 'US post-grant review',
    grounds: US_GROUNDS,
    laterPublishedForNoveltyOnly: false,
  },
  us_court: { words: 'US district court', grounds: US_GROUNDS, laterPublishedForNoveltyOnly: false },
  no_attack: { words: 'no attack now', grounds: [], laterPublishedForNoveltyOnly: false },
} as const satisfies Record<string, Forum>;

const READ_DEPTHS = ['full_text', 'part', 'abstract_only'] as const;

const enumKeys = <T extends object>(words: T) =>
  Object.keys(words) as [keyof T & string, ...(keyof T & string)[]];

const DocumentSchema = z.object({
  id: IdSchema.describe('E.g. "D1".'),
  name: shortText(160).describe('Publication number with kind code, or title and author, and the publication date.'),
  timing: z
    .enum(['published_before', 'filed_before_published_after', 'unclear'])
    .describe('Compared with the date that counts for the attacked claims (priority date, if the priority is valid).'),
  read: z.enum(READ_DEPTHS).describe('How much of the document you read.'),
});

const AttackLineSchema = z.object({
  ground: z.enum(enumKeys(GROUNDS)),
  claims: shortText(120).describe('E.g. "Claims 1 to 3 and 7".'),
  documents: z
    .array(IdSchema)
    .max(4)
    .default([])
    .describe('IDs of the documents, the lead document first. Novelty takes exactly one.'),
});

const TargetAnswerSchema = z.object({
  target: IdSchema.describe('ID of a target.'),
  how: shortText(400).describe('How this package hits the target, or why it does not.'),
  strength: z.enum(RESPONSE_STRENGTHS).describe('How well the attack holds on the documents read.'),
});

const AttackPackageSchema = z.object({
  id: IdSchema.describe('"A", "B", "C" or "D".'),
  name: shortText(80).describe('Plain name, e.g. "Opposition led by D1".'),
  summary: shortText(500).describe('What gets filed, where and by when, in one to three sentences.'),
  forum: z.enum(enumKeys(FORUMS)),
  attacks: z
    .array(AttackLineSchema)
    .max(12)
    .describe('The attacks in the order of the brief, the best one first. Empty only for "no_attack".'),
  result: shortText(300).describe(
    'What the client gets if this package succeeds, and what the owner can probably keep.'
  ),
  answers: z.array(TargetAnswerSchema).min(1).describe('One answer for each target, none left out.'),
  ...packageParts({
    source: 'the cited document',
    places: '"para. [0031]" or "claim 4"',
    whenEmpty: 'No passage found yet',
    use: 'When the option relies on a document: the passage',
    risks: 'E.g. a hindsight argument, a date that the owner can contest, a document that the examiner knew.',
  }),
});

const TargetSchema = z.object({
  id: IdSchema.describe('E.g. "C1" or "F2".'),
  title: shortText(120).describe('E.g. "Claim 1" or "Fallback: claim 4, the bonding layer".'),
  finding: shortText(500).describe('What the best documents show and what is missing, with the place.'),
});

const AttackOfferShape = z.object({
  patent: shortText(200).describe('E.g. "EP 3 456 789 B1 of Beispiel AG".'),
  time_limit: shortText(200).describe(
    'Until when each route in the packages is open, as you computed it. PatBeam adds that the attorney must confirm it.'
  ),
  patent_status: shortText(300).describe(
    'In force, where, and who owns it, with the source and its date. Say it when you could not check it.'
  ),
  search_gaps: shortText(300).describe('What was not searched: offices without a key, languages, products in use.'),
  documents: z.array(DocumentSchema).max(20).default([]),
  not_read: NotReadSchema,
  targets: z
    .array(TargetSchema)
    .min(1)
    .max(20)
    .describe('Every independent claim, and the fallbacks that the owner will probably use.'),
  packages: z.array(AttackPackageSchema).min(2).max(4),
  extras: ExtrasSchema.describe('Steps that go with any package, e.g. one more search round for an open target.'),
  recommendation: z.object({
    package: IdSchema.describe('ID of the package that you recommend.'),
    reason: shortText(500),
    unless: shortText(300).describe('What would change the recommendation.'),
  }),
});

export type AttackOffer = z.infer<typeof AttackOfferShape>;
type AttackLine = AttackOffer['packages'][number]['attacks'][number];

function attackProblems(offer: AttackOffer, forum: Forum, attack: AttackLine): string[] {
  const problems: string[] = [];
  const { ground, documents } = attack;
  if (!forum.grounds.includes(ground)) {
    problems.push(`${GROUNDS[ground]} is not a ground in this forum (${forum.words}).`);
  }
  if (ground === 'novelty' && documents.length !== 1) {
    problems.push('An attack on novelty needs exactly one document.');
  }
  if (ground === 'inventive_step' && documents.length === 0) {
    problems.push('An attack on inventive step needs a lead document.');
  }
  for (const id of documents) {
    const document = offer.documents.find((item) => item.id === id);
    if (!document) problems.push(`There is no document ${id}.`);
    else if (
      ground === 'inventive_step' &&
      forum.laterPublishedForNoveltyOnly &&
      document.timing === 'filed_before_published_after'
    ) {
      problems.push(`${id} was published too late for inventive step. Here it counts for novelty only.`);
    }
  }
  return problems;
}

function checkAttacks(context: z.RefinementCtx, offer: AttackOffer): void {
  offer.packages.forEach((pack, packIndex) => {
    const path = ['packages', packIndex, 'attacks'];
    if ((pack.forum === 'no_attack') !== (pack.attacks.length === 0)) {
      context.addIssue({
        code: 'custom',
        path,
        message: `Package ${pack.id} needs at least one attack, or the forum "no_attack" and none.`,
      });
      return;
    }
    pack.attacks.forEach((attack, attackIndex) => {
      for (const message of attackProblems(offer, FORUMS[pack.forum], attack)) {
        context.addIssue({
          code: 'custom',
          path: [...path, attackIndex],
          message: `Package ${pack.id}: ${message}`,
        });
      }
    });
  });
}

/** The packages that the agent offers against a patent. No target can be left out. */
export const AttackOfferSchema = AttackOfferShape.superRefine((offer, context) => {
  checkOffer(context, attackPackageOffer(offer), {
    points: 'targets',
    point: 'target',
    packages: 'packages',
    package: 'package',
  });
  checkAttacks(context, offer);
});

function attackWords({ ground, claims, documents }: AttackLine): string {
  const [lead, ...others] = documents;
  if (!lead) return `${GROUNDS[ground]}: ${claims}`;
  return `${GROUNDS[ground]}: ${claims}, over ${[lead, ...others].join(' with ')}`;
}

export function attackPackageOffer(offer: AttackOffer): PackageOffer {
  const partlyRead = offer.documents
    .filter(({ read }) => read !== 'full_text')
    .map(({ id, read }) => `${id} (${read === 'part' ? 'read in part' : 'only the abstract'})`);
  const unclearDates = offer.documents.filter(({ timing }) => timing === 'unclear').map(({ id }) => id);
  return {
    kind: 'attack',
    subject: offer.patent,
    dateNote: offer.time_limit,
    notes: [
      `Status of the patent: ${offer.patent_status}`,
      ...offer.documents.map(({ id, name }) => `${id}: ${name}`),
      ...(unclearDates.length > 0
        ? [`Not clear whether published early enough: ${unclearDates.join(', ')}`]
        : []),
      `Not searched: ${offer.search_gaps}`,
    ],
    notRead: [...partlyRead, ...offer.not_read],
    points: offer.targets,
    packages: offer.packages.map(({ forum, attacks, result, ...pack }) => ({
      ...pack,
      summary: `${pack.summary} Route: ${FORUMS[forum].words}.`,
      protection: result,
      requests: attacks.map(attackWords),
      answers: pack.answers.map(({ target, ...answer }) => ({ point: target, ...answer })),
    })),
    extras: offer.extras,
    recommendation: offer.recommendation,
  };
}
