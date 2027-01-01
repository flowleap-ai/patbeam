import type { SourceIndex } from './source.js';

/** A place where a claim is not as filed, and no tracked change shows it. */
export interface UntrackedDifference {
  before: string;
  /** The words that are not in the claims as filed. Empty where text was moved or removed. */
  text: string;
  after: string;
}

/**
 * Amendments with no tracked change: accepted, or typed while "Track Changes" was off. They have
 * no row, so without this a list can look complete when it is not.
 */
export type UntrackedAmendments =
  | {
      status: 'checked';
      claims: { claim: number; differences: UntrackedDifference[] }[];
      /** Present when the document has fewer claims than the application, also with each tracked change rejected. */
      fewerClaims?: { filed: number; document: number };
    }
  | { status: 'unknown'; reason: 'no-filed-claims' | 'filed-claims-from-ocr' | 'filed-claims-have-unread-page' | 'no-numbered-claims' };

/** A shorter part is in most claims by chance. */
const MIN_PART_WORDS = 3;
const CONTEXT_WORDS = 4;
const MAX_LAST_CLAIM_ENDS = 8;
const SIGN = String.raw`\d{1,4}\s?[a-z]?['’′]*`;
const SIGNS_RE = new RegExp(String.raw`\(\s*${SIGN}(?:\s*[,;]\s*${SIGN})*\s*\)`, 'giu');

/** The letter of a step or of a part, for example "b)". Word can make it, so it is not always in the text. */
const STEP_RE = /(?<=^|\s)\(?(?:[a-z]|[ivx]{1,4})\)(?=\s|$)/gu;
/** A space here is a difference of the layout: "- 5", "10 - 20", "claims 1, 2". */
const SPACE_IN_NUMBER_RE = /(?<=(?<!\p{L})[-−–‐‑]|\d[.,])\s+(?=\d)/gu;

/** Letters, numbers, the signs of a formula and of a value, and the marks in a number. */
const KEPT_RE = /[\p{L}\p{M}\p{N}%‰°/*]|(?![|−])\p{Sm}|(?<=\d)[.,:](?=\d)|(?<!\p{L})[-−–‐‑](?=\d)/gu;

interface Word {
  raw: string;
  /** Letters and numbers only: a PDF divides words at line ends and puts spaces where none are. */
  letters: string;
}

/** "MPa" and "mPa", "Mm" and "mm", or the variables "T" and "t" are not the same. */
function hasOwnCase(letters: string, isAfterNumber: boolean): boolean {
  return isAfterNumber || /.\p{Lu}/u.test(letters) || (/^\p{L}$/u.test(letters) && letters !== 'A');
}

function wordsOf(text: string): Word[] {
  let isAfterNumber = false;
  const plain = text.replace(SIGNS_RE, ' ').replace(STEP_RE, ' ').replace(SPACE_IN_NUMBER_RE, '');
  return (plain.match(/\S+/g) ?? []).flatMap((raw) => {
    const kept = (raw.normalize('NFKC').match(KEPT_RE) ?? []).join('').replace(/[−–‐‑]/g, '-');
    if (!kept) return [];
    const letters = hasOwnCase(kept, isAfterNumber) ? kept : kept.toLowerCase();
    isAfterNumber = /\d$/.test(raw);
    return [{ raw, letters }];
  });
}

const lettersOf = (words: readonly Word[]) => words.map(({ letters }) => letters).join('');

/** Stands between two claims, so that a claim with its end cut off does not look complete. */
const CLAIM_END: Word = { raw: '', letters: '|' };

function differencesIn(words: readonly Word[], filed: string): UntrackedDifference[] {
  if (filed.includes(lettersOf(words))) return [];
  /** The end of the longest part from `start` that the claims as filed have. */
  const endOfPart = (start: number) => {
    let low = start;
    let high = words.length;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (filed.includes(lettersOf(words.slice(start, middle)))) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const differences: UntrackedDifference[] = [];
  const rawOf = (from: number, to: number) => words.slice(Math.max(0, from), to).map(({ raw }) => raw).join(' ').trim();
  let at = 0;
  let from = 0;
  while (at < words.length) {
    const end = endOfPart(at);
    if (end - at < MIN_PART_WORDS) {
      at += 1;
      continue;
    }
    if (at > 0) differences.push({ before: rawOf(from - CONTEXT_WORDS, from), text: rawOf(from, at), after: rawOf(at, at + CONTEXT_WORDS) });
    at = end;
    from = end;
  }
  if (from < words.length) differences.push({ before: rawOf(from - CONTEXT_WORDS, from), text: rawOf(from, words.length), after: '' });
  return differences;
}

/** What the list of amendments does not have. Absent when PatBeam found no such change. */
export function untrackedNote(untracked: UntrackedAmendments): string | undefined {
  if (untracked.status === 'unknown') {
    const reason = {
      'no-filed-claims': 'it did not find the claims in the application as filed',
      'filed-claims-from-ocr': 'the claims as filed are a scan',
      'no-numbered-claims': 'the document has no numbered claims',
      'filed-claims-have-unread-page': 'a page of the claims as filed has no text',
    }[untracked.reason];
    return `Only tracked changes were checked. PatBeam cannot tell if there are others, because ${reason}.`;
  }
  const { claims, fewerClaims } = untracked;
  const numbers = [...new Set(claims.map(({ claim }) => String(claim)))];
  const names = numbers.length > 1 ? `Claims ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)} have` : `Claim ${numbers[0]} has`;
  const notes = [
    ...(claims.length > 0 ? [`${names} changes that are not tracked. They were not checked.`] : []),
    ...(fewerClaims ? [`The application has ${fewerClaims.filed} claims as filed, and this document has ${fewerClaims.document}, also before the tracked changes.`] : []),
  ];
  return notes.length > 0 ? notes.join(' ') : undefined;
}

/** Compares the claims, with each tracked change rejected, with the claims as filed. */
export function findUntracked(originalClaims: readonly { claim: number; text: string }[], documentClaims: number, filedClaims: SourceIndex['filedClaims']): UntrackedAmendments {
  if (!filedClaims) return { status: 'unknown', reason: 'no-filed-claims' };
  if (filedClaims.fromOcr) return { status: 'unknown', reason: 'filed-claims-from-ocr' };
  if (originalClaims.length === 0) return { status: 'unknown', reason: 'no-numbered-claims' };
  if (filedClaims.hasUnreadPage) return { status: 'unknown', reason: 'filed-claims-have-unread-page' };
  const filedTexts = filedClaims.claims;
  // The drawings and the search report can follow the last claim, so it can end at each of its first full stops.
  const lastText = filedTexts.at(-1) ?? '';
  const lastClaims = [...lastText.matchAll(/\.[ \t]*$/gm)].slice(0, MAX_LAST_CLAIM_ENDS).map(({ index }) => lastText.slice(0, index + 1));
  const filed = lettersOf([CLAIM_END, ...[...filedTexts, ...lastClaims].flatMap((text) => [...wordsOf(text), CLAIM_END])]);
  return {
    status: 'checked',
    claims: originalClaims.flatMap(({ claim, text }) => {
      const differences = differencesIn([CLAIM_END, ...wordsOf(text), CLAIM_END], filed);
      return differences.length > 0 ? [{ claim, differences }] : [];
    }),
    ...(documentClaims < filedTexts.length ? { fewerClaims: { filed: filedTexts.length, document: documentClaims } } : {}),
  };
}
