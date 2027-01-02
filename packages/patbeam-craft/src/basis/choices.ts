import { hashDocxText } from '../ooxml/paragraphs.js';
import type { BasisAddition } from './additions.js';
import type { BasisChoice, BasisPassage } from './check.js';
import type { BasisRenumbering } from './renumbering.js';
import { indexFiled, type BasisSourceText } from './source.js';
import type { Token } from './tokens.js';

/** A chosen passage that is the basis of no row now. */
export interface LostBasisChoice {
  key: string;
  passages: BasisPassage[];
  /** `no-row`: no addition has these words now. `not-in-source`: the text that was read does not have a passage. */
  reason: 'no-row' | 'not-in-source';
}

export function passagesOf(choice: BasisChoice): BasisPassage[] {
  return [choice, ...(choice.more ?? [])].map(({ sheet, documentParagraph, quote }) => ({
    ...(sheet === undefined ? {} : { sheet }),
    ...(documentParagraph === undefined ? {} : { documentParagraph }),
    quote,
  }));
}

export interface AdditionIdentity {
  /** The key for a new choice, or the key of the choice that the addition has. No two rows have the same. */
  key: string;
  /** The same after the claim gets a new number. Absent when Word gives the paragraph no ID of its own. */
  paragraphKey?: string;
  choice?: BasisChoice;
}

interface Candidate {
  /** From the claim number and the words. Two claims can change places, so it can be the key of another row's choice. */
  key: string;
  /** For a row whose `key` belongs to the choice of another row. */
  otherKey: string;
  /** The `key` before a tracked change of the claim number. */
  earlierKey?: string;
  paragraphKey?: string;
}

const hash = (parts: readonly (string | number)[]) => hashDocxText(parts.join('\n')).slice(0, 32);

function candidatesOf(additions: readonly BasisAddition[], uniqueParagraphs: ReadonlySet<string>, renumbering: BasisRenumbering | undefined): Candidate[] {
  const seen = new Map<string, number>();
  const countOf = (identity: string) => {
    const count = seen.get(identity) ?? 0;
    seen.set(identity, count + 1);
    return count;
  };
  const candidates = additions.map((item) => {
    const textOf = (tokens: readonly Token[]) => tokens.map((token) => token.forms[0]).join(' ');
    const words = [textOf(item.before), textOf(item.addition), textOf(item.after)];
    const count = countOf([item.claim ?? '', ...words].join('\n'));
    const key = hash([item.claim ?? '', ...words, count]);
    const inParagraph = ['paragraph', item.paraId, ...words];
    const paragraphKey = hash([...inParagraph, countOf(inParagraph.join('\n'))]);
    const earlier = renumbering?.claims.filter(({ to }) => to === item.claim) ?? [];
    return {
      key,
      otherKey: hash([key, paragraphKey]),
      ...(earlier.length === 1 ? { earlierKey: hash([earlier[0].from, ...words, count]) } : {}),
      ...(uniqueParagraphs.has(item.paraId) ? { paragraphKey } : {}),
    };
  });
  // When one number change is already accepted, another claim can have the earlier number: it is then not clear.
  const unchanged = new Set(candidates.filter(({ earlierKey }) => earlierKey === undefined).map(({ key }) => key));
  return candidates.map(({ earlierKey, ...row }) => (earlierKey === undefined || unchanged.has(earlierKey) ? row : { ...row, earlierKey }));
}

/**
 * Gives each addition its key and the choice that the person made for it. A choice that could
 * belong to two rows goes to none: a passage at the wrong claim is worse than one to choose again.
 */
export function matchChoices(
  additions: readonly BasisAddition[],
  choices: readonly BasisChoice[],
  uniqueParagraphs: ReadonlySet<string>,
  renumbering: BasisRenumbering | undefined,
): { identities: Map<BasisAddition, AdditionIdentity>; unmatched: BasisChoice[] } {
  const candidates = candidatesOf(additions, uniqueParagraphs, renumbering);
  const choiceAt = new Map<number, BasisChoice>();

  const assign = (open: readonly BasisChoice[], rowOf: (choice: BasisChoice) => number): BasisChoice[] =>
    open.filter((choice) => {
      const row = rowOf(choice);
      if (row === -1 || choiceAt.has(row)) return true;
      choiceAt.set(row, choice);
      return false;
    });
  const withoutParagraph = assign(choices, ({ paragraphKey }) => (paragraphKey === undefined ? -1 : candidates.findIndex((row) => row.paragraphKey === paragraphKey)));
  const unmatched = assign(withoutParagraph, (choice) => {
    // Two different paragraphs: the claim of the choice is gone, and this one has its number and its words.
    const canHave = (row: Candidate) => choice.paragraphKey === undefined || row.paragraphKey === undefined;
    const earlier = candidates.findIndex((row) => canHave(row) && row.earlierKey === choice.key);
    const same = candidates.findIndex((row) => canHave(row) && (row.key === choice.key || row.otherKey === choice.key));
    if (same === -1 || same === earlier) return earlier;
    const { paragraphKey, earlierKey, otherKey } = candidates[same];
    // With no paragraph ID, the choice for a renumbered claim has the earlier number in its key.
    if (paragraphKey === undefined && earlierKey !== undefined && otherKey !== choice.key) return earlier;
    return earlier === -1 ? same : -1;
  });

  const takenKeys = new Set(choices.map(({ key }) => key));
  const identities = new Map(
    additions.map((item, row): [BasisAddition, AdditionIdentity] => {
      const { key: numberKey, earlierKey, otherKey, paragraphKey } = candidates[row];
      const key = paragraphKey === undefined && earlierKey !== undefined ? earlierKey : numberKey;
      const choice = choiceAt.get(row);
      return [
        item,
        {
          key: choice?.key ?? (takenKeys.has(key) ? otherKey : key),
          ...(paragraphKey === undefined ? {} : { paragraphKey }),
          ...(choice ? { choice } : {}),
        },
      ];
    }),
  );
  return { identities, unmatched };
}

export type BasisPassageProblem = 'cover-page' | 'later-claims' | 'several-paragraphs' | 'not-found';

/** Why words that the person selected cannot be a basis. `undefined` when they can. */
export function basisPassageProblem(source: { text: BasisSourceText }, passage: BasisPassage): BasisPassageProblem | undefined {
  const { text } = source;
  const index = indexFiled(text, 'unknown');
  if (index.placeOfQuote(passage)) return undefined;
  if (text.kind === 'docx') {
    const paragraphs = text.paragraphs.filter((_paragraph, at) => index.placeOfQuote({ ...passage, documentParagraph: at + 1 }));
    return paragraphs.length > 1 ? 'several-paragraphs' : 'not-found';
  }
  if (passage.sheet !== undefined && passage.sheet === index.coverSheet) return 'cover-page';
  const pages = text.pages.filter(({ sheet }) => passage.sheet === undefined || sheet === passage.sheet);
  const oneSpace = (given: string) => given.replace(/\u00ad/g, '').replace(/\s+/gu, ' ').trim();
  const isOnPage = pages.some((page) => oneSpace(page.text).includes(oneSpace(passage.quote)));
  return isOnPage && index.laterClaimsSheet !== undefined ? 'later-claims' : 'not-found';
}
