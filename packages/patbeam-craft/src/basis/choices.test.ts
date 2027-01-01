import { describe, expect, it } from 'vitest';
import { basisPassageProblem, basisSourceFromDocx, basisTable, buildRedlineModel, checkBasis, type BasisChoice, type BasisSourceText } from '../index.js';
import { docx } from './testDocx.js';

const SOURCE: BasisSourceText = { kind: 'pdf', pages: [{ sheet: 1, text: 'The arm is held by an adhesive layer.\nThe rod is held by a thin film.' }] };
const input = (text = SOURCE) => ({ markedSha256: 'a', sha256: 'a', text });

function check(claims: string, choices: BasisChoice[] = [], ids: string[] = [], text = SOURCE) {
  const result = checkBasis(buildRedlineModel(docx(claims, ids)), input(text), choices);
  if (!result.ok) throw new Error(result.reason);
  return result;
}
const additions = (...given: Parameters<typeof check>) => check(...given).items.flatMap((item) => (item.result === 'deletion' ? [] : [item]));
/** What each added text has as basis: the chosen words, or the result of the check. */
const basisOf = (...given: Parameters<typeof check>) =>
  additions(...given).map((item) => [item.claim, item.result === 'chosen' ? item.places.map((place) => place.parts[0].quote).join(' + ') : item.result]);

/** The person chooses `quote` for the addition of `claim`. */
function choose(claims: string, claim: number, quote: string, ids: string[] = [], earlier: BasisChoice[] = []): BasisChoice {
  const row = additions(claims, earlier, ids).find((item) => item.claim === claim);
  if (!row) throw new Error('no row');
  return { key: row.key, ...(row.paragraphKey ? { paragraphKey: row.paragraphKey } : {}), sha256: 'a', sheet: 1, quote };
}
const withoutParagraph = ({ paragraphKey: _paragraphKey, ...choice }: BasisChoice): BasisChoice => choice;

const ARM = 'the arm is {+glued+} to the base.';
const IDS = ['AA', 'BB', 'CC', 'DD'];

describe('a chosen passage after the claims get new numbers', () => {
  const before = `1. A device.\n2. A cover.\n3. The device of claim 1, wherein ${ARM}`;

  it('stays when the new number is a tracked change, also for a choice from an older PatBeam', () => {
    const after = `1. A device.\n{-2. A cover.-}\n{-3-}{+2+}. The device of claim 1, wherein ${ARM}`;
    expect(basisOf(after, [choose(before, 3, 'an adhesive layer')])).toEqual([[2, 'an adhesive layer']]);
    expect(check(after, [choose(before, 3, 'an adhesive layer')]).lostChoices).toEqual([]);
  });

  it('stays when nothing shows the old number, because the paragraph is the same', () => {
    const after = `1. A device.\n2. The device of claim 1, wherein ${ARM}`;
    const choice = choose(before, 3, 'an adhesive layer', IDS);
    expect(basisOf(after, [choice], ['AA', 'CC'])).toEqual([[2, 'an adhesive layer']]);
  });

  it('does not move to another claim with the same words', () => {
    const twins = `1. A device.\n2. A cover.\n3. The device, wherein ${ARM}\n4. The device, wherein ${ARM}`;
    const shifted = `1. A device.\n2. The device, wherein ${ARM}\n3. The device, wherein ${ARM}`;
    const third = choose(twins, 3, 'an adhesive layer', IDS);
    const fourth = choose(twins, 4, 'a thin film', IDS);
    for (const choices of [[third, fourth], [fourth, third]]) {
      expect(basisOf(shifted, choices, ['AA', 'CC', 'DD'])).toEqual([[2, 'an adhesive layer'], [3, 'a thin film']]);
    }
    // Claim 3 is gone, and claim 4 has its number and its words now.
    const left = check(`1. A device.\n2. A cover.\n3. The device, wherein ${ARM}`, [third, fourth], ['AA', 'BB', 'DD']);
    expect(left.items).toMatchObject([{ result: 'chosen', places: [{ parts: [{ quote: 'a thin film' }] }] }]);
    expect(left.lostChoices).toMatchObject([{ key: third.key, reason: 'no-row' }]);
  });

  it('does not move to the claim that takes the number of a deleted claim', () => {
    const twins = `1. A device.\n2. The device, wherein ${ARM}\n3. The device, wherein ${ARM}`;
    const second = choose(twins, 2, 'an adhesive layer', IDS);
    for (const [left, ids] of [
      [`1. A device.\n2. The device, wherein ${ARM}`, ['AA', 'CC']],
      [`1. A device.\n{-2. The device, wherein the arm is to the base.-}\n{-3-}{+2+}. The device, wherein ${ARM}`, IDS],
    ] as const) {
      const result = check(left, [second], [...ids]);
      expect(result.items.some((item) => item.result === 'chosen')).toBe(false);
      expect(result.lostChoices).toMatchObject([{ key: second.key, reason: 'no-row' }]);
    }
  });

  it('follows the tracked number in a file with no paragraph IDs', () => {
    const twins = `1. A device.\n2. A cover.\n3. The device, wherein ${ARM}\n4. The device, wherein ${ARM}`;
    const tracked = `1. A device.\n{-2. A cover.-}\n{-3-}{+2+}. The device, wherein ${ARM}\n{-4-}{+3+}. The device, wherein ${ARM}`;
    const third = choose(twins, 3, 'an adhesive layer');
    expect(basisOf(tracked, [third])).toEqual([[2, 'an adhesive layer'], [3, 'not-found']]);
    const added = choose(tracked, 3, 'a thin film', [], [third]);
    expect(basisOf(tracked, [third, added])).toEqual([[2, 'an adhesive layer'], [3, 'a thin film']]);
  });

  it('is lost, not guessed, when an old choice fits two claims', () => {
    const twins = `1. A device.\n2. A cover.\n3. The device, wherein ${ARM}\n4. The device, wherein ${ARM}`;
    const tracked = `1. A device.\n{-2. A cover.-}\n{-3-}{+2+}. The device, wherein ${ARM}\n{-4-}{+3+}. The device, wherein ${ARM}`;
    const old = withoutParagraph(choose(twins, 3, 'an adhesive layer', IDS));
    const result = check(tracked, [old], IDS);
    expect(result.items.some((item) => item.result === 'chosen')).toBe(false);
    expect(result.lostChoices).toMatchObject([{ key: old.key, reason: 'no-row' }]);
    const again = choose(tracked, 3, 'a thin film', IDS, [old]);
    // The same key is the same file: the lost passage would be gone before the person sees it.
    expect(again.key).not.toBe(old.key);
    expect(basisOf(tracked, [old, again], IDS)).toEqual([[2, 'not-found'], [3, 'a thin film']]);
  });

  it('gives each row its own key, so a new choice never takes the file of another', () => {
    const twins = `1. A device.\n2. A cover.\n3. The device, wherein ${ARM}\n4. The device, wherein ${ARM}`;
    const tracked = `1. A device.\n{-2. A cover.-}\n{-3-}{+2+}. The device, wherein ${ARM}\n{-4-}{+3+}. The device, wherein ${ARM}`;
    const old = choose(twins, 3, 'an adhesive layer', IDS);
    const added = choose(tracked, 3, 'a thin film', IDS, [old]);
    expect(added.key).not.toBe(old.key);
    for (const choices of [[old, added], [added, old]]) {
      expect(basisOf(tracked, choices, IDS)).toEqual([[2, 'an adhesive layer'], [3, 'a thin film']]);
    }
  });

  it('keeps its key, so the person can remove or replace it', () => {
    const choice = choose(before, 3, 'an adhesive layer', IDS);
    const after = `1. A device.\n2. The device of claim 1, wherein ${ARM}`;
    const replaced = choose(after, 2, 'a thin film', ['AA', 'CC'], [choice]);
    expect(replaced.key).toBe(choice.key);
    expect(basisOf(after, [replaced], ['AA', 'CC'])).toEqual([[2, 'a thin film']]);
  });
});

describe('a chosen passage that is lost', () => {
  const claims = `1. A device, wherein ${ARM}`;

  it('is listed when its amendment has other words, and named in the table', () => {
    const choice = choose(claims, 1, 'an adhesive layer', IDS);
    const result = check(claims.replace('glued', 'bonded'), [choice], IDS);
    expect(result.items).toMatchObject([{ result: 'not-found' }]);
    expect(result.lostChoices).toEqual([{ key: choice.key, reason: 'no-row', passages: [{ sheet: 1, quote: 'an adhesive layer' }] }]);
    expect(basisTable(result).notes.join('\n')).toContain('1 chosen passage is not in this table');
    expect(basisTable(check(claims, [choice], IDS)).notes.join('\n')).not.toContain('chosen passage');
  });

  it('is listed when the application does not have one of its passages', () => {
    const choice = { ...choose(claims, 1, 'an adhesive layer'), more: [{ sheet: 1, quote: 'a weld' }] };
    const result = check(claims, [choice]);
    expect(result.items).toMatchObject([{ result: 'not-found', key: choice.key }]);
    expect(result.lostChoices).toMatchObject([{ reason: 'not-in-source', passages: [{ quote: 'an adhesive layer' }, { quote: 'a weld' }] }]);
  });

  it('is not listed for another version of the application, or when the row has the same words', () => {
    expect(check(claims, [{ ...choose(claims, 1, 'an adhesive layer'), sha256: 'b' }]).lostChoices).toEqual([]);
    const same = '1. A device, wherein {+the rod is held by a thin film+}.';
    expect(check(same, [choose(same, 1, 'a weld')]).lostChoices).toEqual([]);
  });
});

describe('the problem with a selected passage', () => {
  const problem = (text: BasisSourceText, quote: string, sheet?: number) => basisPassageProblem(input(text), { quote, ...(sheet === undefined ? {} : { sheet }) });
  const word = (text: string) => basisSourceFromDocx(docx(text))!;

  it('says why the words cannot be used', () => {
    const cover = '(21) 123\n(22) 01.01.2020\n(54) DEVICE\n(57) An adhesive layer.';
    const later = 'The arm is held.\nAmended claims in accordance with Rule 137(2) EPC.\n1. A device with an adhesive layer.';
    const pdf: BasisSourceText = { kind: 'pdf', pages: [{ sheet: 1, text: cover }, { sheet: 2, text: 'The rod has a thin film.' }, { sheet: 3, text: later }] };
    expect(problem(pdf, 'a thin film', 2)).toBeUndefined();
    expect(problem(pdf, 'An adhesive layer', 1)).toBe('cover-page');
    expect(problem(pdf, 'an adhesive layer', 3)).toBe('later-claims');
    expect(problem(pdf, 'a weld', 2)).toBe('not-found');
    const twice = word('The seal is glued to the base.\nThe lid is glued to the base.');
    expect(problem(twice, 'glued to the base')).toBe('several-paragraphs');
    expect(problem(twice, 'The seal is glued to the base')).toBeUndefined();
    expect(problem(twice, 'to the base.\nThe lid')).toBe('not-found');
  });
});
