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
export const CLEARANCE_PACKAGES_TOOL = 'offer_clearance_packages';

const NOT_AN_OPINION =
  'Not a freedom-to-operate opinion. This is a first screen for review by qualified patent counsel, and it clears no product.';
const US_WARNING =
  'US market: what is written here can become evidence of knowledge of a patent (35 U.S.C. §284).';
const COUNSEL_NOT_CONFIRMED =
  'It is not confirmed that counsel directs this work. Confirm it before you share this text.';

const ACTIONS = {
  design_around: 'Design around',
  licence: 'License',
  challenge: 'Challenge',
  watch: 'Watch',
  full_opinion: 'Get a full opinion',
  leave_market: 'Leave the market out',
  wait_for_expiry: 'Wait for the expiry',
  prior_use: 'Rely on prior use',
} as const;

const STATUS = {
  in_force: 'in force',
  pending: 'pending, the claims can change',
  unclear: 'not clear',
} as const;

const CLAIMS_READ = {
  local_claims: 'claims read',
  family_member: 'only the claims of a family member read',
  not_read: 'claims not read',
} as const;

/** A plan that rests on what the claims say needs the claims. */
const RESTS_ON_CLAIMS: ReadonlySet<string> = new Set(['design_around', 'challenge', 'prior_use']);

/** Conclusions that a first screen cannot give, and that can be used against the client. */
const CONCLUSION =
  /\b(infringes|infringed|(?:not|n['’]t) infringe|non-?infringing|reads on|free to operate|verletzt)\b/i;

const enumKeys = <T extends object>(words: T) =>
  Object.keys(words) as [keyof T & string, ...(keyof T & string)[]];

const RightSchema = z.object({
  id: IdSchema.describe('E.g. "P1".'),
  name: shortText(120).describe('Number with kind code and owner, e.g. "EP 3 456 789 B1, Beispiel AG".'),
  status: z.enum(enumKeys(STATUS)),
  territory: shortText(200).describe(
    'Target markets where it is in force or pending, and until when, with the source. Say what a national register still has to confirm.'
  ),
  claims_read: z
    .enum(enumKeys(CLAIMS_READ))
    .describe('"local_claims" only when you read every independent claim of this right itself.'),
  finding: shortText(500).describe(
    'Which claim elements the product documents show, which one is missing or open, with the place. Neutral words, no conclusion on infringement.'
  ),
});

const ClearanceAnswerSchema = z.object({
  right: IdSchema.describe('ID of a right.'),
  action: z.enum(enumKeys(ACTIONS)),
  how: shortText(400).describe('What is done about this right, and what stays open.'),
  strength: z
    .enum(RESPONSE_STRENGTHS)
    .describe('How well the action deals with the right, on the documents read. Not a view on infringement.'),
});

const ClearancePackageSchema = z.object({
  id: IdSchema.describe('"A", "B", "C" or "D".'),
  name: shortText(80).describe('Plain name, e.g. "Change the seal, and watch the rest".'),
  summary: shortText(500).describe('What happens, in which order and before which date, in one to three sentences.'),
  result: shortText(300).describe('Where and when the client could go on with the product, and what stays open.'),
  answers: z.array(ClearanceAnswerSchema).min(1).describe('One answer for each right, none left out.'),
  ...packageParts({
    source: 'the claims of the right or the product documents',
    places: '"claim 1 of P1" or "spec, page 4"',
    whenEmpty: 'No passage found yet',
    use: 'When the option rests on a claim element or a product feature: the passage',
    risks: 'E.g. equivalents, a pending application of the same family, loss of performance, the owner learns of the product.',
  }),
});

const ClearanceOfferShape = z.object({
  product: shortText(200).describe('E.g. "Valve V200 with ceramic seal, specification of 3 May 2026".'),
  markets: shortText(200).describe('The markets that were screened, and the acts there, e.g. "DE, FR: make and sell. US: sell".'),
  us_market: z.boolean().describe('true when the product is made, used, sold, offered or imported in the US.'),
  counsel_directed: z
    .boolean()
    .describe('true only when the user said that patent counsel directs this work.'),
  gaps: shortText(400).describe(
    'What stays open: offices without a key, registers not checked, languages, applications not published yet.'
  ),
  not_read: NotReadSchema,
  rights: z
    .array(RightSchema)
    .min(1)
    .max(20)
    .describe('Every right that needs a decision, and every right whose claims could not be read.'),
  packages: z.array(ClearancePackageSchema).min(2).max(4),
  extras: ExtrasSchema.describe('Steps that go with any package, e.g. a watch on the pending applications.'),
  recommendation: z.object({
    package: IdSchema.describe('ID of the package that you recommend.'),
    reason: shortText(500),
    unless: shortText(300).describe('What would change the recommendation.'),
  }),
});

export type ClearanceOffer = z.infer<typeof ClearanceOfferShape>;

function* texts(value: unknown, path: (string | number)[]): Generator<[string, (string | number)[]]> {
  if (typeof value === 'string') yield [value, path];
  else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* texts(item, [...path, index]);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key !== 'quote') yield* texts(item, [...path, key]);
    }
  }
}

function checkWords(context: z.RefinementCtx, offer: ClearanceOffer): void {
  for (const [text, path] of texts(offer, [])) {
    const found = CONCLUSION.exec(text)?.[0];
    if (!found) continue;
    context.addIssue({
      code: 'custom',
      path,
      message: `"${found}" is a conclusion that a first screen cannot give. Name the claim element that is present, missing or open.`,
    });
  }
}

function checkUnreadClaims(context: z.RefinementCtx, offer: ClearanceOffer): void {
  const unread = new Set(
    offer.rights.filter(({ claims_read }) => claims_read !== 'local_claims').map(({ id }) => id)
  );
  offer.packages.forEach((pack, packIndex) => {
    pack.answers.forEach(({ right, action, strength }, answerIndex) => {
      if (strength !== 'strong' || !unread.has(right) || !RESTS_ON_CLAIMS.has(action)) return;
      context.addIssue({
        code: 'custom',
        path: ['packages', packIndex, 'answers', answerIndex, 'strength'],
        message: `Package ${pack.id}: “${ACTIONS[action]}” cannot be strong for ${right}, because its own claims were not read.`,
      });
    });
  });
}

/** The packages that the agent offers after a freedom-to-operate screen. No right can be left out. */
export const ClearanceOfferSchema = ClearanceOfferShape.superRefine((offer, context) => {
  checkOffer(context, clearancePackageOffer(offer), {
    points: 'rights',
    point: 'right',
    packages: 'packages',
    package: 'package',
  });
  checkWords(context, offer);
  checkUnreadClaims(context, offer);
});

export function clearancePackageOffer(offer: ClearanceOffer): PackageOffer {
  return {
    kind: 'clearance',
    subject: offer.product,
    notes: [
      NOT_AN_OPINION,
      ...(offer.us_market ? [US_WARNING] : []),
      ...(offer.counsel_directed ? [] : [COUNSEL_NOT_CONFIRMED]),
      `Markets: ${offer.markets}`,
      `Still open: ${offer.gaps}`,
    ],
    notRead: offer.not_read,
    points: offer.rights.map(({ id, name, status, territory, claims_read, finding }) => ({
      id,
      title: `${id}: ${name}`,
      finding: `${finding} Status: ${STATUS[status]}, ${CLAIMS_READ[claims_read]}. ${territory}`,
    })),
    packages: offer.packages.map(({ result, ...pack }) => ({
      ...pack,
      protection: result,
      answers: pack.answers.map(({ right, action, how, strength }) => ({
        point: right,
        how: `${ACTIONS[action]}. ${how}`,
        strength,
      })),
    })),
    extras: offer.extras,
    recommendation: offer.recommendation,
  };
}
